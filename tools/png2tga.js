// Convert the RoutePace source PNGs to valid WoW-loadable TGAs.
//
//   node png2tga.js <pngDir> <tgaDir>
//
// For each <name>.png in pngDir: pad to power-of-two canvas (transparent,
// content anchored top-left) and write a standard 18-byte-header TGA:
// image type 10 (RLE), 32 bpp, bottom-up, correct packet encoding
// (repeated pixels: 0x80|(n-1) + one BGRA; runs: (n-1) + n*BGRA raw bytes).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const pngDir = process.argv[2];
const tgaDir = process.argv[3];

function decodePNG(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png: ' + file);
  let off = 8, w = 0, h = 0, depth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      depth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('unsupported png: ' + file + ` depth=${depth} interlace=${interlace}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : (() => { throw new Error('color type ' + colorType + ' unsupported'); })();
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const img = Buffer.alloc(w * h * 4); // RGBA output
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      } else if (filter !== 0) throw new Error('bad filter ' + filter);
      line[i] = v;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      img[o] = line[x * channels];
      img[o + 1] = channels > 1 ? line[x * channels + 1] : line[0];
      img[o + 2] = channels > 2 ? line[x * channels + 2] : line[0];
      img[o + 3] = channels === 4 ? line[x * channels + 3] : 255;
    }
    prev = line;
  }
  return { width: w, height: h, rgba: img };
}

function pot(n) { let p = 1; while (p < n) p *= 2; return p; }

function encodeTGA(img) {
  const { width: w, height: h, rgba } = img;
  const chunks = [Buffer.alloc(18)];
  const hdr = chunks[0];
  hdr[0] = 0;            // no id field
  hdr[1] = 0;            // no color map
  hdr[2] = 10;           // RLE image type
  hdr.writeUInt16LE(0, 3); hdr.writeUInt16LE(0, 5); hdr[7] = 0;
  hdr.writeUInt16LE(0, 8); hdr.writeUInt16LE(0, 10); // origin
  hdr.writeUInt16LE(w, 12); hdr.writeUInt16LE(h, 14);
  hdr[16] = 32;          // bits per pixel
  hdr[17] = 0;           // bottom-up
  for (let y = h - 1; y >= 0; y--) { // bottom-up rows
    let x = 0;
    while (x < w) {
      const s = (y * w + x) * 4;
      const px = Buffer.from([rgba[s + 2], rgba[s + 1], rgba[s], rgba[s + 3]]); // BGRA
      let run = 1;
      while (x + run < w) {
        const o = (y * w + x + run) * 4;
        if (rgba[o + 2] !== px[0] || rgba[o + 1] !== px[1] || rgba[o] !== px[2] || rgba[o + 3] !== px[3]) break;
        run++;
      }
      let adv;
      if (run > 1) {
        let rem = run;
        while (rem > 0) { // RLE packets hold at most 128 pixels
          const k = Math.min(rem, 128);
          chunks.push(Buffer.from([0x80 | (k - 1)]), px);
          rem -= k;
        }
        adv = run;
      } else {
        let n = 1;
        while (x + n < w && n < 128) {
          // take pixels until the next repeated-pixel run starts
          const os = (y * w + x + n) * 4, on = (y * w + x + n + 1) * 4;
          const nextSame = x + n + 1 < w &&
            rgba[os + 2] === rgba[on + 2] && rgba[os + 1] === rgba[on + 1] && rgba[os] === rgba[on] && rgba[os + 3] === rgba[on + 3];
          if (nextSame) break;
          n++;
        }
        chunks.push(Buffer.from([n - 1]));
        for (let i = 0; i < n; i++) {
          const o = (y * w + x + i) * 4;
          chunks.push(Buffer.from([rgba[o + 2], rgba[o + 1], rgba[o], rgba[o + 3]]));
        }
        adv = n;
      }
      x += adv;
    }
  }
  return Buffer.concat(chunks);
}

for (const name of fs.readdirSync(pngDir).filter(f => f.endsWith('.png'))) {
  const src = decodePNG(path.join(pngDir, name));
  const W = pot(src.width), H = pot(src.height);
  const canvas = Buffer.alloc(W * H * 4); // transparent
  for (let y = 0; y < src.height; y++) {
    src.rgba.copy(canvas, y * W * 4, y * src.width * 4, (y + 1) * src.width * 4);
  }
  const outName = name.replace(/\.png$/, '.tga');
  const out = encodeTGA({ width: W, height: H, rgba: canvas });
  fs.writeFileSync(path.join(tgaDir, outName), out);
  console.log(`${name} ${src.width}x${src.height} -> ${outName} ${W}x${H}  ${(out.length / 1024).toFixed(0)}KB  fx=${(src.width / W).toFixed(6)} fy=${(src.height / H).toFixed(6)}`);
}
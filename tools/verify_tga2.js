// Verify TGAs: standard header, decodable RLE stream, and pixel content
// matching the source PNG (padded canvas: content top-left, rest transparent).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const tgaDir = process.argv[2];
const pngDir = process.argv[3];

function decodeTGA(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] !== 0 || buf[1] !== 0 || buf[2] !== 10 || buf[16] !== 32) throw new Error('bad header ' + file);
  const w = buf.readUInt16LE(12), h = buf.readUInt16LE(14);
  const px = Buffer.alloc(w * h * 4);
  let off = 18, x = 0, y = 0; // rows stored bottom-up: y=0 here is the LAST row
  while (y < h) {
    const b = buf[off++];
    const n = (b & 0x7f) + 1;
    if (b & 0x80) {
      for (let i = 0; i < n; i++) {
        px[(y * w + x) * 4] = buf[off + 2]; px[(y * w + x) * 4 + 1] = buf[off + 1];
        px[(y * w + x) * 4 + 2] = buf[off]; px[(y * w + x) * 4 + 3] = buf[off + 3];
        if (++x === w) { x = 0; y++; }
      }
      off += 4;
    } else {
      for (let i = 0; i < n; i++) {
        px[(y * w + x) * 4] = buf[off + 2]; px[(y * w + x) * 4 + 1] = buf[off + 1];
        px[(y * w + x) * 4 + 2] = buf[off]; px[(y * w + x) * 4 + 3] = buf[off + 3];
        if (++x === w) { x = 0; y++; }
        off += 4;
      }
    }
    if (off > buf.length) throw new Error('stream overrun ' + file);
  }
  if (off !== buf.length) throw new Error(`${file}: stream ends at ${off}, file is ${buf.length}`);
  if (x !== 0 || y !== h) throw new Error('incomplete ' + file);
  // flip to top-down for comparison
  const out = Buffer.alloc(w * h * 4);
  for (let yy = 0; yy < h; yy++) px.copy(out, (h - 1 - yy) * w * 4, yy * w * 4, (yy + 1) * w * 4);
  return { width: w, height: h, rgba: out };
}

// minimal PNG reader (reuse logic: spawn nothing, just re-decode via png2tga's decoder)
const png2tga = fs.readFileSync(path.join(__dirname, 'png2tga.js'), 'utf8');
const decoderSrc = png2tga.slice(png2tga.indexOf('function decodePNG'), png2tga.indexOf('function pot'));
const decodePNG = new Function('fs', 'zlib', decoderSrc + '; return decodePNG;')(fs, zlib);

let fail = 0;
for (const name of fs.readdirSync(tgaDir).filter(f => f.endsWith('.tga'))) {
  const pngName = name.replace(/\.tga$/, '.png');
  try {
    const t = decodeTGA(path.join(tgaDir, name));
    let note = '';
    const pngFile = path.join(pngDir, pngName);
    if (fs.existsSync(pngFile)) {
      const p = decodePNG(pngFile);
      // content region equality
      let bad = 0;
      for (let y = 0; y < p.height; y++) {
        for (let x = 0; x < p.width; x++) {
          const a = (y * t.width + x) * 4, b = (y * p.width + x) * 4;
          if (t.rgba[a] !== p.rgba[b] || t.rgba[a + 1] !== p.rgba[b + 1] || t.rgba[a + 2] !== p.rgba[b + 2] || t.rgba[a + 3] !== p.rgba[b + 3]) bad++;
        }
      }
      if (bad) { fail++; note = `CONTENT MISMATCH ${bad}px`; }
      // padding transparent check: last row + last column area
      let padBad = 0;
      for (let y = p.height; y < t.height; y++) {
        for (let x = 0; x < t.width; x++) if (t.rgba[(y * t.width + x) * 4 + 3] !== 0) padBad++;
      }
      for (let y = 0; y < p.height; y++) {
        for (let x = p.width; x < t.width; x++) if (t.rgba[(y * t.width + x) * 4 + 3] !== 0) padBad++;
      }
      if (padBad) { fail++; note += ` PAD NOT TRANSPARENT ${padBad}px`; }
      if (!note) note = 'content+padding OK';
    } else note = 'no png source';
    console.log(`OK  ${name} ${t.width}x${t.height}  ${note}`);
  } catch (e) {
    fail++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
console.log(fail ? fail + ' FAILURES' : 'all OK');
'use strict';
const fs = require('fs');

// Tolerant reader for combat log files (spec 4.2.2):
//  * a trailing line without a newline is "incomplete": in incremental mode
//    it is held back until the next read; in final (one-shot) mode it is
//    emitted and flagged as a partial tail;
//  * the file shrinking under us (rotation or truncation) restarts the read
//    from the beginning and is reported, never silently dropped.
class LogReader {
  constructor(file, { incremental = true } = {}) {
    this.file = file;
    this.offset = 0;
    this.pending = '';
    this.incremental = incremental;
    this.truncations = 0;
    this.firstRead = false;
  }

  // Returns { lines, truncated, partialTail }. `lines` are newline-terminated
  // lines (plus, in final mode, the incomplete tail when requested).
  readNew() {
    let st;
    try {
      st = fs.statSync(this.file);
    } catch (e) {
      return { lines: [], truncated: false, partialTail: false, missing: true };
    }
    let truncated = false;
    if (!this.firstRead && st.size === 0) {
      this.firstRead = true;
      return { lines: [], truncated, partialTail: false };
    }
    this.firstRead = true;
    if (st.size < this.offset) {
      // Rotation/truncation: everything before is stale, start over.
      truncated = true;
      this.truncations++;
      this.offset = 0;
      this.pending = '';
    }
    const len = st.size - this.offset;
    if (len <= 0 && this.pending === '') {
      return { lines: [], truncated, partialTail: false };
    }
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(this.file, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, len, this.offset);
    } finally {
      fs.closeSync(fd);
    }
    this.offset += bytesRead;
    let text = this.pending + buf.toString('utf8');
    if (this.offset === bytesRead && this.pending === '' && text.charCodeAt(0) === 0xFEFF) {
      text = text.slice(1); // strip BOM on the first read
    }
    const nl = text.lastIndexOf('\n');
    let complete, tail;
    if (nl >= 0) {
      complete = text.slice(0, nl + 1);
      tail = text.slice(nl + 1);
    } else {
      complete = '';
      tail = text;
    }
    if (this.incremental) {
      this.pending = tail;
    } else {
      this.pending = '';
    }
    const lines = complete.split('\n')
      .map(l => l.endsWith('\r') ? l.slice(0, -1) : l)
      .filter(l => l !== '');
    const result = { lines, truncated, partialTail: false };
    if (!this.incremental && tail !== '') {
      result.lines.push(tail.endsWith('\r') ? tail.slice(0, -1) : tail);
      result.partialTail = true;
    }
    return result;
  }
}

// Collects every combat-log-like file of a directory (or a single file).
function collectLogFiles(target) {
  const st = fs.statSync(target);
  if (st.isFile()) return [target];
  if (!st.isDirectory()) throw new Error('not a file or directory: ' + target);
  return fs.readdirSync(target)
    .filter(n => /^WoWCombatLog.*\.txt$/i.test(n))
    .sort()
    .map(n => require('path').join(target, n));
}

module.exports = { LogReader, collectLogFiles };
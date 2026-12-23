'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LogReader, collectLogFiles } = require('../src/log-reader');

function tmpFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-log-'));
  const file = path.join(dir, 'WoWCombatLog.txt');
  fs.writeFileSync(file, content, 'utf8');
  return { dir, file };
}

test('incremental read holds back the incomplete tail', () => {
  const { file } = tmpFile('line1\nline2');
  const r = new LogReader(file, { incremental: true });
  let res = r.readNew();
  assert.deepStrictEqual(res.lines, ['line1']);
  assert.strictEqual(res.partialTail, false);
  fs.appendFileSync(file, '\nline3\nline4', 'utf8');
  res = r.readNew();
  assert.deepStrictEqual(res.lines, ['line2', 'line3']);
  // 'line4' has no trailing newline yet: it must stay pending, not be emitted.
  res = r.readNew();
  assert.deepStrictEqual(res.lines, []);
  fs.appendFileSync(file, '\n', 'utf8');
  res = r.readNew();
  assert.deepStrictEqual(res.lines, ['line4']);
  res = r.readNew();
  assert.deepStrictEqual(res.lines, []);
});

test('final mode emits the incomplete tail and flags it', () => {
  const { file } = tmpFile('line1\npartial-no-newline');
  const r = new LogReader(file, { incremental: false });
  const res = r.readNew();
  assert.deepStrictEqual(res.lines, ['line1', 'partial-no-newline']);
  assert.strictEqual(res.partialTail, true);
});

test('rotation/truncation restarts the read and is reported', () => {
  const { file } = tmpFile('old1\nold2\nold3\n');
  const r = new LogReader(file, { incremental: false });
  assert.deepStrictEqual(r.readNew().lines, ['old1', 'old2', 'old3']);
  // The file is replaced by a shorter one (rotation): re-read from scratch.
  fs.writeFileSync(file, 'new1\n', 'utf8');
  const r2 = new LogReader(file, { incremental: true });
  r2.offset = 100; // pretend we were mid-file before the rotation
  const res = r2.readNew();
  assert.strictEqual(res.truncated, true);
  assert.deepStrictEqual(res.lines, ['new1']);
});

test('missing file is reported, not thrown', () => {
  const r = new LogReader(path.join(os.tmpdir(), 'definitely-missing-rp.txt'));
  const res = r.readNew();
  assert.strictEqual(res.missing, true);
  assert.deepStrictEqual(res.lines, []);
});

test('CRLF and blank lines are normalized', () => {
  const { file } = tmpFile('a\r\n\r\nb\r\n');
  const r = new LogReader(file, { incremental: false });
  assert.deepStrictEqual(r.readNew().lines, ['a', 'b']);
});

test('collectLogFiles picks combat logs only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-dir-'));
  fs.writeFileSync(path.join(dir, 'WoWCombatLog.txt'), '');
  fs.writeFileSync(path.join(dir, 'WoWCombatLog-2.txt'), '');
  fs.writeFileSync(path.join(dir, 'notes.txt'), '');
  const files = collectLogFiles(dir);
  assert.strictEqual(files.length, 2);
  assert.ok(files.every(f => /WoWCombatLog/.test(f)));
});
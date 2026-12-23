'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseLuaFile, LuaDataError } = require('../src/lua-data');

test('literal tables, keys and positional values', () => {
  const { roots } = parseLuaFile([
    'RoutePaceDB = {',
    '  ["a"] = { 1, 2, 3 },',
    '  ["b"] = "x\\"y",',
    '  c = true,',
    '  d = false,',
    '  e = nil,',
    '  [1] = "one",',
    '  [2] = "two",',
    '}',
  ].join('\n'));
  const db = roots.RoutePaceDB;
  assert.deepStrictEqual(db.a, [1, 2, 3]);
  assert.strictEqual(db.b, 'x"y');
  assert.strictEqual(db.c, true);
  assert.strictEqual(db.d, false);
  assert.strictEqual(db.e, undefined);
  assert.deepStrictEqual(db[1], 'one');
  assert.deepStrictEqual(db[2], 'two');
});

test('integer-keyed tables become arrays, nested structures survive', () => {
  const { roots } = parseLuaFile('X = { history = { [1] = { ["runId"] = "r1" }, [2] = { ["runId"] = "r2" } } }');
  const hist = roots.X.history;
  assert.ok(Array.isArray(hist));
  assert.strictEqual(hist.length, 2);
  assert.strictEqual(hist[0].runId, 'r1');
  assert.strictEqual(hist[1].runId, 'r2');
});

test('comments: line and long block', () => {
  const { roots } = parseLuaFile([
    '-- a line comment',
    'X = { -- trailing',
    '  a = 1, -- another',
    '  --[[ block',
    '  comment ]]',
    '  b = 2,',
    '}',
  ].join('\n'));
  assert.strictEqual(roots.X.a, 1);
  assert.strictEqual(roots.X.b, 2);
});

test('string escapes and numbers', () => {
  const { roots } = parseLuaFile('X = { s = "a\\nb\\t\\\\q", h = 0x1F, f = 1.5e2, neg = -7 }');
  assert.strictEqual(roots.X.s, 'a\nb\t\\q');
  assert.strictEqual(roots.X.h, 31);
  assert.strictEqual(roots.X.f, 150);
  assert.strictEqual(roots.X.neg, -7);
});

test('functions are markers, not corruption', () => {
  const { roots } = parseLuaFile('X = { fn = function(a, b) if a then return b end end, ok = 1 }');
  assert.deepStrictEqual(roots.X.fn, { __lua: 'function' });
  assert.strictEqual(roots.X.ok, 1);
});

test('path assignments merge into one root', () => {
  const { roots } = parseLuaFile([
    'local _, RP = ...',
    'RP.Season = { dungeons = {} }',
    'RP.Season.dungeons[11] = { mapID = 239 }',
    'RP.L = "x";',
  ].join('\n'));
  assert.strictEqual(roots.RP.Season.dungeons[11].mapID, 239);
  assert.strictEqual(roots.RP.L, 'x');
});

test('keyword values in positional position (MDT object notes)', () => {
  // Real MythicDungeonTools data carries { 1, true, "LUST" } style lists:
  // true/false/nil without '=' are values, not keys.
  const { roots } = parseLuaFile('X = { ["d"] = { "137.9", 1, true, false, nil, "LUST" } }');
  assert.deepStrictEqual(roots.X.d, ['137.9', 1, true, false, undefined, 'LUST']);
  // a keyword immediately followed by '=' is still a named key
  const { roots: r2 } = parseLuaFile('Y = { truely = 1, ["nil"] = 2 }');
  assert.strictEqual(r2.Y.truely, 1);
  assert.strictEqual(r2.Y.nil, 2);
});

test('garbage fails loudly', () => {
  assert.throws(() => parseLuaFile('X = { , }'), LuaDataError);
  assert.throws(() => parseLuaFile('X = { a = }'), LuaDataError);
  assert.throws(() => parseLuaFile('!!! nonsense'), LuaDataError);
});
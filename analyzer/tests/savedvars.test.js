'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { historyFromDb } = require('../src/cli');
const { parseLuaFile } = require('../src/lua-data');

test('historyFromDb: current schema keeps history entries with a start time', () => {
  const db = {
    history: [
      { runId: 'a', startServer: 100, endServer: 200 },
      { runId: 'b' }, // no startServer -> dropped
      null,
    ],
  };
  const runs = historyFromDb(db);
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].runId, 'a');
});

test('historyFromDb: legacy single-run schema converts to one entry', () => {
  const db = {
    run: {
      startServer: 1797978923, updated: 1797979405, dungeonIdx: 160,
      timeLimit: 2040, challenge: true, presetUid: 'ufA3HPIxxKG',
      finished: false, current: 3,
    },
  };
  const runs = historyFromDb(db);
  assert.strictEqual(runs.length, 1);
  const r = runs[0];
  assert.strictEqual(r.runId, 'legacy-1797978923');
  assert.strictEqual(r.startServer, 1797978923);
  assert.strictEqual(r.endServer, 1797979405); // updated acts as the end
  assert.strictEqual(r.dungeonIdx, 160);
  assert.strictEqual(r.timeLimit, 2040);
  assert.strictEqual(r.challenge, true);
  assert.strictEqual(r.legacy, true);
  assert.strictEqual(r.finished, false);
});

test('historyFromDb: legacy run without a later update has no end', () => {
  const runs = historyFromDb({ run: { startServer: 500, updated: 500 } });
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].endServer, null);
});

test('historyFromDb: empty, null and unknown schemas return no runs', () => {
  assert.deepStrictEqual(historyFromDb(null), []);
  assert.deepStrictEqual(historyFromDb({}), []);
  assert.deepStrictEqual(historyFromDb({ settings: {} }), []);
  assert.deepStrictEqual(historyFromDb({ history: [] }), []);
});

test('historyFromDb: parses a real legacy SavedVariables file shape', () => {
  const text = [
    'RoutePaceDB = {',
    '["lastDungeonIdx"] = 160,',
    '["run"] = {',
    '["challenge"] = true,',
    '["finished"] = false,',
    '["presetUid"] = "ufA3HPIxxKG",',
    '["updated"] = 1797979405,',
    '["dungeonIdx"] = 160,',
    '["startServer"] = 1797978923,',
    '["timeLimit"] = 2040,',
    '},',
    '}',
  ].join('\n');
  const { roots } = parseLuaFile(text);
  const runs = historyFromDb(roots.RoutePaceDB);
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].runId, 'legacy-1797978923');
  assert.strictEqual(runs[0].dungeonIdx, 160);
});
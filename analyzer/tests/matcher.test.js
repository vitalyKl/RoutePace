'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { matchRuns, scorePair, MIN_SCORE } = require('../src/run-matcher');

function fakeNpcMap() {
  const mk = (entries) => {
    const byName = new Map();
    for (const [name, meta] of entries) byName.set(name.toLowerCase(), { name, ...meta });
    return { dungeons: { 1: { mapID: null, total: 0, byName } } };
  };
  return mk([
    ['Boss A', { isBoss: true, forces: 0 }],
    ['Boss B', { isBoss: true, forces: 0 }],
  ]);
}

const SEG_START = 1797786000000;
const SEG_END = 1797786360000;

function seg(id, extra = {}) {
  return {
    id,
    firstEpoch: SEG_START,
    lastEpoch: SEG_END,
    encounters: [{ phase: 'end', name: 'Boss A', encounterId: 1 }],
    ...extra,
  };
}

test('time + boss evidence produce a deterministic match', () => {
  const npcMap = fakeNpcMap();
  const run = { runId: 'r1', dungeonIdx: 1, startServer: (SEG_START - 60000) / 1000, endServer: (SEG_END + 60000) / 1000 };
  const s = scorePair(run, seg('s1'), npcMap);
  // 1/2 bosses matched, full time overlap
  assert.ok(Math.abs(s.bossScore - 0.5) < 1e-9);
  assert.ok(Math.abs(s.timeScore - 1) < 1e-9);
  assert.ok(Math.abs(s.score - 0.7) < 1e-9);
  const res = matchRuns([run], [seg('s1')], npcMap);
  assert.strictEqual(res.matches.length, 1);
  assert.strictEqual(res.matches[0].segment.id, 's1');
  assert.strictEqual(res.review.length, 0);
});

test('equal-scoring candidates go to review, never auto-merge', () => {
  const npcMap = fakeNpcMap();
  const run = { runId: 'r1', dungeonIdx: 1, startServer: (SEG_START - 60000) / 1000, endServer: (SEG_END + 60000) / 1000 };
  const res = matchRuns([run], [seg('s1'), seg('s2')], npcMap);
  assert.strictEqual(res.matches.length, 0);
  assert.strictEqual(res.review.length, 1);
  assert.strictEqual(res.review[0].candidates.length, 2);
});

test('no overlap and no boss evidence stays below the threshold', () => {
  const npcMap = fakeNpcMap();
  const run = { runId: 'r1', dungeonIdx: 1, startServer: (SEG_START + 86400000) / 1000, endServer: (SEG_END + 86400000) / 1000 };
  const s = scorePair(run, seg('s1'), npcMap);
  assert.ok(s.score < MIN_SCORE);
  const res = matchRuns([run], [seg('s1')], npcMap);
  assert.strictEqual(res.matches.length, 0);
  assert.strictEqual(res.unmatchedRuns.length, 1);
  assert.strictEqual(res.unmatchedSegments.length, 1);
});
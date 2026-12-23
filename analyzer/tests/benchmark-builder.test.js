'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildBenchmark, toLuaBenchmark, tierOf, forcesAt, median4 } = require('../src/benchmark-builder');

test('tierOf maps only the three keystone tiers', () => {
  assert.strictEqual(tierOf('+3'), 3);
  assert.strictEqual(tierOf('+2'), 2);
  assert.strictEqual(tierOf('+1'), 1);
  assert.strictEqual(tierOf('completed'), null);
  assert.strictEqual(tierOf('abandoned'), null);
  assert.strictEqual(tierOf(undefined), null);
});

test('forcesAt: step function over a sorted timeline', () => {
  const tl = [{ t: 100, forces: 5 }, { t: 200, forces: 15 }, { t: 300, forces: 20 }];
  assert.strictEqual(forcesAt(tl, 0), 0);
  assert.strictEqual(forcesAt(tl, 99), 0);
  assert.strictEqual(forcesAt(tl, 100), 5);
  assert.strictEqual(forcesAt(tl, 150), 5);
  assert.strictEqual(forcesAt(tl, 250), 15);
  assert.strictEqual(forcesAt(tl, 9999), 20);
  assert.strictEqual(forcesAt([], 100), 0);
});

test('median4: odd, even and rounding', () => {
  assert.strictEqual(median4([0.1, 0.2, 0.3]), 0.2);
  assert.strictEqual(median4([0.1, 0.3]), 0.2); // even: mean of middles
  assert.strictEqual(median4([0.123456]), 0.1235); // rounded to 4 decimals
  assert.strictEqual(median4([]), 0);
});

function rec(runId, dungeonIdx, required, points) {
  return {
    match: { runId },
    dungeonIdx,
    attribution: {
      timeline: points.map(([t, forces]) => ({ t, forces })),
      forces: { required },
    },
  };
}

test('buildBenchmark: median curves per dungeon and tier', () => {
  const start = 1797785400; // fixture run start (seconds)
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 180, startServer: start },
    { runId: 'b', outcome: '+2', timeLimit: 180, startServer: start },
    { runId: 'c', outcome: '+3', timeLimit: 180, startServer: start },
    { runId: 'd', outcome: 'abandoned', timeLimit: 180, startServer: start },
  ];
  const records = [
    // run a: 10 forces at t=60, 30 at t=120
    rec('a', 11, 100, [[(start + 60) * 1000, 10], [(start + 120) * 1000, 30]]),
    // run b: 20 at t=60, 40 at t=120 -> medians: 15/100, 35/100
    rec('b', 11, 100, [[(start + 60) * 1000, 20], [(start + 120) * 1000, 40]]),
    // run c (+3 tier): 50 at t=60
    rec('c', 11, 100, [[(start + 60) * 1000, 50]]),
    // run d: abandoned -> excluded entirely
    rec('d', 11, 100, [[(start + 60) * 1000, 90]]),
  ];
  const { benchmark, stats } = buildBenchmark(records, runs, { checkpointSec: 60 });
  assert.deepStrictEqual(benchmark[11][2], { 60: 0.15, 120: 0.35, 180: 0.35 });
  assert.deepStrictEqual(benchmark[11][3], { 60: 0.5, 120: 0.5, 180: 0.5 });
  assert.strictEqual(benchmark[11][1], undefined);
  assert.strictEqual(stats.skipped.noTier, 1); // run d
  assert.strictEqual(stats.dungeons, 1);
});

test('buildBenchmark: skips unmatched records and runs without limits', () => {
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 0, startServer: 100 },
    { runId: 'b', outcome: '+2', timeLimit: 120, startServer: 100 },
  ];
  const records = [
    rec('missing', 11, 100, []),       // no such run
    rec('a', 11, 100, []),             // no time limit
    rec('b', 11, 0, []),               // no required forces
    rec(null, 11, 100, []),            // hmm: rec() with null runId -> match.runId null
  ];
  const { benchmark, stats } = buildBenchmark(records, runs, { checkpointSec: 60 });
  assert.strictEqual(stats.skipped.noRun, 1);
  assert.strictEqual(stats.skipped.noLimit, 1);
  assert.strictEqual(stats.skipped.noMatch, 1);
  assert.strictEqual(stats.skipped.noForces, 1);
  assert.deepStrictEqual(benchmark, {});
});

test('toLuaBenchmark: deterministic layout, empty case', () => {
  const lua = toLuaBenchmark({ 11: { 2: { 60: 0.15, 120: 0.35 }, 3: { 60: 0.5 } } },
    { source: 'test', checkpointSec: 60, generated: '2026-12-23' });
  assert.match(lua, /RP\.Benchmark = \{/);
  assert.match(lua, /\[11\] = \{/);
  // tier 3 before tier 2? No: fixed order 3, 2, 1
  const i3 = lua.indexOf('[3] = {');
  const i2 = lua.indexOf('[2] = {');
  assert.ok(i3 > -1 && i2 > -1 && i3 < i2, 'tier 3 listed before tier 2');
  assert.match(lua, /\[60\] = 0\.5,/);
  assert.match(lua, /\[120\] = 0\.35,/);
  const empty = toLuaBenchmark({}, {});
  assert.strictEqual(empty.trim().split('\n').pop(), 'RP.Benchmark = {}');
});
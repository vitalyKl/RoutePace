'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  buildBenchmark, toLuaBenchmark, tierOf, forcesAt, median4, percentile4,
} = require('../src/benchmark-builder');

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

test('percentile4: interpolation, endpoints and rounding', () => {
  assert.strictEqual(percentile4([0.1, 0.2, 0.3], 0), 0.1);   // minimum
  assert.strictEqual(percentile4([0.1, 0.2, 0.3], 50), 0.2);  // median
  assert.strictEqual(percentile4([0.1, 0.2, 0.3], 100), 0.3); // maximum
  // even sample: linear interpolation between the two middles
  assert.strictEqual(percentile4([0.1, 0.2], 50), 0.15);
  // P10 of [0.1, 0.2] -> idx 0.1 -> 0.1 + 0.1*0.1
  assert.strictEqual(percentile4([0.1, 0.2], 10), 0.11);
  assert.strictEqual(percentile4([], 10), 0);
  assert.strictEqual(percentile4([0.123456], 10), 0.1235);
  // out-of-range p is clamped, never errors
  assert.strictEqual(percentile4([0.5], -5), 0.5);
  assert.strictEqual(percentile4([0.5], 150), 0.5);
});

function rec(runId, dungeonIdx, required, points, quality) {
  return {
    match: { runId },
    dungeonIdx,
    attribution: {
      timeline: points.map(([t, forces]) => ({ t, forces })),
      forces: { required },
    },
    quality: quality || {},
  };
}

test('buildBenchmark: slow-tail (P10) curves per dungeon and tier', () => {
  const start = 1797785400; // fixture run start (seconds)
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 180, startServer: start, elapsed: 170 },
    { runId: 'b', outcome: '+2', timeLimit: 180, startServer: start, elapsed: 150 },
    { runId: 'c', outcome: '+3', timeLimit: 180, startServer: start, elapsed: 100 },
    { runId: 'd', outcome: 'abandoned', timeLimit: 180, startServer: start },
  ];
  const records = [
    // run a: 10 forces at t=60, 30 at t=120
    rec('a', 11, 100, [[(start + 60) * 1000, 10], [(start + 120) * 1000, 30]]),
    // run b: 20 at t=60, 40 at t=120 -> P10 of [0.1,0.2]=0.11, [0.3,0.4]=0.31
    rec('b', 11, 100, [[(start + 60) * 1000, 20], [(start + 120) * 1000, 40]]),
    // run c (+3 tier): 50 at t=60
    rec('c', 11, 100, [[(start + 60) * 1000, 50]]),
    // run d: abandoned -> excluded entirely
    rec('d', 11, 100, [[(start + 60) * 1000, 90]]),
  ];
  const { benchmark, stats, stats_summary } = buildBenchmark(records, runs,
    { checkpointSec: 60, minSamples: 2 });
  assert.deepStrictEqual(benchmark[11][2], { 60: 0.11, 120: 0.31, 180: 0.31 });
  assert.deepStrictEqual(benchmark[11][3], { 60: 0.5, 120: 0.5, 180: 0.5 });
  assert.strictEqual(benchmark[11][1], undefined);
  assert.strictEqual(stats_summary.skipped.noTier, 1); // run d
  assert.strictEqual(stats_summary.dungeons, 1);
  // sample stats: n, worst completion, insufficient flag
  assert.deepStrictEqual(stats[11][2], { n: 2, worstSec: 170, insufficient: false });
  assert.deepStrictEqual(stats[11][3], { n: 1, worstSec: 100, insufficient: true });
});

test('buildBenchmark: configurable tail percentile', () => {
  const start = 1000;
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 120, startServer: start },
    { runId: 'b', outcome: '+2', timeLimit: 120, startServer: start },
  ];
  const records = [
    rec('a', 11, 100, [[(start + 60) * 1000, 10]]),
    rec('b', 11, 100, [[(start + 60) * 1000, 30]]),
  ];
  const p10 = buildBenchmark(records, runs, { checkpointSec: 60, tailPercentile: 10, minSamples: 2 });
  const p90 = buildBenchmark(records, runs, { checkpointSec: 60, tailPercentile: 90, minSamples: 2 });
  assert.strictEqual(p10.benchmark[11][2][60], 0.12); // 0.1 + 0.2*0.1
  assert.strictEqual(p90.benchmark[11][2][60], 0.28); // 0.3 - 0.2*0.1
  assert.strictEqual(p10.raw[11][2][60].median, 0.2); // raw aggregates kept
  assert.deepStrictEqual(p10.raw[11][2][60].values, [0.1, 0.3]);
});

test('buildBenchmark: curve is monotonic even when the raw tail dips', () => {
  const start = 1000;
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 120, startServer: start },
    { runId: 'b', outcome: '+2', timeLimit: 120, startServer: start },
  ];
  const records = [
    rec('a', 11, 100, [[(start + 60) * 1000, 50], [(start + 120) * 1000, 20]]),
    rec('b', 11, 100, [[(start + 60) * 1000, 60], [(start + 120) * 1000, 30]]),
  ];
  const { benchmark, raw } = buildBenchmark(records, runs,
    { checkpointSec: 60, tailPercentile: 10, minSamples: 2 });
  // raw P10 dips from 0.51 to 0.21, the published curve must not follow down
  assert.strictEqual(raw[11][2][120].percentile, 0.21);
  assert.strictEqual(benchmark[11][2][60], 0.51);
  assert.strictEqual(benchmark[11][2][120], 0.51);
});

test('buildBenchmark: skips unmatched, limitless, forceless and truncated records', () => {
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 0, startServer: 100 },
    { runId: 'b', outcome: '+2', timeLimit: 120, startServer: 100 },
  ];
  const records = [
    rec('missing', 11, 100, []),            // no such run
    rec('a', 11, 100, []),                  // no time limit
    rec('b', 11, 0, []),                    // no required forces
    rec(null, 11, 100, []),                 // no match at all
    rec('b', 11, 100, [], { truncated: true }), // technically incomplete
  ];
  const { benchmark, stats_summary } = buildBenchmark(records, runs,
    { checkpointSec: 60, minSamples: 1 });
  assert.strictEqual(stats_summary.skipped.noRun, 1);
  assert.strictEqual(stats_summary.skipped.noLimit, 1);
  assert.strictEqual(stats_summary.skipped.noMatch, 1);
  assert.strictEqual(stats_summary.skipped.noForces, 1);
  assert.strictEqual(stats_summary.skipped.incomplete, 1);
  assert.deepStrictEqual(benchmark, {});
});

test('buildBenchmark: deterministic - same records, same output', () => {
  const start = 1000;
  const runs = [
    { runId: 'a', outcome: '+2', timeLimit: 180, startServer: start, elapsed: 160 },
    { runId: 'b', outcome: '+2', timeLimit: 180, startServer: start, elapsed: 140 },
    { runId: 'c', outcome: '+1', timeLimit: 180, startServer: start, elapsed: 175 },
  ];
  const records = [
    rec('a', 11, 100, [[(start + 60) * 1000, 10], [(start + 120) * 1000, 40]]),
    rec('b', 11, 100, [[(start + 60) * 1000, 20], [(start + 120) * 1000, 30]]),
    rec('c', 11, 100, [[(start + 60) * 1000, 60]]),
  ];
  const opts = { checkpointSec: 60, minSamples: 2 };
  const one = buildBenchmark(records, runs, opts);
  const two = buildBenchmark(records.slice().reverse(), runs.slice().reverse(), opts);
  assert.deepStrictEqual(one.benchmark, two.benchmark);
  assert.deepStrictEqual(one.stats, two.stats);
  assert.strictEqual(toLuaBenchmark(one, { generated: 'x' }), toLuaBenchmark(two, { generated: 'x' }));
});

test('toLuaBenchmark: v2 layout - meta, curves, stats; deterministic order', () => {
  const result = {
    benchmark: { 11: { 3: { 60: 0.5 }, 2: { 60: 0.15, 120: 0.35 } } },
    stats: {
      11: {
        3: { n: 4, worstSec: 90, insufficient: false },
        2: { n: 2, worstSec: 150, insufficient: true },
      },
    },
  };
  const lua = toLuaBenchmark(result, {
    source: 'test', season: '12.0', generated: '2026-12-23',
    checkpointSec: 60, tailPercentile: 10, minSamples: 3,
  });
  assert.match(lua, /RP\.Benchmark = \{/);
  assert.match(lua, /local _, RP = \.\.\./, 'namespace is received as a chunk argument');
  assert.match(lua, /version = 2,/);
  assert.match(lua, /season = "12\.0",/);
  assert.match(lua, /curves = \{/);
  assert.match(lua, /stats = \{/);
  assert.match(lua, /\[11\] = \{/);
  // tier 3 before tier 2 (fixed order 3, 2, 1)
  const i3 = lua.indexOf('[3] = {');
  const i2 = lua.indexOf('[2] = {');
  assert.ok(i3 > -1 && i2 > -1 && i3 < i2, 'tier 3 listed before tier 2');
  assert.match(lua, /\[60\] = 0\.5,/);
  assert.match(lua, /n = 4, worstSec = 90, insufficient = false/);
  assert.match(lua, /n = 2, worstSec = 150, insufficient = true/);
  // comments document the aggregation parameters
  assert.match(lua, /Slow-tail P10/);
  assert.match(lua, /Minimum sample size: 3/);
  const empty = toLuaBenchmark({ benchmark: {}, stats: {} }, {});
  assert.strictEqual(empty.trim().split('\n').pop(), 'RP.Benchmark = {}');
});
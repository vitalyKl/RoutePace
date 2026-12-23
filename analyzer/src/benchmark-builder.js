'use strict';

// Benchmark builder (spec stage 2): turns normalized analyzer records into
// slow-tail pace curves per dungeon and outcome tier (+3/+2/+1).
//
// A curve answers: "at N seconds into the run, what share of the enemy
// forces had a <tier> run in the slow tail of successful completions
// already killed?" Aggregation follows spec 4.3.3:
//   * the base curve is the configurable slow-tail percentile of the force
//     share at each checkpoint (default P10 - the slow ~10% of runs);
//   * the curve is then made monotonic (cumulative forces never decrease,
//     spec 4.3.4); the raw per-point aggregates are kept in the JSON output
//     so smoothing is always applied on top of saved data;
//   * the absolute slowest valid completion per dungeon+tier is preserved
//     as a separate extreme example (stats.worstSec);
//   * technically truncated records are excluded (spec 4.3.3);
//   * below the minimum sample size the curve is flagged `insufficient`
//     and the HUD must present it as such, never as a reliable deviation.
// Everything is deterministic: the same records always produce the same
// BenchmarkData.lua.

// Outcome string -> tier number. Only the three keystone tiers form curves.
function tierOf(outcome) {
  if (outcome === '+3') return 3;
  if (outcome === '+2') return 2;
  if (outcome === '+1') return 1;
  return null;
}

// Cumulative forces at an epoch from a sorted [{ t, forces }] timeline:
// the value of the last point at or before the epoch, 0 before the first.
function forcesAt(timeline, epochMs) {
  let lo = 0, hi = timeline.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t <= epochMs) { best = timeline[mid].forces; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

// Median of a sample list, rounded to 4 decimals. Even counts average the
// two middle values - deterministic, no randomness anywhere. Kept for the
// aggregate JSON output and for reference; the curve itself uses the
// slow-tail percentile below.
function median4(values) {
  const s = values.slice().sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  const v = n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  return Number(v.toFixed(4));
}

// Percentile with linear interpolation between order statistics, rounded
// to 4 decimals. p=0 -> minimum, p=50 -> median, p=100 -> maximum.
// Deterministic: sorted sample + fixed interpolation, no randomness.
function percentile4(values, p) {
  const s = values.slice().sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  if (n === 1) return Number(s[0].toFixed(4));
  const idx = (Math.min(100, Math.max(0, p)) / 100) * (n - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  const v = s[lo] + (s[hi] - s[lo]) * (idx - lo);
  return Number(v.toFixed(4));
}

// records: analyzer record JSONs; runs: history entries from SavedVariables.
// opts: { checkpointSec, tailPercentile, minSamples }.
// Returns { benchmark, stats, raw }:
//   benchmark[dungeon][tier][sec] = slow-tail force share (monotonic);
//   stats[dungeon][tier] = { n, worstSec, insufficient };
//   raw[dungeon][tier][sec] = { n, values, min, max, median, percentile }.
function buildBenchmark(records, runs, opts = {}) {
  const checkpoint = opts.checkpointSec > 0 ? opts.checkpointSec : 60;
  const tail = opts.tailPercentile != null && opts.tailPercentile >= 0
    && opts.tailPercentile <= 100 ? opts.tailPercentile : 10;
  const minSamples = opts.minSamples != null && opts.minSamples > 0 ? opts.minSamples : 3;

  const runById = new Map();
  for (const r of runs) if (r && r.runId) runById.set(r.runId, r);

  const skipped = { noMatch: 0, noRun: 0, noTier: 0, noLimit: 0, noForces: 0, incomplete: 0 };
  // dungeon -> tier -> sec -> { values: number[], elapsed: number[] }
  const samples = new Map();

  for (const rec of records) {
    const runId = rec && rec.match && rec.match.runId;
    if (!runId) { skipped.noMatch++; continue; }
    const run = runById.get(runId);
    if (!run) { skipped.noRun++; continue; }
    // Spec 4.3.3: technically incomplete records never enter the sample.
    if (rec.quality && rec.quality.truncated) { skipped.incomplete++; continue; }
    const tier = tierOf(run.outcome);
    if (!tier) { skipped.noTier++; continue; }
    const limit = Number(run.timeLimit) || 0;
    if (limit <= 0) { skipped.noLimit++; continue; }
    const required = rec.attribution && rec.attribution.forces && rec.attribution.forces.required;
    if (!required || required <= 0) { skipped.noForces++; continue; }
    const timeline = (rec.attribution && rec.attribution.timeline) || [];
    const startServer = Number(run.startServer) || 0;
    const dungeon = rec.dungeonIdx != null ? rec.dungeonIdx : run.dungeonIdx;
    if (dungeon == null) { skipped.noForces++; continue; }

    let byTier = samples.get(dungeon);
    if (!byTier) { byTier = new Map(); samples.set(dungeon, byTier); }
    let bySec = byTier.get(tier);
    if (!bySec) { bySec = new Map(); byTier.set(tier, bySec); }

    for (let t = checkpoint; t <= limit; t += checkpoint) {
      const forces = forcesAt(timeline, (startServer + t) * 1000);
      const frac = Math.min(1, Math.max(0, forces / required));
      const cell = bySec.get(t) || { values: [], elapsed: [] };
      cell.values.push(frac);
      if (run.elapsed != null) cell.elapsed.push(Number(run.elapsed));
      bySec.set(t, cell);
    }
  }

  // Percentile per point, then monotonic fix-up (spec 4.3.4: the curve must
  // never decrease - cumulative forces cannot go back). Raw aggregates are
  // preserved in `raw` before any smoothing.
  const benchmark = {};
  const stats = {};
  const raw = {};
  for (const [dungeon, byTier] of samples) {
    benchmark[dungeon] = {};
    stats[dungeon] = {};
    raw[dungeon] = {};
    for (const [tier, bySec] of byTier) {
      const secs = [...bySec.keys()].sort((a, b) => a - b);
      const curve = {};
      const rawTier = {};
      let running = 0;
      for (const sec of secs) {
        const cell = bySec.get(sec);
        const pct = percentile4(cell.values, tail);
        running = Math.max(running, pct);
        curve[sec] = running;
        rawTier[sec] = {
          n: cell.values.length,
          values: cell.values.slice().sort((a, b) => a - b),
          min: Number(Math.min(...cell.values).toFixed(4)),
          max: Number(Math.max(...cell.values).toFixed(4)),
          median: median4(cell.values),
          percentile: pct,
        };
      }
      // Absolute slowest valid completion as a separate extreme example.
      const elapsedPool = [];
      for (const sec of secs) elapsedPool.push(...bySec.get(sec).elapsed);
      const worstSec = elapsedPool.length > 0 ? Math.max(...elapsedPool) : null;
      const n = secs.length > 0 ? bySec.get(secs[0]).values.length : 0;
      benchmark[dungeon][tier] = curve;
      raw[dungeon][tier] = rawTier;
      stats[dungeon][tier] = { n, worstSec, insufficient: n < minSamples };
    }
  }
  const dungeons = Object.keys(benchmark).length;
  return {
    benchmark, stats, raw,
    meta: { checkpointSec: checkpoint, tailPercentile: tail, minSamples },
    stats_summary: { records: records.length, skipped, dungeons },
  };
}

// Deterministic Lua serialization (snapshot schema v2): meta at the root,
// then curves and stats. Dungeons ascending, tiers 3->1, checkpoints
// ascending. Fractions print via the shortest round-trip form. An empty
// benchmark still produces a valid loadable file (RP.Benchmark = {}).
function toLuaBenchmark(result, meta = {}) {
  const benchmark = result && result.benchmark ? result.benchmark : result;
  const stats = (result && result.stats) || {};
  const lines = [];
  lines.push('-- BenchmarkData.lua');
  lines.push('-- Generated by tools/build_benchmark.js - do not edit by hand.');
  if (meta.source) lines.push('-- Source: ' + meta.source);
  if (meta.season) lines.push('-- Season: ' + meta.season);
  if (meta.checkpointSec) {
    lines.push(`-- Checkpoint step: ${meta.checkpointSec} s. Slow-tail P${meta.tailPercentile != null ? meta.tailPercentile : 10} over recorded runs, made monotonic.`);
  }
  if (meta.minSamples != null) lines.push(`-- Minimum sample size: ${meta.minSamples} (curves below it are flagged insufficient).`);
  if (meta.generated) lines.push('-- Generated: ' + meta.generated);
  // Addon files receive the shared namespace as a chunk argument (see the
  // .toc load order); a bare RP global would be nil both in-game and in
  // the headless smoke run.
  lines.push('');
  lines.push('local _, RP = ...');
  lines.push('');
  const dungeons = Object.keys(benchmark).map(Number).sort((a, b) => a - b);
  if (dungeons.length === 0) {
    lines.push('RP.Benchmark = {}');
    return lines.join('\n') + '\n';
  }
  lines.push('RP.Benchmark = {');
  lines.push('  version = 2,');
  if (meta.season) lines.push(`  season = "${String(meta.season).replace(/"/g, '\\"')}",`);
  if (meta.generated) lines.push(`  generated = "${String(meta.generated)}",`);
  if (meta.checkpointSec) lines.push(`  checkpointSec = ${meta.checkpointSec},`);
  if (meta.tailPercentile != null) lines.push(`  tailPercentile = ${meta.tailPercentile},`);
  if (meta.minSamples != null) lines.push(`  minSamples = ${meta.minSamples},`);
  lines.push('  curves = {');
  for (const d of dungeons) {
    lines.push(`    [${d}] = {`);
    for (const tier of [3, 2, 1]) {
      const curve = benchmark[d][tier];
      if (!curve) continue;
      lines.push(`      [${tier}] = {`);
      for (const sec of Object.keys(curve).map(Number).sort((a, b) => a - b)) {
        lines.push(`        [${sec}] = ${String(curve[sec])},`);
      }
      lines.push('      },');
    }
    lines.push('    },');
  }
  lines.push('  },');
  lines.push('  stats = {');
  for (const d of dungeons) {
    lines.push(`    [${d}] = {`);
    for (const tier of [3, 2, 1]) {
      const st = stats[d] && stats[d][tier];
      if (!st) continue;
      const parts = [`n = ${st.n}`];
      if (st.worstSec != null) parts.push(`worstSec = ${st.worstSec}`);
      parts.push(`insufficient = ${st.insufficient ? 'true' : 'false'}`);
      lines.push(`      [${tier}] = { ${parts.join(', ')} },`);
    }
    lines.push('    },');
  }
  lines.push('  },');
  lines.push('}');
  return lines.join('\n') + '\n';
}

module.exports = { buildBenchmark, toLuaBenchmark, tierOf, forcesAt, median4, percentile4 };
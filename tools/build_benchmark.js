'use strict';
// CLI wrapper: builds BenchmarkData.lua from analyzer records + run history.
//
//   node tools/build_benchmark.js --records <analyzer/out/records> \
//       --savedvars <World of Warcraft/.../RoutePace.lua> \
//       [--out BenchmarkData.lua] [--checkpoint 60] [--tail 10] \
//       [--min-samples 3] [--season <label>] [--aggregate <file.json>]
//
// The heavy lifting lives in analyzer/src/benchmark-builder.js (unit tested);
// this file only wires files together. Besides BenchmarkData.lua it writes a
// JSON aggregate with the raw per-point samples (spec 4.3.4: smoothing is
// only applied on top of saved aggregates), by default next to the Lua file.

const fs = require('fs');
const path = require('path');
const { buildBenchmark, toLuaBenchmark } = require('../analyzer/src/benchmark-builder');
const { historyFromDb } = require('../analyzer/src/cli');
const { parseLuaFile } = require('../analyzer/src/lua-data');

function parseArgs(argv) {
  const args = {
    out: path.join(__dirname, '..', 'BenchmarkData.lua'),
    checkpoint: 60,
    tail: 10,
    minSamples: 3,
    season: 'current',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--records') args.records = next();
    else if (a === '--savedvars') args.savedvars = next();
    else if (a === '--out') args.out = next();
    else if (a === '--checkpoint') args.checkpoint = Number(next());
    else if (a === '--tail') args.tail = Number(next());
    else if (a === '--min-samples') args.minSamples = Number(next());
    else if (a === '--season') args.season = next();
    else if (a === '--aggregate') args.aggregate = next();
    else throw new Error('unknown option: ' + a);
  }
  if (!args.records || !args.savedvars) {
    throw new Error('usage: node tools/build_benchmark.js --records <dir> --savedvars <RoutePace.lua> [options]');
  }
  return args;
}

function loadRecords(dir) {
  const st = fs.statSync(dir);
  const files = st.isFile() ? [dir]
    : fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort().map(n => path.join(dir, n));
  const records = [];
  for (const f of files) {
    if (f.endsWith('index.json') || f.endsWith('report.json')) continue;
    try { records.push(JSON.parse(fs.readFileSync(f, 'utf8'))); }
    catch { console.error('skipping unreadable record: ' + f); }
  }
  return records;
}

// Accepts both the current history schema and the legacy single-run schema
// (same loader the analyzer CLI uses).
function loadHistory(savedvarsFile) {
  const { roots } = parseLuaFile(fs.readFileSync(savedvarsFile, 'utf8'));
  const dbName = Object.keys(roots)[0];
  return historyFromDb(dbName && roots[dbName]);
}

function main(argv) {
  const args = parseArgs(argv);
  const records = loadRecords(args.records);
  const runs = loadHistory(args.savedvars);
  if (records.length === 0) console.error('no analyzer records found in ' + args.records);
  if (runs.length === 0) console.error('no run history in ' + args.savedvars);

  const result = buildBenchmark(records, runs, {
    checkpointSec: args.checkpoint,
    tailPercentile: args.tail,
    minSamples: args.minSamples,
  });
  const { benchmark, stats, raw, meta, stats_summary } = result;
  const generated = new Date().toISOString().slice(0, 10);

  const lua = toLuaBenchmark(result, {
    source: `${records.length} record(s), ${runs.length} history run(s)`,
    season: args.season,
    generated,
    checkpointSec: meta.checkpointSec,
    tailPercentile: meta.tailPercentile,
    minSamples: meta.minSamples,
  });
  fs.writeFileSync(args.out, lua, 'utf8');

  // Raw aggregates next to the Lua snapshot (spec 4.3.4): everything the
  // curves were computed from, so a rebuild is always auditable.
  const aggregatePath = args.aggregate || path.join(path.dirname(args.out), 'benchmark-aggregate.json');
  fs.writeFileSync(aggregatePath, JSON.stringify({
    generated,
    season: args.season,
    meta,
    skipped: stats_summary.skipped,
    curves: benchmark,
    sampleStats: stats,
    raw,
  }, null, 2), 'utf8');

  const skipped = stats_summary.skipped;
  console.log(`BenchmarkData: ${stats_summary.dungeons} dungeon(s), checkpoints every ${meta.checkpointSec}s, slow-tail P${meta.tailPercentile}, min samples ${meta.minSamples}`);
  console.log(`  records used: ${records.length - skipped.noMatch - skipped.noRun - skipped.noTier - skipped.noLimit - skipped.noForces - skipped.incomplete}`);
  console.log(`  skipped: unmatched=${skipped.noMatch} no-run=${skipped.noRun} no-tier=${skipped.noTier} no-limit=${skipped.noLimit} no-forces=${skipped.noForces} incomplete=${skipped.incomplete}`);
  for (const d of Object.keys(benchmark).map(Number).sort((a, b) => a - b)) {
    for (const tier of [3, 2, 1]) {
      const st = stats[d] && stats[d][tier];
      if (!st) continue;
      console.log(`  dungeon ${d} +${tier}: n=${st.n}${st.insufficient ? ' INSUFFICIENT' : ''}` +
        (st.worstSec != null ? `, slowest ${st.worstSec}s` : ''));
    }
  }
  console.log(`  written: ${args.out}`);
  console.log(`  aggregate: ${aggregatePath}`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error('error: ' + e.message);
    process.exit(1);
  }
}

module.exports = { main, parseArgs, loadRecords, loadHistory };
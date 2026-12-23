'use strict';
// CLI wrapper: builds BenchmarkData.lua from analyzer records + run history.
//
//   node tools/build_benchmark.js --records <analyzer/out/records> \
       --savedvars <World of Warcraft/.../RoutePace.lua> [--out BenchmarkData.lua]
//
// The heavy lifting lives in analyzer/src/benchmark-builder.js (unit tested);
// this file only wires files together.

const fs = require('fs');
const path = require('path');
const { buildBenchmark, toLuaBenchmark } = require('../analyzer/src/benchmark-builder');
const { parseLuaFile } = require('../analyzer/src/lua-data');

function parseArgs(argv) {
  const args = {
    out: path.join(__dirname, '..', 'BenchmarkData.lua'),
    checkpoint: 60,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--records') args.records = next();
    else if (a === '--savedvars') args.savedvars = next();
    else if (a === '--out') args.out = next();
    else if (a === '--checkpoint') args.checkpoint = Number(next());
    else throw new Error('unknown option: ' + a);
  }
  if (!args.records || !args.savedvars) {
    throw new Error('usage: node tools/build_benchmark.js --records <dir> --savedvars <RoutePace.lua> [--out <file>] [--checkpoint <sec>]');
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

function loadHistory(savedvarsFile) {
  const { roots } = parseLuaFile(fs.readFileSync(savedvarsFile, 'utf8'));
  const dbName = Object.keys(roots)[0];
  const db = dbName && roots[dbName];
  const history = db && Array.isArray(db.history) ? db.history : [];
  return history.filter(r => r && r.runId);
}

function main(argv) {
  const args = parseArgs(argv);
  const records = loadRecords(args.records);
  const runs = loadHistory(args.savedvars);
  if (records.length === 0) console.error('no analyzer records found in ' + args.records);
  if (runs.length === 0) console.error('no run history in ' + args.savedvars);

  const { benchmark, stats } = buildBenchmark(records, runs, { checkpointSec: args.checkpoint });
  const lua = toLuaBenchmark(benchmark, {
    source: `${records.length} record(s), ${runs.length} history run(s)`,
    checkpointSec: stats.checkpointSec,
    generated: new Date().toISOString().slice(0, 10),
  });
  fs.writeFileSync(args.out, lua, 'utf8');

  const skipped = stats.skipped;
  console.log(`BenchmarkData: ${stats.dungeons} dungeon(s), checkpoints every ${stats.checkpointSec}s`);
  console.log(`  records used: ${records.length - skipped.noMatch - skipped.noRun - skipped.noTier - skipped.noLimit - skipped.noForces}`);
  console.log(`  skipped: unmatched=${skipped.noMatch} no-run=${skipped.noRun} no-tier=${skipped.noTier} no-limit=${skipped.noLimit} no-forces=${skipped.noForces}`);
  console.log(`  written: ${args.out}`);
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
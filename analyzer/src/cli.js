'use strict';
// RoutePace analyzer CLI (spec stages 1, 4 and 5).
//
//   node analyzer/src/cli.js parse --logs <file|dir> [options]
//   node analyzer/src/cli.js lust-review --records <dir> [options]
//     (stage 4: reconcile stored Bloodlust plans with logged casts;
//      see analyzer/src/lust-review.js for its options)
//   node analyzer/src/cli.js wcl-fetch --code <report code> [options]
//     (stage 5: optional Warcraft Logs provider; needs OAuth client
//      credentials - see analyzer/src/warcraftlogs-provider.js)
//
// Options:
//   --out <dir>             output directory (default: analyzer/out)
//   --season <path>         SeasonData.lua (default: ../SeasonData.lua)
//   --savedvars <path>      RoutePace.lua SavedVariables with the run history
//                           (current db.history schema, or the legacy single-run
//                           db.run schema from older client builds)
//   --tz <offset>           combat log timezone, e.g. +03:00 / +0300 / 180
//                           (default: system offset, with a warning)
//   --reference-date <d>    YYYY-MM-DD used for year inference (default: today)
//   --dungeon <idx>         force the dungeon context for force attribution
//   --lust <ids>            comma-separated lust spell ids (default: built-in)
//   --slack-min <n>         run-window slack in minutes (default: 30)
//
// The run is idempotent: records are keyed by a content hash of the source
// segment and upserted, so re-running on unchanged logs never duplicates.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { LogReader, collectLogFiles } = require('./log-reader');
const { CombatLogParser, DEFAULT_LUST_SPELLS } = require('./combatlog-parser');
const { loadSeason, buildNpcMap, lookup, lookupByNpcId, detectDungeonFromZones } = require('./npc-map');
const { matchRuns } = require('./run-matcher');

const SCHEMA_VERSION = 1;

function parseArgs(argv) {
  const args = { out: path.join(__dirname, '..', 'out') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--logs') args.logs = next();
    else if (a === '--out') args.out = next();
    else if (a === '--season') args.season = next();
    else if (a === '--savedvars') args.savedvars = next();
    else if (a === '--tz') args.tz = next();
    else if (a === '--reference-date') args.referenceDate = next();
    else if (a === '--dungeon') {
      const v = Number(next());
      if (!Number.isInteger(v) || v < 0) throw new Error('--dungeon expects an integer');
      args.dungeon = v;
    }
    else if (a === '--lust') args.lust = next().split(',').map(s => Number(s.trim())).filter(Boolean);
    else if (a === '--slack-min') args.slackMin = Number(next());
    else throw new Error('unknown option: ' + a);
  }
  return args;
}

// "+03:00" | "+0300" | "180" -> minutes east of UTC.
function parseTz(s) {
  if (s == null) return null;
  const t = String(s).trim();
  let m = /^([+-])(\d{1,2}):?(\d{2})?$/.exec(t);
  if (m) return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
  m = /^([+-]?\d+)$/.exec(t);
  if (m) return Number(m[1]);
  throw new Error('cannot parse timezone: ' + s);
}

// Extracts the run list from a parsed RoutePace SavedVariables DB.
// Understands both the current schema (db.history) and the legacy
// pre-history schema (a single db.run object with startServer/updated),
// which older client builds still carry. Legacy entries are marked
// legacy:true; they have no outcome, so the benchmark builder skips them.
function historyFromDb(db) {
  if (!db || typeof db !== 'object') return [];
  if (Array.isArray(db.history)) {
    return db.history.filter(r => r && r.startServer != null);
  }
  const r = db.run;
  if (r && typeof r === 'object' && r.startServer != null) {
    return [{
      runId: 'legacy-' + r.startServer,
      startServer: r.startServer,
      endServer: r.updated != null && r.updated > r.startServer ? r.updated : null,
      dungeonIdx: r.dungeonIdx != null ? r.dungeonIdx : null,
      timeLimit: r.timeLimit != null ? r.timeLimit : null,
      challenge: !!r.challenge,
      presetUid: r.presetUid != null ? r.presetUid : null,
      finished: !!r.finished,
      legacy: true,
    }];
  }
  return [];
}

function sha1(s) {
  return crypto.createHash('sha1').update(s).digest('hex');
}

// Deterministic thinning: keep first/last and evenly spaced middle points.
function thinTimeline(points, max) {
  if (points.length <= max) return points;
  const out = [points[0]];
  const step = (points.length - 1) / (max - 2);
  for (let i = 1; i < max - 1; i++) out.push(points[Math.round(i * step)]);
  out.push(points[points.length - 1]);
  return out;
}

function parseSegment(file, parserOpts, dungeonHint) {
  const reader = new LogReader(file, { incremental: false });
  const { lines, truncated, partialTail, missing } = reader.readNew();
  if (missing) throw new Error('cannot read ' + file);
  const parser = new CombatLogParser(parserOpts);
  const { events, firstEpoch, lastEpoch } = parser.parseLines(lines);
  const size = fs.statSync(file).size;
  const id = sha1([
    path.basename(file), lines.length, size,
    lines[0] || '', lines[lines.length - 1] || '',
  ].join('|'));
  return {
    id, file, size, lineCount: lines.length,
    truncated, partialTail,
    firstEpoch, lastEpoch, events,
    stats: parser.stats,
    dungeonHint,
  };
}

// Attributes deaths to forces once the dungeon context is known.
function attributeForces(segment, npcMap, dungeonIdx) {
  const byName = {};
  let known = 0, unknown = 0, nonCreature = 0, got = 0;
  const points = [];
  const deaths = segment.events.filter(e => e.type === 'death');
  for (const d of deaths) {
    if (d.kind !== 'creature') { nonCreature++; continue; }
    // Preferred key: the NPC id embedded in advanced-log creature GUIDs
    // (locale-independent). Fall back to the localized name for older logs.
    let entry = null;
    if (dungeonIdx != null) {
      if (d.npcId != null) entry = lookupByNpcId(npcMap, dungeonIdx, d.npcId);
      if (!entry && d.name) entry = lookup(npcMap, dungeonIdx, d.name);
    }
    if (!entry) {
      unknown++;
      const key = d.name || '(unnamed)';
      byName[key] = (byName[key] || 0) + 1;
      continue;
    }
    known++;
    got += entry.forces;
    byName[entry.name] = (byName[entry.name] || 0) + 1;
    points.push({ t: d.epoch, forces: got });
  }
  points.sort((a, b) => a.t - b.t);
  const required = dungeonIdx != null
    ? (npcMap.dungeons[dungeonIdx] ? npcMap.dungeons[dungeonIdx].total : 0)
    : 0;
  return {
    deaths: { total: deaths.length, known, unknown, nonCreature, byName },
    timeline: thinTimeline(points, 300),
    forces: { got, required, percent: required > 0 ? got / required : null },
  };
}

function buildRecord(segment, attribution, match, dungeonIdx) {
  return {
    schemaVersion: SCHEMA_VERSION,
    segmentHash: segment.id,
    source: {
      file: segment.file,
      size: segment.size,
      lines: segment.lineCount,
      firstEpoch: segment.firstEpoch,
      lastEpoch: segment.lastEpoch,
    },
    match: match ? {
      runId: match.run.runId || null,
      score: Number(match.score.toFixed(4)),
      reasons: match.reasons,
    } : null,
    dungeonIdx: dungeonIdx != null ? dungeonIdx : null,
    encounters: segment.events.filter(e => e.type === 'encounter')
      .map(e => ({ t: e.epoch, phase: e.phase, encounterId: e.encounterId, name: e.name })),
    lust: segment.events.filter(e => e.type === 'lust')
      .map(e => ({ t: e.epoch, spellId: e.spellId, spellName: e.spellName, sourceName: e.sourceName })),
    attribution,
    quality: {
      partialTail: segment.partialTail,
      truncated: segment.truncated,
      unparsedLines: segment.stats.unparsed,
      warnings: [],
    },
  };
}

function main(args) {
  const warnings = [];

  // Season / NPC map.
  const seasonFile = args.season || path.join(__dirname, '..', '..', 'SeasonData.lua');
  const season = loadSeason(seasonFile);
  const npcMap = buildNpcMap(season);
  warnings.push(...npcMap.warnings);

  // Timezone.
  let tz = parseTz(args.tz);
  if (tz == null) {
    tz = -new Date().getTimezoneOffset();
    warnings.push(`no --tz given, using system offset UTC${tz >= 0 ? '+' : '-'}${Math.abs(tz) / 60}; historical DST shifts may misalign timestamps`);
  }
  const parserOpts = {
    tzOffsetMinutes: tz,
    referenceDate: args.referenceDate ? new Date(args.referenceDate + 'T00:00:00Z') : new Date(),
    lustSpellIds: args.lust && args.lust.length
      ? Object.fromEntries(args.lust.map(id => [id, DEFAULT_LUST_SPELLS[id] || 'lust']))
      : undefined,
  };

  // Run history from SavedVariables (optional).
  let runs = [];
  if (args.savedvars) {
    const { parseLuaFile } = require('./lua-data');
    const { roots } = parseLuaFile(fs.readFileSync(args.savedvars, 'utf8'));
    const dbName = Object.keys(roots)[0];
    const db = dbName && roots[dbName];
    runs = historyFromDb(db);
    if (runs.length > 0 && runs[0].legacy) {
      warnings.push('saved variables use the legacy single-run schema: matching against the one stored run only');
    }
    if (runs.length === 0) warnings.push('saved variables contain no finalized runs with a start time');
  } else {
    warnings.push('no --savedvars given: segments will be parsed without run matching');
  }

  // Parse every log file.
  const files = collectLogFiles(args.logs);
  if (files.length === 0) throw new Error('no combat log files found in ' + args.logs);
  const segments = files.map(f => parseSegment(f, parserOpts, args.dungeon));

  // Year sanity: a log from the future means the year was inferred wrong.
  const nowMs = Date.now();
  for (const seg of segments) {
    if (seg.firstEpoch != null && seg.firstEpoch > nowMs + 86400000) {
      warnings.push(`${path.basename(seg.file)}: timestamps look like they are in the future - check --reference-date`);
    }
  }

  // Match, then attribute forces with the matched dungeon context.
  // The matcher only needs encounter evidence, not the full event list.
  const matchSegments = segments.map(s => ({
    id: s.id,
    firstEpoch: s.firstEpoch,
    lastEpoch: s.lastEpoch,
    encounters: s.events.filter(e => e.type === 'encounter'),
  }));
  const matching = runs.length > 0
    ? matchRuns(runs, matchSegments, npcMap, { slackMs: (args.slackMin != null ? args.slackMin : 30) * 60000 })
    : { matches: [], review: [], unmatchedRuns: [], unmatchedSegments: [] };
  const matchBySegment = new Map(matching.matches.map(m => [m.segment.id, m]));

  const records = [];
  for (const seg of segments) {
    const match = matchBySegment.get(seg.id) || null;
    let dungeonIdx = match ? match.run.dungeonIdx : args.dungeon;
    let zoneDetected = false;
    if (dungeonIdx == null) {
      // Fallback: identify the dungeon from MAP_CHANGE zone hints.
      const zoneIds = [];
      for (const e of seg.events) if (e.type === 'zone') zoneIds.push(e.zoneId);
      if (zoneIds.length > 0) {
        const detected = detectDungeonFromZones(npcMap, zoneIds);
        if (detected != null) {
          dungeonIdx = detected;
          zoneDetected = true;
        }
      }
    }
    const attribution = attributeForces(seg, npcMap, dungeonIdx);
    const record = buildRecord(seg, attribution, match, dungeonIdx);
    if (zoneDetected) {
      record.quality.warnings.push('dungeon detected from MAP_CHANGE zone hints - verify against the report');
    }
    if (dungeonIdx == null) {
      record.quality.warnings.push('no dungeon context: deaths recorded but forces not attributed');
    }
    records.push({ record, attribution, match });
  }

  // Upsert records (idempotent), write index and report.
  fs.mkdirSync(args.out, { recursive: true });
  fs.mkdirSync(path.join(args.out, 'records'), { recursive: true });
  const indexPath = path.join(args.out, 'index.json');
  let index = {};
  if (fs.existsSync(indexPath)) {
    try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch { index = {}; }
  }
  for (const { record } of records) {
    const file = path.join(args.out, 'records', record.segmentHash + '.json');
    fs.writeFileSync(file, JSON.stringify(record, null, 2), 'utf8');
    index[record.segmentHash] = {
      file: record.source.file,
      size: record.source.size,
      lines: record.source.lines,
      runId: record.match ? record.match.runId : null,
      parsedAt: new Date().toISOString(),
    };
  }
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf8');

  const report = {
    generatedAt: new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    timezoneMinutes: tz,
    files: records.map(({ record }) => ({
      file: record.source.file,
      hash: record.segmentHash,
      lines: record.source.lines,
      partialTail: record.quality.partialTail,
      truncated: record.quality.truncated,
      runId: record.match ? record.match.runId : null,
    })),
    matches: matching.matches.map(m => ({
      runId: m.run.runId, segment: m.segment.id,
      score: Number(m.score.toFixed(4)), reasons: m.reasons,
    })),
    review: matching.review.map(r => ({
      runId: r.run.runId, why: r.why,
      candidates: r.candidates.map(c => ({ segment: c.segment, score: c.score })),
    })),
    unmatchedRuns: matching.unmatchedRuns.map(r => ({ runId: r.run.runId, why: r.why })),
    unmatchedSegments: matching.unmatchedSegments.map(s => ({ segment: s.segment, why: s.why })),
    deaths: records.reduce((acc, { attribution }) => {
      acc.known += attribution.deaths.known;
      acc.unknown += attribution.deaths.unknown;
      acc.nonCreature += attribution.deaths.nonCreature;
      return acc;
    }, { known: 0, unknown: 0, nonCreature: 0 }),
    lust: records.reduce((n, { record }) => n + record.lust.length, 0),
    warnings,
  };
  fs.writeFileSync(path.join(args.out, 'report.json'), JSON.stringify(report, null, 2), 'utf8');

  // Human summary.
  console.log(`RoutePace analyzer: ${records.length} log file(s), ${report.deaths.known} known / ${report.deaths.unknown} unknown deaths, ${report.lust} lust casts`);
  for (const m of report.matches) console.log(`  match: run ${m.runId} <- segment ${m.segment.slice(0, 8)} (score ${m.score})`);
  for (const r of report.review) console.log(`  REVIEW: run ${r.runId} has ${r.candidates.length} equally good segments`);
  for (const w of report.warnings) console.log('  warn: ' + w);
  console.log(`output: ${args.out}`);
}

// Exported before the entry block: lust-review (loaded from it) requires
// this module back for historyFromDb, and a partially evaluated module
// would hand it an empty exports object.
module.exports = { main, parseArgs, parseTz, thinTimeline, historyFromDb };

// argv[0]=node argv[1]=cli.js; the command is argv[2].
if (require.main === module) {
  const argv = process.argv.slice(2);
  try {
    if (argv[0] === 'parse') {
      main(parseArgs(argv.slice(1)));
    } else if (argv[0] === 'lust-review') {
      const lustReview = require('./lust-review');
      lustReview.main(lustReview.parseLustReviewArgs(argv.slice(1)));
    } else if (argv[0] === 'wcl-fetch') {
      // Stage 5 provider; its main is async, so failures are handled here.
      const wcl = require('./warcraftlogs-provider');
      wcl.main(wcl.parseWclArgs(argv.slice(1))).catch((e) => {
        console.error('error: ' + e.message);
        process.exit(1);
      });
    } else {
      console.error('usage: node cli.js parse --logs <file|dir> [options]\n'
        + '       node cli.js lust-review --records <dir> [options]\n'
        + '       node cli.js wcl-fetch --code <report code> [options]');
      process.exit(2);
    }
  } catch (e) {
    console.error('error: ' + e.message);
    process.exit(1);
  }
}
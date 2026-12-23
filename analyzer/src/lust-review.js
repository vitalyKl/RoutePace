'use strict';
// Stage 4 (spec 4.5, local part): reconcile the Bloodlust assignments the
// player stored in RoutePace SavedVariables with the Bloodlust casts the
// analyzer recorded from combat logs - after the run, never during it.
//
//   node analyzer/src/cli.js lust-review --records <analyzer/out/records>
//        [--savedvars <RoutePace.lua>] [--mdt <MythicDungeonTools.lua>]
//        [--season <SeasonData.lua>] [--out <lust-review.json>]
//
// Everything produced here is informational: the report never changes a
// route, a plan or a setting. Per the 2026-12-23 product decision, local
// logs are NOT used for population recommendations (routes and group
// compositions differ between players, so a local sample says nothing about
// "typical" usage); the population section stays empty until the stage 5
// Warcraft Logs provider supplies aggregate data.

const fs = require('fs');
const path = require('path');
const { buildPlan, fingerprint, pullAtForces, forcesAt } = require('./route-plan');
const { parseLuaFile } = require('./lua-data');
const { loadSeason } = require('./npc-map');

const POPULATION_NOTE = 'Population usage recommendations are not derived from local logs '
  + '(product decision 2026-12-23): routes and group compositions differ between players, '
  + 'so local samples say nothing about "typical" usage. This section will be filled from a '
  + 'large-scale Warcraft Logs aggregation (stage 5 provider).';
const LOCAL_TALLY_NOTE = 'Local sample across the reviewed runs of this account only. '
  + 'Informational - not a recommendation source; see the population note.';

function parseLustReviewArgs(argv) {
  const args = { out: path.join(__dirname, '..', 'out', 'lust-review.json') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--records') args.records = next();
    else if (a === '--savedvars') args.savedvars = next();
    else if (a === '--mdt') args.mdt = next();
    else if (a === '--season') args.season = next();
    else if (a === '--out') args.out = next();
    else throw new Error('unknown option: ' + a);
  }
  if (!args.records) throw new Error('--records <dir> is required (analyzer output)');
  return args;
}

// Reads every record JSON from the analyzer's records directory.
function loadRecords(dir) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  return files.map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

// First root table of a SavedVariables file (RoutePaceDB / MythicDungeonToolsDB).
function firstRoot(file) {
  const { roots } = parseLuaFile(fs.readFileSync(file, 'utf8'));
  const name = Object.keys(roots)[0];
  return name ? roots[name] : null;
}

function findPreset(presets, dungeonIdx, uid) {
  const list = presets && presets[dungeonIdx];
  if (!Array.isArray(list) || !uid) return null;
  return list.find(p => p && p.uid === uid) || null;
}

// The stored Bloodlust assignments for a route. The addon keys them by the
// route fingerprint at save time; a run without a fingerprint (legacy
// schema) falls back to the single stored plan, with a note.
function plannedPulls(db, dungeonIdx, uid, fp) {
  const byRoute = db && db.lustPlans && db.lustPlans[dungeonIdx];
  const plans = byRoute && uid ? byRoute[uid] : null;
  if (!plans || typeof plans !== 'object') {
    return { pulls: [], note: db ? 'no Bloodlust plan stored for this route' : 'no saved variables: plans unavailable' };
  }
  let key = fp != null && plans[fp] != null ? fp : null;
  let note = null;
  if (key == null) {
    const keys = Object.keys(plans).filter(k => plans[k]);
    if (fp == null && keys.length === 1) {
      key = keys[0];
      note = 'run without a route fingerprint: the single stored plan was used';
    } else {
      return { pulls: [], note: 'no stored Bloodlust plan for this route fingerprint' };
    }
  }
  const map = plans[key];
  const pulls = Object.keys(map)
    .filter(k => map[k])
    .map(Number)
    .filter(n => Number.isInteger(n) && n > 0)
    .sort((a, b) => a - b);
  return { pulls, note };
}

// Pure reconciliation: records + parsed SavedVariables + season data in,
// report object out. No I/O, no mutation of the inputs.
function reviewLust({ records, db, presets, season }) {
  // Lazy require: cli.js dispatches to this module, and cli.js owns the
  // SavedVariables schema knowledge (historyFromDb).
  const { historyFromDb } = require('./cli');
  const runs = historyFromDb(db);
  const runsById = new Map(runs.map(r => [r.runId, r]));

  const runEntries = [];
  const unmatched = [];
  const tally = {};

  for (const record of records) {
    const casts = record.lust || [];
    const runId = record.match && record.match.runId;
    const run = runId ? runsById.get(runId) : null;

    if (!run) {
      // No finalized run matched this segment: casts are listed without
      // plan context so nothing is silently dropped.
      if (casts.length > 0) {
        unmatched.push({
          segment: record.source ? path.basename(record.source.file) : record.segmentHash,
          dungeonIdx: record.dungeonIdx != null ? record.dungeonIdx : null,
          casts: casts.map(c => ({
            t: c.t, spellId: c.spellId, spellName: c.spellName, sourceName: c.sourceName,
          })),
          note: 'no finalized run matched this segment: casts listed without plan context',
        });
      }
      continue;
    }

    const entry = {
      runId,
      segment: record.source ? path.basename(record.source.file) : record.segmentHash,
      dungeonIdx: run.dungeonIdx != null ? run.dungeonIdx : record.dungeonIdx,
      outcome: run.outcome || null,
      legacy: !!run.legacy,
      notes: [],
    };

    const uid = run.routeUid || run.presetUid || null;
    entry.routeUid = uid;
    if (!uid) entry.notes.push('run carries no route uid: plan lookup skipped');
    const preset = presets ? findPreset(presets, entry.dungeonIdx, uid) : null;
    if (uid && !preset) {
      entry.notes.push(`MDT preset "${uid}" not found for dungeon ${entry.dungeonIdx}: plan lookup skipped`);
    }
    const plan = preset ? buildPlan(season, entry.dungeonIdx, preset) : null;
    if (preset && !plan) entry.notes.push('no plan could be built (season data missing for this dungeon)');

    const fp = plan ? fingerprint(plan) : null;
    const fpAtRun = run.routeFingerprint != null ? run.routeFingerprint : null;
    entry.fingerprint = fp;
    entry.fingerprintAtRun = fpAtRun;
    if (fp != null && fpAtRun != null && fp !== fpAtRun) {
      entry.notes.push('route fingerprint changed since the run: the stored plan may no longer match this route');
    }
    if (run.legacy) entry.notes.push('legacy run (pre-history schema): no fingerprint recorded');

    // The plan is looked up by the fingerprint recorded with the run: that
    // is the key the addon stored it under. A run without a fingerprint
    // (legacy schema) lets plannedPulls() fall back to a single stored plan.
    const stored = plannedPulls(db, entry.dungeonIdx, uid, fpAtRun);
    if (stored.note) entry.notes.push(stored.note);
    const plannedSet = new Set(stored.pulls);
    entry.plannedPulls = stored.pulls;

    // Map every cast onto a pull through the recorded force timeline.
    const timeline = (record.attribution && record.attribution.timeline) || [];
    const total = plan ? plan.total : 0;
    entry.casts = casts.map(c => {
      const got = forcesAt(timeline, c.t);
      const pull = plan ? pullAtForces(plan, got) : null;
      return {
        t: c.t,
        spellId: c.spellId,
        spellName: c.spellName,
        sourceName: c.sourceName,
        forcesAtCast: got,
        forceShare: total > 0 ? Number((got / total).toFixed(4)) : null,
        pull,
        planned: pull != null ? plannedSet.has(pull) : null,
      };
    });

    // Per planned pull: was lust actually used there, and how far into the
    // pull did the cast land? Descriptive timing comparison only - no
    // causality is claimed anywhere in this report.
    entry.coverage = stored.pulls.map(p => {
      const startForces = p > 1 && plan ? (plan.cum[p - 2] || 0) : 0;
      const inPull = entry.casts.filter(c => c.pull === p);
      return {
        pull: p,
        castCount: inPull.length,
        plannedStartShare: total > 0 ? Number((startForces / total).toFixed(4)) : null,
        casts: inPull.map(c => ({
          t: c.t,
          forceShare: c.forceShare,
          deltaPctPoints: (c.forceShare != null && total > 0)
            ? Number(((c.forceShare - startForces / total) * 100).toFixed(1))
            : null,
        })),
      };
    });
    // "Extra" = definitively not on a planned pull: either past the end of
    // the route (a plan exists but no pull covers the cast) or on a pull the
    // player did not plan lust for. Without a plan nothing can be judged,
    // so such casts stay in `casts` (pull/planned = null) but are not extra.
    entry.extraCasts = entry.casts
      .filter(c => (plan && c.pull == null) || (c.pull != null && !plannedSet.has(c.pull)))
      .map(c => ({ t: c.t, pull: c.pull, spellName: c.spellName }));

    // Local tally across reviewed runs (informational only).
    if (plan && stored.pulls.length > 0) {
      const t = tally[entry.dungeonIdx] || (tally[entry.dungeonIdx] = { runs: 0, pulls: {} });
      t.runs += 1;
      for (const p of stored.pulls) {
        const pt = t.pulls[p] || (t.pulls[p] = { plannedIn: 0, castIn: 0 });
        pt.plannedIn += 1;
        if (entry.casts.some(c => c.pull === p)) pt.castIn += 1;
      }
    }

    runEntries.push(entry);
  }

  return {
    generatedAt: new Date().toISOString(),
    runs: runEntries,
    unmatched,
    localTally: {
      note: LOCAL_TALLY_NOTE,
      dungeons: Object.fromEntries(Object.entries(tally).map(([d, t]) => [d, {
        runs: t.runs,
        pulls: Object.fromEntries(Object.entries(t.pulls)
          .map(([p, v]) => [p, v])
          .sort((a, b) => Number(a[0]) - Number(b[0]))),
      }])),
    },
    population: { note: POPULATION_NOTE, data: null },
  };
}

function main(args) {
  const seasonFile = args.season || path.join(__dirname, '..', '..', 'SeasonData.lua');
  const season = loadSeason(seasonFile);
  const records = loadRecords(args.records);

  let db = null;
  if (args.savedvars) db = firstRoot(args.savedvars);

  let presets = null;
  const mdtFile = args.mdt
    || (args.savedvars ? path.join(path.dirname(args.savedvars), 'MythicDungeonTools.lua') : null);
  if (mdtFile && fs.existsSync(mdtFile)) {
    const root = firstRoot(mdtFile);
    presets = (root && root.global && root.global.presets) || null;
  }

  const report = reviewLust({ records, db, presets, season });
  report.sources = {
    records: records.length,
    recordsDir: args.records,
    savedvars: args.savedvars || null,
    mdt: presets ? mdtFile : null,
    season: seasonFile,
  };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2), 'utf8');

  // Human summary.
  const matched = report.runs.length;
  const casts = report.runs.reduce((n, r) => n + r.casts.length, 0);
  const planned = report.runs.reduce((n, r) => n + r.casts.filter(c => c.planned).length, 0);
  const extra = report.runs.reduce((n, r) => n + r.extraCasts.length, 0);
  console.log(`RoutePace lust-review: ${records.length} record(s), ${matched} matched run(s), `
    + `${casts} cast(s): ${planned} on plan, ${extra} extra, ${report.unmatched.length} unmatched segment(s) with casts`);
  for (const r of report.runs) {
    const onPlan = r.casts.filter(c => c.planned).length;
    console.log(`  run ${r.runId} (dungeon ${r.dungeonIdx}, ${r.outcome || 'no outcome'}): `
      + `planned [${r.plannedPulls.join(', ')}], ${onPlan}/${r.casts.length} cast(s) on plan`);
    for (const note of r.notes) console.log('    note: ' + note);
  }
  console.log('output: ' + args.out);
}

module.exports = {
  main, parseLustReviewArgs, loadRecords, firstRoot, findPreset, plannedPulls, reviewLust,
  POPULATION_NOTE, LOCAL_TALLY_NOTE,
};
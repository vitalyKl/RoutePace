'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  reviewLust, plannedPulls, findPreset, loadRecords, parseLustReviewArgs, main,
} = require('../src/lust-review');
const { buildPlan, fingerprint } = require('../src/route-plan');
const { main: parseMain, parseArgs } = require('../src/cli');

const FIX = path.join(__dirname, 'fixtures');
const SEASON = path.join(__dirname, '..', '..', 'SeasonData.lua');

// A miniature season + route used by the unit tests:
// pull 1 = 10 forces, pull 2 = boss A (5), pull 3 = boss B (3); total 18.
function miniSeason() {
  const boss = (count, name, encounterID) => Object.assign([count], { name, isBoss: true, encounterID });
  return {
    dungeons: {
      11: { enemies: [Object.assign([10], { name: 'Rat' }), boss(5, 'Boss A', 100), boss(3, 'Boss B', 200)] },
    },
  };
}
const MINI_PRESET = {
  uid: 'u1', text: 'mini',
  value: { pulls: [{ 1: [1] }, { 2: [1] }, { 3: [1] }] },
};
const MINI_PRESETS = { 11: [MINI_PRESET] };
const MINI_PLAN = buildPlan(miniSeason(), 11, MINI_PRESET);
const MINI_FP = fingerprint(MINI_PLAN); // "3,10,5,100,3,200"

function miniDb(overrides) {
  return Object.assign({
    history: [{
      runId: 'r1', dungeonIdx: 11, routeUid: 'u1', routeFingerprint: MINI_FP,
      outcome: '+2', startServer: 1000, endServer: 2000, elapsed: 900, timeLimit: 1500,
    }],
    lustPlans: { 11: { u1: { [MINI_FP]: { 2: true } } } },
  }, overrides);
}

function miniRecord(overrides) {
  return Object.assign({
    segmentHash: 'abc123',
    source: { file: 'WoWCombatLog-test.txt' },
    match: { runId: 'r1', score: 0.7, reasons: [] },
    dungeonIdx: 11,
    lust: [{ t: 1500, spellId: 2825, spellName: 'Bloodlust', sourceName: 'P' }],
    attribution: { timeline: [{ t: 1000, forces: 12 }], forces: { got: 12, required: 18 } },
    quality: {},
  }, overrides);
}

test('plannedPulls: fingerprint match, mismatch, legacy fallback and missing plans', () => {
  const db = miniDb();
  // exact fingerprint
  let r = plannedPulls(db, 11, 'u1', MINI_FP);
  assert.deepStrictEqual(r.pulls, [2]);
  assert.strictEqual(r.note, null);
  // fingerprint no longer matches (route changed underneath)
  r = plannedPulls(db, 11, 'u1', '99:deadbeef');
  assert.deepStrictEqual(r.pulls, []);
  assert.match(r.note, /no stored Bloodlust plan for this route fingerprint/);
  // legacy run without a fingerprint: single stored plan is used, with a note
  const legacyDb = { lustPlans: { 11: { u1: { '7:cafe0000': { 1: true, 3: true } } } } };
  r = plannedPulls(legacyDb, 11, 'u1', null);
  assert.deepStrictEqual(r.pulls, [1, 3]);
  assert.match(r.note, /single stored plan was used/);
  // no fingerprint and several stored plans: refuse to guess
  const multiDb = { lustPlans: { 11: { u1: { 'a:1': { 1: true }, 'b:2': { 2: true } } } } };
  r = plannedPulls(multiDb, 11, 'u1', null);
  assert.deepStrictEqual(r.pulls, []);
  assert.match(r.note, /no stored Bloodlust plan for this route fingerprint/);
  // no plans at all / no saved variables
  r = plannedPulls(db, 11, 'other', MINI_FP);
  assert.match(r.note, /no Bloodlust plan stored for this route/);
  r = plannedPulls(null, 11, 'u1', MINI_FP);
  assert.match(r.note, /no saved variables/);
});

test('findPreset locates a preset by uid within a dungeon', () => {
  assert.strictEqual(findPreset(MINI_PRESETS, 11, 'u1'), MINI_PRESET);
  assert.strictEqual(findPreset(MINI_PRESETS, 11, 'nope'), null);
  assert.strictEqual(findPreset(MINI_PRESETS, 12, 'u1'), null);
  assert.strictEqual(findPreset(null, 11, 'u1'), null);
});

test('reviewLust: matched run maps casts onto planned pulls', () => {
  const report = reviewLust({
    records: [miniRecord()],
    db: miniDb(),
    presets: MINI_PRESETS,
    season: miniSeason(),
  });
  assert.strictEqual(report.runs.length, 1);
  const run = report.runs[0];
  assert.strictEqual(run.runId, 'r1');
  assert.strictEqual(run.outcome, '+2');
  assert.deepStrictEqual(run.plannedPulls, [2]);
  assert.deepStrictEqual(run.notes, []);
  assert.strictEqual(run.fingerprintAtRun, MINI_FP);
  // the cast at t=1500 sees 12 forces: cum = [10, 15, 18] -> pull 2, planned
  assert.strictEqual(run.casts.length, 1);
  assert.strictEqual(run.casts[0].forcesAtCast, 12);
  assert.strictEqual(run.casts[0].pull, 2);
  assert.strictEqual(run.casts[0].planned, true);
  assert.ok(Math.abs(run.casts[0].forceShare - 12 / 18) < 1e-4);
  // coverage of the planned pull: starts at 10/18, cast lands 11.1 points in
  assert.strictEqual(run.coverage.length, 1);
  assert.strictEqual(run.coverage[0].pull, 2);
  assert.strictEqual(run.coverage[0].castCount, 1);
  assert.ok(Math.abs(run.coverage[0].plannedStartShare - 10 / 18) < 1e-4);
  assert.ok(Math.abs(run.coverage[0].casts[0].deltaPctPoints - (12 / 18 - 10 / 18) * 100) < 0.05);
  assert.deepStrictEqual(run.extraCasts, []);
  // local tally counts the planned pull as used
  assert.strictEqual(report.localTally.dungeons[11].runs, 1);
  assert.deepStrictEqual(report.localTally.dungeons[11].pulls[2], { plannedIn: 1, castIn: 1 });
  // population stays empty by design (product decision 2026-12-23)
  assert.strictEqual(report.population.data, null);
  assert.match(report.population.note, /not derived from local logs/);
});

test('reviewLust: extra casts and unplanned pulls are reported', () => {
  const db = miniDb(); // only pull 2 is planned
  const record = miniRecord({
    lust: [
      { t: 1500, spellId: 2825, spellName: 'Bloodlust', sourceName: 'P' },
      { t: 1600, spellId: 2825, spellName: 'Bloodlust', sourceName: 'P' },
    ],
    attribution: { timeline: [{ t: 1000, forces: 12 }, { t: 1550, forces: 16 }], forces: {} },
  });
  const run = reviewLust({ records: [record], db, presets: MINI_PRESETS, season: miniSeason() }).runs[0];
  // 12 forces -> pull 2 (planned); 16 forces -> pull 3 (not planned)
  assert.deepStrictEqual(run.casts.map(c => [c.pull, c.planned]), [[2, true], [3, false]]);
  assert.strictEqual(run.extraCasts.length, 1);
  assert.strictEqual(run.extraCasts[0].pull, 3);
  assert.strictEqual(run.coverage[0].castCount, 1);
});

test('reviewLust: changed fingerprint is flagged, plan lookup uses the run fingerprint', () => {
  const db = miniDb(); // plan stored under MINI_FP
  const record = miniRecord();
  const run = reviewLust({
    records: [record], db, presets: MINI_PRESETS, season: miniSeason(),
  }).runs[0];
  assert.deepStrictEqual(run.notes, []); // fingerprint matches -> silent

  const drifted = miniDb({
    history: [{ ...miniDb().history[0], routeFingerprint: '99:deadbeef' }],
  });
  const run2 = reviewLust({
    records: [record], db: drifted, presets: MINI_PRESETS, season: miniSeason(),
  }).runs[0];
  assert.ok(run2.notes.some(n => /fingerprint changed since the run/.test(n)),
    'fingerprint change flagged: ' + JSON.stringify(run2.notes));
  assert.deepStrictEqual(run2.plannedPulls, []); // stored plan no longer reachable
  assert.ok(run2.notes.some(n => /no stored Bloodlust plan/.test(n)));
});

test('reviewLust: legacy run falls back to the single stored plan', () => {
  const db = {
    history: [{
      runId: 'legacy-1000', dungeonIdx: 11, presetUid: 'u1', legacy: true,
      outcome: null, startServer: 1000,
    }],
    lustPlans: { 11: { u1: { '7:cafe0000': { 1: true, 3: true } } } },
  };
  const record = miniRecord({ match: { runId: 'legacy-1000', score: 0.5, reasons: [] } });
  const run = reviewLust({ records: [record], db, presets: MINI_PRESETS, season: miniSeason() }).runs[0];
  assert.strictEqual(run.legacy, true);
  assert.deepStrictEqual(run.plannedPulls, [1, 3]);
  assert.ok(run.notes.some(n => /single stored plan was used/.test(n)));
  assert.ok(run.notes.some(n => /legacy run/.test(n)));
});

test('reviewLust: unmatched segments keep their casts without plan context', () => {
  const record = miniRecord({
    match: null,
    dungeonIdx: 11,
  });
  const report = reviewLust({ records: [record], db: miniDb(), presets: MINI_PRESETS, season: miniSeason() });
  assert.strictEqual(report.runs.length, 0);
  assert.strictEqual(report.unmatched.length, 1);
  assert.strictEqual(report.unmatched[0].casts.length, 1);
  assert.match(report.unmatched[0].note, /no finalized run matched/);
  // a record without casts and without a match is not listed at all
  const quiet = reviewLust({
    records: [miniRecord({ match: null, lust: [] })],
    db: miniDb(), presets: MINI_PRESETS, season: miniSeason(),
  });
  assert.strictEqual(quiet.unmatched.length, 0);
});

test('reviewLust: missing MDT preset is noted, not thrown', () => {
  const run = reviewLust({
    records: [miniRecord()],
    db: miniDb(),
    presets: null, // no MDT data available
    season: miniSeason(),
  }).runs[0];
  assert.ok(run.notes.some(n => /MDT preset "u1" not found/.test(n)), JSON.stringify(run.notes));
  // The plan itself lives in SavedVariables keyed by the run fingerprint, so
  // planned pulls stay reportable; only the cast -> pull mapping is lost.
  assert.deepStrictEqual(run.plannedPulls, [2]);
  assert.strictEqual(run.casts[0].pull, null);
  assert.strictEqual(run.casts[0].planned, null);
  assert.deepStrictEqual(run.extraCasts, []);
});

test('loadRecords reads sorted record JSON files; parseLustReviewArgs validates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-lr-'));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify({ segmentHash: 'b' }));
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ segmentHash: 'a' }));
  fs.writeFileSync(path.join(dir, 'ignore.txt'), 'x');
  const records = loadRecords(dir);
  assert.deepStrictEqual(records.map(r => r.segmentHash), ['a', 'b']);
  const args = parseLustReviewArgs(['--records', dir]);
  assert.strictEqual(args.records, dir);
  assert.throws(() => parseLustReviewArgs([]), /--records/);
  assert.throws(() => parseLustReviewArgs(['--records', dir, '--nope']), /unknown option/);
});

test('integration: parse a fixture log, then review it against a generated plan', () => {
  const { loadSeason } = require('../src/npc-map');
  const season = loadSeason(SEASON);

  // Build an MDT route for dungeon 11 from the season data (first bosses),
  // so the fixture stays valid across SeasonData regenerations.
  const d = season.dungeons[11];
  const bossIdx = [];
  for (const [i, e] of Object.entries(d.enemies)) {
    if (e && e.isBoss) bossIdx.push(Number(i));
  }
  bossIdx.sort((a, b) => a - b);
  assert.ok(bossIdx.length >= 1, 'season data has at least one boss in dungeon 11');
  const used = bossIdx.slice(0, Math.min(2, bossIdx.length));
  const preset = {
    uid: 'fixtureRoute1', text: 'Fixture route',
    value: { pulls: used.map(i => ({ [i]: [1] })) },
  };
  const plan = buildPlan(season, 11, preset);
  const fp = fingerprint(plan);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-lr-int-'));
  const pullsLua = preset.value.pulls
    .map(p => `{ ${Object.keys(p).map(k => `[${k}] = { ${p[k].join(', ')} }`).join(', ')} }`)
    .join(',\n              ');
  const mdtFile = path.join(tmp, 'MythicDungeonTools.lua');
  fs.writeFileSync(mdtFile, `MythicDungeonToolsDB = {
  ["global"] = {
    ["presets"] = {
      [11] = {
        {
          ["uid"] = "fixtureRoute1",
          ["text"] = "Fixture route",
          ["value"] = {
            ["pulls"] = {
              ${pullsLua},
            },
          },
        },
      },
    },
  },
}
`, 'utf8');
  const svFile = path.join(tmp, 'RoutePace.lua');
  fs.writeFileSync(svFile, `RoutePaceDB = {
  ["schemaVersion"] = 1,
  ["history"] = {
    [1] = {
      ["schemaVersion"] = 1,
      ["runId"] = "11-1797785400-1",
      ["dungeonIdx"] = 11,
      ["mapID"] = 239,
      ["startServer"] = 1797785400,
      ["endServer"] = 1797786600,
      ["outcome"] = "+2",
      ["elapsed"] = 1140,
      ["timeLimit"] = 1500,
      ["forcesRequired"] = 568,
      ["forcesGot"] = 568,
      ["routeUid"] = "fixtureRoute1",
      ["routeFingerprint"] = "${fp}",
    },
  },
  ["lustPlans"] = {
    [11] = {
      ["fixtureRoute1"] = {
        ["${fp}"] = {
          [2] = true,
        },
      },
    },
  },
}
`, 'utf8');

  // 1. parse the fixture log against the generated SavedVariables
  const outDir = path.join(tmp, 'out');
  parseMain(parseArgs([
    '--logs', path.join(FIX, 'sample-combatlog.txt'),
    '--out', outDir,
    '--season', SEASON,
    '--savedvars', svFile,
    '--tz', '+03:00',
    '--reference-date', '2026-12-23',
  ]));

  // 2. review the produced records
  const outFile = path.join(tmp, 'lust-review.json');
  main({ records: path.join(outDir, 'records'), savedvars: svFile, mdt: mdtFile, season: SEASON, out: outFile });
  const report = JSON.parse(fs.readFileSync(outFile, 'utf8'));

  assert.strictEqual(report.runs.length, 1, 'the fixture run is matched and reviewed');
  const run = report.runs[0];
  assert.strictEqual(run.runId, '11-1797785400-1');
  assert.strictEqual(run.outcome, '+2');
  assert.strictEqual(run.fingerprintAtRun, fp);
  assert.strictEqual(run.fingerprint, fp);
  assert.deepStrictEqual(run.notes, [], 'fingerprint matches: no notes');
  assert.deepStrictEqual(run.plannedPulls, [2]);
  // the single fixture cast maps onto some pull; the report must be
  // consistent (a cast past the end of the miniature route has no pull)
  assert.strictEqual(run.casts.length, 1);
  const cast = run.casts[0];
  assert.strictEqual(cast.planned, cast.pull != null ? cast.pull === 2 : null);
  if (cast.pull != null) {
    assert.ok(cast.pull >= 1 && cast.pull <= plan.count);
  }
  assert.strictEqual(run.coverage.length, 1);
  assert.strictEqual(report.unmatched.length, 0);
  assert.strictEqual(report.population.data, null);
  assert.match(report.sources.mdt, /MythicDungeonTools\.lua$/);
});
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { main, parseArgs } = require('../src/cli');

const FIX = path.join(__dirname, 'fixtures');
const SEASON = path.join(__dirname, '..', '..', 'SeasonData.lua');

function runCli(outDir) {
  main(parseArgs([
    '--logs', path.join(FIX, 'sample-combatlog.txt'),
    '--out', outDir,
    '--season', SEASON,
    '--savedvars', path.join(FIX, 'routepace-savedvars.lua'),
    '--tz', '+03:00',
    '--reference-date', '2026-12-23',
  ]));
}

test('control log produces the expected normalized record', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-out-'));
  runCli(outDir);

  const recDir = path.join(outDir, 'records');
  const files = fs.readdirSync(recDir).filter(f => f.endsWith('.json'));
  assert.strictEqual(files.length, 1, 'exactly one record');
  const rec = JSON.parse(fs.readFileSync(path.join(recDir, files[0]), 'utf8'));

  // Deaths: 3 Subjugator + Rift Warden + Riftstalker + 3 boss kills are known;
  // 2 "Unknown Mob" deaths add nothing; the player GUID is not an enemy.
  assert.strictEqual(rec.attribution.deaths.total, 11);
  assert.strictEqual(rec.attribution.deaths.known, 8);
  assert.strictEqual(rec.attribution.deaths.unknown, 2);
  assert.strictEqual(rec.attribution.deaths.nonCreature, 1);

  // Forces: 3*10 + 20 + 9 + 0*3 = 59 of 568.
  assert.strictEqual(rec.attribution.forces.got, 59);
  assert.strictEqual(rec.attribution.forces.required, 568);
  assert.ok(Math.abs(rec.attribution.forces.percent - 59 / 568) < 1e-9);
  assert.strictEqual(rec.attribution.timeline.length, 8);

  // 1 encounter start + 3 ends, 1 Bloodlust cast (the 99999 cast is ignored).
  assert.strictEqual(rec.encounters.length, 4);
  assert.strictEqual(rec.lust.length, 1);
  assert.strictEqual(rec.lust[0].spellId, 2825);
  assert.strictEqual(rec.lust[0].sourceName, 'Test Player');

  // Matched against the fixture run for dungeon 11.
  assert.strictEqual(rec.match.runId, '11-1797785400-1');
  assert.ok(Math.abs(rec.match.score - 0.7) < 1e-9, 'score 0.6*0.5 bosses + 0.4*1.0 time');
  assert.strictEqual(rec.dungeonIdx, 11);
  assert.strictEqual(rec.quality.partialTail, false);
  assert.ok(rec.segmentHash.match(/^[0-9a-f]{40}$/));

  // Report mirrors the record.
  const report = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8'));
  assert.strictEqual(report.matches.length, 1);
  assert.strictEqual(report.matches[0].runId, '11-1797785400-1');
  assert.strictEqual(report.review.length, 0);
  assert.strictEqual(report.deaths.known, 8);
  assert.strictEqual(report.deaths.unknown, 2);
  assert.strictEqual(report.lust, 1);

  // Idempotency: re-running on the same logs upserts, never duplicates.
  runCli(outDir);
  const files2 = fs.readdirSync(recDir).filter(f => f.endsWith('.json'));
  assert.deepStrictEqual(files2, files);
  const index = JSON.parse(fs.readFileSync(path.join(outDir, 'index.json'), 'utf8'));
  assert.strictEqual(Object.keys(index).length, 1);
  assert.strictEqual(index[files[0].replace('.json', '')].runId, '11-1797785400-1');
});
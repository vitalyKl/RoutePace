'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { CombatLogParser, parseLine, tokenize, guidKind, inferYear, wallToEpoch, DEFAULT_LUST_SPELLS } = require('../src/combatlog-parser');

test('line format parsing', () => {
  const pl = parseLine('12/20 20:00:01.234  UNIT_DIED  0xF13  "Mob"');
  assert.ok(pl);
  assert.strictEqual(pl.month, 12);
  assert.strictEqual(pl.day, 20);
  assert.strictEqual(pl.hour, 20);
  assert.strictEqual(pl.ms, 234);
  assert.strictEqual(parseLine('COMBAT LOG - header'), null);
});

test('tokenizer keeps quoted names intact', () => {
  const args = tokenize('0xF13  "Zuraal the Ascended"  2825');
  assert.strictEqual(args.length, 3);
  assert.strictEqual(args[0].raw, '0xF13');
  assert.strictEqual(args[1].raw, 'Zuraal the Ascended');
  assert.strictEqual(args[1].quoted, true);
  assert.strictEqual(args[2].number, 2825);
});

test('GUID kinds: only creatures are dungeon enemies', () => {
  assert.strictEqual(guidKind('0xF1300000000000A1'), 'creature');
  assert.strictEqual(guidKind('0xF1400000000000B1'), 'player');
  assert.strictEqual(guidKind('0xF1500000000000C1'), 'pet');
  assert.strictEqual(guidKind('0x51A'), 'other');
  assert.strictEqual(guidKind(null), 'other');
});

test('year inference from a reference date', () => {
  const ref = new Date('2026-12-23T00:00:00Z');
  assert.strictEqual(inferYear(12, 20, ref), 2026); // recent past
  assert.strictEqual(inferYear(1, 5, ref), 2026);   // earlier in the same year
  const ref2 = new Date('2027-01-15T00:00:00Z');
  assert.strictEqual(inferYear(12, 20, ref2), 2026); // December log read in January
});

test('wall clock to epoch with explicit timezone', () => {
  const parts = { year: 2026, month: 12, day: 20, hour: 20, min: 0, sec: 0, ms: 0 };
  assert.strictEqual(wallToEpoch(parts, 180), 1797786000000); // UTC+3
  assert.strictEqual(wallToEpoch(parts, 0), 1797796800000);   // UTC
});

test('events: deaths, lust, encounters; unknown spells ignored', () => {
  const lines = [
    'COMBAT LOG - fixture',
    '12/20 20:00:00.000  UNIT_DIED  0xF1300000000000A1  "Rift Warden"',
    '12/20 20:00:02.000  UNIT_DIED  0xF1400000000000B1  "Test Player"',
    '12/20 20:00:10.000  SPELL_CAST_SUCCESS  0xF1400000000000B1  "Test Player"  0x51A  2825  "Bloodlust"',
    '12/20 20:00:11.000  SPELL_CAST_SUCCESS  0xF1400000000000B1  "Test Player"  0x51A  99999  "Not Lust"',
    '12/20 20:01:00.000  ENCOUNTER_END  2260  "Viceroy Nezhar"',
  ];
  const parser = new CombatLogParser({ tzOffsetMinutes: 180, referenceDate: new Date('2026-12-23T00:00:00Z') });
  const { events, firstEpoch, lastEpoch } = parser.parseLines(lines);
  assert.strictEqual(firstEpoch, 1797786000000);
  assert.strictEqual(lastEpoch, 1797786060000);
  assert.strictEqual(parser.stats.unparsed, 1); // the header line

  const deaths = events.filter(e => e.type === 'death');
  assert.strictEqual(deaths.length, 2);
  assert.strictEqual(deaths[0].kind, 'creature');
  assert.strictEqual(deaths[0].name, 'Rift Warden');
  assert.strictEqual(deaths[1].kind, 'player');

  const lust = events.filter(e => e.type === 'lust');
  assert.strictEqual(lust.length, 1);
  assert.strictEqual(lust[0].spellId, 2825);
  assert.strictEqual(lust[0].spellName, 'Bloodlust');
  assert.strictEqual(lust[0].sourceName, 'Test Player');

  const enc = events.filter(e => e.type === 'encounter');
  assert.strictEqual(enc.length, 1);
  assert.strictEqual(enc[0].phase, 'end');
  assert.strictEqual(enc[0].encounterId, 2260);
  assert.strictEqual(enc[0].name, 'Viceroy Nezhar');
});

test('default lust list covers the known spell ids', () => {
  assert.strictEqual(DEFAULT_LUST_SPELLS[2825], 'Bloodlust');
  assert.strictEqual(DEFAULT_LUST_SPELLS[32182], 'Heroism');
  assert.strictEqual(DEFAULT_LUST_SPELLS[90355], 'Time Warp');
});
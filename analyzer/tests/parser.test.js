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
  assert.strictEqual(pl.year, null); // older form carries no year
  assert.strictEqual(parseLine('COMBAT LOG - header'), null);
});

test('12.x log format: explicit year and 4-digit fraction', () => {
  const pl = parseLine('12/23/2026 01:34:59.6983  UNIT_DIED  0xF13  "Mob"');
  assert.ok(pl);
  assert.strictEqual(pl.year, 2026);
  assert.strictEqual(pl.month, 12);
  assert.strictEqual(pl.day, 23);
  assert.strictEqual(pl.hour, 1);
  assert.strictEqual(pl.ms, 698); // tenths of a millisecond, rounded
  // 3-digit fractions still parse in the year form
  assert.strictEqual(parseLine('12/23/2026 01:34:59.698  UNIT_DIED  0xF13').ms, 698);
  // an in-line year wins over reference-date inference
  const parser = new CombatLogParser({ tzOffsetMinutes: 0, referenceDate: new Date('2026-12-23T00:00:00Z') });
  const { events, firstEpoch } = parser.parseLines([
    '12/23/2025 00:00:00.000  UNIT_DIED  0xF1300000000000A1  "Mob"',
  ]);
  assert.strictEqual(firstEpoch, Date.UTC(2025, 11, 23));
  assert.strictEqual(events.length, 1);
});

test('MAP_CHANGE yields a zone hint for dungeon detection', () => {
  const parser = new CombatLogParser({ tzOffsetMinutes: 0, referenceDate: new Date('2026-12-23T00:00:00Z') });
  const { events } = parser.parseLines([
    '12/23/2026 01:34:59.6983  MAP_CHANGE,2433,"Закоулок душегубов",8952.080078,8633.330078,-4629.169922,-5106.250000',
  ]);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, 'zone');
  assert.strictEqual(events[0].zoneId, 2433);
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
  assert.strictEqual(deaths[0].npcId, null); // hex GUIDs carry no NPC id
  assert.strictEqual(deaths[1].kind, 'player');
  assert.strictEqual(deaths[1].npcId, null);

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

test('guidKind recognizes advanced-log string GUIDs', () => {
  assert.strictEqual(guidKind('Creature-0-4243-2813-99583-73967-00002AFB42'), 'creature');
  assert.strictEqual(guidKind('Player-1615-0AB81AE0'), 'player');
  assert.strictEqual(guidKind('Pet-1615-0AB81AE0'), 'pet');
  assert.strictEqual(guidKind('0000000000000000'), 'other'); // decimal null GUID
});

test('comma payload tokenizes with quoted names intact', () => {
  const args = tokenize('0000000000000000,nil,0x80000000,"Ikuuzz Hunter",3199');
  assert.strictEqual(args.length, 5);
  assert.strictEqual(args[3].raw, 'Ikuuzz Hunter');
  assert.strictEqual(args[3].quoted, true);
  assert.strictEqual(args[4].number, 3199);
  assert.strictEqual(args[2].number, null); // hex flags are not numbers
});

test('12.x comma format: death with advanced-log GUIDs', () => {
  const line = '12/23/2026 01:36:11.9393  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Creature-0-4243-2813-99583-73967-00002AFB42,"Test Mob",0x1111,0x80000000,0';
  const parser = new CombatLogParser({ tzOffsetMinutes: 180, referenceDate: new Date('2026-12-23T00:00:00Z') });
  const { events } = parser.parseLines([line]);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, 'death');
  assert.strictEqual(events[0].kind, 'creature');
  assert.strictEqual(events[0].name, 'Test Mob');
  assert.strictEqual(events[0].guid, 'Creature-0-4243-2813-99583-73967-00002AFB42');
  assert.strictEqual(events[0].npcId, 73967); // embedded in the GUID
});

test('12.x comma format: encounter and lust cast', () => {
  const lines = [
    '12/20/2026 22:41:54.8103  ENCOUNTER_START,3199,"Lightburst Trio",8,5,2859',
    '12/23/2026 01:36:44.6773  SPELL_CAST_SUCCESS,Player-1615-0AB81AE0,"Test Player",0x511,0x80000000,Player-1615-0AB81AE0,"Test Player",0x511,0x80000000,2825,"Bloodlust",0x1',
  ];
  const parser = new CombatLogParser({ tzOffsetMinutes: 180, referenceDate: new Date('2026-12-23T00:00:00Z') });
  const { events } = parser.parseLines(lines);
  const enc = events.filter(e => e.type === 'encounter');
  assert.strictEqual(enc.length, 1);
  assert.strictEqual(enc[0].encounterId, 3199);
  assert.strictEqual(enc[0].name, 'Lightburst Trio');
  const lust = events.filter(e => e.type === 'lust');
  assert.strictEqual(lust.length, 1);
  assert.strictEqual(lust[0].spellId, 2825);
  assert.strictEqual(lust[0].spellName, 'Bloodlust'); // canonical, not the log locale
  assert.strictEqual(lust[0].sourceName, 'Test Player');
});
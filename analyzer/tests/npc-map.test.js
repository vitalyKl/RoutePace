'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadSeason, buildNpcMap, lookup, lookupByNpcId, dungeonBosses, detectDungeonFromZones } = require('../src/npc-map');

test('buildNpcMap: forces, duplicates summed and warned, bosses listed', () => {
  // Mixed Lua tables parse as arrays with named properties attached.
  const mixed = (forces, props) => Object.assign([forces], props);
  const season = {
    dungeons: {
      [5]: {
        mapID: 100, total: 30,
        enemies: {
          [1]: mixed(10, { npcID: 111, name: 'Mob A' }),
          [2]: mixed(20, { npcID: 222, name: 'mob a' }), // duplicate name, other case
          [3]: mixed(0, { name: 'Boss B', isBoss: true, encounterID: 9 }),
          [4]: mixed(7, { npcID: 444, name: 'Mob C' }),
        },
      },
    },
  };
  const map = buildNpcMap(season);
  const d = map.dungeons[5];
  assert.strictEqual(d.total, 30);
  const a = d.byName.get('mob a');
  assert.strictEqual(a.forces, 30); // 10 + 20, summed
  assert.strictEqual(a.duplicate, true);
  assert.strictEqual(lookup(map, 5, '  MOB A '), a);
  assert.strictEqual(lookup(map, 5, 'nope'), null);
  assert.strictEqual(lookup(map, 99, 'Mob A'), null); // unknown dungeon
  const bosses = dungeonBosses(map, 5);
  assert.strictEqual(bosses.length, 1);
  assert.strictEqual(bosses[0].name, 'Boss B');
  assert.strictEqual(map.warnings.length, 1);
  assert.match(map.warnings[0], /duplicate enemy name/);
});

test('lookupByNpcId: exact per-entry forces, unaffected by name duplicates', () => {
  const mixed = (forces, props) => Object.assign([forces], props);
  const season = {
    dungeons: {
      [5]: {
        mapID: 100, total: 30,
        enemies: {
          [1]: mixed(10, { npcID: 111, name: 'Mob A' }),
          [2]: mixed(20, { npcID: 222, name: 'Mob A' }), // same name, other id
          [3]: mixed(0, { name: 'Boss B', isBoss: true, encounterID: 9 }),
        },
      },
    },
  };
  const map = buildNpcMap(season);
  // The name view sums duplicates; the NPC-id view stays per entry.
  assert.strictEqual(lookup(map, 5, 'Mob A').forces, 30);
  assert.strictEqual(lookupByNpcId(map, 5, 111).forces, 10);
  assert.strictEqual(lookupByNpcId(map, 5, 222).forces, 20);
  assert.strictEqual(lookupByNpcId(map, 5, 999), null); // unknown id
  assert.strictEqual(lookupByNpcId(map, 99, 111), null); // unknown dungeon
  assert.strictEqual(lookupByNpcId(map, 5, null), null);
});

test('detectDungeonFromZones: unique leader wins; ties and unknown ids give null', () => {
  const season = {
    dungeons: {
      [5]: { mapID: 100, total: 30, zones: [501, 502], subzones: [9001], enemies: {} },
      [6]: { mapID: 200, total: 20, zones: [502, 503], subzones: [], enemies: {} }, // shares 502
    },
  };
  const map = buildNpcMap(season);
  // 501 votes only for 5, 502 votes for both -> 5 leads with 2 votes.
  assert.strictEqual(detectDungeonFromZones(map, [501, 502]), 5);
  // A single shared hint is a tie.
  assert.strictEqual(detectDungeonFromZones(map, [502]), null);
  // Ids matching nothing (raid, hub) do not vote.
  assert.strictEqual(detectDungeonFromZones(map, [9999]), null);
  assert.strictEqual(detectDungeonFromZones(map, []), null);
  // Subzone and mapID hints count as well.
  assert.strictEqual(detectDungeonFromZones(map, [9001]), 5);
  assert.strictEqual(detectDungeonFromZones(map, [200]), 6);
});

test('the real SeasonData.lua loads and carries npc ids', () => {
  const season = loadSeason(path.join(__dirname, '..', '..', 'SeasonData.lua'));
  const map = buildNpcMap(season);
  const d11 = map.dungeons[11];
  assert.ok(d11, 'dungeon 11 present');
  assert.ok(d11.total > 0);
  const boss = d11.byName.get('viceroy nezhar');
  assert.ok(boss && boss.isBoss, 'Viceroy Nezhar is a known boss');
  const trash = d11.byName.get('merciless subjugator');
  assert.ok(trash, 'trash mobs are known by name');
  assert.ok(trash.npcID, 'trash carries an npc id');
  assert.ok(trash.forces > 0, 'trash carries a force weight');
});
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadSeason, buildNpcMap, lookup, lookupByNpcId, dungeonBosses } = require('../src/npc-map');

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
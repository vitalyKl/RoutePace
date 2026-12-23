'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  enemyAt, pullCount, buildPlan, fingerprint, pullAtForces, forcesAt,
} = require('../src/route-plan');

// Reference djb2 with exact arithmetic, transcribed from Data.lua's
// Data:Fingerprint. BigInt keeps h*33 exact; real Lua 5.1 does the same with
// C doubles (all values stay below 2^53). NOTE: the fengari test harness
// cannot be used as an oracle here - its integer multiply wraps at 2^32.
function refFingerprint(plan) {
  const count = Number(plan.count) || 0;
  const parts = [String(count)];
  for (let i = 1; i <= count; i++) {
    parts.push(String((plan.forces && plan.forces[i - 1]) || 0));
    const list = plan.bosses && plan.bosses[i - 1];
    if (Array.isArray(list)) {
      for (const b of list) {
        parts.push(String((b && (b.encounterID || b.name)) || '?'));
      }
    }
  }
  const s = parts.join(',');
  const bytes = Buffer.from(s, 'utf8');
  let h = 5381n;
  for (const b of bytes) h = (h * 33n + BigInt(b)) % 2147483647n;
  return `${bytes.length}:${h.toString(16).padStart(8, '0')}`;
}

// A season snapshot shaped like lua-data parses SeasonData.lua: a mixed Lua
// table { count, name = ... } becomes an array whose index 0 is the count
// and whose named fields are properties ON the array (not nested).
function enemy(count, fields) {
  return Object.assign([count], fields);
}

function makeSeason() {
  return {
    dungeons: {
      11: {
        enemies: [
          enemy(10, { npcID: 1, name: 'Rat' }),
          enemy(5, { npcID: 2, name: 'Boss A', isBoss: true, encounterID: 100 }),
          enemy(3, { npcID: 3, name: 'Boss B', isBoss: true, encounterID: 200 }),
        ],
      },
      12: {
        // sparse enemies stay an object with 1-based keys
        enemies: {
          1: enemy(7, { npcID: 9, name: 'Skeleton' }),
          3: enemy(3, {
            npcID: 10, name: 'Boss C', isBoss: true, encounterID: 300,
            clones: [4, 6], // consecutive keys { [1] = 4, [2] = 6 } -> array
          }),
        },
      },
    },
  };
}

test('enemyAt reads array- and object-shaped enemies tables', () => {
  const season = makeSeason();
  const arr = season.dungeons[11].enemies;
  assert.strictEqual(enemyAt(arr, 1)[0], 10);
  assert.strictEqual(enemyAt(arr, 2).name, 'Boss A');
  assert.strictEqual(enemyAt(arr, 99), null);
  const obj = season.dungeons[12].enemies;
  assert.strictEqual(enemyAt(obj, 1)[0], 7);
  assert.strictEqual(enemyAt(obj, 3).name, 'Boss C');
  assert.strictEqual(enemyAt(obj, 2), null); // sparse gap
  assert.strictEqual(enemyAt(null, 1), null);
});

test('pullCount handles array- and object-shaped pull lists', () => {
  assert.strictEqual(pullCount({ value: { pulls: [{}, {}, {}] } }), 3);
  assert.strictEqual(pullCount({ value: { pulls: { 1: {}, 2: {} } } }), 2);
  assert.strictEqual(pullCount({ value: { pulls: [] } }), 0);
  assert.strictEqual(pullCount({ value: {} }), 0);
  assert.strictEqual(pullCount(null), 0);
});

test('buildPlan: forces, cumulative totals and bosses per pull', () => {
  const season = makeSeason();
  const preset = {
    uid: 'u1', text: 'T',
    value: {
      pulls: [
        { 1: [1], color: 'ff3eff' }, // trash: enemy 1 -> 10
        { 2: [1], color: 'ff3eff' }, // Boss A -> 5
        { 3: [1], color: 'ff3eff' }, // Boss B -> 3
      ],
    },
  };
  const plan = buildPlan(season, 11, preset);
  assert.deepStrictEqual(plan.forces, [10, 5, 3]);
  assert.deepStrictEqual(plan.cum, [10, 15, 18]);
  assert.strictEqual(plan.total, 18);
  assert.strictEqual(plan.count, 3);
  assert.deepStrictEqual(plan.bosses, [
    [],
    [{ name: 'Boss A', encounterID: 100, displayId: undefined }],
    [{ name: 'Boss B', encounterID: 200, displayId: undefined }],
  ]);
  // string parts interleave forces and boss ids per pull: "3,10,5,100,3,200"
  assert.strictEqual(fingerprint(plan), refFingerprint(plan));
  assert.strictEqual(fingerprint(plan), fingerprint(plan)); // deterministic
});

test('buildPlan: clone overrides replace the base force (1-based keys)', () => {
  const season = makeSeason();
  // dungeon 12, enemy 3 has clones { [1] = 4, [2] = 6 } (array shape)
  const preset = {
    value: {
      pulls: [
        { 1: [1] },        // enemy 1 -> 7
        { 3: [1, 2] },     // clones 1+2 -> 4 + 6 = 10
      ],
    },
  };
  const plan = buildPlan(season, 12, preset);
  assert.deepStrictEqual(plan.forces, [7, 10]);
  assert.deepStrictEqual(plan.cum, [7, 17]);
  assert.strictEqual(plan.total, 17);
  assert.strictEqual(plan.bosses[1][0].name, 'Boss C');
});

test('buildPlan: missing season, preset or pulls yield null', () => {
  const season = makeSeason();
  const preset = { value: { pulls: [{ 1: [1] }] } };
  assert.strictEqual(buildPlan(season, 99, preset), null);
  assert.strictEqual(buildPlan(season, 11, null), null);
  assert.strictEqual(buildPlan(null, 11, preset), null);
  assert.strictEqual(buildPlan(season, 11, { value: { pulls: [] } }), null);
  assert.strictEqual(buildPlan(season, 11, {}), null);
});

test('fingerprint: golden values computed with exact arithmetic', () => {
  // Externally verified: string "3,10,2554,20,70,<16-byte cyrillic name>"
  // -> 45 bytes, djb2 mod 2^31-1 = 0x43b00fdb.
  const plan = {
    count: 3, forces: [10, 20, 70], cum: [10, 30, 100], total: 100,
    bosses: [
      [{ name: 'Viceroy Nezhar', encounterID: 2554 }],
      [],
      [{ name: 'Щитоспинный жук' }],
    ],
  };
  assert.strictEqual(fingerprint(plan), '45:43b00fdb');
  // simple shapes
  assert.strictEqual(fingerprint({ count: 1, forces: [5], bosses: [[]] }), '3:0b878937');
  assert.strictEqual(fingerprint(null), null);
});

test('fingerprint: matches the reference transcription on varied plans', () => {
  const season = makeSeason();
  const plans = [
    buildPlan(season, 11, { value: { pulls: [{ 1: [1] }, { 2: [1] }, { 3: [1] }] } }),
    buildPlan(season, 12, { value: { pulls: [{ 3: [1, 2] }, { 1: [1] }] } }),
    buildPlan(season, 11, { value: { pulls: [{ 2: [1] }] } }),
  ];
  for (const plan of plans) {
    assert.ok(plan, 'plan built');
    assert.strictEqual(fingerprint(plan), refFingerprint(plan));
  }
});

test('pullAtForces: pull ranges are (cum[i-1], cum[i]]', () => {
  const season = makeSeason();
  const plan = buildPlan(season, 12, {
    value: { pulls: [{ 3: [1, 2] }, { 1: [1] }] },
  });
  // cum = [10, 17], total = 17 (pull 1 = Boss C clones 4+6, pull 2 = enemy 1)
  assert.strictEqual(pullAtForces(plan, 0), 1);    // start of the route
  assert.strictEqual(pullAtForces(plan, 6), 1);
  assert.strictEqual(pullAtForces(plan, 9), 1);
  assert.strictEqual(pullAtForces(plan, 10), 2);   // boundary -> next pull
  assert.strictEqual(pullAtForces(plan, 11), 2);
  assert.strictEqual(pullAtForces(plan, 16), 2);
  assert.strictEqual(pullAtForces(plan, 17), null); // route complete
  assert.strictEqual(pullAtForces(plan, 99), null);
  assert.strictEqual(pullAtForces(null, 5), null);
});

test('forcesAt: binary search over a sorted timeline', () => {
  const tl = [{ t: 100, forces: 5 }, { t: 200, forces: 15 }, { t: 300, forces: 20 }];
  assert.strictEqual(forcesAt(tl, 0), 0);
  assert.strictEqual(forcesAt(tl, 99), 0);
  assert.strictEqual(forcesAt(tl, 100), 5);
  assert.strictEqual(forcesAt(tl, 150), 5);
  assert.strictEqual(forcesAt(tl, 250), 15);
  assert.strictEqual(forcesAt(tl, 9999), 20);
  assert.strictEqual(forcesAt([], 100), 0);
});
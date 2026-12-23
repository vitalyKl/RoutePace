'use strict';

// Route plan builder for the external analyzer (stage 4 support).
//
// JavaScript mirror of Data:Plan / Data:Fingerprint from the Lua addon:
// turns an MDT preset (from MythicDungeonTools.lua SavedVariables) plus the
// SeasonData enemy table into per-pull forces / cumulative totals / bosses,
// and a deterministic djb2 fingerprint of that plan. The analyzer needs it
// to map Bloodlust casts (timestamps) onto route pulls when reconciling a
// run against the player's Bloodlust plan. The two implementations must
// stay in sync: the fingerprint computed here has to equal the one the
// addon stored in RP.db.lustPlans.
//
// lua-data parsing notes that drive this port:
//   * SeasonData enemy entries are Lua mixed tables { count, npcID = ... }:
//     the positional count lands at array index 0, named fields are
//     properties. A consecutive enemies table { [1]..[n] } parses as a real
//     array (0-based), a sparse one stays an object (1-based keys) - hence
//     enemyAt() below.
//   * An MDT pull is { [enemyIdx] = { cloneIdx, ... }, color = "..." }:
//     numeric enemy keys plus the named "color" field, always an object.

// Enemies table entry by 1-based SeasonData index, array- or object-shaped.
function enemyAt(enemies, idx) {
  if (!enemies || typeof enemies !== 'object') return null;
  const e = Array.isArray(enemies) ? enemies[idx - 1] : enemies[idx];
  return e && typeof e === 'object' ? e : null;
}

// Lua 1-based key access on a lua-data table: consecutive keys { [1]=a,
// [2]=b } parse as a real (0-based) array, sparse ones stay objects. Reading
// t[k] on the array shape would be off by one, so normalize here.
function luaGet(t, k) {
  if (t == null) return undefined;
  if (typeof t !== 'object') return undefined;
  return Array.isArray(t) ? t[k - 1] : t[k];
}

// Number of pulls in an MDT preset (value.pulls), 0 when unusable.
function pullCount(preset) {
  const pulls = preset && preset.value && preset.value.pulls;
  if (!pulls) return 0;
  if (Array.isArray(pulls)) return pulls.length;
  return Object.keys(pulls).filter(k => Number.isInteger(Number(k))).length;
}

// { count, forces[], cum[], total, bosses[][] } or null when the preset or
// the season data cannot produce a plan. Mirrors Data:Plan exactly.
function buildPlan(season, dungeonIdx, preset) {
  const data = season && season.dungeons && season.dungeons[dungeonIdx];
  if (!data || typeof data !== 'object' || !preset || typeof preset !== 'object') return null;
  const enemies = data.enemies;
  const pulls = preset.value && preset.value.pulls;
  if (!enemies || typeof enemies !== 'object' || !pulls) return null;
  const n = pullCount(preset);
  if (n === 0) return null;

  const forces = [];
  const cum = [];
  const bosses = [];
  let running = 0;
  for (let i = 0; i < n; i++) {
    const pull = Array.isArray(pulls) ? pulls[i] : pulls[i + 1];
    let f = 0;
    const list = [];
    if (pull && typeof pull === 'object') {
      for (const [k, clones] of Object.entries(pull)) {
        const eIdx = Number(k);
        if (!Number.isInteger(eIdx) || !Array.isArray(clones)) continue; // "color" etc.
        const enemy = enemyAt(enemies, eIdx);
        if (!enemy) continue;
        for (const cIdx of clones) {
          const override = luaGet(enemy.clones, cIdx);
          const ov = Number(override);
          f += Number.isFinite(ov) ? ov : (Number(enemy[0]) || 0);
        }
        if (enemy.isBoss) {
          list.push({
            name: enemy.name,
            encounterID: enemy.encounterID,
            displayId: enemy.displayId,
          });
        }
      }
    }
    forces.push(f);
    running += f;
    cum.push(running);
    bosses.push(list);
  }
  return { count: n, forces, cum, total: running, bosses };
}

// Deterministic djb2 fingerprint of a plan, byte-exact with the Lua addon's
// Data:Fingerprint: parts joined by "," then hashed over the UTF-8 bytes,
// formatted "<byteLength>:<8 hex digits>". Must stay in sync with Data.lua.
function fingerprint(plan) {
  if (!plan || typeof plan !== 'object') return null;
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
  let h = 5381;
  for (const byte of bytes) h = (h * 33 + byte) % 2147483647;
  return `${bytes.length}:${h.toString(16).padStart(8, '0')}`;
}

// Which pull a cumulative force level falls into. Pull i covers the range
// (cum[i-1], cum[i]]: a cast at exactly a boundary belongs to the NEXT pull
// (the previous one is complete, the group moves on). 0 forces -> pull 1;
// at or past the route total -> null (nothing is being pulled).
function pullAtForces(plan, forces) {
  if (!plan || !plan.total || forces == null) return null;
  if (forces <= 0) return 1;
  for (let i = 0; i < plan.count; i++) {
    if (plan.cum[i] > forces) return i + 1;
  }
  return null;
}

// Cumulative forces at an epoch from a sorted [{ t, forces }] timeline
// (same semantics as benchmark-builder's forcesAt; kept local so lust-review
// does not depend on the benchmark module).
function forcesAt(timeline, epochMs) {
  let lo = 0, hi = timeline.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t <= epochMs) { best = timeline[mid].forces; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

module.exports = { enemyAt, pullCount, buildPlan, fingerprint, pullAtForces, forcesAt };
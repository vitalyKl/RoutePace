// Regenerate RoutePace/SeasonData.lua from MythicDungeonTools' static data.
//
//   node tools/regen_season.js [MDT_DIR] [SEASON_FILE]
//
// Defaults: MDT_DIR = the game's AddOns\MythicDungeonTools\Midnight folder,
// SEASON_FILE = the game's AddOns\RoutePace\SeasonData.lua.
//
// What it mirrors from MDT (see MDT/Midnight/*.lua):
//   dungeonIndex, mapID, zoneIds, subzoneAreaIDs, dungeonTotalCount, and
//   per-enemy: count (force), npcID (stable creature id used by the combat
//   log analyzer), isBoss/encounterID/name (bosses), displayId (boss portrait
//   id used by the HUD).
//
// Manual tuning is preserved: "clones = { ... }" overrides present in the
// previous snapshot are carried over to the same dungeon (by mapID) and enemy
// index, so regeneration never loses hand-corrected force values.
//
// Run this once per M+ season (or whenever MDT's data files change).

const fs = require('fs');
const path = require('path');

const MDT_DIR = process.argv[2] ||
  'E:\\World of Warcraft\\_retail_\\Interface\\AddOns\\MythicDungeonTools\\Midnight';
const SEASON_FILE = process.argv[3] ||
  'E:\\World of Warcraft\\_retail_\\Interface\\AddOns\\RoutePace\\SeasonData.lua';

// ---------------------------------------------------------------- MDT parse
function parseMDT(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const d = { enemies: [] };
  let m = text.match(/local dungeonIndex = (\d+)/);
  if (!m) return null;
  d.dungeonIndex = +m[1];
  m = text.match(/mapID = (\d+)/);
  if (m) d.mapID = +m[1];
  m = text.match(/zoneIds = \{ ([^}]*)\}/);
  if (m) d.zones = m[1].match(/\d+/g).map(Number);
  m = text.match(/subzoneAreaIDs = \{ ([^}]*)\}/);
  if (m) d.subzones = m[1].match(/\d+/g).map(Number);
  m = text.match(/dungeonTotalCount\[\w+\] = \{ normal = (\d+)/);
  if (m) d.total = +m[1];

  let inE = false, cur = null;
  for (const line of lines) {
    if (/^MDT\.dungeonEnemies\[/.test(line)) { inE = true; continue; }
    if (!inE) continue;
    if ((m = line.match(/^  \[(\d+)\] = \{/))) {
      if (cur) d.enemies.push(cur);
      cur = { idx: +m[1] };
      continue;
    }
    if (!cur) continue;
    if ((m = line.match(/^\s*\["name"\] = "([^"]+)"/))) cur.name = m[1];
    else if ((m = line.match(/^\s*\["id"\] = (\d+)/))) cur.npcID = +m[1];
    else if ((m = line.match(/^\s*\["count"\] = (\d+)/))) cur.count = +m[1];
    else if ((m = line.match(/^\s*\["displayId"\] = (\d+)/))) cur.displayId = +m[1];
    else if ((m = line.match(/^\s*\["encounterID"\] = (\d+)/))) cur.encounterID = +m[1];
    else if (/^\s*\["isBoss"\] = true/.test(line)) cur.isBoss = true;
  }
  if (cur) d.enemies.push(cur);
  return d;
}

// --------------------------------------------------- old snapshot: overrides
function parseOldOverrides(file) {
  // mapID -> enemyIdx -> raw entry body (everything inside the braces)
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  let curMap = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    let m = line.match(/\{ mapID = (\d+)/);
    if (m) { curMap = +m[1]; continue; }
    m = line.match(/^\s*\[(\d+)\] = \{(.*)$/);
    if (m && curMap) {
      const body = m[2].replace(/\}\s*,\s*$/, '').trim();
      if (/clones\s*=/.test(body)) {
        if (!map.has(curMap)) map.set(curMap, {});
        map.get(curMap)[+m[1]] = body;
      }
    }
  }
  return map;
}

// ------------------------------------------------------------------ generate
const dungeons = [];
for (const f of fs.readdirSync(MDT_DIR).filter(f => f.endsWith('.lua'))) {
  const d = parseMDT(path.join(MDT_DIR, f));
  if (d && d.mapID && d.zones && d.total) dungeons.push(d);
}
dungeons.sort((a, b) => a.dungeonIndex - b.dungeonIndex);

const overrides = parseOldOverrides(SEASON_FILE);
const warnings = [];
let out = [];
out.push('-- Auto-generated snapshot of MythicDungeonTools season data.');
out.push('-- Source: MythicDungeonTools/Midnight/*.lua. Regenerate with:');
out.push('--   node tools/regen_season.js   (run once per M+ season)');
out.push('-- Manual "clones" overrides from the previous snapshot are kept.');
out.push('-- zones / subzones mirror MDT:RegisterDungeonLocation (zone ids reported by');
out.push('-- C_Map.GetBestMapForUnit) and are what dungeon detection matches on.');
out.push('-- displayId feeds the boss portraits on the HUD bar.');
out.push('-- Generated: ' + new Date().toISOString().slice(0, 10));
out.push('');
out.push('local _, RP = ...');
out.push('');
out.push('RP.Season = {');
out.push('  dungeons = {');
for (const d of dungeons) {
  out.push(`    [${d.dungeonIndex}] = { mapID = ${d.mapID}, total = ${d.total}, zones = { ${d.zones.join(', ')} }, subzones = { ${(d.subzones || []).join(', ')} }, enemies = {`);
  // encounter ids shared by several enemies in one dungeon are ambiguous
  // (ENCOUNTER_END would mark all of them killed), so they are dropped and
  // the tracker falls back to name matching for those bosses.
  const encCount = new Map();
  for (const e of d.enemies) {
    if (e.encounterID) encCount.set(e.encounterID, (encCount.get(e.encounterID) || 0) + 1);
  }
  // Duplicate npc ids inside one dungeon are ambiguous for the analyzer's
  // force attribution (spec 4.2.3): keep the data, warn loudly.
  const npcCount = new Map();
  for (const e of d.enemies) {
    if (e.npcID) npcCount.set(e.npcID, (npcCount.get(e.npcID) || 0) + 1);
  }
  for (const [id, n] of npcCount) {
    if (n > 1) warnings.push(`${d.dungeonIndex}: npcID ${id} used by ${n} enemy entries (ambiguous)`);
  }
  for (const e of d.enemies) {
    const ov = overrides.get(d.mapID) && overrides.get(d.mapID)[e.idx];
    if (ov) { // hand-tuned entry from the previous snapshot is kept verbatim
      // Overrides travel by enemy index (the old snapshot has no npc ids);
      // when both sides carry a name, verify they still denote the same enemy.
      const nm = ov.match(/name\s*=\s*"([^"]+)"/);
      if (nm && e.name && nm[1].toLowerCase() !== e.name.toLowerCase()) {
        warnings.push(`clones override at [${d.mapID}][${e.idx}] names "${nm[1]}" but MDT now says "${e.name}" - verify identity`);
      }
      out.push(`      [${e.idx}] = { ${ov} },`);
      continue;
    }
    const npc = e.npcID ? ', npcID = ' + e.npcID : '';
    // Names let the combat-log analyzer attribute UNIT_DIED entries to the
    // season snapshot (the GUID itself carries no NPC id).
    const nm = e.name && !e.isBoss ? ', name = "' + e.name.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"' : '';
    if (e.isBoss || e.encounterID) {
      const enc = e.encounterID && encCount.get(e.encounterID) === 1 ? ', encounterID = ' + e.encounterID : '';
      out.push(`      [${e.idx}] = { ${e.count || 0}, isBoss = true, name = "${e.name}"${npc}${enc}${e.displayId ? ', displayId = ' + e.displayId : ''} },`);
    } else {
      const force = e.count || 0;
      out.push(`      [${e.idx}] = { ${force}${npc}${nm} },`);
    }
    if ((e.isBoss || e.encounterID) && !e.displayId) warnings.push(`${e.name}: no displayId in MDT data`);
    if (!e.npcID) warnings.push(`${e.name || 'enemy ' + e.idx}: no npc id in MDT data`);
  }
  out.push('    } },');
}
out.push('  },');
out.push('}');
out.push('');

fs.writeFileSync(SEASON_FILE, out.join('\r\n'), 'utf8');
console.log(`wrote ${SEASON_FILE}: ${dungeons.length} dungeons, ${dungeons.reduce((a, d) => a + d.enemies.length, 0)} enemies`);
for (const w of warnings) console.log('warn: ' + w);
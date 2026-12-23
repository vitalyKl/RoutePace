'use strict';
const { parseLuaFile } = require('./lua-data');

// NPC knowledge for the combat-log parser, built from SeasonData.lua
// (spec 4.2.3).
//
// The GUID in UNIT_DIED carries no NPC id, so deaths are attributed by name.
// Within one dungeon the name is the stable key: duplicate names are summed
// (any death of that name is dungeon progress) but recorded as a warning,
// because per-entry force attribution becomes ambiguous.
//
// Note: combat-log names are localized like the client. The season snapshot
// is enUS; on other locales unknown names are reported instead of counted.

function normalizeName(name) {
  return String(name || '').trim().toLowerCase();
}

// Reads RP.Season out of a SeasonData.lua file.
function loadSeason(file) {
  const fs = require('fs');
  const { roots } = parseLuaFile(fs.readFileSync(file, 'utf8'));
  const season = roots.RP && roots.RP.Season;
  if (!season || !season.dungeons) throw new Error('no RP.Season.dungeons in ' + file);
  return season;
}

// season.dungeons -> { dungeons: { [idx]: { mapID, total, byName } }, warnings }
// Enemy entries are Lua mixed tables { force, npcID = ..., name = ... },
// which lua-data parses as an array carrying the named fields as properties.
function buildNpcMap(season) {
  const dungeons = {};
  const warnings = [];
  for (const [idxStr, d] of Object.entries(season.dungeons || {})) {
    const idx = Number(idxStr);
    const byName = new Map();
    const enemies = d.enemies || {};
    for (const e of Object.values(enemies)) {
      if (!Array.isArray(e)) continue;
      const name = e.name;
      if (!name) continue;
      const forces = Number(e[0]) || 0;
      const key = normalizeName(name);
      const prev = byName.get(key);
      if (prev) {
        prev.forces += forces;
        prev.duplicate = true;
        warnings.push(`dungeon ${idx}: duplicate enemy name "${name}" - forces summed, attribution ambiguous`);
      } else {
        byName.set(key, {
          name,
          forces,
          npcID: e.npcID || null,
          isBoss: !!e.isBoss,
          encounterID: e.encounterID || null,
          duplicate: false,
        });
      }
    }
    dungeons[idx] = { mapID: d.mapID || null, total: Number(d.total) || 0, byName };
  }
  return { dungeons, warnings };
}

// Name lookup for one dungeon; null when the dungeon or name is unknown.
function lookup(npcMap, dungeonIdx, rawName) {
  const d = npcMap.dungeons[dungeonIdx];
  if (!d) return null;
  return d.byName.get(normalizeName(rawName)) || null;
}

// Boss evidence for the matcher: encounter ids and names of one dungeon.
function dungeonBosses(npcMap, dungeonIdx) {
  const d = npcMap.dungeons[dungeonIdx];
  if (!d) return [];
  const out = [];
  for (const b of d.byName.values()) {
    if (b.isBoss || b.encounterID) out.push(b);
  }
  return out;
}

module.exports = { loadSeason, buildNpcMap, lookup, normalizeName, dungeonBosses };
'use strict';
const { parseLuaFile } = require('./lua-data');

// NPC knowledge for the combat-log parser, built from SeasonData.lua
// (spec 4.2.3).
//
// Advanced-log creature GUIDs embed the NPC id
// (Creature-0-4243-2813-99583-236085-00012AFB2B), the preferred,
// locale-independent attribution key. Older logs (hex GUIDs carry no NPC id)
// fall back to the localized name: within one dungeon the name is the stable
// key, and duplicate names are summed (any death of that name is dungeon
// progress) with a warning, because per-entry attribution becomes ambiguous.
//
// Note: the season snapshot is enUS; on other locales the name fallback may
// miss and such deaths are reported as unknown.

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
    const byNpcId = new Map();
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
      // Per-entry snapshot for NPC-id attribution: the same name may appear
      // as several distinct entries (e.g. two Sayaad variants), and a single
      // death must count one entry's forces, not the summed name total.
      if (e.npcID) {
        if (byNpcId.has(e.npcID)) {
          warnings.push(`dungeon ${idx}: duplicate npcID ${e.npcID} ("${name}") - first entry kept`);
        } else {
          byNpcId.set(e.npcID, {
            name,
            forces,
            npcID: e.npcID,
            isBoss: !!e.isBoss,
            encounterID: e.encounterID || null,
            duplicate: false,
          });
        }
      }
    }
    dungeons[idx] = {
      mapID: d.mapID || null,
      total: Number(d.total) || 0,
      zones: Array.isArray(d.zones) ? d.zones : [],
      subzones: Array.isArray(d.subzones) ? d.subzones : [],
      byName,
      byNpcId,
    };
  }
  return { dungeons, warnings };
}

// Name lookup for one dungeon; null when the dungeon or name is unknown.
function lookup(npcMap, dungeonIdx, rawName) {
  const d = npcMap.dungeons[dungeonIdx];
  if (!d) return null;
  return d.byName.get(normalizeName(rawName)) || null;
}

// NPC-id lookup for one dungeon; null when the dungeon or id is unknown.
function lookupByNpcId(npcMap, dungeonIdx, npcId) {
  const d = npcMap.dungeons[dungeonIdx];
  if (!d || npcId == null) return null;
  return d.byNpcId.get(npcId) || null;
}

// Identify the dungeon a log was played in from MAP_CHANGE zone hints.
// Tally zone-id matches per dungeon and require a unique leader: zone ids can
// be shared between neighbouring dungeons, so a single shared hint is a tie,
// and ids matching nothing (raids, hubs) simply do not vote.
function detectDungeonFromZones(npcMap, zoneIds) {
  const votes = new Map();
  for (const z of zoneIds) {
    if (z == null) continue;
    for (const [idxStr, d] of Object.entries(npcMap.dungeons)) {
      if (d.zones.includes(z) || d.subzones.includes(z) || d.mapID === z) {
        const idx = Number(idxStr);
        votes.set(idx, (votes.get(idx) || 0) + 1);
      }
    }
  }
  let best = null;
  let bestN = 0;
  let tie = false;
  for (const [idx, n] of votes) {
    if (n > bestN) { best = idx; bestN = n; tie = false; }
    else if (n === bestN) { tie = true; }
  }
  return tie || best == null ? null : best;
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

module.exports = { loadSeason, buildNpcMap, lookup, lookupByNpcId, normalizeName, dungeonBosses, detectDungeonFromZones };
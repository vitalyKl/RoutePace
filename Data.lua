local _, RP = ...

--[[
Route data comes from two independent, stable sources:

  * RP.Season (SeasonData.lua) - a compact snapshot of MDT's static season
    data: map ids, total enemy count, per-enemy forces and boss info. It is
    generated from MDT's data files, so nothing here depends on MDT's runtime
    namespace; when the season changes the snapshot is simply regenerated.
  * MythicDungeonToolsDB (SavedVariables) - the routes themselves, the same
    data MDT writes and every other addon reads.

Live tracking never goes through MDT at all - it uses the built-in scenario
and challenge mode APIs in Tracker.lua. Every access below is type-checked,
so missing or changed data degrades the addon instead of breaking it.
]]
local Data = {}
RP.Data = Data

local function Season()
  local s = RP.Season
  return type(s) == "table" and s.dungeons or nil
end

-- MDT's runtime namespace, used only when MDT exposes it globally itself.
-- (It usually does not; everything else works without it.)
local function MDT()
  local m = rawget(_G, "MythicDungeonTools")
  return type(m) == "table" and m or nil
end

-- MDT's SavedVariables: routes live here and are stable across versions.
local function MDTDB()
  local db = rawget(_G, "MythicDungeonToolsDB")
  if type(db) == "table" and type(db.global) == "table" then return db.global end
  return nil
end

function Data:Available()
  return Season() ~= nil
end

function Data:MapID(dungeonIdx)
  local season = Season()
  local d = season and season[dungeonIdx]
  if type(d) == "table" and d.mapID then return d.mapID end
  local m = MDT()
  local info = m and m.mapInfo and m.mapInfo[dungeonIdx]
  return type(info) == "table" and info.mapID or nil
end

-- Localized dungeon name. The season mapID lives in the challenge-mode id
-- space, so the plain map APIs may not know it; the zone ids and subzone area
-- ids (the same ones MDT matches locations with) are in the normal map space
-- and are tried first.
function Data:Name(dungeonIdx)
  local season = Season()
  local d = season and season[dungeonIdx]
  local candidates = {}
  if type(d) == "table" then
    if type(d.subzones) == "table" then
      for _, areaID in ipairs(d.subzones) do candidates[#candidates + 1] = { area = areaID } end
    end
    if type(d.zones) == "table" then
      for _, zoneID in ipairs(d.zones) do candidates[#candidates + 1] = { map = zoneID } end
    end
  end
  local mapID = self:MapID(dungeonIdx)
  if mapID then candidates[#candidates + 1] = { map = mapID } end
  if C_Map then
    for _, c in ipairs(candidates) do
      if c.area and C_Map.GetAreaInfo then
        local ok, name = pcall(C_Map.GetAreaInfo, c.area)
        if ok and type(name) == "string" and name ~= "" then return name end
      elseif c.map and C_Map.GetMapInfo then
        local ok, info = pcall(C_Map.GetMapInfo, c.map)
        if ok and type(info) == "table" and type(info.name) == "string" and info.name ~= "" then
          return info.name
        end
      end
    end
  end
  local m = MDT()
  local name = m and m.dungeonList and m.dungeonList[dungeonIdx]
  return type(name) == "string" and name or nil
end

-- Total enemy count of the dungeon (fallback for the scenario total).
function Data:TotalForces(dungeonIdx)
  local season = Season()
  local d = season and season[dungeonIdx]
  return type(d) == "table" and tonumber(d.total) or 0
end

------------------------------------------------------------------------
-- Dungeon detection (built-in APIs first)
------------------------------------------------------------------------
-- Map the zone we stand in to a dungeon the way MDT does: zone ids registered
-- by the dungeon (GetBestMapForUnit), subzone text to break shared-zone ties,
-- challenge map id as the last built-in option.
function Data:Detect()
  local season = Season()
  if not season then return nil end

  local zoneID
  local ok2, z = pcall(C_Map.GetBestMapForUnit, "player")
  if ok2 and z and not RP.issecret(z) then zoneID = z end

  if zoneID then
    local candidates = nil
    for idx, d in pairs(season) do
      if type(d) == "table" and type(d.zones) == "table" then
        for _, zz in ipairs(d.zones) do
          if zz == zoneID then
            candidates = candidates or {}
            candidates[#candidates + 1] = idx
            break
          end
        end
      end
    end
    if candidates then
      if #candidates == 1 then return candidates[1] end
      -- Shared entrance zones: prefer the dungeon whose subzone we are in.
      local ok3, sub = pcall(GetSubZoneText)
      if ok3 and type(sub) == "string" and sub ~= "" then
        for _, idx in ipairs(candidates) do
          local d = season[idx]
          if type(d) == "table" and type(d.subzones) == "table" then
            for _, areaID in ipairs(d.subzones) do
              local ok4, name = pcall(C_Map.GetAreaInfo, areaID)
              if ok4 and name == sub then return idx end
            end
          end
        end
      end
      table.sort(candidates)
      return candidates[1]
    end
  end

  -- In a key: Blizzard reports the challenge map id directly.
  local ok, active = pcall(C_ChallengeMode.GetActiveChallengeMapID)
  if ok and active and not RP.issecret(active) then
    for idx, d in pairs(season) do
      if type(d) == "table" and d.mapID == active then return idx end
    end
  end
  -- Fallback: MDT's own zone mapping, only if MDT exposes it.
  local m = MDT()
  if m and type(m.GetDungeonIdxForCurrentLocation) == "function" then
    local ok5, idx = pcall(m.GetDungeonIdxForCurrentLocation, m)
    if ok5 and idx then return idx end
  end
  return nil
end

------------------------------------------------------------------------
-- Routes (MDT presets saved in MythicDungeonToolsDB)
------------------------------------------------------------------------
-- All valid presets of a dungeon, sorted by name. { preset, ... }
function Data:Routes(dungeonIdx)
  local g = MDTDB()
  local list = g and g.presets and g.presets[dungeonIdx]
  local found = {}
  if type(list) ~= "table" then return found end
  for _, preset in pairs(list) do
    if type(preset) == "table" and type(preset.value) == "table"
      and type(preset.value.pulls) == "table" then
      found[#found + 1] = preset
    end
  end
  table.sort(found, function(a, b) return tostring(a.text or "") < tostring(b.text or "") end)
  return found
end

-- The route to follow: our saved pick, else the one MDT has selected, else the first.
function Data:SelectedPreset(dungeonIdx)
  local list = self:Routes(dungeonIdx)
  if #list == 0 then return nil end
  local pick = RP.db and RP.db.routePick and RP.db.routePick[dungeonIdx]
  if pick then
    for _, preset in ipairs(list) do
      if preset.uid == pick then return preset end
    end
  end
  local g = MDTDB()
  local idx = g and g.currentPreset and g.currentPreset[dungeonIdx]
  if type(idx) == "number" and type(g.presets) == "table" then
    local cur = g.presets[dungeonIdx] and g.presets[dungeonIdx][idx]
    if type(cur) == "table" then
      for _, preset in ipairs(list) do
        if preset == cur then return preset end
      end
    end
  end
  return list[1]
end

function Data:RouteText(preset)
  return type(preset) == "table" and preset.text or "?"
end

------------------------------------------------------------------------
-- The plan: forces and bosses per pull of a preset
------------------------------------------------------------------------
-- Enemy entries in the season snapshot are positional: { count }, with
-- optional isBoss / encounterID / name (bosses) and clones = { [c] = count }.
-- { count, forces = {per pull}, cum = {cumulative after pull}, total,
--   bosses = { per pull = { { name, encounterID }, ... } } } or nil.
function Data:Plan(dungeonIdx, preset)
  local season = Season()
  local data = season and season[dungeonIdx]
  if type(data) ~= "table" or type(preset) ~= "table" then return nil end
  local enemies = data.enemies
  local pulls = preset.value and preset.value.pulls
  if type(enemies) ~= "table" or type(pulls) ~= "table" then return nil end
  local n = #pulls
  if n == 0 then return nil end

  local forces, cum, bosses = {}, {}, {}
  local running = 0
  for i = 1, n do
    local pull = pulls[i]
    local f, list = 0, {}
    if type(pull) == "table" then
      for eIdx, clones in pairs(pull) do
        if type(eIdx) == "number" and type(clones) == "table" then
          local enemy = enemies[eIdx]
          if type(enemy) == "table" then
            for _, cIdx in ipairs(clones) do
              local override = type(enemy.clones) == "table" and tonumber(enemy.clones[cIdx]) or nil
              f = f + (override or tonumber(enemy[1]) or 0)
            end
            if enemy.isBoss then
              list[#list + 1] = { name = enemy.name, encounterID = enemy.encounterID,
                displayId = enemy.displayId }
            end
          end
        end
      end
    end
    forces[i] = f
    running = running + f
    cum[i] = running
    bosses[i] = list
  end
  return { count = n, forces = forces, cum = cum, total = running, bosses = bosses }
end
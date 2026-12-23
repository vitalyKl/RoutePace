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
-- Map the zone we stand in to a dungeon the way MDT does. Returns the index
-- and a status string (spec 4.1.4):
--   "ok"        - one unambiguous result;
--   "ambiguous" - several dungeons match and nothing resolves the tie;
--   "none"      - no match at all.
-- An ambiguous result is never silently resolved to "the first one": callers
-- must treat it as unknown and must not fall back to the previous run.
-- Order of evidence: the challenge map id (definitive inside a key), then the
-- zone ids registered by the dungeon, subzone text to break shared-zone ties,
-- and MDT's own mapping as a last resort.
function Data:DetectEx()
  local season = Season()
  if not season then return nil, "none" end

  -- In a key: Blizzard reports the challenge map id directly, which is the
  -- definitive identity of the run.
  local ok, active = pcall(C_ChallengeMode.GetActiveChallengeMapID)
  if ok and active and not RP.issecret(active) then
    for idx, d in pairs(season) do
      if type(d) == "table" and d.mapID == active then return idx, "ok" end
    end
  end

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
      if #candidates == 1 then return candidates[1], "ok" end
      -- Shared entrance zones: prefer the dungeon whose subzone we are in.
      local ok3, sub = pcall(GetSubZoneText)
      if ok3 and type(sub) == "string" and sub ~= "" then
        for _, idx in ipairs(candidates) do
          local d = season[idx]
          if type(d) == "table" and type(d.subzones) == "table" then
            for _, areaID in ipairs(d.subzones) do
              local ok4, name = pcall(C_Map.GetAreaInfo, areaID)
              if ok4 and name == sub then return idx, "ok" end
            end
          end
        end
      end
      return nil, "ambiguous"
    end
  end

  -- Fallback: MDT's own zone mapping, only if MDT exposes it.
  local m = MDT()
  if m and type(m.GetDungeonIdxForCurrentLocation) == "function" then
    local ok5, idx = pcall(m.GetDungeonIdxForCurrentLocation, m)
    if ok5 and idx then return idx, "ok" end
  end
  return nil, "none"
end

function Data:Detect()
  local idx = self:DetectEx()
  return idx
end

------------------------------------------------------------------------
-- Boss aliases (spec 4.1.3)
------------------------------------------------------------------------
-- Manual table of alternate names a boss fight is known by, for the cases
-- where the event side and the season snapshot disagree beyond exact match.
-- Keyed by dungeon index, then by the lowercase SeasonData name; the value is
-- the list of alternative (already normalized) names to also accept.
-- Example: Data.BossAliases[11] = { ["rastakhan"] = { "king rastakhan" } }
Data.BossAliases = {}

function Data:GetBossAliases(dungeonIdx, nameLower)
  local t = dungeonIdx and self.BossAliases[dungeonIdx]
  local list = t and t[nameLower]
  return type(list) == "table" and list or {}
end

------------------------------------------------------------------------
-- Benchmark (stage 2): slow-tail pace curves
------------------------------------------------------------------------
-- Snapshot schema v2 (generated into BenchmarkData.lua by
-- tools/build_benchmark.js): meta fields at the root (version, season,
-- generated, checkpointSec, tailPercentile, minSamples), then
-- curves {[dungeon][tier] = { [seconds] = force share }} and per-curve
-- sample stats {[dungeon][tier] = { n, worstSec, insufficient }}.
-- Schema v1 (flat {[dungeon][tier] = curve}) stays readable for safety.
-- All accessors return nil on missing data - they never error.
function Data:GetBenchmark(dungeonIdx, tier)
  local b = RP.Benchmark
  if type(b) ~= "table" then return nil end
  local curve
  if b.version == 2 and type(b.curves) == "table" then
    local d = b.curves[dungeonIdx]
    curve = d and tier and d[tier]
  else
    local d = dungeonIdx and b[dungeonIdx]
    curve = d and tier and d[tier]
  end
  if type(curve) ~= "table" or next(curve) == nil then return nil end
  return curve
end

-- Sample statistics of one curve (v2 snapshots only): { n, worstSec,
-- insufficient }. worstSec is the absolute slowest valid completion
-- (spec 4.3.3); insufficient means the sample is below the build-time
-- minimum, so the HUD must present the curve as "not enough data" and
-- never as a reliable deviation.
function Data:BenchmarkStats(dungeonIdx, tier)
  local b = RP.Benchmark
  if type(b) ~= "table" or b.version ~= 2 or type(b.stats) ~= "table" then return nil end
  local d = b.stats[dungeonIdx]
  local st = d and tier and d[tier]
  if type(st) ~= "table" then return nil end
  return st
end

-- Snapshot meta (v2 only): season, generated, checkpointSec,
-- tailPercentile, minSamples; nil for v1 or empty snapshots.
function Data:BenchmarkInfo()
  local b = RP.Benchmark
  if type(b) ~= "table" or b.version ~= 2 then return nil end
  return {
    season = b.season, generated = b.generated,
    checkpointSec = b.checkpointSec, tailPercentile = b.tailPercentile,
    minSamples = b.minSamples,
  }
end

-- Seconds at which the curve reaches 100% forces (linear interpolation
-- between the checkpoints around the crossing). nil when the curve never
-- reaches 100% inside its checkpoint range or does not exist: the HUD
-- then shows no expected finish rather than a guess (spec 4.3.5).
function Data:BenchmarkExpectedFinish(dungeonIdx, tier)
  local curve = self:GetBenchmark(dungeonIdx, tier)
  if not curve then return nil end
  local times = {}
  for t in pairs(curve) do times[#times + 1] = t end
  table.sort(times)
  local prevT, prevF = 0, 0
  for i = 1, #times do
    local t = times[i]
    local f = curve[t]
    if f >= 1 then
      if f <= prevF then return t end
      return prevT + (1 - prevF) / (f - prevF) * (t - prevT)
    end
    prevT, prevF = t, f
  end
  return nil
end

-- Expected force share at `elapsed` seconds for the curve: linearly
-- interpolated between checkpoints; before the first checkpoint the share
-- grows linearly from 0, after the last one it holds. Deterministic: the
-- same inputs always give the same output.
function Data:BenchmarkPace(dungeonIdx, tier, elapsed)
  local curve = self:GetBenchmark(dungeonIdx, tier)
  if not curve or not elapsed or elapsed <= 0 then return nil end
  local times = {}
  for t in pairs(curve) do times[#times + 1] = t end
  table.sort(times)
  local first = times[1]
  if elapsed <= first then
    return curve[first] * elapsed / first
  end
  for i = 2, #times do
    local t = times[i]
    if elapsed <= t then
      local t0 = times[i - 1]
      local f0, f1 = curve[t0], curve[t]
      return f0 + (f1 - f0) * (elapsed - t0) / (t - t0)
    end
  end
  return curve[times[#times]]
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

------------------------------------------------------------------------
-- Route fingerprint
------------------------------------------------------------------------
-- Compact deterministic fingerprint of a plan (pull count, forces and boss
-- ids/names). Used to detect that an MDT preset changed underneath a saved
-- pick or a future Bloodlust plan. Not cryptographic: a djb2 hash kept exact
-- in doubles, stable across reloads for identical data.
function Data:Fingerprint(plan)
  if type(plan) ~= "table" then return nil end
  local count = tonumber(plan.count) or 0
  local parts = { tostring(count) }
  for i = 1, count do
    parts[#parts + 1] = tostring(plan.forces and plan.forces[i] or 0)
    local bosses = plan.bosses and plan.bosses[i]
    if type(bosses) == "table" then
      for _, b in ipairs(bosses) do
        parts[#parts + 1] = tostring(b and (b.encounterID or b.name or "?") or "?")
      end
    end
  end
  local s = table.concat(parts, ",")
  local h = 5381
  for i = 1, #s do
    h = (h * 33 + s:byte(i)) % 2147483647
  end
  return string.format("%d:%08x", #s, h)
end
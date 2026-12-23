local _, RP = ...
local L = RP.L
local Data = RP.Data

--[[
Live progress, built only on Blizzard APIs:
  * enemy kills: the scenario criteria of the key (C_ScenarioInfo, weighted
    progress "enemy forces"), with C_Scenario.GetStepInfo as fallback;
  * boss kills: ENCOUNTER_END;
  * the key timer: C_ChallengeMode + GetWorldElapsedTime;
  * manual corrections: /rp next, /rp prev.

Forces are matched cumulatively: pull i is done once the real forces reach
the planned forces of every pull before it plus `threshold` of its own.
When the group deviates from the plan a manual next/prev shifts run.offset,
which realigns every later pull.
]]
local Tracker = {}
RP.Tracker = Tracker

Tracker.kills = 0        -- raw enemy forces gained (scenario)
Tracker.killsTotal = 0   -- raw enemy forces required
Tracker.current = 1      -- pull the group should do now
Tracker.status = {}      -- [pullIdx] = "done" | "current" | "upcoming"
Tracker.progress = 0     -- 0..1 share of the current pull already killed
Tracker.planBefore = 0   -- planned forces before the current pull
Tracker.planAfter = 0    -- planned forces after the current pull
Tracker.inCombat = false
Tracker.dungeonIdx = nil
Tracker.detectionState = nil -- Data:DetectEx state: "ok" | "ambiguous" | "none"
Tracker.preset = nil
Tracker.plan = nil       -- Data:Plan result of the followed route
Tracker.forcesStale = false  -- true while the scenario forces could not be read

local function now() return GetServerTime and GetServerTime() or time() end

function Tracker:Run()
  return RP.db and RP.db.run
end

function Tracker:IsTracking()
  return self.dungeonIdx ~= nil and self.preset ~= nil and self.plan ~= nil
end

------------------------------------------------------------------------
-- Run state (persisted so /reload mid-key keeps progress)
------------------------------------------------------------------------
local function newRun(dungeonIdx, preset, challenge)
  return {
    dungeonIdx = dungeonIdx,
    presetUid = preset and preset.uid,
    challenge = challenge,
    updated = now(),
    offset = 0,
    current = 1,
    manualDone = {},
    manualOpen = {},
    killed = {},        -- [encounterID] = true
    killedNames = {},   -- [normalized name] = true
    bossPullDone = {},  -- [pullIdx] = true (kill that matched no boss by name)
    keyLevel = nil,     -- keystone level captured at run start, when readable
    lastKills = nil,    -- last confirmed forces, kept while the API is stale
    lastKillsTotal = nil,
    runId = nil,        -- stable id, assigned when the run is finalized
    finalized = false,
    startServer = challenge and now() or nil,
    finished = false,
  }
end

local function inChallenge()
  local ok, active = pcall(C_ChallengeMode.IsChallengeModeActive)
  return ok and active and true or false
end

------------------------------------------------------------------------
-- Dungeon / route detection
------------------------------------------------------------------------
function Tracker:Refresh(forceNewRun)
  if not RP.db then return end
  local idx, state = Data:DetectEx()
  self.dungeonIdx = idx
  self.detectionState = state
  if idx and RP.db then RP.db.lastDungeonIdx = idx end
  local dungeonIdx = idx
  local preset = dungeonIdx and Data:SelectedPreset(dungeonIdx)
  local plan = (dungeonIdx and preset) and Data:Plan(dungeonIdx, preset) or nil
  self.preset = preset
  self.plan = plan

  if not dungeonIdx then
    -- Unknown or ambiguous location: never carry forces or route state over
    -- from a previous run (spec 4.1.2 / 4.1.4).
    self.kills = 0
    self.killsTotal = 0
    self.forcesStale = false
    self:Update()
    return
  end

  local run = RP.db.run
  local challenge = inChallenge()
  -- A key run that ended while we were not watching (completed, or the group
  -- left the instance) is recorded in the history before its state is dropped.
  if run and run.challenge and not run.finalized and (run.finished or not challenge) then
    RP.RunHistory:Finalize(run, run.finished and "completed" or "abandoned")
  end
  local reusable = run and not forceNewRun
    and run.dungeonIdx == dungeonIdx
    and run.challenge == challenge
    and (now() - (run.updated or 0)) < 4 * 3600
  if not reusable then
    RP.db.run = newRun(dungeonIdx, preset, challenge)
    run = RP.db.run
  end
  if challenge and not run.startServer then run.startServer = now() end
  if challenge and not run.keyLevel then
    local lvl = self:KeyLevel()
    if lvl then run.keyLevel = lvl end
  end
  self:ReadScenario()
  self:Update()
end

function Tracker:ResetProgress()
  if self.dungeonIdx then
    RP.db.run = newRun(self.dungeonIdx, self.preset, inChallenge())
  else
    RP.db.run = nil
  end
  self:ReadScenario()
  self:Update()
end

------------------------------------------------------------------------
-- Scenario criteria (built-in API)
------------------------------------------------------------------------
local function criteriaCount()
  if C_ScenarioInfo and C_ScenarioInfo.GetScenarioStepInfo then
    local ok, info = pcall(C_ScenarioInfo.GetScenarioStepInfo)
    if ok and type(info) == "table" and info.numCriteria then return info.numCriteria end
  end
  if C_Scenario and C_Scenario.GetStepInfo then
    local ok, _, _, num = pcall(C_Scenario.GetStepInfo)
    if ok and type(num) == "number" then return num end
  end
  return 0
end

local function criteriaInfo(i)
  if C_ScenarioInfo and C_ScenarioInfo.GetCriteriaInfo then
    local ok, info = pcall(C_ScenarioInfo.GetCriteriaInfo, i)
    if ok then return info end
  end
  if C_Scenario and C_Scenario.GetCriteriaInfo then
    local ok, info = pcall(C_Scenario.GetCriteriaInfo, i)
    if ok then return info end
  end
  return nil
end

function Tracker:ReadScenario()
  local run = self:Run()
  local found = false
  for i = 1, criteriaCount() do
    local info = criteriaInfo(i)
    if type(info) == "table" then
      if info.isWeightedProgress then
        local raw
        local qs = info.quantityString
        if type(qs) == "string" and not RP.issecret(qs) then raw = tonumber(string.match(qs, "%d+")) end
        local total = info.totalQuantity
        if RP.issecret(total) then total = nil end
        if not raw and type(info.quantity) == "number" and not RP.issecret(info.quantity) and total then
          raw = math.floor(info.quantity / 100 * total + 0.5)
        end
        if raw then
          self.kills = raw
          self.killsTotal = total or (self.dungeonIdx and Data:TotalForces(self.dungeonIdx)) or 0
          if run then
            run.lastKills = self.kills
            run.lastKillsTotal = self.killsTotal
          end
          found = true
        end
      elseif run and info.completed and type(info.description) == "string" and not RP.issecret(info.description) then
        local n = self:NormalizeName(info.description)
        if n then run.killedNames[n] = true end
      end
    end
  end
  if found then
    self.forcesStale = false
  elseif not self.dungeonIdx then
    -- Outside any dungeon: clean slate.
    self.kills = 0
    self.killsTotal = 0
    self.forcesStale = false
  else
    -- The scenario is unreadable right now (API gone, values secret, criteria
    -- not published yet). Keep the last confirmed forces and mark them stale;
    -- never reset progress to 0 just because a value is missing (spec 4.1.2).
    if run and run.lastKills then
      self.kills = run.lastKills
      self.killsTotal = run.lastKillsTotal or self.killsTotal
    end
    if self.killsTotal == 0 then
      self.killsTotal = Data:TotalForces(self.dungeonIdx) or 0
    end
    self.forcesStale = true
  end
end

------------------------------------------------------------------------
-- Boss kills
------------------------------------------------------------------------
-- The key every stored boss name uses: trimmed, lowercased. Both the event
-- side (ENCOUNTER_END, scenario criteria) and the plan side (SeasonData) go
-- through it, so names match exactly without fuzzy tricks.
function Tracker:NormalizeName(name)
  if type(name) ~= "string" then return nil end
  local n = string.match(name, "^%s*(.-)%s*$")
  if not n or n == "" then return nil end
  return string.lower(n)
end

-- Kill state of a boss (spec 4.1.3), strictest match first:
--   1. exact encounterID;
--   2. exact normalized name;
--   3. the explicit alias table for this dungeon (Data.BossAliases).
-- Substring matching is deliberately gone: a partial name must never confirm
-- a kill on its own. Unmatched kills stay unconfirmed until corrected.
function Tracker:IsBossKilled(boss)
  local run = self:Run()
  if not run or type(boss) ~= "table" then return false end
  if boss.encounterID and run.killed[boss.encounterID] then return true end
  local name = self:NormalizeName(boss.name)
  if not name then return false end
  if run.killedNames[name] then return true end
  for _, alt in ipairs(Data:GetBossAliases(self.dungeonIdx, name)) do
    local a = self:NormalizeName(alt)
    if a and run.killedNames[a] then return true end
  end
  return false
end

function Tracker:OnBossKill(encounterID, encounterName)
  local run = self:Run()
  if not run then return end
  if RP.issecret(encounterID) then encounterID = nil end
  if RP.issecret(encounterName) then encounterName = nil end
  local name = self:NormalizeName(encounterName)
  if encounterID then run.killed[encounterID] = true end
  if name then run.killedNames[name] = true end
  table.wipe(run.manualOpen)
  self:Update()
end

------------------------------------------------------------------------
-- Pull matching
------------------------------------------------------------------------
-- Forces value used for matching, including manual corrections.
function Tracker:AdjustedForces()
  local run = self:Run()
  return self.kills + (run and run.offset or 0)
end

function Tracker:Recompute()
  local plan, run = self.plan, self:Run()
  table.wipe(self.status)
  self.progress = 0
  self.planBefore = 0
  self.planAfter = 0
  if not plan or not run then
    self.current = 1
    return
  end

  local pulls = plan
  local n = pulls.count
  local F = self:AdjustedForces()
  local total = self.killsTotal > 0 and self.killsTotal or pulls.total
  local forcesComplete = total > 0 and self.kills >= total
  local threshold = (RP.settings and RP.settings.threshold) or 0.8

  local done = {}
  local laterBossKilled = false
  -- Walk backwards so zero-forces pulls know if anything after them is done.
  for i = n, 1, -1 do
    local f = pulls.forces[i]
    local cumPrev = pulls.cum[i] - f
    local bosses = pulls.bosses[i]
    local bossesOk = true
    if not run.bossPullDone[i] then
      for _, boss in ipairs(bosses) do
        if not self:IsBossKilled(boss) then bossesOk = false end
      end
    end

    local isDone
    if run.manualDone[i] then
      isDone = true
    elseif run.manualOpen[i] then
      isDone = false
    elseif f > 0 then
      isDone = (forcesComplete or F >= cumPrev + f * threshold) and bossesOk
    elseif #bosses > 0 then
      isDone = bossesOk
    else
      -- Nothing to measure (empty pull or zero-forces mobs): done once the
      -- group has moved past it.
      isDone = F >= cumPrev or laterBossKilled
    end
    done[i] = isDone
    if #bosses > 0 and bossesOk then laterBossKilled = true end
  end

  local firstOpen = n + 1
  for i = 1, n do
    if not done[i] then firstOpen = i break end
  end

  if RP.settings.autoAdvance then
    self.current = firstOpen
    run.current = firstOpen
  else
    self.current = math.max(1, math.min(run.current or 1, n + 1))
  end

  for i = 1, n do
    if i == self.current then
      self.status[i] = "current"
    elseif done[i] then
      self.status[i] = "done"
    else
      self.status[i] = "upcoming"
    end
  end

  local cur = self.current
  if cur <= n and pulls.forces[cur] > 0 then
    local cumPrev = pulls.cum[cur] - pulls.forces[cur]
    self.progress = math.max(0, math.min(1, (F - cumPrev) / pulls.forces[cur]))
  end
  self.finished = run.finished or cur > n
  -- Where the plan says the group should be right now (and after this pull).
  self.planBefore = cur > 1 and pulls.cum[math.min(cur - 1, n)] or 0
  self.planAfter = pulls.cum[math.min(cur, n)] or pulls.total
end

local updateQueued = false
function Tracker:Update()
  if updateQueued then return end
  updateQueued = true
  C_Timer.After(0, function()
    updateQueued = false
    Tracker:Recompute()
    local run = Tracker:Run()
    if run then run.updated = now() end
    RP:Fire("TRACKER_UPDATED")
  end)
end

------------------------------------------------------------------------
-- Manual control
------------------------------------------------------------------------
function Tracker:SetCurrent(target)
  local plan, run = self.plan, self:Run()
  if not plan or not run then return end
  local n = plan.count
  target = math.max(1, math.min(target, n + 1))
  if target == self.current then return end
  local cumBefore = target > 1 and plan.cum[target - 1] or 0
  local forward = target > self.current

  table.wipe(run.manualOpen)
  for i = 1, n do
    run.manualDone[i] = i < target or nil
  end
  if forward then
    run.offset = math.max(run.offset, cumBefore - self.kills)
  else
    run.offset = math.min(run.offset, cumBefore - self.kills)
  end
  if target <= n then run.manualOpen[target] = true end
  run.current = target
  self:Recompute()
  RP:Fire("TRACKER_UPDATED")
end

function Tracker:Next()
  if not self:IsTracking() then return end
  self:SetCurrent(self.current + 1)
end

function Tracker:Prev()
  if not self:IsTracking() then return end
  self:SetCurrent(self.current - 1)
end

------------------------------------------------------------------------
-- Route picking
------------------------------------------------------------------------
-- The dungeon the route list refers to: the one we are in, else the last one.
function Tracker:TargetDungeon()
  return self.dungeonIdx or (RP.db and RP.db.lastDungeonIdx)
end

function Tracker:ListRoutes()
  local dungeonIdx = self:TargetDungeon()
  if not dungeonIdx then
    RP:Print(L["No dungeon detected."])
    return
  end
  local list = Data:Routes(dungeonIdx)
  if #list == 0 then
    RP:Print(L["No MDT route found for this dungeon."])
    return
  end
  RP:Print(L["Routes:"], Data:Name(dungeonIdx) or "")
  for i, preset in ipairs(list) do
    local mark = (preset == self.preset) and (" " .. L["(current)"]) or ""
    print(string.format("  %d. %s%s", i, Data:RouteText(preset), mark))
  end
  print("  /rp route <n>")
end

function Tracker:PickRoute(num)
  local dungeonIdx = self:TargetDungeon()
  if not dungeonIdx then
    RP:Print(L["No dungeon detected."])
    return
  end
  local list = Data:Routes(dungeonIdx)
  local preset = num and list[num]
  if not preset then
    RP:Print(L["No such route number."])
    return
  end
  RP.db.routePick[dungeonIdx] = preset.uid
  -- Apply immediately when that is the dungeon we are in; otherwise the pick
  -- is stored and becomes active the next time we enter it.
  if dungeonIdx == self.dungeonIdx then
    self.preset = preset
    self.plan = Data:Plan(dungeonIdx, preset)
    self:Update()
  end
  RP:Print(L["Route set."], Data:RouteText(preset))
end

------------------------------------------------------------------------
-- Timer (built-in API)
------------------------------------------------------------------------
-- Keystone level when readable (nil when secret or unavailable).
function Tracker:KeyLevel()
  local ok, info = pcall(C_ChallengeMode.GetActiveKeystoneInfo)
  if not ok or info == nil then return nil end
  if type(info) == "table" then info = info.keystoneLevel or info.level end
  if type(info) == "number" and info > 0 and not RP.issecret(info) then return info end
  return nil
end

function Tracker:Elapsed()
  local run = self:Run()
  if not run or not run.challenge then return nil end
  if GetWorldElapsedTime then
    local ok, _, elapsed = pcall(GetWorldElapsedTime, 1)
    if ok and type(elapsed) == "number" and not RP.issecret(elapsed) and elapsed > 0 then
      return elapsed
    end
  end
  if run.startServer then return now() - run.startServer end
end

function Tracker:Limit()
  local run = self:Run()
  if run and run.timeLimit then return run.timeLimit end
  local mapID
  local ok, active = pcall(C_ChallengeMode.GetActiveChallengeMapID)
  if ok and active and not RP.issecret(active) then mapID = active end
  if not mapID and self.dungeonIdx then mapID = Data:MapID(self.dungeonIdx) end
  if not mapID or not C_ChallengeMode.GetMapUIInfo then return nil end
  local ok2, _, _, limit = pcall(C_ChallengeMode.GetMapUIInfo, mapID)
  if ok2 and type(limit) == "number" and limit > 0 then
    if run then run.timeLimit = limit end
    return limit
  end
  return nil
end

-- Linear finish estimate from the kill share; nil before 5% done.
function Tracker:Predict()
  local elapsed = self:Elapsed()
  local total = self.killsTotal
  if not elapsed or elapsed <= 0 or not total or total <= 0 then return nil end
  local progress = self.kills / total
  if progress < 0.05 then return nil end
  return elapsed / progress
end

function Tracker:PrintStatus()
  local run = self:Run()
  RP:Print(string.format(L["dungeon=%s route=%s kills=%d/%d offset=%s current=%d"],
    tostring(self.dungeonIdx), self.preset and Data:RouteText(self.preset) or "-",
    self.kills, self.killsTotal,
    tostring(run and run.offset), self.current))
end

------------------------------------------------------------------------
-- Events
------------------------------------------------------------------------
for _, event in ipairs({ "PLAYER_ENTERING_WORLD", "ZONE_CHANGED_NEW_AREA" }) do
  RP:RegisterEvent(event, function()
    C_Timer.After(1, function() Tracker:Refresh() end)
  end)
end

RP:RegisterEvent("CHALLENGE_MODE_START", function()
  C_Timer.After(0.5, function() Tracker:Refresh(true) end)
end)

RP:RegisterEvent("CHALLENGE_MODE_COMPLETED", function()
  local run = Tracker:Run()
  if run then
    run.finished = true
    -- Record the run once; the finalized flag makes repeat events and the
    -- Refresh cleanup idempotent.
    RP.RunHistory:Finalize(run, "completed")
  end
  Tracker:Update()
end)

for _, event in ipairs({ "SCENARIO_CRITERIA_UPDATE", "SCENARIO_UPDATE" }) do
  RP:RegisterEvent(event, function()
    Tracker:ReadScenario()
    Tracker:Update()
  end)
end

RP:RegisterEvent("ENCOUNTER_END", function(_, encounterID, encounterName, _, _, success)
  if success == 1 then Tracker:OnBossKill(encounterID, encounterName) end
end)

RP:On("SETTINGS_CHANGED", function() Tracker:Update() end)
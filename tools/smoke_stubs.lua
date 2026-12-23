-- Headless smoke test: minimal WoW API stubs, written in pure Lua so the
-- addon files run on a real Lua VM (fengari) unchanged.
-- Loaded by tools/smoke.js before any addon file.

-- The shared addon namespace, passed to every addon file as its 2nd vararg
-- (exactly like the WoW client does), and visible here as a global.
__ADDON_NAME = "RoutePace"
__RP = {}

__frames = {}
__createdTextures = {}
__createdFonts = {}
__runtimeErrors = {}
__capture = nil

local function newStub(name)
  local o = {
    __name = name or "frame",
    __shown = true,
    __scripts = {},
    __events = {},
    __points = {},
  }
  local mt = {}
  mt.__index = function(_, k) return methods[k] end
  return setmetatable(o, mt)
end

methods = {}

function methods.Show(self) self.__shown = true end
function methods.Hide(self) self.__shown = false end
function methods.SetShown(self, v) self.__shown = v and true or false end
function methods.IsShown(self) return self.__shown end

function methods.SetPoint(self, point, rel, relPoint, x, y)
  local entry = { point = point, rel = rel, relPoint = relPoint, x = x, y = y }
  table.insert(self.__points, entry)
  self.__point = entry
end
function methods.ClearAllPoints(self) self.__point = nil end
function methods.GetPoint(self)
  local p = self.__point
  if not p then return "RIGHT", nil, "RIGHT", -24, 140 end
  return p.point, p.rel, p.relPoint, p.x, p.y
end

function methods.SetScript(self, name, fn) self.__scripts[name] = fn end
function methods.GetScript(self, name) return self.__scripts[name] end
function methods.RegisterEvent(self, ev) self.__events[ev] = true end

function methods.CreateTexture(self)
  local t = newStub("texture")
  table.insert(__createdTextures, t)
  if __capture then table.insert(__capture, t) end
  return t
end
function methods.CreateFontString(self)
  local fs = newStub("fontstring")
  table.insert(__createdFonts, fs)
  return fs
end

function methods.SetSize(self, w, h) self.__w, self.__h = w, h end
function methods.SetAllPoints(self, rel) if rel then self.__point = { point = "ALL", rel = rel } end end
function methods.SetScale(self, v) self.__scale = v end
function methods.SetAlpha(self, v) self.__alpha = v end
function methods.EnableMouse(self, v) self.__mouse = v end
function methods.SetMovable(self, v) self.__movable = v end
function methods.RegisterForDrag() end
function methods.RegisterForClicks() end
function methods.SetFrameStrata() end
function methods.SetFrameLevel() end
function methods.SetFixedFrameStrata() end
function methods.SetFixedFrameLevel() end
function methods.StartMoving() end
function methods.StopMovingOrSizing() end
function methods.SetHighlightTexture() end
function methods.LockHighlight() end
function methods.UnlockHighlight() end
function methods.GetWidth(self) return 300 end
function methods.GetHeight(self) return 300 end
function methods.GetCenter(self) return 150, 150 end
function methods.GetEffectiveScale(self) return 1 end

function methods.SetMinMaxValues(self, a, b) self.__min, self.__max = a, b end
function methods.SetValueStep(self, v) self.__step = v end
function methods.SetValue(self, v) self.__value = v end
function methods.SetChecked(self, v) self.__checked = v end
function methods.GetChecked(self) return self.__checked end

function methods.SetText(self, t) self.__text = t end
function methods.GetText(self) return self.__text or "" end
function methods.SetAutoFocus() end
function methods.ClearFocus() end
function methods.SetJustifyH() end
function methods.SetWordWrap() end
function methods.SetTextColor() end
function methods.SetShadowOffset() end
function methods.SetShadowColor() end
function methods.SetTexture() end
function methods.SetTexCoord() end
function methods.SetColorTexture() end
function methods.SetVertexColor() end
function methods.SetOwner() end

function CreateFrame(frameType, name, parent, template)
  local f = newStub(name or frameType)
  table.insert(__frames, f)
  return f
end

-- Dispatch a game event to every frame that registered it.
function __dispatch(event, ...)
  for _, f in ipairs(__frames) do
    if f.__events[event] and f.__scripts.OnEvent then
      local ok, err = pcall(f.__scripts.OnEvent, f, event, ...)
      if not ok then
        table.insert(__runtimeErrors, event .. ": " .. tostring(err))
      end
    end
  end
end

function __errorCount()
  return #__runtimeErrors
end

------------------------------------------------------------------------
-- Global WoW API stubs
------------------------------------------------------------------------
UIParent = newStub("UIParent")
Minimap = newStub("Minimap")

__zoneID = nil
__areaName = "Smokehold"
__inInstance = false
__challenge = false
__worldElapsed = nil
-- Controllable scenario criteria: set criteria to a criteria table, or flip
-- available off to simulate the Midnight API being gone/secret.
__scenario = { available = true, criteria = nil }

function GetLocale() return "ruRU" end
function GetSubZoneText() return "" end
function IsInInstance() return __inInstance, __inInstance and "party" or nil end
function time() return 1000000 end
function GetServerTime() return 1000000 end
function SetPortraitTextureFromCreatureDisplayID(t, id) t.__portrait = id return true end
function strtrim(s) return (string.match(s, "^%s*(.-)%s*$")) end

function CopyTable(t)
  if type(t) ~= "table" then return t end
  local c = {}
  for k, v in pairs(t) do c[k] = CopyTable(v) end
  return c
end

table.wipe = function(t)
  for k in pairs(t) do t[k] = nil end
end

local printed = {}
function print(...)
  local parts = {}
  for i = 1, select("#", ...) do parts[i] = tostring(select(i, ...)) end
  table.insert(printed, table.concat(parts, "  "))
end

function geterrorhandler()
  return function(err) table.insert(__runtimeErrors, tostring(err)) end
end

C_Timer = { After = function(_, fn) fn() end }
C_AddOns = { GetAddOnMetadata = function() return "9.9.9" end }
C_ChallengeMode = {
  IsChallengeModeActive = function() return __challenge end,
  GetActiveKeystoneInfo = function() return nil end,
  GetActiveChallengeMapID = function() return __challenge and 9999 or nil end,
  GetMapUIInfo = function() return nil end,
}
C_ScenarioInfo = {
  GetScenarioStepInfo = function()
    if not __scenario.available then error("scenario unavailable") end
    return __scenario.criteria
  end,
  GetCriteriaInfo = function(i)
    if not __scenario.available then error("scenario unavailable") end
    local c = __scenario.criteria
    return c and c[i]
  end,
}
function GetWorldElapsedTime() return true, 0, __worldElapsed end
C_Map = {
  GetBestMapForUnit = function() return __zoneID end,
  GetAreaInfo = function() return __areaName end,
  GetMapInfo = function() return nil end,
}
SlashCmdList = {}

function __setZone(z) __zoneID = z end

------------------------------------------------------------------------
-- The smoke scenario
------------------------------------------------------------------------
function __smoke()
  local fails = {}
  local function check(cond, msg)
    if not cond then table.insert(fails, msg) end
  end

  -- first login: DB ready, HUD built, test mode outside instances
  __capture = {}
  __dispatch("ADDON_LOADED", "RoutePace")
  check(__RP ~= nil and __RP.db ~= nil, "db ready")
  local frame = __RP.HUD and __RP.HUD.frame
  check(frame ~= nil, "HUD frame created")
  check(frame and frame:IsShown(), "HUD shown by default")

  -- the fill is the bar texture with the window height (~12.88 px)
  local barFill
  for _, t in ipairs(__createdTextures) do
    if t.__h and math.abs(t.__h - 67 / 208 * 40) < 0.5 then barFill = t end
  end
  check(barFill ~= nil, "bar fill texture found")

  __dispatch("PLAYER_LOGIN")
  check(#__runtimeErrors == 0, "no errors on login: " .. table.concat(__runtimeErrors, " | "))

  -- fake MDT route with the first bosses of dungeon 11, back to back
  local d = __RP.Season and __RP.Season.dungeons and __RP.Season.dungeons[11]
  check(d ~= nil, "season dungeon 11 present")
  if not d then return #fails, table.concat(fails, "; ") end
  local bossIdx = {}
  for i, e in pairs(d.enemies) do
    if type(e) == "table" and e.isBoss then bossIdx[#bossIdx + 1] = i end
  end
  table.sort(bossIdx)
  check(#bossIdx >= 3, "at least 3 bosses in season data")
  local pulls = {}
  for k = 1, math.min(3, #bossIdx) do
    pulls[k] = { [bossIdx[k]] = { 1 } }
  end
  _G.MythicDungeonToolsDB = {
    global = {
      presets = { [11] = { [1] = { uid = "smoke", text = "smoke route", value = { pulls = pulls } } } },
      currentPreset = { [11] = 1 },
    },
  }

  -- pick a zone unique to dungeon 11 so detection is unambiguous
  local zone
  for _, z in ipairs(d.zones or {}) do
    local unique = true
    for idx, other in pairs(__RP.Season.dungeons) do
      if idx ~= 11 and type(other) == "table" and other.zones then
        for _, zz in ipairs(other.zones) do
          if zz == z then unique = false break end
        end
      end
      if not unique then break end
    end
    if unique then zone = z break end
  end
  check(zone ~= nil, "unique zone found for dungeon 11")
  __setZone(zone)

  __RP.Tracker:Refresh(true)
  check(__RP.Tracker.dungeonIdx == 11, "dungeon detected (got " .. tostring(__RP.Tracker.dungeonIdx) .. ")")
  check(__RP.Tracker.plan ~= nil, "plan built from fake MDT route")
  check(#__runtimeErrors == 0, "no errors entering dungeon: " .. table.concat(__runtimeErrors, " | "))

  -- 0% state: the fill must stay hidden (no stray gold strip)
  check(barFill.__shown == false, "fill hidden at 0% progress")

  -- Scenario API gone mid-run: the last confirmed forces must be kept and
  -- marked stale, never reset to 0 (spec 4.1.2)
  local Tracker = __RP.Tracker
  __scenario.criteria = { [1] = { isWeightedProgress = true, quantityString = "100/568", totalQuantity = 568 } }
  Tracker:ReadScenario()
  check(Tracker.kills == 100 and Tracker.killsTotal == 568, "fresh scenario forces read")
  check(Tracker.forcesStale == false, "forces fresh after a readable read")
  __scenario.available = false
  Tracker:ReadScenario()
  check(Tracker.kills == 100, "stale keeps the last confirmed forces")
  check(Tracker.forcesStale == true, "forces marked stale while the API is unreadable")
  local runNow = Tracker:Run()
  check(runNow and runNow.lastKills == 100, "confirmed forces persisted on the run")
  __scenario.available = true
  __scenario.criteria = nil
  Tracker.kills = 0 -- neutral state for the checks below

  -- half progress: the fill appears
  local total = __RP.Tracker.killsTotal > 0 and __RP.Tracker.killsTotal or __RP.Tracker.plan.total
  __RP.Tracker.kills = math.floor(total / 2)
  __RP.Tracker:Update()
  check(barFill.__shown == true, "fill shown at 50% progress")
  check(#__runtimeErrors == 0, "no errors at 50%: " .. table.concat(__runtimeErrors, " | "))

  -- back-to-back bosses: icons must not overlap
  for _, t in ipairs(__createdTextures) do
    t.__points = {}
    t.__point = nil
  end
  local plan = {
    count = 3, forces = { 1, 1, 98 }, cum = { 1, 2, 100 }, total = 100,
    bosses = { { { name = "Alpha" } }, { { name = "Beta" } }, { { name = "Gamma" } } },
  }
  __RP.HUD.BossMarkers:Render(plan, 100, true)
  local xs = {}
  for _, t in ipairs(__createdTextures) do
    for _, p in ipairs(t.__points) do
      if p.point == "CENTER" and p.x then xs[#xs + 1] = p.x end
    end
  end
  table.sort(xs)
  check(#xs >= 6, "boss icon anchors recorded (got " .. #xs .. ")")
  local uniq, prev = {}, nil
  for _, x in ipairs(xs) do
    if not prev or math.abs(x - prev) > 0.001 then
      uniq[#uniq + 1] = x
      prev = x
    end
  end
  for i = 2, #uniq do
    check(uniq[i] - uniq[i - 1] >= 43.99,
      string.format("icon gap %d too small: %.1f px", i, uniq[i] - uniq[i - 1]))
  end
  __RP.HUD.BossMarkers:HideAll()

  ------------------------------------------------------------------------
  -- Boss identification: strict matching only (spec 4.1.3)
  ------------------------------------------------------------------------
  Tracker:OnBossKill(1234, "King Rastakhan")
  check(Tracker:IsBossKilled({ encounterID = 1234 }) == true, "encounterID confirms the kill")
  check(Tracker:IsBossKilled({ name = "King Rastakhan" }) == true, "exact name confirms the kill")
  check(Tracker:IsBossKilled({ name = "  king RASTAKHAN  " }) == true, "name is trimmed and lowercased")
  check(Tracker:IsBossKilled({ name = "Rastakhan" }) == false, "shorter substring must not confirm a kill")
  check(Tracker:IsBossKilled({ name = "King Rastakhan the Third" }) == false, "longer substring must not confirm a kill")
  __RP.Data.BossAliases[11] = { ["rastakhan"] = { "king rastakhan" } }
  check(Tracker:IsBossKilled({ name = "Rastakhan" }) == true, "alias table confirms the kill")
  __RP.Data.BossAliases[11] = nil
  check(Tracker:IsBossKilled({ name = "Rastakhan" }) == false, "without the alias the kill stays unconfirmed")

  ------------------------------------------------------------------------
  -- Zero-forces pull with several bosses: done only when every boss died
  -- (spec 4.1.6: нулевые силы в пулле, несколько боссов в одном пулле)
  ------------------------------------------------------------------------
  local savedPlan = Tracker.plan
  Tracker.plan = {
    count = 2, forces = { 0, 10 }, cum = { 0, 10 }, total = 10,
    bosses = { { { name = "Boss A" }, { name = "Boss B" } }, {} },
  }
  Tracker.killsTotal = 10
  Tracker.kills = 0
  Tracker:Recompute()
  check(Tracker.status[1] ~= "done", "boss pull not done before the kills")
  Tracker:OnBossKill(nil, "Boss A")
  Tracker:Recompute()
  check(Tracker.status[1] ~= "done", "pull with one boss still alive is not done")
  Tracker:OnBossKill(nil, "Boss B")
  Tracker:Recompute()
  check(Tracker.status[1] == "done", "pull done once every boss of the fight died")
  Tracker.plan = savedPlan
  Tracker.killsTotal = 568
  Tracker.kills = 0

  ------------------------------------------------------------------------
  -- Route switch (spec 4.1.6: смена маршрута)
  ------------------------------------------------------------------------
  local g = _G.MythicDungeonToolsDB.global
  g.presets[11][2] = { uid = "smoke2", text = "z route", value = { pulls = pulls } }
  Tracker:PickRoute(2)
  check(Tracker.preset and Tracker.preset.uid == "smoke2", "second route picked")
  check(__RP.db.routePick[11] == "smoke2", "route pick persisted")
  Tracker:PickRoute(1)
  check(Tracker.preset and Tracker.preset.uid == "smoke", "first route re-picked")

  ------------------------------------------------------------------------
  -- Ambiguous dungeon: two dungeons share the zone and nothing resolves the
  -- tie -> unknown, and the previous run state must not leak (spec 4.1.4)
  ------------------------------------------------------------------------
  local savedRunRef = Tracker:Run()
  __RP.Season.dungeons[99] = { mapID = 9998, zones = { zone }, enemies = {} }
  Tracker:Refresh()
  check(Tracker.dungeonIdx == nil, "ambiguous detection returns no dungeon")
  check(Tracker.detectionState == "ambiguous", "detection state reported as ambiguous")
  check(Tracker:Run() == savedRunRef, "run state untouched while detection is ambiguous")
  check(__RP.db.lastDungeonIdx == 11, "last known dungeon not overwritten by an ambiguous result")
  __RP.Season.dungeons[99] = nil
  Tracker:Refresh()
  check(Tracker.dungeonIdx == 11, "dungeon detected again after the fake one is removed")

  ------------------------------------------------------------------------
  -- Key lifecycle: classification, idempotency, /reload, abandonment, trim
  -- (spec 4.1.1, 4.1.6)
  ------------------------------------------------------------------------
  __challenge = true
  __worldElapsed = 750
  Tracker:Refresh(true)
  check(Tracker:Run().challenge == true, "challenge run recorded")
  Tracker:Run().timeLimit = 1000
  __dispatch("CHALLENGE_MODE_COMPLETED")
  local hist = __RP.db.history
  check(#hist == 1, "completed key recorded once")
  local rec = hist[1]
  check(rec and rec.outcome == "+2", "750/1000 classified as +2 (got " .. tostring(rec and rec.outcome) .. ")")
  check(rec and rec.runId ~= nil and rec.schemaVersion == 1, "record carries runId and schema version")
  check(rec and rec.dungeonIdx == 11 and rec.mapID == 239, "record carries dungeon identity")
  __dispatch("CHALLENGE_MODE_COMPLETED")
  check(#hist == 1, "repeat completion does not duplicate the record")

  -- completion without timer data: recorded as plain "completed"
  Tracker:Refresh(true)
  __worldElapsed = 750
  __dispatch("CHALLENGE_MODE_COMPLETED")
  check(#hist == 2, "second run recorded")
  check(hist[2].outcome == "completed",
    "completion without timer data is not classified (got " .. tostring(hist[2].outcome) .. ")")

  -- /reload: the same SavedVariables survive; a finalized run is never
  -- recorded twice
  local histCount = #hist
  __dispatch("ADDON_LOADED", "RoutePace")
  check(#__RP.db.history == histCount, "history survives /reload")
  __dispatch("CHALLENGE_MODE_COMPLETED")
  check(#__RP.db.history == histCount, "finalized run not re-recorded after /reload")

  -- abandoned key: leaving the instance with an unfinished run records it
  Tracker:Refresh(true)
  __worldElapsed = 420
  __challenge = false
  __dispatch("PLAYER_ENTERING_WORLD")
  check(#hist == 3, "abandoned key recorded")
  check(hist[3].outcome == "abandoned",
    "unfinished run leaving the key is abandoned (got " .. tostring(hist[3].outcome) .. ")")

  -- trim: the history is capped by settings.historyMax
  __challenge = true
  Tracker:Refresh(true)
  __challenge = false
  __dispatch("CHALLENGE_MODE_COMPLETED")
  __RP.settings.historyMax = 2
  __RP.RunHistory:Trim()
  check(#hist == 2, "history trimmed to historyMax")
  __RP.settings.historyMax = 200

  ------------------------------------------------------------------------
  -- Benchmark pace (stage 2): curve lookup, interpolation, sample stats
  -- and the HUD segment that appears on the plan line during a key
  ------------------------------------------------------------------------
  -- v1 flat shape stays readable (backward compatibility)
  __RP.Benchmark = { [11] = { [2] = { [60] = 0.1, [120] = 0.2 } } }
  check(__RP.Data:BenchmarkPace(11, 2, 60) == 0.1, "v1 curve: benchmark pace at a checkpoint")
  check(__RP.Data:BenchmarkStats(11, 2) == nil, "v1 snapshot has no stats")
  check(__RP.Data:BenchmarkInfo() == nil, "v1 snapshot has no meta")

  -- schema v2: meta at the root, curves + per-curve sample stats
  __RP.Benchmark = {
    version = 2, generated = "2026-12-23", checkpointSec = 60,
    tailPercentile = 10, minSamples = 3,
    curves = {
      [11] = {
        [2] = { [60] = 0.1, [120] = 0.2 },
        [3] = { [60] = 0.5, [120] = 1.0 },
      },
    },
    stats = {
      [11] = {
        [2] = { n = 5, worstSec = 150, insufficient = false },
        [3] = { n = 1, worstSec = 90, insufficient = true },
      },
    },
  }
  check(math.abs(__RP.Data:BenchmarkPace(11, 2, 90) - 0.15) < 1e-9, "benchmark pace interpolates between checkpoints")
  check(math.abs(__RP.Data:BenchmarkPace(11, 2, 30) - 0.05) < 1e-9, "before the first checkpoint the share grows from zero")
  check(__RP.Data:BenchmarkPace(11, 2, 300) == 0.2, "after the last checkpoint the share holds")
  check(__RP.Data:BenchmarkPace(12, 2, 60) == nil, "no curve for an unknown dungeon")
  check(__RP.Data:GetBenchmark(11, 3) ~= nil, "v2 curves are found")
  check(__RP.Data:GetBenchmark(11, 1) == nil, "a missing tier is nil, not an error")
  local bstats = __RP.Data:BenchmarkStats(11, 2)
  check(bstats and bstats.n == 5 and bstats.worstSec == 150 and bstats.insufficient == false,
    "sample stats readable (n, worstSec, insufficient)")
  check(__RP.Data:BenchmarkStats(11, 1) == nil, "missing stats are nil, not an error")
  local binfo = __RP.Data:BenchmarkInfo()
  check(binfo and binfo.generated == "2026-12-23" and binfo.minSamples == 3,
    "snapshot meta readable")
  -- expected finish: the +3 curve crosses 100% at 120 s; the +2 curve never does
  check(__RP.Data:BenchmarkExpectedFinish(11, 3) == 120, "expected finish interpolates the 100% crossing")
  check(__RP.Data:BenchmarkExpectedFinish(11, 2) == nil, "no expected finish when the curve never reaches 100%")
  check(__RP.settings.benchmarkTier == 2, "default benchmark tier is +2 (spec 4.3.6)")

  -- during a key at 700/1000 s (target +2 still achievable) with 200/568
  -- forces killed, the plan line must carry the benchmark segment:
  -- 35.2% vs the +2 slow tail (20%) -> above slow-tail
  __challenge = true
  __worldElapsed = 700
  Tracker:Refresh(true)
  Tracker:Run().timeLimit = 1000
  __scenario.criteria = { [1] = { isWeightedProgress = true, quantityString = "200/568", totalQuantity = 568 } }
  Tracker:ReadScenario()
  Tracker.killsTotal = 568
  __RP:Fire("TRACKER_UPDATED")
  local function findBench(needle)
    for _, fs in ipairs(__createdFonts) do
      if fs.__text and fs.__text:find(needle, 1, true) then return fs.__text end
    end
    return nil
  end
  local benchText = findBench("slow-tail")
  check(benchText ~= nil, "plan line shows the benchmark segment during a key")
  check(benchText and benchText:find("+15.2%% above slow-tail", 1) ~= nil,
    "benchmark deviation computed against the target tier (got " .. tostring(benchText) .. ")")

  -- insufficient sample: the segment reports the sample size instead of a
  -- deviation (spec 4.3.3/4.3.6)
  __RP.Benchmark.stats[11][2] = { n = 1, worstSec = 150, insufficient = true }
  __RP:Fire("TRACKER_UPDATED")
  check(findBench("insufficient data (n=1)") ~= nil, "insufficient sample reported on the plan line")
  check(findBench("+15.2%% above slow-tail") == nil, "no deviation shown for an insufficient sample")
  __RP.Benchmark.stats[11][2] = { n = 5, worstSec = 150, insufficient = false }

  -- past the +2 threshold the display falls back to the best tier still
  -- achievable (+1 here): 35.2% vs the +1 slow tail (15%) at 900 s
  __worldElapsed = 900
  __RP:Fire("TRACKER_UPDATED")
  local fallbackText = findBench("+20.2% above slow-tail")
  check(fallbackText ~= nil and fallbackText:find("+1 ", 1, true) ~= nil,
    "tier falls back to the best still achievable (got " .. tostring(fallbackText) .. ")")
  __worldElapsed = 700

  -- without curve data the segment disappears again
  __RP.Benchmark = {}
  __RP:Fire("TRACKER_UPDATED")
  check(findBench("slow-tail") == nil and findBench("insufficient") == nil,
    "benchmark segment hidden without curve data")

  -- the settings panel carries the target picker and the quality note
  __RP.Tracker.dungeonIdx = 11
  __RP:OpenSettings()
  check(findBench("Target") ~= nil, "settings show the benchmark target (got "
    .. tostring(findBench("Target")) .. ")")
  check(findBench("5 runs") ~= nil and findBench("updated 2026-12-23") ~= nil,
    "settings show the benchmark quality indicator")
  check(findBench("slowest run 2:30") ~= nil, "settings show the slowest valid run")

  check(#__runtimeErrors == 0, "no errors with benchmark: " .. table.concat(__runtimeErrors, " | "))
  __scenario.criteria = nil
  __challenge = false
  Tracker:Refresh(true)

  ------------------------------------------------------------------------
  -- Bloodlust plan (stage 3): storage keyed by dungeon/route/fingerprint,
  -- marker positions at cumBefore/total, parsing and /reload persistence
  ------------------------------------------------------------------------
  local fakePlan = {
    count = 3, forces = { 10, 20, 70 }, cum = { 10, 30, 100 }, total = 100,
    bosses = { {}, {}, {} },
  }
  local fp = __RP.Data:Fingerprint(fakePlan)
  check(fp ~= nil, "plan fingerprint computed")
  check(next(__RP.LustPlan:GetPulls(11, "uid1", fp) or {}) == nil, "no plan before setting")
  __RP.LustPlan:SetPull(11, "uid1", fp, 2, true)
  __RP.LustPlan:SetPull(11, "uid1", fp, 3, true)
  local percents = __RP.LustPlan:MarkerPercents(11, { uid = "uid1" }, fakePlan)
  check(#percents == 2 and math.abs(percents[1] - 0.1) < 1e-9 and math.abs(percents[2] - 0.3) < 1e-9,
    "markers at cumBefore/total (got " .. table.concat(percents, ",") .. ")")
  __RP.LustPlan:SetPull(11, "uid1", fp, 1, true)
  percents = __RP.LustPlan:MarkerPercents(11, { uid = "uid1" }, fakePlan)
  check(#percents == 3 and percents[1] == 0, "first pull marker sits at 0%")
  -- a different route shape must not see the plan
  check(#__RP.LustPlan:MarkerPercents(11, { uid = "uid1" },
    { count = 2, forces = { 50, 50 }, cum = { 50, 100 }, total = 100, bosses = {} }) == 0,
    "changed route retires the plan")
  -- parsing: valid kept and sorted, everything else dropped and counted
  local valid, invalid = __RP.LustPlan:ParsePulls("5, 12; 5 0 99 abc 2.5", 20)
  check(#valid == 2 and valid[1] == 5 and valid[2] == 12 and invalid == 4,
    "ParsePulls keeps valid sorted and drops the rest (invalid=" .. tostring(invalid) .. ")")
  -- unmark removes; an emptied plan leaves no trace in the db
  __RP.LustPlan:SetPull(11, "uid1", fp, 1, false)
  check(__RP.LustPlan:PullsString(11, "uid1", fp) == "2, 3", "PullsString lists sorted pulls")
  __RP.LustPlan:SetPull(11, "uid1", fp, 2, false)
  __RP.LustPlan:SetPull(11, "uid1", fp, 3, false)
  check(__RP.db.lustPlans[11] == nil, "empty plan leaves no trace in the db")
  -- persistence across /reload
  __RP.LustPlan:SetList(11, "smoke", fp, { 2, 3 })
  __dispatch("ADDON_LOADED", "RoutePace")
  check(__RP.LustPlan:PullsString(11, "smoke", fp) == "2, 3", "plan survives /reload")
  -- bar markers: two visible ticks at the planned positions
  __RP.Tracker.dungeonIdx = 11
  __RP.Tracker.preset = _G.MythicDungeonToolsDB.global.presets[11][1]
  __RP.HUD.BossMarkers:RenderLust(fakePlan, 100, true)
  local shownLust = 0
  for _, t in ipairs(__createdTextures) do
    if t.__w == 3 and t.__h == 34 and t.__shown then shownLust = shownLust + 1 end
  end
  check(shownLust == 2, "two Bloodlust ticks shown (got " .. shownLust .. ")")
  __RP.HUD.BossMarkers:RenderLust(nil, 0, false)
  shownLust = 0
  for _, t in ipairs(__createdTextures) do
    if t.__w == 3 and t.__h == 34 and t.__shown then shownLust = shownLust + 1 end
  end
  check(shownLust == 0, "ticks hidden without a plan")
  -- the settings editor works on the REAL route fingerprint (the fake plan
  -- above is keyed to fakePlan's fingerprint, so save one under the real
  -- route too: the same uid may hold plans for several route shapes)
  local realPlan = __RP.Data:Plan(11, __RP.Tracker.preset)
  check(realPlan ~= nil, "real smoke plan available")
  if realPlan then
    __RP.LustPlan:SetList(11, "smoke", __RP.Data:Fingerprint(realPlan), { 2, 3 })
    __RP:OpenSettings()
    local editorText
    for _, fr in ipairs(__frames) do
      if fr.__name == "EditBox" then editorText = fr.__text end
    end
    check(editorText == "2, 3", "settings editor shows the saved plan (got " .. tostring(editorText) .. ")")
  end
  check(#__runtimeErrors == 0, "no errors with bloodlust plan: " .. table.concat(__runtimeErrors, " | "))

  -- leaving to the world: back to test mode without errors
  __setZone(nil)
  __RP.Tracker:Refresh(true)
  check(barFill.__shown == true, "test mode shows sample fill again")
  check(#__runtimeErrors == 0, "no errors after leaving: " .. table.concat(__runtimeErrors, " | "))

  return #fails, table.concat(fails, "; ")
end
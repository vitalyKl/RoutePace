local _, RP = ...

--[[
HUD coordinator.

The HUD layout follows the example.jpeg concept:
  header (dungeon + key level + pace margin) | wide kill bar with boss
  milestone markers and 0..100% ticks | plan line | timer line | prediction.

This file owns the main frame, the shared layout constants and the refresh
orchestration; the actual drawing lives in the component modules, each in
its own file and loaded right after this one (see the .toc):

  Bar.lua         progress bar: backplate, fill, marker, end ticks
  BossMarkers.lua boss portraits / rings / percent labels on the bar
  Text.lua        header and the three text rows under the bar
  Position.lua    dragging, saved position, scale, alpha, lock
  Settings.lua    the settings panel

The frame is created on DB_READY, so every component module is guaranteed
to be loaded before any of them is instantiated. Outside any known dungeon
the HUD renders a sample ("test mode") so the look, position and settings
can be checked anywhere; inside an instance with no route data it shows a
neutral waiting state instead of the sample. Right-click opens settings.
]]
RP.HUD = RP.HUD or {}
local HUD = RP.HUD

------------------------------------------------------------------------
-- Shared layout constants
------------------------------------------------------------------------
-- Frame size matches the trimmed window art aspect (782x271 = 2.886), so the
-- frame edges align with the texture edges and there is no dead space.
HUD.W, HUD.H = 380, 132
HUD.PAD = 14
HUD.BAR_W = HUD.W - HUD.PAD * 2
HUD.BAR_H = 40
HUD.TEX = "Interface\\AddOns\\RoutePace\\textures\\"

-- Test view pretends to be a real +15 run of this dungeon (first season
-- entry; the name is localized in-game via C_Map).
local TEST_DUNGEON = 11

local function inInstance()
  if not IsInInstance then return false end
  local ok, inside = pcall(IsInInstance)
  return ok and inside and true or false
end

------------------------------------------------------------------------
-- Frame
------------------------------------------------------------------------
function HUD:Create()
  if self.frame then return self.frame end
  local frame = CreateFrame("Frame", "RoutePaceFrame", UIParent)
  frame:SetSize(self.W, self.H)
  frame:SetFrameStrata("MEDIUM")
  frame:EnableMouse(true)
  self.frame = frame

  -- The window art is opaque and trimmed to its content, so no backing fill.
  -- WoW only loads power-of-two custom textures, so the canvas is padded
  -- with transparent pixels and the content stays anchored at the top-left;
  -- the UV rect below is the content's share of the padded canvas.
  local bg = frame:CreateTexture(nil, "BACKGROUND")
  bg:SetAllPoints()
  bg:SetTexture(self.TEX .. "window_texture_new.tga")
  bg:SetTexCoord(0, 782 / 1024, 0, 271 / 512)

  self.Bar:Create(frame)
  self.BossMarkers:Create(frame)
  self.Text:Create(frame)
  self.Position:Attach(frame)
  return frame
end

------------------------------------------------------------------------
-- Rendering helpers
------------------------------------------------------------------------
-- Deviation of the actual forces from the planned route position, in percent
-- points. This is a ROUTE metric (RouteProgress, spec 4.1.5): it says where
-- the group stands on the chosen MDT route, not how fast they are going.
-- The ahead/behind wording is reserved for the time-based BenchmarkPace that
-- arrives with the benchmark data; route deviation gets its own labels.
local function routeState(delta)
  local L = RP.L
  if delta <= -2 then
    return RP.color.danger, RP:Hex("danger", string.format(L["%.1f%% MISSING"], -delta))
  elseif delta < -0.5 then
    return RP.color.warning, RP:Hex("warning", string.format(L["%.1f%% under plan"], -delta))
  elseif delta >= 0.5 then
    return RP.color.accent, RP:Hex("accent", string.format(L["+%.1f%% over plan"], delta))
  end
  return RP.color.warning, RP:Hex("accent", L["on plan"])
end

-- Benchmark pace (stage 2): the best outcome tier still achievable at the
-- current elapsed time, using the same thresholds the history classification
-- uses. nil once the time limit is blown (no tier left to chase).
local function benchmarkTier(elapsed, limit)
  if not elapsed or not limit or limit <= 0 then return nil end
  local t = (RP.settings and RP.settings.bonusThresholds) or { 0.6, 0.8 }
  local ratio = elapsed / limit
  if ratio <= t[1] then return 3 end
  if ratio <= t[2] then return 2 end
  if ratio <= 1 then return 1 end
  return nil
end

-- Time-based status wording (spec 4.3.5): the deviation from the target
-- tier's slow-tail curve. Same +/-0.5 pt dead zone as the route states;
-- inside the dead zone the run is "within" the slow-tail band.
local function benchState(delta)
  local L = RP.L
  if delta <= -0.5 then
    return RP:Hex("danger", string.format(L["%.1f%% below slow-tail"], -delta))
  elseif delta >= 0.5 then
    return RP:Hex("accent", string.format(L["+%.1f%% above slow-tail"], delta))
  end
  return RP:Hex("accent", L["within slow-tail range"])
end

------------------------------------------------------------------------
-- Waiting state: inside an instance whose dungeon we cannot map
------------------------------------------------------------------------
local function refreshWaiting(showBar)
  local Tracker, Bar, Text, Markers = RP.Tracker, HUD.Bar, HUD.Text, HUD.BossMarkers
  local L = RP.L
  local headKey = Tracker.detectionState == "ambiguous"
    and "Dungeon detection ambiguous." or "No dungeon detected."
  Text:SetHeader(RP:Hex("muted", L[headKey]))
  Bar:SetVisible(showBar)
  -- No progress data yet: the fill stays hidden, only the bare track shows.
  Bar:SetProgress(0)
  Bar:SetPace(nil)
  Bar:SetMarker(0, showBar)
  Markers:HideAll()
  Bar:RenderTicks({ { pos = 0, label = "0%" }, { pos = 1, label = "100%" } }, showBar)
  Text:SetPlan(RP:Hex("muted", L["No MDT route found for this dungeon."]))
  Text:RenderTimer(Tracker:Elapsed(), Tracker:Limit())
  Text:SetPrediction("")
end

------------------------------------------------------------------------
-- Test mode: sample data so the HUD can be checked outside dungeons
------------------------------------------------------------------------
local function refreshTest(showBar)
  local Tracker, Bar, Text, Markers = RP.Tracker, HUD.Bar, HUD.Text, HUD.BossMarkers
  local L = RP.L
  local name = RP.Data:Name(TEST_DUNGEON)
  Text:SetHeader((name and RP:Hex("text", name) or RP:Hex("accent", "RoutePace"))
    .. RP:Hex("warning", " +15")
    .. RP:Hex("dim", "  |  ") .. RP:Hex("warning", L["test mode"]))
  local pct = 0.425
  Bar:SetVisible(showBar)
  Bar:SetProgress(pct)
  Bar:SetPace(nil)
  Bar:RenderTicks({ { pos = 0, label = "0%" }, { pos = 1, label = "100%" } }, showBar)
  Bar:SetMarker(pct, showBar)
  Markers:RenderTest(showBar)
  Text:SetPlan(RP:Hex("muted", L["Mobs killed"] .. " ") .. RP:Hex("text", "42.5%")
    .. RP:Hex("dim", "  |  ") .. RP:Hex("muted", L["Plan now"] .. " ") .. RP:Hex("text", "40.0%")
    .. RP:Hex("dim", "  |  ") .. RP:Hex("accent", "+1.6%"))
  Text:RenderTimer(754, 2000)
  Text:SetPrediction(RP:Hex("muted", L["Prediction"] .. " ") .. RP:Hex("accent", "30:12"))
end

------------------------------------------------------------------------
-- Rendering
------------------------------------------------------------------------
local function refresh()
  local frame = HUD.frame
  if not frame or not frame:IsShown() then return end
  local Data, Tracker, Bar, Text, Markers = RP.Data, RP.Tracker, HUD.Bar, HUD.Text, HUD.BossMarkers
  local L = RP.L
  -- Position is re-applied only on settings change / drag end; calling
  -- Position:Apply here would snap the frame back mid-drag every 0.5 s.
  local lines = RP.settings.lines or {}
  local showBar = lines.bar ~= false
  Bar:SetVisible(showBar)
  Text:SetRowVisible("plan", lines.plan ~= false)
  Text:SetRowVisible("timer", lines.timer ~= false)
  Text:SetRowVisible("predict", lines.predict ~= false)

  if Tracker.dungeonIdx == nil then
    -- In an instance the sample must never show; wait for real data instead.
    if inInstance() then
      refreshWaiting(showBar)
    else
      refreshTest(showBar)
    end
    return
  end

  local inKey = select(2, pcall(C_ChallengeMode.IsChallengeModeActive)) and true or false
  local run = Tracker:Run()
  local plan = Tracker.plan
  local total = Tracker.killsTotal > 0 and Tracker.killsTotal or (plan and plan.total or 0)

  -- header: dungeon name, key level, pull count, time margin
  local name = Data:Name(Tracker.dungeonIdx) or ""
  local level = inKey and Tracker:KeyLevel()
  local head = RP:Hex("text", name) .. (level and RP:Hex("warning", " +" .. level) or "")
  local n = plan and plan.count
  if n then
    head = head .. (Tracker.current > n
      and RP:Hex("muted", "  " .. L["Route done"])
      or RP:Hex("muted", string.format("  " .. L["%d/%d pulls"], math.min(Tracker.current, n), n)))
  end
  local pred, limit = Tracker:Predict(), Tracker:Limit()
  if pred and limit then
    local margin = limit - pred
    if margin >= 0 then
      head = head .. RP:Hex("dim", "  |  ") .. RP:Hex("accent", "+" .. RP:FormatTime(margin))
    else
      head = head .. RP:Hex("dim", "  |  ") .. RP:Hex("danger", "-" .. RP:FormatTime(-margin))
    end
  end
  Text:SetHeader(head)

  -- kill bar
  local pct = (total > 0) and math.min(1, Tracker.kills / total) or 0
  Bar:SetProgress(pct)
  -- Current percent now lives in the first text row under the bar, so the bar
  -- itself stays clean for the marker and boss rings. While the scenario is
  -- unreadable the value is the last confirmed one: dim it and mark it "?"
  -- instead of presenting it as fresh (spec 4.1.2).
  local pctStr
  if Tracker.forcesStale then
    pctStr = RP:Hex("muted", L["Mobs killed"] .. " ")
      .. RP:Hex("dim", string.format("%.1f%%", pct * 100) .. " ?")
  else
    pctStr = RP:Hex("muted", L["Mobs killed"] .. " ") .. RP:Hex("text", string.format("%.1f%%", pct * 100))
  end

  -- Route deviation (RouteProgress): only while the forces are fresh. The
  -- time-based benchmark (stage 2) is appended as an extra segment below.
  local delta = nil
  if plan and total > 0 and inKey and run and run.challenge and not Tracker.forcesStale then
    delta = (Tracker.kills - Tracker.planBefore) / total * 100
  end
  Bar:SetPace(delta)

  Bar:SetMarker(pct, showBar)
  Markers:Render(plan, total, showBar)
  Markers:RenderLust(plan, total, showBar)
  -- the icons carry their own percent labels; only the bar ends stay as ticks
  Bar:RenderTicks({ { pos = 0, label = "0%" }, { pos = 1, label = "100%" } }, showBar)

  -- Benchmark pace (stage 2, spec 4.3.5/4.3.6): the expected force share at
  -- this elapsed time for the TARGET tier (setting benchmarkTier, default
  -- +2). Once the elapsed time passes the target's threshold the display
  -- falls back to the best tier still achievable; below the minimum sample
  -- size the segment reports "insufficient data" instead of a deviation.
  -- Appended to the plan line when curve data exists; the route deviation
  -- above stays the primary comparison.
  local benchStr
  if inKey and run and run.challenge and not Tracker.forcesStale and limit then
    local elapsed = Tracker:Elapsed()
    local best = elapsed and benchmarkTier(elapsed, limit)
    local tier = RP.settings.benchmarkTier or 2
    if best == nil then
      tier = nil -- over the limit: no tier left to chase
    elseif tier > best then
      tier = best -- target no longer achievable: show the best still left
    end
    local frac = tier and Data:BenchmarkPace(Tracker.dungeonIdx, tier, elapsed)
    if frac then
      local stats = Data:BenchmarkStats(Tracker.dungeonIdx, tier)
      if stats and stats.insufficient then
        benchStr = RP:Hex("dim", "  |  ") .. RP:Hex("muted", "+" .. tier .. " ")
          .. RP:Hex("muted", string.format(L["insufficient data (n=%d)"], stats.n or 0))
      else
        benchStr = RP:Hex("dim", "  |  ") .. RP:Hex("muted", "+" .. tier .. " ")
          .. benchState(pct * 100 - frac * 100)
      end
    end
  end

  -- plan / ahead-behind line
  if not Data:Available() then
    Text:SetPlan(RP:Hex("muted", L["Route pace needs season data - regenerate SeasonData.lua."]))
  elseif not plan then
    Text:SetPlan(RP:Hex("muted", L["No MDT route found for this dungeon."]))
  elseif delta then
    local _, state = routeState(delta)
    Text:SetPlan(pctStr .. RP:Hex("dim", "  |  ") .. RP:Hex("muted", L["Plan now"] .. " ")
      .. RP:Hex("text", RP:FormatPercent(Tracker.planBefore, total))
      .. RP:Hex("dim", "  |  ") .. state .. (benchStr or ""))
  else
    Text:SetPlan(pctStr .. RP:Hex("dim", "  |  ") .. RP:Hex("muted", L["Plan now"] .. " ")
      .. RP:Hex("text", RP:FormatPercent(Tracker.planBefore, total))
      .. RP:Hex("dim", "  |  " .. L["after this pull"] .. " ") .. RP:Hex("text", RP:FormatPercent(Tracker.planAfter, total))
      .. (benchStr or ""))
  end

  Text:RenderTimer(Tracker:Elapsed(), limit)
  Text:RenderPrediction()
end

------------------------------------------------------------------------
-- Show / hide, update ticking
------------------------------------------------------------------------
local function visibility()
  if not HUD.frame then return end
  HUD.frame:SetShown(RP.settings.show ~= false)
  if HUD.frame:IsShown() then refresh() end
end

local elapsedTick = 0
local function onUpdate(_, dt)
  elapsedTick = elapsedTick + dt
  if elapsedTick >= 0.5 then
    elapsedTick = 0
    if HUD.frame and HUD.frame:IsShown() then refresh() end
  end
end

function HUD:AttachEvents()
  local frame = self.frame
  if not frame or frame.RoutePaceWired then return end
  frame.RoutePaceWired = true
  frame:SetScript("OnUpdate", onUpdate)
  for _, event in ipairs({ "PLAYER_ENTERING_WORLD", "ZONE_CHANGED_NEW_AREA" }) do
    frame:RegisterEvent(event)
  end
  frame:RegisterEvent("CHALLENGE_MODE_START")
  frame:RegisterEvent("CHALLENGE_MODE_COMPLETED")
  frame:SetScript("OnEvent", function()
    -- Tracker handles the data; the HUD only re-checks visibility and redraws.
    C_Timer.After(0.2, visibility)
  end)
end

RP:On("DB_READY", function()
  HUD:Create()
  HUD:AttachEvents()
  HUD.Position:Apply()
  visibility()
end)
RP:On("LOGIN", function()
  RP.Tracker:Refresh()
end)
RP:On("TRACKER_UPDATED", visibility)
RP:On("SETTINGS_CHANGED", function()
  HUD.Position:Apply()
  visibility()
  refresh()
end)
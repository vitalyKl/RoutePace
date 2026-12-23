local _, RP = ...

--[[
The settings panel: HUD visibility, scale, opacity, lock, which lines are
shown, and the route picker (the MDT presets of the dungeon we are in, or
the last one). Opened via /rp config, right-click on the HUD or the
minimap button's right click.
]]
RP.HUD = RP.HUD or {}
local HUD = RP.HUD

local settingsFrame

local function buildSettings()
  if settingsFrame then return settingsFrame end
  local Data, Tracker = RP.Data, RP.Tracker
  local L = RP.L
  local f = CreateFrame("Frame", "RoutePaceSettingsFrame", UIParent)
  f:SetSize(320, 560)
  f:SetPoint("CENTER")
  f:SetFrameStrata("DIALOG")
  f:EnableMouse(true)
  f:SetMovable(true)
  f:RegisterForDrag("LeftButton")
  f:SetScript("OnDragStart", function(self) self:StartMoving() end)
  f:SetScript("OnDragStop", function(self) self:StopMovingOrSizing() end)
  f:Hide()

  local fborder = f:CreateTexture(nil, "BACKGROUND")
  fborder:SetAllPoints()
  fborder:SetColorTexture(0.45, 0.5, 0.55, 0.9)
  local fbg = f:CreateTexture(nil, "BACKGROUND", nil, 1)
  fbg:SetPoint("TOPLEFT", f, "TOPLEFT", 1, -1)
  fbg:SetPoint("BOTTOMRIGHT", f, "BOTTOMRIGHT", -1, 1)
  fbg:SetColorTexture(0.07, 0.08, 0.09, 0.98)

  local title = f:CreateFontString(nil, "OVERLAY", "GameFontNormal")
  title:SetPoint("TOPLEFT", f, "TOPLEFT", 12, -10)
  title:SetText(RP:Hex("accent", "RoutePace") .. " - " .. L["Settings"])

  local close = CreateFrame("Button", nil, f, "UIPanelCloseButton")
  close:SetPoint("TOPRIGHT", f, "TOPRIGHT", -2, -2)
  close:SetScript("OnClick", function() f:Hide() end)

  local function label(text, parent, x, y)
    local fs = parent:CreateFontString(nil, "OVERLAY", "GameFontNormalSmall")
    fs:SetPoint("TOPLEFT", parent, "TOPLEFT", x, y)
    fs:SetText(text)
    return fs
  end

  local function check(text, x, y, get, set)
    local cb = CreateFrame("CheckButton", nil, f, "UICheckButtonTemplate")
    cb:SetSize(24, 24)
    cb:SetPoint("TOPLEFT", f, "TOPLEFT", x, y)
    cb:SetChecked(get())
    cb:SetScript("OnClick", function(self)
      set(self:GetChecked() and true or false)
      RP:Fire("SETTINGS_CHANGED")
    end)
    label(text, f, x + 26, y - 5)
    return cb
  end

  local function slider(text, x, y, min, max, step, get, set, fmt)
    label(text, f, x, y)
    local s = CreateFrame("Slider", nil, f, "OptionsSliderTemplate")
    s:SetSize(180, 16)
    s:SetPoint("TOPLEFT", f, "TOPLEFT", x + 110, y - 4)
    s:SetMinMaxValues(min, max)
    if s.SetValueStep then s:SetValueStep(step) end
    s:SetValue(get())
    s:SetScript("OnValueChanged", function(self, value)
      set(value)
      RP:Fire("SETTINGS_CHANGED")
    end)
    return s
  end

  local y = -34
  check(L["Show HUD"], 12, y, function() return RP.settings.show ~= false end,
    function(v) RP.settings.show = v end)
  y = y - 28
  slider(L["Scale"], 12, y, 0.6, 2, 0.05, function() return RP.settings.scale or 1 end,
    function(v) RP.settings.scale = v end)
  y = y - 28
  slider(L["Opacity"], 12, y, 0.3, 1, 0.05, function() return RP.settings.alpha or 0.9 end,
    function(v) RP.settings.alpha = v end)
  y = y - 28
  check(L["Lock (click-through)"], 12, y, function() return RP.settings.locked end,
    function(v) RP.settings.locked = v end)
  y = y - 32

  label(L["Lines"], f, 12, y)
  y = y - 24
  local lines = RP.settings.lines or {}
  check(L["Mobs bar"], 12, y, function() return lines.bar ~= false end,
    function(v) lines.bar = v end)
  check(L["Plan line"], 170, y, function() return lines.plan ~= false end,
    function(v) lines.plan = v end)
  y = y - 26
  check(L["Timer line"], 12, y, function() return lines.timer ~= false end,
    function(v) lines.timer = v end)
  check(L["Prediction line"], 170, y, function() return lines.predict ~= false end,
    function(v) lines.predict = v end)
  y = y - 32

  local routesLabel = label(L["Routes:"], f, 12, y)
  routesLabel:SetPoint("RIGHT", f, "RIGHT", -12, 0)
  y = y - 22
  local routeButtons = {}
  for i = 1, 6 do
    local b = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
    b:SetSize(296, 20)
    b:SetPoint("TOPLEFT", f, "TOPLEFT", 12, y)
    b:Hide()
    b.routeIndex = i
    b:SetScript("OnClick", function(self)
      Tracker:PickRoute(self.routeIndex)
      f:Hide()
    end)
    routeButtons[i] = b
    y = y - 22
  end
  local routeNote = label("", f, 12, y)
  y = y - 26

  -- Bloodlust plan (spec stage 3): which pulls of the current route get
  -- Bloodlust. The bar shows a tick at each planned point (forces before the
  -- pull over the route total). The plan is pinned to the route fingerprint:
  -- editing the MDT route retires it instead of misplacing the markers.
  local lustLabel = label(L["Bloodlust plan:"], f, 12, y)
  lustLabel:SetPoint("RIGHT", f, "RIGHT", -12, 0)
  y = y - 24
  local lustInput = CreateFrame("EditBox", nil, f, "InputBoxTemplate")
  lustInput:SetSize(120, 20)
  lustInput:SetPoint("TOPLEFT", f, "TOPLEFT", 12, y)
  if lustInput.SetAutoFocus then lustInput:SetAutoFocus(false) end
  local lustClear = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
  lustClear:SetSize(80, 20)
  lustClear:SetPoint("LEFT", lustInput, "RIGHT", 8, 0)
  lustClear:SetText(L["Clear"])
  y = y - 24
  local lustNote = label("", f, 12, y)
  y = y - 28

  -- The route context the editor works on: the dungeon we are in (or the
  -- last one) and its selected route. nil when no route can be resolved.
  local function lustContext()
    local target = Tracker.dungeonIdx or (RP.db and RP.db.lastDungeonIdx)
    if target == nil then return nil end
    local preset = Tracker.dungeonIdx == target and Tracker.preset or Data:SelectedPreset(target)
    if preset == nil then return nil end
    local plan = Data:Plan(target, preset)
    if plan == nil then return nil end
    return { dungeonIdx = target, preset = preset, plan = plan,
      fingerprint = Data:Fingerprint(plan) }
  end

  local function refreshLust()
    local ctx = lustContext()
    if not ctx then
      lustLabel:SetText(L["Bloodlust plan:"])
      local target = Tracker.dungeonIdx or (RP.db and RP.db.lastDungeonIdx)
      lustNote:SetText(RP:Hex("muted", target == nil
        and L["No dungeon detected."] or L["No MDT route found for this dungeon."]))
      lustInput:SetText("")
      return
    end
    lustLabel:SetText(L["Bloodlust plan:"]
      .. RP:Hex("muted", "  |  ") .. (Data:Name(ctx.dungeonIdx) or "")
      .. RP:Hex("dim", "  ") .. RP:Hex("muted", Data:RouteText(ctx.preset)))
    local s = RP.LustPlan:PullsString(ctx.dungeonIdx, ctx.preset.uid, ctx.fingerprint)
    if s then
      lustInput:SetText(s)
      lustNote:SetText(RP:Hex("muted", L["Ticks on the bar show where Bloodlust starts."]))
    else
      lustInput:SetText("")
      lustNote:SetText(RP:Hex("muted", L["Not set - e.g. 5, 12"]))
    end
  end

  lustClear:SetScript("OnClick", function()
    local ctx = lustContext()
    if not ctx then return end
    RP.LustPlan:Clear(ctx.dungeonIdx, ctx.preset.uid, ctx.fingerprint)
    refreshLust()
    RP:Fire("TRACKER_UPDATED")
  end)

  lustInput:SetScript("OnEnterPressed", function(self)
    local ctx = lustContext()
    if not ctx then return end
    local text = self.GetText and self:GetText() or ""
    local valid, invalid = RP.LustPlan:ParsePulls(text, ctx.plan.count)
    RP.LustPlan:SetList(ctx.dungeonIdx, ctx.preset.uid, ctx.fingerprint, valid)
    if #valid == 0 then
      lustNote:SetText(RP:Hex("warning", invalid > 0
        and L["No valid pulls."] or L["Not set - e.g. 5, 12"]))
    else
      local parts = {}
      for _, v in ipairs(valid) do parts[#parts + 1] = tostring(v) end
      lustNote:SetText(RP:Hex("muted", string.format(L["Bloodlust on pulls: %s"],
        table.concat(parts, ", "))))
    end
    if self.ClearFocus then self:ClearFocus() end
    RP:Fire("TRACKER_UPDATED")
  end)

  -- Benchmark (spec stage 2, 4.3.6): the target tier whose slow-tail curve
  -- the plan line compares against, plus the data-quality indicator for the
  -- current dungeon: sample size, update date, slowest valid run and the
  -- slow-tail 100% point (spec 4.3.5).
  local benchLabel = label(L["Benchmark:"], f, 12, y)
  benchLabel:SetPoint("RIGHT", f, "RIGHT", -12, 0)
  y = y - 24
  local refreshBenchmark
  local tierButtons = {}
  for i, tier in ipairs({ 3, 2, 1 }) do
    local b = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
    b:SetSize(44, 20)
    b:SetPoint("TOPLEFT", f, "TOPLEFT", 12 + (i - 1) * 52, y)
    b:SetText("+" .. tier)
    b.tier = tier
    b:SetScript("OnClick", function(self)
      RP.settings.benchmarkTier = self.tier
      RP:Fire("SETTINGS_CHANGED")
      refreshBenchmark()
    end)
    tierButtons[i] = b
  end
  y = y - 26
  local benchNote = label("", f, 12, y)
  y = y - 26

  refreshBenchmark = function()
    local target = Tracker.dungeonIdx or (RP.db and RP.db.lastDungeonIdx)
    local tier = RP.settings.benchmarkTier or 2
    local parts = { RP:Hex("muted", L["Target"] .. " ") .. RP:Hex("text", "+" .. tier) }
    local stats = target and Data:BenchmarkStats(target, tier)
    if stats then
      local meta = Data:BenchmarkInfo()
      parts[#parts + 1] = RP:Hex("dim", "  |  ")
      parts[#parts + 1] = RP:Hex("muted", string.format(L["%d runs"], stats.n or 0))
      if meta and meta.generated then
        parts[#parts + 1] = RP:Hex("dim", "  |  ")
        parts[#parts + 1] = RP:Hex("muted", string.format(L["updated %s"], meta.generated))
      end
      if stats.insufficient then
        parts[#parts + 1] = RP:Hex("warning", "  " .. L["insufficient data"])
      else
        if stats.worstSec then
          parts[#parts + 1] = RP:Hex("dim", "  |  ")
          parts[#parts + 1] = RP:Hex("muted",
            string.format(L["slowest run %s"], RP:FormatTime(stats.worstSec)))
        end
        local finish = Data:BenchmarkExpectedFinish(target, tier)
        if finish then
          parts[#parts + 1] = RP:Hex("dim", "  |  ")
          parts[#parts + 1] = RP:Hex("muted",
            string.format(L["slow-tail 100%% at %s"], RP:FormatTime(finish)))
        end
      end
    elseif target then
      parts[#parts + 1] = RP:Hex("dim", "  |  ")
      parts[#parts + 1] = RP:Hex("muted", L["no benchmark data for this dungeon."])
    end
    benchNote:SetText(table.concat(parts, ""))
  end

  local reset = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
  reset:SetSize(140, 24)
  reset:SetPoint("TOPLEFT", f, "TOPLEFT", 12, y)
  reset:SetText(L["Reset position"])
  reset:SetScript("OnClick", function()
    RP.settings.point, RP.settings.relPoint = "RIGHT", "RIGHT"
    RP.settings.x, RP.settings.y = -24, 140
    HUD.Position:Apply()
  end)
  local close2 = CreateFrame("Button", nil, f, "UIPanelButtonTemplate")
  close2:SetSize(100, 24)
  close2:SetPoint("LEFT", reset, "RIGHT", 10, 0)
  close2:SetText(L["Close"])
  close2:SetScript("OnClick", function() f:Hide() end)
  y = y - 32

  label(L["Drag the HUD with the left button; right-click opens settings."], f, 12, y)

  -- refresh route list whenever the panel opens
  local oldShow = f.Show
  f.Show = function(self)
    oldShow(self)
    local target = Tracker.dungeonIdx or (RP.db and RP.db.lastDungeonIdx)
    local list = target and Data:Routes(target) or {}
    for i, b in ipairs(routeButtons) do
      local preset = list[i]
      if preset then
        b:SetText(string.format("%d. %s%s", i, Data:RouteText(preset),
          preset == Tracker.preset and ("  " .. L["(current)"]) or ""))
        b:Show()
      else
        b:Hide()
      end
    end
    local targetName = target and Data:Name(target)
    routesLabel:SetText(L["Routes:"]
      .. (targetName and (RP:Hex("muted", "  |  ") .. targetName) or ""))
    if target == nil then
      routeNote:SetText(RP:Hex("muted", L["No dungeon detected."]))
    elseif #list == 0 then
      routeNote:SetText(RP:Hex("muted", L["No MDT route found for this dungeon."]))
    else
      routeNote:SetText("")
    end
    refreshLust()
    refreshBenchmark()
  end

  settingsFrame = f
  return f
end

function RP:OpenSettings()
  local f = buildSettings()
  f:Show()
end
local ADDON, RP = ...
local L = RP.L

RoutePace = RP
RP.name = ADDON
RP.version = C_AddOns.GetAddOnMetadata(ADDON, "Version") or "dev"

-- In Midnight many unit values can be "secret" inside instances.
local issecret = issecretvalue or function() return false end
RP.issecret = issecret

RP.color = {
  accent = { 0.24, 0.86, 0.59 },
  warning = { 1.00, 0.76, 0.25 },
  danger = { 0.95, 0.30, 0.30 },
  muted = { 0.62, 0.62, 0.62 },
  text = { 0.92, 0.92, 0.92 },   -- primary values
  dim = { 0.45, 0.45, 0.45 },    -- separators / least important
}

function RP:Hex(name, text)
  local c = self.color[name] or self.color.muted
  return string.format("|cff%02x%02x%02x%s|r",
    math.floor(c[1] * 255 + 0.5), math.floor(c[2] * 255 + 0.5), math.floor(c[3] * 255 + 0.5), text)
end

function RP:FormatPercent(value, total, decimals)
  if not value or not total or total <= 0 then return "0%" end
  return string.format("%." .. (decimals or 1) .. "f%%", value / total * 100)
end

function RP:FormatTime(seconds)
  if not seconds then return "--:--" end
  seconds = math.max(0, math.floor(seconds + 0.5))
  return string.format("%d:%02d", math.floor(seconds / 60), seconds % 60)
end

------------------------------------------------------------------------
-- Saved variables
------------------------------------------------------------------------
local defaults = {
  settings = {
    threshold = 0.8,        -- share of a pull's forces that completes it
    autoAdvance = true,     -- follow the kill count automatically
    scale = 1,
    alpha = 0.9,
    locked = false,         -- locked = click-through
    show = true,
    lines = { bar = true, plan = true, timer = true, predict = true },
    point = "RIGHT", relPoint = "RIGHT", x = -24, y = 140,
    minimapAngle = 225,  -- position of the minimap button, degrees
    historyMax = 200,     -- run history cap (oldest entries trimmed first)
    bonusThresholds = { 0.6, 0.8 }, -- finish-time shares of +3 / +2
    benchmarkTier = 2,    -- target benchmark tier for the plan-line comparison
                          -- (spec 4.3.6: default +2, last pick persisted)
  },
  routePick = {},  -- [dungeonIdx] = preset uid chosen over MDT's current selection
  run = nil,       -- live progress, survives /reload
  history = {},    -- finalized key runs (append-only ledger, spec 4.1.1)
  runSeq = 0,      -- sequence for runId generation
  -- Bloodlust plans (spec stage 3): [dungeonIdx][presetUid][fingerprint] =
  -- { [pullIdx] = true }. Pinned to the route fingerprint, see LustPlan.lua.
  lustPlans = {},
  schemaVersion = 1,
}

local function applyDefaults(target, source)
  for k, v in pairs(source) do
    if target[k] == nil then
      target[k] = type(v) == "table" and CopyTable(v) or v
    elseif type(v) == "table" and type(target[k]) == "table" then
      applyDefaults(target[k], v)
    end
  end
end

------------------------------------------------------------------------
-- Internal message bus (RP:On / RP:Fire)
------------------------------------------------------------------------
local listeners = {}

function RP:On(message, fn)
  listeners[message] = listeners[message] or {}
  table.insert(listeners[message], fn)
end

function RP:Fire(message, ...)
  local list = listeners[message]
  if not list then return end
  for _, fn in ipairs(list) do
    local ok, err = pcall(fn, ...)
    if not ok then geterrorhandler()(err) end
  end
end

------------------------------------------------------------------------
-- Game events
------------------------------------------------------------------------
local eventFrame = CreateFrame("Frame")
local eventHandlers = {}

function RP:RegisterEvent(event, fn)
  if not eventHandlers[event] then
    eventHandlers[event] = {}
    eventFrame:RegisterEvent(event)
  end
  table.insert(eventHandlers[event], fn)
end

eventFrame:SetScript("OnEvent", function(_, event, ...)
  for _, fn in ipairs(eventHandlers[event] or {}) do
    local ok, err = pcall(fn, event, ...)
    if not ok then geterrorhandler()(err) end
  end
end)

RP:RegisterEvent("ADDON_LOADED", function(_, name)
  if name ~= ADDON then return end
  if type(RoutePaceDB) ~= "table" then RoutePaceDB = {} end
  applyDefaults(RoutePaceDB, defaults)
  RP.db = RoutePaceDB
  RP.settings = RoutePaceDB.settings
  RP:SetLanguage("auto")
  RP:Fire("DB_READY")
end)

RP:RegisterEvent("PLAYER_LOGIN", function()
  RP:Fire("LOGIN")
end)

------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------
function RP:Print(...)
  print("|cff3ddc97Route|rPace:", ...)
end

------------------------------------------------------------------------
-- Slash commands
------------------------------------------------------------------------
SLASH_ROUTEPACE1 = "/routepace"
SLASH_ROUTEPACE2 = "/rp"
SlashCmdList.ROUTEPACE = function(msg)
  local cmd, rest = string.match(strtrim(msg or ""), "^(%S*)%s*(.-)$")
  cmd = string.lower(cmd or "")
  local Tracker = RP.Tracker
  if cmd == "" or cmd == "toggle" then
    RP.settings.show = not RP.settings.show
    RP:Fire("SETTINGS_CHANGED")
    RP:Print(L["Progress HUD toggled."])
  elseif cmd == "lock" then
    RP.settings.locked = true
    RP:Fire("SETTINGS_CHANGED")
    RP:Print(L["HUD locked (click-through)."])
  elseif cmd == "unlock" then
    RP.settings.locked = false
    RP:Fire("SETTINGS_CHANGED")
    RP:Print(L["HUD unlocked."])
  elseif cmd == "next" then
    Tracker:Next()
  elseif cmd == "prev" then
    Tracker:Prev()
  elseif cmd == "reset" then
    Tracker:ResetProgress()
    RP:Print(L["Live progress reset."])
  elseif cmd == "routes" then
    Tracker:ListRoutes()
  elseif cmd == "route" then
    Tracker:PickRoute(tonumber(rest))
  elseif cmd == "scale" then
    local s = tonumber(rest)
    if s and s >= 0.5 and s <= 2 then
      RP.settings.scale = s
      RP:Fire("SETTINGS_CHANGED")
    end
  elseif cmd == "config" or cmd == "settings" or cmd == "options" then
    if RP.OpenSettings then RP:OpenSettings() end
  elseif cmd == "status" then
    Tracker:PrintStatus()
  elseif cmd == "history" then
    RP.RunHistory:PrintRecent()
  else
    RP:Print(L["Commands:"])
    print("  /rp - " .. L["Toggle the progress HUD"])
    print("  /rp config - " .. L["Open settings"])
    print("  /rp next | prev - manual pull correction")
    print("  /rp reset - reset live progress")
    print("  /rp routes | route <n> - choose the MDT route to follow")
    print("  /rp lock | unlock - lock the HUD (click-through) or unlock it")
    print("  /rp scale <0.5..2> - HUD scale")
    print("  /rp status - print live tracking state")
    print("  /rp history - list recently finalized key runs")
    print("  " .. L["Drag the HUD with the left button; right-click opens settings."])
  end
end

function RoutePace_OnCompartmentClick()
  RP.settings.show = not RP.settings.show
  RP:Fire("SETTINGS_CHANGED")
end
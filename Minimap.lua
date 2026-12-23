local _, RP = ...

--[[
Minimap button, built the way LibDBIcon does it on the current client:
a 31 px button parented to the Minimap with the Blizzard tracking border,
draggable around the minimap edge (angle kept in RoutePaceDB), left click
toggles the HUD, right click opens the settings.
]]

local minimapShapes = {
  ["ROUND"] = { true, true, true, true },
  ["SQUARE"] = { true, true, true, true },
  ["DEFAULT"] = { true, true, true, true },
  ["PIRCLE"] = { true, true, true, true },
  ["RASTER"] = { true, true, true, true },
  ["TRICORNER-TOPRIGHT"] = { true, false, true, true },
  ["TRICORNER-BOTTOMLEFT"] = { true, true, false, true },
  ["TRICORNER-BOTTOMRIGHT"] = { true, true, true, false },
}

local function updatePosition(button, angle)
  local rad, cos, sin, sqrt, max, min = math.rad, math.cos, math.sin, math.sqrt, math.max, math.min
  local a = rad(angle or 225)
  local x, y, q = cos(a), sin(a), 1
  if x < 0 then q = q + 1 end
  if y > 0 then q = q + 2 end
  local shape = (GetMinimapShape and GetMinimapShape()) or "ROUND"
  local quad = minimapShapes[shape] or minimapShapes.ROUND
  local w = (Minimap:GetWidth() / 2) + 5
  local h = (Minimap:GetHeight() / 2) + 5
  if quad[q] then
    x, y = x * w, y * h
  else
    local dw = sqrt(2 * w * w) - 10
    local dh = sqrt(2 * h * h) - 10
    x = max(-w, min(x * dw, w))
    y = max(-h, min(y * dh, h))
  end
  button:ClearAllPoints()
  button:SetPoint("CENTER", Minimap, "CENTER", x, y)
end

local button = CreateFrame("Button", "RoutePaceMinimapButton", Minimap)
button:SetFrameStrata("MEDIUM")
if button.SetFixedFrameStrata then button:SetFixedFrameStrata(true) end
button:SetFrameLevel(8)
if button.SetFixedFrameLevel then button:SetFixedFrameLevel(true) end
button:SetSize(31, 31)
button:RegisterForClicks("LeftButtonUp", "RightButtonUp")
button:RegisterForDrag("LeftButton")
button:SetHighlightTexture(136477) -- Interface\Minimap\UI-Minimap-ZoomButton-Highlight

local overlay = button:CreateTexture(nil, "OVERLAY")
overlay:SetSize(50, 50)
overlay:SetTexture(136430) -- Interface\Minimap\MiniMap-TrackingBorder
overlay:SetPoint("TOPLEFT", button, "TOPLEFT")
local background = button:CreateTexture(nil, "BACKGROUND")
background:SetSize(24, 24)
background:SetTexture(136467) -- Interface\Minimap\UI-Minimap-Background
background:SetPoint("CENTER", button, "CENTER")
local icon = button:CreateTexture(nil, "ARTWORK")
icon:SetSize(18, 18)
icon:SetTexture("Interface\\AddOns\\RoutePace\\ico.jpeg")
icon:SetPoint("CENTER", button, "CENTER")

local tooltip = CreateFrame("GameTooltip", "RoutePaceMinimapTooltip", UIParent, "GameTooltipTemplate")
button:SetScript("OnEnter", function(self)
  tooltip:SetOwner(self, "ANCHOR_BOTTOMLEFT")
  tooltip:SetText(RP.name .. " " .. (RP.version or ""))
  tooltip:Show()
end)
button:SetScript("OnLeave", function() tooltip:Hide() end)

button:SetScript("OnClick", function(_, btn)
  if btn == "RightButton" then
    if RP.OpenSettings then RP:OpenSettings() end
  else
    RP.settings.show = not RP.settings.show
    RP:Fire("SETTINGS_CHANGED")
  end
end)

-- Dragging rotates the button around the minimap edge.
local function onDragUpdate(self)
  local mx, my = Minimap:GetCenter()
  local px, py = GetCursorPosition()
  local scale = Minimap:GetEffectiveScale()
  px, py = px / scale, py / scale
  local pos = math.deg(math.atan2(py - my, px - mx)) % 360
  if RP.db then RP.db.minimapAngle = pos end
  updatePosition(self, pos)
end
button:SetScript("OnDragStart", function(self)
  self:LockHighlight()
  self:SetScript("OnUpdate", onDragUpdate)
end)
button:SetScript("OnDragStop", function(self)
  self:SetScript("OnUpdate", nil)
  self:UnlockHighlight()
end)

local function reposition()
  updatePosition(button, RP.db and RP.db.minimapAngle or 225)
end

RP:On("DB_READY", reposition)
RP:RegisterEvent("PLAYER_LOGIN", reposition)
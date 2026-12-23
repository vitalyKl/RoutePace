local _, RP = ...

--[[
Positioning and scaling of the HUD frame: where it sits on screen, drag to
move (saved into RoutePaceDB), scale, opacity and the click-through lock.
Right-click anywhere on the HUD opens the settings panel.
]]
RP.HUD = RP.HUD or {}
local HUD = RP.HUD

local Position = {}
HUD.Position = Position

function Position:Attach(frame)
  frame:SetMovable(true)
  frame:RegisterForDrag("LeftButton")
  -- A plain Frame has no RegisterForClicks (that is Button-only);
  -- right-clicks are caught by the OnMouseUp handler here.
  frame:SetScript("OnDragStart", function(self)
    if not RP.settings.locked then self:StartMoving() end
  end)
  frame:SetScript("OnDragStop", function(self)
    self:StopMovingOrSizing()
    Position:Save()
  end)
  frame:SetScript("OnMouseUp", function(_, button)
    if button == "RightButton" and RP.OpenSettings then RP:OpenSettings() end
  end)
end

function Position:Apply()
  local frame = HUD.frame
  if not frame then return end
  local s = RP.settings
  frame:ClearAllPoints()
  frame:SetPoint(s.point or "RIGHT", UIParent, s.relPoint or s.point or "RIGHT", s.x or 0, s.y or 0)
  frame:SetScale(s.scale or 1)
  frame:SetAlpha(s.alpha or 0.9)
  frame:EnableMouse(not s.locked)
end

function Position:Save()
  local frame = HUD.frame
  if not frame then return end
  local point, _, relPoint, x, y = frame:GetPoint()
  local s = RP.settings
  s.point, s.relPoint, s.x, s.y = point or "RIGHT", relPoint or point, x or 0, y or 0
end
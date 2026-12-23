local _, RP = ...

--[[
Text lines of the HUD: the header (dungeon + key level + pull count + time
margin) and the three rows under the bar (plan / ahead-behind, key timer,
finish prediction). All formatting helpers live in Core; this module only
lays the strings out.
]]
RP.HUD = RP.HUD or {}
local HUD = RP.HUD

local Text = {}
HUD.Text = Text

local frame, header, planText, timerText, predictText

local function makeFont(parent, point, relativeTo, offsetX, offsetY, template)
  local fs = parent:CreateFontString(nil, "OVERLAY", template or "GameFontNormal")
  fs:SetJustifyH("LEFT")
  fs:SetWordWrap(false)
  fs:SetPoint("TOPLEFT", relativeTo or parent, point or "TOPLEFT", offsetX or HUD.PAD, offsetY or -HUD.PAD)
  fs:SetPoint("RIGHT", parent, "RIGHT", -HUD.PAD, 0)
  return fs
end

local function textRow(y)
  local fs = frame:CreateFontString(nil, "OVERLAY", "GameFontNormalSmall")
  fs:SetJustifyH("LEFT")
  fs:SetWordWrap(false)
  fs:SetPoint("TOPLEFT", frame, "TOPLEFT", HUD.PAD, y)
  fs:SetPoint("RIGHT", frame, "RIGHT", -HUD.PAD, 0)
  fs:SetShadowOffset(1, -1)
  fs:SetShadowColor(0, 0, 0, 0.9)
  return fs
end

function Text:Create(parent)
  frame = parent
  header = makeFont(frame, "TOPLEFT", frame, HUD.PAD, -6, "GameFontNormal")
  header:SetTextColor(1, 1, 1)
  header:SetShadowOffset(1, -1)
  header:SetShadowColor(0, 0, 0, 0.9)
  planText = textRow(-82)
  timerText = textRow(-97)
  predictText = textRow(-112)
end

function Text:SetHeader(text) header:SetText(text or "") end
function Text:SetPlan(text) planText:SetText(text or "") end
function Text:SetPrediction(text) predictText:SetText(text or "") end

function Text:SetRowVisible(name, show)
  local fs
  if name == "plan" then fs = planText
  elseif name == "timer" then fs = timerText
  elseif name == "predict" then fs = predictText
  end
  if not fs then return end
  if show then fs:Show() else fs:Hide() end
end

function Text:RenderTimer(elapsed, limit)
  local L = RP.L
  if elapsed and limit then
    local parts = { RP:Hex("text", RP:FormatTime(elapsed)) .. RP:Hex("dim", " / ") .. RP:Hex("muted", RP:FormatTime(limit)) }
    if elapsed > limit then
      parts[#parts + 1] = RP:Hex("danger", string.format(L["%s over"], RP:FormatTime(elapsed - limit)))
    end
    for _, chest in ipairs({ { 3, 0.6 }, { 2, 0.8 } }) do
      local left = limit * chest[2] - elapsed
      if left > 0 then
        parts[#parts + 1] = RP:Hex("muted", "+" .. chest[1] .. " ") .. RP:Hex("text", RP:FormatTime(left))
      end
    end
    timerText:SetText(table.concat(parts, RP:Hex("dim", "   ")))
  elseif limit then
    timerText:SetText(RP:Hex("muted", L["timer"] .. " ") .. RP:Hex("text", RP:FormatTime(limit))
      .. RP:Hex("muted", "   +2 ") .. RP:Hex("text", RP:FormatTime(limit * 0.8))
      .. RP:Hex("muted", "   +3 ") .. RP:Hex("text", RP:FormatTime(limit * 0.6)))
  else
    timerText:SetText("")
  end
end

function Text:RenderPrediction()
  local Tracker = RP.Tracker
  local L = RP.L
  local pred = Tracker:Predict()
  local limit = Tracker:Limit()
  if pred then
    local color = "accent"
    if limit and pred > limit then color = "danger"
    elseif limit and pred > limit * 0.8 then color = "warning" end
    predictText:SetText(RP:Hex("muted", L["Prediction"] .. " ") .. RP:Hex(color, RP:FormatTime(pred)))
  else
    predictText:SetText("")
  end
end
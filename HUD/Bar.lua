local _, RP = ...

--[[
The kill bar: decorative frame, dark backplate, pace-coloured fill, the
big progress marker and the 0% / 100% end ticks.

Geometry notes (learned the hard way):
  * WoW only loads power-of-two custom textures, so every canvas is padded
    with transparent pixels; the content stays anchored at the top-left and
    every UV rect below is the content's share of the padded canvas.
  * A texture with two corner anchors plus SetWidth mis-lays out in game
    (the strip rendered full width and overflowed the window); the fill
    therefore uses a single TOPLEFT anchor and an explicit SetSize.
  * At 0% progress the fill is hidden completely, so a run that has not
    received its first scenario update shows the bare dark track and never
    a stray gold strip.
]]
RP.HUD = RP.HUD or {}
local HUD = RP.HUD

local Bar = {}
HUD.Bar = Bar

local BAR_W, BAR_H, PAD, TEX = HUD.BAR_W, HUD.BAR_H, HUD.PAD, HUD.TEX

-- The frame's window rect, as fractions of the bar quad (measured on the
-- source 1109x208 texture: x 70..1039, y 70..137). Fill, marker, ticks and
-- boss rings all map into this rect.
local TRK = { l = 70 / 1109, r = 1039 / 1109, t = 70 / 208, b = 137 / 208 }
local TRK_X0 = TRK.l * BAR_W
local TRK_W = (TRK.r - TRK.l) * BAR_W
local TRK_Y0 = TRK.t * BAR_H
local TRK_H = (TRK.b - TRK.t) * BAR_H

-- Fill texture per pace state: ahead of time / on time / out of time.
local FILL_TEX = {
  ahead = TEX .. "aheadoftime.tga",
  onplan = TEX .. "intime.tga",
  behind = TEX .. "outoftime.tga",
}
-- Show only the left pct slice of the fill art: keeps the left end cap and
-- hides the right cap until progress reaches the end of the bar. The fill
-- canvases are POT-padded, so the TRK rect is scaled by the content share.
local FFILL = { x = 1076 / 2048, y = 168 / 256 }

local frame, barTop, barBack, barFrame, barFill, barMarker
local ticks = {}

function Bar:Create(parent)
  frame = parent
  -- The bar is a sandwich. Z-order: 0 backplate, 1 fill, 2 frame,
  -- 3 progress marker (boss rings live one level above, in BossMarkers).
  barTop = frame:CreateTexture(nil, "ARTWORK", nil, 0)
  barTop:SetSize(BAR_W, BAR_H)
  barTop:SetPoint("TOPLEFT", frame, "TOPLEFT", PAD, -26)

  -- Decorative frame drawn above the fill: its transparent window masks the
  -- strip, so the fill can never touch the decorative edges.
  barFrame = frame:CreateTexture(nil, "ARTWORK", nil, 2)
  barFrame:SetAllPoints(barTop)
  barFrame:SetTexture(TEX .. "progressbar_frame.tga")
  barFrame:SetTexCoord(0, 1109 / 2048, 0, 208 / 256)

  -- Backplate sits inside the frame window with a small hidden margin, so it
  -- can never poke out past the frame (the cropped texture is exactly the
  -- band). The bottom edge must sit TRK_H + BM below the window top, i.e.
  -- this far above the bar's bottom edge; a negative offset here would hang
  -- the plate below the bar and stretch it to the full bar height.
  local BM = 3
  barBack = frame:CreateTexture(nil, "ARTWORK", nil, 0)
  barBack:SetPoint("TOPLEFT", barTop, "TOPLEFT", TRK_X0 - BM, -(TRK_Y0 - BM))
  barBack:SetPoint("BOTTOMRIGHT", barTop, "BOTTOMRIGHT", -(TRK_X0 - BM), BAR_H - TRK_Y0 - TRK_H - BM)
  barBack:SetTexture(TEX .. "backplate.tga")
  barBack:SetTexCoord(0, 1408 / 2048, 0, 104 / 128)

  -- Fill: single corner anchor + explicit size. Height is fixed to the frame
  -- window; width is the progress.
  barFill = frame:CreateTexture(nil, "ARTWORK", nil, 1)
  barFill:SetPoint("TOPLEFT", barTop, "TOPLEFT", TRK_X0, -TRK_Y0)
  barFill:SetSize(0, TRK_H)
  barFill:Hide()

  -- marker: the current progress cut on the bar (big, must be noticeable)
  barMarker = frame:CreateTexture(nil, "ARTWORK", nil, 3)
  barMarker:SetSize(56, 56)
  barMarker:SetPoint("CENTER", barTop, "TOPLEFT", TRK_X0, -20)
  barMarker:SetTexture(TEX .. "marker.tga")
end

-- The bar quad every other component anchors to.
function Bar:GetTop()
  return barTop
end

-- Linear percent axis: one track x per kill percent. Boss icons, their
-- labels, the fill and the progress marker all share this single scale, so
-- an icon sits exactly where its planned percent falls. Consequence: the
-- last boss icon lands at the bar's end only when the plan really ends with
-- that boss; when trash percent is still planned after it, the icon sits
-- proportionally away from the edge.
function Bar:TrackX(pct)
  return TRK_X0 + TRK_W * math.min(1, math.max(0, pct or 0))
end

function Bar:SetProgress(pct)
  pct = math.min(1, math.max(0, pct or 0))
  local w = self:TrackX(pct) - TRK_X0
  if w <= 0 then
    -- Nothing killed yet: show the bare dark track, never a stray strip.
    barFill:Hide()
    return
  end
  barFill:Show()
  barFill:SetSize(w, TRK_H)
  local fx = w / TRK_W
  barFill:SetTexCoord(FFILL.x * TRK.l, FFILL.x * (TRK.l + (TRK.r - TRK.l) * fx),
    FFILL.y * TRK.t, FFILL.y * TRK.b)
end

-- Fill texture per pace state (nil delta = neutral on-plan art).
function Bar:SetPace(delta)
  local tex = FILL_TEX.onplan
  if delta then
    if delta >= 0.5 then
      tex = FILL_TEX.ahead
    elseif delta < -0.5 then
      tex = FILL_TEX.behind
    end
  end
  barFill:SetTexture(tex)
end

-- The current progress cut on the bar.
function Bar:SetMarker(pct, show)
  if show then
    barMarker:SetPoint("CENTER", barTop, "TOPLEFT", self:TrackX(pct), -20)
    barMarker:Show()
  else
    barMarker:Hide()
  end
end

function Bar:SetVisible(show)
  -- The fill's own shown/hidden state belongs to SetProgress; hiding the bar
  -- hides everything, showing it lets the next SetProgress decide the fill.
  if show then
    barTop:Show()
    barBack:Show()
    barFrame:Show()
  else
    barTop:Hide()
    barBack:Hide()
    barFill:Hide()
    barFrame:Hide()
    barMarker:Hide()
  end
end

------------------------------------------------------------------------
-- Scale ticks under the bar: the 0% and 100% ends. Boss percents live
-- under their icons (BossMarkers), so no per-boss stops are needed here.
------------------------------------------------------------------------
local function tick(i)
  if not ticks[i] then
    local mark = frame:CreateTexture(nil, "ARTWORK")
    mark:SetSize(2, 6)
    mark:SetColorTexture(0.62, 0.62, 0.62, 0.9)
    local fs = frame:CreateFontString(nil, "ARTWORK", "GameFontNormalSmall")
    fs:SetJustifyH("CENTER")
    fs:SetTextColor(0.62, 0.62, 0.62, 0.9)
    ticks[i] = { label = fs, mark = mark }
  end
  return ticks[i]
end

function Bar:RenderTicks(stops, showBar)
  if not showBar then
    for i = 1, #ticks do
      ticks[i].mark:Hide()
      ticks[i].label:Hide()
    end
    return
  end
  local used, lastLabelX = 0, -1e9
  for _, s in ipairs(stops) do
    used = used + 1
    local t = tick(used)
    local x = TRK_X0 + s.pos * TRK_W
    t.mark:SetPoint("TOP", barTop, "BOTTOMLEFT", x, -1)
    t.label:SetPoint("TOP", barTop, "BOTTOMLEFT", x, -4)
    if used == 1 then t.label:SetJustifyH("LEFT")
    elseif used == #stops then t.label:SetJustifyH("RIGHT")
    else t.label:SetJustifyH("CENTER") end
    -- keep labels readable: skip text when stops are too close, keep the mark
    if s.label and x - lastLabelX >= 26 then
      t.label:SetText(s.label)
      lastLabelX = x
    else
      t.label:SetText("")
    end
    t.mark:Show()
    t.label:Show()
  end
  for i = used + 1, #ticks do
    ticks[i].mark:Hide()
    ticks[i].label:Hide()
  end
end
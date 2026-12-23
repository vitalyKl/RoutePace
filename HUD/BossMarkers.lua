local _, RP = ...

--[[
Boss milestone markers on the kill bar: portrait ring, kill-state tint and
the planned percent label under each icon.

One record per boss FIGHT, in route order: a pull may list several boss-type
enemies (multi-mob boss encounters), but that is a single battle, so it gets
a single icon. Each record carries the whole enemy list (for kill-state
checks), a representative for the portrait, and its own planned percent, so
icon position, portrait and label always agree.

No sorting: records keep route order and each icon is placed at its own pct
on Bar's linear axis; a boss killed early simply sits left of the end. When
the plan has bosses back to back (no trash between them, or very little),
their planned percents would collide on the axis, so every icon is pushed
right by at least one ring width; the percent label under each icon still
tells the true planned percent.
]]
RP.HUD = RP.HUD or {}
local HUD = RP.HUD

local Markers = {}
HUD.BossMarkers = Markers

-- Ring art is 40 px wide; two icons must never overlap.
local MIN_GAP = 44

local frame
local markers = {}
-- Bloodlust plan ticks (spec stage 3); declared up here because HideAll,
-- defined below, already references them.
local lustMarkers = {}

local function marker(i)
  if not markers[i] then
    local barTop = HUD.Bar:GetTop()
    local outline = frame:CreateTexture(nil, "ARTWORK", nil, 4)
    outline:SetSize(40, 40)
    outline:SetPoint("CENTER", barTop, "TOPLEFT", 0, -20)
    outline:SetTexture(HUD.TEX .. "boss_icon_frame.tga")
    outline:SetTexCoord(0, 505 / 512, 0, 1)
    local t = frame:CreateTexture(nil, "ARTWORK", nil, 4)
    -- The ring's inner opening measures 306/505 wide (x 103..408 of 505),
    -- i.e. ~60.6% of the quad, so 24px fills a 40px ring edge to edge.
    t:SetSize(24, 24)
    t:SetPoint("CENTER", barTop, "TOPLEFT", 0, -20)
    t:SetColorTexture(0.62, 0.62, 0.62, 1)
    -- planned kill percent under the icon
    local fs = frame:CreateFontString(nil, "OVERLAY", "GameFontNormalSmall")
    fs:SetJustifyH("CENTER")
    markers[i] = { inner = t, outline = outline, label = fs }
  end
  return markers[i]
end

-- One record per boss FIGHT, in route order (see header comment).
local function planBossList(plan, total)
  local list = {}
  if plan and total > 0 then
    for i = 1, plan.count do
      local bosses = plan.bosses[i]
      if bosses and bosses[1] then
        list[#list + 1] = {
          pull = i,
          bosses = bosses,
          pct = math.min(1, math.max(0, plan.cum[i] / total)),
        }
      end
    end
  end
  return list
end

function Markers:Create(parent)
  frame = parent
end

function Markers:HideAll()
  for i = 1, #markers do
    markers[i].inner:Hide()
    markers[i].outline:Hide()
    markers[i].label:Hide()
  end
  for i = 1, #lustMarkers do
    lustMarkers[i]:Hide()
  end
end

-- Anchor helper: the label goes under the icon, measured from the bar's
-- BOTTOMLEFT. Anchoring to "BOTTOM" would use the bar's horizontal center
-- and shift every label right by half the bar width.
local function place(m, x)
  local barTop = HUD.Bar:GetTop()
  m.inner:SetPoint("CENTER", barTop, "TOPLEFT", x, -20)
  m.outline:SetPoint("CENTER", barTop, "TOPLEFT", x, -20)
  m.label:SetPoint("TOP", barTop, "BOTTOMLEFT", x, -3)
end

-- Boss milestones on the bar, colored by kill state. Each icon sits at its
-- planned percent on the linear axis (Bar:TrackX), so the scale under the
-- bar and the icon positions tell the same story.
function Markers:Render(plan, total, showBar)
  local Bar, Tracker = HUD.Bar, RP.Tracker
  local used = 0
  if showBar and plan and total > 0 then
    local list = planBossList(plan, total)
    local lastX = -math.huge
    for k, rec in ipairs(list) do
      used = k
      local m = marker(k)
      local x = Bar:TrackX(rec.pct)
      -- Back-to-back fights: keep at least one ring width between icons.
      if x < lastX + MIN_GAP then x = lastX + MIN_GAP end
      lastX = x
      place(m, x)
      m.outline:Show()
      -- Kill state drives a tint over the boss portrait; the plain color
      -- stub remains as the fallback when no display id is known. A fight
      -- with several boss enemies counts as killed once all of them are.
      local killed = true
      for _, b in ipairs(rec.bosses) do
        if not Tracker:IsBossKilled(b) then killed = false break end
      end
      local tint
      if killed then
        tint = RP.color.accent
      elseif rec.pull == Tracker.current then
        tint = RP.color.warning
      else
        tint = { 0.62, 0.62, 0.62 }
      end
      local boss = rec.bosses[1]
      if boss.displayId and SetPortraitTextureFromCreatureDisplayID then
        local ok = pcall(SetPortraitTextureFromCreatureDisplayID, m.inner, boss.displayId)
        if ok then
          m.inner:SetVertexColor(tint[1], tint[2], tint[3], 1)
        else
          m.inner:SetColorTexture(tint[1], tint[2], tint[3], 1)
        end
      else
        m.inner:SetColorTexture(tint[1], tint[2], tint[3], 1)
      end
      m.inner:Show()
      -- planned percent under the icon, tinted like the icon.
      m.label:SetText(string.format("%.0f%%", rec.pct * 100))
      m.label:SetTextColor(tint[1], tint[2], tint[3], 1)
      m.label:SetShadowOffset(1, -1)
      m.label:SetShadowColor(0, 0, 0, 0.9)
      m.label:Show()
    end
  end
  for i = used + 1, #markers do
    markers[i].inner:Hide()
    markers[i].outline:Hide()
    markers[i].label:Hide()
  end
end

------------------------------------------------------------------------
-- Bloodlust plan markers (spec stage 3)
------------------------------------------------------------------------
-- Thin ticks on the bar at the planned Bloodlust points: forces before the
-- marked pull over the route total, on the same linear axis as the fill and
-- the boss icons. Level 3: over the fill and frame, under the boss rings.

local function lustMarker(k)
  if not lustMarkers[k] then
    local barTop = HUD.Bar:GetTop()
    local t = frame:CreateTexture(nil, "ARTWORK", nil, 3)
    t:SetSize(3, 34)
    t:SetPoint("CENTER", barTop, "TOPLEFT", 0, -20)
    local c = RP.color.warning or { 1, 0.76, 0.25 }
    t:SetColorTexture(c[1], c[2], c[3], 0.95)
    lustMarkers[k] = t
  end
  return lustMarkers[k]
end

function Markers:RenderLust(plan, total, showBar)
  local Tracker = RP.Tracker
  local used = 0
  if showBar and plan and total and total > 0 and RP.LustPlan then
    local percents = RP.LustPlan:MarkerPercents(Tracker.dungeonIdx, Tracker.preset, plan)
    local Bar = HUD.Bar
    local barTop = Bar:GetTop()
    for k, pct in ipairs(percents) do
      used = k
      local m = lustMarker(k)
      m:SetPoint("CENTER", barTop, "TOPLEFT", Bar:TrackX(pct), -20)
      m:Show()
    end
  end
  for i = used + 1, #lustMarkers do
    lustMarkers[i]:Hide()
  end
end

------------------------------------------------------------------------
-- Test mode markers: the first bosses of the test dungeon with real
-- portraits, at fixed sample percents.
------------------------------------------------------------------------
local TEST_DUNGEON = 11

local function testBossIds(n)
  local ids = {}
  local season = RP.Season and RP.Season.dungeons
  local d = season and season[TEST_DUNGEON]
  if d and type(d.enemies) == "table" then
    for _, e in pairs(d.enemies) do
      if type(e) == "table" and e.isBoss and e.displayId then
        ids[#ids + 1] = e.displayId
        if #ids >= n then break end
      end
    end
  end
  return ids
end

function Markers:RenderTest(showBar)
  -- no Bloodlust plan in test mode: hide any ticks left from a real run
  for i = 1, #lustMarkers do
    lustMarkers[i]:Hide()
  end
  if not showBar then
    self:HideAll()
    return
  end
  local Bar = HUD.Bar
  local testFracs = { 0.25, 0.75 }
  local ids = testBossIds(#testFracs)
  for k = 1, #testFracs do
    local m = marker(k)
    local x = Bar:TrackX(testFracs[k])
    place(m, x)
    local tint = k == 1 and RP.color.accent or { 0.62, 0.62, 0.62 }
    if ids[k] and SetPortraitTextureFromCreatureDisplayID
      and pcall(SetPortraitTextureFromCreatureDisplayID, m.inner, ids[k]) then
      m.inner:SetVertexColor(tint[1], tint[2], tint[3], 1)
    else
      m.inner:SetColorTexture(tint[1], tint[2], tint[3], 1)
    end
    m.inner:Show()
    m.outline:Show()
    m.label:SetText(string.format("%.0f%%", testFracs[k] * 100))
    m.label:SetTextColor(tint[1], tint[2], tint[3], 1)
    m.label:Show()
  end
  for i = #testFracs + 1, #markers do
    markers[i].inner:Hide()
    markers[i].outline:Hide()
    markers[i].label:Hide()
  end
end
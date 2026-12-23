local _, RP = ...

--[[
Bloodlust plan (spec stage 3): which pulls the group intends to pop Bloodlust
on, remembered per dungeon, per route, and pinned to the route's fingerprint.

Storage (SavedVariables, survives /reload):
  RP.db.lustPlans[dungeonIdx][presetUid][fingerprint] = { [pullIdx] = true }

Keying on the fingerprint means a plan follows the exact route shape it was
made for: edit the MDT route and the old plan simply stops applying instead
of putting markers at wrong positions. Switching back to the old route shape
restores the plan.

Marker position on the bar: the forces BEFORE the marked pull
(plan.cum[pullIdx - 1], zero for the first pull) over the route total - the
same linear axis the fill, the boss icons and the ticks use. A marker at X%
therefore means "Bloodlust starts when the bar reaches X%".

Design decision (user, 2026-12-23): the plan is ALWAYS set by the player for
a specific route and is never derived from combat-log analysis. Routes and
group compositions differ between groups, so local logs cannot say where
Bloodlust "should" be used. A statistical approach would require aggregating
a large number of runs (e.g. parsed from Warcraft Logs), not a few local
logs. Do not add log-derived auto-suggestions to this module.
]]

RP.LustPlan = {}
local LustPlan = RP.LustPlan

local function plans()
  RP.db = RP.db or {}
  RP.db.lustPlans = RP.db.lustPlans or {}
  return RP.db.lustPlans
end

-- Mark or unmark one pull. Returns false on invalid input, never errors.
function LustPlan:SetPull(dungeonIdx, presetUid, fingerprint, pullIdx, enabled)
  if not dungeonIdx or not presetUid or not fingerprint then return false end
  pullIdx = tonumber(pullIdx)
  if not pullIdx or pullIdx < 1 or pullIdx ~= math.floor(pullIdx) then return false end
  local t = plans()
  local d = t[dungeonIdx]
  if not d then d = {}; t[dungeonIdx] = d end
  local p = d[presetUid]
  if enabled then
    if not p then p = {}; d[presetUid] = p end
    p[pullIdx] = true
  else
    if p then p[pullIdx] = nil end
    if p and next(p) == nil then d[presetUid] = nil end
    if next(d) == nil then t[dungeonIdx] = nil end
  end
  return true
end

-- The marked-pull set for a route, or nil when nothing is planned.
function LustPlan:GetPulls(dungeonIdx, presetUid, fingerprint)
  local t = RP.db and RP.db.lustPlans
  local d = t and dungeonIdx and t[dungeonIdx]
  local p = d and presetUid and d[presetUid]
  return p and fingerprint and p[fingerprint] or nil
end

-- Drop the whole plan of one route.
function LustPlan:Clear(dungeonIdx, presetUid, fingerprint)
  if not dungeonIdx or not presetUid or not fingerprint then return end
  local t = RP.db and RP.db.lustPlans
  local d = t and t[dungeonIdx]
  local p = d and d[presetUid]
  if not p then return end
  p[fingerprint] = nil
  if next(p) == nil then d[presetUid] = nil end
  if next(d) == nil then t[dungeonIdx] = nil end
end

-- Replace the whole plan of one route from a list of pull indices.
function LustPlan:SetList(dungeonIdx, presetUid, fingerprint, list)
  self:Clear(dungeonIdx, presetUid, fingerprint)
  for _, pullIdx in ipairs(list or {}) do
    self:SetPull(dungeonIdx, presetUid, fingerprint, pullIdx, true)
  end
end

-- Parse free text ("5, 12", "5;12", "5 12") into valid pull indices within
-- 1..count. Deterministic: sorted, deduplicated; non-numeric, fractional and
-- out-of-range tokens are counted as invalid and dropped.
-- Returns validList, invalidCount.
function LustPlan:ParsePulls(text, count)
  local valid, invalid = {}, 0
  local seen = {}
  count = tonumber(count) or 0
  for token in string.gmatch(tostring(text or ""), "[^,%s;]+") do
    local n = tonumber(token)
    if n and n == math.floor(n) and n >= 1 and n <= count and not seen[n] then
      seen[n] = true
      valid[#valid + 1] = n
    else
      invalid = invalid + 1
    end
  end
  table.sort(valid)
  return valid, invalid
end

-- Marker positions on the bar: percent (0..1) of each marked pull, sorted.
-- Empty when there is no plan, no route, or the route changed underneath.
function LustPlan:MarkerPercents(dungeonIdx, preset, plan)
  local out = {}
  if not plan or not preset or type(plan.total) ~= "number" or plan.total <= 0 then
    return out
  end
  local fingerprint = RP.Data:Fingerprint(plan)
  local set = self:GetPulls(dungeonIdx, preset.uid, fingerprint)
  if not set then return out end
  for pullIdx in pairs(set) do
    if type(pullIdx) == "number" and pullIdx >= 1 and pullIdx <= (plan.count or 0) then
      local cumBefore = pullIdx > 1 and (plan.cum and plan.cum[pullIdx - 1] or 0) or 0
      out[#out + 1] = math.min(1, math.max(0, cumBefore / plan.total))
    end
  end
  table.sort(out)
  return out
end

-- "5, 12" display form of a plan, or nil when nothing is planned.
function LustPlan:PullsString(dungeonIdx, presetUid, fingerprint)
  local set = self:GetPulls(dungeonIdx, presetUid, fingerprint)
  if not set then return nil end
  local parts = {}
  for pullIdx in pairs(set) do parts[#parts + 1] = pullIdx end
  if #parts == 0 then return nil end
  table.sort(parts)
  local s = ""
  for i, v in ipairs(parts) do
    s = s .. (i > 1 and ", " or "") .. tostring(v)
  end
  return s
end
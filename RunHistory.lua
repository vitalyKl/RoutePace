local _, RP = ...

--[[
Run history (development spec, stage 0 / 4.1.1).

Completed and abandoned key runs are recorded in RoutePaceDB.history as
append-only records, keyed by a stable runId so re-saving the same run never
duplicates it. db.run stays the live (recoverable) run state; the history is
the ledger a future combat-log analyzer will consume.

A run is finalized exactly once:
  * CHALLENGE_MODE_COMPLETED -> outcome classified from elapsed / time limit
    (+3 / +2 / +1 / completed without bonus), or "completed" when the timer
    data is missing;
  * the group leaves the instance with an unfinished key run -> "abandoned"
    (Tracker:Refresh records it before dropping the run state).

Records survive /reload (SavedVariables) and the list is trimmed to
settings.historyMax (default 200, oldest entries first). Missing values stay
missing: nothing is derived heuristically (spec 4.2.1).
]]
local RunHistory = {}
RP.RunHistory = RunHistory

local SCHEMA_VERSION = 1

local function now() return GetServerTime and GetServerTime() or time() end

-- Outcome class of a completed key from the finish time as a share of the
-- limit. Thresholds are settings-driven (defaults 60% / 80%: +3 / +2 / +1).
-- Without usable timer data the run is only recorded as "completed".
function RunHistory:Classify(elapsed, limit)
  if not elapsed or elapsed <= 0 or not limit or limit <= 0 then return "completed" end
  local ratio = elapsed / limit
  local t = (RP.settings and RP.settings.bonusThresholds) or { 0.6, 0.8 }
  if ratio <= t[1] then return "+3"
  elseif ratio <= t[2] then return "+2"
  elseif ratio <= 1 then return "+1"
  end
  return "completed"
end

-- Stable unique id: dungeon + start time + per-profile sequence. Stored on the
-- run itself, so a finalized run keeps its id across /reload.
function RunHistory:MakeRunId(run)
  if run.runId then return run.runId end
  local db = RP.db
  if not db then return nil end
  db.runSeq = (db.runSeq or 0) + 1
  run.runId = string.format("%d-%d-%d", run.dungeonIdx or 0, run.startServer or 0, db.runSeq)
  return run.runId
end

-- Append-or-replace by runId: saving the same run twice updates the record
-- instead of creating a duplicate.
local function upsert(db, rec)
  local hist = db.history
  for i = 1, #hist do
    if hist[i].runId == rec.runId then
      hist[i] = rec
      return
    end
  end
  hist[#hist + 1] = rec
end

function RunHistory:Finalize(run, outcome)
  if type(run) ~= "table" then return end
  if run.finalized then return end
  run.finalized = true
  local db = RP.db
  if not db then return end
  if type(db.history) ~= "table" then db.history = {} end

  local Tracker = RP.Tracker
  local rec = {
    schemaVersion = db.schemaVersion or SCHEMA_VERSION,
    runId = self:MakeRunId(run),
    dungeonIdx = run.dungeonIdx,
    mapID = (Tracker and RP.Data) and RP.Data:MapID(run.dungeonIdx) or nil,
    routeUid = run.presetUid,
    routeFingerprint = (Tracker and Tracker.plan and RP.Data) and RP.Data:Fingerprint(Tracker.plan) or nil,
    keyLevel = run.keyLevel,
    timeLimit = run.timeLimit or (Tracker and Tracker:Limit() or nil),
    elapsed = Tracker and Tracker:Elapsed() or nil,
    forcesRequired = Tracker and Tracker.killsTotal or nil,
    forcesGot = Tracker and Tracker.kills or nil,
    endServer = now(),
  }
  if outcome == "abandoned" then
    rec.outcome = "abandoned"
  else
    rec.outcome = self:Classify(rec.elapsed, rec.timeLimit)
  end
  upsert(db, rec)
  self:Trim()
  RP:Fire("RUN_FINALIZED", rec)
end

function RunHistory:Trim()
  local db = RP.db
  local hist = db and db.history
  if not hist then return end
  local max = (RP.settings and RP.settings.historyMax) or 200
  if #hist > max then
    for i = 1, #hist - max do table.remove(hist, 1) end
  end
end

-- Human-readable recent history for /rp history.
function RunHistory:PrintRecent(n)
  local db = RP.db
  local hist = db and db.history or {}
  local L = RP.L
  if #hist == 0 then
    RP:Print(L["No runs in history."])
    return
  end
  n = n or math.min(10, #hist)
  RP:Print(string.format(L["Run history"] .. " (%d)", math.min(n, #hist)))
  for i = math.max(1, #hist - n + 1), #hist do
    local r = hist[i]
    print(string.format("  %d. [%s] map %s  %s / %s  forces %s/%s  %s",
      i, tostring(r.outcome), tostring(r.mapID),
      RP:FormatTime(r.elapsed), RP:FormatTime(r.timeLimit),
      tostring(r.forcesGot), tostring(r.forcesRequired), tostring(r.runId)))
  end
end
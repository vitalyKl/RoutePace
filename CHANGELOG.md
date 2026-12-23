# Changelog

All notable changes to RoutePace are documented in this file. The version
tracked here is the addon version in `RoutePace.toc`.

## [1.0.0] - 2026-12-23

First complete release implementing the development spec, stages 0-5.

### Addon (in-run HUD)

- Kill bar with a linear 0-100% forces axis, pace-coloured fill and a big
  progress marker; boss milestones with real creature portraits, kill-state
  tint and planned-percent labels (back-to-back fights never overlap).
- Plan line: mobs killed % vs plan now %, route deviation, and the
  time-based benchmark pace ("+3 2.1% ahead/behind") against the best tier
  still achievable at the current elapsed time.
- Timer line (elapsed/limit, +2/+3 chest deadlines, over-time badge) and a
  linear finish prediction coloured by margin.
- Run history ledger (spec stage 0): completed and abandoned keys recorded
  in SavedVariables exactly once - stable runId, schema version, forces,
  route fingerprint and +3/+2/+1 outcome; survives `/reload`, capped by
  `settings.historyMax`. Legacy single-run SavedVariables from older client
  builds are migrated transparently.
- Bloodlust plan (spec stage 3): manually mark the pulls where the group
  pops Bloodlust; the bar shows a tick per planned point. Plans are stored
  per dungeon, route and route fingerprint - editing the MDT route retires
  the plan instead of misplacing the markers.
- Benchmark HUD (spec stage 2): slow-tail pace curves with a target-tier
  picker (+3/+2/+1), "within slow-tail range" / above / below wording and
  an explicit "insufficient data (n=..)" state instead of a misleading
  deviation.
- Robustness: stale forces kept (dimmed with "?") when the scenario API is
  unavailable, ambiguous dungeon detection reports "unknown" instead of
  guessing, boss kills confirmed only by exact encounterID/name/alias.
- Settings panel (show/hide, scale, opacity, click-through lock, per-line
  visibility, MDT route picker, Bloodlust plan editor, benchmark target
  tier), minimap button, drag/scale/alpha persistence, test mode outside
  dungeons, ruRU localization.

### Combat-log analyzer (external tool, `analyzer/`)

- `parse` (spec stage 1): normalizes `WoWCombatLog*.txt` segments into
  records - deaths attributed to forces by NPC id from advanced-log GUIDs,
  Bloodlust-family casts, encounter timeline, 12.x log format (explicit
  year, 4-digit fractions, comma payload), dungeon detection from MDT
  preset and MAP_CHANGE zone hints, incremental reads that hold back the
  incomplete tail of a live file, rotation/truncation handling, and
  idempotent re-processing (records upserted by segment hash).
- Run matching against the addon's SavedVariables history by time window
  and boss evidence; equally good candidates go to an explicit review
  instead of being auto-merged.
- Benchmark builder (spec stage 2): per dungeon and outcome tier, the
  slow-tail (configurable percentile, default P10) force share at each
  checkpoint second, made monotonic, with per-curve sample stats; records
  that are unmatched, limitless, forceless or truncated are skipped.
- `lust-review` (spec stage 4): reconciles stored Bloodlust plans with
  logged casts after the run - informational only, keyed by the run's route
  fingerprint; the population section stays empty by product decision
  (local logs say nothing about typical usage).
- `wcl-fetch` (spec stage 5): optional Warcraft Logs provider - OAuth 2.0
  client credentials (secrets from environment or a gitignored file, never
  from the repository), the official keystone report fields with tolerant
  handling of schema differences, per-report disk cache with TTL, bounded
  retries honouring `Retry-After`, provenance-tagged output kept separate
  from local samples, and no player names stored.

### Development tooling (`tools/`)

- `check_lua.js` (Lua 5.1 syntax check), `smoke.js` (headless run of the
  whole addon on a real Lua VM against WoW API stubs, in .toc order, with
  layout and lifecycle assertions), `regen_season.js` (season snapshot from
  MDT static data), `build_benchmark.js` (BenchmarkData.lua generation),
  `png2tga.js` / `verify_tga2.js` (texture pipeline).
- The release build contains only the files listed in `RoutePace.toc`; all
  development tools live outside the addon load path.

### Documented decisions

- Bloodlust is planned from routes, never derived from local logs
  (2026-12-23): every group has its own route and composition; population
  statistics, if ever wanted, come from aggregating many runs (e.g. the
  Warcraft Logs provider), not from a handful of local combat logs.
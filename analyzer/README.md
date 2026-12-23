# RoutePace combat-log analyzer (external, Node.js)

Stage 1 of the development spec: turns raw `WoWCombatLog*.txt` segments into
normalized run records that the in-game addon may never produce itself
(the Midnight API forbids reading files or the combat log from inside the
addon). Everything here runs on your PC, outside the game.

## What it does

1. Reads combat log files (single file or a directory of `WoWCombatLog*.txt`),
   tolerating rotation, truncation and half-written trailing lines.
2. Extracts timestamped events: creature deaths (attributed to dungeon
   enemies by name from `SeasonData.lua`), Bloodlust-family casts and
   `ENCOUNTER_START/END` boss evidence.
3. Matches segments against the RoutePace run history stored in SavedVariables
   (`RoutePace.lua`), using time overlap plus boss evidence. Equal-scoring
   candidates are never auto-merged: they go to a manual review queue.
   SavedVariables may use the current `history` schema or the legacy
   single-run `run` schema written by older client builds; the legacy run is
   matched too, but carries no outcome and is skipped by the benchmark
   builder.
4. Segments that match no run still get a dungeon context from MAP_CHANGE
   zone hints cross-referenced with the SeasonData zones; such detections are
   flagged for verification in the record's quality warnings.
5. Writes idempotent JSON records (keyed by a content hash of the source
   segment), an index and a quality report.

## Usage

```
node src/cli.js parse --logs <file|dir> [options]
```

| option | meaning |
| --- | --- |
| `--out <dir>` | output directory (default `analyzer/out`) |
| `--season <path>` | SeasonData.lua (default `../SeasonData.lua`) |
| `--savedvars <path>` | RoutePace SavedVariables with the run history |
| `--tz <offset>` | log timezone, e.g. `+03:00`, `+0300`, `180` (default: system, with a warning) |
| `--reference-date <date>` | `YYYY-MM-DD` for year inference (default: today) |
| `--dungeon <idx>` | force dungeon context (otherwise detected from MAP_CHANGE zone hints when matching is unavailable) |
| `--lust <ids>` | comma-separated lust spell ids (default: Bloodlust/Heroism/Time Warp/Primal Rage/Fury of the Aspects) |
| `--slack-min <n>` | run-window slack in minutes (default 30) |

Output layout:

```
out/
  index.json          hash -> file/run metadata
  report.json         matches, review queue, unknown deaths, quality flags
  records/<hash>.json one normalized segment record (schema in schemas/)
```

Re-running on unchanged logs upserts the same records; nothing is duplicated.

## Design decision: Bloodlust is planned from routes, not from logs

The analyzer records Bloodlust-family casts as raw facts (the `lust` field of
a run record) and counts them in `report.json`. That is observation only:
the addon must never derive a Bloodlust plan from this data. Every group has
its own route and composition, so a handful of local logs cannot say where
Bloodlust "should" be used. The in-game plan (`LustPlan.lua`, spec stage 3)
is therefore set manually by the player, keyed to the exact route fingerprint.
If Lust statistics are ever wanted, the right source is an aggregation over
many runs (e.g. a Warcraft Logs parser), not local combat logs.

## Known limitations (documented, not hidden)

* **Names are localized.** Combat-log death lines carry the client's localized
  enemy names; the season snapshot is enUS. Modern 12.x logs are attributed by
  NPC id instead (see below), so this only affects older logs, where unknown
  names are reported in `report.json` instead of being counted.
* **NPC ids come from GUIDs when available.** Advanced-log creature GUIDs
  embed the NPC id (`Creature-0-4243-2813-99583-236085-...`), the
  locale-independent attribution key. Older logs (hex GUIDs carry no NPC id)
  fall back to names; within one dungeon duplicate names are summed and warned
  about.
* **Timestamps.** 12.x logs carry the year and a 4-digit fraction
  (`12/23/2026 01:34:59.6983`); older logs carry neither
  (`12/20 20:00:01.234`) and the year is inferred relative to
  `--reference-date`, flagged when timestamps end up in the future.
* **Timezone** must be explicit or the system offset is used with a warning;
  historical DST shifts can misalign timestamps.

## Tests

```
npm test        # node --test, no external dependencies
```

Fixtures live in `tests/fixtures/`: a control combat log, a SavedVariables
file and the expected record are asserted end-to-end by the integration test.

## Benchmark curves (stage 2)

The records collected here are the raw material for the addon's pace
benchmarks. `../tools/build_benchmark.js` aggregates them into
`BenchmarkData.lua` (median force share per checkpoint second, per dungeon and
outcome tier +3/+2/+1); the building logic lives in `src/benchmark-builder.js`
and is unit tested. Regenerate the curves after each log-collection session:

```
node ../tools/build_benchmark.js --records out/records --savedvars <RoutePace.lua>
```
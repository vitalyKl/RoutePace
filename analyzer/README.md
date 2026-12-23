# RoutePace combat-log analyzer (external, Node.js)

Stages 1, 2, 4 and 5 of the development spec: turns raw `WoWCombatLog*.txt`
segments into normalized run records that the in-game addon may never produce
itself (the Midnight API forbids reading files or the combat log from inside
the addon), builds the pace benchmarks from them, and reconciles Bloodlust
plans against logged casts, and optionally pulls public Warcraft Logs data. Everything here runs on your PC, outside the game.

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
node src/cli.js lust-review --records <dir> [options]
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

`lust-review` options: `--records <dir>` (required, the analyzer's
`out/records`), `--savedvars <RoutePace.lua>`, `--mdt <MythicDungeonTools.lua>`
(default: next to `--savedvars`), `--season <path>`, `--out <file>`
(default `out/lust-review.json`).

Output layout:

```
out/
  index.json          hash -> file/run metadata
  report.json         matches, review queue, unknown deaths, quality flags
  records/<hash>.json one normalized segment record (schema in schemas/)
```

Re-running on unchanged logs upserts the same records; nothing is duplicated.

## Warcraft Logs provider (stage 5, optional)

`wcl-fetch` pulls public report data from the Warcraft Logs API to extend
the benchmark sample beyond your own local logs. It is entirely optional -
the analyzer and the benchmark builder work without it.

```
node src/cli.js wcl-fetch --code <report code> [--code <code>...] [--out <dir>] [--force]
```

- **OAuth 2.0 client credentials**, per the official API docs: credentials
  come from `WCL_CLIENT_ID`/`WCL_CLIENT_SECRET` or a gitignored
  `analyzer/wcl-credentials.json` (`--credentials <file>` to point elsewhere).
  Secrets are never stored in the repository and never sent anywhere except
  the token endpoint as HTTP basic auth.
- **Spec fields**: `keystoneBonus`, `keystoneTime`, `countReached`,
  `countRequired`, `dungeonPulls` are requested by default. If the live
  schema rejects a field it is dropped and the query retried; the fields
  that were actually available are recorded per report.
- **Caching**: one JSON file per report code under `out/wcl-cache` with a
  24 h TTL, so unchanged reports are not re-downloaded (`--force` to
  bypass). 429 responses honour `Retry-After` with bounded retries, and
  requests are spaced by a minimum interval.
- **Provenance**: every normalized record is tagged `source:
  "warcraftlogs"` and written to its own directory (`out/wcl` by default) -
  local and external samples are never mixed without an explicit, separate
  merge. No player or character names are stored (spec 3.3: anonymized
  aggregates for the benchmark layer).
- **Tier derivation**: `keystoneBonus` is the primary category signal when
  present (spec 4.4); without it the tier stays unknown until a time-limit
  check is available. Local runs keep deriving the tier from
  `completionTime / timeLimit`.

## Design decision: Bloodlust is planned from routes, not from logs

The analyzer records Bloodlust-family casts as raw facts (the `lust` field of
a run record) and counts them in `report.json`. That is observation only:
the addon must never derive a Bloodlust plan from this data. Every group has
its own route and composition, so a handful of local logs cannot say where
Bloodlust "should" be used. The in-game plan (`LustPlan.lua`, spec stage 3)
is therefore set manually by the player, keyed to the exact route fingerprint.
If Lust statistics are ever wanted, the right source is an aggregation over
many runs (e.g. a Warcraft Logs parser), not local combat logs.

## Bloodlust review (stage 4, local part)

`lust-review` reconciles the plans stored in RoutePace SavedVariables with
the casts recorded by `parse` - after the run, never during it, and always
informational (nothing is ever written back to a route or a plan):

```
node src/cli.js lust-review --records out/records --savedvars <RoutePace.lua>
```

For every matched run it reports: the stored plan (looked up by the route
fingerprint recorded with the run; a changed fingerprint is flagged, a legacy
run without one falls back to a single stored plan with a note), each cast
mapped onto a route pull through the recorded force timeline, per-pull
coverage (was lust used where planned, and how far into the pull did it
land - a descriptive timing comparison, no causality is claimed), and casts
that were not planned. Segments with casts but no matched run are listed
separately so nothing is silently dropped.

The route plan is rebuilt from the MDT preset (`MythicDungeonTools.lua`) and
SeasonData by `src/route-plan.js`, a JavaScript mirror of the addon's
`Data:Plan`/`Data:Fingerprint` - the fingerprint must stay byte-identical to
the addon's, or stored plans would never match. The report's `population`
section stays empty by design (see the decision above); `localTally` is an
informational count over this account's own runs only and is not a
recommendation source.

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
`BenchmarkData.lua`: per dungeon and outcome tier +3/+2/+1, the slow-tail
force share at each checkpoint second (default P10, configurable via
`--tail`), made monotonic, plus per-curve sample stats (`--min-samples`,
default 3 - curves below the minimum are flagged `insufficient` in the
snapshot and shown as such in the addon instead of a deviation). The
building logic lives in `src/benchmark-builder.js` and is unit tested; the
snapshot also records season, generation date and the aggregation
parameters. Regenerate the curves after each log-collection session:

```
node ../tools/build_benchmark.js --records out/records --savedvars <RoutePace.lua>
```
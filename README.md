# RoutePace

In-run Mythic+ HUD for World of Warcraft (retail): how many percent of the
dungeon's enemy forces you have killed, whether you are ahead of or behind
the route, the key timer and a linear finish prediction — all drawn on one
movable frame during the run.

Route data is read from [MythicDungeonTools](https://www.curseforge.com/wow/addons/mythic-dungeon-tools)
presets if MDT is installed (`## OptionalDeps`); everything else (kill
progress, boss kills, key timer) uses Blizzard's built-in APIs only, so the
addon works standalone as well.

## Features

- **Kill bar** with a linear 0–100% axis: fill coloured by pace state
  (ahead / on plan / behind), a big progress marker and dark backplate.
- **Boss milestones** on the bar: real creature portraits
  (`CreatureDisplayInfoID` from the season snapshot), kill-state tint
  (green = killed, amber = current pull, grey = upcoming) and the planned
  percent under each icon. Back-to-back fights never overlap: icons are
  pushed apart by one ring width while keeping their true percent labels.
- **Plan line**: mobs killed % | plan now % | route deviation ("over plan /
  under plan / on plan") or "after this pull", plus the benchmark pace
  ("+3 2.1% ahead / behind") against the generated +3/+2/+1 curves for the
  best tier still achievable. The route deviation is a route metric;
  ahead/behind wording belongs to the time-based benchmark.
- **Timer line**: elapsed / limit, +2/+3 chest deadlines, over-time badge.
- **Prediction line**: linear finish estimate, coloured by margin.
- **Run history** (`/rp history`): completed and abandoned key runs are
  recorded in SavedVariables exactly once (stable `runId`, schema version,
  forces, route fingerprint, +3/+2/+1 outcome from the finish time). The
  ledger survives `/reload` and is capped by `settings.historyMax`.
- **Robust tracking**: when the scenario API is unavailable or a value is
  secret, the last confirmed forces are kept and shown dimmed with "?"
  instead of resetting to 0; ambiguous dungeon detection (shared zones with
  no tiebreaker) reports "unknown" instead of guessing; boss kills are only
  confirmed by exact encounterID, exact normalized name or the explicit
  alias table — never by substring.
- **Bloodlust plan**: mark the pulls where the group pops Bloodlust in the
  settings panel; the bar shows a tick at each planned point (forces before
  the pull over the route total). Plans are stored per dungeon, route and
  route fingerprint — editing the MDT route retires the plan instead of
  misplacing the markers.
- **Settings panel** (right-click the HUD, `/rp config` or the minimap
  button's right click): show/hide, scale, opacity, click-through lock,
  per-line visibility, MDT route picker, Bloodlust plan editor, position
  reset.
- Drag the HUD with the left button; position is saved per account.
- Test mode outside dungeons renders a sample +15 run so the layout can be
  checked anywhere; inside an instance it never shows the sample.
- ruRU localization; the translation framework accepts any locale.

## Commands

| Command | Action |
| --- | --- |
| `/rp` | toggle the HUD |
| `/rp config` | open settings |
| `/rp next` / `/rp prev` | manual pull correction |
| `/rp reset` | reset live progress |
| `/rp routes` / `/rp route <n>` | list / pick the MDT route |
| `/rp lock` / `/rp unlock` | click-through lock |
| `/rp scale <0.5..2>` | HUD scale |
| `/rp status` | print live tracking state |
| `/rp history` | list recently finalized key runs |

## Layout

```
RoutePace.toc        load order
CHANGELOG.md         notable changes per version
Core.lua             namespace, event bus, saved variables, slash commands
Locales.lua          ruRU strings + locale framework
Data.lua             season snapshot + MDT preset/plan access, dungeon detect
RunHistory.lua       finalized key runs ledger (runId, outcome, schema)
LustPlan.lua         Bloodlust plan storage and marker positions (stage 3)
Tracker.lua          live progress: scenario forces, boss kills, timer, prediction
SeasonData.lua       generated season snapshot (see tools/regen_season.js)
BenchmarkData.lua    generated pace curves +3/+2/+1 (see tools/build_benchmark.js)
Minimap.lua          minimap button
HUD/HUD.lua          HUD coordinator: frame, refresh orchestration, test mode
HUD/Bar.lua          bar quad: backplate, fill, marker, end ticks
HUD/BossMarkers.lua  boss portraits / rings / percent labels
HUD/Text.lua         header and the three text rows
HUD/Position.lua     dragging, saved position, scale, alpha, lock
HUD/Settings.lua     settings panel
textures/            shipped .tga (POT-padded) + source .png
tools/               dev scripts (node), see below
analyzer/            external combat-log analyzer (node), see analyzer/README.md
```

## Development tools (`tools/`, requires node)

```
npm install            # luaparse + fengari

node tools/check_lua.js [addonDir]     # Lua 5.1 syntax check of every file
node tools/smoke.js [addonDir]         # headless run of the whole addon on a
                                       # real Lua VM against WoW API stubs,
                                       # in .toc order: layout assertions plus
                                       # robustness/lifecycle scenarios (stale
                                       # forces, ambiguous dungeon, boss
                                       # matching, route history, /reload)
node tools/regen_season.js [MDT_DIR] [SEASON_FILE]
                                       # regenerate SeasonData.lua from MDT's
                                       # static data (once per M+ season);
                                       # manual "clones" overrides are kept
node tools/build_benchmark.js --records <analyzer/out/records> \
    --savedvars <RoutePace.lua>        # build BenchmarkData.lua pace curves
                                       # (slow-tail P10 +3/+2/+1, monotonic,
                                       # with sample stats) from analyzer
                                       # records and the run history; run
                                       # after collecting combat logs
node tools/png2tga.js <in.png> <out.tga> <contentW> <contentH>
node tools/verify_tga2.js <tgaDir> <pngDir>
```

## Combat-log analyzer (`analyzer/`, requires node)

The addon itself may not read files or the combat log in-game (Midnight
restrictions), so run normalization lives in a separate external tool:

```
cd analyzer
npm test                                              # unit + integration tests
node src/cli.js parse --logs <WoWCombatLog*.txt|dir> \
    --savedvars <path>\RoutePace.lua --tz +03:00
```

It matches log segments against the addon's run history, attributes enemy
deaths to forces using SeasonData.lua, and writes normalized JSON records.
Collected records feed `tools/build_benchmark.js` (stage 2), which generates
the slow-tail (+3/+2/+1) pace curves with sample stats the HUD shows as
"ahead/behind" during a key. `node src/cli.js lust-review` (stage 4)
reconciles the stored Bloodlust plans against the logged casts - purely
informational. `node src/cli.js wcl-fetch` (stage 5) optionally pulls public
Warcraft Logs reports to extend the sample (OAuth credentials required,
separate provenance-tagged output). Details and known limitations:
[analyzer/README.md](analyzer/README.md).

Texture notes: WoW only loads power-of-two custom textures, so every canvas
is padded with transparent pixels to the next POT size and the content stays
anchored top-left; UV rects in the HUD code are the content's share of the
padded canvas.

## License

GPL-2.0 — see [LICENSE](LICENSE).
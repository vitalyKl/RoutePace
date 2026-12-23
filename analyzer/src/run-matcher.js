'use strict';
const { dungeonBosses, normalizeName } = require('./npc-map');

// Matches parsed combat-log segments against RoutePace run history
// (spec 4.2.4).
//
// Evidence, combined with fixed deterministic weights:
//   * time overlap of the segment with the run window (startServer..endServer
//     from SavedVariables, plus slack for zone chatter);
//   * boss evidence: how many of the run's dungeon bosses appear as
//     ENCOUNTER_END events in the segment.
//
// Ambiguity is never resolved by guessing: when the best two candidates tie,
// both go to the manual review queue instead of being merged.

const BOSS_WEIGHT = 0.6;
const TIME_WEIGHT = 0.4;
const MIN_SCORE = 0.4;       // below this a pairing is not a match
const TIE_EPS = 1e-9;
const DEFAULT_SLACK_MS = 30 * 60 * 1000; // runs may start/end outside the log

function runWindow(run, slackMs) {
  const start = run.startServer != null ? run.startServer * 1000 - slackMs : null;
  const end = run.endServer != null ? run.endServer * 1000 + slackMs : null;
  return { start, end };
}

function overlapMs(segStart, segEnd, runStart, runEnd) {
  const a = Math.max(segStart, runStart);
  const b = Math.min(segEnd, runEnd);
  return Math.max(0, b - a);
}

// Scores one (run, segment) pair. Returns { score, bossScore, timeScore, reasons }.
function scorePair(run, segment, npcMap, opts = {}) {
  const slack = opts.slackMs != null ? opts.slackMs : DEFAULT_SLACK_MS;
  const reasons = [];
  const win = runWindow(run, slack);
  let timeScore = 0;
  if (segment.firstEpoch != null && segment.lastEpoch != null && win.start != null && win.end != null) {
    const ov = overlapMs(segment.firstEpoch, segment.lastEpoch, win.start, win.end);
    const span = Math.max(1, Math.min(segment.lastEpoch - segment.firstEpoch, win.end - win.start));
    timeScore = Math.min(1, ov / span);
    if (ov > 0) reasons.push(`time overlap ${(ov / 60000).toFixed(1)} min`);
  }
  let bossScore = 0;
  const bosses = dungeonBosses(npcMap, run.dungeonIdx);
  if (bosses.length > 0) {
    const segNames = new Set(
      segment.encounters.filter(e => e.phase === 'end').map(e => normalizeName(e.name)));
    const segIds = new Set(segment.encounters.filter(e => e.phase === 'end').map(e => e.encounterId));
    let matched = 0;
    for (const b of bosses) {
      if ((b.encounterID && segIds.has(b.encounterID)) || segNames.has(normalizeName(b.name))) matched++;
    }
    bossScore = matched / bosses.length;
    if (matched > 0) reasons.push(`${matched}/${bosses.length} dungeon bosses in ENCOUNTER_END`);
  } else {
    reasons.push('no boss data for the dungeon - time evidence only');
  }
  const score = BOSS_WEIGHT * bossScore + TIME_WEIGHT * timeScore;
  return { score, bossScore, timeScore, reasons };
}

// runs: history records (or db.run-like objects with startServer/endServer);
// segments: parsed log segments with firstEpoch/lastEpoch/encounters.
// Returns { matches, review, unmatchedRuns, unmatchedSegments }.
function matchRuns(runs, segments, npcMap, opts = {}) {
  const matches = [];
  const review = [];
  const unmatchedRuns = [];
  const usedSegments = new Set();

  for (const run of runs) {
    const scored = [];
    for (let si = 0; si < segments.length; si++) {
      const seg = segments[si];
      const s = scorePair(run, seg, npcMap, opts);
      if (s.score >= MIN_SCORE) scored.push({ si, seg, ...s });
    }
    if (scored.length === 0) {
      unmatchedRuns.push({ run, why: 'no segment with sufficient evidence' });
      continue;
    }
    scored.sort((a, b) => b.score - a.score || a.si - b.si);
    const best = scored[0];
    const tied = scored.filter(x => Math.abs(x.score - best.score) < TIE_EPS && x.si !== best.si);
    if (tied.length > 0) {
      // Several equally good candidates: queue for manual confirmation.
      review.push({
        run,
        candidates: [best, ...tied].map(x => ({ segment: x.seg.id, score: x.score, reasons: x.reasons })),
        why: 'multiple segments with equal evidence',
      });
      continue;
    }
    matches.push({ run, segment: best.seg, score: best.score, reasons: best.reasons });
    usedSegments.add(best.si);
  }

  const unmatchedSegments = [];
  segments.forEach((seg, si) => {
    if (!usedSegments.has(si)) unmatchedSegments.push({ segment: seg.id, why: 'no run matched' });
  });
  return { matches, review, unmatchedRuns, unmatchedSegments };
}

module.exports = { matchRuns, scorePair, runWindow, MIN_SCORE, BOSS_WEIGHT, TIME_WEIGHT, DEFAULT_SLACK_MS };
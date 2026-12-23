'use strict';

// Combat log line parser (spec 4.2.2).
//
// Two timestamp forms occur in the wild and both are accepted:
//   12/23/2026 01:34:59.6983  UNIT_DIED ...   (12.x client: year, 4-digit fraction)
//   12/20 20:00:01.234  UNIT_DIED ...         (older logs / fixtures: no year)
// Fields after the event name are separated by whitespace; double-quoted
// strings may contain spaces. When the year is absent it is inferred from a
// reference date (see inferYear). Local wall-clock time is converted to UTC
// with an explicit timezone offset - the caller must provide it (spec 4.2.4).

const LINE_RE = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2}):(\d{2})\.(\d{3,4})\s+(.+)$/;

// Default Bloodlust-family spell ids (Heroism is the ally-side equivalent).
// Configurable via --lust; extend per season if new lust spells appear.
const DEFAULT_LUST_SPELLS = {
  2825: 'Bloodlust',
  32182: 'Heroism',
  90355: 'Time Warp',
  264689: 'Primal Rage',
  390386: 'Fury of the Aspects',
};

// A timestamp more than this many days ahead of the reference date belongs to
// the previous year (logs span at most one season).
const YEAR_SLACK_DAYS = 200;

function inferYear(month, day, ref) {
  const refMs = ref.getTime();
  const thisYear = ref.getUTCFullYear();
  const cand = Date.UTC(thisYear, month - 1, day);
  // If the timestamp is far in the future relative to the reference, the log
  // is from the previous year (e.g. a December log parsed in January).
  const ahead = (cand - refMs) / 86400000;
  return ahead > YEAR_SLACK_DAYS ? thisYear - 1 : thisYear;
}

// Wall-clock parts + tz offset (minutes east of UTC) -> epoch milliseconds.
function wallToEpoch(parts, tzOffsetMinutes) {
  const utc = Date.UTC(parts.year, parts.month - 1, parts.day,
    parts.hour, parts.min, parts.sec, parts.ms);
  return utc - tzOffsetMinutes * 60000;
}

// Quote-aware tokenizer: whitespace AND commas separate arguments (the 12.x
// log is comma-separated; older logs and fixtures use whitespace); double-
// quoted strings keep their inner spaces and commas. Returns [{ raw, quoted,
// number }].
function tokenize(payload) {
  const args = [];
  let i = 0;
  const n = payload.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(payload[i])) i++;
    if (i >= n) break;
    if (payload[i] === '"') {
      i++;
      let out = '';
      while (i < n && payload[i] !== '"') {
        if (payload[i] === '\\' && i + 1 < n) { out += payload[i + 1]; i += 2; }
        else { out += payload[i]; i++; }
      }
      i++; // closing quote
      args.push({ raw: out, quoted: true, number: null });
    } else {
      let start = i;
      while (i < n && !/[\s,]/.test(payload[i])) i++;
      const raw = payload.slice(start, i);
      const num = /^-?\d+$/.test(raw) ? Number(raw) : null;
      args.push({ raw, quoted: false, number: num });
    }
  }
  return args;
}

// GUID field shapes seen in the wild:
//   0xF1300000000000A1                          hex GUID (older logs)
//   0000000000000000                            decimal GUID (advanced log)
//   Creature-0-4243-2813-99583-73967-00002AFB42 string GUID (advanced log)
// Flags (0x80000000, 0x511, 0x1111) and spell/damage values are far shorter
// and never match.
const GUID_RE = /^(?:0[xX][0-9a-fA-F]{12,}|\d{10,}|(?:Creature|Player|Pet|Vehicle|Owner|Guardian|Character)-\d)/;

// GUID kinds: only creatures can be dungeon enemies (spec 4.2.2).
function guidKind(guid) {
  const g = String(guid || '');
  if (/^Creature-\d/i.test(g)) return 'creature';
  if (/^Player-\d/i.test(g)) return 'player';
  if (/^(Pet|Owner|Guardian)-\d/i.test(g)) return 'pet';
  const l = g.toLowerCase();
  if (/^0xf13/.test(l)) return 'creature';
  if (/^0xf14/.test(l)) return 'player';
  if (/^0xf1[5-9]/.test(l)) return 'pet';
  return 'other';
}

function parseLine(line) {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  const frac = m[7];
  return {
    month: +m[1], day: +m[2],
    year: m[3] ? +m[3] : null,
    hour: +m[4], min: +m[5], sec: +m[6],
    // 4-digit fractions are tenths of a millisecond; round to whole ms.
    ms: frac.length === 3 ? +frac : Math.round(+frac / 10),
    rest: m[8],
  };
}

class CombatLogParser {
  // opts: { tzOffsetMinutes, referenceDate, lustSpellIds }
  constructor(opts = {}) {
    this.tzOffsetMinutes = opts.tzOffsetMinutes != null ? opts.tzOffsetMinutes : -new Date().getTimezoneOffset();
    this.referenceDate = opts.referenceDate || new Date();
    this.lustSpellIds = opts.lustSpellIds || DEFAULT_LUST_SPELLS;
    this.stats = { lines: 0, unparsed: 0, byEvent: {} };
  }

  // Parses an array of raw lines into timestamped events.
  // Returns { events: [...], firstEpoch, lastEpoch }.
  parseLines(lines) {
    const events = [];
    let firstEpoch = null, lastEpoch = null;
    for (const line of lines) {
      this.stats.lines++;
      const pl = parseLine(line);
      if (!pl) {
        // Header/footer lines of the file live here; they carry no events.
        this.stats.unparsed++;
        continue;
      }
      // A year in the line is authoritative; only infer it for older logs.
      const year = pl.year != null ? pl.year : inferYear(pl.month, pl.day, this.referenceDate);
      const epoch = wallToEpoch({ ...pl, year }, this.tzOffsetMinutes);
      if (firstEpoch === null) firstEpoch = epoch;
      lastEpoch = epoch;
      // The event name is a run of letters/underscores; the payload follows a
      // comma (12.x log) or whitespace (older logs).
      const em = /^([A-Za-z_]+)[,\s]/.exec(pl.rest);
      const event = em ? em[1] : pl.rest;
      const payload = em ? pl.rest.slice(em[0].length) : '';
      this.stats.byEvent[event] = (this.stats.byEvent[event] || 0) + 1;
      const ev = this.extract(event, payload, epoch, pl);
      if (ev) events.push(ev);
    }
    return { events, firstEpoch, lastEpoch };
  }

  extract(event, payload, epoch, pl) {
    const args = payload === '' ? [] : tokenize(payload);
    const base = { event, epoch, t: { h: pl.hour, m: pl.min, s: pl.sec, ms: pl.ms } };

    if (event === 'UNIT_DIED') {
      // The dead unit is the LAST GUID-like field; its name is the first
      // quoted field after it. The source GUID (all-zero for environmental
      // deaths, or a real attacker) comes first and must not be mistaken for
      // the victim. The GUID decides the unit type; only creature GUIDs can
      // be dungeon enemies (spec 4.2.2).
      let destIdx = -1;
      for (let k = args.length - 1; k >= 0; k--) {
        if (!args[k].quoted && GUID_RE.test(args[k].raw)) { destIdx = k; break; }
      }
      if (destIdx < 0) {
        return { ...base, type: 'death', kind: 'other', guid: null, name: null, npcId: null };
      }
      const guid = args[destIdx].raw;
      const kind = guidKind(guid);
      let name = null;
      for (let k = destIdx + 1; k < args.length; k++) {
        if (args[k].quoted) { name = args[k].raw; break; }
      }
      // Advanced-log creature GUIDs embed the NPC id:
      //   Creature-0-4243-2813-99583-236085-00012AFB2B
      //                                   ^ NPC id: second-to-last segment,
      //                                   the last one is the spawn serial.
      // This is the locale-independent attribution key; the name is a
      // fallback for older logs (hex GUIDs carry no NPC id).
      let npcId = null;
      if (/^Creature-/i.test(guid)) {
        const parts = guid.split('-');
        if (parts.length >= 6 && /^\d+$/.test(parts[parts.length - 2])) {
          npcId = Number(parts[parts.length - 2]);
        }
      }
      return { ...base, type: 'death', kind, guid, name, npcId };
    }

    if (event === 'SPELL_CAST_SUCCESS') {
      // The spell id is the reliable key. Aura/active-suffered echoes of the
      // same spell are deliberately ignored so one cast counts exactly once.
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a.number != null && this.lustSpellIds[a.number] != null) {
          // Source = first GUID-like field; its name = first quoted after it.
          let srcIdx = -1;
          for (let j = 0; j < args.length; j++) {
            if (!args[j].quoted && GUID_RE.test(args[j].raw)) { srcIdx = j; break; }
          }
          let srcName = null;
          if (srcIdx >= 0) {
            for (let j = srcIdx + 1; j < args.length; j++) {
              if (args[j].quoted) { srcName = args[j].raw; break; }
            }
          }
          return {
            ...base, type: 'lust', spellId: a.number,
            // Canonical English name from the table, not the log's locale.
            spellName: this.lustSpellIds[a.number],
            sourceGuid: srcIdx >= 0 ? args[srcIdx].raw : null,
            sourceName: srcName,
          };
        }
      }
      return null;
    }

    if (event === 'ENCOUNTER_START' || event === 'ENCOUNTER_END') {
      const num = args.find(a => a.number != null);
      const quoted = args.find(a => a.quoted);
      if (!num && !quoted) return null;
      return {
        ...base,
        type: 'encounter',
        phase: event === 'ENCOUNTER_START' ? 'start' : 'end',
        encounterId: num ? num.number : null,
        name: quoted ? quoted.raw : null,
      };
    }

    if (event === 'MAP_CHANGE') {
      // MAP_CHANGE,<zoneId>,"<zoneName>",x,y,z,facing. The first field is a
      // zone id; matching a segment's zone hints against SeasonData zones is
      // how the dungeon a log was played in is identified (locale-free).
      const first = args.length > 0 ? args[0] : null;
      if (!first || first.number == null) return null;
      return { ...base, type: 'zone', zoneId: first.number };
    }

    return null;
  }
}

module.exports = {
  CombatLogParser, parseLine, tokenize, guidKind, inferYear, wallToEpoch,
  DEFAULT_LUST_SPELLS, YEAR_SLACK_DAYS,
};
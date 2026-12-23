'use strict';

// Combat log line parser (spec 4.2.2).
//
// A line looks like:
//   12/20 20:00:01.234  UNIT_DIED  0xF13000000000AB  "Rift Warden"  ...
// Fields after the event name are separated by whitespace; double-quoted
// strings may contain spaces. The log carries no year: it is inferred from a
// reference date (see inferYear). Local wall-clock time is converted to UTC
// with an explicit timezone offset - the caller must provide it (spec 4.2.4).

const LINE_RE = /^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\.(\d{3})\s+(.+)$/;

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

// Quote-aware tokenizer: whitespace separates arguments, double-quoted
// strings keep their inner spaces. Returns [{ raw, quoted, number }].
function tokenize(payload) {
  const args = [];
  let i = 0;
  const n = payload.length;
  while (i < n) {
    while (i < n && /\s/.test(payload[i])) i++;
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
      while (i < n && !/\s/.test(payload[i])) i++;
      const raw = payload.slice(start, i);
      const num = /^-?\d+$/.test(raw) ? Number(raw) : null;
      args.push({ raw, quoted: false, number: num });
    }
  }
  return args;
}

// GUID kinds by prefix: creatures 0xF13, players 0xF14, pets/other 0xF15+.
// UNIT_DIED on anything but a creature is never dungeon progress.
function guidKind(guid) {
  const g = String(guid || '').toLowerCase();
  if (!/^0xf1[345]/.test(g)) return 'other';
  if (g.startsWith('0xf13')) return 'creature';
  if (g.startsWith('0xf14')) return 'player';
  return 'pet';
}

function parseLine(line) {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  return {
    month: +m[1], day: +m[2],
    hour: +m[3], min: +m[4], sec: +m[5], ms: +m[6],
    rest: m[7],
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
      const year = inferYear(pl.month, pl.day, this.referenceDate);
      const epoch = wallToEpoch({ ...pl, year }, this.tzOffsetMinutes);
      if (firstEpoch === null) firstEpoch = epoch;
      lastEpoch = epoch;
      const sp = pl.rest.indexOf(' ');
      const event = sp < 0 ? pl.rest : pl.rest.slice(0, sp);
      const payload = sp < 0 ? '' : pl.rest.slice(sp + 1);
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
      // destGUID + destName. The GUID decides the unit type; only creature
      // GUIDs can be dungeon enemies (spec 4.2.2).
      const guid = args.find(a => /^0[xX][0-9a-fA-F]+$/.test(a.raw));
      const kind = guidKind(guid && guid.raw);
      if (kind !== 'creature') return { ...base, type: 'death', kind, guid: guid && guid.raw, name: null };
      const nameArg = args.find(a => a.quoted);
      return { ...base, type: 'death', kind, guid: guid.raw, name: nameArg ? nameArg.raw : null };
    }

    if (event === 'SPELL_CAST_SUCCESS' || event === 'SPELL_ACTIVE_SUFFERED' ||
        event === 'SPELL_AURA_APPLIED') {
      // Spell id is the reliable key: find it among the numeric arguments,
      // take the following quoted token as the spell name.
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a.number != null && this.lustSpellIds[a.number] != null) {
          const next = args[k + 1];
          const srcGuid = args.find(x => /^0[xX][0-9a-fA-F]+$/.test(x.raw));
          const srcName = srcGuid ? args.slice(args.indexOf(srcGuid) + 1).find(x => x.quoted) : null;
          return {
            ...base, type: 'lust', spellId: a.number,
            spellName: next && next.quoted ? next.raw : this.lustSpellIds[a.number],
            sourceGuid: srcGuid && srcGuid.raw,
            sourceName: srcName ? srcName.raw : null,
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

    return null;
  }
}

module.exports = {
  CombatLogParser, parseLine, tokenize, guidKind, inferYear, wallToEpoch,
  DEFAULT_LUST_SPELLS, YEAR_SLACK_DAYS,
};
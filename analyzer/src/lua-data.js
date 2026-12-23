'use strict';
// Minimal parser for the Lua subset used by SavedVariables files and
// SeasonData.lua: literal tables, strings, numbers, true/false/nil and
// comments. Enough to read addon data without pulling in a full Lua runtime;
// anything it cannot represent (functions, ...) is recorded as a marker or
// rejected loudly - never guessed.
//
// Table shape in JS: positional entries become a real array, named entries
// become properties. A table with only integer keys 1..n becomes an array.

class LuaDataError extends Error {}

function skipTrivia(s, i) {
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s.startsWith('--', i)) {
      if (s.startsWith('--[[', i)) {
        const end = s.indexOf(']]', i + 4);
        if (end < 0) throw new LuaDataError('unterminated long comment at ' + i);
        i = end + 2;
      } else {
        const end = s.indexOf('\n', i);
        i = end < 0 ? s.length : end + 1;
      }
    } else break;
  }
  return i;
}

function parseString(s, i) {
  const quote = s[i];
  i++;
  let out = '';
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const n = s[i + 1];
      if (n === 'n') { out += '\n'; i += 2; }
      else if (n === 'r') { out += '\r'; i += 2; }
      else if (n === 't') { out += '\t'; i += 2; }
      else if (n === 'z') { // Lua skips whitespace after \z
        i += 2; i = skipTrivia(s, i);
      } else if (n >= '0' && n <= '9') {
        const m = s.slice(i).match(/^\\(\d{1,3})/);
        out += String.fromCharCode(parseInt(m[1], 10)); i += m[0].length;
      } else if (n === quote || n === '\\') { out += n; i += 2; }
      else { out += '\\' + n; i += 2; }
    } else if (c === quote) {
      return { value: out, i: i + 1 };
    } else {
      out += c; i++;
    }
  }
  throw new LuaDataError('unterminated string at ' + i);
}

function parseNumber(s, i) {
  const m = s.slice(i).match(/^([-+]?(?:0[xX][0-9a-fA-F]*(?:\.[0-9a-fA-F]*)?(?:[pP][-+]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?))/);
  if (!m) throw new LuaDataError('expected number at ' + i);
  const raw = m[1];
  const value = /^[-+]?0[xX]/.test(raw) ? Number(raw) : parseFloat(raw);
  return { value, i: i + raw.length };
}

function readWord(s, i) {
  const m = s.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
  if (!m) throw new LuaDataError('expected identifier at ' + i);
  return { value: m[0], i: i + m[0].length };
}

// Skips a function body by counting block openers/closers outside strings and
// comments. Realistic SavedVariables never contain functions; this only keeps
// a stray one from corrupting the parse.
function skipFunction(s, i) {
  let depth = 1;
  while (i < s.length && depth > 0) {
    const c = s[i];
    if (c === '"' || c === "'") { i = parseString(s, i).i; continue; }
    if (s.startsWith('--', i)) { i = skipTrivia(s, i); continue; }
    const w = s.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (w) {
      const word = w[0];
      if (word === 'function' || word === 'if' || word === 'for' || word === 'while') depth++;
      else if (word === 'end') depth--;
      // 'do' of a for/while loop is closed by the same 'end'; 'elseif' must
      // not open a new block.
      i += word.length;
      continue;
    }
    i++;
  }
  if (depth !== 0) throw new LuaDataError('unterminated function at ' + i);
  return i;
}

function parseValue(s, i) {
  i = skipTrivia(s, i);
  const c = s[i];
  if (c === '{') return parseTable(s, i);
  if (c === '"' || c === "'") return parseString(s, i);
  if (c === '-' || c === '+' || (c >= '0' && c <= '9') || c === '.') return parseNumber(s, i);
  if (/[A-Za-z_]/.test(c)) {
    const w = readWord(s, i);
    if (w.value === 'true') return { value: true, i: w.i };
    if (w.value === 'false') return { value: false, i: w.i };
    if (w.value === 'nil') return { value: undefined, i: w.i };
    if (w.value === 'function') return { value: { __lua: 'function' }, i: skipFunction(s, w.i) };
    throw new LuaDataError('unexpected identifier "' + w.value + '" at ' + i);
  }
  throw new LuaDataError('unexpected character "' + c + '" at ' + i);
}

function finalizeTable(t) {
  // A table whose keys are exactly the integers 1..n becomes an array.
  const keys = Object.keys(t);
  if (keys.length === 0) return t;
  const ints = keys.map(Number);
  if (ints.every(n => Number.isInteger(n) && n >= 1) &&
      ints.slice().sort((a, b) => a - b).every((n, idx) => n === idx + 1)) {
    const arr = [];
    for (let k = 1; k <= ints.length; k++) arr.push(t[k]);
    return arr;
  }
  return t;
}

function parseTable(s, i) {
  if (s[i] !== '{') throw new LuaDataError('expected { at ' + i);
  i++;
  const t = {};
  const positional = [];
  for (;;) {
    i = skipTrivia(s, i);
    if (s[i] === '}') { i++; break; }
    if (i >= s.length) throw new LuaDataError('unterminated table');
    if (s[i] === ';') { i++; continue; }
    if (s[i] === '[') {
      let j = skipTrivia(s, i + 1);
      let key;
      if (s[j] === '"' || s[j] === "'") {
        const r = parseString(s, j); key = r.value; j = skipTrivia(s, r.i);
      } else {
        const r = parseNumber(s, j); key = r.value; j = skipTrivia(s, r.i);
      }
      if (s[j] !== ']') throw new LuaDataError('expected ] at ' + j);
      j = skipTrivia(s, j + 1);
      if (s[j] !== '=') throw new LuaDataError('expected = at ' + j);
      const val = parseValue(s, j + 1);
      t[key] = val.value;
      i = val.i;
    } else if (/[A-Za-z_]/.test(s[i])) {
      // Bare identifier: a keyword value (true/false/nil/function) when no
      // '=' follows, otherwise a name = value key.
      const start = i;
      const w = readWord(s, i);
      const j = skipTrivia(s, w.i);
      const isKeyword = w.value === 'true' || w.value === 'false'
        || w.value === 'nil' || w.value === 'function';
      if (isKeyword && s[j] !== '=') {
        const val = parseValue(s, i);
        positional.push(val.value);
        i = val.i;
      } else if (s[j] !== '=' || s[j + 1] === '=') {
        throw new LuaDataError('unexpected identifier "' + w.value + '" at ' + start);
      } else {
        const val = parseValue(s, j + 1);
        t[w.value] = val.value;
        i = val.i;
      }
    } else {
      const val = parseValue(s, i);
      positional.push(val.value);
      i = val.i;
    }
    i = skipTrivia(s, i);
    if (s[i] === ',') { i++; continue; }
    if (s[i] === '}') { i++; break; }
    if (i >= s.length) throw new LuaDataError('unterminated table');
  }
  if (positional.length === 0) return { value: finalizeTable(t), i };
  // Mixed table: array with named properties attached (Lua allows both).
  const arr = [];
  for (const v of positional) arr.push(v);
  for (const [k, v] of Object.entries(t)) arr[k] = v;
  return { value: arr, i };
}

// Parses a whole data file as a sequence of assignments:
//   Name = value | Name.field = value | Name["k"] = value | Name[1] = value
//   local ...            (skipped, to end of line)
//   function ... end     (skipped)
// Returns { roots }: one entry per top-level name.
function parseLuaFile(text) {
  const roots = {};
  let i = 0;
  for (;;) {
    i = skipTrivia(text, i);
    if (i >= text.length) break;
    const w = readWord(text, i); // throws on garbage: loud, not silent
    if (w.value === 'local') {
      const end = text.indexOf('\n', w.i);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (w.value === 'function') {
      i = skipFunction(text, w.i);
      continue;
    }
    // Path: name(.field|[key])*
    const parts = [w.value];
    i = w.i;
    for (;;) {
      const j = skipTrivia(text, i);
      if (text[j] === '.') {
        const f = readWord(text, j + 1);
        parts.push(f.value);
        i = f.i;
      } else if (text[j] === '[') {
        const k = skipTrivia(text, j + 1);
        let key;
        if (text[k] === '"' || text[k] === "'") {
          const r = parseString(text, k); key = r.value; i = r.i;
        } else {
          const r = parseNumber(text, k); key = r.value; i = r.i;
        }
        const c = skipTrivia(text, i);
        if (text[c] !== ']') throw new LuaDataError('expected ] at ' + c);
        parts.push(key);
        i = c + 1;
      } else break;
    }
    i = skipTrivia(text, i);
    if (text[i] !== '=') throw new LuaDataError('expected = after "' + parts.join('.') + '" at ' + i);
    const val = parseValue(text, i + 1);
    let cur = roots;
    for (let p = 0; p < parts.length - 1; p++) {
      if (cur[parts[p]] == null || typeof cur[parts[p]] !== 'object') cur[parts[p]] = {};
      cur = cur[parts[p]];
    }
    cur[parts[parts.length - 1]] = val.value;
    i = skipTrivia(text, val.i);
    if (text[i] === ';') i++;
  }
  return { roots };
}

module.exports = { parseLuaFile, parseValue, parseString, parseNumber, LuaDataError };
// Headless smoke test: run the whole addon on fengari (a real Lua 5.1 VM)
// against the WoW API stubs in smoke_stubs.lua, in .toc load order.
// Usage: node smoke.js [addonDir]
const fs = require('fs');
const path = require('path');
const fengari = require('fengari');
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

// tools/ now lives inside the addon folder, so the addon root is just "..".
const dir = process.argv[2] || path.join(__dirname, '..');
const L = lauxlib.luaL_newstate();
if (!L) throw new Error('cannot create Lua state');
lualib.luaL_openlibs(L);

function reader(file) {
  const data = new Uint8Array(fs.readFileSync(file));
  let done = false;
  // fengari's ZIO treats a null return as EOF; undefined would loop forever.
  return () => {
    if (done) return null;
    done = true;
    return data;
  };
}

function safeStr(idx) {
  const s = lua.lua_tostring(L, idx);
  return s ? to_jsstring(s) : ('<status=' + lua.lua_status(L) + '>');
}

// Load and run one chunk. argGlobals: names of globals to push as varargs
// (the addon files expect (addonName, sharedNamespace)).
function runChunk(file, argGlobals) {
  lua.lua_load(L, reader(file), null, to_luastring(file), null);
  if (lua.lua_status(L) !== lua.LUA_OK) {
    throw new Error('compile ' + file + ': ' + safeStr(-1));
  }
  for (const g of argGlobals || []) {
    lua.lua_getglobal(L, to_luastring(g));
  }
  // Use pcall's own return value (see the scenario call below).
  const rc = lua.lua_pcall(L, (argGlobals || []).length, 0, 0);
  if (rc !== lua.LUA_OK) {
    const err = safeStr(-1);
    lua.lua_pop(L, 1);
    throw new Error('run ' + path.basename(file) + ': ' + err);
  }
}

// 1. stubs (define __RP, the WoW API and the __smoke scenario)
runChunk(path.join(__dirname, 'smoke_stubs.lua'));

// sanity: the namespace table exists
lua.lua_getglobal(L, to_luastring('__RP'));
if (!lua.lua_istable(L, -1)) throw new Error('__RP is not a table');
lua.lua_pop(L, 1);

// 2. addon files, in .toc load order
const toc = fs.readFileSync(path.join(dir, 'RoutePace.toc'), 'utf8');
const files = toc.split(/\r?\n/)
  .map(l => l.trim())
  .filter(l => l && !l.startsWith('#'));
for (const f of files) {
  runChunk(path.join(dir, f), ['__ADDON_NAME', '__RP']);
}
console.log('loaded ' + files.length + ' files: ' + files.join(', '));

// 3. run the scenario
lua.lua_getglobal(L, to_luastring('__smoke'));
// Use pcall's own return value: lua_status after a failed pcall is not
// reliable on every fengari build.
const rc = lua.lua_pcall(L, 0, 2, 0);
if (rc !== lua.LUA_OK) {
  const err = safeStr(-1);
  lua.lua_pop(L, 1);
  console.error('SMOKE CRASH: ' + err);
  process.exit(1);
}
const failCount = lua.lua_tonumber(L, -1);
const failMsg = to_jsstring(lua.lua_tostring(L, -2));
lua.lua_pop(L, 2);

if (failCount > 0) {
  console.error('SMOKE FAILURES (' + failCount + '):');
  for (const line of failMsg.split('; ')) console.error('  - ' + line);
  process.exit(1);
}
console.log('SMOKE OK');

// Syntax-check every Lua file of an addon with luaparse.
// Usage: node check_lua.js <addonDir>
const fs = require('fs');
const path = require('path');
const luaparse = require('luaparse');

const dir = process.argv[2];
let fail = 0;
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory() && e.name === 'node_modules') continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.lua')) check(p);
  }
}
function check(file) {
  try {
    luaparse.parse(fs.readFileSync(file, 'utf8'), { luaVersion: '5.1' });
    console.log('OK  ' + path.relative(dir, file));
  } catch (e) {
    fail++;
    console.log('FAIL ' + path.relative(dir, file) + ': ' + e.message);
  }
}
walk(dir);
console.log(fail ? fail + ' FAILURES' : 'all OK');
process.exit(fail ? 1 : 0);
'use strict';
// Stage 5 provider tests: everything runs against an injected mock
// transport, a fake clock and a recorded sleep - no network, no real
// credentials, no real waits.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  WarcraftLogsProvider, FileCache, ProviderError, loadCredentials,
  normalizeReport, deriveTier, retryAfterMs, dropUnknownField,
  parseWclArgs, main,
} = require('../src/warcraftlogs-provider');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Mock transport: a queue of canned responses (or a function). Records
// every call for assertions.
function mockTransport(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = typeof responses === 'function'
      ? responses(url, init, calls.length - 1)
      : responses[Math.min(calls.length - 1, responses.length - 1)];
    const json = r.json !== undefined ? r.json : (r.text != null ? null : {});
    return {
      status: r.status != null ? r.status : 200,
      headers: r.headers || {},
      text: r.text != null ? r.text : JSON.stringify(json),
      json,
    };
  };
  return { fn, calls };
}

const CREDS = { clientId: 'test-id', clientSecret: 'test-secret' };
const TOKEN_OK = { status: 200, json: { access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600 } };
const TOKEN_OK2 = { status: 200, json: { access_token: 'tok-2', token_type: 'Bearer', expires_in: 3600 } };
const REPORT_JSON = {
  data: {
    reportData: {
      report: {
        code: 'abc123',
        keystoneBonus: 2,
        keystoneTime: 1234000,
        countReached: 10,
        countRequired: 10,
        dungeonPulls: [{ id: 1 }, { id: 2 }],
      },
    },
  },
};
// The mock transport expects response wrappers ({ status, json, text }),
// so the GraphQL payload has to be wrapped like this.
const REPORT_RESP = { status: 200, json: REPORT_JSON };

function makeProvider(overrides = {}) {
  let t = 1000000;
  const sleeps = [];
  const opts = {
    credentials: CREDS,
    minRequestIntervalMs: 0,
    clock: () => t,
    sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); },
    cache: null, // no cache unless a test provides one
    ...overrides,
  };
  const provider = new WarcraftLogsProvider(opts);
  return { provider, sleeps, advance: (ms) => { t += ms; }, now: () => t };
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------
test('loadCredentials: env vars win, file fallback, clear error when absent', () => {
  const savedId = process.env.WCL_CLIENT_ID;
  const savedSecret = process.env.WCL_CLIENT_SECRET;
  try {
    process.env.WCL_CLIENT_ID = 'env-id';
    process.env.WCL_CLIENT_SECRET = 'env-secret';
    assert.deepEqual(
      { id: loadCredentials().clientId, origin: loadCredentials().origin },
      { id: 'env-id', origin: 'env' },
    );

    delete process.env.WCL_CLIENT_ID;
    delete process.env.WCL_CLIENT_SECRET;
    const dir = tmpDir('wcl-creds-');
    const file = path.join(dir, 'wcl-credentials.json');
    fs.writeFileSync(file, JSON.stringify({ clientId: 'file-id', clientSecret: 'file-secret' }));
    const fromFile = loadCredentials({ credentialsFile: file });
    assert.equal(fromFile.clientId, 'file-id');
    assert.equal(fromFile.origin, file);

    assert.throws(
      () => loadCredentials({ credentialsFile: path.join(dir, 'missing.json') }),
      (e) => e instanceof ProviderError && /no Warcraft Logs credentials/.test(e.message),
    );
  } finally {
    if (savedId != null) process.env.WCL_CLIENT_ID = savedId; else delete process.env.WCL_CLIENT_ID;
    if (savedSecret != null) process.env.WCL_CLIENT_SECRET = savedSecret; else delete process.env.WCL_CLIENT_SECRET;
  }
});

// ---------------------------------------------------------------------------
// OAuth token flow
// ---------------------------------------------------------------------------
test('token: client credentials POST with basic auth, token reused until expiry', async () => {
  const { provider, advance } = makeProvider();
  // Call order: token, graphql, graphql (token cached), token (expired), graphql.
  const { fn, calls } = mockTransport([TOKEN_OK, REPORT_RESP, REPORT_RESP, TOKEN_OK2, REPORT_RESP]);
  provider.transport = fn;
  provider.graphqlUrl = 'https://wl.test/graphql';
  provider.tokenUrl = 'https://wl.test/token';

  await provider.fetchReport('abc123');
  const tokenCall = calls.find(c => c.url === 'https://wl.test/token');
  assert.ok(tokenCall, 'token endpoint was called');
  const expected = 'Basic ' + Buffer.from('test-id:test-secret').toString('base64');
  assert.equal(tokenCall.init.headers.authorization, expected);
  assert.equal(tokenCall.init.body.get('grant_type'), 'client_credentials');

  // Second fetch: token is cached, only the GraphQL call goes out.
  await provider.fetchReport('abc123', { forceRefresh: true });
  assert.equal(calls.filter(c => c.url === 'https://wl.test/token').length, 1);

  // Past expiry (plus the 5s safety margin): token is requested again.
  advance(3600 * 1000 + 6000);
  await provider.fetchReport('abc123', { forceRefresh: true });
  assert.equal(calls.filter(c => c.url === 'https://wl.test/token').length, 2);
});

test('token: failed token request never leaks the secret', async () => {
  const { provider } = makeProvider();
  provider.transport = mockTransport([{ status: 400, text: 'bad request' }]).fn;
  await assert.rejects(() => provider.getToken(), (e) => {
    assert.ok(e instanceof ProviderError);
    assert.doesNotMatch(e.message, /test-secret/);
    return true;
  });
});

test('query: one silent token refresh on 401, then success', async () => {
  const { provider } = makeProvider();
  const { fn, calls } = mockTransport([
    TOKEN_OK,
    { status: 401, text: 'expired' },
    TOKEN_OK2,
    REPORT_RESP,
  ]);
  provider.transport = fn;
  const json = await provider.query('query { x }', {});
  assert.ok(json.data);
  const graphQl = calls.filter(c => c.url !== 'https://www.warcraftlogs.com/token');
  assert.equal(graphQl[0].init.headers.authorization, 'Bearer tok-1');
  assert.equal(graphQl[1].init.headers.authorization, 'Bearer tok-2');
});

test('query: persistent 429 honours Retry-After and gives up after bounded retries', async () => {
  const { provider, sleeps } = makeProvider();
  const { fn, calls } = mockTransport([TOKEN_OK, { status: 429, headers: { 'retry-after': '2' } }]);
  provider.transport = fn;
  await assert.rejects(() => provider.query('query { x }', {}), /HTTP 429/);
  // initial post + MAX_TOKEN_RETRIES(3) retries
  assert.equal(calls.filter(c => c.url.includes('/api/v2/client')).length, 4);
  assert.deepEqual(sleeps.filter(ms => ms === 2000).length, 3);
});

test('retryAfterMs: seconds, HTTP date and missing header', () => {
  assert.equal(retryAfterMs({ 'retry-after': '3' }, 1100), 3000);
  assert.equal(retryAfterMs({ 'retry-after': 'garbage' }, 1100), 1100);
  assert.equal(retryAfterMs({}, 1100), 1100);
  const future = new Date(Date.now() + 5000).toUTCString();
  const ms = retryAfterMs({ 'retry-after': future }, 1100);
  assert.ok(ms > 0 && ms <= 5000);
});

// ---------------------------------------------------------------------------
// Caching
// ---------------------------------------------------------------------------
test('cache: fresh entry is served without a request; TTL expiry and --force refetch', async () => {
  const dir = tmpDir('wcl-cache-');
  const { provider, advance } = makeProvider({
    cache: new FileCache(dir, 1000),
  });
  const { fn, calls } = mockTransport([TOKEN_OK, REPORT_RESP]);
  provider.transport = fn;

  const first = await provider.fetchReport('abc123');
  assert.equal(first.fromCache, false);
  const afterFirst = calls.length;

  const second = await provider.fetchReport('abc123');
  assert.equal(second.fromCache, true);
  assert.equal(calls.length, afterFirst, 'no new requests while the cache is fresh');
  assert.equal(second.report.keystoneBonus, 2);

  const forced = await provider.fetchReport('abc123', { forceRefresh: true });
  assert.equal(forced.fromCache, false);
  assert.ok(calls.length > afterFirst);

  advance(1500); // past the 1s TTL
  const stale = await provider.fetchReport('abc123');
  assert.equal(stale.fromCache, false);
});

test('FileCache: corrupt entries are treated as misses', () => {
  const dir = tmpDir('wcl-cache-');
  const cache = new FileCache(dir, 1000);
  cache.set('x1', { report: { code: 'x1' } }, 1000);
  fs.writeFileSync(path.join(dir, 'x1.json'), '{ not json', 'utf8');
  assert.equal(cache.get('x1', 1000).entry, null);
});

// ---------------------------------------------------------------------------
// Schema tolerance
// ---------------------------------------------------------------------------
test('unknown GraphQL fields are dropped one by one and recorded', async () => {
  const { provider } = makeProvider();
  const { fn, calls } = mockTransport([
    TOKEN_OK,
    { status: 200, json: { errors: [{ message: 'Cannot query field "countRequired" on type "Report".' }] } },
    {
      status: 200,
      json: {
        data: {
          reportData: {
            report: {
              code: 'abc123',
              keystoneBonus: 3,
              keystoneTime: 900000,
              dungeonPulls: [{ id: 7 }],
            },
          },
        },
      },
    },
  ]);
  provider.transport = fn;
  const raw = await provider.fetchReport('abc123');
  assert.deepEqual(raw.availableFields, ['keystoneBonus', 'keystoneTime', 'countReached', 'dungeonPulls']);
  const secondBody = JSON.parse(calls[2].init.body);
  assert.doesNotMatch(secondBody.query, /countRequired/);
  assert.equal(raw.report.keystoneBonus, 3);
});

test('dropUnknownField: matches common phrasings, null otherwise', () => {
  const fields = [{ name: 'a' }, { name: 'b' }];
  const err = (msg) => ({ graphQLErrors: [{ message: msg }] });
  assert.deepEqual(dropUnknownField(err('Cannot query field "a" on type "X".'), fields), [{ name: 'b' }]);
  assert.deepEqual(dropUnknownField(err('field "b" doesn\'t exist on type "X"'), fields), [{ name: 'a' }]);
  assert.equal(dropUnknownField(err('something else entirely'), fields), null);
  assert.equal(dropUnknownField(new Error('plain'), fields), null);
});

// ---------------------------------------------------------------------------
// Normalization, provenance, tier derivation
// ---------------------------------------------------------------------------
test('deriveTier: keystoneBonus is the primary signal', () => {
  assert.equal(deriveTier({ bonus: 3 }), '+3');
  assert.equal(deriveTier({ bonus: 4 }), '+3');
  assert.equal(deriveTier({ bonus: 2 }), '+2');
  assert.equal(deriveTier({ bonus: 1 }), '+1');
  assert.equal(deriveTier({ bonus: 0 }), null);
  assert.equal(deriveTier({ bonus: null }), null);
  assert.equal(deriveTier({}), null);
  assert.equal(deriveTier(null), null);
});

test('normalizeReport: provenance tag, spec fields, no player names', () => {
  const raw = {
    code: 'abc123',
    availableFields: ['keystoneBonus', 'keystoneTime', 'countReached', 'countRequired', 'dungeonPulls'],
    fetchedAt: 12345,
    fromCache: false,
    report: REPORT_JSON.data.reportData.report,
  };
  const rec = normalizeReport(raw);
  assert.equal(rec.source, 'warcraftlogs');
  assert.equal(rec.schemaVersion, 'wcl-1');
  assert.equal(rec.code, 'abc123');
  assert.equal(rec.url, 'https://www.warcraftlogs.com/reports/abc123');
  assert.deepEqual(rec.keystone, { bonus: 2, time: 1234000, countReached: 10, countRequired: 10 });
  assert.equal(rec.tier, '+2');
  assert.deepEqual(rec.dungeonPulls, [{ id: 1 }, { id: 2 }]);
  assert.equal(rec.fetchedAt, 12345);
  // Anonymized: nothing name-like survives in the normalized record.
  assert.doesNotMatch(JSON.stringify(rec), /name/i);
});

test('normalizeReport: missing fields become null, bare report object accepted', () => {
  const rec = normalizeReport({ code: 'z9', report: { code: 'z9', keystoneBonus: null } });
  assert.equal(rec.source, 'warcraftlogs');
  assert.deepEqual(rec.keystone, { bonus: null, time: null, countReached: null, countRequired: null });
  assert.equal(rec.tier, null);
  assert.deepEqual(rec.dungeonPulls, []);
});

// ---------------------------------------------------------------------------
// CLI plumbing
// ---------------------------------------------------------------------------
test('parseWclArgs: codes required, defaults sane', () => {
  const args = parseWclArgs(['--code', 'abc', '--code', 'def', '--force']);
  assert.deepEqual(args.codes, ['abc', 'def']);
  assert.equal(args.forceRefresh, true);
  assert.match(args.out, /wcl$/);
  assert.throws(() => parseWclArgs([]), /--code/);
  assert.throws(() => parseWclArgs(['--bogus']), /unknown option/);
});

test('main: writes one provenance-tagged file per code into the output dir', async () => {
  const dir = tmpDir('wcl-out-');
  const fakeProvider = {
    async fetchReports(codes) {
      return codes.map(code => normalizeReport({
        code, report: { code, keystoneBonus: 1, keystoneTime: 500 }, fetchedAt: 1,
      }));
    },
  };
  const records = await main(
    { codes: ['aaa', 'bbb'], out: dir },
    { provider: fakeProvider },
  );
  assert.equal(records.length, 2);
  for (const code of ['aaa', 'bbb']) {
    const file = path.join(dir, `wcl-${code}.json`);
    assert.ok(fs.existsSync(file), file + ' exists');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(rec.source, 'warcraftlogs');
    assert.equal(rec.tier, '+1');
  }
});
'use strict';
// Stage 5 (spec 4.6): optional Warcraft Logs provider for the analyzer.
//
//   node analyzer/src/cli.js wcl-fetch --code <code> [--code <code>...]
//        [--out <dir>] [--cache-dir <dir>] [--force] [--credentials <file>]
//
// Extends the benchmark sample beyond the user's own local logs. Design
// points required by the spec:
//
//   * OAuth 2.0 client credentials (per the official API docs: POST the
//     token URI with grant_type=client_credentials as multipart form data
//     plus HTTP basic auth). Secrets come from the environment
//     (WCL_CLIENT_ID / WCL_CLIENT_SECRET) or a gitignored credentials file
//     - never from the repository, never into the addon.
//   * Only the fields the chosen access level allows are requested; the
//     default selection covers the spec's official report fields
//     (keystoneBonus, keystoneTime, countReached, countRequired,
//     dungeonPulls). If the live schema rejects a field, that field is
//     dropped and the query retried, and what was actually available is
//     recorded per report.
//   * Results are cached to disk per report code with a TTL, so unchanged
//     reports are not re-downloaded; 429 responses honour Retry-After with
//     bounded retries, and requests are spaced by a minimum interval.
//   * Every normalized record is tagged source:'warcraftlogs' and written
//     to its own directory - local and external samples are never mixed
//     without an explicit, separate merge. No player or character names are
//     stored (spec 3.3: anonymized aggregates for the benchmark layer).
//
// The provider is optional: the analyzer and the benchmark builder keep
// working without it.

const fs = require('fs');
const path = require('path');

const DEFAULT_GRAPHQL_URL = 'https://www.warcraftlogs.com/api/v2/client';
// The token URI is issued with the application registration; this is the
// documented endpoint for the client credentials flow. Override with
// opts.tokenUrl if the registration says otherwise.
const DEFAULT_TOKEN_URL = 'https://www.warcraftlogs.com/token';
const DEFAULT_CACHE_TTL_MS = 24 * 3600 * 1000;
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 1100; // stay well under the rate limit
const MAX_TOKEN_RETRIES = 3;
const SCHEMA_VERSION = 'wcl-1';

// Spec 4.6 field list. "dungeonPulls" is a structured field; its subfields
// are kept minimal by default (anonymized aggregates, spec 3.3).
const DEFAULT_FIELDS = [
  { name: 'keystoneBonus' },
  { name: 'keystoneTime' },
  { name: 'countReached' },
  { name: 'countRequired' },
  { name: 'dungeonPulls', sub: ['id'] },
];

class ProviderError extends Error {}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------
// Resolution order: explicit opts, environment, credentials file. The file
// is gitignored; the secret is never logged and never written anywhere.
function loadCredentials(opts = {}) {
  if (opts.clientId && opts.clientSecret) {
    return { clientId: opts.clientId, clientSecret: opts.clientSecret, origin: 'opts' };
  }
  const envId = process.env.WCL_CLIENT_ID;
  const envSecret = process.env.WCL_CLIENT_SECRET;
  if (envId && envSecret) {
    return { clientId: envId, clientSecret: envSecret, origin: 'env' };
  }
  const file = opts.credentialsFile
    || path.join(__dirname, '..', 'wcl-credentials.json');
  if (fs.existsSync(file)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.clientId && data.clientSecret) {
        return { clientId: data.clientId, clientSecret: data.clientSecret, origin: file };
      }
    } catch {
      throw new ProviderError('credentials file ' + file + ' is not valid JSON');
    }
  }
  throw new ProviderError('no Warcraft Logs credentials: set WCL_CLIENT_ID/WCL_CLIENT_SECRET '
    + 'or provide a credentials file (--credentials / analyzer/wcl-credentials.json, gitignored)');
}

// ---------------------------------------------------------------------------
// Cache: one JSON file per report code, TTL-based ("do not re-download
// unchanged reports"). The raw response is stored for auditability.
// ---------------------------------------------------------------------------
class FileCache {
  constructor(dir, ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.dir = dir;
    this.ttlMs = ttlMs;
  }

  _file(code) {
    return path.join(this.dir, String(code).replace(/[^A-Za-z0-9_-]/g, '_') + '.json');
  }

  // { entry, fresh } - entry null when absent.
  get(code, now) {
    const file = this._file(code);
    if (!fs.existsSync(file)) return { entry: null, fresh: false };
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      const fresh = now - entry.fetchedAt <= this.ttlMs;
      return { entry, fresh };
    } catch {
      return { entry: null, fresh: false }; // corrupt cache entry: refetch
    }
  }

  set(code, data, now) {
    fs.mkdirSync(this.dir, { recursive: true });
    const entry = { code, fetchedAt: now, data };
    fs.writeFileSync(this._file(code), JSON.stringify(entry, null, 2), 'utf8');
    return entry;
  }
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------
class WarcraftLogsProvider {
  constructor(opts = {}) {
    this.graphqlUrl = opts.graphqlUrl || DEFAULT_GRAPHQL_URL;
    this.tokenUrl = opts.tokenUrl || DEFAULT_TOKEN_URL;
    this.transport = opts.transport || defaultTransport;
    this.sleep = opts.sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
    this.clock = opts.clock || Date.now;
    this.minRequestIntervalMs = opts.minRequestIntervalMs != null
      ? opts.minRequestIntervalMs : DEFAULT_MIN_REQUEST_INTERVAL_MS;
    this.credentials = opts.credentials || null; // resolved lazily on first use
    this.cache = opts.cache !== undefined ? opts.cache
      : new FileCache(opts.cacheDir || path.join(__dirname, '..', 'out', 'wcl-cache'),
        opts.cacheTtlMs != null ? opts.cacheTtlMs : DEFAULT_CACHE_TTL_MS);
    this.fields = opts.fields || DEFAULT_FIELDS;
    this.queryTemplate = opts.queryTemplate || null;
    this._token = null;
    this._lastRequestAt = 0;
  }

  _creds() {
    if (!this.credentials) this.credentials = loadCredentials();
    return this.credentials;
  }

  async _throttle() {
    const now = this.clock();
    const wait = this._lastRequestAt + this.minRequestIntervalMs - now;
    if (wait > 0) await this.sleep(wait);
    this._lastRequestAt = this.clock();
  }

  // OAuth 2.0 client credentials: multipart form data + HTTP basic auth.
  async getToken(force = false) {
    const now = this.clock();
    if (!force && this._token && this._token.expiresAt > now + 5000) {
      return this._token.accessToken;
    }
    const creds = this._creds();
    const basic = Buffer.from(creds.clientId + ':' + creds.clientSecret).toString('base64');
    const form = new FormData();
    form.set('grant_type', 'client_credentials');
    await this._throttle();
    const res = await this.transport(this.tokenUrl, {
      method: 'POST',
      headers: {
        authorization: 'Basic ' + basic,
        'content-type': 'multipart/form-data',
        accept: 'application/json',
      },
      body: form,
    });
    if (res.status < 200 || res.status >= 300 || !res.json || !res.json.access_token) {
      // Never include the response body details that could echo the secret.
      throw new ProviderError('token request failed (HTTP ' + res.status + ')');
    }
    const expiresIn = Number(res.json.expires_in != null ? res.json.expires_in : 3600);
    this._token = {
      accessToken: res.json.access_token,
      expiresAt: this.clock() + expiresIn * 1000,
    };
    return this._token.accessToken;
  }

  async _postGraphql(token, query, variables) {
    await this._throttle();
    return this.transport(this.graphqlUrl, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
  }

  // GraphQL query with bearer token: one silent token refresh on 401,
  // bounded retries honouring Retry-After on 429.
  async query(graphql, variables) {
    let token = await this.getToken();
    let res = await this._postGraphql(token, graphql, variables);
    if (res.status === 401) {
      token = await this.getToken(true);
      res = await this._postGraphql(token, graphql, variables);
    }
    for (let attempt = 0; res.status === 429 && attempt < MAX_TOKEN_RETRIES; attempt++) {
      await this.sleep(retryAfterMs(res.headers, this.minRequestIntervalMs));
      res = await this._postGraphql(token, graphql, variables);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new ProviderError('GraphQL request failed (HTTP ' + res.status + ')');
    }
    if (res.json && res.json.errors) {
      const err = new ProviderError('GraphQL errors: '
        + res.json.errors.map(e => e.message).join('; '));
      err.graphQLErrors = res.json.errors;
      throw err;
    }
    return res.json;
  }

  // Build the report query from the active field selection.
  _buildQuery(fields) {
    if (this.queryTemplate) return this.queryTemplate;
    const lines = ['query RoutePaceReport($code: String!) {', '  reportData {', '    report(code: $code) {', '      code'];
    for (const f of fields) {
      if (f.sub && f.sub.length) {
        lines.push(`      ${f.name} { ${f.sub.join(' ')} }`);
      } else {
        lines.push(`      ${f.name}`);
      }
    }
    lines.push('    }', '  }', '}');
    return lines.join('\n');
  }

  // Fetch one report: cache first, then the tolerant query (fields the live
  // schema rejects are dropped one by one and the query retried).
  async fetchReport(code, opts = {}) {
    const now = this.clock();
    if (!opts.forceRefresh && this.cache && this.cache.get) {
      const { entry, fresh } = this.cache.get(code, now);
      if (fresh && entry) {
        return { ...entry.data, fetchedAt: entry.fetchedAt, fromCache: true };
      }
    }
    let fields = this.fields;
    let report = null;
    let availableFields = [];
    // Tolerant retry loop for unknown fields (schema evolution).
    for (;;) {
      try {
        const query = this._buildQuery(fields);
        const json = await this.query(query, { code });
        report = json.data.reportData.report;
        availableFields = fields.map(f => f.name);
        break;
      } catch (e) {
        const dropped = dropUnknownField(e, fields);
        if (!dropped) throw e;
        fields = dropped;
      }
    }
    if (!report) throw new ProviderError('report ' + code + ' not found in the response');
    if (this.cache && this.cache.set) {
      this.cache.set(code, { code: report.code || code, availableFields, report }, now);
    }
    return {
      code: report.code || code,
      availableFields,
      report,
      fetchedAt: now,
      fromCache: false,
    };
  }

  // Fetch and normalize several report codes.
  async fetchReports(codes, opts = {}) {
    const out = [];
    for (const code of codes) {
      const raw = await this.fetchReport(code, opts);
      out.push(normalizeReport(raw));
    }
    return out;
  }
}

// Retry-After may be delta-seconds or an HTTP date; fall back to the
// configured minimum interval when the header is missing or malformed.
function retryAfterMs(headers, fallbackMs) {
  const v = headers && (headers['retry-after'] != null ? headers['retry-after'] : headers['Retry-After']);
  if (v == null) return fallbackMs;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(v);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return fallbackMs;
}

// GraphQL "cannot query field X" -> the same field list without X, else null.
function dropUnknownField(err, fields) {
  const messages = (err.graphQLErrors || []).map(e => String(e.message || ''));
  for (const msg of messages) {
    const m = /cannot query field "([A-Za-z0-9_]+)"/i.exec(msg)
      || /field "([A-Za-z0-9_]+)" (doesn't exist|not found|is undefined)/i.exec(msg);
    if (!m) continue;
    const name = m[1];
    const next = fields.filter(f => f.name !== name);
    if (next.length !== fields.length) return next;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Normalization + provenance
// ---------------------------------------------------------------------------
// Spec line 4.4: when the source provides keystoneBonus it is the primary
// category signal; time thresholds are a check/fallback. Local runs keep
// deriving the tier from completionTime/timeLimit (RunHistory.Classify).
function deriveTier(keystone) {
  if (keystone && keystone.bonus != null) {
    const b = Math.round(Number(keystone.bonus));
    if (b >= 3) return '+3';
    if (b === 2) return '+2';
    if (b === 1) return '+1';
    return null;
  }
  return null; // no bonus and no time limit in the record: category unknown
}

function numOrNull(v) {
  if (v == null || v === '') return null; // Number(null) and Number('') are 0, not "missing"
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Normalize a fetched report into a provenance-tagged record. Deliberately
// drops everything that could identify players: no names, no titles, no
// friend lists - only the aggregate keystone facts and pull ids.
function normalizeReport(raw) {
  const report = (raw && raw.report) || raw || {};
  const keystone = {
    bonus: numOrNull(report.keystoneBonus),
    time: numOrNull(report.keystoneTime),
    countReached: numOrNull(report.countReached),
    countRequired: numOrNull(report.countRequired),
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    source: 'warcraftlogs', // provenance tag (spec 4.6): never mixed silently
    code: report.code != null ? String(report.code) : (raw && raw.code) || null,
    url: 'https://www.warcraftlogs.com/reports/' + (report.code != null ? report.code : (raw && raw.code) || ''),
    fetchedAt: raw && raw.fetchedAt != null ? raw.fetchedAt : null,
    fromCache: !!(raw && raw.fromCache),
    availableFields: (raw && raw.availableFields) || [],
    keystone,
    tier: deriveTier(keystone),
    dungeonPulls: Array.isArray(report.dungeonPulls) ? report.dungeonPulls : [],
  };
}

// ---------------------------------------------------------------------------
// Default transport (real network). Tests inject their own.
// ---------------------------------------------------------------------------
async function defaultTransport(url, init) {
  const res = await fetch(url, init);
  const headers = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, headers, text, json };
}

// ---------------------------------------------------------------------------
// CLI: wcl-fetch
// ---------------------------------------------------------------------------
function parseWclArgs(argv) {
  const args = {
    codes: [],
    out: path.join(__dirname, '..', 'out', 'wcl'),
    cacheDir: path.join(__dirname, '..', 'out', 'wcl-cache'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--code') args.codes.push(next());
    else if (a === '--out') args.out = next();
    else if (a === '--cache-dir') args.cacheDir = next();
    else if (a === '--force') args.forceRefresh = true;
    else if (a === '--credentials') args.credentialsFile = next();
    else throw new Error('unknown option: ' + a);
  }
  if (args.codes.length === 0) throw new Error('at least one --code <report code> is required');
  return args;
}

async function main(args, deps = {}) {
  const provider = deps.provider || new WarcraftLogsProvider({
    credentialsFile: args.credentialsFile,
    cacheDir: args.cacheDir,
  });
  const records = await provider.fetchReports(args.codes, { forceRefresh: args.forceRefresh });
  fs.mkdirSync(args.out, { recursive: true });
  for (const rec of records) {
    if (!rec.code) continue;
    const file = path.join(args.out, 'wcl-' + rec.code + '.json');
    fs.writeFileSync(file, JSON.stringify(rec, null, 2), 'utf8');
    console.log(`  ${rec.code}: tier ${rec.tier || '?'}, bonus ${rec.keystone.bonus != null ? rec.keystone.bonus : '-'}`
      + `, time ${rec.keystone.time != null ? rec.keystone.time : '-'}, fields [${rec.availableFields.join(', ')}]`
      + (rec.fromCache ? ' (cached)' : '') + ' -> ' + file);
  }
  console.log('output: ' + args.out);
  return records;
}

module.exports = {
  WarcraftLogsProvider, FileCache, ProviderError,
  loadCredentials, normalizeReport, deriveTier, retryAfterMs, dropUnknownField,
  parseWclArgs, main, defaultTransport,
  DEFAULT_GRAPHQL_URL, DEFAULT_TOKEN_URL, DEFAULT_FIELDS, SCHEMA_VERSION,
};
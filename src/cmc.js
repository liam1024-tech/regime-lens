// CoinMarketCap client with provenance, disciplined rate limiting and layered caching.
//
// Guarantees:
//  - concurrency 1 + minimum spacing between upstream calls + rolling per-minute budget
//  - global cooldown after a rate-limit response (HTTP 429 / error_code 1022)
//  - retries with exponential backoff on HTTP 5xx and on HTTP 200 carrying status.error_code 500 ("system busy")
//  - per-endpoint TTL cache in memory and on disk (data/cache/*.json) so restarts do not burn budget
//  - request coalescing (one in-flight upstream call per cache key)
//  - stale-while-error / stale-while-revalidate: expired or failed data is served with source:'stale' + reason
//  - offline fixture mode (CMC_OFFLINE=1): source:'fixture', zero network
// The API key, if configured, is only ever placed in a request header. It is never logged or persisted.
import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {Object} EndpointDef
 * @property {string} path          relative path under the API base
 * @property {Record<string,string|number>} [query] default query params
 * @property {number} ttlSec        how long we consider our cached copy fresh
 * @property {number} cadenceSec    how often CMC is expected to update the underlying data
 * @property {string} zh            Chinese label
 * @property {(body:any)=>string|null} ts  extracts the CMC-reported data timestamp
 */

const maxIso = (arr) => {
  let best = null;
  for (const v of arr) {
    if (!v) continue;
    const t = Date.parse(v);
    if (Number.isFinite(t) && (best === null || t > best)) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
};
const unixToIso = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return new Date(n < 1e12 ? n * 1000 : n).toISOString();
};

/** @type {Record<string, EndpointDef>} */
export const ENDPOINTS = {
  global: {
    path: 'v1/global-metrics/quotes/latest', ttlSec: 300, cadenceSec: 300, zh: '全局指标',
    ts: (b) => b?.data?.last_updated ?? b?.data?.quote?.USD?.last_updated ?? null,
  },
  fng: {
    path: 'v3/fear-and-greed/latest', ttlSec: 900, cadenceSec: 3600, zh: '恐惧与贪婪指数',
    ts: (b) => b?.data?.update_time ?? null,
  },
  fngHistory: {
    path: 'v3/fear-and-greed/historical', query: { limit: 90 }, ttlSec: 6 * 3600, cadenceSec: 86400, zh: '恐惧与贪婪历史',
    ts: (b) => (Array.isArray(b?.data) ? maxIso(b.data.map((d) => unixToIso(d.timestamp))) : null),
  },
  listings: {
    path: 'v1/cryptocurrency/listings/latest', query: { limit: 200 }, ttlSec: 600, cadenceSec: 300, zh: '币种列表',
    ts: (b) => (Array.isArray(b?.data) ? maxIso(b.data.map((d) => d.last_updated ?? d.quote?.USD?.last_updated)) : null),
  },
  categories: {
    path: 'v1/cryptocurrency/categories', ttlSec: 1800, cadenceSec: 3600, zh: '板块分类',
    // Per-category last_updated is the *metadata* edit time (many from 2021), not market-data time,
    // so the only usable data timestamp is the response's status.timestamp (weaker guarantee).
    ts: (b) => b?.status?.timestamp ?? null,
    tsNote: 'status.timestamp (categories expose no market-data timestamp; per-category last_updated is metadata edit time)',
  },
  btcQuote: {
    path: 'v3/cryptocurrency/quotes/latest', query: { symbol: 'BTC' }, ttlSec: 300, cadenceSec: 60, zh: 'BTC 报价',
    ts: (b) => {
      const d = b?.data;
      const rows = Array.isArray(d) ? d : (d && typeof d === 'object' ? Object.values(d).flat() : []);
      const first = rows.find((x) => x?.id === 1) ?? null; // symbol=BTC is ambiguous; pin CMC id 1
      const q = first?.quote;
      const usd = Array.isArray(q) ? q.find((x) => x.symbol === 'USD' || x.id === 2781) ?? q[0] : q?.USD;
      return first?.last_updated ?? usd?.last_updated ?? null;
    },
  },
  cmc100: {
    path: 'v3/index/cmc100-latest', ttlSec: 600, cadenceSec: 300, zh: 'CMC100 指数',
    ts: (b) => b?.data?.last_update ?? b?.data?.last_updated ?? b?.data?.update_time ?? null,
  },
  cmc100History: {
    path: 'v3/index/cmc100-historical', query: { count: 10 }, ttlSec: 6 * 3600, cadenceSec: 86400, zh: 'CMC100 历史',
    ts: (b) => (Array.isArray(b?.data) ? maxIso(b.data.map((d) => d.update_time ?? d.timestamp ?? d.last_update)) : null),
  },
  altseason: {
    path: 'v1/altcoin-season-index/latest', ttlSec: 1800, cadenceSec: 3600, zh: '山寨季指数 (CMC 官方)',
    ts: (b) => b?.data?.snapshot_time ?? b?.data?.update_time ?? b?.data?.last_updated ?? null,
  },
};

export class UpstreamError extends Error {
  constructor(message, { kind, httpStatus = null, errorCode = null, attempts = 0 } = {}) {
    super(message);
    this.kind = kind; // 'rate_limited' | 'busy' | 'http' | 'network' | 'parse' | 'budget' | 'fixture_missing'
    this.httpStatus = httpStatus;
    this.errorCode = errorCode;
    this.attempts = attempts;
  }
}

const sanitize = (s) => s.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 180);
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildQuery(def, query) {
  const q = { ...(def.query || {}), ...(query || {}) };
  const keys = Object.keys(q).sort();
  if (!keys.length) return '';
  return '?' + keys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(q[k]))}`).join('&');
}

/**
 * @param {Object} opts
 * @param {string} opts.baseUrl
 * @param {string|null} [opts.apiKey]
 * @param {boolean} [opts.offline]
 * @param {string} [opts.fixturesDir]
 * @param {string|null} [opts.cacheDir]   null disables disk cache
 * @param {number} [opts.minSpacingMs]
 * @param {number} [opts.budgetPerMinute]
 * @param {number} [opts.maxAttempts]
 * @param {number} [opts.rateLimitCooldownMs]
 * @param {number} [opts.busyBackoffMs]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {() => number} [opts.now]
 * @param {(ms:number)=>Promise<void>} [opts.sleep]
 * @param {number} [opts.ledgerSize]
 * @param {(item:any)=>void} [opts.onCall]
 */
export function createClient(opts) {
  const {
    baseUrl,
    apiKey = null,
    offline = false,
    fixturesDir,
    cacheDir = null,
    minSpacingMs = 3000,
    budgetPerMinute = 5,
    maxAttempts = 3,
    rateLimitCooldownMs = 65_000,
    busyBackoffMs = 3000,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    sleep = realSleep,
    ledgerSize = 200,
    onCall = null, // optional (ledgerItem) => void, for CLI progress output
  } = opts;

  const basePath = new URL(baseUrl).pathname; // '/public-api/' or '/'
  const mem = new Map();
  const inflight = new Map();
  const ledger = [];
  const callTimes = [];
  const counters = {
    cacheHits: 0, cacheMisses: 0, staleServed: 0, fixtureServed: 0,
    liveCalls: 0, liveOk: 0, rateLimitHits: 0, busyHits: 0, otherErrors: 0, creditsUsed: 0,
  };
  let lastCallAt = 0;
  let cooldownUntil = 0;
  let chain = Promise.resolve();
  const startedAt = now();

  if (cacheDir) {
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const f of fs.readdirSync(cacheDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const e = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
        if (e?.cacheKey && e.body) mem.set(e.cacheKey, e);
      } catch { /* ignore corrupt cache file */ }
    }
  }

  function persist(entry) {
    if (!cacheDir) return;
    const file = path.join(cacheDir, sanitize(entry.cacheKey) + '.json');
    const tmp = file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(entry));
      fs.renameSync(tmp, file);
    } catch { /* disk cache is best-effort */ }
  }

  function record(item) {
    ledger.push(item);
    try { onCall?.(item); } catch { /* observer errors are ignored */ }
    if (ledger.length > ledgerSize) ledger.splice(0, ledger.length - ledgerSize);
  }

  function usedLastMinute() {
    const cutoff = now() - 60_000;
    while (callTimes.length && callTimes[0] < cutoff) callTimes.shift();
    return callTimes.length;
  }

  /** Earliest time the next upstream call is allowed. */
  function nextSlot() {
    let t = Math.max(lastCallAt + minSpacingMs, cooldownUntil);
    if (usedLastMinute() >= budgetPerMinute) t = Math.max(t, callTimes[0] + 60_000);
    return t;
  }

  /** Serialise calls (concurrency 1) and wait for spacing/budget; refuse if waiting would exceed maxWaitMs. */
  function schedule(fn, maxWaitMs) {
    const run = chain.then(async () => {
      const wait = Math.max(0, nextSlot() - now());
      if (wait > maxWaitMs) {
        const rl = cooldownUntil > now();
        throw new UpstreamError(rl ? 'rate-limit cooldown active' : 'call budget exhausted for this minute',
          { kind: rl ? 'rate_limited' : 'budget' });
      }
      if (wait > 0) await sleep(wait);
      lastCallAt = now();
      callTimes.push(lastCallAt);
      return fn(wait);
    });
    chain = run.catch(() => {});
    return run;
  }

  async function callOnce(def, endpoint, attempt, maxWaitMs) {
    return schedule(async (waitedMs) => {
      const started = now();
      counters.liveCalls++;
      const headers = { Accept: 'application/json' };
      if (apiKey) headers['X-CMC_PRO_API_KEY'] = apiKey;
      let res, text, body = null;
      const base = { at: new Date(started).toISOString(), endpoint, attempt, waitedMs };
      try {
        res = await fetchImpl(new URL(endpoint.slice(basePath.length), baseUrl), {
          headers, signal: AbortSignal.timeout(15_000),
        });
        text = await res.text();
      } catch (err) {
        counters.otherErrors++;
        record({ ...base, durationMs: now() - started, httpStatus: null, errorCode: null, outcome: 'network_error', message: String(err?.message || err) });
        throw new UpstreamError(`network error: ${err?.message || err}`, { kind: 'network' });
      }
      try { body = JSON.parse(text); } catch { /* handled below */ }
      const errorCode = body?.status?.error_code ?? null;
      const ec = errorCode === null || errorCode === '' ? 0 : Number(errorCode);
      const credit = Number(body?.status?.credit_count) || 0;
      const durationMs = now() - started;
      let outcome = 'ok';
      if (res.status === 429 || ec === 1022 || ec === 1008 || ec === 1009 || ec === 1010 || ec === 1011) outcome = 'rate_limited';
      else if (res.status >= 500 || ec === 500) outcome = 'busy';
      else if (!body) outcome = 'parse_error';
      else if (res.status !== 200 || ec !== 0) outcome = 'error';
      else if (body.data === undefined || body.data === null) outcome = 'empty';
      record({ ...base, durationMs, httpStatus: res.status, errorCode: errorCode === null ? null : String(errorCode), outcome, creditCount: credit,
        message: outcome === 'ok' ? null : (body?.status?.error_message || null) });
      if (outcome === 'ok') {
        counters.liveOk++;
        counters.creditsUsed += credit;
        return { body, httpStatus: res.status, creditCount: credit };
      }
      if (outcome === 'rate_limited') {
        counters.rateLimitHits++;
        cooldownUntil = Math.max(cooldownUntil, now() + rateLimitCooldownMs * attempt);
      } else if (outcome === 'busy') counters.busyHits++;
      else counters.otherErrors++;
      throw new UpstreamError(body?.status?.error_message || `HTTP ${res.status}`, {
        kind: outcome === 'rate_limited' ? 'rate_limited' : outcome === 'busy' ? 'busy' : outcome === 'parse_error' ? 'parse' : 'http',
        httpStatus: res.status, errorCode: errorCode === null ? null : String(errorCode),
      });
    }, maxWaitMs);
  }

  async function fetchLive(key, def, cacheKey, endpoint, maxWaitMs) {
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const r = await callOnce(def, endpoint, attempt, maxWaitMs);
        const entry = {
          cacheKey, key, endpoint, body: r.body,
          fetchedAt: new Date(now()).toISOString(),
          cmcTimestamp: safeTs(def, r.body),
          status: 'ok', creditCount: r.creditCount, attempts: attempt,
        };
        mem.set(cacheKey, entry);
        persist(entry);
        return entry;
      } catch (err) {
        lastErr = err;
        err.attempts = attempt;
        const retryable = err.kind === 'busy' || err.kind === 'network' || err.kind === 'rate_limited';
        if (!retryable || attempt === maxAttempts) break;
        if (err.kind === 'busy' || err.kind === 'network') {
          const backoff = busyBackoffMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
          if (backoff > maxWaitMs) break;
          await sleep(backoff);
        }
        // rate_limited: the scheduler enforces the cooldown (or refuses if it exceeds maxWaitMs).
      }
    }
    throw lastErr;
  }

  function safeTs(def, body) {
    try { return def.ts(body) ?? body?.status?.timestamp ?? null; } catch { return null; }
  }

  function provenanceFor(entry, source, extra = {}) {
    const def = ENDPOINTS[entry.key];
    const t = Date.parse(entry.fetchedAt);
    return {
      endpoint: entry.endpoint,
      cmcTimestamp: entry.cmcTimestamp ?? null,
      fetchedAt: entry.fetchedAt,
      ageSec: Number.isFinite(t) ? Math.max(0, Math.round((now() - t) / 1000)) : null,
      ttlSec: def?.ttlSec ?? null,
      cadenceSec: def?.cadenceSec ?? null,
      source,
      stale: source === 'stale',
      staleReason: null,
      status: entry.status ?? 'ok',
      creditCount: entry.creditCount ?? 0,
      attempts: source === 'live' ? entry.attempts ?? 1 : 0,
      keyed: Boolean(apiKey),
      ...extra,
    };
  }

  function errorResult(key, endpoint, err) {
    const def = ENDPOINTS[key];
    return {
      data: null,
      provenance: {
        endpoint, cmcTimestamp: null, fetchedAt: null, ageSec: null, ttlSec: def?.ttlSec ?? null, cadenceSec: def?.cadenceSec ?? null,
        source: 'error', stale: false, staleReason: null, status: 'error',
        error: { kind: err.kind || 'unknown', message: err.message, httpStatus: err.httpStatus ?? null, errorCode: err.errorCode ?? null },
        creditCount: 0, attempts: err.attempts ?? 0, keyed: Boolean(apiKey),
      },
    };
  }

  function readFixture(key, endpoint) {
    const file = path.join(fixturesDir, `${key}.json`);
    let fx;
    try { fx = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
      return errorResult(key, endpoint, new UpstreamError(`fixture not found: fixtures/${key}.json`, { kind: 'fixture_missing' }));
    }
    counters.fixtureServed++;
    const entry = {
      cacheKey: endpoint, key, endpoint: fx.endpoint || endpoint, body: fx.body,
      fetchedAt: fx.recordedAt, cmcTimestamp: safeTs(ENDPOINTS[key], fx.body), status: 'ok',
      creditCount: 0, attempts: 0,
    };
    return { data: fx.body?.data ?? null, provenance: provenanceFor(entry, 'fixture', { recordedAt: fx.recordedAt }) };
  }

  /** Start (or join) a live refresh for a cache key. */
  function refresh(key, def, cacheKey, endpoint, maxWaitMs) {
    let p = inflight.get(cacheKey);
    if (!p) {
      p = fetchLive(key, def, cacheKey, endpoint, maxWaitMs).finally(() => inflight.delete(cacheKey));
      inflight.set(cacheKey, p);
    }
    return p;
  }

  /**
   * Fetch an endpoint through the cache.
   * @param {string} key  one of ENDPOINTS
   * @param {Object} [o]
   * @param {Record<string,string|number>} [o.query]
   * @param {number} [o.maxWaitMs]   longest we are willing to queue for budget/cooldown (default 30s)
   * @param {boolean} [o.revalidate] when cache is expired: serve stale immediately and refresh in background (default true)
   * @param {boolean} [o.force]      bypass a fresh cache (used by the refresher/snapshot when it wants live data)
   * @param {boolean} [o.cacheOnly]  never touch the network; expired cache is served as stale, missing -> error
   * @returns {Promise<{data:any, provenance:any}>}
   */
  async function get(key, o = {}) {
    const def = ENDPOINTS[key];
    if (!def) throw new Error(`unknown endpoint key: ${key}`);
    const qs = buildQuery(def, o.query);
    const endpoint = `${basePath}${def.path}${qs}`;
    const cacheKey = `${def.path}${qs}`;
    if (offline) return readFixture(key, endpoint);

    const maxWaitMs = o.maxWaitMs ?? 30_000;
    const cached = mem.get(cacheKey);
    const ageMs = cached ? now() - Date.parse(cached.fetchedAt) : Infinity;

    if (cached && !o.force && ageMs < def.ttlSec * 1000) {
      counters.cacheHits++;
      return { data: cached.body.data, provenance: provenanceFor(cached, 'cache') };
    }
    counters.cacheMisses++;

    if (o.cacheOnly) {
      if (!cached) return errorResult(key, endpoint, new UpstreamError('not cached (cache-only read)', { kind: 'not_cached' }));
      counters.staleServed++;
      return { data: cached.body.data, provenance: provenanceFor(cached, 'stale', { staleReason: 'ttl_expired_cache_only' }) };
    }

    if (cached && !o.force && o.revalidate !== false) {
      // Stale-while-revalidate: answer now, refresh in the background within the budget.
      refresh(key, def, cacheKey, endpoint, Math.max(maxWaitMs, 120_000)).catch(() => {});
      counters.staleServed++;
      return { data: cached.body.data, provenance: provenanceFor(cached, 'stale', { staleReason: 'ttl_expired_revalidating' }) };
    }

    try {
      const entry = await refresh(key, def, cacheKey, endpoint, maxWaitMs);
      return { data: entry.body.data, provenance: provenanceFor(entry, 'live') };
    } catch (err) {
      if (cached) {
        counters.staleServed++;
        return {
          data: cached.body.data,
          provenance: provenanceFor(cached, 'stale', {
            staleReason: `upstream_${err.kind || 'error'}`,
            error: { kind: err.kind, message: err.message, httpStatus: err.httpStatus ?? null, errorCode: err.errorCode ?? null },
            attempts: err.attempts ?? 0,
          }),
        };
      }
      return errorResult(key, endpoint, err);
    }
  }

  /** Age (ms) of our cached copy, or Infinity. Used by the background refresher. */
  function cacheAgeMs(key, query) {
    const def = ENDPOINTS[key];
    const e = mem.get(`${def.path}${buildQuery(def, query)}`);
    return e ? now() - Date.parse(e.fetchedAt) : Infinity;
  }

  function stats({ ledgerLimit = 50 } = {}) {
    const used = usedLastMinute();
    const served = counters.cacheHits + counters.cacheMisses;
    return {
      mode: offline ? 'fixture' : apiKey ? 'keyed' : 'keyless',
      baseUrl: offline ? null : new URL(baseUrl).origin + basePath,
      uptimeSec: Math.round((now() - startedAt) / 1000),
      counters: { ...counters },
      cacheHitRate: served ? Number((counters.cacheHits / served).toFixed(3)) : null,
      budget: {
        policy: `concurrency 1, >= ${minSpacingMs} ms spacing, <= ${budgetPerMinute} calls / rolling 60s, ${rateLimitCooldownMs / 1000}s cooldown after rate limit`,
        minSpacingMs,
        perMinuteEstimate: budgetPerMinute,
        usedLastMinute: used,
        remainingThisMinute: Math.max(0, budgetPerMinute - used),
        rateLimited: cooldownUntil > now(),
        cooldownUntil: cooldownUntil > now() ? new Date(cooldownUntil).toISOString() : null,
        nextSlotInMs: Math.max(0, nextSlot() - now()),
      },
      inflight: [...inflight.keys()],
      cache: [...mem.values()].map((e) => ({
        key: e.key, endpoint: e.endpoint, fetchedAt: e.fetchedAt, cmcTimestamp: e.cmcTimestamp,
        ageSec: Math.round((now() - Date.parse(e.fetchedAt)) / 1000), ttlSec: ENDPOINTS[e.key]?.ttlSec ?? null,
      })),
      ledger: ledger.slice(-ledgerLimit).reverse(),
    };
  }

  return { get, cacheAgeMs, stats, offline, keyed: Boolean(apiKey) };
}

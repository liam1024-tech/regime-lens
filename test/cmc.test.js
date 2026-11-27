import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '../src/cmc.js';

const BASE = 'https://pro-api.coinmarketcap.com/public-api/';
const okBody = (data, ts = '2026-11-27T16:00:00.000Z') => ({ data, status: { timestamp: ts, error_code: 0, credit_count: 1 } });
const res = (status, body) => ({ status, text: async () => JSON.stringify(body) });

/** Fake clock + sleep so spacing/backoff are instant but observable. */
function clock(start = Date.parse('2026-11-27T16:00:00Z')) {
  const c = { t: start, sleeps: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.sleeps.push(ms); c.t += ms; };
  return c;
}

function client(fetchImpl, c, extra = {}) {
  return createClient({ baseUrl: BASE, fetchImpl, now: c.now, sleep: c.sleep, minSpacingMs: 3000, budgetPerMinute: 5, cacheDir: null, busyBackoffMs: 1000, ...extra });
}

test('live fetch returns data with full provenance, then cache hit', async () => {
  const c = clock();
  const urls = [];
  const cl = client(async (url, init) => { urls.push(String(url)); assert.equal(init.headers['X-CMC_PRO_API_KEY'], undefined); return res(200, okBody({ value: 9, update_time: '2026-11-27T15:58:00.000Z' })); }, c);
  const a = await cl.get('fng');
  assert.equal(a.data.value, 9);
  assert.equal(a.provenance.source, 'live');
  assert.equal(a.provenance.endpoint, '/public-api/v3/fear-and-greed/latest');
  assert.equal(a.provenance.cmcTimestamp, '2026-11-27T15:58:00.000Z');
  assert.equal(a.provenance.attempts, 1);
  assert.equal(a.provenance.creditCount, 1);
  assert.equal(urls[0], BASE + 'v3/fear-and-greed/latest');
  c.t += 5000;
  const b = await cl.get('fng');
  assert.equal(b.provenance.source, 'cache');
  assert.equal(b.provenance.ageSec, 5);
  assert.equal(urls.length, 1);
});

test('HTTP 200 with error_code "500" (system busy) is retried with backoff', async () => {
  const c = clock();
  let n = 0;
  const cl = client(async () => (++n < 3 ? res(200, { status: { error_code: '500', error_message: 'system busy' } }) : res(200, okBody({ value: 1 }))), c);
  const r = await cl.get('fng');
  assert.equal(r.data.value, 1);
  assert.equal(r.provenance.attempts, 3);
  const s = cl.stats();
  assert.equal(s.counters.busyHits, 2);
  assert.equal(s.ledger.length, 3);
  assert.equal(s.ledger[2].outcome, 'busy'); // newest first
});

test('rate limit (429 / 1022) sets a cooldown and is retried after it', async () => {
  const c = clock();
  let n = 0;
  const cl = client(async () => (++n === 1 ? res(429, { status: { error_code: 1022, error_message: 'limit' } }) : res(200, okBody({ value: 2 }))), c, { rateLimitCooldownMs: 60_000 });
  const r = await cl.get('fng', { maxWaitMs: 120_000 });
  assert.equal(r.data.value, 2);
  assert.ok(c.sleeps.some((ms) => ms >= 59_000), 'waited for cooldown');
  assert.equal(cl.stats().counters.rateLimitHits, 1);
});

test('rate limit with short maxWait fails fast; serves stale when a cached copy exists', async () => {
  const c = clock();
  let n = 0;
  const cl = client(async () => (++n === 1 ? res(200, okBody({ value: 3 })) : res(200, { status: { error_code: '1022', error_message: 'limit' } })), c);
  await cl.get('fng');
  c.t += 2000 * 1000; // expire TTL
  const r = await cl.get('fng', { revalidate: false, maxWaitMs: 5000 });
  assert.equal(r.provenance.source, 'stale');
  assert.equal(r.provenance.stale, true);
  assert.equal(r.provenance.staleReason, 'upstream_rate_limited');
  assert.equal(r.data.value, 3);
});

test('no cache + failure returns data:null with source:error (never throws)', async () => {
  const c = clock();
  const cl = client(async () => res(400, { status: { error_code: 400, error_message: 'bad' } }), c);
  const r = await cl.get('global');
  assert.equal(r.data, null);
  assert.equal(r.provenance.source, 'error');
  assert.equal(r.provenance.error.kind, 'http');
});

test('expired cache is served stale immediately while revalidating in background', async () => {
  const c = clock();
  let n = 0;
  const cl = client(async () => res(200, okBody({ value: ++n })), c);
  await cl.get('fng');
  c.t += 1000 * 1000;
  const r = await cl.get('fng');
  assert.equal(r.provenance.source, 'stale');
  assert.equal(r.provenance.staleReason, 'ttl_expired_revalidating');
  assert.equal(r.data.value, 1);
  await new Promise((ok) => setTimeout(ok, 10));
  const r2 = await cl.get('fng');
  assert.equal(r2.data.value, 2);
  assert.equal(r2.provenance.source, 'cache');
});

test('concurrent requests for the same endpoint are coalesced; calls are spaced', async () => {
  const c = clock();
  let calls = 0;
  const cl = client(async () => { calls++; return res(200, okBody([{ id: 1 }])); }, c);
  const [a, b] = await Promise.all([cl.get('listings'), cl.get('listings')]);
  assert.equal(calls, 1);
  assert.equal(a.data, b.data);
  await cl.get('global');
  assert.equal(calls, 2);
  const led = cl.stats().ledger;
  assert.ok(Date.parse(led[0].at) - Date.parse(led[1].at) >= 3000, 'second call waited for spacing');
});

test('per-minute budget delays calls beyond the budget', async () => {
  const c = clock();
  const cl = client(async () => res(200, okBody({})), c, { budgetPerMinute: 2, minSpacingMs: 0 });
  await cl.get('global');
  await cl.get('fng');
  const t0 = c.t;
  await cl.get('cmc100', { maxWaitMs: 120_000 });
  assert.ok(c.t - t0 >= 59_000);
  const refuse = client(async () => res(200, okBody({})), clock(), { budgetPerMinute: 1, minSpacingMs: 0 });
  await refuse.get('global');
  const r = await refuse.get('fng', { maxWaitMs: 1000 });
  assert.equal(r.provenance.error.kind, 'budget');
});

test('cacheOnly never touches the network', async () => {
  const c = clock();
  const cl = client(async () => { throw new Error('network used'); }, c);
  const r = await cl.get('fng', { cacheOnly: true });
  assert.equal(r.provenance.error.kind, 'not_cached');
});

test('API key goes only in the header, keyed base URL, never in provenance', async () => {
  const c = clock();
  let seen;
  const cl = createClient({ baseUrl: 'https://pro-api.coinmarketcap.com/', apiKey: 'SECRET123', fetchImpl: async (url, init) => { seen = { url: String(url), init }; return res(200, okBody({ value: 1 })); }, now: c.now, sleep: c.sleep, cacheDir: null });
  const r = await cl.get('fng');
  assert.equal(seen.url, 'https://pro-api.coinmarketcap.com/v3/fear-and-greed/latest');
  assert.equal(seen.init.headers['X-CMC_PRO_API_KEY'], 'SECRET123');
  assert.equal(r.provenance.keyed, true);
  assert.ok(!JSON.stringify(r.provenance).includes('SECRET123'));
  assert.ok(!JSON.stringify(cl.stats()).includes('SECRET123'));
});

test('disk cache survives a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-cache-'));
  const c = clock();
  const a = client(async () => res(200, okBody({ value: 42 })), c, { cacheDir: dir });
  await a.get('fng');
  const b = client(async () => { throw new Error('should not fetch'); }, c, { cacheDir: dir });
  const r = await b.get('fng');
  assert.equal(r.provenance.source, 'cache');
  assert.equal(r.data.value, 42);
  assert.ok(!fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').includes('X-CMC'));
});

test('offline mode serves fixtures with source:fixture', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-fx-'));
  fs.writeFileSync(path.join(dir, 'fng.json'), JSON.stringify({ endpoint: '/public-api/v3/fear-and-greed/latest', recordedAt: '2026-11-27T16:00:00.000Z', body: okBody({ value: 7, update_time: '2026-11-27T15:00:00.000Z' }) }));
  const c = clock();
  const cl = createClient({ baseUrl: BASE, offline: true, fixturesDir: dir, fetchImpl: async () => { throw new Error('network'); }, now: c.now, cacheDir: null });
  const r = await cl.get('fng');
  assert.equal(r.provenance.source, 'fixture');
  assert.equal(r.data.value, 7);
  assert.equal(r.provenance.cmcTimestamp, '2026-11-27T15:00:00.000Z');
  const missing = await cl.get('global');
  assert.equal(missing.provenance.error.kind, 'fixture_missing');
});

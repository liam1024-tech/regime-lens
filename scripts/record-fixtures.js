#!/usr/bin/env node
// Record real CMC responses into ./fixtures/<key>.json for offline mode (CMC_OFFLINE=1) and demos.
// Usage: npm run record-fixtures [-- key1 key2 ...] [-- --force]
// Already-recorded keys are skipped unless --force (saves rate-limit budget).
// Responses go through the normal client (spacing, budget, retries, disk cache).
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createClient, ENDPOINTS } from '../src/cmc.js';

const cfg = loadConfig();
if (cfg.offline) {
  console.error('record-fixtures needs network; unset CMC_OFFLINE');
  process.exit(1);
}
const args = process.argv.slice(2);
const force = args.includes('--force');
const keys = args.filter((a) => !a.startsWith('--'));
const wanted = keys.length ? keys : Object.keys(ENDPOINTS);

const client = createClient({
  baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, cacheDir: cfg.cacheDir,
  minSpacingMs: Math.max(cfg.minSpacingMs, 8000), budgetPerMinute: Math.min(cfg.budgetPerMinute, 3),
  maxAttempts: 4,
  onCall: (c) => console.log(`  ${c.at} ${c.endpoint} http=${c.httpStatus} error_code=${c.errorCode} ${c.outcome} ${c.durationMs}ms (attempt ${c.attempt}, waited ${c.waitedMs}ms)`),
});

const KEEP_TAG = /stablecoin|wrapped|staking|gold|asset-backed|memes|layer-1|defi|ai-big-data/;

const QUOTE_FIELDS = ['price', 'volume_24h', 'volume_change_24h', 'percent_change_1h', 'percent_change_24h', 'percent_change_7d',
  'percent_change_30d', 'percent_change_60d', 'percent_change_90d', 'market_cap', 'market_cap_dominance', 'last_updated'];
const pick = (o, keys) => (o ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : o);

/** Trim bulky fields so fixtures stay small but keep everything the app reads. */
function trim(key, body) {
  const b = structuredClone(body);
  if (key === 'listings' && Array.isArray(b.data)) {
    b.data = b.data.map((a) => ({
      id: a.id, name: a.name, symbol: a.symbol, slug: a.slug, cmc_rank: a.cmc_rank,
      circulating_supply: a.circulating_supply, last_updated: a.last_updated,
      tags: (a.tags || []).filter((t) => KEEP_TAG.test(typeof t === 'string' ? t : t?.slug || '')),
      quote: { USD: pick(a.quote?.USD, QUOTE_FIELDS) },
    }));
  }
  if (key === 'cmc100History' && Array.isArray(b.data)) {
    b.data = b.data.map(({ constituents, ...rest }) => ({ ...rest, constituent_count: constituents?.length ?? null }));
  }
  if (key === 'btcQuote' && Array.isArray(b.data)) {
    b.data = b.data.map(({ tags, ...rest }) => rest);
  }
  if (key === 'categories' && Array.isArray(b.data)) {
    b.data = b.data.map(({ description, ...rest }) => rest);
  }
  return b;
}

fs.mkdirSync(cfg.fixturesDir, { recursive: true });
for (const key of wanted) {
  const file = path.join(cfg.fixturesDir, `${key}.json`);
  if (!ENDPOINTS[key]) { console.error(`unknown key ${key}`); continue; }
  if (fs.existsSync(file) && !force) { console.log(`skip ${key} (exists; --force to re-record)`); continue; }
  const res = await client.get(key, { maxWaitMs: 240_000, revalidate: false });
  const p = res.provenance;
  if (!res.data) {
    console.log(`FAIL ${key} ${p.endpoint} ${p.error?.kind} ${p.error?.message}`);
    continue;
  }
  // Reconstruct the body (status block is kept for realism; credit_count etc.).
  const body = trim(key, { data: res.data, status: { timestamp: p.cmcTimestamp, error_code: 0, credit_count: p.creditCount } });
  const cacheFile = fs.readdirSync(cfg.cacheDir).map((f) => path.join(cfg.cacheDir, f))
    .map((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } })
    .find((e) => e?.key === key && e?.endpoint === p.endpoint);
  const fixture = {
    key, endpoint: p.endpoint, recordedAt: p.fetchedAt, cmcTimestamp: p.cmcTimestamp, keyed: p.keyed,
    body: cacheFile ? trim(key, cacheFile.body) : body,
  };
  fs.writeFileSync(file, JSON.stringify(fixture) + "\n");
  console.log(`ok   ${key} ${p.endpoint} source=${p.source} attempts=${p.attempts} size=${fs.statSync(file).size}B`);
}
const s = client.stats();
console.log(`calls: live=${s.counters.liveCalls} ok=${s.counters.liveOk} rateLimited=${s.counters.rateLimitHits} busy=${s.counters.busyHits}`);

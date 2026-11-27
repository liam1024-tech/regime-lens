#!/usr/bin/env node
// One-shot snapshot for cron, e.g.:   7 * * * *  cd /path/to/app && npm run snapshot >> data/snapshot.log 2>&1
// Uses the same disk cache as the server, so fresh cached data costs zero API calls.
// Expired endpoints are refreshed live (within the rate budget); failures fall back to stale cache.
// Note: if the server is running at the same time, both share the anonymous rate limit unknowingly;
// the server's own refresher already snapshots hourly, so cron is for server-less deployments.
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createClient } from '../src/cmc.js';
import { createSnapshotStore } from '../src/snapshots.js';
import { takeSnapshot, seedHistory } from '../src/collect.js';

const cfg = loadConfig();
const mode = cfg.offline ? 'fixture' : cfg.keyed ? 'keyed' : 'keyless';
const client = createClient({
  baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, offline: cfg.offline, fixturesDir: cfg.fixturesDir,
  cacheDir: cfg.offline ? null : cfg.cacheDir, minSpacingMs: cfg.minSpacingMs, budgetPerMinute: cfg.budgetPerMinute,
  onCall: (c) => console.log(`  upstream ${c.endpoint} http=${c.httpStatus} error_code=${c.errorCode} ${c.outcome} ${c.durationMs}ms`),
});
const store = createSnapshotStore(cfg.offline ? path.join(cfg.dataDir, 'snapshots.fixture.jsonl') : cfg.snapshotFile);

const getOpts = { revalidate: false, maxWaitMs: 180_000 };
const seeded = await seedHistory(client, store, getOpts);
const snap = await takeSnapshot(client, store, { now: Date.now(), mode, getOpts });
console.log(JSON.stringify({
  at: new Date().toISOString(), mode, written: snap.written,
  seeded: { fng: seeded.fng, cmc100: seeded.cmc100 },
  metrics: snap.metrics, sources: snap.sources, store: store.stats(),
}, null, 1));

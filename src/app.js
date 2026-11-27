// Wires config -> client -> snapshot store, plus the budget-aware background refresher.
import path from 'node:path';
import { createClient, ENDPOINTS } from './cmc.js';
import { createSnapshotStore } from './snapshots.js';
import { CORE_KEYS, HISTORY_KEYS, takeSnapshot, seedHistory } from './collect.js';

/** @param {ReturnType<import('./config.js').loadConfig>} cfg */
export function createApp(cfg, { fetchImpl, now = () => Date.now() } = {}) {
  const client = createClient({
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    offline: cfg.offline,
    fixturesDir: cfg.fixturesDir,
    cacheDir: cfg.offline ? null : cfg.cacheDir,
    minSpacingMs: cfg.minSpacingMs,
    budgetPerMinute: cfg.budgetPerMinute,
    fetchImpl,
    now,
  });
  const mode = cfg.offline ? 'fixture' : cfg.keyed ? 'keyed' : 'keyless';
  // Fixture-mode history is kept apart so demo data never pollutes the real history.
  const store = createSnapshotStore(cfg.offline ? path.join(cfg.dataDir, 'snapshots.fixture.jsonl') : cfg.snapshotFile);

  const refresher = {
    enabled: cfg.refresh && !cfg.offline,
    tickMs: cfg.refreshTickMs,
    ticks: 0, refreshes: 0, skippedForBudget: 0, lastTickAt: null, lastRefreshed: null, lastSnapshotAttempt: null, lastError: null,
    timer: null,
  };

  /**
   * One refresher tick: refresh at most ONE expired endpoint (most overdue first, priority order
   * breaks ties), only when the rolling budget has room and no rate-limit cooldown is active.
   * Then, if this UTC hour has no snapshot yet and the core data is cached, write one.
   */
  async function tick() {
    refresher.ticks++;
    refresher.lastTickAt = new Date(now()).toISOString();
    try {
      const keys = [...CORE_KEYS, ...HISTORY_KEYS];
      const overdue = keys
        .map((k, i) => ({ k, i, ratio: Math.min(1e9, client.cacheAgeMs(k) / (ENDPOINTS[k].ttlSec * 1000)) }))
        .filter((x) => x.ratio >= 1)
        .sort((a, b) => b.ratio - a.ratio || a.i - b.i);
      const b = client.stats({ ledgerLimit: 0 }).budget;
      if (overdue.length) {
        // Keep one call of headroom for interactive misses.
        if (b.rateLimited || b.remainingThisMinute <= 1) refresher.skippedForBudget++;
        else {
          const { k } = overdue[0];
          await client.get(k, { revalidate: false, maxWaitMs: 10_000 });
          refresher.refreshes++;
          refresher.lastRefreshed = { key: k, at: new Date(now()).toISOString() };
          if (HISTORY_KEYS.includes(k)) await seedHistory(client, store, { cacheOnly: true });
        }
      }
      const coreCached = CORE_KEYS.every((k) => Number.isFinite(client.cacheAgeMs(k)));
      if (coreCached && !store.hasHour(now())) {
        refresher.lastSnapshotAttempt = new Date(now()).toISOString();
        // cacheOnly: snapshot from cache only (stale allowed) — never spends budget itself.
        await takeSnapshot(client, store, { now: now(), mode, getOpts: { cacheOnly: true } });
      }
    } catch (err) {
      refresher.lastError = String(err?.message || err);
    }
  }

  async function start() {
    if (cfg.offline) {
      await seedHistory(client, store);
      return;
    }
    // Seed from whatever history is already cached on disk (no network).
    await seedHistory(client, store, { cacheOnly: true }).catch(() => {});
    if (refresher.enabled) {
      const loop = async () => {
        await tick();
        refresher.timer = setTimeout(loop, refresher.tickMs);
        refresher.timer.unref?.();
      };
      refresher.timer = setTimeout(loop, 1000);
      refresher.timer.unref?.();
    }
  }

  function stop() { if (refresher.timer) clearTimeout(refresher.timer); }

  function refresherState() {
    const { timer, ...rest } = refresher;
    return rest;
  }

  return { cfg, client, store, mode, start, stop, tick, refresherState, now };
}

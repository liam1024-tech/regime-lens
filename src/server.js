// HTTP JSON API + static /public. Zero dependencies (node:http).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { ENDPOINTS } from './cmc.js';
import { gather, buildViews, CORE_KEYS, HISTORY_KEYS } from './collect.js';
import { SNAPSHOT_METRICS } from './snapshots.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

function sendJson(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(s);
}

function serveStatic(publicDir, urlPath, res) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return false; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(publicDir, '.' + rel);
  if (!file.startsWith(publicDir + path.sep) && file !== publicDir) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size });
  fs.createReadStream(file).pipe(res);
  return true;
}

let briefingModule; // undefined = not tried, null = absent
async function loadBriefing() {
  if (briefingModule !== undefined) return briefingModule;
  const p = path.join(path.dirname(fileURLToPath(import.meta.url)), 'briefing.js');
  briefingModule = fs.existsSync(p) ? await import(p) : null;
  return briefingModule;
}

/** @param {ReturnType<typeof createApp>} app */
export function createServer(app) {
  const { client, store, mode, cfg } = app;
  const viewOpts = { maxWaitMs: 8_000 };

  async function views() {
    const sources = await gather(client, [...CORE_KEYS, ...HISTORY_KEYS], viewOpts);
    return { sources, ...buildViews(sources, { store, now: app.now(), mode }) };
  }

  const routes = {
    '/healthz': async () => {
      const s = client.stats({ ledgerLimit: 0 });
      return [200, {
        ok: true, mode, uptimeSec: s.uptimeSec, rateLimited: s.budget.rateLimited,
        cachedEndpoints: s.cache.length, snapshots: store.stats(), refresher: app.refresherState(),
      }];
    },
    '/api/overview': async () => [200, (await views()).overview],
    '/api/breadth': async () => [200, (await views()).breadth],
    '/api/sectors': async (q) => {
      const v = (await views()).sectors;
      if (q.get('all') !== '1' && v.all) { const { all, ...rest } = v; return [200, { ...rest, allCount: all.length }]; }
      return [200, v];
    },
    '/api/quality': async () => [200, (await views()).quality],
    '/api/history': async (q) => {
      const days = Math.min(365, Math.max(1, Number(q.get('days')) || 30));
      const resolution = q.get('resolution') === 'raw' ? 'raw' : 'daily';
      const wanted = (q.get('metrics') || q.get('metric') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const metrics = wanted.length ? wanted.filter((m) => SNAPSHOT_METRICS.includes(m)) : SNAPSHOT_METRICS;
      const sinceMs = app.now() - days * 86400_000;
      const series = Object.fromEntries(metrics.map((m) => [m, store.series(m, { sinceMs, resolution })]));
      return [200, {
        generatedAt: new Date(app.now()).toISOString(), mode, days, resolution, metrics: series,
        store: store.stats(),
        origins: {
          snapshot: 'our own hourly snapshot (data/snapshots.jsonl), from CMC latest endpoints',
          seed: 'seeded from CMC historical endpoints (v3/fear-and-greed/historical, v3/index/cmc100-historical)',
        },
      }];
    },
    '/api/provenance': async (q) => {
      const s = client.stats({ ledgerLimit: Math.min(200, Number(q.get('limit')) || 50) });
      return [200, {
        generatedAt: new Date(app.now()).toISOString(),
        ...s,
        refresher: app.refresherState(),
        snapshots: store.stats(),
        endpoints: Object.entries(ENDPOINTS).map(([key, d]) => ({
          key, path: d.path, defaultQuery: d.query ?? null, ttlSec: d.ttlSec, cadenceSec: d.cadenceSec, zh: d.zh,
          keyless: true, timestampField: d.tsNote ?? null,
        })),
      }];
    },
    '/api/briefing': async (q) => {
      const mod = await loadBriefing();
      if (!mod?.buildBriefing) {
        return [501, { status: 'pending', zhMessage: '每日简报模块开发中', enMessage: 'Briefing module (src/briefing.js) not implemented yet' }];
      }
      const v = await views();
      return [200, await mod.buildBriefing({ ...v, store, client, now: app.now(), mode, query: Object.fromEntries(q) })];
    },
  };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS' });
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
    const handler = routes[url.pathname.replace(/\/+$/, '') || '/'];
    if (handler) {
      try {
        const [status, body] = await handler(url.searchParams);
        return sendJson(res, status, body);
      } catch (err) {
        console.error(`[server] ${url.pathname} failed:`, err?.stack || err);
        return sendJson(res, 500, { error: 'internal error', message: String(err?.message || err) });
      }
    }
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found', routes: Object.keys(routes) });
    if (serveStatic(cfg.publicDir, url.pathname, res)) return;
    sendJson(res, 404, { error: 'not found' });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = loadConfig();
  const app = createApp(cfg);
  await app.start();
  const server = createServer(app);
  server.listen(cfg.port, cfg.host, () => {
    // Never print the key; only whether one is configured.
    console.log(`[regime-lens] http://localhost:${cfg.port}  mode=${app.mode}  refresher=${app.refresherState().enabled ? 'on' : 'off'}  data=${cfg.dataDir}`);
  });
  const shutdown = () => { app.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

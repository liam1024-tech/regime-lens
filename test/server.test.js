// End-to-end over HTTP in offline fixture mode (no network).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';

let server, base;
before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-srv-'));
  const cfg = loadConfig({ CMC_OFFLINE: '1', DATA_DIR: dataDir, PORT: '0' });
  const app = createApp(cfg, { fetchImpl: async () => { throw new Error('network must not be used offline'); } });
  await app.start();
  server = createServer(app);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };

test('/healthz', async () => {
  const { status, body } = await get('/healthz');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'fixture');
});

test('/api/overview has every block with provenance source fixture/derived', async () => {
  const { status, body } = await get('/api/overview');
  assert.equal(status, 200);
  for (const k of ['regime', 'fearGreed', 'altseason', 'dominance', 'market', 'cmc100', 'breadth', 'divergence', 'quality']) assert.ok(body[k], k);
  assert.equal(body.fearGreed.provenance.source, 'fixture');
  assert.equal(body.dominance.provenance.source, 'fixture');
  assert.equal(body.cmc100.provenance.source, 'fixture');
  assert.equal(body.altseason.official.provenance.source, 'fixture');
  assert.equal(body.altseason.derived.derived, true);
  assert.equal(body.altseason.derived.provenance.source, 'derived');
  assert.ok(['风险偏好', '中性', '避险'].includes(body.regime.zh));
  assert.equal(typeof body.quality.score, 'number');
});

test('/api/breadth, /api/sectors, /api/quality', async () => {
  const b = await get('/api/breadth');
  assert.equal(b.status, 200);
  assert.ok(b.body.advancersPct['24h'] >= 0);
  const s = await get('/api/sectors');
  assert.equal(s.status, 200);
  assert.ok(s.body.leaders.length > 0);
  assert.equal(s.body.all, undefined);
  const sAll = await get('/api/sectors?all=1');
  assert.ok(Array.isArray(sAll.body.all));
  const q = await get('/api/quality');
  assert.equal(q.status, 200);
  assert.ok(q.body.checks.length > 5);
  assert.ok(q.body.checks.every((c) => ['ok', 'warn', 'fail'].includes(c.severity)));
});

test('/api/history is seeded from fixtures', async () => {
  const { status, body } = await get('/api/history?metrics=fng,cmc100&days=365');
  assert.equal(status, 200);
  assert.ok(body.metrics.fng.length > 1);
  assert.equal(body.metrics.fng[0].origin, 'seed');
});

test('/api/provenance, /api/briefing, 404s, static', async () => {
  const p = await get('/api/provenance');
  assert.equal(p.status, 200);
  assert.equal(p.body.mode, 'fixture');
  assert.ok(p.body.endpoints.length >= 9);
  const br = await get('/api/briefing?engine=template');
  assert.equal(br.status, 200);
  assert.equal(br.body.engine, 'template');
  assert.equal(br.body.mode, 'fixture');
  assert.deepEqual(br.body.sections.map((s) => s.id), ['summary', 'market', 'breadth', 'sectors', 'quality', 'risk']);
  assert.match(br.body.sections.find((s) => s.id === 'quality').body, /离线/);
  assert.equal((await get('/api/nope')).status, 404);
  const idx = await get('/');
  assert.equal(idx.status, 200);
  assert.match(idx.body, /Regime Lens/);
  assert.equal((await get('/../package.json')).status, 404);
});

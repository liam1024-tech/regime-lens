import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSnapshotStore } from '../src/snapshots.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rl-snap-')), 'snapshots.jsonl');

test('one snapshot per hour, append-only, reloads from disk', () => {
  const f = tmpFile();
  const s = createSnapshotStore(f);
  assert.equal(s.addSnapshot({ ts: '2026-11-27T16:05:00.000Z', mode: 'keyless', metrics: { fng: 9, bogus: 1 }, sources: {} }), true);
  assert.equal(s.addSnapshot({ ts: '2026-11-27T16:45:00.000Z', mode: 'keyless', metrics: { fng: 10 }, sources: {} }), false);
  assert.equal(s.addSnapshot({ ts: '2026-11-27T17:01:00.000Z', mode: 'keyless', metrics: { fng: 11 }, sources: {} }), true);
  const again = createSnapshotStore(f);
  assert.deepEqual(again.series('fng').map((p) => p.value), [9, 11]);
  assert.equal(again.latestSnapshot().metrics.bogus, undefined);
  assert.equal(fs.readFileSync(f, 'utf8').trim().split('\n').length, 2);
});

test('seeding F&G (unix seconds) and CMC100 history is idempotent', () => {
  const s = createSnapshotStore(tmpFile());
  const fng = [{ timestamp: '1795651200', value: 10 }, { timestamp: '1795564800', value: 9 }];
  assert.equal(s.seedFng(fng, 'e'), 2);
  assert.equal(s.seedFng(fng, 'e'), 0);
  assert.equal(s.seedCmc100([{ update_time: '2026-11-26T00:00:00.000Z', value: 180.5 }], 'e'), 1);
  assert.equal(s.series('fng')[0].origin, 'seed');
  assert.equal(s.series('cmc100')[0].value, 180.5);
});

test('compare vs yesterday uses nearest point within tolerance', () => {
  const s = createSnapshotStore(tmpFile());
  s.addSnapshot({ ts: '2026-11-26T15:00:00.000Z', mode: 'keyless', metrics: { btcDominance: 58.0 }, sources: {} });
  const now = Date.parse('2026-11-27T16:00:00.000Z');
  const c = s.compare('btcDominance', 58.5, now);
  assert.equal(c.yesterday.value, 58.0);
  assert.equal(c.deltaVsYesterday, 0.5);
  assert.equal(c.weekAgo, null);
  assert.equal(s.compare('fng', 9, now).yesterday, null);
});

test('daily resolution keeps one point per day, snapshot beats seed', () => {
  const s = createSnapshotStore(tmpFile());
  s.seedFng([{ timestamp: String(Date.parse('2026-11-27T00:00:00Z') / 1000), value: 8 }], 'e');
  s.addSnapshot({ ts: '2026-11-27T10:00:00.000Z', mode: 'keyless', metrics: { fng: 9 }, sources: {} });
  const d = s.series('fng', { resolution: 'daily' });
  assert.equal(d.length, 1);
  assert.equal(d[0].value, 9);
  assert.equal(d[0].origin, 'snapshot');
});

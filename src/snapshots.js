// Append-only snapshot store (JSON Lines) so the app accumulates its own regime history.
//
// Line types:
//   {"type":"snapshot","ts":ISO,"bucket":"YYYY-MM-DDTHH","mode":"keyless|keyed|fixture","metrics":{...},"sources":{key:{cmcTimestamp,source}}}
//   {"type":"seed","ts":ISO,"bucket":"YYYY-MM-DD","metric":"fng|cmc100","value":number,"endpoint":"..."}
// At most one snapshot per UTC hour and one seed per metric per UTC day (first write wins; file is never rewritten).
import fs from 'node:fs';
import path from 'node:path';

export const SNAPSHOT_METRICS = [
  'fng', 'btcDominance', 'ethDominance', 'totalMarketCap', 'totalVolume24h', 'cmc100',
  'altseasonOfficial', 'altseasonDerived', 'advancersPct24h', 'advancersPct7d', 'median24h', 'median7d',
  'regimeScore', 'qualityScore',
];

const hourBucket = (t) => new Date(t).toISOString().slice(0, 13);
const dayBucket = (t) => new Date(t).toISOString().slice(0, 10);

/** @param {string} file */
export function createSnapshotStore(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  /** @type {any[]} */
  const rows = [];
  const keys = new Set();
  const keyOf = (r) => (r.type === 'seed' ? `seed:${r.metric}:${r.bucket}` : `snap:${r.bucket}`);
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); rows.push(r); keys.add(keyOf(r)); } catch { /* skip corrupt line */ }
    }
  }

  function append(r) {
    const k = keyOf(r);
    if (keys.has(k)) return false;
    fs.appendFileSync(file, JSON.stringify(r) + '\n');
    rows.push(r);
    keys.add(k);
    return true;
  }

  /** Record a snapshot for the current hour. Returns false if this hour already has one. */
  function addSnapshot({ ts, mode, metrics, sources }) {
    const clean = {};
    for (const m of SNAPSHOT_METRICS) if (Number.isFinite(metrics[m])) clean[m] = metrics[m];
    return append({ type: 'snapshot', ts, bucket: hourBucket(ts), mode, metrics: clean, sources });
  }

  /** Seed daily F&G points from v3/fear-and-greed/historical data. */
  function seedFng(data, endpoint) {
    let n = 0;
    for (const d of Array.isArray(data) ? data : []) {
      const t = Number(d.timestamp) * (Number(d.timestamp) < 1e12 ? 1000 : 1);
      const v = Number(d.value);
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
      if (append({ type: 'seed', ts: new Date(t).toISOString(), bucket: dayBucket(t), metric: 'fng', value: v, endpoint })) n++;
    }
    return n;
  }

  /** Seed daily CMC100 values from v3/index/cmc100-historical data. */
  function seedCmc100(data, endpoint) {
    let n = 0;
    for (const d of Array.isArray(data) ? data : []) {
      const raw = d.update_time ?? d.timestamp ?? d.last_update;
      const t = typeof raw === 'string' && !/^\d+$/.test(raw) ? Date.parse(raw) : Number(raw) * (Number(raw) < 1e12 ? 1000 : 1);
      const v = Number(d.value ?? d.index_value);
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
      if (append({ type: 'seed', ts: new Date(t).toISOString(), bucket: dayBucket(t), metric: 'cmc100', value: v, endpoint })) n++;
    }
    return n;
  }

  /**
   * Time series for a metric, merged from snapshots and seeds.
   * @param {string} metric
   * @param {{sinceMs?:number, resolution?:'raw'|'daily'}} [o]
   * @returns {{ts:string, value:number, origin:'snapshot'|'seed'}[]}
   */
  function series(metric, { sinceMs = 0, resolution = 'raw' } = {}) {
    const pts = [];
    for (const r of rows) {
      if (Date.parse(r.ts) < sinceMs) continue;
      if (r.type === 'snapshot' && Number.isFinite(r.metrics?.[metric])) pts.push({ ts: r.ts, value: r.metrics[metric], origin: 'snapshot' });
      else if (r.type === 'seed' && r.metric === metric) pts.push({ ts: r.ts, value: r.value, origin: 'seed' });
    }
    pts.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    if (resolution !== 'daily') return pts;
    const byDay = new Map();
    for (const p of pts) {
      const d = p.ts.slice(0, 10);
      const prev = byDay.get(d);
      // last point of the day wins; a snapshot beats a seed for the same day
      if (!prev || p.origin === 'snapshot' || prev.origin === 'seed') byDay.set(d, { ...p, ts: p.ts });
    }
    return [...byDay.values()];
  }

  /** Point closest to targetMs within toleranceMs, or null. */
  function nearest(metric, targetMs, toleranceMs = 6 * 3600_000) {
    let best = null;
    for (const p of series(metric)) {
      const d = Math.abs(Date.parse(p.ts) - targetMs);
      if (d <= toleranceMs && (!best || d < best.d)) best = { ...p, d };
    }
    if (!best) return null;
    const { d, ...rest } = best;
    return { ...rest, offsetSec: Math.round(d / 1000) };
  }

  /** Compare current value with ~24h ago (and ~7d ago) from our own history. */
  function compare(metric, current, nowMs) {
    const y = nearest(metric, nowMs - 86400_000, 6 * 3600_000);
    const w = nearest(metric, nowMs - 7 * 86400_000, 18 * 3600_000);
    const delta = (ref) => (ref && Number.isFinite(current) ? Number((current - ref.value).toFixed(4)) : null);
    return { metric, current: Number.isFinite(current) ? current : null, yesterday: y, deltaVsYesterday: delta(y), weekAgo: w, deltaVsWeekAgo: delta(w) };
  }

  function latestSnapshot() {
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].type === 'snapshot') return rows[i];
    return null;
  }

  function stats() {
    const snaps = rows.filter((r) => r.type === 'snapshot');
    const seeds = rows.filter((r) => r.type === 'seed');
    return {
      file: path.basename(file),
      snapshots: snaps.length, seeds: seeds.length,
      firstSnapshot: snaps[0]?.ts ?? null, lastSnapshot: snaps.at(-1)?.ts ?? null,
    };
  }

  return { addSnapshot, seedFng, seedCmc100, series, nearest, compare, latestSnapshot, stats, hasHour: (t) => keys.has(`snap:${hourBucket(t)}`) };
}

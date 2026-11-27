import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runQualityChecks, scoreOf } from '../src/quality.js';
import { sampleListings, sampleGlobal, prov } from './helpers.js';

const NOW = Date.parse('2026-11-27T16:12:00.000Z');
const byId = (r, id) => r.checks.find((c) => c.id === id);

function baseSources(over = {}) {
  return {
    global: { data: sampleGlobal(), provenance: prov() },
    fng: { data: { value: 9, value_classification: 'Extreme fear', update_time: '2026-11-27T16:08:00.000Z' }, provenance: prov({ cmcTimestamp: '2026-11-27T16:08:00.000Z', cadenceSec: 3600 }) },
    listings: { data: sampleListings(), provenance: prov({ cmcTimestamp: '2026-11-27T16:00:00.000Z' }) },
    ...over,
  };
}

test('score formula: weighted mean of ok=1 warn=0.5 fail=0', () => {
  assert.equal(scoreOf([{ weight: 3, severity: 'ok' }, { weight: 1, severity: 'fail' }]), 75);
  assert.equal(scoreOf([{ weight: 2, severity: 'warn' }]), 50);
  assert.equal(scoreOf([]), null);
});

test('BTC dominance reconciliation: ok within 0.5pp, fail beyond 1.5pp', () => {
  // BTC mc 1200e9 / total 2050e9 = 58.54% vs global 58.5 -> ok
  const r = runQualityChecks({ sources: baseSources(), now: NOW });
  const c = byId(r, 'consistency.btc_dominance');
  assert.equal(c.severity, 'ok');
  assert.ok(c.details.maxAbsDiffPp < 0.5);
  assert.match(c.zhMessage, /BTC 市占率/);

  const bad = runQualityChecks({ sources: baseSources({ global: { data: sampleGlobal({ btc_dominance: 62 }), provenance: prov() } }), now: NOW });
  assert.equal(byId(bad, 'consistency.btc_dominance').severity, 'fail');
});

test('freshness vs cadence: ok / warn / fail and fixture downgrade', () => {
  const old = (ts) => baseSources({ global: { data: sampleGlobal(), provenance: prov({ cmcTimestamp: ts, cadenceSec: 300 }) } });
  assert.equal(byId(runQualityChecks({ sources: old('2026-11-27T16:05:00.000Z'), now: NOW }), 'freshness.global').severity, 'ok');
  assert.equal(byId(runQualityChecks({ sources: old('2026-11-27T15:50:00.000Z'), now: NOW }), 'freshness.global').severity, 'warn');
  assert.equal(byId(runQualityChecks({ sources: old('2026-11-27T10:00:00.000Z'), now: NOW }), 'freshness.global').severity, 'fail');
  assert.equal(byId(runQualityChecks({ sources: old('2026-11-27T10:00:00.000Z'), now: NOW, mode: 'fixture' }), 'freshness.global').severity, 'warn');
});

test('stale and error serving are flagged', () => {
  const r = runQualityChecks({
    sources: baseSources({
      fng: { data: { value: 9, value_classification: 'Extreme fear', update_time: '2026-11-27T16:08:00.000Z' }, provenance: prov({ source: 'stale', stale: true, staleReason: 'upstream_rate_limited', cadenceSec: 3600 }) },
      cmc100: { data: null, provenance: { source: 'error', endpoint: '/public-api/v3/index/cmc100-latest', error: { message: 'limit' } } },
    }),
    now: NOW,
  });
  assert.equal(byId(r, 'serving.fng').severity, 'warn');
  assert.equal(byId(r, 'serving.cmc100').severity, 'fail');
  assert.ok(r.score < 100);
});

test('F&G range and classification consistency', () => {
  const mk = (value, cls) => runQualityChecks({ sources: { fng: { data: { value, value_classification: cls, update_time: '2026-11-27T16:08:00.000Z' }, provenance: prov({ cadenceSec: 3600 }) } }, now: NOW });
  assert.equal(byId(mk(9, 'Extreme fear'), 'validity.fng_range').severity, 'ok');
  assert.equal(byId(mk(9, 'Greed'), 'validity.fng_range').severity, 'warn');
  assert.equal(byId(mk(140, 'Greed'), 'validity.fng_range').severity, 'fail');
});

test('CMC100 weights must sum to ~100 (fractions or percent)', () => {
  const mk = (weights) => runQualityChecks({
    sources: { cmc100: { data: { value: 200, constituents: weights.map((w, i) => ({ symbol: 'S' + i, weight: w })) }, provenance: prov() } }, now: NOW,
  });
  assert.equal(byId(mk([0.6, 0.4]), 'consistency.cmc100_weights').severity, 'ok');
  assert.equal(byId(mk([60, 40]), 'consistency.cmc100_weights').severity, 'ok');
  assert.equal(byId(mk([60, 30]), 'consistency.cmc100_weights').severity, 'fail');
});

test('categories sanity flags invalid num_tokens', () => {
  const r = runQualityChecks({
    sources: { categories: { data: [{ name: 'a', num_tokens: 10, avg_price_change: 1 }, { name: 'b', num_tokens: -1, avg_price_change: 1 }], provenance: prov() } }, now: NOW,
  });
  assert.equal(byId(r, 'validity.categories').severity, 'fail');
});

test('BTC price cross-check between listings and v3 quotes', () => {
  const quote = (price) => ({ data: [{ id: 1, symbol: 'BTC', quote: [{ symbol: 'USD', price, last_updated: '2026-11-27T16:00:00.000Z' }] }], provenance: prov() });
  assert.equal(byId(runQualityChecks({ sources: baseSources({ btcQuote: quote(60010) }), now: NOW }), 'consistency.btc_price').severity, 'ok');
  assert.equal(byId(runQualityChecks({ sources: baseSources({ btcQuote: quote(66000) }), now: NOW }), 'consistency.btc_price').severity, 'fail');
});

test('every check has bilingual messages and a valid severity', () => {
  const r = runQualityChecks({ sources: baseSources(), now: NOW });
  for (const c of r.checks) {
    assert.ok(['ok', 'warn', 'fail'].includes(c.severity), c.id);
    assert.ok(c.zhMessage && c.enMessage, c.id);
  }
  assert.ok(r.score >= 0 && r.score <= 100);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  median, computeBreadth, deriveAltseason, computeSectorRotation, classifyRegime, sentimentBreadthDivergence,
  isStablecoin, isPegged, fngZh, zscores,
} from '../src/metrics.js';
import { asset, sampleListings } from './helpers.js';

test('median handles odd/even/empty and ignores non-finite', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([NaN, 5]), 5);
});

test('centeredRanks maps to [-1,1] with ties averaged', async () => {
  const { centeredRanks } = await import('../src/metrics.js');
  assert.deepEqual(centeredRanks([10, 20, 30]), [-1, 0, 1]);
  assert.deepEqual(centeredRanks([5, 5, 1000]), [-0.5, -0.5, 1]);
  assert.deepEqual(centeredRanks([7]), [0]);
});

test('zscores are 0 when there is no variance', () => {
  assert.deepEqual(zscores([2, 2, 2]), [0, 0, 0]);
  const z = zscores([1, 2, 3]);
  assert.ok(Math.abs(z[0] + 1) < 1e-9 && Math.abs(z[2] - 1) < 1e-9);
});

test('stablecoin and pegged detection', () => {
  assert.ok(isStablecoin(asset(1, 'USDT', { tags: ['stablecoin'] })));
  assert.ok(isStablecoin(asset(1, 'USDE', { tags: ['usd-stablecoin'] })));
  assert.ok(!isStablecoin(asset(1, 'ETH')));
  assert.ok(isPegged(asset(1, 'WBTC')));
  assert.ok(isPegged(asset(1, 'FOO', { tags: ['wrapped-tokens'] })));
  assert.ok(!isPegged(asset(1, 'LDO', { tags: ['liquid-staking-derivatives'] })));
  assert.ok(isPegged(asset(1, 'STETH')));
  assert.ok(!isPegged(asset(1, 'SOL')));
});

test('breadth excludes stablecoins and pegged tokens', () => {
  const b = computeBreadth(sampleListings());
  assert.equal(b.universe.used, 5); // BTC ETH SOL DOGE ADA
  assert.deepEqual(b.universe.excluded.stablecoins, ['USDT']);
  assert.deepEqual(b.universe.excluded.pegged, ['WBTC']);
  // 24h: BTC+1 ETH+2 SOL-1 DOGE+5 ADA-2 -> 3/5 advancers
  assert.equal(b.advancersPct['24h'], 60);
  assert.equal(b.median['24h'], 1);
  assert.equal(b.median['7d'], 2);
});

test('breadth cap-weighted vs equal-weighted gap and concentration signal', () => {
  const b = computeBreadth(sampleListings());
  // 7d cap-weighted ≈ (1200*2 + 200*5 + 80*-3 + 20*10 + 15*-4) / 1515 = 3300/1515 = 2.178
  assert.equal(b.weighted['7d'].capWeighted, 2.18);
  assert.equal(b.weighted['7d'].equalWeighted, 2); // (2+5-3+10-4)/5
  assert.equal(b.weighted['7d'].signal, 'balanced');

  const narrow = [asset(1, 'BTC', { id: 1, mc: 1000e9, p7: 10 }), asset(2, 'A', { mc: 1e9, p7: -10 }), asset(3, 'B', { mc: 1e9, p7: -10 })];
  const n = computeBreadth(narrow);
  assert.equal(n.weighted['7d'].signal, 'concentrated');
  assert.equal(n.concentration.zh, '大盘股主导（集中）');

  const broad = [asset(1, 'BTC', { id: 1, mc: 1000e9, p7: -5 }), asset(2, 'A', { mc: 1e9, p7: 10 }), asset(3, 'B', { mc: 1e9, p7: 10 })];
  assert.equal(computeBreadth(broad).weighted['7d'].signal, 'broad');
});

test('breadth respects topN by cmc_rank', () => {
  const rows = [asset(3, 'C', { p24: -1 }), asset(1, 'BTC', { id: 1, p24: 1 }), asset(2, 'B', { p24: 1 })];
  const b = computeBreadth(rows, { topN: 2 });
  assert.equal(b.universe.used, 2);
  assert.equal(b.advancersPct['24h'], 100);
});

test('derived altseason: share of ex-BTC, ex-stable, ex-pegged assets beating BTC over 90d', () => {
  const a = deriveAltseason(sampleListings());
  // universe: ETH(20) SOL(5) DOGE(30) ADA(-20); BTC 90d = 10 -> ETH, DOGE beat -> 2/4 = 50
  assert.equal(a.value, 50);
  assert.equal(a.label, 'neutral');
  assert.equal(a.derived, true);
  assert.equal(a.inputs.btcChangePct, 10);
  assert.equal(a.inputs.topOutperformers[0].symbol, 'DOGE');
});

test('derived altseason thresholds and missing BTC', () => {
  const alts = [asset(1, 'BTC', { id: 1, p90: 0 }), ...[2, 3, 4, 5].map((r) => asset(r, 'A' + r, { p90: 5 }))];
  assert.equal(deriveAltseason(alts).label, 'altcoin_season');
  const btcSeason = [asset(1, 'BTC', { id: 1, p90: 50 }), ...[2, 3, 4, 5].map((r) => asset(r, 'A' + r, { p90: 5 }))];
  assert.equal(deriveAltseason(btcSeason).label, 'bitcoin_season');
  assert.equal(deriveAltseason([asset(2, 'ETH')]).value, null);
});

test('sector rotation ranks by relative strength and flags small samples', () => {
  const cats = [
    { id: 'a', name: 'AI', num_tokens: 50, avg_price_change: 6, market_cap: 1e9, market_cap_change: 5, volume_change: 20 },
    { id: 'b', name: 'Meme', num_tokens: 100, avg_price_change: -3, market_cap: 2e9, market_cap_change: -2, volume_change: -5 },
    { id: 'c', name: 'Tiny', num_tokens: 2, avg_price_change: 40, market_cap: 1e9, market_cap_change: 30, volume_change: 100 },
    { id: 'd', name: 'L1', num_tokens: 30, avg_price_change: 1, market_cap: 5e9, market_cap_change: 1, volume_change: 0 },
    { id: 'e', name: 'Dust', num_tokens: 30, avg_price_change: 99, market_cap: 1e3, market_cap_change: 1, volume_change: 0 },
    { id: 'f', name: 'NoData', num_tokens: 30, avg_price_change: null, market_cap: 5e9 },
    { id: 'g', name: 'Pumped', num_tokens: 200, avg_price_change: 340, market_cap: 1e9, market_cap_change: 0.1, volume_change: 30 },
  ];
  const r = computeSectorRotation(cats, { marketChangePct: 1 });
  assert.equal(r.universe.ranked, 5); // Dust below min cap, NoData lacks change
  assert.equal(r.all.find((x) => x.name === 'Tiny').smallSample, true);
  const pumped = r.all.find((x) => x.name === 'Pumped');
  assert.equal(pumped.distorted, true); // equal-weighted mean driven by an outlier
  assert.ok(!r.leaders.some((x) => x.name === 'Pumped' || x.name === 'Tiny'));
  assert.equal(r.universe.eligible, 3);
  assert.equal(r.leaders[0].name, 'AI'); // leaders exclude small samples
  assert.equal(r.laggards[0].name, 'Meme');
  assert.equal(r.all.find((x) => x.name === 'AI').relativeStrengthPp, 5);
  assert.equal(r.benchmark.source, 'global_total_market_cap_24h');
  const r2 = computeSectorRotation(cats);
  assert.equal(r2.benchmark.source, 'median_category');
});

test('regime classification: risk-on, risk-off, neutral, and weight renormalisation', () => {
  const on = classifyRegime({ fng: 80, advancersPct24h: 80, totalMcapChange24h: 4, btcDomChange24h: -0.5 });
  assert.equal(on.label, 'risk_on');
  assert.equal(on.zh, '风险偏好');
  assert.equal(on.coverage, 1);

  const off = classifyRegime({ fng: 10, advancersPct24h: 20, totalMcapChange24h: -6, btcDomChange24h: 1 });
  assert.equal(off.label, 'risk_off');
  assert.equal(off.zh, '避险');
  // sentiment -0.8*.3 + breadth -0.6*.3 + momentum -1*.25 + dominance -1*.15 = -0.82
  assert.equal(off.score, -0.82);

  const mid = classifyRegime({ fng: 50, advancersPct24h: 55, totalMcapChange24h: 0.5, btcDomChange24h: 0 });
  assert.equal(mid.label, 'neutral');

  const partial = classifyRegime({ fng: 90, advancersPct24h: null, totalMcapChange24h: null, btcDomChange24h: null });
  assert.equal(partial.coverage, 0.3);
  assert.equal(partial.score, 0.8);
  assert.equal(partial.label, 'risk_on');

  const none = classifyRegime({});
  assert.equal(none.label, null);
  assert.equal(none.zh, '数据不足');
});

test('sentiment vs breadth divergence', () => {
  assert.equal(sentimentBreadthDivergence({ fng: 10, advancersPct: 70 }).signal, 'bullish_divergence');
  assert.equal(sentimentBreadthDivergence({ fng: 85, advancersPct: 30 }).signal, 'bearish_divergence');
  assert.equal(sentimentBreadthDivergence({ fng: 50, advancersPct: 55 }).signal, 'aligned');
  assert.equal(sentimentBreadthDivergence({ fng: null, advancersPct: 55 }).signal, null);
});

test('fng Chinese bands', () => {
  assert.equal(fngZh(9), '极度恐惧');
  assert.equal(fngZh(30), '恐惧');
  assert.equal(fngZh(50), '中性');
  assert.equal(fngZh(60), '贪婪');
  assert.equal(fngZh(90), '极度贪婪');
  assert.equal(fngZh(null), null);
});

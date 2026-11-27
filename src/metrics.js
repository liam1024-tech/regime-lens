// Pure, side-effect-free analytics over CMC payloads. Every function documents its rule and
// returns its inputs alongside the result so the UI/briefing can show "why".
// No network, no clock reads (pass `now` where needed) -> fully unit-testable.

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 2) => (v === null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

export function median(values) {
  const a = values.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function mean(values) {
  const a = values.filter((v) => Number.isFinite(v));
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
}

function stdev(values) {
  const a = values.filter((v) => Number.isFinite(v));
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
}

/** z-score normaliser; returns 0 for every element when variance is zero/undefined. */
export function zscores(values) {
  const m = mean(values);
  const sd = stdev(values);
  return values.map((v) => (Number.isFinite(v) && sd ? (v - m) / sd : 0));
}

// ---------------------------------------------------------------------------------------------
// Asset filters
// ---------------------------------------------------------------------------------------------

/** Symbols treated as BTC/ETH wrappers or liquid-staking derivatives (they mirror their base asset). */
export const PEGGED_SYMBOLS = new Set([
  'WBTC', 'CBBTC', 'BTCB', 'LBTC', 'SOLVBTC', 'TBTC', 'WETH', 'STETH', 'WSTETH', 'WEETH', 'RETH', 'CBETH', 'METH',
  'EZETH', 'RSETH', 'BETH', 'WBETH', 'JITOSOL', 'MSOL', 'BNSOL', 'STSOL', 'WTRX', 'XAUT', 'PAXG',
]);

const tagsOf = (a) => (Array.isArray(a?.tags) ? a.tags.map((t) => (typeof t === 'string' ? t : t?.slug || '')).map((t) => t.toLowerCase()) : []);

export function isStablecoin(a) {
  return tagsOf(a).some((t) => t === 'stablecoin' || t.endsWith('-stablecoin') || t === 'usd-stablecoin' || t === 'fiat-stablecoin');
}

/** Wrapped / bridged / liquid-staking / commodity-backed tokens that mirror another asset's price. */
export function isPegged(a) {
  if (PEGGED_SYMBOLS.has(String(a?.symbol || '').toUpperCase())) return true;
  // Note: the 'liquid-staking-derivatives' tag is NOT used — CMC applies it to LST *protocol* tokens
  // (LDO, JTO), which trade freely; actual LST receipt tokens are matched by symbol above.
  return tagsOf(a).some((t) => t === 'wrapped-tokens' || t === 'tokenized-gold');
}

export const usd = (a) => a?.quote?.USD ?? (Array.isArray(a?.quote) ? a.quote.find((q) => q.symbol === 'USD') : null) ?? {};

// ---------------------------------------------------------------------------------------------
// Breadth
// ---------------------------------------------------------------------------------------------

/**
 * Market breadth over the top-N listings (by CMC rank), excluding stablecoins and pegged tokens,
 * whose ~0% moves would otherwise dilute every breadth statistic.
 *
 * - advancersPct{24h,7d,30d}: % of assets with positive change over the window
 * - median{24h,7d,30d}:       median % change
 * - capWeighted / equalWeighted 24h & 7d returns, and gap = capWeighted - equalWeighted (pp)
 *   gap > +2pp  -> 'concentrated'  (large caps carry the market; narrow rally / broad sell-off of small caps)
 *   gap < -2pp  -> 'broad'         (small caps outperform large caps; broadening participation)
 *   otherwise   -> 'balanced'
 *
 * @param {any[]} listings
 * @param {{topN?:number, gapThresholdPp?:number}} [o]
 */
export function computeBreadth(listings, { topN = 200, gapThresholdPp = 2 } = {}) {
  const all = Array.isArray(listings) ? [...listings] : [];
  all.sort((a, b) => (num(a.cmc_rank) ?? 1e9) - (num(b.cmc_rank) ?? 1e9));
  const top = all.slice(0, topN);
  const excluded = { stablecoins: [], pegged: [] };
  const universe = [];
  for (const a of top) {
    if (isStablecoin(a)) excluded.stablecoins.push(a.symbol);
    else if (isPegged(a)) excluded.pegged.push(a.symbol);
    else universe.push(a);
  }

  const windows = ['24h', '7d', '30d'];
  const out = {
    universe: { requested: topN, received: top.length, used: universe.length, excluded },
    advancersPct: {}, decliners: {}, advancers: {}, median: {}, missing: {},
  };
  for (const w of windows) {
    const vals = universe.map((a) => num(usd(a)[`percent_change_${w}`]));
    const valid = vals.filter((v) => v !== null);
    out.missing[w] = vals.length - valid.length;
    out.advancers[w] = valid.filter((v) => v > 0).length;
    out.decliners[w] = valid.filter((v) => v < 0).length;
    out.advancersPct[w] = valid.length ? round((100 * out.advancers[w]) / valid.length, 1) : null;
    out.median[w] = round(median(valid), 2);
  }

  const weighted = {};
  for (const w of ['24h', '7d']) {
    let capSum = 0, capRet = 0;
    const eq = [];
    for (const a of universe) {
      const q = usd(a);
      const r = num(q[`percent_change_${w}`]);
      const mc = num(q.market_cap);
      if (r === null) continue;
      eq.push(r);
      if (mc && mc > 0) { capSum += mc; capRet += mc * r; }
    }
    const cw = capSum ? capRet / capSum : null;
    const ew = mean(eq);
    const gap = cw !== null && ew !== null ? cw - ew : null;
    weighted[w] = {
      capWeighted: round(cw, 2), equalWeighted: round(ew, 2), gapPp: round(gap, 2),
      signal: gap === null ? null : gap > gapThresholdPp ? 'concentrated' : gap < -gapThresholdPp ? 'broad' : 'balanced',
    };
  }
  out.weighted = weighted;
  const s = weighted['7d'].signal;
  out.concentration = {
    signal: s,
    zh: s === 'concentrated' ? '大盘股主导（集中）' : s === 'broad' ? '中小市值跑赢（扩散）' : s === 'balanced' ? '大小市值同步' : '数据不足',
    rule: `7d cap-weighted minus equal-weighted return; > +${gapThresholdPp}pp concentrated, < -${gapThresholdPp}pp broad`,
  };
  return out;
}

// ---------------------------------------------------------------------------------------------
// Derived altcoin season
// ---------------------------------------------------------------------------------------------

/**
 * Transparent, DERIVED altcoin-season reading (not CMC's official index):
 * share of the top-100 non-stablecoin, non-pegged assets (BTC excluded) whose 90-day % change
 * beats BTC's 90-day % change, scaled 0-100.
 * >= 75 -> 'altcoin_season' (山寨季), <= 25 -> 'bitcoin_season' (比特币季), otherwise 'neutral'.
 */
export function deriveAltseason(listings, { topN = 100, window = '90d' } = {}) {
  const all = Array.isArray(listings) ? [...listings] : [];
  all.sort((a, b) => (num(a.cmc_rank) ?? 1e9) - (num(b.cmc_rank) ?? 1e9));
  const btc = all.find((a) => a.symbol === 'BTC' && (a.id === 1 || a.id === undefined));
  const btcChange = btc ? num(usd(btc)[`percent_change_${window}`]) : null;
  const universe = all.filter((a) => a !== btc && !isStablecoin(a) && !isPegged(a)).slice(0, topN);
  const valid = universe.filter((a) => num(usd(a)[`percent_change_${window}`]) !== null);
  if (btcChange === null || !valid.length) {
    return { value: null, label: null, zh: '数据不足', derived: true, inputs: { btcChange, universe: universe.length, valid: valid.length } };
  }
  const outperformers = valid.filter((a) => num(usd(a)[`percent_change_${window}`]) > btcChange);
  const value = Math.round((100 * outperformers.length) / valid.length);
  const label = value >= 75 ? 'altcoin_season' : value <= 25 ? 'bitcoin_season' : 'neutral';
  return {
    value,
    label,
    zh: label === 'altcoin_season' ? '山寨季' : label === 'bitcoin_season' ? '比特币季' : '中性',
    derived: true,
    method: `share of top-${topN} non-stablecoin/non-pegged assets (ex-BTC) with ${window} % change > BTC ${window} % change`,
    methodZh: `前 ${topN} 名（剔除 BTC、稳定币与锚定资产）中 ${window} 涨幅跑赢 BTC 的比例`,
    inputs: {
      window, btcChangePct: round(btcChange, 2), universe: universe.length, valid: valid.length,
      outperformers: outperformers.length,
      topOutperformers: outperformers
        .sort((a, b) => num(usd(b)[`percent_change_${window}`]) - num(usd(a)[`percent_change_${window}`]))
        .slice(0, 5).map((a) => ({ symbol: a.symbol, changePct: round(num(usd(a)[`percent_change_${window}`]), 2) })),
    },
  };
}

/** Listings-derived BTC dominance (%) = BTC market cap / sum of market caps in the sample. */
export function listingsBtcShare(listings) {
  if (!Array.isArray(listings) || !listings.length) return null;
  let total = 0, btc = null;
  for (const a of listings) {
    const mc = num(usd(a).market_cap);
    if (mc && mc > 0) total += mc;
    if (a.symbol === 'BTC' && (a.id === 1 || a.id === undefined)) btc = mc;
  }
  return {
    btcMarketCap: btc,
    sampleMarketCap: total,
    sampleSize: listings.length,
    btcShareOfSamplePct: btc && total ? (100 * btc) / total : null,
    btcReportedDominancePct: num(usd(listings.find((a) => a.symbol === 'BTC')).market_cap_dominance),
  };
}

// ---------------------------------------------------------------------------------------------
// Sector rotation
// ---------------------------------------------------------------------------------------------

/**
 * Percentile ranks mapped to [-1, 1] (ties share their average rank). Robust to outliers,
 * unlike z-scores: one category with a +340% equal-weighted mean cannot flatten everyone else.
 */
export function centeredRanks(values) {
  const n = values.length;
  if (n < 2) return values.map(() => 0);
  const idx = values.map((v, i) => [Number.isFinite(v) ? v : 0, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(n);
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
    const r = ((i + j) / 2) / (n - 1);
    for (let k = i; k <= j; k++) out[idx[k][1]] = 2 * r - 1;
    i = j + 1;
  }
  return out;
}

/**
 * Sector rotation from v1/cryptocurrency/categories (24h window).
 * For each category with market_cap >= minMarketCap:
 *   rs     = avg_price_change - benchmark       (relative strength vs market, pp; benchmark = global
 *                                                total market cap 24h % change, else median category)
 *   score  = 0.5*R(rs) + 0.3*R(market_cap_change) + 0.2*R(volume_change)
 *            where R = percentile rank centred to [-1, 1] (outlier-robust normalisation)
 * Flags (shown, but excluded from leaders/laggards):
 *   smallSample: num_tokens < minTokens        (a 2-token "sector" is idiosyncratic noise)
 *   distorted:   |avg_price_change - market_cap_change| > distortionPp
 *                avg_price_change is an equal-weighted mean, so one micro-cap pump can drive it
 *                while the sector's cap-weighted move (market_cap_change) is flat.
 * Categories missing avg_price_change are dropped.
 *
 * @param {any[]} categories
 * @param {{marketChangePct?:number|null, minMarketCap?:number, minTokens?:number, distortionPp?:number, top?:number}} [o]
 */
export function computeSectorRotation(categories, { marketChangePct = null, minMarketCap = 50e6, minTokens = 5, distortionPp = 20, top = 10 } = {}) {
  const rows = (Array.isArray(categories) ? categories : [])
    .map((c) => ({
      id: c.id, name: c.name, title: c.title ?? c.name,
      numTokens: num(c.num_tokens),
      avgPriceChange: num(c.avg_price_change),
      marketCap: num(c.market_cap),
      marketCapChange: num(c.market_cap_change),
      volume: num(c.volume),
      volumeChange: num(c.volume_change),
      lastUpdated: c.last_updated ?? null,
    }))
    .filter((r) => r.avgPriceChange !== null && (r.marketCap ?? 0) >= minMarketCap);

  const bench = marketChangePct ?? median(rows.map((r) => r.avgPriceChange)) ?? 0;
  const rs = rows.map((r) => r.avgPriceChange - bench);
  const rRs = centeredRanks(rs);
  const rMc = centeredRanks(rows.map((r) => r.marketCapChange ?? 0));
  const rVol = centeredRanks(rows.map((r) => r.volumeChange ?? 0));
  const scored = rows.map((r, i) => ({
    ...r,
    relativeStrengthPp: round(rs[i], 2),
    score: round(0.5 * rRs[i] + 0.3 * rMc[i] + 0.2 * rVol[i], 3),
    smallSample: r.numTokens === null || r.numTokens < minTokens,
    distorted: r.marketCapChange !== null && Math.abs(r.avgPriceChange - r.marketCapChange) > distortionPp,
  })).sort((a, b) => b.score - a.score || b.relativeStrengthPp - a.relativeStrengthPp);
  scored.forEach((r, i) => { r.rank = i + 1; });

  const robust = scored.filter((r) => !r.smallSample && !r.distorted);
  return {
    benchmark: { changePct: round(bench, 2), source: marketChangePct !== null ? 'global_total_market_cap_24h' : 'median_category' },
    rule: `score = 0.5*R(avg_price_change - benchmark) + 0.3*R(market_cap_change) + 0.2*R(volume_change), R = centred percentile rank; smallSample if num_tokens < ${minTokens}; distorted if |avg_price_change - market_cap_change| > ${distortionPp}pp`,
    universe: {
      total: Array.isArray(categories) ? categories.length : 0, ranked: scored.length,
      smallSample: scored.filter((r) => r.smallSample).length, distorted: scored.filter((r) => r.distorted).length,
      eligible: robust.length, minMarketCap, minTokens, distortionPp,
    },
    leaders: robust.slice(0, top),
    laggards: robust.slice(-top).reverse(),
    all: scored,
  };
}

// ---------------------------------------------------------------------------------------------
// Regime classification
// ---------------------------------------------------------------------------------------------

export const REGIME_RULE = {
  components: [
    { id: 'sentiment', weight: 0.30, input: 'Fear & Greed value', normalize: '(value - 50) / 50' },
    { id: 'breadth', weight: 0.30, input: 'advancers % (24h, top-200 ex-stables)', normalize: '(pct - 50) / 50' },
    { id: 'momentum', weight: 0.25, input: 'total market cap 24h % change', normalize: 'clamp(change / 5, -1, 1)' },
    { id: 'dominance', weight: 0.15, input: 'BTC dominance 24h change (pp)', normalize: 'clamp(-change / 1, -1, 1)  (rising BTC dominance = defensive)' },
  ],
  thresholds: { riskOn: 0.2, riskOff: -0.2 },
  text: 'score = Σ weight_i * normalized_i over available inputs (weights renormalised). score >= 0.20 风险偏好; score <= -0.20 避险; otherwise 中性.',
};

/**
 * @param {{fng?:number|null, advancersPct24h?:number|null, totalMcapChange24h?:number|null, btcDomChange24h?:number|null}} inputs
 */
export function classifyRegime(inputs) {
  const raw = {
    sentiment: num(inputs.fng),
    breadth: num(inputs.advancersPct24h),
    momentum: num(inputs.totalMcapChange24h),
    dominance: num(inputs.btcDomChange24h),
  };
  const norm = {
    sentiment: (v) => clamp((v - 50) / 50, -1, 1),
    breadth: (v) => clamp((v - 50) / 50, -1, 1),
    momentum: (v) => clamp(v / 5, -1, 1),
    dominance: (v) => clamp(-v / 1, -1, 1),
  };
  const components = REGIME_RULE.components.map((c) => {
    const value = raw[c.id];
    const n = value === null ? null : norm[c.id](value);
    return { id: c.id, input: c.input, value: round(value, 3), normalized: round(n, 3), weight: c.weight, contribution: null };
  });
  const avail = components.filter((c) => c.normalized !== null);
  const wSum = avail.reduce((s, c) => s + c.weight, 0);
  let score = null;
  if (wSum > 0) {
    score = 0;
    for (const c of avail) {
      c.contribution = round((c.weight / wSum) * c.normalized, 3);
      score += (c.weight / wSum) * c.normalized;
    }
  }
  const { riskOn, riskOff } = REGIME_RULE.thresholds;
  const label = score === null ? null : score >= riskOn ? 'risk_on' : score <= riskOff ? 'risk_off' : 'neutral';
  return {
    label,
    zh: label === 'risk_on' ? '风险偏好' : label === 'risk_off' ? '避险' : label === 'neutral' ? '中性' : '数据不足',
    en: label === 'risk_on' ? 'Risk-on' : label === 'risk_off' ? 'Risk-off' : label === 'neutral' ? 'Neutral' : 'Insufficient data',
    score: round(score, 3),
    coverage: round(wSum, 2), // share of total weight that had data (1 = all inputs present)
    components,
    rule: REGIME_RULE.text,
  };
}

// ---------------------------------------------------------------------------------------------
// Sentiment vs breadth divergence
// ---------------------------------------------------------------------------------------------

/**
 * Compares the sentiment gauge with what prices are actually doing.
 *   sentimentN = (fng - 50) / 50 ; breadthN = (advancersPct - 50) / 50 ; gap = sentimentN - breadthN
 *   gap <= -0.5 -> 'bullish_divergence'  (crowd fearful while most coins rise — 恐慌中的普涨)
 *   gap >= +0.5 -> 'bearish_divergence'  (crowd greedy while most coins fall — 贪婪中的普跌)
 *   otherwise   -> 'aligned'
 * Uses 7d breadth by default (F&G is a slower, multi-day gauge than a 24h tape).
 */
export function sentimentBreadthDivergence({ fng, advancersPct, window = '7d', threshold = 0.5 }) {
  const f = num(fng), b = num(advancersPct);
  if (f === null || b === null) return { signal: null, zh: '数据不足', gap: null, inputs: { fng: f, advancersPct: b, window } };
  const gap = (f - 50) / 50 - (b - 50) / 50;
  const signal = gap <= -threshold ? 'bullish_divergence' : gap >= threshold ? 'bearish_divergence' : 'aligned';
  return {
    signal,
    zh: signal === 'bullish_divergence' ? '情绪恐慌但多数币上涨（看涨背离）' : signal === 'bearish_divergence' ? '情绪贪婪但多数币下跌（看跌背离）' : '情绪与广度一致',
    gap: round(gap, 3),
    threshold,
    inputs: { fng: f, advancersPct: b, window },
    rule: 'gap = (F&G-50)/50 - (advancers%-50)/50; <= -0.5 bullish divergence, >= +0.5 bearish divergence',
  };
}

export const fngZh = (v) => {
  const n = num(v);
  if (n === null) return null;
  if (n <= 24) return '极度恐惧';
  if (n <= 44) return '恐惧';
  if (n <= 55) return '中性';
  if (n <= 75) return '贪婪';
  return '极度贪婪';
};

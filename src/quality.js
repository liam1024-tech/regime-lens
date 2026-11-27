// Data-quality and cross-source reconciliation checks.
// Pure: takes already-fetched {data, provenance} results, returns check objects + a 0-100 score.
//
// Check shape: { id, category, severity:'ok'|'warn'|'fail', weight, zhMessage, enMessage, details }
//
// Score formula (documented in docs/ARCHITECTURE.md):
//   score = round(100 * Σ(weight_i * s_i) / Σ(weight_i)),  s = 1 (ok) | 0.5 (warn) | 0 (fail)
//   weights: consistency 3, freshness 2, serving 2, validity 1, completeness 1
//   A check whose inputs are unavailable is reported as 'warn' with details.skipped = true.
import { usd, fngZh } from './metrics.js';

const WEIGHTS = { consistency: 3, freshness: 2, serving: 2, validity: 1, completeness: 1 };
const SCORE = { ok: 1, warn: 0.5, fail: 0 };
const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const r2 = (v) => (v === null || !Number.isFinite(v) ? null : Number(v.toFixed(3)));

export const SOURCE_LABELS = {
  global: '全局指标', fng: '恐惧与贪婪指数', fngHistory: '恐惧与贪婪历史', listings: '币种列表', categories: '板块分类',
  btcQuote: 'BTC 报价', cmc100: 'CMC100 指数', cmc100History: 'CMC100 历史', altseason: '山寨季指数',
};

function check(id, category, severity, zhMessage, enMessage, details = {}) {
  return { id, category, severity, weight: WEIGHTS[category], zhMessage, enMessage, details };
}
const skipped = (id, category, zh, en, why) => check(id, category, 'warn', `${zh}：无法检查（${why}）`, `${en}: skipped (${why})`, { skipped: true });

/** Find CMC100 constituents array regardless of nesting. */
export function cmc100Constituents(data) {
  if (!data) return null;
  const c = data.constituents ?? data.components ?? data.index_constituents ?? null;
  return Array.isArray(c) ? c : null;
}

export function cmc100Value(data) {
  return num(data?.value ?? data?.index_value ?? data?.quote?.USD?.value);
}

/**
 * @param {Object} input
 * @param {Record<string, {data:any, provenance:any}|undefined>} input.sources
 * @param {{value:number|null}|null} [input.derivedAltseason]
 * @param {number} input.now  epoch ms
 * @param {string} [input.mode]  'keyless'|'keyed'|'fixture'
 */
export function runQualityChecks({ sources, derivedAltseason = null, now, mode = 'keyless' }) {
  const checks = [];
  const fixture = mode === 'fixture';

  // --- serving status + freshness, per source -----------------------------------------------
  for (const [key, res] of Object.entries(sources)) {
    if (!res) continue;
    const p = res.provenance || {};
    const label = SOURCE_LABELS[key] || key;
    if (p.source === 'error' || res.data === null || res.data === undefined) {
      checks.push(check(`serving.${key}`, 'serving', 'fail', `${label}：上游不可用，且无缓存可回退（${p.error?.message || '无数据'}）`,
        `${key}: upstream unavailable and no cached copy (${p.error?.message || 'no data'})`, { endpoint: p.endpoint, error: p.error ?? null }));
      continue;
    }
    if (p.source === 'stale') {
      checks.push(check(`serving.${key}`, 'serving', 'warn', `${label}：正在使用过期缓存（${p.staleReason}，缓存 ${p.ageSec}s）`,
        `${key}: serving stale cache (${p.staleReason}, age ${p.ageSec}s)`, { endpoint: p.endpoint, staleReason: p.staleReason, ageSec: p.ageSec, ttlSec: p.ttlSec }));
    } else {
      checks.push(check(`serving.${key}`, 'serving', 'ok', `${label}：${p.source === 'fixture' ? '离线样本数据' : p.source === 'live' ? '实时获取' : '缓存命中'}`,
        `${key}: served from ${p.source}`, { endpoint: p.endpoint, source: p.source, ageSec: p.ageSec }));
    }

    const cadence = num(p.cadenceSec);
    const t = Date.parse(p.cmcTimestamp);
    if (!Number.isFinite(t)) {
      checks.push(check(`freshness.${key}`, 'freshness', 'warn', `${label}：缺少 CMC 数据时间戳`, `${key}: missing CMC data timestamp`, { endpoint: p.endpoint }));
    } else if (cadence) {
      const lagSec = Math.round((now - t) / 1000);
      // Our own cache TTL legitimately adds lag, so it is part of the budget.
      const ttl = num(p.ttlSec) ?? 0;
      const okWithin = 2 * cadence + ttl, warnWithin = 6 * cadence + ttl;
      let sev = lagSec <= okWithin ? 'ok' : lagSec <= warnWithin ? 'warn' : 'fail';
      if (fixture && sev === 'fail') sev = 'warn'; // recorded fixtures are old by design
      const lagH = lagSec >= 3600 ? `${(lagSec / 3600).toFixed(1)} 小时` : `${Math.round(lagSec / 60)} 分钟`;
      checks.push(check(`freshness.${key}`, 'freshness', sev,
        `${label}：数据时间距今 ${lagH}（预期更新周期 ${Math.round(cadence / 60)} 分钟）${fixture ? '［离线样本］' : ''}`,
        `${key}: data is ${lagSec}s old vs expected cadence ${cadence}s${fixture ? ' [fixture]' : ''}`,
        { cmcTimestamp: p.cmcTimestamp, lagSec, cadenceSec: cadence, ttlSec: ttl, okWithinSec: okWithin, warnWithinSec: warnWithin, fixture }));
    }
  }

  const g = sources.global?.data;
  const listings = Array.isArray(sources.listings?.data) ? sources.listings.data : null;
  const fng = sources.fng?.data;
  const cats = Array.isArray(sources.categories?.data) ? sources.categories.data : null;
  const cmc100 = sources.cmc100?.data;
  const btcRow = listings?.find((a) => a.symbol === 'BTC' && (a.id === 1 || a.id === undefined)) ?? null;

  // --- completeness: required fields ----------------------------------------------------------
  const required = {
    global: [g, ['btc_dominance', 'quote.USD.total_market_cap', 'quote.USD.total_market_cap_yesterday_percentage_change', 'btc_dominance_24h_percentage_change', 'last_updated']],
    fng: [fng, ['value', 'value_classification', 'update_time']],
  };
  for (const [key, [obj, fields]] of Object.entries(required)) {
    if (!obj) continue;
    const missing = fields.filter((f) => f.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj) == null);
    checks.push(check(`fields.${key}`, 'completeness', missing.length ? 'warn' : 'ok',
      missing.length ? `${SOURCE_LABELS[key]}：缺少字段 ${missing.join(', ')}` : `${SOURCE_LABELS[key]}：关键字段完整`,
      missing.length ? `${key}: missing fields ${missing.join(', ')}` : `${key}: required fields present`, { missing }));
  }
  if (listings) {
    const fields = ['price', 'market_cap', 'percent_change_24h', 'percent_change_7d', 'percent_change_30d', 'percent_change_90d'];
    const counts = Object.fromEntries(fields.map((f) => [f, listings.filter((a) => num(usd(a)[f]) === null).length]));
    const worst = Math.max(...Object.values(counts));
    const pct = (100 * worst) / listings.length;
    checks.push(check('fields.listings', 'completeness', pct === 0 ? 'ok' : pct <= 5 ? 'warn' : 'fail',
      worst ? `币种列表：最多 ${worst}/${listings.length} 个资产缺少关键行情字段` : `币种列表：${listings.length} 个资产行情字段完整`,
      worst ? `listings: up to ${worst}/${listings.length} assets missing quote fields` : `listings: ${listings.length} assets, all quote fields present`,
      { missingByField: counts, size: listings.length }));
  }

  // --- consistency: BTC dominance, global vs listings -----------------------------------------
  const gDom = num(g?.btc_dominance);
  const gTotal = num(g?.quote?.USD?.total_market_cap);
  if (gDom !== null && btcRow) {
    const btcMc = num(usd(btcRow).market_cap);
    const listingDomReported = num(usd(btcRow).market_cap_dominance);
    const implied = btcMc && gTotal ? (100 * btcMc) / gTotal : null;
    const diffs = [implied, listingDomReported].filter((v) => v !== null).map((v) => Math.abs(v - gDom));
    const diff = diffs.length ? Math.max(...diffs) : null;
    const sev = diff === null ? 'warn' : diff <= 0.5 ? 'ok' : diff <= 1.5 ? 'warn' : 'fail';
    checks.push(check('consistency.btc_dominance', 'consistency', sev,
      diff === null ? 'BTC 市占率：无法计算交叉值' : `BTC 市占率：全局指标 ${gDom.toFixed(2)}% vs 列表推算 ${implied?.toFixed(2)}%（偏差 ${diff.toFixed(2)}pp，容差 0.5pp）`,
      diff === null ? 'BTC dominance: cross value unavailable' : `BTC dominance: global ${gDom.toFixed(2)}% vs listings-derived ${implied?.toFixed(2)}% (Δ ${diff.toFixed(2)}pp, tol 0.5pp)`,
      { globalBtcDominance: r2(gDom), listingsImpliedBtcDominance: r2(implied), listingsReportedBtcDominance: r2(listingDomReported),
        btcMarketCap: btcMc, globalTotalMarketCap: gTotal, maxAbsDiffPp: r2(diff), tolerancePp: { ok: 0.5, warn: 1.5 },
        note: 'implied = listings BTC market_cap / global total_market_cap' }));
  } else {
    checks.push(skipped('consistency.btc_dominance', 'consistency', 'BTC 市占率交叉核对', 'BTC dominance reconciliation', '缺少全局指标或列表数据 / missing global or listings'));
  }

  // --- consistency: listings sum must not exceed global total --------------------------------
  if (gTotal && listings) {
    const sum = listings.reduce((s, a) => s + (num(usd(a).market_cap) || 0), 0);
    const share = (100 * sum) / gTotal;
    const sev = share <= 101 && share >= 70 ? 'ok' : share <= 103 ? 'warn' : 'fail';
    checks.push(check('consistency.total_mcap', 'consistency', sev,
      `总市值：列表前 ${listings.length} 名合计占全局总市值 ${share.toFixed(1)}%（合理区间 70–101%）`,
      `Total market cap: top-${listings.length} listings sum to ${share.toFixed(1)}% of global total (expected 70–101%)`,
      { listingsSum: sum, globalTotal: gTotal, sharePct: r2(share) }));
  }

  // --- consistency: BTC price listings vs v3 quotes -------------------------------------------
  const q = sources.btcQuote?.data;
  // symbol=BTC matches many assets (14 at time of writing: memecoins, bridged BTC...). Pin CMC id 1.
  const qRows = Array.isArray(q) ? q : q && typeof q === 'object' ? (q.BTC ? [].concat(q.BTC) : Object.values(q).flat()) : [];
  const qRow = qRows.find((x) => x?.id === 1) ?? null;
  const qUsd = qRow ? (Array.isArray(qRow.quote) ? qRow.quote.find((x) => x.symbol === 'USD') ?? qRow.quote[0] : qRow.quote?.USD) : null;
  const pQuote = num(qUsd?.price), pList = num(btcRow ? usd(btcRow).price : null);
  if (pQuote && pList) {
    const diffPct = (100 * Math.abs(pQuote - pList)) / pQuote;
    const tsGap = Math.abs(Date.parse(qUsd?.last_updated ?? qRow?.last_updated) - Date.parse(usd(btcRow).last_updated)) / 1000;
    checks.push(check('consistency.btc_price', 'consistency', diffPct <= 0.5 ? 'ok' : diffPct <= 2 ? 'warn' : 'fail',
      `BTC 价格：v3 报价 $${pQuote.toFixed(0)} vs 列表 $${pList.toFixed(0)}（偏差 ${diffPct.toFixed(2)}%）`,
      `BTC price: v3 quotes $${pQuote.toFixed(0)} vs listings $${pList.toFixed(0)} (Δ ${diffPct.toFixed(2)}%)`,
      { quotePrice: pQuote, listingsPrice: pList, diffPct: r2(diffPct), timestampGapSec: Number.isFinite(tsGap) ? Math.round(tsGap) : null, tolerancePct: { ok: 0.5, warn: 2 },
        symbolMatches: qRows.length, pinnedId: 1, note: 'symbol=BTC is ambiguous on CMC; the id=1 row is used' }));
  } else if (sources.btcQuote) {
    checks.push(skipped('consistency.btc_price', 'consistency', 'BTC 价格交叉核对', 'BTC price reconciliation', '缺少报价或列表数据 / missing quote or listings'));
  }

  // --- CMC100 weights -------------------------------------------------------------------------
  const cons = cmc100Constituents(cmc100);
  if (cons) {
    const weights = cons.map((c) => num(c.weight ?? c.weight_pct ?? c.weightage)).filter((v) => v !== null);
    let sum = weights.reduce((s, v) => s + v, 0);
    const scale = sum > 0 && sum <= 1.5 ? 100 : 1; // weights may be fractions
    sum *= scale;
    const sev = Math.abs(sum - 100) <= 0.5 ? 'ok' : Math.abs(sum - 100) <= 2 ? 'warn' : 'fail';
    checks.push(check('consistency.cmc100_weights', 'consistency', sev,
      `CMC100 成分权重合计 ${sum.toFixed(2)}%（${cons.length} 个成分，容差 ±0.5%）`,
      `CMC100 constituent weights sum to ${sum.toFixed(2)}% (${cons.length} constituents, tol ±0.5%)`,
      { constituents: cons.length, withWeight: weights.length, weightSumPct: r2(sum), weightScale: scale }));

    if (listings) {
      const byId = new Map(listings.map((a) => [a.id, a]));
      const bySym = new Map(listings.map((a) => [a.symbol, a]));
      const matched = cons.map((c) => ({ c, a: (c.id != null ? byId.get(c.id) : null) ?? bySym.get(c.symbol) })).filter((x) => x.a && num(usd(x.a).market_cap));
      const mcSum = matched.reduce((s, x) => s + num(usd(x.a).market_cap), 0);
      const devs = matched.map((x) => ({
        symbol: x.c.symbol,
        reportedPct: r2(num(x.c.weight) * scale),
        impliedPct: r2((100 * num(usd(x.a).market_cap)) / mcSum),
      })).map((d) => ({ ...d, diffPp: r2(d.impliedPct - d.reportedPct) }));
      const top = devs.sort((a, b) => Math.abs(b.diffPp) - Math.abs(a.diffPp));
      const maxDev = top.length ? Math.abs(top[0].diffPp) : null;
      const sev2 = maxDev === null ? 'warn' : maxDev <= 3 ? 'ok' : maxDev <= 8 ? 'warn' : 'fail';
      checks.push(check('consistency.cmc100_vs_listings', 'consistency', sev2,
        maxDev === null ? 'CMC100 权重与列表市值：无可匹配成分' :
          `CMC100 权重 vs 列表市值推算：最大偏差 ${top[0].symbol} ${top[0].diffPp}pp（匹配 ${matched.length}/${cons.length}，指数按季度再平衡，存在漂移属正常）`,
        maxDev === null ? 'CMC100 weights vs listings: no matched constituents' :
          `CMC100 weights vs listings-implied: max deviation ${top[0].symbol} ${top[0].diffPp}pp (matched ${matched.length}/${cons.length}; quarterly rebalance drift expected)`,
        { matched: matched.length, constituents: cons.length, maxAbsDiffPp: maxDev, tolerancePp: { ok: 3, warn: 8 }, worst: top.slice(0, 5) }));
    }
  } else if (sources.cmc100?.data) {
    checks.push(skipped('consistency.cmc100_weights', 'consistency', 'CMC100 权重核对', 'CMC100 weights', '响应中无成分列表 / no constituents in payload'));
  }

  // --- F&G validity ---------------------------------------------------------------------------
  if (fng) {
    const v = num(fng.value);
    const inRange = v !== null && v >= 0 && v <= 100;
    const expected = fngZh(v);
    const cls = String(fng.value_classification || '').toLowerCase();
    const map = { 极度恐惧: 'extreme fear', 恐惧: 'fear', 中性: 'neutral', 贪婪: 'greed', 极度贪婪: 'extreme greed' };
    const consistent = !cls || (expected && cls === map[expected]);
    checks.push(check('validity.fng_range', 'validity', !inRange ? 'fail' : consistent ? 'ok' : 'warn',
      !inRange ? `恐惧与贪婪指数数值异常：${fng.value}` : consistent ? `恐惧与贪婪指数 ${v} 在 0–100 内，分类“${fng.value_classification}”与数值一致` : `恐惧与贪婪指数 ${v} 的分类“${fng.value_classification}”与数值区间不一致`,
      !inRange ? `F&G value out of range: ${fng.value}` : consistent ? `F&G ${v} in 0–100 and classification matches` : `F&G ${v} classification "${fng.value_classification}" does not match value band`,
      { value: v, classification: fng.value_classification, expectedBand: expected }));
  }

  const fh = Array.isArray(sources.fngHistory?.data) ? sources.fngHistory.data : null;
  if (fh && fh.length > 1) {
    const ts = fh.map((d) => Number(d.timestamp)).filter(Number.isFinite).sort((a, b) => a - b);
    let gaps = 0;
    for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] > 86400 * 1.5) gaps++;
    const bad = fh.filter((d) => !(num(d.value) >= 0 && num(d.value) <= 100)).length;
    checks.push(check('validity.fng_history', 'validity', bad ? 'fail' : gaps ? 'warn' : 'ok',
      `恐惧与贪婪历史：${fh.length} 个日度点，缺口 ${gaps} 处，越界 ${bad} 个`,
      `F&G history: ${fh.length} daily points, ${gaps} gaps, ${bad} out-of-range`, { points: fh.length, gaps, outOfRange: bad }));
  }

  // --- categories sanity ----------------------------------------------------------------------
  if (cats) {
    const badTokens = cats.filter((c) => !(Number.isInteger(num(c.num_tokens)) && num(c.num_tokens) >= 0)).length;
    const zero = cats.filter((c) => num(c.num_tokens) === 0).length;
    const small = cats.filter((c) => num(c.num_tokens) !== null && num(c.num_tokens) < 5).length;
    const noChange = cats.filter((c) => num(c.avg_price_change) === null).length;
    const extreme = cats.filter((c) => Math.abs(num(c.avg_price_change) ?? 0) > 100).map((c) => ({ name: c.name, avg_price_change: num(c.avg_price_change), num_tokens: num(c.num_tokens) }));
    const sev = badTokens ? 'fail' : extreme.length || noChange > cats.length * 0.2 ? 'warn' : 'ok';
    checks.push(check('validity.categories', 'validity', sev,
      `板块分类：${cats.length} 个，num_tokens 异常 ${badTokens} 个，空板块 ${zero} 个，小样本(<5) ${small} 个，缺涨跌幅 ${noChange} 个，涨跌幅超 ±100% ${extreme.length} 个`,
      `categories: ${cats.length} total, ${badTokens} invalid num_tokens, ${zero} empty, ${small} small-sample (<5), ${noChange} missing avg_price_change, ${extreme.length} with |change| > 100%`,
      { total: cats.length, invalidNumTokens: badTokens, empty: zero, smallSample: small, missingAvgPriceChange: noChange, extreme: extreme.slice(0, 10) }));
  }

  // --- altseason: official vs derived ---------------------------------------------------------
  const off = sources.altseason?.data;
  const offVal = num(off?.altcoin_index ?? off?.value ?? off?.index);
  if (offVal !== null && derivedAltseason?.value != null) {
    const d = Math.abs(offVal - derivedAltseason.value);
    checks.push(check('consistency.altseason', 'consistency', d <= 10 ? 'ok' : d <= 25 ? 'warn' : 'fail',
      `山寨季指数：CMC 官方 ${offVal} vs 本地推算 ${derivedAltseason.value}（偏差 ${d}，口径不同，容差 10）`,
      `Altseason: CMC official ${offVal} vs derived ${derivedAltseason.value} (Δ ${d}; methodology differs, tol 10)`,
      { official: offVal, derived: derivedAltseason.value, absDiff: d }));
  }

  return { score: scoreOf(checks), checks, summary: summarize(checks), formula: SCORE_FORMULA };
}

export const SCORE_FORMULA = 'score = round(100 * Σ(w·s) / Σw); s: ok=1, warn=0.5, fail=0; w: consistency 3, freshness 2, serving 2, validity 1, completeness 1';

export function scoreOf(checks) {
  const wSum = checks.reduce((s, c) => s + c.weight, 0);
  if (!wSum) return null;
  return Math.round((100 * checks.reduce((s, c) => s + c.weight * SCORE[c.severity], 0)) / wSum);
}

function summarize(checks) {
  const s = { ok: 0, warn: 0, fail: 0 };
  for (const c of checks) s[c.severity]++;
  return s;
}

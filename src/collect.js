// Gathers upstream data through the client and assembles the API views.
// Shared by the HTTP server, the snapshot script and (later) the briefing agent.
import {
  computeBreadth, deriveAltseason, computeSectorRotation, classifyRegime, sentimentBreadthDivergence, fngZh, usd,
} from './metrics.js';
import { runQualityChecks, cmc100Constituents, cmc100Value } from './quality.js';

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Fetch order = priority order when the budget is tight. */
export const CORE_KEYS = ['global', 'fng', 'listings', 'altseason', 'cmc100', 'categories', 'btcQuote'];
export const HISTORY_KEYS = ['fngHistory', 'cmc100History'];

/**
 * @param {ReturnType<import('./cmc.js').createClient>} client
 * @param {string[]} keys
 * @param {Object} [o]  passed to client.get
 */
export async function gather(client, keys = CORE_KEYS, o = {}) {
  const out = {};
  for (const k of keys) out[k] = await client.get(k, o); // sequential on purpose: the client is concurrency-1 anyway
  return out;
}

/** Provenance for a value computed by us from upstream inputs. */
function derivedProvenance(method, inputs) {
  const ts = inputs.map((p) => p?.cmcTimestamp).filter(Boolean).sort();
  return {
    endpoint: null,
    source: 'derived',
    derived: true,
    method,
    inputs: inputs.filter(Boolean).map((p) => ({ endpoint: p.endpoint, source: p.source, cmcTimestamp: p.cmcTimestamp, ageSec: p.ageSec })),
    cmcTimestamp: ts[0] ?? null, // oldest input bounds the freshness of a derived value
    stale: inputs.some((p) => p?.stale),
  };
}

export function cmc100Summary(res) {
  const d = res?.data;
  if (!d) return { value: null, change24hPct: null, constituents: null, provenance: res?.provenance ?? null };
  const cons = cmc100Constituents(d) || [];
  const wSum = cons.reduce((s, c) => s + (num(c.weight) ?? 0), 0);
  const scale = wSum > 0 && wSum <= 1.5 ? 100 : 1; // CMC reports percent (sum ≈ 100); tolerate fractions
  return {
    value: cmc100Value(d),
    change24hPct: num(d.value_24h_percentage_change ?? d.percent_change_24h ?? d.change_24h_pct),
    lastUpdate: d.last_update ?? null,
    nextRebalance: d.next_update ?? null,
    constituentCount: cons.length || null,
    topConstituents: cons
      .map((c) => ({ symbol: c.symbol, name: c.name, id: c.id ?? null, weightPct: num(c.weight) === null ? null : num(c.weight) * scale }))
      .sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0)).slice(0, 10),
    provenance: res.provenance,
  };
}

/**
 * Compute all views from gathered sources (pure given `sources`, `store` reads and `now`).
 * @param {Record<string, any>} sources
 * @param {{store?:any, now:number, mode:string}} ctx
 */
export function buildViews(sources, { store = null, now, mode }) {
  const g = sources.global?.data;
  const gq = g?.quote?.USD;
  const listings = Array.isArray(sources.listings?.data) ? sources.listings.data : [];
  const fngD = sources.fng?.data;

  const breadth = listings.length ? computeBreadth(listings, { topN: 200 }) : null;
  const derivedAlt = listings.length ? deriveAltseason(listings, { topN: 100 }) : null;
  const totalMcapChange24h = num(gq?.total_market_cap_yesterday_percentage_change);
  const btcDomChange24h = num(g?.btc_dominance_24h_percentage_change);
  const fngValue = num(fngD?.value);

  const regime = classifyRegime({
    fng: fngValue,
    advancersPct24h: breadth?.advancersPct['24h'] ?? null,
    totalMcapChange24h,
    btcDomChange24h,
  });
  regime.provenance = derivedProvenance('classifyRegime (src/metrics.js)', [sources.fng?.provenance, sources.listings?.provenance, sources.global?.provenance]);

  const divergence = sentimentBreadthDivergence({ fng: fngValue, advancersPct: breadth?.advancersPct['7d'] ?? null, window: '7d' });
  divergence.provenance = derivedProvenance('sentimentBreadthDivergence (src/metrics.js)', [sources.fng?.provenance, sources.listings?.provenance]);

  const quality = runQualityChecks({ sources, derivedAltseason: derivedAlt, now, mode });

  const cmp = (metric, value) => (store ? store.compare(metric, value, now) : null);
  const alt = sources.altseason?.data;
  const altOfficial = num(alt?.altcoin_index);
  const cmc100 = cmc100Summary(sources.cmc100);

  const overview = {
    generatedAt: new Date(now).toISOString(),
    mode,
    regime,
    fearGreed: {
      value: fngValue,
      classification: fngD?.value_classification ?? null,
      zh: fngZh(fngValue),
      updateTime: fngD?.update_time ?? null,
      vs: cmp('fng', fngValue),
      provenance: sources.fng?.provenance ?? null,
    },
    altseason: {
      official: {
        value: altOfficial,
        zh: altOfficial === null ? null : altOfficial >= 75 ? '山寨季' : altOfficial <= 25 ? '比特币季' : '中性',
        altcoinMarketCap: num(alt?.altcoin_marketcap),
        yearlyHigh: num(alt?.yearly_high), yearlyHighDate: alt?.yearly_high_date ?? null,
        yearlyLow: num(alt?.yearly_low), yearlyLowDate: alt?.yearly_low_date ?? null,
        snapshotTime: alt?.snapshot_time ?? null,
        vs: cmp('altseasonOfficial', altOfficial),
        provenance: sources.altseason?.provenance ?? null,
      },
      derived: derivedAlt ? {
        ...derivedAlt,
        vs: cmp('altseasonDerived', derivedAlt.value),
        provenance: derivedProvenance('deriveAltseason (src/metrics.js) — DERIVED, not CMC official', [sources.listings?.provenance]),
      } : null,
    },
    dominance: {
      btc: num(g?.btc_dominance),
      eth: num(g?.eth_dominance),
      btcChange24hPp: btcDomChange24h,
      ethChange24hPp: num(g?.eth_dominance_24h_percentage_change),
      btcYesterday: num(g?.btc_dominance_yesterday),
      vs: cmp('btcDominance', num(g?.btc_dominance)),
      reconciliation: quality.checks.find((c) => c.id === 'consistency.btc_dominance') ?? null,
      provenance: sources.global?.provenance ?? null,
    },
    market: {
      totalMarketCap: num(gq?.total_market_cap),
      totalMarketCapChange24hPct: totalMcapChange24h,
      totalVolume24h: num(gq?.total_volume_24h),
      totalVolume24hReported: num(gq?.total_volume_24h_reported),
      altcoinMarketCap: num(gq?.altcoin_market_cap),
      stablecoinMarketCap: num(gq?.stablecoin_market_cap),
      defiMarketCap: num(gq?.defi_market_cap),
      derivativesVolume24h: num(gq?.derivatives_volume_24h),
      activeCryptocurrencies: num(g?.active_cryptocurrencies),
      vs: cmp('totalMarketCap', num(gq?.total_market_cap)),
      provenance: sources.global?.provenance ?? null,
    },
    cmc100: { ...cmc100, vs: cmp('cmc100', cmc100.value) },
    breadth: breadth ? {
      advancersPct24h: breadth.advancersPct['24h'], advancersPct7d: breadth.advancersPct['7d'],
      median24h: breadth.median['24h'], median7d: breadth.median['7d'],
      concentration: breadth.concentration,
      provenance: derivedProvenance('computeBreadth (src/metrics.js)', [sources.listings?.provenance]),
    } : null,
    divergence,
    quality: { score: quality.score, summary: quality.summary },
  };

  const btcRow = listings.find((a) => a.symbol === 'BTC');
  const breadthView = breadth ? {
    generatedAt: overview.generatedAt,
    ...breadth,
    btc: btcRow ? {
      change24hPct: num(usd(btcRow).percent_change_24h), change7dPct: num(usd(btcRow).percent_change_7d),
      change30dPct: num(usd(btcRow).percent_change_30d), change90dPct: num(usd(btcRow).percent_change_90d),
    } : null,
    divergence,
    provenance: derivedProvenance('computeBreadth (src/metrics.js)', [sources.listings?.provenance]),
    inputProvenance: sources.listings?.provenance ?? null,
  } : { generatedAt: overview.generatedAt, error: 'listings unavailable', inputProvenance: sources.listings?.provenance ?? null };

  const cats = Array.isArray(sources.categories?.data) ? sources.categories.data : null;
  const rotation = cats ? computeSectorRotation(cats, { marketChangePct: totalMcapChange24h }) : null;
  const sectors = rotation ? {
    generatedAt: overview.generatedAt,
    ...rotation,
    window: '24h',
    provenance: derivedProvenance('computeSectorRotation (src/metrics.js)', [sources.categories?.provenance, sources.global?.provenance]),
    inputProvenance: { categories: sources.categories?.provenance ?? null, global: sources.global?.provenance ?? null },
  } : { generatedAt: overview.generatedAt, error: 'categories unavailable', inputProvenance: { categories: sources.categories?.provenance ?? null } };

  /** Metrics stored in the snapshot log. */
  const snapshotMetrics = {
    fng: fngValue,
    btcDominance: num(g?.btc_dominance),
    ethDominance: num(g?.eth_dominance),
    totalMarketCap: num(gq?.total_market_cap),
    totalVolume24h: num(gq?.total_volume_24h),
    cmc100: cmc100.value,
    altseasonOfficial: altOfficial,
    altseasonDerived: derivedAlt?.value ?? null,
    advancersPct24h: breadth?.advancersPct['24h'] ?? null,
    advancersPct7d: breadth?.advancersPct['7d'] ?? null,
    median24h: breadth?.median['24h'] ?? null,
    median7d: breadth?.median['7d'] ?? null,
    regimeScore: regime.score,
    qualityScore: quality.score,
  };

  return { overview, breadth: breadthView, sectors, quality: { generatedAt: overview.generatedAt, mode, ...quality }, snapshotMetrics };
}

/** Seed snapshot history from the historical endpoints (idempotent). */
export async function seedHistory(client, store, o = {}) {
  const fh = await client.get('fngHistory', o);
  const ch = await client.get('cmc100History', o);
  return {
    fng: fh.data ? store.seedFng(fh.data, fh.provenance.endpoint) : 0,
    cmc100: ch.data ? store.seedCmc100(ch.data, ch.provenance.endpoint) : 0,
    provenance: { fngHistory: fh.provenance, cmc100History: ch.provenance },
  };
}

/** Take one snapshot (if this hour has none yet). */
export async function takeSnapshot(client, store, { now = Date.now(), mode, getOpts = {} } = {}) {
  const sources = await gather(client, CORE_KEYS, getOpts);
  const views = buildViews(sources, { store, now, mode });
  const srcSummary = Object.fromEntries(Object.entries(sources).map(([k, r]) => [k, { source: r.provenance.source, cmcTimestamp: r.provenance.cmcTimestamp }]));
  const written = store.addSnapshot({ ts: new Date(now).toISOString(), mode, metrics: views.snapshotMetrics, sources: srcSummary });
  return { written, metrics: views.snapshotMetrics, sources: srcSummary };
}

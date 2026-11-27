// Synthetic fixtures for unit tests (no network).

/** Build a listings row in CMC v1 listings shape. */
export function asset(rank, symbol, { mc = 1e9, p24 = 0, p7 = 0, p30 = 0, p90 = 0, price = 1, tags = [], dom = null, id = rank + 1000 } = {}) {
  return {
    id, name: symbol, symbol, slug: symbol.toLowerCase(), cmc_rank: rank, tags, last_updated: '2026-11-27T16:00:00.000Z',
    quote: { USD: { price, market_cap: mc, market_cap_dominance: dom, percent_change_24h: p24, percent_change_7d: p7, percent_change_30d: p30, percent_change_90d: p90, last_updated: '2026-11-27T16:00:00.000Z' } },
  };
}

export function sampleListings() {
  return [
    asset(1, 'BTC', { id: 1, mc: 1200e9, p24: 1, p7: 2, p30: -5, p90: 10, price: 60000, dom: 58.3 }),
    asset(2, 'ETH', { mc: 200e9, p24: 2, p7: 5, p30: 1, p90: 20 }),
    asset(3, 'USDT', { mc: 150e9, p24: 0.01, p7: 0, p30: 0, p90: 0, tags: ['stablecoin'] }),
    asset(4, 'SOL', { mc: 80e9, p24: -1, p7: -3, p30: -10, p90: 5 }),
    asset(5, 'WBTC', { mc: 10e9, p24: 1, p7: 2, p30: -5, p90: 10, tags: ['wrapped-tokens'] }),
    asset(6, 'DOGE', { mc: 20e9, p24: 5, p7: 10, p30: 20, p90: 30 }),
    asset(7, 'ADA', { mc: 15e9, p24: -2, p7: -4, p30: -8, p90: -20 }),
  ];
}

export function sampleGlobal(overrides = {}) {
  return {
    btc_dominance: 58.5, eth_dominance: 9.9, btc_dominance_24h_percentage_change: -0.2, eth_dominance_24h_percentage_change: 0.05,
    last_updated: '2026-11-27T16:10:00.000Z',
    quote: { USD: { total_market_cap: 2050e9, total_volume_24h: 70e9, total_market_cap_yesterday_percentage_change: 1.5, last_updated: '2026-11-27T16:10:00.000Z' } },
    ...overrides,
  };
}

export const prov = (o = {}) => ({ endpoint: '/public-api/x', source: 'cache', cmcTimestamp: '2026-11-27T16:10:00.000Z', cadenceSec: 300, ageSec: 10, ...o });

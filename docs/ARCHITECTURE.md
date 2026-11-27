# 市场脉络 / Regime Lens — Backend architecture

Plain Node 24 ESM, zero runtime dependencies (`node:http`, `node:test`, global `fetch`).

## Data flow

```
CMC public-api (keyless) ─┐
  or pro-api (CMC_API_KEY)│
                          ▼
              src/cmc.js  client: queue(concurrency 1) → spacing → rolling budget → cooldown
                          │        retry/backoff → memory cache ⇄ data/cache/*.json
                          │        every result = { data, provenance }
                          ▼
            src/collect.js gather(CORE_KEYS) ──► buildViews()
                          │      ├─ src/metrics.js   (pure: regime, breadth, altseason-derived, sectors, divergence)
                          │      ├─ src/quality.js   (pure: freshness, reconciliation, validity → score)
                          │      └─ src/snapshots.js (data/snapshots.jsonl: "vs yesterday", history series)
                          ▼
             src/server.js  /api/* JSON + static /public
             src/app.js     background refresher (≤ 1 upstream call per tick, budget-aware)
                            hourly snapshot from cache (never spends budget itself)
```

Offline mode (`CMC_OFFLINE=1`) swaps the network for `fixtures/<key>.json` (recorded with
`npm run record-fixtures`); every provenance then says `source: "fixture"` and history goes to
`data/snapshots.fixture.jsonl` so demo data never mixes with real history.

## Provenance (attached to every upstream-backed number)

| field | meaning |
|---|---|
| `endpoint` | exact path + sorted query we called, e.g. `/public-api/v1/cryptocurrency/listings/latest?limit=200` |
| `cmcTimestamp` | timestamp **CMC reports for the data** (per-endpoint field, see table below) |
| `fetchedAt` | when *we* received it from CMC |
| `ageSec` / `ttlSec` / `cadenceSec` | age of our copy, our cache TTL, CMC's expected update cadence |
| `source` | `live` (fetched for this request) · `cache` (within TTL) · `stale` (past TTL or upstream failed; see `staleReason`) · `fixture` · `error` (no data) · `derived` (computed by us; lists `inputs[]`) |
| `status`, `error` | `ok` / `error` plus `{kind, httpStatus, errorCode, message}` |
| `creditCount`, `attempts`, `keyed` | CMC credit count of the response, attempts it took, whether a key was used |

Derived values (regime, breadth, derived altseason, sector rotation, divergence) carry
`source: "derived"`, the method name and the provenance of every input; their `cmcTimestamp` is the
**oldest** input timestamp (a derived value is only as fresh as its stalest input).

## Cache policy

| key | endpoint | TTL | expected CMC cadence | CMC timestamp field |
|---|---|---|---|---|
| `global` | `v1/global-metrics/quotes/latest` | 5 min | 5 min | `data.last_updated` |
| `fng` | `v3/fear-and-greed/latest` | 15 min | 60 min | `data.update_time` |
| `fngHistory` | `v3/fear-and-greed/historical?limit=90` | 6 h | daily | max `data[].timestamp` (unix s) |
| `listings` | `v1/cryptocurrency/listings/latest?limit=200` | 10 min | 5 min | max `data[].last_updated` |
| `categories` | `v1/cryptocurrency/categories` | 30 min | 60 min | `status.timestamp` ¹ |
| `btcQuote` | `v3/cryptocurrency/quotes/latest?symbol=BTC` | 5 min | 1 min | `data[0].last_updated` |
| `cmc100` | `v3/index/cmc100-latest` | 10 min | 5 min | `data.last_update` |
| `cmc100History` | `v3/index/cmc100-historical?count=10` | 6 h | daily | max `data[].update_time` |
| `altseason` | `v1/altcoin-season-index/latest` | 30 min | 60 min | `data.snapshot_time` |

¹ Per-category `last_updated` is the category's *metadata* edit time (many date from 2021), not a
market-data time, so freshness for categories can only use the response time — a weaker guarantee
that we surface instead of hiding.

Layers: memory map → `data/cache/<path_query>.json` (atomic write-rename, loaded at boot, so a
restart does not spend budget). Reads:

* within TTL → `cache`
* past TTL (request path) → serve `stale` immediately (`ttl_expired_revalidating`) and refresh in
  the background (coalesced per key)
* no copy → wait for a live call (bounded by `maxWaitMs`); on failure → `stale` with
  `upstream_<kind>` if any copy exists, else `source: "error"`, `data: null` (routes never throw)

## Rate-limit strategy

Observed during development (keyless, Nov 2026): the anonymous limit is far tighter than "10 per
burst" — after a handful of calls CMC answers HTTP 429 / `error_code 1022` and keeps doing so for
roughly a minute; some endpoints also answer **HTTP 500 or HTTP 200 with `status.error_code` 500**
(`INTERNAL_SERVER_ERROR` / "system busy"), which we treat as retryable failures, never as data.

* one upstream call at a time (global promise chain)
* ≥ 5 s between calls keyless (`CMC_MIN_SPACING_MS`, 1 s keyed)
* ≤ 3 calls per rolling 60 s keyless (`CMC_BUDGET_PER_MIN`, 25 keyed)
* after a rate-limit response: global cooldown 65 s × attempt; callers that cannot wait that long
  fail fast to stale data instead of piling up
* retries: up to 3 attempts; busy/5xx/network → exponential backoff 3 s, 6 s (+ jitter)
* background refresher: every 20 s refresh **at most one** expired endpoint (most overdue first,
  priority order `global, fng, listings, altseason, cmc100, categories, btcQuote, histories`), and
  only when ≥ 2 budget slots remain (keeps headroom for interactive misses)
* steady state ≈ 45 calls/hour, i.e. < 1 call/minute
* `/api/provenance` exposes the call ledger, cache hit rate, rate-limit hits, budget used/remaining

The API key (optional) is read from `CMC_API_KEY`, sent only as the `X-CMC_PRO_API_KEY` header, and
never logged, persisted, or echoed in provenance (`keyed: true` is all that is exposed).

## Metric rules (src/metrics.js)

* **Regime** — `score = Σ wᵢ·nᵢ` over available inputs, weights renormalised:
  sentiment `(F&G−50)/50` w 0.30; breadth `(advancers24h%−50)/50` w 0.30; momentum
  `clamp(totalMcap24h%/5, ±1)` w 0.25; dominance `clamp(−ΔBTCdom24h_pp/1, ±1)` w 0.15.
  `score ≥ 0.20` → 风险偏好 (risk-on), `≤ −0.20` → 避险 (risk-off), else 中性. `coverage` = share of
  weight that had data.
* **Breadth** — top 200 by rank, **excluding stablecoins and pegged/wrapped/LST tokens**;
  advancers % and median change for 24h/7d/30d; cap-weighted vs equal-weighted return (24h, 7d);
  7d gap > +2 pp → 集中 (concentrated), < −2 pp → 扩散 (broad).
* **Altcoin season (derived)** — share of the top-100 non-stable, non-pegged assets (ex-BTC) whose
  90 d change beats BTC's; ≥ 75 山寨季, ≤ 25 比特币季. Always labelled `derived: true`; shown next to
  CMC's official index and reconciled against it.
* **Sector rotation** — categories with market cap ≥ $50 M; `rs = avg_price_change − market 24h %`;
  `score = 0.5·z(rs) + 0.3·z(market_cap_change) + 0.2·z(volume_change)`; `num_tokens < 5` →
  `smallSample: true` (excluded from leaders/laggards, kept in `all`).
* **Divergence** — `gap = (F&G−50)/50 − (advancers7d%−50)/50`; ≤ −0.5 看涨背离, ≥ +0.5 看跌背离.

## Quality checks and score (src/quality.js)

Each check: `{id, category, severity: ok|warn|fail, weight, zhMessage, enMessage, details}`.

| id | rule |
|---|---|
| `serving.<key>` | live/cache ok · stale warn · no data fail |
| `freshness.<key>` | CMC timestamp lag ≤ 2×cadence + TTL ok · ≤ 6×cadence + TTL warn · else fail (fixture mode caps at warn); missing timestamp warn |
| `fields.global`, `fields.fng`, `fields.listings` | required fields present; listings: 0 % missing ok, ≤ 5 % warn |
| `consistency.btc_dominance` | global `btc_dominance` vs listings BTC `market_cap / global total_market_cap` and listings `market_cap_dominance`: ≤ 0.5 pp ok, ≤ 1.5 pp warn |
| `consistency.total_mcap` | Σ listings market cap must be 70–101 % of global total |
| `consistency.btc_price` | BTC price v3 quotes vs listings: ≤ 0.5 % ok, ≤ 2 % warn |
| `consistency.cmc100_weights` | constituent weights sum to 100 ± 0.5 % (± 2 % warn) |
| `consistency.cmc100_vs_listings` | reported weight vs weight implied by listings market caps: max deviation ≤ 3 pp ok, ≤ 8 pp warn (observed: ≤ 0.01 pp — CMC100 weights track market caps closely) |
| `consistency.altseason` | CMC official vs our derived altseason: ≤ 10 ok, ≤ 25 warn (methodologies differ) |
| `validity.fng_range` | 0 ≤ value ≤ 100 and `value_classification` matches the value band |
| `validity.fng_history` | daily continuity (gaps > 1.5 d) and range |
| `validity.categories` | `num_tokens` non-negative integer; counts empty, small-sample, missing change, \|change\| > 100 % |

**Score** = `round(100 · Σ(wᵢ·sᵢ) / Σwᵢ)`, `s`: ok = 1, warn = 0.5, fail = 0;
weights: consistency 3, freshness 2, serving 2, validity 1, completeness 1.
A check whose inputs are missing is reported as `warn` with `details.skipped: true`.

## CMC endpoints used

All paths are relative to `https://pro-api.coinmarketcap.com/public-api/` (keyless) or
`https://pro-api.coinmarketcap.com/` with header `X-CMC_PRO_API_KEY` (when `CMC_API_KEY` is set).
Every row was verified by a real **keyless** call on 2026-11-27 (HTTP 200, `status.error_code` 0,
`credit_count` 1). The keyed variant is implemented but was not exercised (no key available).

| # | Endpoint (exact, as called) | Keyless | Used for | Notes from verification |
|---|---|---|---|---|
| 1 | `v1/global-metrics/quotes/latest` | yes ✓ | total mcap, volume, BTC/ETH dominance (+24h change), stablecoin/DeFi/derivatives | `error_code` returned as number |
| 2 | `v3/fear-and-greed/latest` | yes ✓ | F&G value + classification | `error_code` returned as **string** `"0"` |
| 3 | `v3/fear-and-greed/historical?limit=90` | yes ✓ | seed 90 days of F&G history | `timestamp` is unix seconds as a string; daily points |
| 4 | `v1/cryptocurrency/listings/latest?limit=200` | yes ✓ | breadth, derived altseason, dominance + BTC price reconciliation | intermittent HTTP 500 / `error_code` 500 seen; retried |
| 5 | `v1/cryptocurrency/categories` | yes ✓ | sector rotation | 361 categories; per-category `last_updated` = metadata time |
| 6 | `v3/cryptocurrency/quotes/latest?symbol=BTC` | yes ✓ | BTC price cross-check | **returns 14 assets with symbol BTC**; we pin CMC id 1 |
| 7 | `v3/index/cmc100-latest` | yes ✓ | CMC100 value, 24h change, 100 constituent weights | weights in percent, sum 100.03 |
| 8 | `v3/index/cmc100-historical?count=10` | yes ✓ | seed CMC100 daily history | `count` must be 1–10 (`count=30` → HTTP 400) |
| 9 | `v1/altcoin-season-index/latest` | yes ✓ | CMC's official Altcoin Season Index | fields `altcoin_index`, `altcoin_marketcap`, `snapshot_time`, `yearly_high/low(+_date)` |

Not used / not verified: `v1/altcoin-season-index/historical` (documented by CMC; not called, to
save budget), `v3/altcoin-season-index/latest` and `v3/altcoin-season/latest` (guessed paths that returned
errors in earlier probes; CMC's API reference lists only the v1 path above).

# Regime Lens HTTP API

All routes are `GET`, return `application/json; charset=utf-8`, `cache-control: no-store`, and
`access-control-allow-origin: *`. Routes never throw on upstream trouble: missing data is `null`
and the matching `provenance.source` is `"error"` (or `"stale"` when an older copy is served).
Static files are served from `/public` (`/` → `public/index.html`).

Run: `npm start` (live, keyless) · `CMC_OFFLINE=1 npm start` (recorded fixtures, no network).
Env: `PORT` (3000), `DATA_DIR` (`./data`), `CMC_API_KEY` (optional), `CMC_OFFLINE=1`,
`CMC_REFRESH=0` (disable background refresher), `CMC_MIN_SPACING_MS`, `CMC_BUDGET_PER_MIN`.

Numbers are plain JSON numbers in their natural unit: USD for market caps/volumes, **percent**
for `*Pct` and `*Pct24h` fields (e.g. `-0.46` means −0.46 %), **percentage points** for `*Pp`
fields, F&G and altseason are 0–100.

---

## Common objects

### `Provenance` (upstream-backed values)

```jsonc
{
  "endpoint": "/public-api/v1/global-metrics/quotes/latest",   // exact path+query called (null for derived)
  "cmcTimestamp": "2026-11-27T16:22:59.999Z",  // timestamp CMC reports for the data (may be null)
  "fetchedAt": "2026-11-27T16:25:03.431Z",     // when we got it from CMC (fixture: recording time)
  "ageSec": 284,                               // now - fetchedAt
  "ttlSec": 300,                               // our cache TTL for this endpoint
  "cadenceSec": 300,                           // expected CMC update cadence
  "source": "live|cache|stale|fixture|error",
  "stale": false,
  "staleReason": null,     // "ttl_expired_revalidating" | "ttl_expired_cache_only" | "upstream_rate_limited" | "upstream_busy" | "upstream_network" | "upstream_http" | "upstream_budget"
  "status": "ok|error",
  "creditCount": 1,        // CMC credit_count of that response (0 for cache/fixture)
  "attempts": 1,           // upstream attempts it took (0 when not fetched for this request)
  "keyed": false,          // true when CMC_API_KEY is in use (the key itself is never exposed)
  "error": { "kind": "rate_limited|busy|network|http|parse|budget|not_cached|fixture_missing", "message": "...", "httpStatus": 429, "errorCode": "1022" }, // only on error/stale-after-error
  "recordedAt": "..."      // only in fixture mode
}
```

### `DerivedProvenance` (values we compute)

```jsonc
{
  "endpoint": null, "source": "derived", "derived": true,
  "method": "computeBreadth (src/metrics.js)",
  "inputs": [ { "endpoint": "...", "source": "cache", "cmcTimestamp": "...", "ageSec": 12 } ],
  "cmcTimestamp": "...",   // OLDEST input timestamp
  "stale": false           // true if any input was stale
}
```

### `Compare` ("vs yesterday", from our own snapshot history + seeded history)

```jsonc
{
  "metric": "fng", "current": 9,
  "yesterday": { "ts": "...", "value": 10, "origin": "snapshot|seed", "offsetSec": 1200 } | null, // nearest point to now-24h within ±6h
  "deltaVsYesterday": -1 | null,
  "weekAgo": { ...same } | null,            // nearest to now-7d within ±18h
  "deltaVsWeekAgo": 1 | null
}
```

### `QualityCheck`

```jsonc
{
  "id": "consistency.btc_dominance",
  "category": "consistency|freshness|serving|validity|completeness",
  "severity": "ok|warn|fail",
  "weight": 3,
  "zhMessage": "BTC 市占率：全局指标 58.55% vs 列表推算 58.66%（偏差 0.17pp，容差 0.5pp）",
  "enMessage": "BTC dominance: global 58.55% vs listings-derived 58.66% (Δ 0.17pp, tol 0.5pp)",
  "details": { /* check-specific numbers; details.skipped = true when inputs were missing */ }
}
```

Check ids: `serving.<key>`, `freshness.<key>` for keys `global, fng, listings, altseason, cmc100,
categories, btcQuote, fngHistory, cmc100History`; `fields.global`, `fields.fng`, `fields.listings`,
`consistency.btc_dominance`, `consistency.total_mcap`, `consistency.btc_price`,
`consistency.cmc100_weights`, `consistency.cmc100_vs_listings`, `consistency.altseason`,
`validity.fng_range`, `validity.fng_history`, `validity.categories`.

---

## `GET /api/overview`

```jsonc
{
  "generatedAt": "ISO", "mode": "keyless|keyed|fixture",
  "regime": {
    "label": "risk_on|neutral|risk_off|null", "zh": "风险偏好|中性|避险|数据不足", "en": "Risk-on|Neutral|Risk-off|Insufficient data",
    "score": -0.193,            // [-1, 1]
    "coverage": 1,              // share of rule weight that had inputs
    "components": [ { "id": "sentiment|breadth|momentum|dominance", "input": "text", "value": 9, "normalized": -0.82, "weight": 0.3, "contribution": -0.246 } ],
    "rule": "text", "provenance": DerivedProvenance
  },
  "fearGreed": { "value": 9, "classification": "Extreme fear", "zh": "极度恐惧", "updateTime": "ISO", "vs": Compare, "provenance": Provenance },
  "altseason": {
    "official": {                       // CMC's own index (v1/altcoin-season-index/latest)
      "value": 62, "zh": "山寨季|比特币季|中性", "altcoinMarketCap": 853666093540.1,
      "yearlyHigh": 64, "yearlyHighDate": "2026-09-27", "yearlyLow": 14, "yearlyLowDate": "2025-12-19",
      "snapshotTime": "ISO", "vs": Compare, "provenance": Provenance
    },
    "derived": {                        // ours, from listings; ALWAYS label as derived in UI
      "value": 62, "label": "altcoin_season|neutral|bitcoin_season", "zh": "中性", "derived": true,
      "method": "text", "methodZh": "text",
      "inputs": { "window": "90d", "btcChangePct": -22.97, "universe": 100, "valid": 100, "outperformers": 62,
                  "topOutperformers": [ { "symbol": "PIEVERSE", "changePct": 249.68 } ] },
      "vs": Compare, "provenance": DerivedProvenance
    } | null
  },
  "dominance": {
    "btc": 58.55, "eth": 9.91, "btcChange24hPp": -0.19, "ethChange24hPp": -0.04, "btcYesterday": 58.74,
    "vs": Compare,
    "reconciliation": QualityCheck,      // the consistency.btc_dominance check
    "provenance": Provenance
  },
  "market": {
    "totalMarketCap": 2.06e12, "totalMarketCapChange24hPct": -0.46, "totalVolume24h": 6.9e10, "totalVolume24hReported": 5.1e11,
    "altcoinMarketCap": 8.5e11, "stablecoinMarketCap": 2.7e11, "defiMarketCap": 6.2e10, "derivativesVolume24h": 6.8e11,
    "activeCryptocurrencies": 7825, "vs": Compare, "provenance": Provenance
  },
  "cmc100": {
    "value": 117.07, "change24hPct": -0.38, "lastUpdate": "ISO", "nextUpdate": "ISO", "constituentCount": 100,
    "topConstituents": [ { "symbol": "BTC", "name": "Bitcoin", "id": 1, "weightPct": 68 } ],   // top 10 by weight
    "provenance": Provenance, "vs": Compare
  },
  "breadth": {
    "advancersPct24h": 57.3, "advancersPct7d": 69.7, "median24h": 0.45, "median7d": 3.07,
    "concentration": { "signal": "concentrated|broad|balanced|null", "zh": "大盘股主导（集中）|中小市值跑赢（扩散）|大小市值同步|数据不足", "rule": "text" },
    "provenance": DerivedProvenance
  } | null,
  "divergence": {
    "signal": "bullish_divergence|bearish_divergence|aligned|null", "zh": "text", "gap": -1.218, "threshold": 0.5,
    "inputs": { "fng": 9, "advancersPct": 69.7, "window": "7d" }, "rule": "text", "provenance": DerivedProvenance
  },
  "quality": { "score": 99, "summary": { "ok": 29, "warn": 1, "fail": 0 } }
}
```

## `GET /api/breadth`

Top 200 by CMC rank, excluding stablecoins and pegged tokens (wrapped BTC/ETH, LST receipts, gold).

```jsonc
{
  "generatedAt": "ISO",
  "universe": { "requested": 200, "received": 200, "used": 185, "excluded": { "stablecoins": ["USDT", "..."], "pegged": ["XAUt", "PAXG"] } },
  "advancersPct": { "24h": 57.3, "7d": 69.7, "30d": 6.5 },     // % of used assets with positive change
  "advancers":    { "24h": 106, "7d": 129, "30d": 12 },
  "decliners":    { "24h": 79, "7d": 56, "30d": 173 },
  "median":       { "24h": 0.45, "7d": 3.07, "30d": -26.41 },  // median % change
  "missing":      { "24h": 0, "7d": 0, "30d": 0 },
  "weighted": {
    "24h": { "capWeighted": -0.35, "equalWeighted": 0.45, "gapPp": -0.8, "signal": "concentrated|broad|balanced" },
    "7d":  { "capWeighted": 1.58, "equalWeighted": 3.06, "gapPp": -1.48, "signal": "balanced" }
  },
  "concentration": { "signal": "balanced", "zh": "大小市值同步", "rule": "text" },
  "btc": { "change24hPct": -0.6, "change7dPct": 1.19, "change30dPct": -25.29, "change90dPct": -22.97 },
  "divergence": { /* same as overview.divergence */ },
  "provenance": DerivedProvenance,
  "inputProvenance": Provenance                                // listings
}
// if listings unavailable: { "generatedAt", "error": "listings unavailable", "inputProvenance" }
```

## `GET /api/sectors[?all=1]`

```jsonc
{
  "generatedAt": "ISO", "window": "24h",
  "benchmark": { "changePct": -0.39, "source": "global_total_market_cap_24h|median_category" },
  "rule": "text",
  "universe": { "total": 361, "ranked": 282, "smallSample": 10, "distorted": 3, "eligible": 269, "minMarketCap": 50000000, "minTokens": 5, "distortionPp": 20 },
  "leaders":  [ Sector ],   // top 10 eligible (not smallSample, not distorted), best first
  "laggards": [ Sector ],   // bottom 10 eligible, worst first
  "allCount": 282,          // without ?all=1
  "all": [ Sector ],        // only with ?all=1: every ranked category incl. flagged ones
  "provenance": DerivedProvenance,
  "inputProvenance": { "categories": Provenance, "global": Provenance }
}
// Sector:
{
  "id": "…", "name": "Intent", "title": "Intent", "numTokens": 24,
  "avgPriceChange": 15.7,       // CMC equal-weighted mean 24h % change of members
  "marketCap": 1.2e9, "marketCapChange": 6.0, "volume": 3.1e8, "volumeChange": 40.2,
  "lastUpdated": "ISO",         // CMC category METADATA edit time, not data time
  "relativeStrengthPp": 16.09,  // avgPriceChange - benchmark
  "score": 0.957,               // [-1, 1]
  "smallSample": false, "distorted": false, "rank": 1
}
```

## `GET /api/quality`

```jsonc
{
  "generatedAt": "ISO", "mode": "keyless",
  "score": 99,                                    // 0-100
  "summary": { "ok": 29, "warn": 1, "fail": 0 },
  "formula": "score = round(100 * Σ(w·s) / Σw); s: ok=1, warn=0.5, fail=0; w: consistency 3, freshness 2, serving 2, validity 1, completeness 1",
  "checks": [ QualityCheck ]
}
```

## `GET /api/history?metrics=fng,cmc100&days=30&resolution=daily|raw`

`metrics` (or `metric`) optional — default: all. `days` 1–365 (default 30). `resolution` default
`daily` (one point per UTC day; our snapshot beats a seeded point on the same day).

```jsonc
{
  "generatedAt": "ISO", "mode": "keyless", "days": 30, "resolution": "daily",
  "metrics": {
    "fng": [ { "ts": "2026-11-21T00:00:00.000Z", "value": 8, "origin": "seed|snapshot" } ],
    "btcDominance": [...], "ethDominance": [...], "totalMarketCap": [...], "totalVolume24h": [...], "cmc100": [...],
    "altseasonOfficial": [...], "altseasonDerived": [...], "advancersPct24h": [...], "advancersPct7d": [...],
    "median24h": [...], "median7d": [...], "regimeScore": [...], "qualityScore": [...]
  },
  "store": { "file": "snapshots.jsonl", "snapshots": 1, "seeds": 100, "firstSnapshot": "ISO|null", "lastSnapshot": "ISO|null" },
  "origins": { "snapshot": "text", "seed": "text" }
}
```

Seeded series: `fng` (90 days from `v3/fear-and-greed/historical`) and `cmc100` (10 days from
`v3/index/cmc100-historical`). All other metrics accumulate from our hourly snapshots.

## `GET /api/provenance[?limit=50]`

```jsonc
{
  "generatedAt": "ISO", "mode": "keyless|keyed|fixture",
  "baseUrl": "https://pro-api.coinmarketcap.com/public-api/" | null,
  "uptimeSec": 120,
  "counters": { "cacheHits": 45, "cacheMisses": 1, "staleServed": 0, "fixtureServed": 0, "liveCalls": 1, "liveOk": 1,
                "rateLimitHits": 0, "busyHits": 0, "otherErrors": 0, "creditsUsed": 1 },
  "cacheHitRate": 0.978,
  "budget": { "policy": "text", "minSpacingMs": 3000, "perMinuteEstimate": 5, "usedLastMinute": 1, "remainingThisMinute": 4,
              "rateLimited": false, "cooldownUntil": "ISO|null", "nextSlotInMs": 0 },
  "inflight": ["v1/cryptocurrency/listings/latest?limit=200"],
  "cache": [ { "key": "global", "endpoint": "...", "fetchedAt": "ISO", "cmcTimestamp": "ISO", "ageSec": 12, "ttlSec": 300 } ],
  "ledger": [   // newest first, last `limit` upstream calls (in-memory, resets on restart)
    { "at": "ISO", "endpoint": "...", "attempt": 1, "waitedMs": 0, "durationMs": 86, "httpStatus": 200, "errorCode": "0",
      "outcome": "ok|rate_limited|busy|error|parse_error|empty|network_error", "creditCount": 1, "message": null }
  ],
  "refresher": { "enabled": true, "tickMs": 20000, "ticks": 2, "refreshes": 1, "skippedForBudget": 0, "lastTickAt": "ISO",
                 "lastRefreshed": { "key": "global", "at": "ISO" } | null, "lastSnapshotAttempt": "ISO|null", "lastError": null },
  "snapshots": { "file": "...", "snapshots": 1, "seeds": 100, "firstSnapshot": "ISO", "lastSnapshot": "ISO" },
  "endpoints": [ { "key": "global", "path": "v1/global-metrics/quotes/latest", "defaultQuery": null, "ttlSec": 300,
                   "cadenceSec": 300, "zh": "全局指标", "keyless": true, "timestampField": null } ]
}
```

## `GET /api/briefing[?engine=template][&refresh=1]`

Daily Chinese briefing (`src/briefing.js`). `engine=template` skips the optional LLM polish; `refresh=1`
bypasses the briefing cache (keyed by Beijing date + input hash, so refreshing the page does not recompute
or re-call the LLM).

```jsonc
{
  "generatedAt": "ISO", "mode": "fixture|keyless|keyed",
  "date": "2026-11-28",                       // Beijing (Asia/Shanghai) date
  "title": "加密市场每日简报｜2026年11月28日（离线样本）",
  "headline": "text",
  "sections": [                               // ids in this order: summary, market, breadth, sectors, quality, risk
    { "id": "summary", "title": "今日要点",
      "body": "markdown-lite: paragraphs separated by \n\n, only **bold**",
      "facts": [ { "label": "恐惧与贪婪指数", "value": "9", "provenanceRef": "fng" } ] }
  ],
  "disclaimer": "text",
  "engine": "template|llm",
  "engineReason": "no_api_key|template_requested|validated|llm_failed: …|llm_rejected: …",
  "llm": { "model": "claude-sonnet-5-5" },     // only when engine = llm
  "dataStatus": { "fixture": true, "staleSources": ["global"], "unavailableSources": [] },
  "provenance": [ { "ref": "fng", "endpoint": "/public-api/v3/fear-and-greed/latest", "cmcTimestamp": "ISO", "fetchedAt": "ISO",
                    "source": "fixture|live|cache|stale|error|derived|snapshot", "method": "…(derived only)", "inputs": ["…"] } ],
  "inputHash": "16 hex", "cache": { "hit": false, "key": "2026-11-28-<hash>-template", "cachedAt": "ISO (hits only)" }
}
```

Every number in `headline`/`body` appears in that section's `facts`, and every fact's `provenanceRef`
is in `provenance` (enforced by tests). LLM polish runs only when `ANTHROPIC_API_KEY` is set (model:
`BRIEFING_MODEL`, default `claude-sonnet-5-5`); its output is accepted only if every number token it
contains already appears in the same template section, all six sections are present, the
disclaimer/fixture/stale notices survive and no markdown beyond bold is used — otherwise the template is
returned with `engineReason: "llm_rejected: …"`. CLI: `npm run briefing [-- --json|--write|--out f|--template|--refresh]`
(markdown to stdout; `--write` → `briefings/YYYY-MM-DD.md`). Sample: `docs/sample-briefing.md`.

## `GET /healthz`

```jsonc
{ "ok": true, "mode": "keyless", "uptimeSec": 2, "rateLimited": false, "cachedEndpoints": 9,
  "snapshots": { /* as above */ }, "refresher": { /* as above */ } }
```

Errors: unknown `/api/*` → 404 `{ "error": "not found", "routes": [...] }`; non-GET → 405;
handler crash → 500 `{ "error": "internal error", "message": "..." }`.

# 市场脉络 · Regime Lens

**A Chinese-first crypto market-intelligence dashboard and daily briefing agent, built on the CoinMarketCap API — where every number shows where it came from.**

Built for *Build with CMC: API Hackathon* (Round 2) · Tracks: Data and Visualisation (primary), AI Agents and Automation · `#BuildwithCMC`

| 市场状态 Regime | 板块轮动 Sector rotation |
|---|---|
| ![regime](docs/screenshots/regime-dark-zh.png) | ![sectors](docs/screenshots/sectors-light-zh.png) |

| 数据溯源 Provenance & quality | 每日简报 Briefing |
|---|---|
| ![quality](docs/screenshots/quality-dark-zh.png) | ![briefing](docs/screenshots/briefing-light-zh.png) |

## Why this is different

Most crypto dashboards show prices. Regime Lens is a **data-quality-first** market read, built the way a data-platform team would:

1. **Provenance on every number** — click ⓘ to see the exact endpoint, the timestamp *CMC* reports for the data, when we fetched it, cache age vs TTL, and whether it is `live`, `cache`, `stale`, `fixture` or `derived` (with its inputs).
2. **Cross-source reconciliation** — 30 checks with a documented 0–100 quality score: e.g. CMC global BTC dominance vs dominance recomputed from listings; CMC's official Altcoin Season Index vs our own derived one; CMC100 weights sum; per-source freshness against its expected cadence.
3. **Rate-limit discipline** — the keyless API is tightly limited (we saw 429s after ~3 quick calls). One-at-a-time request queue, call spacing and rolling budget, per-endpoint TTL cache (memory + disk), request coalescing, retry/backoff, and stale-while-error. Typical live run: cache hit rate ~96%, 0 rate-limit hits.
4. **Insight, not tickers** — a regime score with visible component weights; *sentiment vs breadth divergence*; cap-weighted vs equal-weighted return gap (concentration); a sector relative-strength quadrant that **flags** small-sample (<5 tokens) and outlier-distorted categories instead of ranking them (e.g. CMC's "Gambling" category averages +340% from one small-coin pump while its market cap moved +0.1%).
5. **Chinese-first** — UI, regime labels (风险偏好 / 中性 / 避险), units (万亿/亿) and a daily briefing written in natural Mandarin; EN toggle included.
6. **Honest briefing agent** — a deterministic template engine where every number is a registered fact linked to provenance, and which says so when data is stale or from fixtures. Optional LLM rewrite is accepted only if every number is unchanged; otherwise it falls back.

## Quick start

Requires **Node 24+**. No dependencies to install, no API key needed.

```bash
git clone <this repo> && cd regime-lens   # or the repo directory name
npm start                  # live, keyless CMC public API → http://localhost:3000
CMC_OFFLINE=1 npm start    # recorded fixtures: no network, no rate limit (good for demos)
npm test                   # 60 tests, fully offline
npm run briefing           # print today's Chinese briefing as markdown (--json, --write, --template)
npm run snapshot           # append a snapshot to data/ (for cron)
npm run record-fixtures    # re-record fixtures (slow: respects the rate limit)
```

Optional environment variables:

| Variable | Effect |
|---|---|
| `CMC_API_KEY` | Use the keyed Pro API (higher limits, faster spacing). Sent only as a request header; never logged or persisted. *The keyed path is implemented but was not exercised in testing.* |
| `CMC_OFFLINE=1` | Serve `fixtures/` (provenance says `source: fixture`). |
| `ANTHROPIC_API_KEY`, `BRIEFING_MODEL` | Enable the optional LLM rewrite of the briefing (default model `claude-sonnet-5-5`). *Only tested against a mocked HTTP layer, not a live call.* |
| `PORT`, `DATA_DIR`, `CMC_MIN_SPACING_MS`, `CMC_BUDGET_PER_MIN` | See `src/config.js`. |

Tip: on the keyless API, let the server warm for a couple of minutes after first start; the refresher spends the budget one call at a time.

## CMC API endpoints used (all verified with real keyless calls)

Base: `https://pro-api.coinmarketcap.com/public-api/`

| Endpoint | Used for |
|---|---|
| `v1/global-metrics/quotes/latest` | Total cap, volume, BTC/ETH dominance |
| `v3/fear-and-greed/latest` · `v3/fear-and-greed/historical?limit=90` | Sentiment gauge + 90-day history |
| `v1/cryptocurrency/listings/latest?limit=200` | Breadth, concentration, derived Altcoin Season, dominance cross-check |
| `v1/cryptocurrency/categories` | Sector rotation |
| `v3/cryptocurrency/quotes/latest?symbol=BTC` | BTC reference (pinned to CMC id 1 — the symbol maps to 14 assets) |
| `v3/index/cmc100-latest` · `v3/index/cmc100-historical?count=10` | CMC100 value, weights, history |
| `v1/altcoin-season-index/latest` | Official Altcoin Season Index |

Details, cache TTLs, timestamp fields and the quality-score formula: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). JSON shapes: [`docs/API.md`](docs/API.md). Sample output: [`docs/sample-briefing.md`](docs/sample-briefing.md).

## Architecture in one picture

```
CMC public-api ─► src/cmc.js (queue · budget · TTL cache · retry · stale-while-error)
                     └─► {data, provenance}
                          ├─ src/metrics.js   regime · breadth · sectors · divergence · derived altseason
                          ├─ src/quality.js   30 reconciliation/freshness checks → score
                          ├─ src/snapshots.js own history ("vs yesterday")
                          └─ src/briefing.js  Chinese briefing (template + optional verified LLM polish)
                     ► src/server.js  /api/* + static /public (hand-rolled SVG charts, no CDN, works offline)
```

## Known limitations

- Anonymous CMC limits are undocumented and strict; first load after a cold start is slow and the data may be served stale. Use a key or fixtures for demos.
- The categories endpoint has no market-data timestamp, so its freshness check uses response time (weaker guarantee; documented).
- "vs yesterday" comparisons need our own snapshots; until they accumulate, Fear & Greed falls back to the previous daily close (labelled).
- Sector names come from CMC in English.
- Regime label can flip when the score sits near a threshold (−0.20 / +0.20); the UI shows the score and distance.
- Research tool only — not investment advice.

## Submission checklist

See [`docs/SUBMISSION.md`](docs/SUBMISSION.md) and the demo script in [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md).

## License

MIT

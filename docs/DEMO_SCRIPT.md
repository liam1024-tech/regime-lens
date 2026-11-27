# Demo video script — 市场脉络 / Regime Lens

Target length: **2:45–3:00**. Record at 1080p, browser zoom 110%, dark theme for the first half
and a quick toggle to light. Run in live mode for the provenance shots (so `source: live/cache`
is real) and keep `CMC_OFFLINE=1` ready as a fallback for retakes.

Narration language: Chinese (with English subtitles burned in, since the judges are an
international panel). English narration lines are given in *italics* for subtitles.

## Pre-roll checklist
- `npm start` once, 2–3 minutes before recording, so cache and snapshots are warm (the keyless
  API allows only ~3 calls/minute; do not restart during takes).
- Open `http://localhost:3000`, language zh-CN, window 1440×900.
- Have the terminal ready with `npm run briefing` and `curl -s localhost:3000/api/provenance | jq .budget`.

## Shot list

| # | Time | On screen | Narration (中文) | Subtitle (EN) |
|---|------|-----------|------------------|---------------|
| 1 | 0:00–0:12 | Title card → dashboard header. Cursor circles the quality-score badge. | 加密行情工具很多，但很少告诉你：这个数字从哪来、有多新、可不可信。市场脉络，是一个把数据溯源放在第一位的中文市场情报面板。 | Plenty of crypto dashboards show prices. Few tell you where a number came from or whether to trust it. |
| 2 | 0:12–0:40 | **市场状态** tab. Hover regime components; point at Fear & Greed gauge + 90-day sparkline; altseason official vs derived side by side. | 首先是市场状态。恐惧贪婪指数、山寨季指数、BTC 占比和 CMC100，被合成为一个可解释的体制判断——每个分项的权重和规则都摆在明面上。山寨季我们同时展示 CMC 官方值和自己用 Top100 推导的值，两者互相校验。 | Fear & Greed, Altcoin Season, BTC dominance and CMC100 combine into an explainable regime. Official Altcoin Season sits beside our own derived value as a cross-check. |
| 3 | 0:40–1:00 | Divergence callout (情绪 vs 广度); switch to **广度** tab, show cap-weighted vs equal-weighted gap chart. | 真正有价值的是分歧：情绪指数说贪婪，但只有少数币在上涨。市值加权与等权收益的差距，直接量化了行情的集中度。 | The insight is divergence: sentiment says greed, yet few coins advance. The cap-weighted vs equal-weighted gap quantifies concentration. |
| 4 | 1:00–1:30 | **板块轮动** quadrant scatter. Hover a leader; hover a de-emphasised small-sample/distorted sector and show its explanation. | 板块轮动用相对强弱和市值变化画出四象限。注意这些被淡化的点：样本少于五个代币，或者简单平均被个别小币严重拉偏——我们不隐藏它们，而是明确标注为不可靠。 | Sector rotation as a relative-strength quadrant. Faded points are small samples or outlier-distorted — flagged, not hidden. |
| 5 | 1:30–2:10 | **数据溯源** — click ⓘ on a number, popover shows endpoint, CMC timestamp, fetched-at, cache age, source. Then the Provenance & Quality tab: score, checks, call ledger, cache hit rate, budget. | 这是最核心的部分。每个数字都带有溯源：调用了哪个端点、CMC 报告的时间戳、我们的抓取时间、缓存年龄。下面是三十项数据质量校验，比如全局 BTC 占比与榜单推算是否一致、数据是否过期。匿名 API 限流很严，所以我们做了请求排队、预算控制、缓存和过期兜底，让每一次调用都算数。 | Every number carries provenance. 30 quality checks reconcile sources. With a tight anonymous rate limit, a request queue, budget control, caching and stale-while-error keep every call deliberate. |
| 6 | 2:10–2:35 | **每日简报** tab; scroll the briefing; click copy. Cut to terminal: `npm run briefing`. | 每天自动生成的中文市场简报，每个数字都能追溯到数据来源。数据过期或来自离线样本时，简报会如实说明。没有配置大模型也能运行；配置之后，系统会校验大模型输出的每个数字，不一致就回退到模板。 | A daily Chinese briefing where every figure is traceable. It says so honestly when data is stale. An optional LLM rewrite is verified number-by-number, else falls back. |
| 7 | 2:35–2:50 | Terminal: `CMC_OFFLINE=1 npm start`; endpoint list from README; quick light-mode toggle. | 全部基于 CoinMarketCap 免密钥公共 API，九个端点，零依赖，一条命令启动。 | Built entirely on CMC's keyless public API: nine endpoints, zero dependencies, one command to run. |
| 8 | 2:50–3:00 | End card: repo URL, `#BuildwithCMC`. | 市场脉络——让每一个数字都有来路。 | Regime Lens — every number has a source. |

## Recording notes
- Verify the structural claims in shot 5 against `/api/provenance` just before recording
  (check count, quality score). Narration describes the mechanism only — no run-specific figures.
- If a live call is rate-limited mid-take, that is actually a good demo of the stale badge — but
  keep it to one deliberate moment, not an accident.
- The regime label may sit near a boundary; record the whole take in one session so it does not flip.
- Do not show `.env` or any API key on screen.

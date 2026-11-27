#!/usr/bin/env node
// Print the daily Chinese briefing.
//   npm run briefing                 markdown to stdout
//   npm run briefing -- --json       JSON to stdout
//   npm run briefing -- --write      also write briefings/YYYY-MM-DD.md (Beijing date); --out <file> to choose the path
//   npm run briefing -- --template   skip the optional LLM polish even if ANTHROPIC_API_KEY is set
//   npm run briefing -- --refresh    ignore the briefing cache
// Cron example (08:05 Beijing = 00:05 UTC):  5 0 * * *  cd /path/to/app && npm run -s briefing -- --write >/dev/null
// Uses the same disk cache as the server; expired endpoints are refreshed live within the rate budget.
// Diagnostics go to stderr so stdout stays clean.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT_DIR } from '../src/config.js';
import { createApp } from '../src/app.js';
import { gather, buildViews, CORE_KEYS, HISTORY_KEYS } from '../src/collect.js';
import { buildBriefing, toMarkdown } from '../src/briefing.js';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const outIdx = args.indexOf('--out');

const cfg = { ...loadConfig(), refresh: false };
const app = createApp(cfg);
await app.start();
const sources = await gather(app.client, [...CORE_KEYS, ...HISTORY_KEYS], { revalidate: false, maxWaitMs: 120_000 });
const views = buildViews(sources, { store: app.store, now: app.now(), mode: app.mode });
const briefing = await buildBriefing(
  { sources, ...views, store: app.store, client: app.client, now: app.now(), mode: app.mode,
    query: { ...(has('--template') ? { engine: 'template' } : {}), ...(has('--refresh') ? { refresh: '1' } : {}) } },
  { cacheDir: path.join(cfg.dataDir, 'briefing-cache') },
);
const md = toMarkdown(briefing);

if (has('--write') || outIdx >= 0) {
  const file = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : path.join(ROOT_DIR, 'briefings', `${briefing.date}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, md);
  console.error(`[briefing] wrote ${file}`);
}
console.error(`[briefing] date=${briefing.date} mode=${briefing.mode} engine=${briefing.engine}${briefing.engineReason ? ` (${briefing.engineReason})` : ''} cache=${briefing.cache?.hit ? 'hit' : 'miss'}`);
process.stdout.write(has('--json') ? JSON.stringify(briefing, null, 2) + '\n' : md);

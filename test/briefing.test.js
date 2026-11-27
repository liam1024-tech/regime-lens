// Briefing engine tests — offline fixtures only, no network.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { gather, buildViews, CORE_KEYS, HISTORY_KEYS } from '../src/collect.js';
import {
  buildBriefing, buildTemplateBriefing, validateLlmOutput, numberTokens, toMarkdown, clearBriefingCache, SECTION_IDS, DEFAULT_MODEL,
} from '../src/briefing.js';

let base; // fixture ctx as the server builds it

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-brief-'));
  const cfg = loadConfig({ CMC_OFFLINE: '1', DATA_DIR: dataDir });
  const app = createApp(cfg, { fetchImpl: async () => { throw new Error('network must not be used offline'); } });
  await app.start();
  const sources = await gather(app.client, [...CORE_KEYS, ...HISTORY_KEYS]);
  // Fixed clock just after the fixtures were recorded, so the output is stable.
  const now = Date.parse('2026-11-27T16:40:00.000Z');
  base = { sources, ...buildViews(sources, { store: app.store, now, mode: app.mode }), store: app.store, client: app.client, now, mode: app.mode, query: {} };
});

/** Deep-cloned ctx (store/client shared) with a mutator applied. */
function variant(mutate = () => {}) {
  const { store, client, ...rest } = base;
  const c = { ...structuredClone(rest), store, client };
  mutate(c);
  return c;
}
const sec = (b, id) => b.sections.find((s) => s.id === id);
const allText = (b) => [b.title, b.headline, ...b.sections.flatMap((s) => [s.title, s.body, ...s.facts.flatMap((f) => [f.label, f.value])])].join('\n');

function assertTraceable(b) {
  for (const s of b.sections) {
    const allowed = new Set(s.facts.flatMap((f) => [...numberTokens(f.value), ...numberTokens(f.label)]));
    const text = s.id === 'summary' ? `${b.headline}\n${s.body}` : s.body;
    for (const t of numberTokens(text)) assert.ok(allowed.has(t), `section ${s.id}: number ${t} is not backed by a fact`);
    const refs = new Set(b.provenance.map((p) => p.ref));
    for (const f of s.facts) assert.ok(refs.has(f.provenanceRef), `fact ${f.label} -> missing provenance ${f.provenanceRef}`);
  }
}

function assertSane(b) {
  const t = allText(b);
  assert.doesNotMatch(t, /undefined|NaN|Infinity|\{\{|\}\}|\bnull\b|\[object|-0\.00|\+-|--\d/);
  for (const s of b.sections) {
    assert.ok(s.body.trim().length > 0, `${s.id} empty`);
    assert.match(s.body, /[一-鿿]/, `${s.id} has no Chinese`);
    assert.doesNotMatch(s.body, /^\s*(#|[-*]\s)/m, `${s.id}: markdown beyond bold/paragraphs`);
    assert.equal((s.body.match(/\*\*/g) || []).length % 2, 0, `${s.id}: unbalanced bold`);
  }
}

test('fixture briefing: shape, provenance, sanity, traceability', () => {
  const b = buildTemplateBriefing(base);
  for (const k of ['generatedAt', 'mode', 'date', 'title', 'headline', 'sections', 'disclaimer', 'engine', 'provenance']) assert.ok(k in b, k);
  assert.equal(b.engine, 'template');
  assert.equal(b.mode, 'fixture');
  assert.equal(b.date, '2026-11-28'); // Beijing date
  assert.deepEqual(b.sections.map((s) => s.id), SECTION_IDS);
  for (const p of b.provenance) for (const k of ['ref', 'endpoint', 'cmcTimestamp', 'fetchedAt', 'source']) assert.ok(k in p, `${p.ref}.${k}`);
  assert.equal(b.provenance.find((p) => p.ref === 'fng').endpoint, '/public-api/v3/fear-and-greed/latest');
  assertSane(b);
  assertTraceable(b);
  assert.match(b.headline, /9/);
  assert.match(sec(b, 'risk').body, /不构成任何投资建议/);
  // summary: headline + exactly 3 bold-led bullets
  assert.equal((sec(b, 'summary').body.match(/\*\*(情绪|广度|板块)：\*\*/g) || []).length, 3);
  // Chinese units / conventions
  assert.match(sec(b, 'market').body, /万亿美元/);
  assert.match(sec(b, 'market').body, /个百分点/);
  assert.match(sec(b, 'market').body, /较前一日/);
  assert.ok(toMarkdown(b).startsWith('# 加密市场每日简报'));
});

test('fixture honesty: says it is recorded sample data, not live', () => {
  const b = buildTemplateBriefing(base);
  assert.match(b.title, /离线样本/);
  assert.match(sec(b, 'summary').body, /离线样本/);
  assert.match(sec(b, 'quality').body, /离线录制的样本数据/);
  assert.match(sec(b, 'quality').body, /并非实时行情/);
  assert.match(sec(b, 'risk').body, /离线样本/);
  assert.equal(b.dataStatus.fixture, true);
});

test('stale and unavailable sources are disclosed, dependent sections say so', () => {
  const b = buildTemplateBriefing(variant((c) => {
    c.mode = 'keyless';
    for (const r of Object.values(c.sources)) { r.provenance.source = 'cache'; delete r.provenance.recordedAt; }
    Object.assign(c.sources.global.provenance, { source: 'stale', stale: true, staleReason: 'upstream_rate_limited' });
    c.sources.categories = { data: null, provenance: { endpoint: '/public-api/v1/cryptocurrency/categories', source: 'error', status: 'error' } };
    c.sectors = { generatedAt: 'x', error: 'categories unavailable' };
  }));
  assert.doesNotMatch(b.title, /离线样本/);
  const q = sec(b, 'quality').body;
  assert.match(q, /部分数据已过期/);
  assert.match(q, /全局指标/);
  assert.match(q, /上游限流/);
  assert.match(q, /以下数据源本次不可用/);
  assert.match(q, /板块分类/);
  assert.match(q, /公开API/);
  assert.match(sec(b, 'sectors').body, /从略/);
  assert.match(sec(b, 'summary').body, /数据提示/);
  assert.deepEqual(b.dataStatus.staleSources, ['global']);
  assert.deepEqual(b.dataStatus.unavailableSources, ['categories']);
  assertSane(b);
  assertTraceable(b);
});

test('threshold phrasing: extreme fear + bullish divergence (fixture day)', () => {
  const b = buildTemplateBriefing(base);
  assert.match(b.headline, /极度恐惧/);
  assert.match(sec(b, 'market').body, /极度恐惧/);
  assert.match(sec(b, 'breadth').body, /看涨背离/);
  assert.match(sec(b, 'breadth').body, /大小市值表现大体同步/);
  assert.match(sec(b, 'risk').body, /强平风险/);
});

test('threshold phrasing: greed + bearish divergence + concentrated breadth', () => {
  const b = buildTemplateBriefing(variant((c) => {
    c.overview.fearGreed.value = 82;
    c.overview.divergence = { ...c.overview.divergence, signal: 'bearish_divergence', gap: 0.84, inputs: { fng: 82, advancersPct: 40, window: '7d' } };
    c.breadth.advancersPct['7d'] = 40;
    c.breadth.weighted['7d'] = { capWeighted: 4.1, equalWeighted: 0.9, gapPp: 3.2, signal: 'concentrated' };
  }));
  assert.match(b.headline, /情绪偏热/);
  assert.match(b.headline, /82/);
  assert.match(sec(b, 'market').body, /极度贪婪/);
  assert.match(sec(b, 'market').body, /过热/);
  assert.match(sec(b, 'breadth').body, /看跌背离/);
  assert.match(sec(b, 'breadth').body, /抱团/);
  assert.match(sec(b, 'risk').body, /追高/);
  assert.doesNotMatch(sec(b, 'risk').body, /强平风险/);
  assertSane(b);
  assertTraceable(b);
});

test('threshold phrasing: aligned / broad / risk-on and risk-off headlines differ', () => {
  const on = buildTemplateBriefing(variant((c) => {
    c.overview.regime = { ...c.overview.regime, label: 'risk_on', zh: '风险偏好', score: 0.41 };
    c.overview.divergence = { ...c.overview.divergence, signal: 'aligned', gap: 0.1, inputs: { fng: 66, advancersPct: 61, window: '7d' } };
    c.overview.fearGreed.value = 66;
    c.breadth.weighted['7d'] = { capWeighted: 1, equalWeighted: 4.5, gapPp: -3.5, signal: 'broad' };
  }));
  assert.match(on.headline, /风险偏好回升/);
  assert.match(sec(on, 'breadth').body, /情绪与广度基本一致/);
  assert.match(sec(on, 'breadth').body, /向外扩散/);
  assert.match(sec(on, 'market').body, /贪婪/);
  const off = buildTemplateBriefing(variant((c) => {
    c.overview.regime = { ...c.overview.regime, label: 'risk_off', zh: '避险', score: -0.52 };
    c.overview.divergence = { ...c.overview.divergence, signal: 'aligned' };
    c.overview.market.totalMarketCapChange24hPct = -4.37;
  }));
  assert.match(off.headline, /避险情绪主导/);
  assert.match(off.headline, /下跌4\.37%/);
  assert.notEqual(on.headline, off.headline);
  for (const b of [on, off]) { assertSane(b); assertTraceable(b); }
});

test('missing F&G history: says comparison is unavailable instead of inventing it', () => {
  const b = buildTemplateBriefing(variant((c) => {
    c.overview.fearGreed.vs = { metric: 'fng', current: 9, yesterday: null, weekAgo: null, deltaVsYesterday: null, deltaVsWeekAgo: null };
    c.store = { series: () => [] };
  }));
  assert.match(sec(b, 'market').body, /昨日同期数据暂缺/);
  assertTraceable(b);
});

test('sector rotation: small-sample / distorted sectors are excluded and named with a caveat', () => {
  const b = buildTemplateBriefing(variant((c) => {
    c.sectors.all.unshift({ ...c.sectors.leaders[0], id: 'tiny', name: 'Tiny Cats', numTokens: 3, avgPriceChange: 88.8, smallSample: true, distorted: false, rank: 1 });
  }));
  const body = sec(b, 'sectors').body;
  assert.match(body, /小样本/);
  assert.match(body, /Tiny Cats/);
  assert.match(body, /仅3个成分/);
  assert.match(body, /未计入榜单/);
  assert.ok(!b.sections.find((s) => s.id === 'sectors').facts.some((f) => f.label === '领涨：Tiny Cats'));
  assert.match(body, /等权平均/);
  assertTraceable(b);
});

// ---------------------------------------------------------------------------------------------
// LLM validator (fixtures, no network)
// ---------------------------------------------------------------------------------------------

const rewriteOf = (tpl, edit = (x) => x) => edit({
  headline: tpl.headline.replace('并存', '同时出现'),
  sections: tpl.sections.map((s) => ({ id: s.id, title: s.title, body: s.body.replace(/。/g, '。').replace('综合', '综合来看，') })),
});

test('validator accepts a faithful rewrite', () => {
  const tpl = buildTemplateBriefing(base);
  const r = validateLlmOutput(rewriteOf(tpl), tpl);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test('validator rejects invented or altered numbers', () => {
  const tpl = buildTemplateBriefing(base);
  const r1 = validateLlmOutput(rewriteOf(tpl, (x) => { x.sections[1].body += '比特币报价为91234美元。'; return x; }), tpl);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => /91234/.test(e)));
  const r2 = validateLlmOutput(rewriteOf(tpl, (x) => { x.sections[2].body = x.sections[2].body.replace('69.7%', '70%'); return x; }), tpl);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => /number 70 /.test(e)), r2.errors.join());
  const r3 = validateLlmOutput(rewriteOf(tpl, (x) => { x.headline = '近七成币种周线收涨，情绪却停在两个百分点之下'; return x; }), tpl);
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => /Chinese numerals/.test(e)));
});

test('validator rejects structural problems and dropped notices', () => {
  const tpl = buildTemplateBriefing(base);
  const cases = [
    [(x) => { x.sections.pop(); return x; }, /section ids/],
    [(x) => { x.sections[0].body = '## 标题\n- 列表'; return x; }, /markdown/],
    [(x) => { x.sections[5].body = '风险自负。'; return x; }, /disclaimer/],
    [(x) => { x.sections[4].body = '数据质量良好。'; return x; }, /fixture-mode notice/],
    [(x) => { x.sections[3].body += 'undefined'; return x; }, /placeholder/],
    [(x) => { x.headline = ''; return x; }, /headline/],
  ];
  for (const [edit, re] of cases) {
    const r = validateLlmOutput(rewriteOf(tpl, edit), tpl);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => re.test(e)), `${re} in ${r.errors}`);
  }
  assert.equal(validateLlmOutput(null, tpl).ok, false);
});

test('numberTokens canonicalises sign, separators and trailing zeros', () => {
  assert.deepEqual(numberTokens('下跌-0.46%，成交额1,234.50亿，评分-0.196，2.06万亿'), ['0.46', '1234.5', '0.196', '2.06']);
});

// ---------------------------------------------------------------------------------------------
// buildBriefing: engine selection, fallback, cache (fake fetch, no network)
// ---------------------------------------------------------------------------------------------

function fakeFetch(makeText) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const text = makeText(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ model: JSON.parse(init.body).model, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: {} }) };
  };
  fn.calls = calls;
  return fn;
}
const KEY = 'sk-ant-test-secret-key';

test('no API key: template engine, reason no_api_key, cached on second call', async () => {
  clearBriefingCache();
  const a = await buildBriefing(base, { env: {}, cacheDir: null });
  assert.equal(a.engine, 'template');
  assert.equal(a.engineReason, 'no_api_key');
  assert.equal(a.cache.hit, false);
  const b = await buildBriefing(base, { env: {}, cacheDir: null });
  assert.equal(b.cache.hit, true);
  assert.equal(b.generatedAt, a.generatedAt);
  const c = await buildBriefing({ ...base, query: { refresh: '1' } }, { env: {}, cacheDir: null });
  assert.equal(c.cache.hit, false);
});

test('LLM path: validated rewrite is used; key never appears in output; cache avoids a second call', async () => {
  clearBriefingCache();
  const tpl = buildTemplateBriefing(base);
  const f = fakeFetch(() => JSON.stringify(rewriteOf(tpl)));
  const out = await buildBriefing(base, { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl: f, cacheDir: null });
  assert.equal(out.engine, 'llm');
  assert.equal(out.engineReason, 'validated');
  assert.match(out.headline, /同时出现/);
  assert.deepEqual(out.sections.map((s) => s.facts), tpl.sections.map((s) => s.facts)); // facts always from template
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(f.calls[0].body.model, DEFAULT_MODEL);
  assert.equal(f.calls[0].init.headers['x-api-key'], KEY);
  assert.ok(!JSON.stringify(out).includes(KEY));
  const again = await buildBriefing(base, { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl: f, cacheDir: null });
  assert.equal(again.cache.hit, true);
  assert.equal(f.calls.length, 1);
});

test('LLM path: BRIEFING_MODEL respected; invented numbers -> template fallback with reason', async () => {
  clearBriefingCache();
  const tpl = buildTemplateBriefing(base);
  const f = fakeFetch(() => JSON.stringify(rewriteOf(tpl, (x) => { x.sections[1].body += '比特币将涨到150000美元。'; return x; })));
  const out = await buildBriefing(base, { env: { ANTHROPIC_API_KEY: KEY, BRIEFING_MODEL: 'claude-haiku-5-5' }, fetchImpl: f, cacheDir: null });
  assert.equal(f.calls[0].body.model, 'claude-haiku-5-5');
  assert.equal(f.calls[0].body.fallbacks, undefined);
  assert.equal(out.engine, 'template');
  assert.match(out.engineReason, /^llm_rejected: .*150000/);
});

test('LLM path: network/HTTP failures fall back to template and are not cached', async () => {
  clearBriefingCache();
  let n = 0;
  const boom = async () => { n++; throw new TypeError('fetch failed'); };
  const a = await buildBriefing(base, { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl: boom, cacheDir: null });
  assert.equal(a.engine, 'template');
  assert.match(a.engineReason, /^llm_failed: llm_network/);
  await buildBriefing(base, { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl: boom, cacheDir: null });
  assert.equal(n, 2);
  const http = async () => ({ ok: false, status: 401, json: async () => ({ error: { type: 'authentication_error' } }) });
  const b = await buildBriefing({ ...base, query: { refresh: '1' } }, { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl: http, cacheDir: null });
  assert.match(b.engineReason, /llm_http_401: authentication_error/);
  assert.ok(!JSON.stringify(b).includes(KEY));
  const forced = await buildBriefing({ ...base, query: { engine: 'template' } }, { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl: boom, cacheDir: null });
  assert.equal(forced.engineReason, 'template_requested');
});

test('disk cache persists across module-level cache clears', async () => {
  clearBriefingCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-bcache-'));
  const a = await buildBriefing(base, { env: {}, cacheDir: dir });
  assert.equal(fs.readdirSync(dir).length, 1);
  clearBriefingCache();
  const b = await buildBriefing(base, { env: {}, cacheDir: dir });
  assert.equal(b.cache.hit, true);
  assert.equal(b.cache.key, a.cache.key);
});

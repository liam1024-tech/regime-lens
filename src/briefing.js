// Daily Chinese market briefing (每日简报).
//
// Two engines:
//   * template (default): deterministic, offline, every number in the prose is registered as a fact that
//     points at a provenance entry — numbers are never invented.
//   * llm (optional, ANTHROPIC_API_KEY set): the template briefing is rewritten for style via the Anthropic
//     Messages API; the rewrite is accepted only if `validateLlmOutput` proves it uses no number that is not
//     already in the template facts/text. Anything else falls back to the template, and the reason is reported.
//
// buildBriefing(ctx) is called by src/server.js with
//   ctx = { sources, overview, breadth, sectors, quality, snapshotMetrics, store, client, now, mode, query }
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SOURCE_LABELS } from './quality.js';

export const SECTION_IDS = ['summary', 'market', 'breadth', 'sectors', 'quality', 'risk'];
export const DISCLAIMER = '本简报由程序依据 CoinMarketCap 公开数据自动生成，仅供信息参考，不构成任何投资建议。加密资产价格波动剧烈，请独立判断、自担风险。';
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
const TZ = 'Asia/Shanghai';

// ---------------------------------------------------------------------------------------------
// Formatting (mainland conventions: 万亿/亿, 个百分点, no spaces between digits and Chinese)
// ---------------------------------------------------------------------------------------------

const ok = (v) => typeof v === 'number' && Number.isFinite(v);
const fx = (v, dp) => {
  const s = Math.abs(v).toFixed(dp);
  return Number(s) === 0 ? (0).toFixed(dp) : s; // never "-0.00"
};
const trim0 = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
/** "+0.45%" / "-0.46%" */
export const pctSigned = (v, dp = 2) => `${Number(fx(v, dp)) === 0 ? '' : v > 0 ? '+' : '-'}${fx(v, dp)}%`;
/** "上涨0.45%" / "下跌0.46%" / "基本持平" */
export const chg = (v, dp = 2, up = '上涨', down = '下跌') => (Number(fx(v, dp)) === 0 ? '基本持平' : `${v > 0 ? up : down}${fx(v, dp)}%`);
/** percentage points */
export const ppSigned = (v, dp = 2) => `${Number(fx(v, dp)) === 0 ? '' : v > 0 ? '+' : '-'}${trim0(fx(v, dp))}个百分点`;
const ppChg = (v, dp = 2, up = '上升', down = '下降') => (Number(fx(v, dp)) === 0 ? '基本持平' : `${v > 0 ? up : down}${trim0(fx(v, dp))}个百分点`);
const pctPlain = (v, dp = 1) => `${trim0(fx(v, dp))}%`;
/** USD amount in 万亿/亿/万 */
export function usdZh(v) {
  if (!ok(v)) return null;
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}万亿美元`;
  if (a >= 1e10) return `${(v / 1e8).toFixed(0)}亿美元`;
  if (a >= 1e8) return `${trim0((v / 1e8).toFixed(1))}亿美元`;
  if (a >= 1e4) return `${(v / 1e4).toFixed(0)}万美元`;
  return `${v.toFixed(0)}美元`;
}

const dtf = (opts) => new Intl.DateTimeFormat('zh-CN', { timeZone: TZ, hourCycle: 'h23', ...opts });
function bjParts(ms) {
  const p = Object.fromEntries(dtf({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return p;
}
/** YYYY-MM-DD in Beijing time */
export function bjDate(ms) { const p = bjParts(ms); return `${p.year}-${p.month}-${p.day}`; }
/** "11月28日 00:23" (Beijing) */
function bjTime(iso) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const p = bjParts(t);
  return `${Number(p.month)}月${Number(p.day)}日 ${p.hour}:${p.minute}`;
}
/** "11月26日" for a UTC daily point */
const cnDate = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || ''); return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : ymd; };
const utcDay = (iso) => { const d = new Date(iso); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`; };

// Common CMC category names -> customary Chinese names; unknown names stay as-is.
const SECTOR_ZH = {
  'Perpetuals': '永续合约', 'Memes': 'Meme', 'Robinhood Memes': 'Robinhood Meme',
  'Artificial Intelligence (AI)': '人工智能', 'AI Agents': 'AI智能体', 'AI Big Data': 'AI大数据', 'Gaming': '链游', 'Metaverse': '元宇宙',
  'Decentralized Finance (DeFi)': 'DeFi', 'Real World Assets': '现实世界资产（RWA）', 'Tokenized Assets': '代币化资产',
  'Exchange-based Tokens': '平台币', 'Centralized Exchange (CEX) Token': '平台币', 'Privacy': '隐私', 'Oracles': '预言机',
  'Storage': '存储', 'Data Availability': '数据可用性', 'Neobank': '新型银行（Neobank）',
  'Trading Card Game (TCG)': '集换式卡牌（TCG）', 'Energy': '能源', 'Gambling': '博彩', 'Sports': '体育',
  'Zero Knowledge Proofs': '零知识证明', 'Liquid Staking Derivatives': '流动性质押', 'Restaking': '再质押',
  'NFTs & Collectibles': 'NFT与收藏品', 'Payments': '支付', 'Interoperability': '跨链互操作', 'Social Money': '社交代币',
  'Decentralized Exchange (DEX) Token': 'DEX代币', 'Lending & Borrowing': '借贷', 'Yield Farming': '流动性挖矿',
  'Prediction Markets': '预测市场', 'SocialFi': 'SocialFi', 'Launchpad': 'Launchpad', 'Gold-backed': '黄金锚定',
};
export function sectorZh(name) {
  if (!name) return '未知板块';
  if (SECTOR_ZH[name]) return SECTOR_ZH[name];
  let m = /^(.+) Ecosystem$/.exec(name); if (m) return `${m[1]}生态`;
  m = /^(.+) Portfolio$/.exec(name); if (m) return `${m[1]}投资组合`;
  return `“${name}”`;
}

// ---------------------------------------------------------------------------------------------
// Provenance registry
// ---------------------------------------------------------------------------------------------

function makeProvenance(ctx) {
  const used = new Map();
  const src = ctx.sources || {};
  const fromUpstream = (ref, key) => {
    const p = src[key]?.provenance;
    return p ? { ref, endpoint: p.endpoint ?? null, cmcTimestamp: p.cmcTimestamp ?? null, fetchedAt: p.fetchedAt ?? null, source: p.source ?? null, stale: !!p.stale, staleReason: p.staleReason ?? null }
      : { ref, endpoint: null, cmcTimestamp: null, fetchedAt: null, source: 'error' };
  };
  const fromDerived = (ref, dp) => ({
    ref, endpoint: null, cmcTimestamp: dp?.cmcTimestamp ?? null, fetchedAt: null, source: 'derived',
    method: dp?.method ?? null, inputs: (dp?.inputs || []).map((i) => i.endpoint), stale: !!dp?.stale,
  });
  const ov = ctx.overview || {};
  const builders = {
    'derived.regime': () => fromDerived('derived.regime', ov.regime?.provenance),
    'derived.breadth': () => fromDerived('derived.breadth', ctx.breadth?.provenance || ov.breadth?.provenance),
    'derived.divergence': () => fromDerived('derived.divergence', ov.divergence?.provenance),
    'derived.altseason': () => fromDerived('derived.altseason', ov.altseason?.derived?.provenance),
    'derived.sectors': () => fromDerived('derived.sectors', ctx.sectors?.provenance),
    'quality': () => ({ ref: 'quality', endpoint: null, cmcTimestamp: null, fetchedAt: null, source: 'derived', method: 'runQualityChecks (src/quality.js)', inputs: Object.values(src).map((r) => r?.provenance?.endpoint).filter(Boolean) }),
    'history.fng': () => ({ ...fromUpstream('history.fng', 'fngHistory'), note: '日线历史（种子数据 + 本地快照）' }),
    'history.cmc100': () => ({ ...fromUpstream('history.cmc100', 'cmc100History'), note: '日线历史（种子数据 + 本地快照）' }),
    'history.snapshots': () => ({ ref: 'history.snapshots', endpoint: null, cmcTimestamp: null, fetchedAt: null, source: 'snapshot', note: '本地小时级快照（data/snapshots*.jsonl）' }),
  };
  return {
    ref(r) {
      if (!used.has(r)) used.set(r, builders[r] ? builders[r]() : fromUpstream(r, r));
      return r;
    },
    list: () => [...used.values()],
  };
}

function makeSection(id, title, prov) {
  const facts = [];
  const paras = [];
  return {
    id, title, facts, paras,
    /** register a fact; returns its value so prose can reuse it verbatim */
    f(label, value, ref) {
      const v = String(value);
      if (!facts.some((x) => x.label === label && x.value === v)) facts.push({ label, value: v, provenanceRef: prov.ref(ref) });
      return v;
    },
    p(s) { if (s) paras.push(s); },
    done() { return { id, title, body: paras.join('\n\n'), facts }; },
  };
}

// ---------------------------------------------------------------------------------------------
// History helpers (daily F&G series for "vs previous day" and streaks)
// ---------------------------------------------------------------------------------------------

function fngDaily(ctx) {
  try {
    return ctx.store?.series?.('fng', { sinceMs: ctx.now - 60 * 86400_000, resolution: 'daily' }) || [];
  } catch { return []; }
}

/** Previous-day F&G: Compare.yesterday if present, else last daily point before today (UTC) within 48h. */
function fngPrevDay(ctx, vs) {
  if (vs?.yesterday && ok(vs.yesterday.value)) return { value: vs.yesterday.value, ts: vs.yesterday.ts, origin: vs.yesterday.origin, daily: false };
  const today = new Date(ctx.now).toISOString().slice(0, 10);
  const pts = fngDaily(ctx).filter((p) => p.ts.slice(0, 10) < today && ctx.now - Date.parse(p.ts) <= 48 * 3600_000);
  const last = pts.at(-1);
  return last ? { value: last.value, ts: last.ts, origin: last.origin, daily: true } : null;
}

/** Consecutive daily points (incl. today's value) in the same F&G band. */
function fngStreak(ctx, value, band) {
  const pts = fngDaily(ctx);
  const today = new Date(ctx.now).toISOString().slice(0, 10);
  const days = pts.filter((p) => p.ts.slice(0, 10) < today).reverse();
  let n = band(value) ? 1 : 0;
  if (!n) return 0;
  let prevDay = Date.parse(today);
  for (const p of days) {
    const d = Date.parse(p.ts.slice(0, 10));
    if (prevDay - d > 1.5 * 86400_000 || !band(p.value)) break;
    n++; prevDay = d;
  }
  return n;
}

const fngBand = (v) => (v <= 24 ? 'extreme_fear' : v <= 44 ? 'fear' : v <= 55 ? 'neutral' : v <= 75 ? 'greed' : 'extreme_greed');
const FNG_ZH = { extreme_fear: '极度恐惧', fear: '恐惧', neutral: '中性', greed: '贪婪', extreme_greed: '极度贪婪' };

// ---------------------------------------------------------------------------------------------
// Template engine
// ---------------------------------------------------------------------------------------------

/** Pull every input the template needs into one flat object (nulls where missing). */
function readInputs(ctx) {
  const ov = ctx.overview || {};
  const b = ctx.breadth && !ctx.breadth.error ? ctx.breadth : null;
  const s = ctx.sectors && !ctx.sectors.error ? ctx.sectors : null;
  const q = ctx.quality || {};
  return {
    mode: ctx.mode || ov.mode || 'unknown',
    regime: ov.regime || null,
    fng: ok(ov.fearGreed?.value) ? ov.fearGreed.value : null,
    fngVs: ov.fearGreed?.vs || null,
    mcap: ov.market?.totalMarketCap ?? null,
    mcapChg: ov.market?.totalMarketCapChange24hPct ?? null,
    vol: ov.market?.totalVolume24h ?? null,
    btcDom: ov.dominance?.btc ?? null,
    btcDomChg: ov.dominance?.btcChange24hPp ?? null,
    ethDom: ov.dominance?.eth ?? null,
    altOff: ov.altseason?.official || null,
    altDer: ov.altseason?.derived || null,
    cmc100: ov.cmc100 || null,
    divergence: ov.divergence || null,
    b, s, q,
  };
}

function buildSummary(I, prov, parts) {
  const S = makeSection('summary', '今日要点', prov);
  const { fng, divergence: dv, regime, b } = I;
  const adv7 = b?.advancersPct?.['7d'];
  const adv24 = b?.advancersPct?.['24h'];
  let headline;
  if (dv?.signal === 'bullish_divergence' && ok(fng) && ok(adv7)) {
    headline = `情绪${FNG_ZH[fngBand(fng)]}与${adv7 >= 65 ? '周线普涨' : adv7 >= 50 ? '多数币种周线收涨' : '广度改善'}并存：恐惧与贪婪指数仅${S.f('恐惧与贪婪指数', fng, 'fng')}，但${S.f('近一周上涨币种占比', pctPlain(adv7), 'derived.breadth')}的币种近一周收涨`;
  } else if (dv?.signal === 'bearish_divergence' && ok(fng) && ok(adv7)) {
    headline = `情绪偏热而广度走弱：恐惧与贪婪指数升至${S.f('恐惧与贪婪指数', fng, 'fng')}，近一周收涨的币种却仅占${S.f('近一周上涨币种占比', pctPlain(adv7), 'derived.breadth')}`;
  } else if (regime?.label === 'risk_on' && ok(adv24)) {
    headline = `风险偏好回升：${S.f('单日上涨币种占比', pctPlain(adv24), 'derived.breadth')}的币种单日收涨，市场状态评分转入“风险偏好”区间`;
  } else if (regime?.label === 'risk_off' && ok(I.mcapChg)) {
    headline = `避险情绪主导：加密总市值单日${chg(I.mcapChg)}，市场状态评分落入“避险”区间`;
    S.f('总市值单日涨跌', pctSigned(I.mcapChg), 'global');
  } else if (regime?.label === 'neutral' && ok(I.mcapChg)) {
    headline = `市场窄幅震荡：总市值单日${chg(I.mcapChg)}，${ok(fng) ? `情绪仍处“${FNG_ZH[fngBand(fng)]}”` : '方向尚不明朗'}`;
    S.f('总市值单日涨跌', pctSigned(I.mcapChg), 'global');
  } else {
    headline = '关键数据缺失，今日简报仅作有限参考';
  }

  for (const [lead, text, facts] of parts) {
    if (!text) continue;
    for (const [label, value, ref] of facts) S.f(label, value, ref);
    S.p(`**${lead}：**${text}`);
  }
  if (!S.paras.length) S.p('今日核心数据源均不可用，暂无法给出要点。');
  return { section: S.done(), headline, bullets: S.paras.slice() };
}

function buildMarket(I, ctx, prov) {
  const S = makeSection('market', '市场状态', prov);
  const bullets = {};
  const { regime, fng } = I;

  // 1) Regime + market cap + dominance
  const p1 = [];
  if (regime?.label) {
    const sc = S.f('市场状态评分', regime.score.toFixed(3), 'derived.regime');
    const near = regime.label === 'neutral' && (regime.score <= -0.15 || regime.score >= 0.15);
    const side = regime.score < 0 ? '避险' : '风险偏好';
    const thr = regime.score < 0 ? '-0.20' : '0.20';
    p1.push(`综合情绪、广度、动量与比特币市占率四项指标，今日市场状态评分为${sc}，判定为“${regime.zh}”${
      near ? `，但已逼近“${side}”阈值（${S.f(`${side}阈值`, thr, 'derived.regime')}），需留意状态切换` : regime.label === 'neutral' ? '，多空力量大体均衡' : ''}。`);
    if (ok(regime.coverage) && regime.coverage < 1) p1.push(`（部分输入缺失，指标覆盖度${S.f('评分输入覆盖度', pctPlain(regime.coverage * 100, 0), 'derived.regime')}。）`);
  }
  if (ok(I.mcap)) {
    let t = `加密总市值${S.f('加密总市值', usdZh(I.mcap), 'global')}`;
    if (ok(I.mcapChg)) { S.f('总市值单日涨跌', pctSigned(I.mcapChg), 'global'); t += `，单日${chg(I.mcapChg)}`; }
    if (ok(I.vol)) t += `；全网单日成交额${S.f('单日成交额', usdZh(I.vol), 'global')}`;
    p1.push(t + '。');
  }
  if (ok(I.btcDom)) {
    let t = `比特币市占率${S.f('比特币市占率', pctPlain(I.btcDom, 2), 'global')}`;
    if (ok(I.btcDomChg)) {
      S.f('比特币市占率单日变化', ppSigned(I.btcDomChg), 'global');
      t += `，较前一日${ppChg(I.btcDomChg)}`;
      if (Math.abs(I.btcDomChg) >= 0.1) t += I.btcDomChg < 0 ? '，资金暂未进一步向比特币集中' : '，资金有向比特币集中的迹象，风险偏好偏弱';
    }
    p1.push(t + '。');
  }
  S.p(p1.join(''));

  // 2) Fear & Greed
  if (ok(fng)) {
    const band = fngBand(fng);
    const v = S.f('恐惧与贪婪指数', fng, 'fng');
    let t = `恐惧与贪婪指数报${v}，处于“${FNG_ZH[band]}”区间`;
    const prev = fngPrevDay(ctx, I.fngVs);
    const cmp = [];
    if (prev) {
      const ref = prev.daily ? 'history.fng' : prev.origin === 'snapshot' ? 'history.snapshots' : 'history.fng';
      const pv = S.f(prev.daily ? `前一日（${utcDay(prev.ts)}）日线读数` : '昨日同期读数', prev.value, ref);
      const d = fng - prev.value;
      cmp.push(d === 0 ? `与${prev.daily ? '前一日日线' : '昨日'}（${pv}）持平` : `较${prev.daily ? '前一日日线' : '昨日'}（${pv}）${d > 0 ? '回升' : '回落'}${S.f('较前一日变化', `${d > 0 ? '+' : '-'}${Math.abs(d)}点`, ref).slice(1)}`);
    } else cmp.push('昨日同期数据暂缺（本地快照尚未覆盖）');
    const wk = I.fngVs?.weekAgo;
    if (wk && ok(wk.value)) {
      const ref = wk.origin === 'snapshot' ? 'history.snapshots' : 'history.fng';
      const wv = S.f('一周前读数', wk.value, ref);
      const d = fng - wk.value;
      cmp.push(d === 0 ? `与一周前（${wv}）持平` : `较一周前（${wv}）${d > 0 ? '上升' : '下降'}${S.f('较一周前变化', `${d > 0 ? '+' : '-'}${Math.abs(d)}点`, ref).slice(1)}`);
    }
    t += `，${cmp.join('，')}。`;
    const streak = fngStreak(ctx, fng, (x) => fngBand(x) === band);
    if (streak >= 3) t += `按日线统计，指数已连续${S.f(`连续处于“${FNG_ZH[band]}”天数`, `${streak}天`, 'history.fng')}停留在该区间。`;
    t += {
      extreme_fear: '情绪面已相当悲观，这一区间往往伴随恐慌盘集中释放，波动明显放大。',
      fear: '市场整体偏谨慎，追涨意愿有限。',
      neutral: '情绪面没有明显倾向。',
      greed: '市场情绪偏乐观，需留意追高资金带来的波动。',
      extreme_greed: '情绪已显著过热，历史上这一区间回撤风险较高。',
    }[band];
    S.p(t);
  } else {
    S.p('恐惧与贪婪指数本次未能获取，情绪面判断从略。');
  }

  // 3) Altseason official vs derived
  const off = I.altOff, der = I.altDer;
  if (ok(off?.value) || ok(der?.value)) {
    const parts = [];
    if (ok(off?.value)) {
      parts.push(`CMC官方山寨季指数为${S.f('CMC官方山寨季指数', off.value, 'altseason')}（${off.zh}）`);
      if (ok(off.yearlyHigh) && off.yearlyHigh - off.value <= 5) parts.push(`接近年内高点${S.f('官方指数年内高点', `${off.yearlyHigh}（${cnDate(off.yearlyHighDate)}）`, 'altseason')}`);
      else if (ok(off.yearlyLow) && off.value - off.yearlyLow <= 5) parts.push(`接近年内低点${S.f('官方指数年内低点', `${off.yearlyLow}（${cnDate(off.yearlyLowDate)}）`, 'altseason')}`);
    }
    if (ok(der?.value)) {
      const uni = der.inputs?.universe, win = der.inputs?.window;
      parts.push(`本站自算口径（市值前${S.f('自算口径样本', `${uni}个币种`, 'derived.altseason')}中${S.f('自算口径窗口', win === '90d' ? '90日' : win, 'derived.altseason')}涨幅跑赢比特币的比例）为${S.f('自算山寨季指数', der.value, 'derived.altseason')}（${der.zh}）`);
    }
    let t = parts.length > 1 && ok(der?.value) ? `${parts.slice(0, -1).join('，')}；${parts.at(-1)}` : parts.join('，');
    if (ok(off?.value) && ok(der?.value)) {
      const d = Math.abs(off.value - der.value);
      t += d === 0 ? '，两种口径完全吻合' : d <= 10 ? `，两种口径相差${S.f('官方与自算口径差值', d, 'derived.altseason')}，大体一致` : `，两者相差${S.f('官方与自算口径差值', d, 'derived.altseason')}，口径分歧较大，宜以官方指数为准`;
      const avg = (off.value + der.value) / 2;
      t += avg >= 75 ? '。山寨币整体显著强于比特币，已进入山寨季区间。' : avg <= 25 ? '。比特币相对强势，山寨币整体跑输。' : avg >= 55 ? '。山寨币相对比特币略占上风，但尚未达到山寨季标准。' : avg <= 45 ? '。比特币相对略强，山寨币整体偏弱。' : '。比特币与山寨币之间并无明显强弱。';
    } else t += '。';
    S.p(t);
  }

  // 4) CMC100
  const c = I.cmc100;
  if (ok(c?.value)) {
    let t = `CMC100指数报${S.f('CMC100指数', c.value.toFixed(2), 'cmc100')}`;
    if (ok(c.change24hPct)) { S.f('CMC100单日涨跌', pctSigned(c.change24hPct), 'cmc100'); t += `，单日${chg(c.change24hPct)}`; }
    const wk = c.vs?.weekAgo;
    if (wk && ok(wk.value) && wk.value) {
      const ref = wk.origin === 'snapshot' ? 'history.snapshots' : 'history.cmc100';
      const pc = ((c.value - wk.value) / wk.value) * 100;
      t += `；较一周前的${S.f('CMC100一周前', wk.value.toFixed(2), ref)}${chg(pc, 2, '累计上涨', '累计下跌')}`;
      S.f('CMC100一周涨跌', pctSigned(pc), ref);
    }
    S.p(t + '。');
  }

  // bullet for summary
  if (ok(fng)) {
    const prev = fngPrevDay(ctx, I.fngVs);
    const facts = [['恐惧与贪婪指数', String(fng), 'fng']];
    let txt = `恐惧与贪婪指数${fng}，处于“${FNG_ZH[fngBand(fng)]}”区间`;
    if (prev && prev.value !== fng) txt += `（前一日${prev.value}）`, facts.push([prev.daily ? `前一日（${utcDay(prev.ts)}）日线读数` : '昨日同期读数', String(prev.value), prev.daily || prev.origin !== 'snapshot' ? 'history.fng' : 'history.snapshots']);
    if (regime?.label) { txt += `；市场状态评分${regime.score.toFixed(3)}，判定为“${regime.zh}”`; facts.push(['市场状态评分', regime.score.toFixed(3), 'derived.regime']); }
    bullets.sentiment = ['情绪', txt + '。', facts];
  }
  return { section: S.done(), bullets };
}

function buildBreadth(I, prov) {
  const S = makeSection('breadth', '广度与集中度', prov);
  const b = I.b;
  const bullets = {};
  if (!b) {
    S.p('币种列表数据本次不可用，广度与集中度分析从略。');
    return { section: S.done(), bullets };
  }
  const R = 'derived.breadth';
  const used = b.universe?.used;
  const a24 = b.advancersPct?.['24h'], a7 = b.advancersPct?.['7d'], a30 = b.advancersPct?.['30d'];
  const m24 = b.median?.['24h'], m7 = b.median?.['7d'], m30 = b.median?.['30d'];

  // 1) Advancers
  let t = '';
  if (ok(used)) t += `在市值前${S.f('样本范围', `${b.universe.requested}名`, 'listings')}中剔除稳定币与锚定资产后，共${S.f('有效样本', `${used}个币种`, R)}纳入统计。`;
  if (ok(a24)) {
    t += `单日上涨${S.f('单日上涨家数', `${b.advancers['24h']}个`, R)}、下跌${S.f('单日下跌家数', `${b.decliners['24h']}个`, R)}，上涨占比${S.f('单日上涨币种占比', pctPlain(a24), R)}`;
    if (ok(m24)) { t += `，涨跌幅中位数${S.f('单日涨跌幅中位数', pctSigned(m24), R)}`; }
    t += '；';
  }
  if (ok(a7)) {
    t += `近一周上涨占比${S.f('近一周上涨币种占比', pctPlain(a7), R)}`;
    if (ok(m7)) t += `，中位数${S.f('近一周涨跌幅中位数', pctSigned(m7), R)}`;
    t += '。';
  }
  if (ok(a30) && ok(m30) && ok(m7) && m30 <= -10 && m7 > 0) {
    t += `但拉长到30日看，仅${S.f('30日上涨币种占比', pctPlain(a30), R)}的币种收涨，中位数${chg(m30, 2, '上涨', '下跌')}，近一周的反弹仍属深度回撤后的修复。`;
    S.f('30日涨跌幅中位数', pctSigned(m30), R); S.f('30日窗口', '30日', R);
  } else if (ok(a24) && ok(a7)) {
    t += a24 >= 60 && a7 >= 60 ? '短线与周线同步走强，上涨具有一定广度。' : a24 <= 40 && a7 <= 40 ? '短线与周线均以下跌为主，市场普遍承压。' : '';
  }
  S.p(t);

  // 2) Cap-weighted vs equal-weighted
  const w24 = b.weighted?.['24h'], w7 = b.weighted?.['7d'];
  if (w7 && ok(w7.gapPp)) {
    let u = `从加权方式看，近一周市值加权收益${S.f('近一周市值加权收益', pctSigned(w7.capWeighted), R)}，等权收益${S.f('近一周等权收益', pctSigned(w7.equalWeighted), R)}，${w7.gapPp < 0 ? '等权高出市值加权' : '市值加权高出等权'}${S.f('近一周加权差（市值-等权）', ppSigned(w7.gapPp), R).replace(/^[+-]/, '')}`;
    if (w7.signal === 'concentrated') u += `，超过${S.f('集中度阈值', '±2个百分点', R)}的判定阈值：涨幅集中在头部大市值币种，中小币跟涨乏力，行情呈“抱团”特征。`;
    else if (w7.signal === 'broad') u += `，等权明显跑赢（阈值${S.f('集中度阈值', '±2个百分点', R)}）：中小市值币种表现强于权重股，行情向外扩散。`;
    else u += `，未超出${S.f('集中度阈值', '±2个百分点', R)}的判定阈值，大小市值表现大体同步。`;
    if (w24 && ok(w24.gapPp) && Math.abs(w24.gapPp) >= 0.5) {
      S.f('单日市值加权收益', pctSigned(w24.capWeighted), R); S.f('单日等权收益', pctSigned(w24.equalWeighted), R);
      u += `单日维度上，市值加权${chg(w24.capWeighted)}、等权${chg(w24.equalWeighted)}，${w24.gapPp < 0 ? '中小币略强于权重股' : '权重股略强于中小币'}。`;
    }
    const btc24 = b.btc?.change24hPct;
    if (ok(btc24) && ok(m24) && Math.abs(btc24 - m24) >= 0.5) {
      u += `比特币单日${chg(btc24)}，${btc24 < m24 ? '跑输' : '跑赢'}全市场中位数。`;
      S.f('比特币单日涨跌', pctSigned(btc24), 'listings');
    }
    S.p(u);
  }

  // 3) Divergence
  const dv = I.divergence;
  if (dv?.signal && ok(dv.inputs?.fng) && ok(dv.inputs?.advancersPct)) {
    const D = 'derived.divergence';
    const fv = S.f('恐惧与贪婪指数', dv.inputs.fng, 'fng');
    const av = S.f('近一周上涨币种占比', pctPlain(dv.inputs.advancersPct), R);
    const gp = S.f('情绪-广度差值', dv.gap.toFixed(3), D);
    if (dv.signal === 'bullish_divergence') {
      S.p(`**情绪与广度出现看涨背离。**恐惧与贪婪指数仅${fv}，近一周却有${av}的币种收涨，标准化差值${gp}（阈值${S.f('背离阈值', `±${dv.threshold}`, D)}）。情绪读数明显落后于价格表现，说明场内仍有较多观望资金；但背离只是提示信号，并不意味着反转必然出现。`);
    } else if (dv.signal === 'bearish_divergence') {
      S.p(`**情绪与广度出现看跌背离。**恐惧与贪婪指数达${fv}，近一周收涨的币种却只有${av}，标准化差值${gp}（阈值${S.f('背离阈值', `±${dv.threshold}`, D)}）。乐观情绪未能得到多数币种价格的确认，需警惕情绪退潮带来的补跌。`);
    } else {
      S.p(`情绪与广度基本一致：恐惧与贪婪指数${fv}，近一周上涨币种占比${av}，标准化差值${gp}，未触发背离阈值（${S.f('背离阈值', `±${dv.threshold}`, D)}）。`);
    }
  }

  if (ok(a7) || ok(a24)) {
    const facts = [];
    let txt = '';
    if (ok(a24)) { txt += `单日上涨币种占比${pctPlain(a24)}`; facts.push(['单日上涨币种占比', pctPlain(a24), R]); }
    if (ok(a7)) { txt += `${txt ? '，' : ''}近一周${pctPlain(a7)}`; facts.push(['近一周上涨币种占比', pctPlain(a7), R]); }
    if (w7 && ok(w7.gapPp)) {
      txt += w7.signal === 'concentrated' ? '；涨幅集中于头部大市值币种' : w7.signal === 'broad' ? '；中小市值跑赢，行情扩散' : '；大小市值表现同步';
    }
    if (dv?.signal === 'bullish_divergence') txt += '。价格广度与低迷情绪形成看涨背离';
    else if (dv?.signal === 'bearish_divergence') txt += '。价格广度与偏热情绪形成看跌背离';
    bullets.breadth = ['广度', txt + '。', facts];
  }
  return { section: S.done(), bullets };
}

function buildSectors(I, prov) {
  const S = makeSection('sectors', '板块轮动', prov);
  const s = I.s;
  const bullets = {};
  if (!s || !Array.isArray(s.leaders) || !s.leaders.length) {
    S.p('板块数据本次不可用，轮动分析从略。');
    return { section: S.done(), bullets };
  }
  const R = 'derived.sectors';
  const fmtSector = (x) => `${sectorZh(x.name)}${chg(x.avgPriceChange)}`;
  const factSector = (prefix, x) => S.f(`${prefix}：${x.name}`, `${pctSigned(x.avgPriceChange)}（${x.numTokens}个成分，相对大盘${ppSigned(x.relativeStrengthPp)}）`, R);
  const lead = s.leaders.slice(0, 3), lag = s.laggards.slice(0, 3);
  lead.forEach((x) => factSector('领涨', x));
  lag.forEach((x) => factSector('领跌', x));
  const bench = s.benchmark?.changePct;

  let t = `以全市场单日表现（${S.f('板块基准', pctSigned(bench), 'global')}）为基准，按相对强弱、市值变化与成交额变化综合打分，`;
  t += `得分居前的领涨板块依次为${lead.map(fmtSector).join('、')}；垫底的领跌板块为${lag.map(fmtSector).join('、')}。`;
  t += '（板块涨跌幅为成分币等权平均，下同。）';
  S.p(t);

  // Character of the leaders: size, small constituent count
  const u = [];
  const bigLeader = lead.find((x) => ok(x.marketCap) && x.marketCap >= 1e9);
  if (bigLeader) {
    u.push(`领涨榜中${sectorZh(bigLeader.name)}板块体量较大（市值${S.f(`板块市值：${bigLeader.name}`, usdZh(bigLeader.marketCap), R)}），且板块市值同步${chg(bigLeader.marketCapChange, 2, '增长', '缩水')}，强势并非仅由个别小币拉动`);
    S.f(`板块市值变化：${bigLeader.name}`, pctSigned(bigLeader.marketCapChange), R);
  } else {
    u.push(`领涨板块体量均偏小（市值均不足${S.f('大体量板块门槛', usdZh(1e9), R)}），持续性有待观察`);
  }
  const thin = lead.filter((x) => ok(x.numTokens) && x.numTokens < 15);
  if (thin.length) u.push(`${thin.map((x) => sectorZh(x.name)).join('、')}成分较少，板块均值容易被个别币种的大幅波动左右`);
  S.p(u.join('；') + '。');

  // Exclusions / caveats
  const U = s.universe || {};
  if (ok(U.ranked)) {
    let c = `本次共${S.f('参与排名板块数', `${U.ranked}个`, R)}板块（市值不低于${S.f('板块市值门槛', usdZh(U.minMarketCap), R)}）参与排名`;
    const ex = [];
    if (U.smallSample) ex.push(`${S.f('小样本板块数', `${U.smallSample}个`, R)}成分不足${S.f('小样本门槛', `${U.minTokens}个`, R)}的小样本板块`);
    if (U.distorted) ex.push(`${S.f('失真板块数', `${U.distorted}个`, R)}均价涨幅与市值变化相差超过${S.f('失真阈值', `${U.distortionPp}个百分点`, R)}的失真板块`);
    c += ex.length ? `，其中${ex.join('、')}已从领涨/领跌榜中剔除` : '，无板块因小样本或数据失真被剔除';
    // Name flagged sectors that would otherwise have topped the board
    const flaggedTop = (s.all || []).filter((x) => (x.smallSample || x.distorted) && x.rank <= Math.max(5, lead.at(-1)?.rank ?? 0));
    if (flaggedTop.length) {
      const names = flaggedTop.slice(0, 2).map((x) => {
        S.f(`剔除：${x.name}`, `${pctSigned(x.avgPriceChange)}（${x.numTokens}个成分${x.smallSample ? '，小样本' : ''}${x.distorted ? '，失真' : ''}）`, R);
        return `${sectorZh(x.name)}（${chg(x.avgPriceChange)}，${x.smallSample ? `仅${x.numTokens}个成分` : '均价与市值变化背离'}）`;
      });
      c += `。例如${names.join('、')}虽排名靠前，但参考价值有限，未计入榜单`;
    }
    S.p(c + '。');
  }

  bullets.sectors = ['板块', `领涨${lead.slice(0, 2).map(fmtSector).join('、')}，领跌${lag.slice(0, 2).map(fmtSector).join('、')}。`,
    [...lead.slice(0, 2), ...lag.slice(0, 2)].map((x) => [`${s.leaders.includes(x) ? '领涨' : '领跌'}：${x.name}`, `${pctSigned(x.avgPriceChange)}（${x.numTokens}个成分，相对大盘${ppSigned(x.relativeStrengthPp)}）`, R])];
  return { section: S.done(), bullets };
}

const STALE_REASON_ZH = {
  ttl_expired_revalidating: '缓存已过期，后台正在刷新', ttl_expired_cache_only: '缓存已过期（仅使用缓存）',
  upstream_rate_limited: '上游限流', upstream_busy: '上游繁忙', upstream_network: '网络异常', upstream_http: '上游HTTP错误', upstream_budget: '调用预算已用尽',
};

function buildQuality(I, ctx, prov) {
  const S = makeSection('quality', '数据质量说明', prov);
  const q = I.q;
  const sources = ctx.sources || {};
  const honesty = { fixture: I.mode === 'fixture', stale: [], errors: [] };

  // Fixture / live mode
  if (I.mode === 'fixture') {
    const rec = Object.values(sources).map((r) => r?.provenance?.recordedAt || r?.provenance?.fetchedAt).filter(Boolean).sort();
    const at = rec.length ? bjTime(rec.at(-1)) : null;
    S.p(`**注意：本期简报基于离线录制的样本数据生成，并非实时行情。**${at ? `样本录制于北京时间${S.f('样本录制时间', at, 'global')}，` : ''}仅用于演示与测试，请勿据此判断当前市场。`);
  } else {
    const ts = Object.values(sources).map((r) => r?.provenance?.cmcTimestamp).filter(Boolean).sort();
    if (ts.length) S.p(`本期数据来自 CoinMarketCap ${I.mode === 'keyed' ? 'API（密钥访问）' : '公开API（免密钥）'}，各数据源的数据时间介于北京时间${S.f('最早数据时间', bjTime(ts[0]), 'global')}至${S.f('最新数据时间', bjTime(ts.at(-1)), 'global')}。`);
  }

  // Stale / missing sources
  for (const [key, r] of Object.entries(sources)) {
    const p = r?.provenance;
    if (!p) continue;
    const label = SOURCE_LABELS[key] || key;
    if (p.source === 'error' || r.data == null) honesty.errors.push(key);
    else if (p.source === 'stale' || p.stale) honesty.stale.push(key);
    void label;
  }
  if (honesty.stale.length) {
    const items = honesty.stale.map((k) => {
      const p = sources[k].provenance;
      const t = bjTime(p.cmcTimestamp || p.fetchedAt);
      return `${SOURCE_LABELS[k] || k}${t ? `（数据时间${S.f(`过期数据：${SOURCE_LABELS[k] || k}`, t, k)}，${STALE_REASON_ZH[p.staleReason] || '已过期'}）` : ''}`;
    });
    S.p(`**部分数据已过期：**${items.join('、')}。相关结论可能滞后于当前行情，阅读时请留意。`);
  }
  if (honesty.errors.length) {
    S.p(`**以下数据源本次不可用：**${honesty.errors.map((k) => SOURCE_LABELS[k] || k).join('、')}。依赖这些数据的段落已从略，未做任何估算填补。`);
  }

  // Score + non-ok checks
  if (ok(q.score)) {
    const sm = q.summary || {};
    let t = `数据质量评分${S.f('数据质量评分', `${q.score}分`, 'quality')}（满分${S.f('质量评分满分', '100分', 'quality')}）：共${S.f('质量检查项', `${(sm.ok || 0) + (sm.warn || 0) + (sm.fail || 0)}项`, 'quality')}检查，通过${S.f('通过项', `${sm.ok || 0}项`, 'quality')}、警告${S.f('警告项', `${sm.warn || 0}项`, 'quality')}、失败${S.f('失败项', `${sm.fail || 0}项`, 'quality')}。`;
    t += q.score >= 90 ? '跨数据源核对整体一致，可信度较高。' : q.score >= 70 ? '存在若干需要留意的问题，详见下文。' : '数据问题较多，本期结论仅供谨慎参考。';
    const dom = (q.checks || []).find((c) => c.id === 'consistency.btc_dominance');
    if (dom?.severity === 'ok' && ok(dom.details?.maxAbsDiffPp)) {
      t += `其中，比特币市占率的全局口径与列表推算口径偏差${S.f('市占率交叉核对偏差', `${dom.details.maxAbsDiffPp}个百分点`, 'quality')}，在容差范围内。`;
    }
    S.p(t);
    const bad = (q.checks || []).filter((c) => c.severity !== 'ok' && c.category !== 'serving'); // serving: covered above
    const lines = [];
    const fresh = bad.filter((c) => c.category === 'freshness' && c.details?.cmcTimestamp);
    if (fresh.length) {
      const items = fresh.map((c) => {
        const key = c.id.split('.')[1];
        const lbl = SOURCE_LABELS[key] || key;
        const cad = c.details.cadenceSec;
        const cadZh = cad >= 3600 ? `${trim0((cad / 3600).toFixed(1))}小时` : `${Math.round(cad / 60)}分钟`;
        return `${lbl}（数据时间${S.f(`数据时间：${lbl}`, bjTime(c.details.cmcTimestamp), key)}，预期每${S.f(`更新周期：${lbl}`, cadZh, key)}更新）`;
      });
      const sev = fresh.some((c) => c.severity === 'fail') ? '失败' : '警告';
      const fixture = fresh.every((c) => c.details.fixture);
      lines.push(`［${sev}］以下数据源的时效性低于预期：${items.join('、')}${fixture ? '。离线样本不再更新，出现此类告警属正常现象' : ''}`);
    }
    const others = bad.filter((c) => !fresh.includes(c));
    for (const c of others.slice(0, 5)) {
      const sev = c.severity === 'fail' ? '失败' : '警告';
      if (c.id === 'validity.categories' && ok(c.details?.total)) {
        const d = c.details;
        const sub = [];
        if (d.smallSample) sub.push(`成分不足${S.f('小样本门槛', '5个', 'quality')}的${S.f('小样本分类数', `${d.smallSample}个`, 'quality')}`);
        if (d.extreme?.length) sub.push(`涨跌幅超过${S.f('异常涨跌幅阈值', '±100%', 'quality')}的${S.f('涨跌幅异常分类数', `${d.extreme.length}个`, 'quality')}（${d.extreme.slice(0, 2).map((e) => sectorZh(S.f(`异常分类：${e.name}`, e.name, 'quality'))).join('、')}）`);
        if (d.missingAvgPriceChange) sub.push(`缺少涨跌幅的${S.f('缺涨跌幅分类数', `${d.missingAvgPriceChange}个`, 'quality')}`);
        lines.push(`［${sev}］CMC板块分类共${S.f('板块分类总数', `${d.total}个`, 'quality')}${sub.length ? `，其中${sub.join('、')}` : ''}`);
      } else {
        lines.push(`［${sev}］${S.f(`检查：${c.id}`, c.zhMessage, 'quality')}`);
      }
    }
    if (others.length > 5) lines.push(`另有${S.f('未列出的问题项', `${others.length - 5}项`, 'quality')}，详见数据质量面板`);
    for (const l of lines) S.p(l + '。');
    if ((q.checks || []).some((c) => c.id === 'validity.categories' && c.severity !== 'ok')) {
      S.p('板块数据中存在涨跌幅异常或成分过少的分类，已在“板块轮动”中按小样本/失真规则剔除。');
    }
  } else {
    S.p('数据质量评分本次无法计算。');
  }
  return { section: S.done(), honesty };
}

function buildRisk(I, honesty, prov) {
  const S = makeSection('risk', '风险提示与免责声明', prov);
  const notes = [];
  if (ok(I.fng) && I.fng <= 24) notes.push('情绪处于极度恐惧区间时，市场容易出现急跌急涨，杠杆头寸面临较高的强平风险');
  if (ok(I.fng) && I.fng >= 76) notes.push('情绪极度贪婪时追高风险显著上升，回撤往往来得又快又急');
  if (I.divergence?.signal === 'bullish_divergence' || I.divergence?.signal === 'bearish_divergence') notes.push('情绪与广度的背离只是统计信号，并非买卖依据，背离可能持续较长时间而不兑现');
  if (I.s?.leaders?.length) notes.push('单日板块排名波动很大，领涨领跌名单次日可能完全不同');
  if (honesty.fixture) notes.push('本期使用离线样本数据，与当前真实行情可能存在较大差异');
  if (honesty.stale.length || honesty.errors.length) notes.push('部分数据过期或缺失，相关判断可能滞后或不完整');
  if (notes.length) S.p(`${notes.join('；')}。`);
  S.p(`**免责声明：**${DISCLAIMER}`);
  return S.done();
}

/** Deterministic template briefing (no network). */
export function buildTemplateBriefing(ctx) {
  const prov = makeProvenance(ctx);
  const I = readInputs(ctx);
  const market = buildMarket(I, ctx, prov);
  const breadth = buildBreadth(I, prov);
  const sectors = buildSectors(I, prov);
  const quality = buildQuality(I, ctx, prov);
  const risk = buildRisk(I, quality.honesty, prov);
  const summary = buildSummary(I, prov, [market.bullets.sentiment, breadth.bullets.breadth, sectors.bullets.sectors].filter(Boolean));
  const date = bjDate(ctx.now);
  const [y, m, d] = date.split('-').map(Number);
  const sections = [summary.section, market.section, breadth.section, sectors.section, quality.section, risk];
  if (quality.honesty.fixture) summary.section.body = `**［离线样本］以下内容基于录制的样本数据，并非实时行情。**\n\n${summary.section.body}`;
  else if (quality.honesty.stale.length || quality.honesty.errors.length) summary.section.body = `**［数据提示］部分数据源过期或不可用，详见“数据质量说明”。**\n\n${summary.section.body}`;
  return {
    generatedAt: new Date(ctx.now).toISOString(),
    mode: I.mode,
    date,
    title: `加密市场每日简报｜${y}年${m}月${d}日${I.mode === 'fixture' ? '（离线样本）' : ''}`,
    headline: summary.headline,
    sections,
    disclaimer: DISCLAIMER,
    engine: 'template',
    engineReason: null,
    dataStatus: { fixture: quality.honesty.fixture, staleSources: quality.honesty.stale, unavailableSources: quality.honesty.errors },
    provenance: prov.list(),
  };
}

// ---------------------------------------------------------------------------------------------
// Number traceability + LLM output validation
// ---------------------------------------------------------------------------------------------

/** Every number token in a string, canonicalised (sign dropped, thousands separators removed). */
export function numberTokens(str) {
  const out = [];
  for (const m of String(str ?? '').matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)) {
    const n = Number(m[0].replace(/,/g, ''));
    if (Number.isFinite(n)) out.push(String(n));
  }
  return out;
}

const CN_NUMERAL_QTY = /[零〇一二两三四五六七八九十百千]+(?:\s*)(?:%|％|个百分点|成|倍|个币种|个板块|点)|百分之/;
const FORBIDDEN = /undefined|NaN|Infinity|\{\{|\}\}|\bnull\b|\[object/;

/**
 * Allowed number set for one section of the template: number tokens in that section's facts, title and body
 * (plus the headline for the summary section). Numbers may not migrate between sections.
 */
export function allowedNumbers(template, sectionId) {
  const set = new Set();
  const add = (s) => numberTokens(s).forEach((t) => set.add(t));
  for (const s of template.sections) {
    if (sectionId && s.id !== sectionId) continue;
    add(s.title); add(s.body);
    for (const f of s.facts) { add(f.label); add(f.value); }
    if (s.id === 'summary') add(template.headline);
  }
  return set;
}

/**
 * Validate an LLM rewrite against the template it was produced from.
 * @param {{headline:string, sections:{id:string,title:string,body:string}[]}} llm
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateLlmOutput(llm, template) {
  const errors = [];
  if (!llm || typeof llm !== 'object') return { ok: false, errors: ['not an object'] };
  if (typeof llm.headline !== 'string' || !llm.headline.trim()) errors.push('missing headline');
  const ids = Array.isArray(llm.sections) ? llm.sections.map((s) => s?.id) : [];
  const want = template.sections.map((s) => s.id);
  if (ids.join(',') !== want.join(',')) errors.push(`section ids ${JSON.stringify(ids)} != ${JSON.stringify(want)}`);
  const texts = [['headline', llm.headline, 'summary']];
  for (const s of Array.isArray(llm.sections) ? llm.sections : []) {
    if (typeof s?.body !== 'string' || !s.body.trim()) errors.push(`section ${s?.id}: empty body`);
    if (typeof s?.title !== 'string' || !s.title.trim()) errors.push(`section ${s?.id}: empty title`);
    texts.push([`${s?.id}.title`, s?.title, s?.id], [`${s?.id}.body`, s?.body, s?.id]);
    const tpl = template.sections.find((x) => x.id === s?.id);
    if (tpl && typeof s?.body === 'string' && s.body.length > Math.max(400, tpl.body.length * 2.5)) errors.push(`section ${s.id}: body too long`);
    if (typeof s?.body === 'string' && /^\s*(#|[-*+]\s|>|\d+\.\s|```)/m.test(s.body)) errors.push(`section ${s.id}: markdown beyond bold/paragraphs`);
    if (typeof s?.body === 'string' && (s.body.match(/\*\*/g) || []).length % 2) errors.push(`section ${s.id}: unbalanced bold`);
    if (typeof s?.body === 'string' && /\[[^\]]*\]\([^)]*\)|<[a-z]/i.test(s.body)) errors.push(`section ${s.id}: links/html not allowed`);
  }
  for (const [where, txt, sid] of texts) {
    if (typeof txt !== 'string') continue;
    const allowed = allowedNumbers(template, want.includes(sid) ? sid : '\0');
    for (const t of numberTokens(txt)) if (!allowed.has(t)) errors.push(`${where}: number ${t} not in this section's facts`);
    if (FORBIDDEN.test(txt)) errors.push(`${where}: placeholder/garbage token`);
    if (CN_NUMERAL_QTY.test(txt)) errors.push(`${where}: number written in Chinese numerals`);
  }
  const risk = (llm.sections || []).find((s) => s?.id === 'risk');
  if (risk && !/不构成[^。]*投资建议/.test(risk.body || '')) errors.push('risk: disclaimer missing');
  const qs = (llm.sections || []).find((s) => s?.id === 'quality');
  if (template.dataStatus?.fixture && qs && !/离线|样本/.test(qs.body || '')) errors.push('quality: fixture-mode notice dropped');
  if ((template.dataStatus?.staleSources?.length) && qs && !/过期|滞后/.test(qs.body || '')) errors.push('quality: stale notice dropped');
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------------------------
// Optional LLM polish (Anthropic Messages API via plain fetch)
// ---------------------------------------------------------------------------------------------

const SYSTEM_PROMPT = `你是一名资深的中文加密市场分析师，负责把程序生成的每日简报草稿润色成专业、自然、地道的简体中文（中国大陆用语）分析稿。

硬性规则：
1. 只能使用草稿和“事实”列表中已有的信息，不得引入任何新的数据、事件、价格、预测或因果判断。
2. 所有数字必须与草稿/事实中的写法逐字一致（包括小数位、单位“万亿/亿美元”“个百分点”“%”），不得换算、四舍五入、合并或用汉字书写数字（如“三成”“百分之”“两个百分点”都不允许）。不要新增日期或时间。
3. 保留全部六个段落，段落 id 和顺序不变；每段只能使用普通段落和 **加粗**，不要标题、列表、链接或表格。段内用空行分段。
4. “数据质量说明”中关于离线样本、数据过期、数据缺失的提示必须保留；“风险提示与免责声明”中必须保留“不构成任何投资建议”的表述。
5. 不得给出买卖建议、目标价或仓位建议。语气客观克制，避免翻译腔和空话。
只输出符合给定 JSON 结构的结果。`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' } },
        required: ['id', 'title', 'body'],
        additionalProperties: false,
      },
    },
  },
  required: ['headline', 'sections'],
  additionalProperties: false,
};

// Models that accept server-side refusal fallbacks (fallbacks: "default").
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/**
 * Rewrite the template via the Messages API. Returns {ok, llm?, reason, model}.
 * Never logs or returns the API key.
 */
export async function polishWithLlm(template, { apiKey, model = DEFAULT_MODEL, fetchImpl = globalThis.fetch, timeoutMs = 90_000, baseUrl = 'https://api.anthropic.com' } = {}) {
  const draft = {
    headline: template.headline,
    sections: template.sections.map((s) => ({ id: s.id, title: s.title, body: s.body, facts: s.facts.map((f) => `${f.label}：${f.value}`) })),
  };
  const body = {
    model,
    max_tokens: 16000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: `请润色以下简报草稿（JSON）。输出 {headline, sections:[{id,title,body}]}。\n\n${JSON.stringify(draft, null, 1)}` }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
  };
  const headers = { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  if (FALLBACK_MODELS.has(model)) { body.fallbacks = 'default'; headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { ok: false, model, reason: `llm_network: ${err?.name || 'error'}` };
  }
  let json;
  try { json = await res.json(); } catch { return { ok: false, model, reason: `llm_http_${res.status}: unparseable response` }; }
  if (!res.ok) return { ok: false, model, reason: `llm_http_${res.status}: ${String(json?.error?.type || json?.error?.message || 'error').slice(0, 120)}` };
  if (json.stop_reason === 'refusal') return { ok: false, model: json.model || model, reason: 'llm_refusal' };
  if (json.stop_reason === 'max_tokens') return { ok: false, model: json.model || model, reason: 'llm_truncated' };
  const text = (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    const m = /\{[\s\S]*\}/.exec(text);
    try { parsed = m ? JSON.parse(m[0]) : null; } catch { parsed = null; }
  }
  if (!parsed) return { ok: false, model: json.model || model, reason: 'llm_invalid_json' };
  return { ok: true, model: json.model || model, llm: parsed, usage: json.usage ?? null };
}

/** Merge a validated LLM rewrite into the template (facts/provenance always come from the template). */
export function mergeLlm(template, llm, meta) {
  return {
    ...template,
    headline: llm.headline.trim(),
    sections: template.sections.map((s) => {
      const r = llm.sections.find((x) => x.id === s.id);
      return { ...s, title: r.title.trim(), body: r.body.trim() };
    }),
    engine: 'llm',
    engineReason: 'validated',
    llm: meta,
  };
}

// ---------------------------------------------------------------------------------------------
// Cache + entry point
// ---------------------------------------------------------------------------------------------

/** Hash of everything that determines the briefing's content (not volatile ages). */
export function inputHash(ctx) {
  const ov = ctx.overview || {};
  const src = Object.fromEntries(Object.entries(ctx.sources || {}).map(([k, r]) => [k, [r?.provenance?.source, !!r?.provenance?.stale, r?.provenance?.cmcTimestamp, r?.data == null]]));
  const daily = fngDaily(ctx).slice(-10).map((p) => [p.ts.slice(0, 10), p.value]);
  const payload = {
    v: 1, date: bjDate(ctx.now), mode: ctx.mode, metrics: ctx.snapshotMetrics || null, src,
    vs: [ov.fearGreed?.vs?.yesterday?.value, ov.fearGreed?.vs?.weekAgo?.value, ov.cmc100?.vs?.weekAgo?.value],
    checks: (ctx.quality?.checks || []).map((c) => `${c.id}:${c.severity}`), daily,
    sectors: (ctx.sectors?.leaders || []).map((x) => x.id).concat((ctx.sectors?.laggards || []).map((x) => x.id)),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

const memCache = new Map();
const MEM_MAX = 32;

function cacheGet(key, cacheDir) {
  if (memCache.has(key)) return memCache.get(key);
  if (!cacheDir) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(cacheDir, `${key}.json`), 'utf8'));
    memCache.set(key, v);
    return v;
  } catch { return null; }
}
function cachePut(key, value, cacheDir) {
  memCache.set(key, value);
  while (memCache.size > MEM_MAX) memCache.delete(memCache.keys().next().value);
  if (!cacheDir) return;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const f = path.join(cacheDir, `${key}.json`);
    fs.writeFileSync(f + '.tmp', JSON.stringify(value));
    fs.renameSync(f + '.tmp', f);
  } catch { /* cache is best-effort */ }
}
export function clearBriefingCache() { memCache.clear(); }

/**
 * Entry point used by GET /api/briefing and the CLI.
 * ctx.query: { engine: 'template' to skip the LLM, refresh: '1' to bypass the cache }
 * opts: { env, fetchImpl, cacheDir }
 */
export async function buildBriefing(ctx, opts = {}) {
  const env = opts.env ?? process.env;
  const q = ctx.query || {};
  const apiKey = (env.ANTHROPIC_API_KEY || '').trim();
  const wantLlm = Boolean(apiKey) && q.engine !== 'template';
  const model = (env.BRIEFING_MODEL || '').trim() || DEFAULT_MODEL;
  const cacheDir = opts.cacheDir ?? (env.BRIEFING_CACHE_DIR || null);
  const hash = inputHash(ctx);
  const key = `${bjDate(ctx.now)}-${hash}-${wantLlm ? `llm-${model.replace(/[^a-z0-9.-]/gi, '_')}` : 'template'}`;

  if (q.refresh !== '1') {
    const hit = cacheGet(key, cacheDir);
    if (hit) return { ...hit, cache: { hit: true, key, cachedAt: hit.generatedAt } };
  }

  const template = buildTemplateBriefing(ctx);
  let out = template;
  if (!apiKey) out = { ...template, engineReason: 'no_api_key' };
  else if (!wantLlm) out = { ...template, engineReason: 'template_requested' };
  else {
    const r = await polishWithLlm(template, { apiKey, model, fetchImpl: opts.fetchImpl ?? globalThis.fetch });
    if (!r.ok) out = { ...template, engineReason: `llm_failed: ${r.reason}` };
    else {
      const v = validateLlmOutput(r.llm, template);
      out = v.ok ? mergeLlm(template, r.llm, { model: r.model }) : { ...template, engineReason: `llm_rejected: ${v.errors.slice(0, 5).join('; ')}` };
    }
  }
  out = { ...out, inputHash: hash };
  // Don't cache transient LLM failures (network/HTTP) so the next request can retry; validation rejections are cached.
  if (!/^llm_failed: llm_(network|http)/.test(out.engineReason || '')) cachePut(key, out, cacheDir);
  return { ...out, cache: { hit: false, key } };
}

// ---------------------------------------------------------------------------------------------
// Markdown rendering (CLI / docs)
// ---------------------------------------------------------------------------------------------

export function toMarkdown(b) {
  const lines = [`# ${b.title}`, '', `> ${b.headline}`, ''];
  for (const s of b.sections) lines.push(`## ${s.title}`, '', s.body, '');
  lines.push('---', '', '<details><summary>数据明细与来源</summary>', '');
  for (const s of b.sections) {
    if (!s.facts.length) continue;
    lines.push(`**${s.title}**`, '', '| 指标 | 数值 | 来源 |', '|---|---|---|');
    for (const f of s.facts) lines.push(`| ${f.label} | ${String(f.value).replace(/\|/g, '/')} | \`${f.provenanceRef}\` |`);
    lines.push('');
  }
  lines.push('| 来源 | 接口 | CMC 数据时间 | 获取时间 | 类型 |', '|---|---|---|---|---|');
  for (const p of b.provenance) lines.push(`| \`${p.ref}\` | ${p.endpoint ? `\`${p.endpoint}\`` : (p.method || p.note || '—')} | ${p.cmcTimestamp ?? '—'} | ${p.fetchedAt ?? '—'} | ${p.source}${p.stale ? '（过期）' : ''} |`);
  lines.push('', '</details>', '', `*引擎：${b.engine}${b.engineReason ? `（${b.engineReason}）` : ''} · 模式：${b.mode} · 生成时间：${b.generatedAt}*`, '');
  return lines.join('\n');
}

// View renderers. Each takes (root, state) and rebuilds its panel from the latest data.
import { h, clear, fmtNum, fmtInt, fmtPct, fmtPp, fmtSigned, usd, cnUnits, enUnits, fmtAge, fmtDur, fmtTime, fmtDate, ageOf, deltaEl, sevEl, srcChip, isNum, DASH, toast, ICONS } from './util.js';
import { t, bi, getLang } from './i18n.js';
import { infoBtn, showTip, hideTip } from './overlay.js';
import * as C from './charts.js';

const css = (n) => `var(--${n})`;
const en = () => getLang() === 'en';

// ------------------------------------------------------------------ shared pieces
function card({ title, sub, info, tools, cls = '' }, ...body) {
  return h(`div.card${cls ? '.' + cls.split(' ').join('.') : ''}`,
    h('div.card-head',
      h('div', h('h2.card-title', title), sub ? h('div.card-sub', sub) : null),
      (info || tools) ? h('div.card-tools', tools, info) : null),
    ...body);
}
function errorCard(title, err, onRetry) {
  return h('div.err-card', { role: 'alert' }, sevEl('fail'),
    h('div', h('strong', `${title} · ${t('loadFail')}`), h('p', String(err?.message || err || '')),
      onRetry ? h('div', { style: { marginTop: '8px' } }, h('button.btn', { type: 'button', onclick: onRetry }, t('retry'))) : null));
}
function viewHead(titleKey, subKey, meta) {
  const enTitle = t(`tabsEn.${titleKey}`);
  return h('div.view-head',
    h('div', h('h1.view-title', t(`${titleKey}Title`), h('span.en', enTitle)), h('p.view-sub', t(`${subKey}`))),
    meta ? h('div.view-meta', meta) : null);
}
/** Chart with a table-view twin toggle. */
function chartWithTable(chartNode, tableFn, label) {
  const wrap = h('div');
  const chartBox = h('div', chartNode);
  let tableBox = null;
  const btn = h('button.tv-btn', { type: 'button', 'aria-pressed': 'false', 'aria-label': `${t('table')}: ${label}` }, t('table'));
  btn.addEventListener('click', () => {
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on));
    btn.textContent = on ? t('chartK') : t('table');
    if (on) { tableBox = tableBox || h('div.table-wrap', tableFn()); chartBox.hidden = true; wrap.append(tableBox); tableBox.hidden = false; }
    else { chartBox.hidden = false; if (tableBox) tableBox.hidden = true; }
  });
  wrap.append(chartBox);
  return { node: wrap, btn };
}
function table(cols, rows, rowCls) {
  return h('table.data',
    h('thead', h('tr', cols.map((c) => h(`th${c.n ? '.n' : ''}`, { scope: 'col' }, c.label)))),
    h('tbody', rows.map((r) => h(`tr${rowCls?.(r) ? '.' + rowCls(r) : ''}`, cols.map((c) => h(`td${c.n ? '.n' : ''}`, c.get(r)))))));
}
function chartBox(render, minH) {
  const el = h('div.chart', { style: { minHeight: minH ? `${minH}px` : null } });
  queueMicrotask(() => C.mount(el, render));
  return el;
}
const legend = (items) => h('div.chart-legend', items.map((i) => h('span.key', h(`span.sw${i.kind ? '.' + i.kind : ''}`, { style: { background: i.color } }), i.label)));
const money = (v, d = 2) => { const u = usd(v, d); return h('div', h('div.big-num', u.primary), u.secondary ? h('div.alt-unit', u.secondary) : null); };
const vsDelta = (cmp, unit = 'raw', d = 0) => {
  if (!cmp) return null;
  if (isNum(cmp.deltaVsYesterday)) return deltaEl(cmp.deltaVsYesterday, { unit, d, vs: t('vsYesterday') });
  if (isNum(cmp.deltaVsWeekAgo)) return deltaEl(cmp.deltaVsWeekAgo, { unit, d, vs: t('vsWeek') });
  return h('span.delta.flat', h('span.vs', t('noCompare')));
};
const histPts = (arr) => (arr || []).filter((p) => isNum(p.value)).map((p) => ({ t: Date.parse(p.ts), v: p.value, origin: p.origin }));
function appendCurrent(points, ts, v) {
  const tms = Date.parse(ts);
  if (isNum(v) && isNum(tms) && (!points.length || tms > points.at(-1).t + 3600_000)) return [...points, { t: tms, v, origin: 'latest' }];
  return points;
}

// ------------------------------------------------------------------ skeletons
export function skeleton(root, kind) {
  clear(root);
  const sk = (hh, span = 'span-4') => h(`div.card.${span}`, { 'aria-hidden': 'true' }, h('div.skel.skel-line', { style: { width: '40%' } }), h('div.skel', { style: { height: `${hh}px`, marginTop: '14px' } }));
  root.append(h('div.view-head', h('div', h('div.skel', { style: { width: '220px', height: '30px' } }), h('div.skel.skel-line', { style: { width: '420px' } }))));
  const grid = h('div.grid', { 'aria-busy': 'true' });
  if (kind === 'regime') grid.append(sk(230, 'span-12'), sk(120, 'span-12'), sk(300), sk(300), sk(300), sk(260, 'span-7'), sk(260, 'span-5'));
  else if (kind === 'sectors') grid.append(sk(460, 'span-8'), sk(460, 'span-4'));
  else if (kind === 'briefing') grid.append(sk(640, 'span-12'));
  else grid.append(sk(110, 'span-3'), sk(110, 'span-3'), sk(110, 'span-3'), sk(110, 'span-3'), sk(260, 'span-6'), sk(260, 'span-6'));
  root.append(grid);
}

// ================================================================== 1. REGIME
export function renderRegime(root, st) {
  const o = st.data.overview, hist = st.data.history;
  clear(root);
  if (!o) { root.append(viewHead('regime', 'regimeSub'), errorCard(t('tabs.regime'), st.errors.overview, st.reload)); return; }
  root.append(viewHead('regime', 'regimeSub', [t('updated'), ' ', fmtTime(o.generatedAt)]));
  const grid = h('div.grid');
  root.append(grid);

  // --- hero
  const rg = o.regime || {};
  const lbl = rg.label ?? 'null';
  const chipColor = lbl === 'risk_on' ? css('up') : lbl === 'risk_off' ? css('down') : css('muted');
  const comps = (rg.components || []).map((c) => ({
    label: t(`components.${c.id}`),
    sub: `${t(`componentInputs.${c.id}`)}`,
    value: c.contribution,
    tip: {
      title: t(`components.${c.id}`),
      rows: [
        { label: t('rawValue'), value: c.id === 'momentum' ? fmtPct(c.value, 2) : c.id === 'dominance' ? fmtPp(c.value, 2) : c.id === 'breadth' ? `${fmtNum(c.value, 1)}%` : fmtNum(c.value, 0) },
        { label: t('normalized'), value: fmtSigned(c.normalized, 3) },
        { label: t('weight'), value: fmtNum(c.weight, 2) },
        { color: c.contribution >= 0 ? css('up') : css('down'), label: t('contribution'), value: fmtSigned(c.contribution, 3) },
      ], note: c.input,
    },
  }));
  const breakdown = chartWithTable(chartBox((w) => C.divergingBars(w, { rows: comps, domain: 0.3, fmt: (v) => fmtSigned(v, 2), label: t('breakdown'), labelW: Math.min(220, w * 0.38) }), 4 * 46 + 22),
    () => table([
      { label: t('components.sentiment').replace(/.*/, en() ? 'Component' : '分项'), get: (c) => t(`components.${c.id}`) },
      { label: t('rawValue'), n: 1, get: (c) => fmtNum(c.value, 3) },
      { label: t('normalized'), n: 1, get: (c) => fmtSigned(c.normalized, 3) },
      { label: t('weight'), n: 1, get: (c) => fmtNum(c.weight, 2) },
      { label: t('contribution'), n: 1, get: (c) => fmtSigned(c.contribution, 3) },
    ], rg.components || []), t('breakdown'));
  grid.append(h('div.card.span-12',
    h('div.regime-hero',
      h('div',
        h('div.card-head', h('div.eyebrow', t('regimeNow')), infoBtn(t('regimeNow'), rg.provenance, { note: rg.rule, extra: [[t('coverage'), fmtPct((rg.coverage ?? 0) * 100, 0, false)]] })),
        h('div.regime-label', h('span.regime-chip', { style: { background: chipColor } }), t(`regimeLabels.${lbl}`), en() ? null : h('span', { style: { fontSize: '15px', color: 'var(--ink-3)', fontWeight: 500, letterSpacing: 0 } }, rg.en || '')),
        h('p.regime-sub', t(`regimeDesc.${lbl}`)),
        h('div.regime-score', h('span', t('score'), ' ', h('strong', fmtSigned(rg.score, 3))), h('span', `${t('coverage')} ${fmtPct((rg.coverage ?? 0) * 100, 0, false)}`)),
        h('div', { style: { marginTop: '10px' } }, chartBox((w) => C.scoreScale(w, { score: rg.score, labels: { risk_off: t('zones.risk_off'), neutral: t('zones.neutral'), risk_on: t('zones.risk_on') }, label: `${t('score')} ${rg.score}` }), 64))),
      h('div',
        h('div.card-head', h('div', h('h2.card-title', t('breakdown')), h('div.card-sub', t('breakdownSub'))), h('div.card-tools', breakdown.btn)),
        breakdown.node))));

  // --- divergence callout
  const dv = o.divergence || {};
  const sig = dv.signal ?? 'null';
  const fng = dv.inputs?.fng, adv = dv.inputs?.advancersPct;
  const aN = isNum(fng) ? (fng - 50) / 50 : null, bN = isNum(adv) ? (adv - 50) / 50 : null;
  grid.append(h(`div.callout.span-12.${sig === 'bearish_divergence' ? 'bearish' : sig === 'aligned' ? 'aligned' : 'bullish'}`, { role: 'note' },
    h('div',
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
        h('span.eyebrow', `${t('divergence')} · ${t('divergenceEn')}`), infoBtn(t('divergence'), dv.provenance, { note: dv.rule, extra: [[t('gap'), fmtSigned(dv.gap, 3)], [t('threshold'), `±${dv.threshold}`]] })),
      h('div.callout-title', en() ? t(`divSignals.${sig}`) : (dv.zh || t(`divSignals.${sig}`))),
      h('p', t(`divExplain.${sig}`, fng, isNum(adv) ? adv.toFixed(1) : DASH))),
    chartBox((w) => C.divergenceAxis(w, { a: aN, b: bN, aLabel: `${en() ? 'F&G' : '情绪'} ${fng ?? DASH}`, bLabel: `${en() ? '7d adv.' : '7d 上涨'} ${isNum(adv) ? adv.toFixed(1) : DASH}%`, gapLabel: `${t('gap')} ${fmtSigned(dv.gap, 2)}`, threshold: dv.threshold, label: t('divergence') }), 96)));

  // --- F&G
  const fg = o.fearGreed || {};
  const fgPts = appendCurrent(histPts(hist?.metrics?.fng), fg.updateTime, fg.value);
  const fgClass = en() ? fg.classification : (fg.zh || t(`fngClass.${fg.classification}`));
  grid.append(card({ title: [t('fng'), h('span.en', t('fngEn'))], info: infoBtn(t('fng'), fg.provenance), cls: 'span-4' },
    h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '14px' } },
      h('div', h('div.hero-num', fg.value ?? DASH), h('div', { style: { fontWeight: 600, color: 'var(--ink-2)' } }, fgClass || DASH)),
      h('div', { style: { marginLeft: 'auto', paddingBottom: '4px' } }, vsDelta(fg.vs))),
    h('div', { style: { maxWidth: '250px', margin: '2px auto 0' } }, chartBox((w) => C.gauge(w, { value: fg.value, bands: t('fngBands'), label: `${t('fng')} ${fg.value}` }), 140)),
    h('div.card-sub', { style: { margin: '6px 0 2px', display: 'flex', justifyContent: 'space-between' } }, h('span', t('fngHistory')), h('span', fgPts.length ? `${fmtDate(fgPts[0].t)} – ${fmtDate(fgPts.at(-1).t)}` : '')),
    fgPts.length > 1
      ? chartBox((w) => C.lineChart(w, { series: [{ name: t('fng'), color: css('s1'), points: fgPts, area: true }], height: 110, yDomain: [0, 100], yFmt: (v) => String(Math.round(v)), padL: 26, xTicks: 3, label: t('fngHistory'),
          bands: [{ from: 0, to: 25, color: css('down'), opacity: 0.07 }, { from: 75, to: 100, color: css('up'), opacity: 0.07 }],
          tipNote: (tv) => { const p = fgPts.find((q) => q.t === tv); return p?.origin === 'seed' ? (en() ? 'from v3/fear-and-greed/historical' : '来自 v3/fear-and-greed/historical') : p?.origin === 'latest' ? (en() ? 'latest' : '最新值') : (en() ? 'our snapshot' : '本地快照'); } }), 110)
      : h('div.chart-empty', { style: { height: '110px' } }, t('historyEmpty'))));

  // --- Altseason official vs derived
  const ao = o.altseason?.official, ad = o.altseason?.derived;
  const diff = isNum(ao?.value) && isNum(ad?.value) ? ad.value - ao.value : null;
  const recon = st.data.quality?.checks?.find((c) => c.id === 'consistency.altseason');
  grid.append(card({ title: [t('altseason'), h('span.en', t('altseasonEn'))], cls: 'span-4' },
    h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' } },
      h('div',
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, h('span.badge.official', t('official')), infoBtn(`${t('altseason')} · ${t('official')}`, ao?.provenance, { extra: ao ? [[t('yearlyRange'), `${ao.yearlyLow} (${ao.yearlyLowDate}) – ${ao.yearlyHigh} (${ao.yearlyHighDate})`]] : [] })),
        h('div.big-num', { style: { marginTop: '6px' } }, ao?.value ?? DASH),
        h('div.card-sub', en() ? t(`altLabels.${ao?.value >= 75 ? 'altcoin_season' : ao?.value <= 25 ? 'bitcoin_season' : 'neutral'}`) : (ao?.zh || DASH))),
      h('div',
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, h('span.badge.derived', { title: t('derived') }, `${t('derivedTag')} · ${t('derived')}`), infoBtn(`${t('altseason')} · ${t('derived')}`, ad?.provenance, { note: en() ? ad?.method : ad?.methodZh, extra: ad ? [[t('outperformers'), `${ad.inputs?.outperformers}/${ad.inputs?.valid}`], [t('btc90d'), fmtPct(ad.inputs?.btcChangePct, 2)], [t('topOut'), (ad.inputs?.topOutperformers || []).map((x) => `${x.symbol} ${fmtPct(x.changePct, 0)}`).join(' · ')]] : [] })),
        h('div.big-num', { style: { marginTop: '6px', color: 'var(--ink-2)' } }, ad?.value ?? DASH),
        h('div.card-sub', ad ? (en() ? t(`altLabels.${ad.label}`) : ad.zh) : DASH))),
    h('div', { style: { marginTop: '12px' } },
      legend([{ color: css('s1'), label: t('official') }, { color: css('s1'), label: t('derived'), kind: 'ring' }, { color: css('axis'), label: t('yearlyRange') }]),
      chartBox((w) => C.zoneScale(w, { zones: t('altZones'), label: t('altseason'), markers: [
        { label: t('official'), value: ao?.value, color: css('s1'), range: ao ? [ao.yearlyLow, ao.yearlyHigh] : null },
        { label: t('derived'), value: ad?.value, color: css('s1'), derived: true },
      ] }), 102)),
    h('div.card-foot',
      recon ? sevEl(recon.severity) : null,
      h('span', `${t('diffOfficial')} ${isNum(diff) ? fmtSigned(diff, 0) : DASH}`),
      ad ? h('span', `${t('outperformers')} ${ad.inputs?.outperformers}/${ad.inputs?.valid} · ${t('btc90d')} ${fmtPct(ad.inputs?.btcChangePct, 1)}`) : null)));

  // --- dominance
  const dm = o.dominance || {};
  grid.append(card({ title: [t('dominance'), h('span.en', t('dominanceEn'))], info: infoBtn(t('dominance'), dm.provenance, { check: dm.reconciliation, note: bi(dm.reconciliation) }), cls: 'span-4' },
    h('div.hero-num', isNum(dm.btc) ? fmtNum(dm.btc, 2) : DASH, h('span.unit', '%')),
    h('div', { style: { marginTop: '4px' } }, deltaEl(dm.btcChange24hPp, { unit: 'pp', d: 2, vs: t('change24h') })),
    h('div', { style: { marginTop: '16px' } },
      C.segmentedBar([
        { label: 'BTC', value: dm.btc || 0, color: css('s2') },
        { label: 'ETH', value: dm.eth || 0, color: css('s1') },
        { label: t('others'), value: Math.max(0, 100 - (dm.btc || 0) - (dm.eth || 0)), color: css('other') },
      ], { height: 16, fmt: (v) => `${v.toFixed(2)}%`, label: t('dominance') })),
    h('dl.kv', { style: { marginTop: '14px' } },
      h('dt', t('eth')), h('dd', `${fmtNum(dm.eth, 2)}% · `, deltaEl(dm.ethChange24hPp, { unit: 'pp', d: 2 })),
      h('dt', en() ? 'Yesterday' : '昨日'), h('dd', isNum(dm.btcYesterday) ? `${fmtNum(dm.btcYesterday, 2)}%` : DASH)),
    dm.reconciliation ? h('div.card-foot', sevEl(dm.reconciliation.severity), h('span', `${t('reconciled')}：`, bi(dm.reconciliation))) : null));

  // --- CMC100
  const cm = o.cmc100 || {};
  const cmPts = appendCurrent(histPts(hist?.metrics?.cmc100), cm.lastUpdate, cm.value);
  const tops = cm.topConstituents || [];
  const top5 = tops.slice(0, 5);
  const restW = Math.max(0, 100 - top5.reduce((a, c) => a + c.weightPct, 0));
  const segCols = [css('s2'), css('s1'), css('s3'), css('s4'), css('s5')];
  grid.append(card({ title: [t('cmc100'), h('span.en', t('cmc100Sub'))], info: infoBtn(t('cmc100'), cm.provenance, { extra: [[en() ? 'Next update' : '下次更新', fmtTime(cm.nextUpdate)], [en() ? 'Constituents' : '成分数', String(cm.constituentCount ?? DASH)]] }), cls: 'span-7' },
    h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '16px', flexWrap: 'wrap' } },
      h('div.hero-num', fmtNum(cm.value, 2)),
      h('div', { style: { paddingBottom: '6px', display: 'flex', gap: '14px', flexWrap: 'wrap' } }, deltaEl(cm.change24hPct, { vs: '24h' }), cm.vs?.weekAgo ? deltaEl(((cm.value - cm.vs.weekAgo.value) / cm.vs.weekAgo.value) * 100, { vs: t('vsWeek') }) : null)),
    h('div.card-sub', { style: { margin: '8px 0 2px' } }, t('last10d')),
    cmPts.length > 1 ? chartBox((w) => C.lineChart(w, { series: [{ name: 'CMC100', color: css('s1'), points: cmPts, area: true }], height: 150, yFmt: (v) => fmtNum(v, 1), padL: 40, label: 'CMC100' }), 150) : h('div.chart-empty', { style: { height: '150px' } }, t('historyEmpty')),
    h('div.card-sub', { style: { margin: '12px 0 6px' } }, t('weights')),
    C.segmentedBar([...top5.map((c, i) => ({ label: c.symbol, value: c.weightPct, color: segCols[i] })), { label: t('others'), value: restW, color: css('other') }], { label: t('weights') })));

  // --- market
  const mk = o.market || {};
  const tile = (label, v) => { const u = usd(v); return h('div.stat-mini', h('div.l', label), h('div.v', u.primary), h('div.alt-unit', u.secondary)); };
  grid.append(card({ title: t('market'), info: infoBtn(t('market'), mk.provenance), cls: 'span-5' },
    h('div', h('div.card-sub', t('totalMcap')), money(mk.totalMarketCap), h('div', { style: { marginTop: '4px' } }, deltaEl(mk.totalMarketCapChange24hPct, { vs: '24h' }))),
    h('div.stat-row', { style: { marginTop: '16px' } },
      tile(t('volume'), mk.totalVolume24h), tile(t('stableMcap'), mk.stablecoinMarketCap), tile(t('defiMcap'), mk.defiMarketCap),
      h('div.stat-mini', h('div.l', t('activeCoins')), h('div.v', fmtInt(mk.activeCryptocurrencies)), h('div.alt-unit', en() ? 'tracked by CMC' : 'CMC 收录')))));
}

// ================================================================== 2. BREADTH
export function renderBreadth(root, st) {
  const b = st.data.breadth;
  clear(root);
  if (!b || b.error) { root.append(viewHead('breadth', 'breadthSub'), errorCard(t('tabs.breadth'), st.errors.breadth || b?.error, st.reload)); return; }
  const P = b.provenance;
  root.append(viewHead('breadth', 'breadthSub', [t('universe'), ` ${b.universe?.used}/${b.universe?.received} `, t('used')]));
  const grid = h('div.grid'); root.append(grid);
  const wins = ['24h', '7d', '30d'];
  const tileC = (label, value, sub, extra) => card({ title: label, info: infoBtn(label, P, extra), cls: 'span-3 tile' }, h('div.big-num', value), h('div.tile-foot', sub));
  for (const wv of wins) grid.append(tileC(`${t('advancers')} · ${wv}`, h('span', fmtNum(b.advancersPct?.[wv], 1), h('span.unit', '%')), h('span.card-sub', `${t('advancing')} ${b.advancers?.[wv]} · ${t('declining')} ${b.decliners?.[wv]} · ${t('median')} ${fmtPct(b.median?.[wv], 2)}`)));
  const g7 = b.weighted?.['7d'];
  grid.append(tileC(`${t('concTitle')} · 7d`, h('span', fmtSigned(g7?.gapPp, 2), h('span.unit', 'pp')), h('span.card-sub', en() ? t(`concSignals.${b.concentration?.signal ?? 'null'}`) : (b.concentration?.zh || DASH)), { note: b.concentration?.rule }));

  const rows = wins.map((wv) => ({ label: wv, up: b.advancers?.[wv] ?? 0, down: b.decliners?.[wv] ?? 0, pct: b.advancersPct?.[wv] ?? 0, note: `${t('median')} ${fmtPct(b.median?.[wv], 2)}` }));
  const split = chartWithTable(chartBox((w) => C.splitBars(w, { rows, label: t('advDec'), upLabel: t('advancing'), downLabel: t('declining') }), 150),
    () => table([{ label: t('window'), get: (r) => r.label }, { label: t('advancing'), n: 1, get: (r) => r.up }, { label: t('declining'), n: 1, get: (r) => r.down }, { label: t('advancers'), n: 1, get: (r) => `${r.pct.toFixed(1)}%` }], rows), t('advDec'));
  grid.append(card({ title: t('advDec'), sub: `${t('universe')}: ${b.universe?.used} ${t('used')} / ${b.universe?.received}`, tools: split.btn, info: infoBtn(t('advDec'), P), cls: 'span-5' },
    legend([{ color: css('up'), label: t('advancing') }, { color: css('down'), label: t('declining') }]), split.node));

  const keys = [
    { id: 'eq', label: t('eqW'), color: css('s1') },
    { id: 'cap', label: t('capW'), color: css('s2'), shape: 'diamond' },
    { id: 'med', label: t('medianK'), color: css('ink-2'), shape: 'tick' },
    { id: 'btc', label: t('btcK'), color: css('s3'), shape: 'ring' },
  ];
  const btcCh = { '24h': b.btc?.change24hPct, '7d': b.btc?.change7dPct, '30d': b.btc?.change30dPct };
  const drows = ['24h', '7d'].map((wv) => ({ label: wv, values: { eq: b.weighted?.[wv]?.equalWeighted, cap: b.weighted?.[wv]?.capWeighted, med: b.median?.[wv], btc: btcCh[wv] }, gapLabel: isNum(b.weighted?.[wv]?.gapPp) ? fmtPp(b.weighted[wv].gapPp, 2) : null, note: b.weighted?.[wv] ? `${t('concTitle')}: ${fmtPp(b.weighted[wv].gapPp)}` : (en() ? 'cap/equal-weighted not computed for this window' : '该周期未计算加权收益') }));
  const dp = chartWithTable(chartBox((w) => C.dotPlot(w, { rows: drows, keys, dumbbell: ['cap', 'eq'], label: t('returnsTitle') }), 2 * 56 + 30),
    () => table([{ label: t('window'), get: (r) => r.label }, ...keys.map((k) => ({ label: k.label, n: 1, get: (r) => fmtPct(r.values[k.id], 2) }))], drows), t('returnsTitle'));
  grid.append(card({ title: t('returnsTitle'), sub: t('returnsSub'), tools: dp.btn, info: infoBtn(t('returnsTitle'), P), cls: 'span-7' }, legend(keys.map((k) => ({ color: k.color, label: k.label, kind: k.shape === 'ring' ? 'ring' : null }))), dp.node));

  // concentration explainer
  const g24 = b.weighted?.['24h'];
  const sigText = (sg) => (en() ? t(`concSignals.${sg ?? 'null'}`) : t(`concSignals.${sg ?? 'null'}`));
  grid.append(card({ title: t('concTitle'), sub: t('concSub'), info: infoBtn(t('concTitle'), P, { note: b.concentration?.rule }), cls: 'span-6' },
    h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' } },
      ...[['24h', g24], ['7d', g7]].map(([wv, g]) => h('div.stat-mini',
        h('div.l', `${wv} · ${t('capW')} − ${t('eqW')}`),
        h('div.v', fmtPp(g?.gapPp, 2)),
        h('div.alt-unit', `${fmtPct(g?.capWeighted)} vs ${fmtPct(g?.equalWeighted)}`),
        h('div', { style: { marginTop: '6px' } }, h('span.badge', sigText(g?.signal)))))),
    h('p', { style: { marginTop: '12px', color: 'var(--ink-2)', fontSize: '14px' } }, t('concExplain', g7?.gapPp ?? 0))));

  // universe
  const ex = b.universe?.excluded || {};
  grid.append(card({ title: t('universe'), sub: `${b.universe?.requested} → ${b.universe?.received} → ${b.universe?.used} ${t('used')}`, info: infoBtn(t('universe'), b.inputProvenance), cls: 'span-6' },
    h('dl.kv',
      h('dt', `${t('stablecoins')} (${ex.stablecoins?.length ?? 0})`), h('dd', (ex.stablecoins || []).join(' · ') || DASH),
      h('dt', `${t('pegged')} (${ex.pegged?.length ?? 0})`), h('dd', (ex.pegged || []).join(' · ') || DASH),
      h('dt', en() ? 'Missing' : '缺失'), h('dd', wins.map((wv) => `${wv}: ${b.missing?.[wv] ?? 0}`).join(' · ')))));

  // history
  const hm = st.data.history?.metrics || {};
  const a24 = histPts(hm.advancersPct24h), a7 = histPts(hm.advancersPct7d);
  grid.append(card({ title: t('historyTitle'), sub: `${st.data.history?.store?.snapshots ?? 0} ${t('snapshotsK')}`, cls: 'span-12' },
    a24.length > 1 || a7.length > 1
      ? h('div', legend([{ color: css('s1'), label: `${t('advancers')} 24h`, kind: 'line' }, { color: css('s2'), label: `${t('advancers')} 7d`, kind: 'line' }]),
          chartBox((w) => C.lineChart(w, { series: [{ name: '24h', color: css('s1'), points: a24 }, { name: '7d', color: css('s2'), points: a7 }].filter((x) => x.points.length), height: 180, yDomain: [0, 100], yFmt: (v) => `${Math.round(v)}%`, refLines: [{ v: 50 }], label: t('historyTitle') }), 180))
      : h('div.chart-empty', { style: { height: '96px' } }, t('historyEmpty'))));
}

// ================================================================== 3. SECTORS
const secState = { showFlagged: true, q: '' };
export function renderSectors(root, st) {
  const sc = st.data.sectors;
  clear(root);
  if (!sc || !sc.all) { root.append(viewHead('sectors', 'sectorsSub'), errorCard(t('tabs.sectors'), st.errors.sectors || 'categories unavailable', st.reload)); return; }
  const P = sc.provenance;
  root.append(viewHead('sectors', 'sectorsSub', [`${t('benchmark')} ${fmtPct(sc.benchmark?.changePct)} · ${sc.window}`]));
  const leaderIds = new Set((sc.leaders || []).map((x) => x.id)), lagIds = new Set((sc.laggards || []).map((x) => x.id));
  const kindOf = (x) => (x.smallSample || x.distorted ? 'flagged' : leaderIds.has(x.id) ? 'leader' : lagIds.has(x.id) ? 'laggard' : 'other');
  const tipOf = (x) => ({
    title: `${x.name}${x.smallSample ? ` · ${t('smallSample')}` : ''}${x.distorted ? ` · ${t('distorted')}` : ''}`,
    rows: [
      { label: t('rsLabel'), value: fmtPp(x.relativeStrengthPp, 2) },
      { label: t('avgChange'), value: fmtPct(x.avgPriceChange, 2) },
      { label: t('mcChange'), value: fmtPct(x.marketCapChange, 2) },
      { label: t('vol'), value: `$${en() ? enUnits(x.volume) : cnUnits(x.volume)}` },
      { label: t('tokens'), value: String(x.numTokens) },
      { label: t('scoreK'), value: `${fmtSigned(x.score, 3)}${x.rank ? ` · #${x.rank}` : ''}` },
    ],
  });

  const filters = h('div.filters', { role: 'group', 'aria-label': en() ? 'Filters' : '筛选' });
  const cb = h('input', { type: 'checkbox', checked: secState.showFlagged });
  const search = h('input.search', { type: 'search', placeholder: t('search'), value: secState.q, 'aria-label': t('search') });
  filters.append(h('label.check', cb, t('showFlagged')), search, h('span.card-sub', t('keyboardHint')));
  root.append(filters);
  const grid = h('div.grid'); root.append(grid);

  const scatterCardBody = h('div');
  let svgRef = null;
  const listItems = new Map();
  const onFocusPoint = (id) => { for (const [k, li] of listItems) li.classList.toggle('hl', k === id); };
  const drawScatter = () => {
    const q = secState.q.trim().toLowerCase();
    const pts = sc.all.filter((x) => secState.showFlagged || !(x.smallSample || x.distorted))
      .filter((x) => !q || x.name.toLowerCase().includes(q) || (x.title || '').toLowerCase().includes(q))
      .map((x) => ({ id: x.id, name: x.name, x: x.relativeStrengthPp, y: x.marketCapChange, vol: x.volume, kind: kindOf(x), tip: tipOf(x) }));
    const labelIds = q ? pts.slice(0, 6).map((p) => p.id) : [...(sc.leaders || []).slice(0, 3), ...(sc.laggards || []).slice(0, 3)].map((x) => x.id);
    const tv = chartWithTable(chartBox((w) => { svgRef = C.sectorScatter(w, { points: pts, xLabel: t('rsLabel'), yLabel: t('mcChange'), quadrants: t('quadrants'), label: t('sectorsTitle'), labelIds, clampNote: t('clamped'), onFocusPoint }); return svgRef; }, 360),
      () => table([
        { label: '#', n: 1, get: (x) => x.rank ?? DASH }, { label: en() ? 'Sector' : '板块', get: (x) => x.name },
        { label: t('rsLabel'), n: 1, get: (x) => fmtPp(x.relativeStrengthPp) }, { label: t('mcChange'), n: 1, get: (x) => fmtPct(x.marketCapChange) },
        { label: t('vol'), n: 1, get: (x) => `$${en() ? enUnits(x.volume) : cnUnits(x.volume)}` }, { label: t('tokens'), n: 1, get: (x) => x.numTokens },
        { label: t('scoreK'), n: 1, get: (x) => fmtSigned(x.score, 3) },
        { label: en() ? 'Flags' : '标记', get: (x) => [x.smallSample ? t('smallSample') : '', x.distorted ? t('distorted') : ''].filter(Boolean).join(' · ') || t('eligible') },
      ], [...sc.all].sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999)), (x) => (x.smallSample || x.distorted ? 'flagged' : '')), t('sectorsTitle'));
    clear(scatterCardBody).append(
      h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' } },
        legend([{ color: css('up'), label: t('leaderK') }, { color: css('down'), label: t('laggardK') }, { color: css('muted'), label: t('othersK') }, { color: css('muted'), label: t('flaggedK'), kind: 'hatch' }]), tv.btn),
      tv.node,
      h('div.card-sub', { style: { marginTop: '6px' } }, `${pts.length} ${en() ? 'sectors shown · bubble radius ∝ log(24h volume)' : '个板块 · 气泡半径 ∝ log(24h 成交额)'}`));
  };
  cb.addEventListener('change', () => { secState.showFlagged = cb.checked; drawScatter(); });
  let deb; search.addEventListener('input', () => { clearTimeout(deb); deb = setTimeout(() => { secState.q = search.value; drawScatter(); }, 160); });
  drawScatter();
  grid.append(card({ title: [t('sectorsTitle'), h('span.en', `${t('rsLabel')} × ${t('mcChange')}`)], sub: `${t('benchmark')}: ${fmtPct(sc.benchmark?.changePct)} (${sc.benchmark?.source === 'median_category' ? (en() ? 'median category' : '板块中位数') : (en() ? 'total market cap 24h' : '总市值 24h')})`, info: infoBtn(t('sectorsTitle'), P, { note: sc.rule }), cls: 'span-8' }, scatterCardBody));

  // ranked lists
  const maxRs = Math.max(...[...(sc.leaders || []), ...(sc.laggards || [])].map((x) => Math.abs(x.relativeStrengthPp)), 1);
  const list = (arr) => h('ol.rank-list', arr.map((x, i) => {
    const v = x.relativeStrengthPp, wpct = (Math.abs(v) / maxRs) * 50;
    const li = h('li.rank-item', { tabindex: 0, 'aria-label': `${x.name} ${fmtPp(v)}` },
      h('span.r', String(i + 1)),
      h('span.name', x.name, h('small', `${x.numTokens}`)),
      h('span.mini-bar', { 'aria-hidden': 'true' }, h('span.mid'), h('span.fill', { style: { background: v >= 0 ? css('up') : css('down'), left: v >= 0 ? '50%' : `${50 - wpct}%`, width: `${Math.max(wpct, 1)}%` } })),
      h('span.val', fmtPp(v, 1)));
    const on = () => { svgRef?.highlight?.(x.id); li.classList.add('hl'); };
    const off = () => { svgRef?.highlight?.(null); li.classList.remove('hl'); };
    li.addEventListener('pointerenter', on); li.addEventListener('focus', on);
    li.addEventListener('pointerleave', off); li.addEventListener('blur', off);
    listItems.set(x.id, li);
    return li;
  }));
  grid.append(h('div.span-4', { style: { display: 'grid', gap: '16px', alignContent: 'start' } },
    card({ title: [h('span', { style: { width: '10px', height: '10px', borderRadius: '3px', background: css('up'), display: 'inline-block' } }), t('leaders')], sub: t('rankedBy'), info: infoBtn(t('leaders'), P) }, list(sc.leaders || [])),
    card({ title: [h('span', { style: { width: '10px', height: '10px', borderRadius: '3px', background: css('down'), display: 'inline-block' } }), t('laggards')], sub: t('rankedBy'), info: infoBtn(t('laggards'), P) }, list(sc.laggards || []))));

  // flagged explanation
  const flagged = sc.all.filter((x) => x.smallSample || x.distorted);
  grid.append(card({ title: [ICONS.warn(), t('flaggedK')], cls: 'span-12' },
    h('p', { style: { color: 'var(--ink-2)', fontSize: '14px' } }, t('flagExplain', sc.universe)),
    h('div.table-wrap', { style: { marginTop: '12px', maxHeight: '260px' } }, table([
      { label: en() ? 'Sector' : '板块', get: (x) => x.name },
      { label: en() ? 'Flag' : '原因', get: (x) => [x.smallSample ? `${t('smallSample')} (<${sc.universe.minTokens})` : '', x.distorted ? `${t('distorted')} (>${sc.universe.distortionPp}pp)` : ''].filter(Boolean).join(' · ') },
      { label: t('tokens'), n: 1, get: (x) => x.numTokens },
      { label: t('avgChange'), n: 1, get: (x) => fmtPct(x.avgPriceChange) },
      { label: t('mcChange'), n: 1, get: (x) => fmtPct(x.marketCapChange) },
      { label: en() ? 'Avg − cap Δ' : '均价−市值差', n: 1, get: (x) => fmtPp((x.avgPriceChange ?? 0) - (x.marketCapChange ?? 0), 1) },
    ], flagged.sort((a, b) => Number(b.distorted) - Number(a.distorted))))));
}

// ================================================================== 4. QUALITY & PROVENANCE
export function collectProvenance(st) {
  const o = st.data.overview || {}, sc = st.data.sectors || {}, b = st.data.breadth || {};
  const byKey = {
    global: o.market?.provenance, fng: o.fearGreed?.provenance, listings: b.inputProvenance, altseason: o.altseason?.official?.provenance,
    cmc100: o.cmc100?.provenance, categories: sc.inputProvenance?.categories,
  };
  return byKey;
}
export function renderQuality(root, st) {
  const q = st.data.quality, pv = st.data.provenance;
  clear(root);
  root.append(viewHead('quality', 'qualitySub', q ? [t('updated'), ' ', fmtTime(q.generatedAt)] : null));
  if (!q && !pv) { root.append(errorCard(t('tabs.quality'), st.errors.quality, st.reload)); return; }
  const grid = h('div.grid'); root.append(grid);

  // hero score
  if (q) {
    const sm = q.summary || {};
    grid.append(card({ title: t('qualityScore'), cls: 'span-4' },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '18px' } },
        h('div', { style: { position: 'relative', width: '112px', height: '112px', flex: 'none' } }, C.ring(q.score, 112, 10, 'big-ring'),
          h('div', { style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' } }, h('div', { style: { textAlign: 'center' } }, h('div.big-num', String(q.score ?? DASH)), h('div.card-sub', '/ 100')))),
        h('div', { style: { display: 'grid', gap: '6px' } },
          h('div', sevEl('ok'), ' ', h('strong', String(sm.ok ?? 0))),
          h('div', sevEl('warn'), ' ', h('strong', String(sm.warn ?? 0))),
          h('div', sevEl('fail'), ' ', h('strong', String(sm.fail ?? 0))))),
      h('div.card-foot', h('span', h('strong', `${t('formula')}: `), h('code', q.formula)))));
  }

  // counters + budget
  if (pv) {
    const c = pv.counters || {}, bg = pv.budget || {};
    const hr = pv.cacheHitRate;
    const used = bg.usedLastMinute ?? 0, cap = bg.perMinuteEstimate || 1;
    grid.append(card({ title: [t('cacheHit'), ' · ', t('budget')], sub: t('budgetSub', bg.policy || DASH), cls: 'span-8' },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '18px' } },
        h('div',
          h('div.card-sub', t('cacheHit')),
          h('div.big-num', isNum(hr) ? `${(hr * 100).toFixed(1)}%` : DASH),
          h('div.meter', { role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': isNum(hr) ? Math.round(hr * 100) : 0, 'aria-label': t('cacheHit'), style: { marginTop: '8px' } }, h('span', { style: { width: `${isNum(hr) ? hr * 100 : 0}%` } })),
          h('div.alt-unit', isNum(hr) ? `${c.cacheHits} / ${c.cacheHits + c.cacheMisses}` : (pv.mode === 'fixture' ? `${t('mode.fixture')} · ${t('counters.fixtureServed')} ${c.fixtureServed}` : DASH))),
        h('div',
          h('div.card-sub', `${t('usedMin')} / ${cap}`),
          h('div.big-num', `${used}`, h('span.unit', ` / ${cap}`)),
          h(`div.meter${bg.rateLimited ? '.crit' : used / cap > 0.66 ? '.warn' : ''}`, { role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': cap, 'aria-valuenow': used, 'aria-label': t('budget'), style: { marginTop: '8px' } }, h('span', { style: { width: `${Math.min(100, (used / cap) * 100)}%` } })),
          h('div.alt-unit', bg.rateLimited ? h('span.sev.sev-fail', ICONS.fail(), `${t('rateLimited')} · ${t('cooldown')} ${fmtTime(bg.cooldownUntil, false)}`) : `${t('remaining')} ${bg.remainingThisMinute ?? DASH} · ${en() ? 'min spacing' : '最小间隔'} ${fmtDur((bg.minSpacingMs || 0) / 1000)}`))),
      h('div.stat-row', { style: { marginTop: '16px' } }, Object.keys(t('counters')).map((k) => h('div.stat-mini', h('div.l', t(`counters.${k}`)), h('div.v', { style: { fontSize: '17px' } }, fmtInt(c[k] ?? 0))))),
      h('div.card-foot',
        h('span', `${t('refresher')}: ${pv.refresher?.enabled ? t('enabled') : t('disabled')}${pv.refresher?.enabled ? ` · ticks ${pv.refresher.ticks} · refreshes ${pv.refresher.refreshes}` : ''}`),
        h('span', `· ${t('snapshots')}: ${pv.snapshots?.snapshots ?? 0} ${t('snapshotsK')} + ${pv.snapshots?.seeds ?? 0} ${t('seedsK')}`),
        h('span', `· uptime ${fmtDur(pv.uptimeSec)}`))));
  }

  // freshness timeline
  const prov = collectProvenance(st);
  const fresh = Object.fromEntries((q?.checks || []).filter((c) => c.id.startsWith('freshness.')).map((c) => [c.id.slice(10), c]));
  const cacheRows = Object.fromEntries((pv?.cache || []).map((c) => [c.key, c]));
  const eps = pv?.endpoints || Object.keys(fresh).map((k) => ({ key: k, zh: k }));
  const tl = eps.map((e) => {
    const p = prov[e.key], fc = fresh[e.key], cr = cacheRows[e.key];
    const cmcTs = p?.cmcTimestamp || fc?.details?.cmcTimestamp || cr?.cmcTimestamp;
    const fetchedAt = p?.fetchedAt || cr?.fetchedAt;
    const source = p?.stale ? 'stale' : p?.source || (pv?.mode === 'fixture' ? 'fixture' : cr ? 'cache' : null);
    return {
      key: e.key, label: en() ? e.key : (e.zh || e.key), cmcAge: ageOf(cmcTs), fetchAge: fetchedAt ? ageOf(fetchedAt) : null, ttl: e.ttlSec, source, stale: p?.stale,
      tip: { title: `${e.zh || ''} · ${e.path || e.key}`, rows: [
        { label: t('cmcTs'), value: cmcTs ? `${fmtTime(cmcTs)} (${fmtAge(ageOf(cmcTs))})` : DASH },
        { label: t('fetched'), value: fetchedAt ? `${fmtTime(fetchedAt)} (${fmtAge(ageOf(fetchedAt))})` : DASH },
        { label: t('ttl'), value: fmtDur(e.ttlSec) }, { label: t('cadence'), value: fmtDur(e.cadenceSec) },
        { label: t('source'), value: source ? t(`src.${source}`) : DASH },
      ], note: fc ? `${t('sevLabels.' + fc.severity)} · ${bi(fc)}` : undefined },
    };
  });
  const tlv = chartWithTable(chartBox((w) => C.freshnessTimeline(w, { rows: tl, label: t('freshTimeline'), nowLabel: en() ? 'now' : '现在', labelW: Math.min(150, w * 0.3) }), tl.length * 30 + 36),
    () => table([{ label: t('endpointCols.key'), get: (r) => r.key }, { label: t('cmcTs'), n: 1, get: (r) => fmtAge(r.cmcAge) }, { label: t('fetched'), n: 1, get: (r) => fmtAge(r.fetchAge) }, { label: t('ttl'), n: 1, get: (r) => fmtDur(r.ttl) }, { label: t('source'), get: (r) => (r.source ? t(`src.${r.source}`) : DASH) }], tl), t('freshTimeline'));
  grid.append(card({ title: t('freshTimeline'), sub: t('freshSub'), tools: tlv.btn, cls: 'span-12' },
    legend([{ color: css('ink-2'), label: t('cmcTs') }, { color: css('good'), label: `${t('fetched')} · ${t('src.cache')}/${t('src.live')}` }, { color: css('s4'), label: t('src.fixture') }, { color: css('critical'), label: `${t('src.stale')}/${t('src.error')}` }]),
    tlv.node));

  // checks grouped
  if (q) {
    const groups = {};
    for (const c of q.checks || []) {
      const cat = c.id.startsWith('fields.') ? 'fields' : c.category;
      (groups[cat] ||= []).push(c);
    }
    const order = ['consistency', 'freshness', 'serving', 'validity', 'fields', 'completeness'];
    const sevRank = { fail: 0, warn: 1, ok: 2 };
    const checksCard = card({ title: [t('checks'), h('span.en', `${q.checks?.length ?? 0}`)], cls: 'span-7' },
      ...Object.keys(groups).sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((cat) => {
        const list = groups[cat].sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);
        const okN = list.filter((c) => c.severity === 'ok').length;
        const grp = h('details.check-group', { open: okN < list.length || cat === 'consistency' },
          h('summary', h('h3', t(`categories.${cat}`), h('span.count', `${okN}/${list.length} ${t('sevLabels.ok')} · ${en() ? 'weight' : '权重'} ${list[0]?.weight ?? ''}`))),
          h('div', list.map((c) => h('div.check-row',
            sevEl(c.severity),
            h('div', h('div.msg', bi(c)), h('div.cid', c.id)),
            c.details ? h('details', h('summary', t('showDetails')), h('pre', JSON.stringify(c.details, null, 2))) : h('span')))));
        return grp;
      }));
    grid.append(checksCard);
  }

  // ledger
  const led = pv?.ledger || [];
  grid.append(h('div.span-5', { style: { display: 'grid', gap: '16px', alignContent: 'start' } },
    card({ title: t('ledger'), sub: `${led.length} ${en() ? 'calls (newest first)' : '次调用（最新在前）'}` },
      led.length ? h('div.table-wrap', table([
        { label: t('ledgerCols.at'), get: (r) => fmtTime(r.at, false) },
        { label: t('ledgerCols.endpoint'), get: (r) => h('code', r.endpoint.replace(/^\/?(public-api\/)?/, '')) },
        { label: t('ledgerCols.status'), n: 1, get: (r) => r.httpStatus ?? DASH },
        { label: t('ledgerCols.outcome'), get: (r) => h('span', r.outcome === 'ok' ? sevEl('ok') : r.outcome === 'rate_limited' || r.outcome === 'busy' ? sevEl('warn') : sevEl('fail'), ' ', r.outcome) },
        { label: t('ledgerCols.duration'), n: 1, get: (r) => `${r.durationMs}ms` },
        { label: t('ledgerCols.credits'), n: 1, get: (r) => r.creditCount ?? 0 },
      ], led)) : h('div.chart-empty', { style: { minHeight: '90px' } }, t('ledgerEmpty'))),
    pv ? card({ title: t('endpoints'), sub: pv.baseUrl || (pv.mode === 'fixture' ? `fixtures/*.json · ${t('mode.fixture')}` : '') },
      h('div.table-wrap', table([
        { label: t('endpointCols.path'), get: (e) => h('code', e.path + (e.defaultQuery ? '?' + new URLSearchParams(e.defaultQuery) : '')) },
        { label: `${t('endpointCols.ttl')} / ${t('endpointCols.cadence')}`, n: 1, get: (e) => `${fmtDur(e.ttlSec)} / ${fmtDur(e.cadenceSec)}` },
      ], pv.endpoints || []))) : null));
}

// ================================================================== 5. BRIEFING
function inlineMd(text) {
  // **bold** only; everything else literal text.
  const out = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(h('strong', m[1]));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
export function mdLite(src) {
  const frag = h('div.brief-body');
  for (const block of String(src || '').split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    if (lines.every((l) => /^\s*[-•*]\s+/.test(l))) frag.append(h('ul', lines.map((l) => h('li', inlineMd(l.replace(/^\s*[-•*]\s+/, ''))))));
    else frag.append(h('p', lines.flatMap((l, i) => (i ? [h('br'), ...inlineMd(l)] : inlineMd(l)))));
  }
  return frag;
}
export function briefingText(b) {
  const strip = (s2) => String(s2 || '').replace(/\*\*(.+?)\*\*/g, '$1');
  const lines = [b.title, '', strip(b.headline), ''];
  for (const s2 of b.sections || []) {
    lines.push(`【${s2.title}】`, strip(s2.body));
    if (s2.facts?.length) lines.push(...s2.facts.map((f) => `· ${f.label}：${f.value}`));
    lines.push('');
  }
  lines.push(b.disclaimer || '', '', `${t('generatedAt')} ${b.generatedAt} · ${b.engine}`);
  return lines.join('\n');
}
function factsEl(facts, resolve, max = 6) {
  const chip = (f) => h('span.fact', h('span.fl', f.label), h('span.fv', f.value), infoBtn(f.label, resolve(f.provenanceRef), { extra: [['ref', h('code', String(f.provenanceRef))]] }));
  const box = h('div.facts', facts.slice(0, max).map(chip));
  if (facts.length > max) {
    const more = h('button.tv-btn', { type: 'button' }, en() ? `+${facts.length - max} more facts` : `另有 ${facts.length - max} 项数据`);
    more.addEventListener('click', () => { more.replaceWith(...facts.slice(max).map(chip)); });
    box.append(more);
  }
  return box;
}
export function renderBriefing(root, st) {
  const br = st.briefing;
  clear(root);
  root.append(viewHead('briefing', 'briefingSub'));
  if (!br || br.loading) { const sk = h('div.brief', h('div.brief-paper', { 'aria-busy': 'true' }, h('div.skel', { style: { height: '34px', width: '70%' } }), ...Array.from({ length: 10 }, (_, i) => h('div.skel.skel-line', { style: { width: `${90 - (i % 3) * 12}%`, marginTop: i % 4 === 0 ? '28px' : '10px' } })))); root.append(sk); return; }
  if (br.status === 501 || br.body?.status === 'pending') {
    root.append(h('div.brief', h('div.brief-paper.pending',
      h('div', { style: { width: '40px', height: '40px', margin: '0 auto' } }, ICONS.info()),
      h('div.big', t('pendingTitle')), h('p', bi(br.body) || t('pendingBody')), h('p.card-sub', { style: { marginTop: '6px' } }, t('pendingBody')),
      h('div', { style: { marginTop: '16px' } }, h('button.btn', { type: 'button', onclick: st.reloadBriefing }, t('retry'))))));
    return;
  }
  if (br.error || !br.body?.sections) {
    root.append(h('div.brief', errorCard(t('briefingTitle'), br.error || br.body?.message || br.body?.error || `HTTP ${br.status}`, st.reloadBriefing)));
    return;
  }
  const b = br.body;
  const provMap = new Map((b.provenance || []).map((p, i) => [p.ref ?? p.id ?? String(i), p]));
  const resolve = (ref) => (ref == null ? null : provMap.get(String(ref)) || (typeof ref === 'number' ? b.provenance?.[ref] : null));
  const copyBtn = h('button.btn', { type: 'button' }, t('copy'));
  copyBtn.addEventListener('click', async () => {
    const txt = briefingText(b);
    try { await navigator.clipboard.writeText(txt); toast(t('copied')); }
    catch {
      const ta = h('textarea', { style: { position: 'fixed', opacity: 0 } }); ta.value = txt; document.body.append(ta); ta.select();
      try { document.execCommand('copy'); toast(t('copied')); } catch { toast(t('copyFail')); } ta.remove();
    }
  });
  const printBtn = h('button.btn.primary', { type: 'button', onclick: () => { document.body.classList.add('print-briefing'); window.print(); setTimeout(() => document.body.classList.remove('print-briefing'), 500); } }, t('print'));
  const paper = h('article.brief-paper', { 'aria-labelledby': 'brief-title' },
    h('div.brief-top',
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
        h('span.badge', `${t('dataDate')} ${b.date}`), h(`span.badge${b.engine === 'llm' ? '.derived' : ''}`, t(`engine.${b.engine}`) || b.engine),
        b.mode === 'fixture' || b.dataStatus?.fixture ? srcChip('fixture') : null,
        b.dataStatus?.staleSources?.length ? srcChip('stale') : null,
        h('span.card-sub', `${t('generatedAt')} ${fmtTime(b.generatedAt)}`)),
      h('div.brief-actions', { style: { display: 'flex', gap: '8px' } }, copyBtn, printBtn)),
    h('h2.brief-title#brief-title', b.title),
    b.headline ? h('p.brief-headline', inlineMd(b.headline)) : null,
    ...(b.sections || []).map((sec, i) => h('section.brief-section', { 'aria-labelledby': `bs-${sec.id}` },
      h('h3', { id: `bs-${sec.id}` }, h('span.idx', String(i + 1).padStart(2, '0')), sec.title),
      mdLite(sec.body),
      sec.facts?.length ? factsEl(sec.facts, resolve) : null)),
    b.disclaimer && !(b.sections || []).some((x) => String(x.body || '').includes(b.disclaimer)) ? h('p.disclaimer', b.disclaimer) : null);
  root.append(h('div.brief', paper));
}

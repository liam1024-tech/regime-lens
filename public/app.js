// 市场脉络 Regime Lens — app shell: data loading, tabs, header badge, language/theme.
import { t, setLang, getLang } from './js/i18n.js';
import { h, clear, fmtTime, fmtAge, ageOf } from './js/util.js';
import { ring } from './js/charts.js';
import { closePop, hideTip } from './js/overlay.js';
import * as V from './js/views.js';

const TABS = ['regime', 'breadth', 'sectors', 'quality', 'briefing'];
const RENDER = { regime: V.renderRegime, breadth: V.renderBreadth, sectors: V.renderSectors, quality: V.renderQuality, briefing: V.renderBriefing };
const REFRESH_MS = 60_000;

const st = {
  data: {}, errors: {}, briefing: null, loaded: false, loading: false, lastLoad: null,
  tab: TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'regime',
  reload: () => load(), reloadBriefing: () => loadBriefing(true),
};

async function getJson(path) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetch(path, { signal: ctl.signal, headers: { accept: 'application/json' } });
    const body = await res.json().catch(() => null);
    if (!res.ok) { const e = new Error(body?.message || body?.error || `HTTP ${res.status}`); e.status = res.status; e.body = body; throw e; }
    return body;
  } finally { clearTimeout(to); }
}

const SOURCES = {
  overview: '/api/overview', breadth: '/api/breadth', sectors: '/api/sectors?all=1', quality: '/api/quality',
  history: '/api/history?days=90', provenance: '/api/provenance?limit=60',
};

async function load() {
  if (st.loading) return;
  st.loading = true;
  const btn = document.getElementById('refreshBtn');
  btn.classList.add('spinning');
  if (st.loaded) document.querySelectorAll('.view').forEach((v) => v.classList.add('refreshing'));
  const keys = Object.keys(SOURCES);
  const res = await Promise.allSettled(keys.map((k) => getJson(SOURCES[k])));
  res.forEach((r, i) => {
    const k = keys[i];
    if (r.status === 'fulfilled') { st.data[k] = r.value; delete st.errors[k]; }
    else { st.errors[k] = r.reason; if (!st.data[k]) st.data[k] = null; }
  });
  st.loaded = true; st.loading = false; st.lastLoad = Date.now();
  btn.classList.remove('spinning');
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('refreshing'));
  renderChrome();
  renderAll();
  if (st.tab === 'briefing' || !st.briefing) loadBriefing(false);
}

async function loadBriefing(force) {
  if (st.briefing?.loading) return;
  const prev = st.briefing;
  st.briefing = { loading: true };
  if (force || !prev?.body || st.tab === 'briefing') renderView('briefing');
  try {
    const res = await fetch('/api/briefing', { headers: { accept: 'application/json' } });
    const body = await res.json().catch(() => null);
    st.briefing = { status: res.status, body, error: res.ok || res.status === 501 ? null : (body?.message || body?.error || `HTTP ${res.status}`) };
  } catch (e) {
    st.briefing = { status: 0, error: e.message || String(e) };
  }
  renderView('briefing');
}

// ---------------- provenance health (header badge + strip) ----------------
function walkProv(obj, out, seen = new Set()) {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return;
  seen.add(obj);
  if (obj.endpoint && 'source' in obj && obj.source !== 'derived') out.set(obj.endpoint, obj);
  for (const v of Object.values(obj)) if (v && typeof v === 'object') walkProv(v, out, seen);
}
function provHealth() {
  const m = new Map();
  for (const k of ['overview', 'breadth', 'sectors']) walkProv(st.data[k], m);
  const all = [...m.values()];
  return { stale: all.filter((p) => p.stale || p.source === 'stale'), error: all.filter((p) => p.source === 'error' || p.status === 'error' && !p.stale), all };
}

function renderChrome() {
  const q = st.data.quality || st.data.overview?.quality;
  const mode = st.data.overview?.mode || st.data.provenance?.mode || st.data.quality?.mode;
  const health = provHealth();
  const badge = document.getElementById('qualityBadge');
  clear(badge);
  const score = q?.score;
  const isStale = health.stale.length > 0;
  const dotCls = isStale ? 'stale' : mode === 'fixture' ? 'fixture' : '';
  badge.append(ring(score, 24, 3),
    h('span', h('span.qb-score', score ?? '—'), h('span', { style: { color: 'var(--ink-3)', fontSize: '12px', marginLeft: '3px' } }, t('quality'))),
    h('span.qb-sep', { 'aria-hidden': 'true' }),
    h('span.qb-mode', h(`span.mode-dot${dotCls ? '.' + dotCls : ''}`, { 'aria-hidden': 'true' }), h('span.qb-mode-label', mode ? t(`mode.${mode}`) : '—')),
    ...(isStale ? [h('span.qb-stale', `· ${t('staleWarn')}`)] : []));
  badge.setAttribute('aria-label', `${t('quality')} ${score ?? '—'} / 100 · ${mode ? t(`mode.${mode}`) : ''}${isStale ? ' · ' + t('staleWarn') : ''}`);
  badge.onclick = () => selectTab('quality', true);

  const strip = document.getElementById('statusStrip');
  clear(strip);
  const errs = Object.keys(st.errors).filter((k) => !st.data[k]);
  if (errs.length) strip.append(h('div.strip-inner.error', h('span.strip-tag', t('loadFail')), h('span', errs.map((k) => SOURCES[k]).join(' · ')), h('button.btn', { type: 'button', onclick: load }, t('retry'))));
  else if (health.error.length) strip.append(h('div.strip-inner.error', h('span.strip-tag', t('errWarn')), h('span', t('errorStrip', health.error.length))));
  else if (isStale) strip.append(h('div.strip-inner.stale', h('span.strip-tag', t('staleWarn')), h('span', t('staleStrip', health.stale.length)), h('span', health.stale.map((p) => p.endpoint.replace('/public-api/', '')).join(' · '))));
  else if (mode === 'fixture') {
    const rec = health.all.map((p) => p.recordedAt || p.fetchedAt).filter(Boolean).sort();
    strip.append(h('div.strip-inner.fixture', h('span.strip-tag', t('mode.fixture')), h('span', t('fixtureStrip')), ...(rec.length ? [h('span', { style: { color: 'var(--ink-3)' } }, `${t('recordedAt')} ${fmtTime(rec[0])}`)] : [])));
  }

  const footer = document.getElementById('footer');
  clear(footer).append(
    h('span', t('footer')),
    h('span', `${t('footerMode')}: ${mode ? t(`mode.${mode}`) : '—'} · ${t('updated')} ${st.lastLoad ? fmtTime(new Date(st.lastLoad).toISOString()) : '—'}`));
}

// ---------------- tabs ----------------
function buildTabs() {
  const nav = document.getElementById('tabs');
  clear(nav);
  nav.setAttribute('aria-label', t('viewsNav'));
  TABS.forEach((id) => {
    const b = h('button.tab', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `view-${id}`, 'aria-selected': String(id === st.tab), tabindex: id === st.tab ? 0 : -1 },
      id === 'quality' ? h('span.tab-dot', { 'aria-hidden': 'true' }) : null, t(`tabs.${id}`));
    b.addEventListener('click', () => selectTab(id, true));
    nav.append(b);
  });
  nav.onkeydown = (e) => {
    const i = TABS.indexOf(st.tab);
    let n = null;
    if (e.key === 'ArrowRight') n = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') n = 0; else if (e.key === 'End') n = TABS.length - 1;
    if (n != null) { e.preventDefault(); selectTab(TABS[n], true); document.getElementById(`tab-${TABS[n]}`).focus(); }
  };
}
function selectTab(id, push) {
  if (!TABS.includes(id)) id = 'regime';
  st.tab = id;
  closePop(); hideTip();
  for (const tid of TABS) {
    const b = document.getElementById(`tab-${tid}`);
    b?.setAttribute('aria-selected', String(tid === id));
    b?.setAttribute('tabindex', tid === id ? '0' : '-1');
    document.getElementById(`view-${tid}`).hidden = tid !== id;
  }
  if (push && location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  renderView(id);
  if (id === 'briefing' && !st.briefing) loadBriefing(false);
  document.title = `${t(`tabs.${id}`)} · ${getLang() === 'en' ? 'Regime Lens' : '市场脉络 Regime Lens'}`;
}

function renderView(id) {
  const root = document.getElementById(`view-${id}`);
  if (root.hidden) { root.dataset.dirty = '1'; return; }
  root.dataset.dirty = '';
  if (id === 'briefing') return V.renderBriefing(root, st);
  if (!st.loaded) return V.skeleton(root, id);
  try { RENDER[id](root, st); }
  catch (e) { console.error(e); clear(root).append(h('div.err-card', { role: 'alert' }, h('div', h('strong', t('loadFail')), h('p', String(e.message || e))))); }
}
function renderAll() { for (const id of TABS) renderView(id); }

// re-render dirty views when shown
new MutationObserver(() => {
  for (const id of TABS) { const r = document.getElementById(`view-${id}`); if (!r.hidden && r.dataset.dirty === '1') renderView(id); }
}).observe(document.querySelector('main'), { subtree: true, attributes: true, attributeFilter: ['hidden'] });

// ---------------- language / theme / up-down ----------------
function applyStaticI18n() {
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  const lb = document.getElementById('langBtn');
  lb.textContent = getLang() === 'en' ? '中文' : 'EN';
  lb.setAttribute('aria-label', t('langToggle'));
  document.getElementById('refreshBtn').setAttribute('aria-label', t('refresh'));
  document.getElementById('refreshBtn').title = t('refresh');
  document.getElementById('themeBtn').setAttribute('aria-label', t('themeToggle'));
  document.getElementById('themeBtn').title = t('themeToggle');
}
function effectiveTheme() {
  const d = document.documentElement.dataset.theme;
  if (d === 'light' || d === 'dark') return d;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
document.getElementById('themeBtn').addEventListener('click', () => {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('rl.theme', next); } catch {}
});
document.getElementById('langBtn').addEventListener('click', () => {
  setLang(getLang() === 'en' ? 'zh' : 'en');
  applyUpDown();
  applyStaticI18n(); buildTabs(); renderChrome(); renderAll(); selectTab(st.tab, false);
});
function applyUpDown() {
  // zh: red = up (A-share convention); en: blue = up. Both CVD-safe (blue↔red diverging pair).
  let pref = null;
  try { pref = localStorage.getItem('rl.updown'); } catch {}
  document.documentElement.dataset.updown = pref || (getLang() === 'en' ? 'blue-up' : 'red-up');
}
document.getElementById('refreshBtn').addEventListener('click', () => { load(); loadBriefing(true); });
addEventListener('hashchange', () => selectTab(location.hash.slice(1), false));

// periodic refresh, paused when hidden
setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.lastLoad && Date.now() - st.lastLoad > REFRESH_MS) load(); });

// boot
applyUpDown();
applyStaticI18n();
buildTabs();
selectTab(st.tab, false);
for (const id of TABS) if (id !== st.tab) V.skeleton(document.getElementById(`view-${id}`), id);
load();
// expose for debugging / demo scripting
window.__regimeLens = { st, load, selectTab };

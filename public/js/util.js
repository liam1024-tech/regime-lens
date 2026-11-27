// DOM + formatting helpers. All data text goes through textContent (never innerHTML).
import { t, getLang } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('div.card#id', {attrs}, ...children) */
export function h(sel, attrs, ...kids) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { if (attrs != null) kids.unshift(attrs); attrs = {}; }
  const m = sel.match(/^([a-z0-9-]+)?((?:[.#][^.#]+)*)$/i);
  const el = document.createElement(m[1] || 'div');
  for (const part of (m[2] || '').match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  applyAttrs(el, attrs);
  append(el, kids);
  return el;
}
export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  applyAttrs(el, attrs, true);
  append(el, kids);
  return el;
}
function applyAttrs(el, attrs, isSvg) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') { if (isSvg) el.setAttribute('class', v); else el.className = v; }
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

// ---------- numbers ----------
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const DASH = '—';
export function fmtNum(v, d = 2) {
  if (!isNum(v)) return DASH;
  return v.toLocaleString(getLang() === 'en' ? 'en-US' : 'zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtInt(v) { return isNum(v) ? Math.round(v).toLocaleString(getLang() === 'en' ? 'en-US' : 'zh-CN') : DASH; }
export function fmtPct(v, d = 2, signed = true) {
  if (!isNum(v)) return DASH;
  const sign = signed ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '');
  return `${sign}${Math.abs(v).toFixed(d)}%`;
}
export function fmtPp(v, d = 2) {
  if (!isNum(v)) return DASH;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}pp`;
}
export function fmtSigned(v, d = 2) {
  if (!isNum(v)) return DASH;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
}
/** Chinese units: 万亿 / 亿 / 万 */
export function cnUnits(v, d = 2) {
  if (!isNum(v)) return DASH;
  const a = Math.abs(v), sg = v < 0 ? '−' : '';
  if (a >= 1e12) return `${sg}${(a / 1e12).toFixed(d)}万亿`;
  if (a >= 1e8) return `${sg}${(a / 1e8).toFixed(d)}亿`;
  if (a >= 1e4) return `${sg}${(a / 1e4).toFixed(d)}万`;
  return `${sg}${a.toFixed(d)}`;
}
/** Western compact: T / B / M / K */
export function enUnits(v, d = 2) {
  if (!isNum(v)) return DASH;
  const a = Math.abs(v), sg = v < 0 ? '−' : '';
  if (a >= 1e12) return `${sg}${(a / 1e12).toFixed(d)}T`;
  if (a >= 1e9) return `${sg}${(a / 1e9).toFixed(d)}B`;
  if (a >= 1e6) return `${sg}${(a / 1e6).toFixed(d)}M`;
  if (a >= 1e3) return `${sg}${(a / 1e3).toFixed(d)}K`;
  return `${sg}${a.toFixed(d)}`;
}
/** USD amount: primary in current locale's units, secondary in the other. */
export function usd(v, d = 2) {
  if (!isNum(v)) return { primary: DASH, secondary: '' };
  const cn = `$${cnUnits(v, d)}`, en = `$${enUnits(v, d)}`;
  return getLang() === 'en' ? { primary: en, secondary: `${cnUnits(v, d)}美元` } : { primary: cn, secondary: en };
}
export const usdText = (v, d) => usd(v, d).primary;

// ---------- time ----------
export function fmtAge(sec) {
  if (!isNum(sec)) return DASH;
  const en = getLang() === 'en';
  if (sec < 5) return t('justNow');
  const sp = en ? ' ' : '';
  let out;
  if (sec < 60) out = `${Math.round(sec)}${en ? 's' : t('sec')}`;
  else if (sec < 3600) out = `${Math.round(sec / 60)}${sp}${t('min')}`;
  else if (sec < 86400) out = `${(sec / 3600).toFixed(sec < 36000 ? 1 : 0)}${sp}${t('hr')}`;
  else out = `${(sec / 86400).toFixed(1)}${sp}${t('day')}`;
  return en ? `${out} ago` : `${out}前`;
}
export function fmtDur(sec) {
  if (!isNum(sec)) return DASH;
  const en = getLang() === 'en';
  if (sec < 60) return `${Math.round(sec)}${en ? 's' : '秒'}`;
  if (sec < 3600) return `${Math.round(sec / 60)}${en ? ' min' : '分钟'}`;
  if (sec < 86400) return `${+(sec / 3600).toFixed(1)}${en ? ' h' : '小时'}`;
  return `${+(sec / 86400).toFixed(1)}${en ? ' d' : '天'}`;
}
export function fmtTime(iso, withDate = true) {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(+d)) return String(iso);
  const opts = withDate
    ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };
  return d.toLocaleString(getLang() === 'en' ? 'en-GB' : 'zh-CN', opts);
}
export function fmtDate(iso) {
  if (!iso) return DASH;
  const d = new Date(iso);
  return d.toLocaleDateString(getLang() === 'en' ? 'en-US' : 'zh-CN', { month: 'short', day: 'numeric' });
}
export function ageOf(iso, now = Date.now()) { return iso ? Math.max(0, (now - new Date(iso).getTime()) / 1000) : null; }

// ---------- ui atoms ----------
export function deltaEl(v, { unit = 'pct', d = 2, vs } = {}) {
  if (!isNum(v)) return h('span.delta.flat', h('span.tri'), vs ? h('span.vs', t('noCompare')) : DASH);
  const dir = v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
  const txt = unit === 'pp' ? fmtPp(v, d) : unit === 'raw' ? fmtSigned(v, d) : fmtPct(v, d);
  return h(`span.delta.${dir}`, h('span.tri', { 'aria-hidden': 'true' }), h('span', txt), vs ? h('span.vs', vs) : null);
}
export const ICONS = {
  info: () => s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    s('circle', { cx: 8, cy: 8, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4 }),
    s('path', { d: 'M8 7.2v4', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round' }),
    s('circle', { cx: 8, cy: 4.9, r: 1, fill: 'currentColor' })),
  ok: () => s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    s('circle', { cx: 8, cy: 8, r: 7, fill: 'var(--good)' }),
    s('path', { d: 'M4.8 8.2l2.1 2.1 4.3-4.5', fill: 'none', stroke: '#fff', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })),
  warn: () => s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    s('path', { d: 'M8 1.5 15 14H1z', fill: 'var(--warning)', 'stroke-linejoin': 'round' }),
    s('path', { d: 'M8 6v3.6', stroke: '#0b0b0b', 'stroke-width': 1.7, 'stroke-linecap': 'round' }),
    s('circle', { cx: 8, cy: 11.8, r: 1, fill: '#0b0b0b' })),
  fail: () => s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    s('rect', { x: 1, y: 1, width: 14, height: 14, rx: 3.5, fill: 'var(--critical)' }),
    s('path', { d: 'M5.4 5.4l5.2 5.2M10.6 5.4l-5.2 5.2', stroke: '#fff', 'stroke-width': 1.8, 'stroke-linecap': 'round' })),
};
export function sevEl(sev) {
  const k = sev === 'fail' ? 'fail' : sev === 'warn' ? 'warn' : 'ok';
  return h(`span.sev.sev-${k}`, ICONS[k](), t(`sevLabels.${k}`));
}
export function srcChip(source) {
  const k = source || 'error';
  return h(`span.src.src-${k}`, t(`src.${k}`) === `src.${k}` ? k : t(`src.${k}`));
}

let toastTimer;
export function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export { isNum };

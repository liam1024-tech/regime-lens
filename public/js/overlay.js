// Tooltip (hover/focus layer for charts) and the provenance popover (ⓘ on every number).
import { h, clear, fmtTime, fmtAge, fmtDur, srcChip, ICONS, ageOf } from './util.js';
import { t } from './i18n.js';

// ---------------- tooltip ----------------
const tip = () => document.getElementById('tooltip');
/**
 * showTip(anchor: {x,y} client coords | Element, content: {title, rows:[{key,color,label,value}], note})
 */
export function showTip(anchor, content) {
  const el = tip();
  clear(el);
  if (content.title) el.append(h('div.tt-title', content.title));
  for (const r of content.rows || []) {
    el.append(h('div.tt-row',
      h('span.k', r.color ? h('span.tt-key', { style: { background: r.color } }) : null, r.label),
      h('span.v', r.value)));
  }
  if (content.note) el.append(h('div.tt-note', content.note));
  el.hidden = false;
  let x, y;
  if (anchor instanceof Element) { const b = anchor.getBoundingClientRect(); x = b.left + b.width / 2; y = b.top; }
  else ({ x, y } = anchor);
  const w = el.offsetWidth, hgt = el.offsetHeight, pad = 12;
  let left = x + 14, top = y - hgt - 12;
  if (left + w > innerWidth - pad) left = x - w - 14;
  if (left < pad) left = pad;
  if (top < pad) top = y + 18;
  if (top + hgt > innerHeight - pad) top = innerHeight - hgt - pad;
  el.style.left = `${left}px`; el.style.top = `${top}px`;
}
export function hideTip() { tip().hidden = true; }

// ---------------- provenance popover ----------------
let openBtn = null;
const pop = () => document.getElementById('popover');

/**
 * infoBtn(title, prov, opts) → <button ⓘ>. prov: Provenance | DerivedProvenance | null.
 * opts.note: extra explanatory text; opts.extra: [[label, value]] rows; opts.check: QualityCheck
 */
export function infoBtn(title, prov, opts = {}) {
  const source = prov?.stale ? 'stale' : (prov?.source || 'error');
  const btn = h('button.info-btn', {
    type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    'aria-label': `${t('provOf')}: ${title}`, title: `${t('provOf')} · ${t(`src.${source}`)}`,
  }, ICONS.info(), h(`span.src-pip.pip-${source}`, { 'aria-hidden': 'true' }));
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openBtn === btn) return closePop();
    openPop(btn, title, prov, opts);
  });
  return btn;
}

function row(label, value) { return [h('dt', label), h('dd', value)]; }

function ageBar(ageSec, ttlSec) {
  if (ageSec == null || !ttlSec) return null;
  const pct = Math.min(100, (ageSec / ttlSec) * 100);
  return h('div', { title: `${Math.round(ageSec)}s / TTL ${ttlSec}s` },
    h(`div.age-bar${ageSec > ttlSec ? '.over' : ''}`, { role: 'img', 'aria-label': `${t('age')} ${fmtDur(ageSec)} / ${t('ttl')} ${fmtDur(ttlSec)}` }, h('span', { style: { width: `${pct}%` } })),
    h('div.pop-sub', `${fmtDur(ageSec)} / ${t('ttl')} ${fmtDur(ttlSec)}${ageSec > ttlSec ? ' · ' + t('src.stale') : ''}`));
}

function upstreamBlock(p) {
  const kv = h('dl.kv');
  const age = p.ageSec ?? ageOf(p.fetchedAt);
  kv.append(
    ...row(t('source'), h('span', srcChip(p.stale ? 'stale' : p.source), p.stale && p.source !== 'stale' ? [' ', srcChip(p.source)] : null)),
    ...row(t('cmcTs'), p.cmcTimestamp ? `${fmtTime(p.cmcTimestamp)} · ${fmtAge(ageOf(p.cmcTimestamp))}` : t('none')),
    ...row(t('fetched'), p.fetchedAt ? `${fmtTime(p.fetchedAt)} · ${fmtAge(age)}` : t('none')),
  );
  if (p.recordedAt) kv.append(...row(t('recordedAt'), fmtTime(p.recordedAt)));
  if (p.cadenceSec) kv.append(...row(t('cadence'), fmtDur(p.cadenceSec)));
  if (p.creditCount != null) kv.append(...row(t('credits'), String(p.creditCount)));
  if (p.attempts != null) kv.append(...row(t('attempts'), String(p.attempts)));
  if (p.keyed != null) kv.append(...row(t('keyed'), p.keyed ? t('yes') : t('no')));
  if (p.staleReason) kv.append(...row(t('staleReason'), t(`staleReasons.${p.staleReason}`)));
  if (p.error) kv.append(...row(t('error'), [p.error.kind, p.error.httpStatus, p.error.errorCode, p.error.message].filter(Boolean).join(' · ')));
  return [
    p.endpoint ? h('div', h('div.pop-sub', t('endpoint')), h('code.endpoint', p.endpoint)) : null,
    ageBar(age, p.ttlSec),
    h('div', { style: { marginTop: '8px' } }, kv),
  ];
}

function buildPop(title, prov, opts) {
  const root = pop();
  clear(root);
  const closeB = h('button.pop-close', { type: 'button', 'aria-label': t('close'), onclick: () => closePop(true) }, '×');
  root.setAttribute('aria-label', `${t('provOf')}: ${title}`);
  root.append(h('div.pop-head',
    h('div', h('div.eyebrow', t('provOf')), h('div.pop-title', title)),
    closeB));
  if (!prov) {
    root.append(h('div.pop-note', t('src.error')));
  } else if (prov.derived || prov.source === 'derived') {
    root.append(h('div.pop-note', t('derivedNote')));
    const kv = h('dl.kv', { style: { marginTop: '10px' } });
    kv.append(...row(t('source'), h('span', srcChip('derived'), prov.stale ? [' ', srcChip('stale')] : null)));
    if (prov.method) kv.append(...row(t('method'), h('code', prov.method)));
    if (prov.cmcTimestamp) kv.append(...row(t('oldestInput'), `${fmtTime(prov.cmcTimestamp)} · ${fmtAge(ageOf(prov.cmcTimestamp))}`));
    root.append(kv);
    if (prov.inputs?.length) {
      root.append(h('div.pop-section', h('h4', t('inputs')),
        h('ul.input-list', prov.inputs.map((i) => (typeof i === 'string' ? { endpoint: i } : i)).map((i) => h('li',
          h('code.endpoint', i.endpoint || i.key || '—'),
          h('div.row', h('span', i.source ? srcChip(i.stale ? 'stale' : i.source) : null),
            h('span', i.cmcTimestamp ? `${t('cmcTs')} ${fmtTime(i.cmcTimestamp)}` : ''),
            h('span', i.ageSec != null ? fmtAge(i.ageSec) : '')))))));
    }
  } else {
    root.append(...upstreamBlock(prov));
  }
  if (opts.extra?.length) {
    const kv = h('dl.kv');
    for (const [k, v] of opts.extra) kv.append(...row(k, v));
    root.append(h('div.pop-section', kv));
  }
  if (opts.note) root.append(h('div.pop-section', h('div.pop-note', opts.note)));
  return closeB;
}

function place(btn) {
  const el = pop();
  const b = btn.getBoundingClientRect();
  const w = el.offsetWidth, hh = el.offsetHeight, pad = 12;
  let left = Math.min(Math.max(pad, b.left + b.width / 2 - 40), innerWidth - w - pad);
  let top = b.bottom + 8;
  if (top + hh > innerHeight - pad) top = Math.max(pad, b.top - hh - 8);
  el.style.left = `${left}px`; el.style.top = `${top}px`;
}

function openPop(btn, title, prov, opts) {
  closePop();
  const closeB = buildPop(title, prov, opts);
  const el = pop();
  el.hidden = false;
  place(btn);
  btn.setAttribute('aria-expanded', 'true');
  openBtn = btn;
  closeB.focus({ preventScroll: true });
}
export function closePop(restoreFocus = false) {
  if (!openBtn) return;
  pop().hidden = true;
  openBtn.setAttribute('aria-expanded', 'false');
  if (restoreFocus) openBtn.focus();
  openBtn = null;
}

document.addEventListener('click', (e) => { if (openBtn && !pop().contains(e.target)) closePop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (openBtn) closePop(true); hideTip(); } });
addEventListener('scroll', () => { if (openBtn) place(openBtn); hideTip(); }, { passive: true });
addEventListener('resize', () => { if (openBtn) place(openBtn); });

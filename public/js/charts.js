// Hand-rolled SVG charts. Thin marks, hairline grid, hover + keyboard tooltips, table twins elsewhere.
import { h, s, clear, clamp, isNum, fmtDate, fmtPct, fmtDur } from './util.js';
import { showTip, hideTip } from './overlay.js';

const css = (name) => `var(--${name})`;

// ---------- responsive mounting ----------
const mounts = new Map();
const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
  for (const e of entries) {
    const m = mounts.get(e.target);
    if (!m) continue;
    const w = Math.round(e.contentRect.width);
    if (w > 0 && Math.abs(w - m.w) > 2) { m.w = w; m.draw(); }
  }
}) : null;
/** mount(container, (width) => SVGElement|Node). Re-renders on width change. */
export function mount(container, render) {
  const draw = () => {
    const w = container.clientWidth || 600;
    const node = render(w);
    clear(container).append(node);
  };
  const m = { w: container.clientWidth, draw };
  mounts.set(container, m);
  ro?.observe(container);
  draw();
  return m;
}

// ---------- scales ----------
export const linear = (d0, d1, r0, r1) => {
  const f = (v) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
  f.invert = (p) => d0 + ((p - r0) / (r1 - r0 || 1)) * (d1 - d0);
  return f;
};
export function niceTicks(min, max, count = 5) {
  if (!(max > min)) return [min];
  const span = max - min, step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || mag * 10;
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
const svgRoot = (w, hh, label) => s('svg', { viewBox: `0 0 ${w} ${hh}`, width: w, height: hh, role: 'img', 'aria-label': label });

// =====================================================================
// Line chart with crosshair. series: [{name, color, points:[{t: ms, v}], area?}]
// =====================================================================
export function lineChart(w, { series, height = 180, yFmt = (v) => v, yDomain, label = '', bands = [], refLines = [], xTicks = 4, padL = 34, compact = false, tipNote }) {
  const padR = 12, padT = 10, padB = compact ? 6 : 24;
  const W = Math.max(w, 160), H = height;
  const all = series.flatMap((s) => s.points);
  const svg = svgRoot(W, H, label);
  if (!all.length) return svg;
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  let [y0, y1] = yDomain || [Math.min(...all.map((p) => p.v)), Math.max(...all.map((p) => p.v))];
  if (!yDomain) { const pad = (y1 - y0) * 0.12 || Math.abs(y1) * 0.02 || 1; y0 -= pad; y1 += pad; }
  const x = linear(t0, t1, padL, W - padR), y = linear(y0, y1, H - padB, padT);

  for (const b of bands) {
    svg.append(s('rect', { x: padL, width: W - padL - padR, y: y(Math.min(b.to, y1)), height: Math.max(0, y(Math.max(b.from, y0)) - y(Math.min(b.to, y1))), fill: b.color, opacity: b.opacity ?? 1 }));
    if (b.label && !compact) svg.append(s('text', { x: W - padR - 4, y: y(Math.min(b.to, y1)) + 12, 'text-anchor': 'end', 'font-size': 10.5 }, b.label));
  }
  if (!compact) {
    const g = s('g', { class: 'grid' });
    for (const tv of niceTicks(y0, y1, 4)) {
      g.append(s('line', { x1: padL, x2: W - padR, y1: y(tv), y2: y(tv) }));
      svg.append(s('text', { x: padL - 6, y: y(tv) + 4, 'text-anchor': 'end', class: 'tick' }, yFmt(tv)));
    }
    svg.prepend(g);
    const n = Math.min(xTicks, all.length);
    for (let i = 0; i < n; i++) {
      const tv = t0 + ((t1 - t0) * i) / Math.max(1, n - 1);
      svg.append(s('text', { x: x(tv), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle', class: 'tick' }, fmtDate(tv)));
    }
  }
  for (const r of refLines) {
    svg.append(s('line', { x1: padL, x2: W - padR, y1: y(r.v), y2: y(r.v), stroke: css('axis'), 'stroke-width': 1 }));
  }
  for (const se of series) {
    const pts = se.points;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    if (se.area) svg.append(s('path', { d: `${d}L${x(pts.at(-1).t)},${H - padB}L${x(pts[0].t)},${H - padB}Z`, fill: se.color, opacity: 0.1 }));
    svg.append(s('path', { d, fill: 'none', stroke: se.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const last = pts.at(-1);
    svg.append(s('circle', { cx: x(last.t), cy: y(last.v), r: 4, fill: se.color, class: 'dot-ring' }));
  }
  // crosshair layer
  const ch = s('line', { class: 'crosshair', y1: padT, y2: H - padB, visibility: 'hidden' });
  const hov = s('g', { 'pointer-events': 'none' });
  svg.append(ch, hov);
  const times = [...new Set(all.map((p) => p.t))].sort((a, b) => a - b);
  let idx = -1;
  const showAt = (i, evPos) => {
    idx = clamp(i, 0, times.length - 1);
    const tv = times[idx];
    ch.setAttribute('x1', x(tv)); ch.setAttribute('x2', x(tv)); ch.setAttribute('visibility', 'visible');
    clear(hov);
    const rows = [];
    for (const se of series) {
      const p = se.points.find((q) => q.t === tv);
      if (!p) continue;
      hov.append(s('circle', { cx: x(tv), cy: y(p.v), r: 4.5, fill: se.color, class: 'dot-ring' }));
      rows.push({ color: se.color, label: se.name, value: yFmt(p.v, true) });
    }
    const rect = svg.getBoundingClientRect();
    const sx = rect.width / W;
    showTip(evPos || { x: rect.left + x(tv) * sx, y: rect.top + padT * sx + 10 }, { title: fmtDate(tv), rows, note: tipNote?.(tv, series) });
  };
  const hit = s('rect', { x: padL, y: 0, width: W - padL - padR, height: H, class: 'hit' });
  hit.addEventListener('pointermove', (e) => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const tv = x.invert(px);
    let best = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - tv) < Math.abs(times[best] - tv)) best = i;
    showAt(best, { x: e.clientX, y: e.clientY });
  });
  const leave = () => { ch.setAttribute('visibility', 'hidden'); clear(hov); hideTip(); };
  hit.addEventListener('pointerleave', leave);
  svg.append(hit);
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('class', 'focusable');
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); showAt(idx < 0 ? times.length - 1 : idx + (e.key === 'ArrowRight' ? 1 : -1)); }
    if (e.key === 'Home') showAt(0); if (e.key === 'End') showAt(times.length - 1);
  });
  svg.addEventListener('focus', () => showAt(times.length - 1));
  svg.addEventListener('blur', leave);
  return svg;
}

// =====================================================================
// Regime score scale: -1..1 track with zones and a marker.
// =====================================================================
export function scoreScale(w, { score, threshold = 0.2, labels, label }) {
  const W = Math.max(w, 220), H = 64, pad = 8, ty = 22, th = 10;
  const x = linear(-1, 1, pad, W - pad);
  const svg = svgRoot(W, H, label);
  const zones = [
    { a: -1, b: -threshold, fill: css('down'), op: 0.85, l: labels.risk_off },
    { a: -threshold, b: threshold, fill: css('div-mid'), op: 1, l: labels.neutral },
    { a: threshold, b: 1, fill: css('up'), op: 0.85, l: labels.risk_on },
  ];
  zones.forEach((z, i) => {
    const x0 = x(z.a) + (i ? 1 : 0), x1 = x(z.b) - (i < 2 ? 1 : 0);
    svg.append(s('rect', { x: x0, y: ty, width: x1 - x0, height: th, rx: i === 1 ? 0 : 0, fill: z.fill, opacity: z.op }));
    svg.append(s('text', { x: (x(z.a) + x(z.b)) / 2, y: ty + th + 18, 'text-anchor': 'middle', class: 't-ink2', 'font-size': 12 }, z.l));
  });
  // soften ends
  svg.append(s('rect', { x: pad, y: ty, width: W - 2 * pad, height: th, rx: 5, fill: 'none', stroke: css('surface'), 'stroke-width': 0 }));
  for (const v of [-1, -threshold, 0, threshold, 1]) {
    svg.append(s('text', { x: x(v), y: ty - 7, 'text-anchor': v === -1 ? 'start' : v === 1 ? 'end' : 'middle', class: 'tick', 'font-size': 10.5 }, v === 0 ? '0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(v % 1 ? 1 : 0)));
  }
  if (isNum(score)) {
    const mx = x(clamp(score, -1, 1));
    svg.append(s('line', { x1: mx, x2: mx, y1: ty - 4, y2: ty + th + 4, stroke: css('ink'), 'stroke-width': 2.5, 'stroke-linecap': 'round' }));
    svg.append(s('circle', { cx: mx, cy: ty + th / 2, r: 6, fill: css('ink'), class: 'dot-ring' }));
  }
  return svg;
}

// =====================================================================
// Diverging horizontal bars (contributions). rows: [{label, sub, value, tip}]
// =====================================================================
export function divergingBars(w, { rows, domain, fmt, label, rowH = 46, labelW = 132 }) {
  const W = Math.max(w, 280), padR = 56, H = rows.length * rowH + 22;
  const m = domain || Math.max(...rows.map((r) => Math.abs(r.value || 0)), 0.01) * 1.1;
  const x = linear(-m, m, labelW, W - padR);
  const svg = svgRoot(W, H, label);
  const g = s('g', { class: 'grid' });
  for (const tv of niceTicks(-m, m, 4)) {
    g.append(s('line', { x1: x(tv), x2: x(tv), y1: 4, y2: H - 18 }));
    svg.append(s('text', { x: x(tv), y: H - 4, 'text-anchor': 'middle', class: 'tick', 'font-size': 10.5 }, fmt(tv)));
  }
  svg.append(g);
  svg.append(s('line', { x1: x(0), x2: x(0), y1: 2, y2: H - 18, class: 'axis-line' }));
  rows.forEach((r, i) => {
    const cy = i * rowH + rowH / 2 + 2;
    svg.append(s('text', { x: 0, y: cy - 2, class: 't-ink', 'font-size': 13, 'font-weight': 600 }, r.label));
    if (r.sub && W >= 480) svg.append(s('text', { x: 0, y: cy + 14, 'font-size': 11 }, r.sub));
    const v = r.value ?? 0;
    const x0 = x(0), x1 = x(v), bh = 14;
    const left = Math.min(x0, x1), width = Math.max(Math.abs(x1 - x0), 1.5);
    // 4px rounded data end, square at baseline
    const rr = Math.min(4, width / 2);
    const d = v >= 0
      ? `M${left},${cy - bh / 2}h${width - rr}a${rr},${rr} 0 0 1 ${rr},${rr}v${bh - 2 * rr}a${rr},${rr} 0 0 1 -${rr},${rr}h-${width - rr}z`
      : `M${left + width},${cy - bh / 2}h-${width - rr}a${rr},${rr} 0 0 0 -${rr},${rr}v${bh - 2 * rr}a${rr},${rr} 0 0 0 ${rr},${rr}h${width - rr}z`;
    const bar = s('path', { d, fill: v >= 0 ? css('up') : css('down') });
    svg.append(bar);
    svg.append(s('text', { x: v >= 0 ? x1 + 6 : x1 - 6, y: cy + 4, 'text-anchor': v >= 0 ? 'start' : 'end', class: 't-strong tick', 'font-size': 12 }, fmt(v)));
    const hit = s('rect', { x: labelW, y: cy - rowH / 2 + 2, width: W - labelW, height: rowH - 4, class: 'hit focusable', tabindex: 0, 'aria-label': `${r.label} ${fmt(v)}` });
    const show = (pos) => { bar.setAttribute('opacity', 0.8); showTip(pos || hit, r.tip); };
    hit.addEventListener('pointermove', (e) => show({ x: e.clientX, y: e.clientY }));
    hit.addEventListener('focus', () => show());
    const off = () => { bar.removeAttribute('opacity'); hideTip(); };
    hit.addEventListener('pointerleave', off); hit.addEventListener('blur', off);
    svg.append(hit);
  });
  return svg;
}

// =====================================================================
// F&G semicircle gauge with 5 bands.
// =====================================================================
export function gauge(w, { value, bands, label }) {
  const W = Math.min(Math.max(w, 200), 340), H = W * 0.58;
  const cx = W / 2, cy = H - 8, R = W / 2 - 14, th = 16;
  const svg = svgRoot(W, H, label);
  const ang = (v) => Math.PI * (1 - v / 100);
  const arc = (v0, v1, r) => {
    const a0 = ang(v0), a1 = ang(v1);
    return `M${cx + r * Math.cos(a0)},${cy - r * Math.sin(a0)}A${r},${r} 0 0 1 ${cx + r * Math.cos(a1)},${cy - r * Math.sin(a1)}`;
  };
  const cuts = [0, 25, 45, 55, 75, 100];
  const fills = [css('down'), css('down-soft'), css('div-mid'), css('up-soft'), css('up')];
  for (let i = 0; i < 5; i++) {
    const active = isNum(value) && value >= cuts[i] && (value < cuts[i + 1] || (i === 4 && value <= 100));
    svg.append(s('path', { d: arc(cuts[i] + 0.7, cuts[i + 1] - 0.7, R - th / 2), stroke: fills[i], 'stroke-width': active ? th + 4 : th, fill: 'none', opacity: active ? 1 : 0.55 },
      s('title', {}, `${bands[i]} ${cuts[i]}–${cuts[i + 1]}`)));
  }
  for (const v of [0, 25, 50, 75, 100]) {
    const a = ang(v), r = R + 2;
    svg.append(s('text', { x: cx + (r + 4) * Math.cos(a), y: cy - (r + 4) * Math.sin(a) + (v === 0 || v === 100 ? 14 : 0), 'text-anchor': v < 50 ? 'end' : v > 50 ? 'start' : 'middle', class: 'tick', 'font-size': 10 }, String(v)));
  }
  if (isNum(value)) {
    const a = ang(clamp(value, 0, 100));
    const r1 = R - th - 6;
    svg.append(s('line', { x1: cx, y1: cy, x2: cx + r1 * Math.cos(a), y2: cy - r1 * Math.sin(a), stroke: css('ink'), 'stroke-width': 2.5, 'stroke-linecap': 'round' }));
    svg.append(s('circle', { cx: cx + (R - th / 2) * Math.cos(a), cy: cy - (R - th / 2) * Math.sin(a), r: 6, fill: css('ink'), class: 'dot-ring' }));
    svg.append(s('circle', { cx, cy, r: 5, fill: css('ink') }));
  }
  return svg;
}

// =====================================================================
// 0..100 scale with zones and several markers (altseason official vs derived).
// markers: [{label, value, color, derived, range:[lo,hi]}]
// =====================================================================
export function zoneScale(w, { markers, zones, label }) {
  const W = Math.max(w, 240), padL = 8, padR = 8, rowH = 38, top = 22;
  const H = top + markers.length * rowH + 4;
  const x = linear(0, 100, padL, W - padR);
  const svg = svgRoot(W, H, label);
  const cuts = [0, 25, 75, 100];
  zones.forEach((z, i) => {
    svg.append(s('rect', { x: x(cuts[i]) + (i ? 1 : 0), y: top - 4, width: x(cuts[i + 1]) - x(cuts[i]) - (i ? 1 : 0) - (i < 2 ? 1 : 0), height: H - top, fill: i === 1 ? 'transparent' : css('surface-2') }));
    svg.append(s('text', { x: (x(cuts[i]) + x(cuts[i + 1])) / 2, y: 12, 'text-anchor': 'middle', 'font-size': 11 }, z));
  });
  for (const v of [25, 75]) svg.append(s('line', { x1: x(v), x2: x(v), y1: top - 4, y2: H, class: 'axis-line' }));
  markers.forEach((m, i) => {
    const cy = top + i * rowH + rowH / 2;
    svg.append(s('rect', { x: x(0), y: cy - 3, width: x(100) - x(0), height: 6, rx: 3, fill: css('surface-3') }));
    if (m.range) svg.append(s('rect', { x: x(m.range[0]), y: cy - 3, width: x(m.range[1]) - x(m.range[0]), height: 6, rx: 3, fill: css('axis') }));
    if (!isNum(m.value)) return;
    svg.append(s('rect', { x: x(0), y: cy - 3, width: x(m.value) - x(0), height: 6, rx: 3, fill: m.color, opacity: m.derived ? 0.55 : 1 }));
    if (m.derived) {
      svg.append(s('circle', { cx: x(m.value), cy, r: 7, fill: css('surface'), stroke: m.color, 'stroke-width': 2.5, 'stroke-dasharray': '3 2.2' }));
    } else {
      svg.append(s('circle', { cx: x(m.value), cy, r: 7, fill: m.color, class: 'dot-ring' }));
    }
  });
  return svg;
}

// =====================================================================
// Segmented bar (one whole). parts: [{label, value, color}]
// =====================================================================
export function segmentedBar(parts, { height = 14, fmt = (v) => `${v.toFixed(1)}%`, label }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const bar = h('div', { role: 'img', 'aria-label': label, style: { display: 'flex', gap: '2px', height: `${height}px`, borderRadius: '4px', overflow: 'hidden' } });
  for (const p of parts) {
    const seg = h('div', { tabindex: 0, 'aria-label': `${p.label} ${fmt(p.value)}`, style: { flex: `${p.value / total} 0 0`, background: p.color, minWidth: '2px', cursor: 'default' } });
    const show = (pos) => showTip(pos || seg, { rows: [{ color: p.color, label: p.label, value: fmt(p.value) }] });
    seg.addEventListener('pointermove', (e) => show({ x: e.clientX, y: e.clientY }));
    seg.addEventListener('focus', () => show());
    seg.addEventListener('pointerleave', hideTip); seg.addEventListener('blur', hideTip);
    bar.append(seg);
  }
  const legend = h('div.chart-legend', { style: { marginTop: '8px' } }, parts.map((p) => h('span.key', h('span.sw', { style: { background: p.color } }), `${p.label} ${fmt(p.value)}`)));
  return h('div', bar, legend);
}

// =====================================================================
// Split bars (advancers vs decliners) per window, with 50% midline.
// rows: [{label, up, down, pct}]
// =====================================================================
export function splitBars(w, { rows, label, upLabel, downLabel }) {
  const W = Math.max(w, 260), labelW = 44, padR = 4, rowH = 44, top = 6;
  const H = top + rows.length * rowH + 14;
  const x = linear(0, 100, labelW, W - padR);
  const svg = svgRoot(W, H, label);
  rows.forEach((r, i) => {
    const cy = top + i * rowH + 16, bh = 18;
    const total = (r.up || 0) + (r.down || 0) || 1;
    const p = (r.up / total) * 100;
    svg.append(s('text', { x: 0, y: cy + 5, class: 't-ink', 'font-size': 13, 'font-weight': 600 }, r.label));
    const upW = x(p) - x(0) - 1, dnW = x(100) - x(p) - 1;
    const up = s('rect', { x: x(0), y: cy - bh / 2, width: Math.max(0, upW), height: bh, rx: 4, fill: css('up') });
    const dn = s('rect', { x: x(p) + 1, y: cy - bh / 2, width: Math.max(0, dnW), height: bh, rx: 4, fill: css('down') });
    svg.append(up, dn);
    // value labels inside if fits
    const inUp = `${r.pct.toFixed(1)}%`;
    if (upW > 58) svg.append(s('text', { x: x(0) + 8, y: cy + 4.5, fill: '#fff', style: 'fill:#fff', 'font-size': 12, 'font-weight': 650, class: 'tick' }, inUp));
    else svg.append(s('text', { x: x(p) + 6, y: cy + 4.5, style: 'fill:#fff', 'font-size': 12, 'font-weight': 650 }, inUp));
    svg.append(s('text', { x: x(0), y: cy + bh / 2 + 13, 'font-size': 11 }, `${upLabel} ${r.up}`));
    svg.append(s('text', { x: x(100), y: cy + bh / 2 + 13, 'text-anchor': 'end', 'font-size': 11 }, `${downLabel} ${r.down}`));
    const hit = s('rect', { x: labelW, y: cy - rowH / 2 + 4, width: W - labelW, height: rowH - 4, class: 'hit focusable', tabindex: 0, 'aria-label': `${r.label} ${upLabel} ${r.up} ${downLabel} ${r.down}` });
    const show = (pos) => showTip(pos || hit, { title: r.label, rows: [{ color: css('up'), label: upLabel, value: `${r.up} · ${p.toFixed(1)}%` }, { color: css('down'), label: downLabel, value: `${r.down} · ${(100 - p).toFixed(1)}%` }], note: r.note });
    hit.addEventListener('pointermove', (e) => show({ x: e.clientX, y: e.clientY }));
    hit.addEventListener('focus', () => show());
    hit.addEventListener('pointerleave', hideTip); hit.addEventListener('blur', hideTip);
    svg.append(hit);
  });
  svg.append(s('line', { x1: x(50), x2: x(50), y1: 0, y2: H - 12, stroke: css('ink-3'), 'stroke-width': 1 }));
  svg.append(s('text', { x: x(50), y: H - 1, 'text-anchor': 'middle', 'font-size': 10.5 }, '50%'));
  return svg;
}

// =====================================================================
// Dot plot: rows (windows) × keys on a shared % axis. Dumbbell between two keys.
// rows: [{label, values:{key:v}}], keys: [{id,label,color,shape}]
// =====================================================================
export function dotPlot(w, { rows, keys, dumbbell, label, fmt = (v) => fmtPct(v, 1) }) {
  const W = Math.max(w, 280), labelW = 44, padR = 16, rowH = 56, top = 8;
  const H = top + rows.length * rowH + 22;
  const vals = rows.flatMap((r) => keys.map((k) => r.values[k.id]).filter(isNum));
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const x = linear(lo, hi, labelW + 8, W - padR);
  const svg = svgRoot(W, H, label);
  const g = s('g', { class: 'grid' });
  for (const tv of niceTicks(lo, hi, 6)) {
    g.append(s('line', { x1: x(tv), x2: x(tv), y1: top, y2: H - 20 }));
    svg.append(s('text', { x: x(tv), y: H - 5, 'text-anchor': 'middle', class: 'tick', 'font-size': 10.5 }, fmtPct(tv, Math.abs(tv) < 10 && tv % 1 ? 1 : 0)));
  }
  svg.append(g);
  svg.append(s('line', { x1: x(0), x2: x(0), y1: top, y2: H - 20, stroke: css('ink-3'), 'stroke-width': 1 }));
  rows.forEach((r, i) => {
    const cy = top + i * rowH + rowH / 2;
    svg.append(s('text', { x: 0, y: cy + 4, class: 't-ink', 'font-size': 13, 'font-weight': 600 }, r.label));
    if (i) svg.append(s('line', { x1: labelW, x2: W - padR, y1: cy - rowH / 2, y2: cy - rowH / 2, stroke: css('grid') }));
    if (dumbbell) {
      const a = r.values[dumbbell[0]], b = r.values[dumbbell[1]];
      if (isNum(a) && isNum(b)) {
        svg.append(s('line', { x1: x(a), x2: x(b), y1: cy, y2: cy, stroke: css('ink-3'), 'stroke-width': 2, 'stroke-linecap': 'round' }));
        if (r.gapLabel) svg.append(s('text', { x: (x(a) + x(b)) / 2, y: cy - 10, 'text-anchor': 'middle', class: 't-ink2 tick', 'font-size': 11, 'font-weight': 600 }, r.gapLabel));
      }
    }
    for (const k of keys) {
      const v = r.values[k.id];
      if (!isNum(v)) continue;
      const cx = x(v);
      let mark;
      if (k.shape === 'diamond') mark = s('path', { d: `M${cx},${cy - 6.5}l6.5,6.5l-6.5,6.5l-6.5,-6.5z`, fill: k.color, class: 'dot-ring' });
      else if (k.shape === 'ring') mark = s('circle', { cx, cy, r: 5.5, fill: css('surface'), stroke: k.color, 'stroke-width': 2.5 });
      else if (k.shape === 'tick') mark = s('rect', { x: cx - 2, y: cy - 9, width: 4, height: 18, rx: 2, fill: k.color, class: 'dot-ring' });
      else mark = s('circle', { cx, cy, r: 6, fill: k.color, class: 'dot-ring' });
      svg.append(mark);
    }
    const hit = s('rect', { x: labelW, y: cy - rowH / 2, width: W - labelW, height: rowH, class: 'hit focusable', tabindex: 0, 'aria-label': `${r.label}: ${keys.map((k) => `${k.label} ${fmt(r.values[k.id])}`).join(', ')}` });
    const show = (pos) => showTip(pos || hit, { title: r.label, rows: keys.map((k) => ({ color: k.color, label: k.label, value: fmt(r.values[k.id]) })), note: r.note });
    hit.addEventListener('pointermove', (e) => show({ x: e.clientX, y: e.clientY }));
    hit.addEventListener('focus', () => show());
    hit.addEventListener('pointerleave', hideTip); hit.addEventListener('blur', hideTip);
    svg.append(hit);
  });
  return svg;
}

// =====================================================================
// Two-point divergence axis: sentiment vs breadth on -1..1, gap bracket.
// =====================================================================
export function divergenceAxis(w, { a, b, aLabel, bLabel, gapLabel, threshold, label }) {
  const W = Math.max(w, 260), pad = 14, H = 96, cy = 50;
  const x = linear(-1, 1, pad, W - pad);
  const svg = svgRoot(W, H, label);
  svg.append(s('rect', { x: x(-1), y: cy - 3, width: x(1) - x(-1), height: 6, rx: 3, fill: css('surface-3') }));
  for (const v of [-1, -0.5, 0, 0.5, 1]) {
    svg.append(s('line', { x1: x(v), x2: x(v), y1: cy - 7, y2: cy + 7, stroke: css('axis') }));
    svg.append(s('text', { x: x(v), y: H - 4, 'text-anchor': 'middle', class: 'tick', 'font-size': 10.5 }, v === 0 ? '0' : (v > 0 ? '+' : '−') + Math.abs(v)));
  }
  if (isNum(a) && isNum(b)) {
    const xa = x(clamp(a, -1, 1)), xb = x(clamp(b, -1, 1));
    const big = Math.abs(a - b) >= (threshold ?? 0.5);
    svg.append(s('line', { x1: xa, x2: xb, y1: cy, y2: cy, stroke: big ? css('ink') : css('ink-3'), 'stroke-width': 3, 'stroke-linecap': 'round' }));
    svg.append(s('path', { d: `M${xa},${cy - 14}V${cy - 20}H${xb}V${cy - 14}`, fill: 'none', stroke: css('ink-3'), 'stroke-width': 1 }));
    svg.append(s('text', { x: (xa + xb) / 2, y: cy - 25, 'text-anchor': 'middle', class: 't-strong', 'font-size': 12 }, gapLabel));
    svg.append(s('circle', { cx: xa, cy, r: 8, fill: css('s2'), class: 'dot-ring' }));
    svg.append(s('rect', { x: xb - 7.5, y: cy - 7.5, width: 15, height: 15, rx: 3, fill: css('s1'), class: 'dot-ring' }));
    const la = s('text', { x: xa, y: cy + 24, 'text-anchor': xa < xb ? 'end' : 'start', class: 't-ink2', 'font-size': 11.5 }, aLabel);
    const lb = s('text', { x: xb, y: cy + 24, 'text-anchor': xa < xb ? 'start' : 'end', class: 't-ink2', 'font-size': 11.5 }, bLabel);
    if (xa < xb) { la.setAttribute('x', xa + 8); lb.setAttribute('x', xb - 8); } else { la.setAttribute('x', xa - 8); lb.setAttribute('x', xb + 8); }
    svg.append(la, lb);
  }
  return svg;
}

// =====================================================================
// Sector scatter: x = RS pp, y = mcap change %, r = sqrt(volume).
// points: [{id, name, x, y, vol, kind: 'leader'|'laggard'|'other'|'flagged', flags:[], tip}]
// =====================================================================
export function sectorScatter(w, { points, xLabel, yLabel, quadrants, label, highlightId, labelIds = [], clampNote, onFocusPoint }) {
  const W = Math.max(w, 320), H = Math.round(clamp(W * 0.8, 360, 700));
  const padL = 46, padR = 16, padT = 16, padB = 40;
  const robust = (arr, q) => { const a = [...arr].sort((p, q2) => p - q2); return a[Math.floor(clamp(q, 0, 1) * (a.length - 1))]; };
  const elig = points.filter((p) => p.kind !== 'flagged');
  const base = elig.length > 4 ? elig : points;
  const xs = base.map((p) => p.x), ys = base.map((p) => p.y);
  let x0 = Math.min(robust(xs, 0.01), 0), x1 = Math.max(robust(xs, 0.99), 0);
  let y0 = Math.min(robust(ys, 0.01), 0), y1 = Math.max(robust(ys, 0.99), 0);
  const px = (x1 - x0) * 0.12 || 1, py = (y1 - y0) * 0.12 || 1;
  x0 -= px; x1 += px; y0 -= py; y1 += py;
  const x = linear(x0, x1, padL, W - padR), y = linear(y0, y1, H - padB, padT);
  // radius ∝ log10(volume): sector volumes span ~6 orders of magnitude, a linear/area scale leaves all but one invisible
  const lv = points.map((p) => Math.log10(Math.max(p.vol || 1, 1)));
  const lo = robust(lv, 0.02), hi = Math.max(robust(lv, 0.99), lo + 1);
  const rOf = (v) => 3.5 + clamp((Math.log10(Math.max(v || 1, 1)) - lo) / (hi - lo), 0, 1) * 13;
  const svg = svgRoot(W, H, label);
  // quadrant washes
  svg.append(s('rect', { x: x(0), y: padT, width: W - padR - x(0), height: y(0) - padT, fill: css('up'), opacity: 0.05 }));
  svg.append(s('rect', { x: padL, y: y(0), width: x(0) - padL, height: H - padB - y(0), fill: css('down'), opacity: 0.05 }));
  const g = s('g', { class: 'grid' });
  for (const tv of niceTicks(x0, x1, 7)) {
    g.append(s('line', { x1: x(tv), x2: x(tv), y1: padT, y2: H - padB }));
    svg.append(s('text', { x: x(tv), y: H - padB + 16, 'text-anchor': 'middle', class: 'tick' }, (tv > 0 ? '+' : tv < 0 ? '−' : '') + Math.abs(tv)));
  }
  for (const tv of niceTicks(y0, y1, 6)) {
    g.append(s('line', { x1: padL, x2: W - padR, y1: y(tv), y2: y(tv) }));
    svg.append(s('text', { x: padL - 6, y: y(tv) + 4, 'text-anchor': 'end', class: 'tick' }, `${tv > 0 ? '+' : tv < 0 ? '−' : ''}${Math.abs(tv)}%`));
  }
  svg.prepend(g);
  svg.append(s('line', { x1: x(0), x2: x(0), y1: padT, y2: H - padB, stroke: css('ink-3'), 'stroke-width': 1 }));
  svg.append(s('line', { x1: padL, x2: W - padR, y1: y(0), y2: y(0), stroke: css('ink-3'), 'stroke-width': 1 }));
  svg.append(s('text', { x: W - padR, y: H - 6, 'text-anchor': 'end', class: 't-ink2', 'font-size': 12 }, `${xLabel} →`));
  svg.append(s('text', { x: padL, y: padT - 4, class: 't-ink2', 'font-size': 12 }, `↑ ${yLabel}`));
  const q = (tx, ty, anchor, txt) => svg.append(s('text', { x: tx, y: ty, 'text-anchor': anchor, 'font-size': 11.5, 'font-weight': 600, class: 't-ink2', opacity: 0.6 }, txt));
  q(W - padR - 6, padT + 16, 'end', quadrants.tr);
  q(padL + 8, padT + 16, 'start', quadrants.tl);
  q(W - padR - 6, H - padB - 8, 'end', quadrants.br);
  q(padL + 8, H - padB - 8, 'start', quadrants.bl);

  // hatch pattern for flagged
  const defs = s('defs');
  defs.append(s('pattern', { id: 'hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
    s('rect', { width: 1.4, height: 4, fill: css('muted') })));
  svg.append(defs);

  const order = { flagged: 0, other: 1, laggard: 2, leader: 3 };
  const drawn = [...points].sort((a, b) => order[a.kind] - order[b.kind] || (b.vol || 0) - (a.vol || 0));
  const placed = [];
  for (const p of drawn) {
    const cxr = x(p.x), cyr = y(p.y);
    const cx = clamp(cxr, padL + 4, W - padR - 4), cy = clamp(cyr, padT + 4, H - padB - 4);
    const clamped = cx !== cxr || cy !== cyr;
    const r = rOf(p.vol);
    let mark;
    if (p.kind === 'flagged') {
      mark = s('circle', { cx, cy, r, fill: 'url(#hatch)', stroke: css('muted'), 'stroke-width': 1.2, opacity: 0.8 });
    } else {
      const color = p.kind === 'leader' ? css('up') : p.kind === 'laggard' ? css('down') : css('muted');
      mark = s('circle', { cx, cy, r, fill: color, 'fill-opacity': p.kind === 'other' ? 0.26 : 0.85, stroke: css('surface'), 'stroke-width': 1.5 });
    }
    svg.append(mark);
    if (clamped) {
      const ax = cxr > cx ? 1 : cxr < cx ? -1 : 0, ay = cyr < cy ? -1 : cyr > cy ? 1 : 0;
      svg.append(s('path', { d: `M${cx + ax * (r + 3)},${cy + ay * (r + 3)}l${-ax * 4 - ay * 4},${-ay * 4 + ax * 4}M${cx + ax * (r + 3)},${cy + ay * (r + 3)}l${-ax * 4 + ay * 4},${-ay * 4 - ax * 4}`, stroke: css('ink-3'), 'stroke-width': 1.5, fill: 'none', 'stroke-linecap': 'round' }));
    }
    placed.push({ p, cx, cy, r, clamped });
  }
  // selective direct labels with naive collision avoidance
  const boxes = [];
  for (const id of labelIds) {
    const pl = placed.find((d) => d.p.id === id);
    if (!pl) continue;
    const tw = pl.p.name.length * 7 + 6;
    const right = pl.cx + pl.r + 4 + tw < W - padR;
    const bx = right ? pl.cx + pl.r + 4 : pl.cx - pl.r - 4 - tw, by = pl.cy - 7;
    if (boxes.some((b) => bx < b.x + b.w && bx + tw > b.x && by < b.y + 14 && by + 14 > b.y)) continue;
    boxes.push({ x: bx, y: by, w: tw });
    svg.append(s('text', { x: right ? bx : bx + tw, y: pl.cy + 4, 'text-anchor': right ? 'start' : 'end', class: 't-ink', 'font-size': 11.5, 'font-weight': 600, 'paint-order': 'stroke', stroke: css('surface'), 'stroke-width': 3, 'stroke-linejoin': 'round' }, pl.p.name));
  }
  // highlight + nearest-point hover
  const hl = s('circle', { r: 0, fill: 'none', stroke: css('ink'), 'stroke-width': 2, 'pointer-events': 'none', visibility: 'hidden' });
  svg.append(hl);
  const nav = placed.filter((d) => d.p.kind !== 'flagged' || true).sort((a, b) => a.p.x - b.p.x);
  let cur = -1;
  const focusOn = (d, pos) => {
    if (!d) return;
    hl.setAttribute('cx', d.cx); hl.setAttribute('cy', d.cy); hl.setAttribute('r', d.r + 3); hl.setAttribute('visibility', 'visible');
    const rect = svg.getBoundingClientRect(), sc = rect.width / W;
    showTip(pos || { x: rect.left + d.cx * sc, y: rect.top + (d.cy - d.r) * sc }, { ...d.p.tip, note: [d.p.tip.note, d.clamped ? clampNote : null].filter(Boolean).join(' · ') || undefined });
    onFocusPoint?.(d.p.id);
  };
  const unfocus = () => { hl.setAttribute('visibility', 'hidden'); hideTip(); onFocusPoint?.(null); };
  const hit = s('rect', { x: 0, y: 0, width: W, height: H, class: 'hit' });
  hit.addEventListener('pointermove', (e) => {
    const rect = svg.getBoundingClientRect(), sc = W / rect.width;
    const mx = (e.clientX - rect.left) * sc, my = (e.clientY - rect.top) * sc;
    let best = null, bd = Infinity;
    for (const d of placed) {
      const dist = Math.hypot(d.cx - mx, d.cy - my) - d.r * 0.6;
      if (dist < bd) { bd = dist; best = d; }
    }
    if (best && bd < 26) { cur = nav.indexOf(best); focusOn(best, { x: e.clientX, y: e.clientY }); } else unfocus();
  });
  hit.addEventListener('pointerleave', unfocus);
  svg.append(hit);
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('class', 'focusable');
  svg.addEventListener('keydown', (e) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    if (e.key === 'Home') cur = 0; else if (e.key === 'End') cur = nav.length - 1;
    else cur = clamp(cur + (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1), 0, nav.length - 1);
    focusOn(nav[cur]);
  });
  svg.addEventListener('blur', unfocus);
  svg.highlight = (id) => { const d = placed.find((q2) => q2.p.id === id); if (d) { cur = nav.indexOf(d); focusOn(d); } else unfocus(); };
  if (highlightId) queueMicrotask(() => svg.highlight(highlightId));
  return svg;
}

// =====================================================================
// Freshness timeline (log age axis, now at right).
// rows: [{key, label, cmcAge, fetchAge, ttl, source, stale}]
// =====================================================================
export function freshnessTimeline(w, { rows, label, nowLabel, labelW = 150 }) {
  const W = Math.max(w, 360), padR = 30, rowH = 30, top = 8;
  const H = top + rows.length * rowH + 28;
  const maxAge = Math.max(3600, ...rows.flatMap((r) => [r.cmcAge, r.fetchAge]).filter(isNum)) * 1.3;
  const L = (a) => Math.log10(Math.max(a, 1) + 1);
  const x = (age) => labelW + (1 - L(age) / L(maxAge)) * (W - padR - labelW);
  const svg = svgRoot(W, H, label);
  const g = s('g', { class: 'grid' });
  const ticks = [[60, '1m'], [600, '10m'], [3600, '1h'], [21600, '6h'], [86400, '1d'], [604800, '7d'], [2592000, '30d']].filter(([a]) => a < maxAge);
  for (const [a, l] of ticks) {
    g.append(s('line', { x1: x(a), x2: x(a), y1: top, y2: H - 22 }));
    svg.append(s('text', { x: x(a), y: H - 6, 'text-anchor': 'middle', class: 'tick', 'font-size': 10.5 }, l));
  }
  svg.append(g);
  svg.append(s('line', { x1: x(0), x2: x(0), y1: top - 4, y2: H - 22, stroke: css('ink'), 'stroke-width': 1.5 }));
  svg.append(s('text', { x: x(0), y: H - 6, 'text-anchor': 'middle', class: 't-strong', 'font-size': 10.5 }, nowLabel));
  rows.forEach((r, i) => {
    const cy = top + i * rowH + rowH / 2;
    svg.append(s('text', { x: 0, y: cy + 4, class: 't-ink', 'font-size': 12 }, r.label));
    svg.append(s('line', { x1: labelW, x2: x(0), y1: cy, y2: cy, stroke: css('grid'), 'stroke-width': 1 }));
    const color = r.stale || r.source === 'stale' || r.source === 'error' ? css('critical') : r.source === 'fixture' ? css('s4') : css('good');
    if (isNum(r.fetchAge) && r.ttl) {
      const a1 = r.fetchAge, a0 = Math.max(0, r.fetchAge - r.ttl);
      svg.append(s('rect', { x: x(a1), y: cy - 7, width: Math.max(2, x(a0) - x(a1)), height: 14, rx: 4, fill: color, opacity: 0.16 }));
    }
    if (isNum(r.cmcAge) && isNum(r.fetchAge)) svg.append(s('line', { x1: x(r.cmcAge), x2: x(r.fetchAge), y1: cy, y2: cy, stroke: css('ink-3'), 'stroke-width': 2 }));
    if (isNum(r.cmcAge)) svg.append(s('circle', { cx: x(r.cmcAge), cy, r: 5, fill: css('ink-2'), class: 'dot-ring' }));
    if (isNum(r.fetchAge)) svg.append(s('path', { d: `M${x(r.fetchAge)},${cy - 6.5}l6.5,6.5l-6.5,6.5l-6.5,-6.5z`, fill: color, class: 'dot-ring' }));
    const hit = s('rect', { x: 0, y: cy - rowH / 2, width: W, height: rowH, class: 'hit focusable', tabindex: 0, 'aria-label': `${r.label}` });
    const show = (pos) => showTip(pos || hit, r.tip);
    hit.addEventListener('pointermove', (e) => show({ x: e.clientX, y: e.clientY }));
    hit.addEventListener('focus', () => show());
    hit.addEventListener('pointerleave', hideTip); hit.addEventListener('blur', hideTip);
    svg.append(hit);
  });
  return svg;
}

/** Score ring (0-100) for the quality hero and header badge. */
export function ring(score, size = 24, stroke = 3, cls = 'qb-ring') {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const v = isNum(score) ? clamp(score, 0, 100) : 0;
  const color = !isNum(score) ? css('muted') : v >= 90 ? css('good') : v >= 70 ? css('warning') : css('critical');
  return s('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: cls, 'aria-hidden': 'true' },
    s('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: css('surface-3'), 'stroke-width': stroke }),
    s('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: color, 'stroke-width': stroke, 'stroke-linecap': 'round', 'stroke-dasharray': `${(c * v) / 100} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }));
}

export { fmtDur };

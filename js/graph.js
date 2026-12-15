import { MOODS, MOOD_KEYS, moodColor } from './mood.js';

const DAY = 864e5;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * Emotional timeline. Newest on the left (reverse chronology), the past runs to the right.
 * Y = valence (bright at the top, heavy at the bottom); colour = mood; size = listening weight.
 * Two canvases: a static base (redrawn on view change) and an animated overlay.
 */
export class EmotionGraph {
  constructor(host, opts = {}) {
    this.host = host;
    this.opts = opts;
    this.base = document.createElement('canvas');
    this.over = document.createElement('canvas');
    this.base.className = 'g-base';
    this.over.className = 'g-over';
    host.append(this.base, this.over);
    this.bctx = this.base.getContext('2d');
    this.octx = this.over.getContext('2d');
    this.imgs = new Map();
    this.hit = [];
    this.hover = null;
    this.playingId = null;
    this.model = null;
    this.reveal = 1;
    this.dirty = true;
    this._bindEvents();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    const loop = (now) => { this._frame(now); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  // ---------- layout ----------
  resize() {
    const r = this.host.getBoundingClientRect();
    this.W = Math.max(320, r.width);
    this.H = Math.max(260, r.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const cv of [this.base, this.over]) {
      cv.width = Math.round(this.W * this.dpr);
      cv.height = Math.round(this.H * this.dpr);
      cv.style.width = `${this.W}px`;
      cv.style.height = `${this.H}px`;
    }
    const wide = this.W > 2000;
    const P = { x0: wide ? 96 : 72, x1: this.W - (wide ? 72 : 36), y0: 86, y1: this.H - 104 };
    P.w = P.x1 - P.x0;
    P.h = P.y1 - P.y0;
    this.P = P;
    this.dirty = true;
  }

  setData(model) {
    this.model = model;
    const span = model.tMax - model.tMin;
    this.full = { t0: model.tMin - (span * 0.015 + 4 * DAY), t1: model.tMax + 2 * DAY };
    this.view = { ...this.full };
    this.reveal = 0;
    this.revealStart = performance.now();
    this.dirty = true;
  }

  setPlaying(id) { this.playingId = id; }

  X(t) { const v = this.view; return this.P.x0 + ((v.t1 - t) / (v.t1 - v.t0)) * this.P.w; }
  T(x) { const v = this.view; return v.t1 - ((x - this.P.x0) / this.P.w) * (v.t1 - v.t0); }
  Y(val) { return this.P.y1 - (0.05 + clamp(val, 0, 1) * 0.9) * this.P.h; }
  trackY(t) { return this.Y((t.v ?? 0.5) + t.jy); }

  // ---------- view control ----------
  animateTo(target, dur = 800) {
    this.anim = { from: { ...this.view }, to: target, start: performance.now(), dur };
  }

  /** Bring a song into view, keeping the zoom unless it is off-screen. */
  focusTrack(t) {
    if (!this.model) return;
    const x = this.X(t.addedAt);
    if (x > this.P.x0 + 40 && x < this.P.x1 - 40) return;
    const span = this.view.t1 - this.view.t0;
    this.animateTo(this._clamped({ t0: t.addedAt - span / 2, t1: t.addedAt + span / 2 }));
  }

  _clamped(v) {
    const span = v.t1 - v.t0;
    const fullSpan = this.full.t1 - this.full.t0;
    if (span >= fullSpan) return { ...this.full };
    let { t0, t1 } = v;
    if (t1 > this.full.t1) { t0 -= t1 - this.full.t1; t1 = this.full.t1; }
    if (t0 < this.full.t0) { t1 += this.full.t0 - t0; t0 = this.full.t0; }
    return { t0, t1 };
  }

  _zoomAt(x, f) {
    const t = this.T(x);
    const fullSpan = this.full.t1 - this.full.t0;
    const span = clamp((this.view.t1 - this.view.t0) * f, 12 * DAY, fullSpan);
    const t1 = t + ((x - this.P.x0) / this.P.w) * span;
    this.view = this._clamped({ t0: t1 - span, t1 });
    this.anim = null;
    this.dirty = true;
  }

  _panPx(px) {
    const sh = (px * (this.view.t1 - this.view.t0)) / this.P.w;
    this.view = this._clamped({ t0: this.view.t0 + sh, t1: this.view.t1 + sh });
    this.anim = null;
    this.dirty = true;
  }

  // ---------- input ----------
  _bindEvents() {
    const el = this.over;
    el.addEventListener('wheel', (e) => {
      if (!this.model) return;
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) this._panPx(-e.deltaX);
      else if (e.shiftKey) this._panPx(-e.deltaY);
      else this._zoomAt(e.offsetX, Math.exp(e.deltaY * 0.0016));
    }, { passive: false });
    el.addEventListener('pointerdown', (e) => {
      this.drag = { x: e.clientX, moved: 0, view: { ...this.view } };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (this.drag) {
        const dx = e.clientX - this.drag.x;
        this.drag.moved = Math.max(this.drag.moved, Math.abs(dx));
        if (this.drag.moved > 4) {
          const span = this.drag.view.t1 - this.drag.view.t0;
          const sh = (dx * span) / this.P.w;
          this.view = this._clamped({ t0: this.drag.view.t0 + sh, t1: this.drag.view.t1 + sh });
          this.anim = null;
          this.dirty = true;
          this._setHover(null);
          el.style.cursor = 'grabbing';
          return;
        }
      }
      this._setHover(this._nearest(e.offsetX, e.offsetY));
    });
    el.addEventListener('pointerup', (e) => {
      const d = this.drag;
      this.drag = null;
      el.style.cursor = '';
      if (d && d.moved <= 4) {
        const h = this._nearest(e.offsetX, e.offsetY);
        if (h) this.opts.onSelect?.(h.t);
      }
    });
    el.addEventListener('pointerleave', () => { if (!this.drag) this._setHover(null); });
    el.addEventListener('dblclick', () => this.animateTo(this.full));
  }

  _nearest(x, y) {
    let best = null, bd = Infinity;
    for (const h of this.hit) {
      const d = Math.hypot(h.x - x, h.y - y) - (h.t.severe ? 6 : 0);
      if (d < Math.max(10, h.r + 6) && d < bd) { bd = d; best = h; }
    }
    return best;
  }

  _setHover(h) {
    if ((h?.t || null) === (this.hover?.t || null)) { if (h) this.hover = h; return; }
    this.hover = h;
    this.over.style.cursor = h ? 'pointer' : '';
    this.opts.onHover?.(h?.t || null, h?.x, h?.y);
  }

  _img(url) {
    if (!url) return null;
    let im = this.imgs.get(url);
    if (!im) {
      im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => { this.dirty = true; };
      im.src = url;
      this.imgs.set(url, im);
    }
    return im.complete && im.naturalWidth ? im : null;
  }

  // ---------- render loop ----------
  _frame(now) {
    if (this.anim) {
      const k = clamp((now - this.anim.start) / this.anim.dur, 0, 1);
      const e = ease(k);
      const { from, to } = this.anim;
      this.view = { t0: from.t0 + (to.t0 - from.t0) * e, t1: from.t1 + (to.t1 - from.t1) * e };
      if (k >= 1) this.anim = null;
      this.dirty = true;
    }
    if (this.model && this.reveal < 1) {
      this.reveal = ease(clamp((now - this.revealStart) / 2200, 0, 1));
      this.dirty = true;
    }
    if (this.dirty) { this.dirty = false; this._drawBase(); }
    this._drawOverlay(now);
  }

  _drawBase() {
    const c = this.bctx, P = this.P;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.W, this.H);
    if (!this.model) return;
    const m = this.model;

    this._drawEras(c, m);
    this._drawGrid(c);
    this._drawTimeAxis(c);
    this._drawDensity(c, m);
    this._drawBursts(c, m);
    this._drawRiver(c, m);
    this._drawPoints(c, m);
    this._drawSevereLabels(c, m);
    this._drawNowMarker(c, m);
  }

  _drawEras(c, m) {
    const P = this.P;
    c.save();
    c.font = '600 11px Inter, ui-sans-serif, system-ui, sans-serif';
    c.textBaseline = 'top';
    for (const e of m.eras) {
      const xa = this.X(e.t1), xb = this.X(e.t0);
      if (xb < P.x0 || xa > P.x1) continue;
      const x0 = clamp(xa, P.x0, P.x1), x1 = clamp(xb, P.x0, P.x1);
      const col = MOODS[e.mood].color;
      const g = c.createLinearGradient(0, P.y0 - 30, 0, P.y1);
      g.addColorStop(0, rgba(col, 0.13 * this.reveal));
      g.addColorStop(1, rgba(col, 0.02 * this.reveal));
      c.fillStyle = g;
      c.fillRect(x0, P.y0 - 30, x1 - x0, P.y1 - P.y0 + 30);
      c.fillStyle = rgba(col, 0.9 * this.reveal);
      c.fillRect(x0, P.y0 - 30, x1 - x0, 2);
      if (x1 - x0 > 96) {
        c.fillStyle = rgba(col, 0.95 * this.reveal);
        c.fillText(e.label.toUpperCase(), x0 + 8, P.y0 - 22, x1 - x0 - 14);
        c.fillStyle = `rgba(255,255,255,${0.42 * this.reveal})`;
        c.font = '400 11px Inter, ui-sans-serif, system-ui, sans-serif';
        c.fillText(`${fmtRange(e.t0, e.t1)} · ${e.lift.toFixed(1)}× usual`, x0 + 8, P.y0 - 8, x1 - x0 - 14);
        c.font = '600 11px Inter, ui-sans-serif, system-ui, sans-serif';
      }
    }
    c.restore();
  }

  /** Burst weeks (far more likes than usual) as small markers on top of the mood-mix strip. */
  _drawBursts(c, m) {
    const P = this.P;
    if (!m.bursts?.length) return;
    c.save();
    for (const b of m.bursts) {
      const x = this.X((b.t0 + b.t1) / 2);
      if (x < P.x0 || x > P.x1) continue;
      const y = P.y1 + 34;
      const s = 3 + Math.min(4, b.ratio);
      c.fillStyle = `rgba(255,255,255,${0.85 * this.reveal})`;
      c.beginPath(); c.moveTo(x, y - 1); c.lineTo(x - s, y - 1 - s * 1.3); c.lineTo(x + s, y - 1 - s * 1.3); c.closePath(); c.fill();
    }
    c.restore();
  }

  _drawGrid(c) {
    const P = this.P;
    c.save();
    c.strokeStyle = 'rgba(255,255,255,0.06)';
    c.lineWidth = 1;
    c.setLineDash([2, 6]);
    for (const v of [0.25, 0.75]) { const y = Math.round(this.Y(v)) + 0.5; c.beginPath(); c.moveTo(P.x0, y); c.lineTo(P.x1, y); c.stroke(); }
    c.setLineDash([]);
    c.strokeStyle = 'rgba(255,255,255,0.12)';
    const ym = Math.round(this.Y(0.5)) + 0.5;
    c.beginPath(); c.moveTo(P.x0, ym); c.lineTo(P.x1, ym); c.stroke();
    // valence scale on the left
    const g = c.createLinearGradient(0, this.Y(1), 0, this.Y(0));
    g.addColorStop(0, '#ffd27a'); g.addColorStop(0.5, '#9aa0b4'); g.addColorStop(1, '#6e72ff');
    c.fillStyle = g;
    c.fillRect(P.x0 - 22, this.Y(1), 3, this.Y(0) - this.Y(1));
    c.fillStyle = 'rgba(255,255,255,0.55)';
    c.font = '600 10px Inter, ui-sans-serif, system-ui, sans-serif';
    c.textAlign = 'right';
    c.save(); c.translate(P.x0 - 30, this.Y(0.86)); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText('BRIGHT', 0, 0); c.restore();
    c.save(); c.translate(P.x0 - 30, this.Y(0.14)); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText('HEAVY', 0, 0); c.restore();
    c.restore();
  }

  _drawTimeAxis(c) {
    const P = this.P;
    const pxPerDay = P.w / ((this.view.t1 - this.view.t0) / DAY);
    const steps = [
      { kind: 'day', n: 1, days: 1 }, { kind: 'day', n: 7, days: 7 }, { kind: 'month', n: 1, days: 30.4 },
      { kind: 'month', n: 3, days: 91 }, { kind: 'month', n: 6, days: 182 }, { kind: 'year', n: 1, days: 365 },
      { kind: 'year', n: 2, days: 730 }, { kind: 'year', n: 5, days: 1826 },
    ];
    const step = steps.find((s) => s.days * pxPerDay >= 84) || steps[steps.length - 1];
    const ticks = [];
    const start = new Date(this.view.t0);
    let d;
    if (step.kind === 'year') d = new Date(Math.floor(start.getFullYear() / step.n) * step.n, 0, 1);
    else if (step.kind === 'month') d = new Date(start.getFullYear(), Math.floor(start.getMonth() / step.n) * step.n, 1);
    else d = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    for (let guard = 0; d.getTime() <= this.view.t1 && guard < 600; guard++) {
      ticks.push(new Date(d));
      if (step.kind === 'year') d.setFullYear(d.getFullYear() + step.n);
      else if (step.kind === 'month') d.setMonth(d.getMonth() + step.n);
      else d.setDate(d.getDate() + step.n);
    }
    c.save();
    c.font = '500 11px Inter, ui-sans-serif, system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (const td of ticks) {
      const x = Math.round(this.X(td.getTime())) + 0.5;
      if (x < P.x0 || x > P.x1) continue;
      const isYear = td.getMonth() === 0 && td.getDate() === 1;
      c.strokeStyle = isYear ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)';
      c.beginPath(); c.moveTo(x, P.y0 - 30); c.lineTo(x, P.y1 + 6); c.stroke();
      let label;
      if (step.kind === 'year') label = String(td.getFullYear());
      else if (step.kind === 'month') label = td.getMonth() === 0 ? String(td.getFullYear()) : MONTHS[td.getMonth()];
      else label = `${MONTHS[td.getMonth()]} ${td.getDate()}`;
      c.fillStyle = isYear ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.45)';
      c.font = `${isYear ? 700 : 500} 11px Inter, ui-sans-serif, system-ui, sans-serif`;
      c.fillText(label, x, P.y1 + 12);
    }
    c.restore();
  }

  _drawDensity(c, m) {
    const P = this.P;
    const y0 = P.y1 + 34, h = 30;
    c.save();
    c.fillStyle = 'rgba(255,255,255,0.03)';
    c.fillRect(P.x0, y0, P.w, h);
    for (const b of m.bins) {
      const xa = this.X(b.t1), xb = this.X(b.t0);
      if (xb < P.x0 || xa > P.x1 || !b.sTotal) continue;
      const x = clamp(xa, P.x0, P.x1), w = clamp(xb, P.x0, P.x1) - x + 0.6;
      let y = y0;
      const a = (0.2 + 0.8 * Math.sqrt(b.intensity)) * this.reveal;
      for (const k of MOOD_KEYS) {
        const hh = b.share[k] * h;
        c.fillStyle = rgba(MOODS[k].color, a);
        c.fillRect(x, y, w, hh);
        y += hh;
      }
    }
    c.fillStyle = 'rgba(255,255,255,0.4)';
    c.font = '600 9px Inter, ui-sans-serif, system-ui, sans-serif';
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    c.fillText('MOOD MIX', P.x0 - 8, y0 + h / 2);
    c.restore();
  }

  _drawRiver(c, m) {
    const P = this.P;
    const pts = [];
    for (const b of m.bins) {
      if (b.sv == null || b.intensity < 0.02) { pts.push(null); continue; }
      const x = this.X((b.t0 + b.t1) / 2);
      pts.push({ x, y: this.Y(b.sv), b });
    }
    c.save();
    c.beginPath(); c.rect(P.x0, P.y0 - 30, P.w, P.h + 36); c.clip();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if (!a || !b) continue;
        if (Math.max(a.x, b.x) < P.x0 - 20 || Math.min(a.x, b.x) > P.x1 + 20) continue;
        if (Math.min(a.x, b.x) > P.x0 + P.w * this.reveal) continue;
        const col = MOODS[b.b.dom]?.color || '#999';
        c.strokeStyle = pass === 0 ? rgba(col, 0.16) : rgba(col, 0.75);
        c.lineWidth = pass === 0 ? 3 + 22 * b.b.intensity : 1.4;
        c.beginPath();
        c.moveTo(a.x, a.y);
        const mx = (a.x + b.x) / 2;
        c.bezierCurveTo(mx, a.y, mx, b.y, b.x, b.y);
        c.stroke();
      }
    }
    c.restore();
  }

  _drawPoints(c, m) {
    const P = this.P;
    const span = this.view.t1 - this.view.t0;
    const fullSpan = this.full.t1 - this.full.t0;
    let visible = 0;
    for (const t of m.tracks) { const x = this.X(t.addedAt); if (x >= P.x0 && x <= P.x1) visible++; }
    const density = Math.sqrt((P.w * P.h) / Math.max(1, visible) / 900);
    const scale = clamp(density, 0.55, 1.5) * clamp(Math.sqrt(fullSpan / span) * 0.5 + 0.6, 1, 1.9);
    this.hit = [];
    c.save();
    c.beginPath(); c.rect(P.x0 - 12, P.y0 - 30, P.w + 24, P.h + 36); c.clip();
    c.globalCompositeOperation = 'lighter';
    for (const t of m.tracks) {
      const x = this.X(t.addedAt);
      if (x < P.x0 - 12 || x > P.x1 + 12) continue;
      if ((x - P.x0) / P.w > this.reveal) continue;
      const y = this.trackY(t);
      const r = (1.5 + 2.3 * Math.sqrt(t.listenW)) * scale;
      const col = moodColor(t);
      const a = t.mood ? 0.35 + 0.5 * Math.min(1, t.impactNorm * 2.2) : 0.28;
      if (!t.severe) {
        c.fillStyle = rgba(col, a);
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
      }
      this.hit.push({ x, y, r: t.severe ? r + 5 : r, t });
    }
    c.globalCompositeOperation = 'source-over';
    // severe ones on top, with a glow
    for (const h of this.hit) {
      if (!h.t.severe) continue;
      const col = moodColor(h.t);
      const g = c.createRadialGradient(h.x, h.y, 0, h.x, h.y, h.r * 3.2);
      g.addColorStop(0, rgba(col, 0.55)); g.addColorStop(1, rgba(col, 0));
      c.fillStyle = g;
      c.beginPath(); c.arc(h.x, h.y, h.r * 3.2, 0, Math.PI * 2); c.fill();
      c.fillStyle = col;
      c.beginPath(); c.arc(h.x, h.y, h.r, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 1.6;
      c.stroke();
    }
    c.restore();
  }

  _drawSevereLabels(c, m) {
    const P = this.P;
    const placed = [];
    const items = this.hit.filter((h) => h.t.severe).sort((a, b) => b.t.impact - a.t.impact);
    c.save();
    for (const h of items) {
      const t = h.t;
      const name = t.name.length > 28 ? `${t.name.slice(0, 27)}…` : t.name;
      const artist = t.artists[0] || '';
      c.font = '600 12px Inter, ui-sans-serif, system-ui, sans-serif';
      const w1 = c.measureText(name).width;
      c.font = '400 11px Inter, ui-sans-serif, system-ui, sans-serif';
      const w2 = c.measureText(artist).width;
      const bw = Math.max(w1, w2) + 52, bh = 38;
      const cands = [
        { x: h.x - 19, y: h.y - h.r - 14 - bh },
        { x: h.x - 19, y: h.y + h.r + 14 },
        { x: h.x - bw + 19, y: h.y - h.r - 14 - bh },
        { x: h.x - bw + 19, y: h.y + h.r + 14 },
      ];
      const spot = cands.find((r) => r.y > P.y0 - 28 && r.y + bh < P.y1 && r.x > 4 && r.x + bw < this.W - 4 &&
        !placed.some((p) => r.x < p.x + p.w + 6 && r.x + bw + 6 > p.x && r.y < p.y + p.h + 4 && r.y + bh + 4 > p.y) &&
        !items.some((o) => o !== h && o.x > r.x - 4 && o.x < r.x + bw + 4 && o.y > r.y - 4 && o.y < r.y + bh + 4));
      if (!spot) continue;
      placed.push({ x: spot.x, y: spot.y, w: bw, h: bh });
      const col = moodColor(t);
      c.globalAlpha = this.reveal;
      c.strokeStyle = rgba(col, 0.6);
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(h.x, spot.y > h.y ? h.y + h.r : h.y - h.r);
      c.lineTo(h.x, spot.y > h.y ? spot.y : spot.y + bh);
      c.stroke();
      roundRect(c, spot.x, spot.y, bw, bh, 9);
      c.fillStyle = 'rgba(14,15,24,0.86)';
      c.fill();
      c.strokeStyle = rgba(col, 0.55);
      c.stroke();
      const im = this._img(t.thumb || t.image);
      if (im) {
        c.save(); roundRect(c, spot.x + 5, spot.y + 5, 28, 28, 5); c.clip(); c.drawImage(im, spot.x + 5, spot.y + 5, 28, 28); c.restore();
      } else {
        const g = c.createLinearGradient(spot.x + 5, spot.y + 5, spot.x + 33, spot.y + 33);
        g.addColorStop(0, col); g.addColorStop(1, '#222');
        c.fillStyle = g; roundRect(c, spot.x + 5, spot.y + 5, 28, 28, 5); c.fill();
      }
      c.textBaseline = 'top';
      c.fillStyle = '#fff';
      c.font = '600 12px Inter, ui-sans-serif, system-ui, sans-serif';
      c.fillText(name, spot.x + 41, spot.y + 6);
      c.fillStyle = 'rgba(255,255,255,0.55)';
      c.font = '400 11px Inter, ui-sans-serif, system-ui, sans-serif';
      c.fillText(artist, spot.x + 41, spot.y + 21);
      c.globalAlpha = 1;
    }
    c.restore();
  }

  _drawNowMarker(c, m) {
    const x = this.X(m.tMax);
    if (x < this.P.x0 - 2 || x > this.P.x1) return;
    c.save();
    c.fillStyle = 'rgba(255,255,255,0.55)';
    c.font = '700 10px Inter, ui-sans-serif, system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText('LATEST', x, this.P.y1 + 74);
    c.fillText('▲', x, this.P.y1 + 86);
    c.restore();
  }

  _drawOverlay(now) {
    const c = this.octx, P = this.P;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.W, this.H);
    if (!this.model) return;
    const pulse = (Math.sin(now / 520) + 1) / 2;
    // gentle pulse on high-impact songs
    for (const h of this.hit) {
      if (!h.t.severe) continue;
      c.strokeStyle = rgba(moodColor(h.t), 0.25 + 0.35 * pulse);
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(h.x, h.y, h.r + 4 + pulse * 5, 0, Math.PI * 2); c.stroke();
    }
    // now playing: ripples
    const ph = this.playingId && this.hit.find((h) => h.t.id === this.playingId);
    if (ph) {
      const col = moodColor(ph.t);
      c.strokeStyle = rgba(col, 0.18);
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(ph.x, P.y0 - 30); c.lineTo(ph.x, P.y1); c.stroke();
      for (let i = 0; i < 3; i++) {
        const k = ((now / 1600) + i / 3) % 1;
        c.strokeStyle = rgba(col, 0.7 * (1 - k));
        c.lineWidth = 2;
        c.beginPath(); c.arc(ph.x, ph.y, ph.r + 4 + k * 34, 0, Math.PI * 2); c.stroke();
      }
      c.fillStyle = '#fff';
      c.beginPath(); c.arc(ph.x, ph.y, Math.max(3, ph.r * 0.45), 0, Math.PI * 2); c.fill();
    }
    // hover
    if (this.hover) {
      const h = this.hover;
      const col = moodColor(h.t);
      c.strokeStyle = 'rgba(255,255,255,0.22)';
      c.setLineDash([3, 4]);
      c.beginPath(); c.moveTo(h.x, P.y0 - 30); c.lineTo(h.x, P.y1 + 30); c.stroke();
      c.setLineDash([]);
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      c.beginPath(); c.arc(h.x, h.y, h.r + 3, 0, Math.PI * 2); c.stroke();
      c.fillStyle = col;
      c.beginPath(); c.arc(h.x, h.y, h.r, 0, Math.PI * 2); c.fill();
      const label = new Date(h.t.addedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      c.font = '600 11px Inter, ui-sans-serif, system-ui, sans-serif';
      const w = c.measureText(label).width + 14;
      roundRect(c, h.x - w / 2, P.y1 + 8, w, 20, 6);
      c.fillStyle = '#fff'; c.fill();
      c.fillStyle = '#111'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(label, h.x, P.y1 + 18);
      c.textAlign = 'start';
    }
  }
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function fmtRange(t0, t1) {
  const a = new Date(t0), b = new Date(t1);
  const f = (d) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  return f(a) === f(b) ? f(a) : `${f(a)} – ${f(b)}`;
}

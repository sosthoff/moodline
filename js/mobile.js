import { MOODS, moodColor } from './mood.js';

const DAY = 864e5;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NEEDLE = 0.42; // the needle sits a little above the middle of the screen
const FONT = 'Inter, ui-sans-serif, system-ui, sans-serif';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const month = (t) => { const d = new Date(t); return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
const range = (a, b) => (month(a) === month(b) ? month(a) : `${month(a)} – ${month(b)}`);
function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Phones: narrow screens, or touch screens whose short side is phone-sized. */
export const isPhone = () => matchMedia('(max-width: 760px)').matches
  || (matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 600);

/**
 * The phone experience.
 * 1. Spell reel: full-screen cards, one per spell, newest first. Swipe sideways; each card plays its spell's defining song.
 * 2. Timeline: time runs down the screen (scroll down = back in time), mood runs across (heavy left, bright right).
 *    Whatever song is under the needle when scrolling stops is played. Scrolling snaps gently to defining songs.
 */
export class MobileView {
  constructor(root, opts) {
    Object.assign(this, opts); // model, cardHTML, onPlay, onToggle, onLogout, demo, totalYears
    this.root = root;
    this.current = null;
    this.reelIndex = -1;
    this.spells = [...this.model.eras].reverse().map((era) => ({ era, song: this._definingSong(era) })).filter((s) => s.song);
    this._buildDom();
    this._layout();
    this._bind();
    this._draw();
  }

  _definingSong(era) {
    return this.model.severe.find((s) => s.era === era)
      || this.model.tracks.filter((t) => t.era === era && t.mood === era.mood).sort((a, b) => b.impact - a.impact)[0];
  }

  // ---------- DOM ----------
  _buildDom() {
    const m = this.model;
    const years = (m.tMax - m.tMin) / (365.25 * DAY);
    const yearsText = years >= 1 ? `${years.toFixed(1)} years` : `${Math.max(1, Math.round(years * 12))} months`;
    const cards = this.spells.map(({ era, song }, i) => {
      const col = MOODS[era.mood].color;
      const count = m.tracks.filter((t) => t.addedAt >= era.t0 && t.addedAt < era.t1).length;
      const art = song.image ? `background-image:url('${esc(song.image)}')` : `background:linear-gradient(135deg, ${col}, #15151f)`;
      return `<section class="m-card" style="--c:${col}" data-i="${i}">
        <div class="m-kicker">Spell ${i + 1} of ${this.spells.length}</div>
        <div class="m-art" style="${art}"></div>
        <h2>${esc(era.label)}</h2>
        <p class="m-dates">${esc(range(era.t0, era.t1))} · ${era.lift.toFixed(1)}× your usual</p>
        <div class="m-song"><b>${esc(song.name)}</b><span>${esc(song.artists.join(', '))}</span></div>
        <p class="m-count">${count} song${count === 1 ? '' : 's'} liked in this spell</p>
        <button class="m-open" data-i="${i}">See it in your timeline</button>
      </section>`;
    }).join('');

    this.root.innerHTML = `
      <div class="m-reel">
        <div class="m-progress">${this.spells.map(() => '<i></i>').join('')}</div>
        <div class="m-track">
          <section class="m-card m-intro">
            <div class="brand big"><span class="logo"></span>Moodline${this.demo ? ' <span class="badge">Demo data</span>' : ''}</div>
            <h1>${yearsText} of liked songs, in ${this.spells.length} spells.</h1>
            <p class="lede">Each spell is a stretch where one mood ran clearly above your usual. Swipe through them, newest first. Each one plays the song that defined it.</p>
            <button class="btn primary m-begin">▶ Begin</button>
            <button class="btn ghost m-to-timeline">Open the full timeline</button>
            <p class="m-mode"></p>
            <a class="m-use-app hidden" href="spotify:">Use the Spotify app for full songs ↗</a>
          </section>
          ${cards}
          <section class="m-card m-outro">
            <h1>That's every spell.</h1>
            <p class="lede">The timeline shows all ${m.tracks.length.toLocaleString()} songs. Scroll through time and the needle plays whatever it lands on.</p>
            <button class="btn primary m-to-timeline">Open the timeline</button>
          </section>
        </div>
      </div>
      <div class="m-timeline hidden">
        <header class="m-top">
          <button class="m-back">‹ Spells</button>
          <div class="m-legend">${Object.values(MOODS).map((x) => `<i style="background:${x.color}" title="${x.label}"></i>`).join('')}</div>
          <button class="m-logout">${this.demo ? 'Exit demo' : 'Log out'}</button>
        </header>
        <div class="m-stage">
          <canvas class="m-canvas"></canvas>
          <div class="m-scroll"><div class="m-spacer"></div></div>
          <div class="m-axis"><span>heavy</span><span>bright</span></div>
        </div>
        <div class="m-sheet">
          <div class="m-handle"></div>
          <div class="m-now">
            <div class="m-now-art"></div>
            <div class="m-now-meta"><div class="m-now-title">Scroll to travel back in time</div><div class="m-now-sub">The song under the needle plays</div></div>
            <button class="m-play">❚❚</button>
          </div>
          <p class="m-mode"></p>
          <div class="m-embed"></div>
          <div class="m-detail"></div>
        </div>
      </div>`;
    const q = (s) => this.root.querySelector(s);
    Object.assign(this, {
      reel: q('.m-reel'), track: q('.m-track'), progress: [...this.root.querySelectorAll('.m-progress i')],
      timeline: q('.m-timeline'), stage: q('.m-stage'), canvas: q('.m-canvas'), scroller: q('.m-scroll'),
      spacer: q('.m-spacer'), sheet: q('.m-sheet'), detail: q('.m-detail'), embedHost: q('.m-embed'),
    });
    this.ctx = this.canvas.getContext('2d');
  }

  // ---------- reel ----------
  _bind() {
    this.track.addEventListener('scroll', () => {
      cancelAnimationFrame(this.reelRaf);
      this.reelRaf = requestAnimationFrame(() => this._onReelScroll());
    }, { passive: true });
    this.root.querySelector('.m-begin').addEventListener('click', () => this._goCard(1));
    this.root.querySelectorAll('.m-to-timeline').forEach((b) => b.addEventListener('click', () => this.showTimeline(this.current || this.model.severe[0])));
    this.root.querySelectorAll('.m-open').forEach((b) => b.addEventListener('click', () => this.showTimeline(this.spells[+b.dataset.i].song)));
    this.root.querySelector('.m-back').addEventListener('click', () => this.showReel());
    this.root.querySelector('.m-logout').addEventListener('click', () => this.onLogout());
    this.root.querySelector('.m-play').addEventListener('click', (e) => { e.stopPropagation(); this.onToggle(); });
    // Opening the Spotify app makes this phone a Spotify Connect device; when the visitor comes
    // back to the page, switch playback over to it.
    this.root.querySelector('.m-use-app').addEventListener('click', () => { this.awaitingApp = true; });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.awaitingApp) { this.awaitingApp = false; this.onUseSpotifyApp?.(); }
    });

    // timeline
    this.scroller.addEventListener('scroll', () => {
      this._draw();
      this._preview();
      clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => this._settle(), 170);
    }, { passive: true });
    this.scroller.addEventListener('click', (e) => {
      const r = this.scroller.getBoundingClientRect();
      const hit = this._hitAt(e.clientX - r.left, e.clientY - r.top);
      if (hit) this.scrollToTrack(hit, true);
    });
    this.root.querySelector('.m-now').addEventListener('click', () => this.sheet.classList.toggle('open'));
    this.root.querySelector('.m-handle').addEventListener('click', () => this.sheet.classList.toggle('open'));
    new ResizeObserver(() => { this._layout(); this._draw(); }).observe(this.stage);
  }

  _goCard(i) { this.track.scrollTo({ left: i * this.track.clientWidth, behavior: 'smooth' }); }

  _onReelScroll() {
    const i = Math.round(this.track.scrollLeft / Math.max(1, this.track.clientWidth));
    if (i === this.reelIndex) return;
    this.reelIndex = i;
    const spellIdx = i - 1; // card 0 is the intro
    this.progress.forEach((el, k) => el.classList.toggle('on', k <= spellIdx));
    const spell = this.spells[spellIdx];
    if (spell) { navigator.vibrate?.(8); this.onPlay(spell.song); }
  }

  showReel() {
    this.timeline.classList.add('hidden');
    this.reel.classList.remove('hidden');
    const k = this.current ? this.spells.findIndex((s) => s.era === this.current.era) : -1;
    this.reelIndex = k + 1; // do not replay the song we are already on
    this.track.scrollTo({ left: (k + 1) * this.track.clientWidth });
    this.progress.forEach((el, j) => el.classList.toggle('on', j <= k));
  }

  showTimeline(track) {
    this.reel.classList.add('hidden');
    this.timeline.classList.remove('hidden');
    this._layout();
    if (track) this.scrollToTrack(track, false);
    this._draw();
    this._preview();
  }

  // ---------- timeline layout: content y for every moment ----------
  _layout() {
    const r = this.stage.getBoundingClientRect();
    if (!r.width) return;
    this.W = r.width; this.H = r.height;
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;

    // Each week (bin) gets height for its songs; spells get extra room, empty stretches very little.
    const bins = this.model.bins;
    const inSpell = (b) => this.model.eras.some((e) => b.t0 < e.t1 && b.t1 > e.t0);
    this.binTop = new Array(bins.length);
    this.binH = new Array(bins.length);
    const pad = this.H * NEEDLE;
    let y = pad;
    for (let i = bins.length - 1; i >= 0; i--) {
      const h = (inSpell(bins[i]) ? 14 : 4) + bins[i].count * 9;
      this.binTop[i] = y; this.binH[i] = h; y += h;
    }
    this.contentH = y + (this.H - pad);
    this.spacer.style.height = `${this.contentH}px`;

    // Gentle snap points on the defining songs, placed so the song lands on the needle.
    this.spacer.querySelectorAll('.m-snap').forEach((el) => el.remove());
    for (const s of this.model.severe) {
      const el = document.createElement('div');
      el.className = 'm-snap';
      el.style.top = `${this.yOf(s.addedAt) - this.H * NEEDLE}px`;
      this.spacer.append(el);
    }
    this.xL = 22; this.xR = this.W - 18;
    for (const t of this.model.tracks) { t.my = this.yOf(t.addedAt); t.mx = this.xOf(t); }
  }

  yOf(time) {
    const m = this.model, bins = m.bins;
    const size = bins[0].t1 - bins[0].t0;
    const i = clamp(Math.floor((time - m.tMin) / size), 0, bins.length - 1);
    const frac = clamp((bins[i].t1 - time) / size, 0, 1); // newer = higher up
    return this.binTop[i] + frac * this.binH[i];
  }
  xOf(t) { return this.xL + clamp((t.v ?? 0.5) + t.jy, 0.02, 0.98) * (this.xR - this.xL); }

  scrollToTrack(t, smooth) {
    this.scroller.scrollTo({ top: t.my - this.H * NEEDLE, behavior: smooth ? 'smooth' : 'auto' });
  }

  _underNeedle() {
    const y = this.scroller.scrollTop + this.H * NEEDLE;
    let best = null, bd = Infinity;
    for (const t of this.model.tracks) {
      const d = Math.abs(t.my - y) - (t.severe ? 10 : 0);
      if (d < bd) { bd = d; best = t; }
    }
    return bd < 40 ? best : null;
  }

  _hitAt(x, y) {
    const cy = y + this.scroller.scrollTop;
    let best = null, bd = 26;
    for (const t of this.model.tracks) {
      const d = Math.hypot(t.mx - x, t.my - cy);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  _preview() {
    const t = this._underNeedle();
    if (t === this.previewed) return;
    if (t?.severe) navigator.vibrate?.(10);
    this.previewed = t;
    if (t) this._renderSheet(t);
  }

  _settle() {
    const t = this._underNeedle();
    if (t && t !== this.current) this.onPlay(t);
  }

  // ---------- now-playing sheet ----------
  _renderSheet(t) {
    const col = moodColor(t);
    this.root.querySelector('.m-now-art').style.background = t.image ? `center/cover url('${t.image}')` : `linear-gradient(135deg, ${col}, #15151f)`;
    this.root.querySelector('.m-now-title').textContent = t.name;
    this.root.querySelector('.m-now-sub').innerHTML = `${esc(t.artists[0] || '')} · ${esc(month(t.addedAt))}${t.mood ? ` · <span style="color:${col}">${MOODS[t.mood].label}</span>` : ''}`;
    this.detail.innerHTML = this.cardHTML(t);
  }

  setCurrent(t) {
    this.current = t;
    if (!this.timeline.classList.contains('hidden')) this._renderSheet(t);
    this._draw();
  }
  setMode(player) {
    const text = {
      connect: `Playing on ${player.deviceName || 'your Spotify app'}.`,
      sdk: 'Playing in this browser.',
      embed: 'Playing previews in the Spotify embed.',
      demo: 'Demo data: no sound, the view follows along.',
      none: 'No playback available here.',
    }[player.mode] || '';
    this.setNote(text);
    this.root.querySelector('.m-use-app').classList.toggle('hidden', ['connect', 'demo'].includes(player.mode));
  }
  setNote(text) { this.root.querySelectorAll('.m-mode').forEach((el) => { el.textContent = text; }); }
  setPaused(p) { this.root.querySelector('.m-play').textContent = p ? '▶' : '❚❚'; }

  // ---------- drawing ----------
  _draw() {
    if (!this.W || this.timeline.classList.contains('hidden')) return;
    const c = this.ctx, m = this.model, W = this.W, H = this.H;
    const S = this.scroller.scrollTop;
    const top = S - 40, bot = S + H + 40;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, W, H);

    // spells as full-width coloured chapters
    let stickyEra = null;
    for (const e of m.eras) {
      const y0 = this.yOf(e.t1), y1 = this.yOf(e.t0);
      if (y1 < top || y0 > bot) continue;
      const col = MOODS[e.mood].color;
      const g = c.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, rgba(col, 0.16)); g.addColorStop(1, rgba(col, 0.05));
      c.fillStyle = g;
      c.fillRect(0, y0 - S, W, y1 - y0);
      c.fillStyle = col;
      c.fillRect(0, y0 - S, 3, y1 - y0);
      if (y0 - S >= 0) this._spellLabel(c, e, y0 - S + 8, false);
      else if (y1 - S > 40) stickyEra = e; // its start has scrolled away: pin the label at the top
    }

    // year markers
    c.font = `700 10px ${FONT}`;
    c.textBaseline = 'middle';
    for (let yr = new Date(m.tMax).getFullYear(); yr >= new Date(m.tMin).getFullYear(); yr--) {
      const y = this.yOf(new Date(yr, 0, 1).getTime()) - S;
      if (y < -10 || y > H + 10) continue;
      c.fillStyle = 'rgba(255,255,255,0.12)';
      c.fillRect(0, Math.round(y), W, 1);
      c.fillStyle = 'rgba(255,255,255,0.55)';
      c.fillText(String(yr), W - 34, y - 8);
    }

    // mood river
    c.lineCap = 'round';
    let prev = null;
    for (let i = m.bins.length - 1; i >= 0; i--) {
      const b = m.bins[i];
      const y = this.binTop[i] + this.binH[i] / 2;
      if (b.sv == null || b.intensity < 0.02) { prev = null; continue; }
      const p = { x: this.xL + b.sv * (this.xR - this.xL), y, b };
      if (prev && y > top && prev.y < bot) {
        const col = MOODS[b.dom]?.color || '#999';
        c.strokeStyle = rgba(col, 0.18); c.lineWidth = 3 + 16 * b.intensity;
        c.beginPath(); c.moveTo(prev.x, prev.y - S); c.bezierCurveTo(prev.x, (prev.y + y) / 2 - S, p.x, (prev.y + y) / 2 - S, p.x, y - S); c.stroke();
        c.strokeStyle = rgba(col, 0.7); c.lineWidth = 1.3;
        c.stroke();
      }
      prev = p;
    }

    // songs
    for (const t of m.tracks) {
      if (t.my < top || t.my > bot) continue;
      const y = t.my - S, r = 1.8 + 1.7 * Math.sqrt(t.listenW);
      const col = moodColor(t);
      if (t.severe) {
        const g = c.createRadialGradient(t.mx, y, 0, t.mx, y, r * 4);
        g.addColorStop(0, rgba(col, 0.5)); g.addColorStop(1, rgba(col, 0));
        c.fillStyle = g; c.beginPath(); c.arc(t.mx, y, r * 4, 0, Math.PI * 2); c.fill();
        c.fillStyle = col; c.beginPath(); c.arc(t.mx, y, r + 2, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke();
        this._songLabel(c, t, y);
      } else {
        c.fillStyle = rgba(col, t.mood ? 0.7 : 0.35);
        c.beginPath(); c.arc(t.mx, y, r, 0, Math.PI * 2); c.fill();
      }
    }

    // the needle and what is playing
    const ny = H * NEEDLE;
    const cur = this.current;
    if (cur && cur.my > top && cur.my < bot) {
      c.strokeStyle = '#fff'; c.lineWidth = 2.5;
      c.beginPath(); c.arc(cur.mx, cur.my - S, 9, 0, Math.PI * 2); c.stroke();
    }
    const ng = c.createLinearGradient(0, 0, W, 0);
    ng.addColorStop(0, 'rgba(255,255,255,0)'); ng.addColorStop(0.5, 'rgba(255,255,255,0.75)'); ng.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = ng; c.fillRect(0, ny - 0.75, W, 1.5);
    c.fillStyle = '#fff';
    c.beginPath(); c.moveTo(0, ny - 6); c.lineTo(8, ny); c.lineTo(0, ny + 6); c.fill();
    c.beginPath(); c.moveTo(W, ny - 6); c.lineTo(W - 8, ny); c.lineTo(W, ny + 6); c.fill();

    // sticky chapter header for the spell we are in
    if (stickyEra) this._spellLabel(c, stickyEra, 8, true);
  }

  _spellLabel(c, e, y, solid) {
    const col = MOODS[e.mood].color;
    const text = e.label.toUpperCase();
    const sub = `${range(e.t0, e.t1)} · ${e.lift.toFixed(1)}×`;
    c.font = `800 11px ${FONT}`;
    const w = Math.max(c.measureText(text).width, (c.font = `500 10px ${FONT}`, c.measureText(sub).width)) + 20;
    if (solid) { c.fillStyle = 'rgba(10,10,18,0.85)'; roundRect(c, 10, y, w, 34, 8); c.fill(); }
    c.textBaseline = 'top';
    c.fillStyle = col; c.font = `800 11px ${FONT}`; c.fillText(text, 20, y + 5);
    c.fillStyle = 'rgba(255,255,255,0.6)'; c.font = `500 10px ${FONT}`; c.fillText(sub, 20, y + 20);
  }

  _songLabel(c, t, y) {
    const name = t.name.length > 22 ? `${t.name.slice(0, 21)}…` : t.name;
    c.font = `700 11px ${FONT}`;
    const w = c.measureText(name).width;
    const right = t.mx < this.W / 2;
    const x = right ? t.mx + 14 : t.mx - 14 - w;
    c.fillStyle = 'rgba(10,10,18,0.75)';
    roundRect(c, x - 5, y - 9, w + 10, 18, 6); c.fill();
    c.fillStyle = '#fff'; c.textBaseline = 'middle';
    c.fillText(name, x, y);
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

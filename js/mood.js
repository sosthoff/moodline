// Mood model: Russell's circumplex (valence x energy) -> four moods.
export const MOODS = {
  euphoric:    { label: 'Euphoric',    color: '#ffb547', era: 'Euphoric high',    hint: 'bright · energetic' },
  serene:      { label: 'Serene',      color: '#42e0bd', era: 'Serene stretch',   hint: 'bright · calm' },
  turbulent:   { label: 'Turbulent',   color: '#ff4d6d', era: 'Turbulent phase',  hint: 'dark · energetic' },
  melancholic: { label: 'Melancholic', color: '#8a8dff', era: 'Melancholic spell', hint: 'dark · calm' },
};
export const MOOD_KEYS = Object.keys(MOODS);
export const UNKNOWN_COLOR = '#6f7486';
const DAY = 864e5;

export const quadrant = (v, e) => (v >= 0.5 ? (e >= 0.5 ? 'euphoric' : 'serene') : (e >= 0.5 ? 'turbulent' : 'melancholic'));

/** Soft membership in each mood, sharpened so clear songs count mostly for one mood. */
export function membership(v, e) {
  const raw = { euphoric: v * e, serene: v * (1 - e), turbulent: (1 - v) * e, melancholic: (1 - v) * (1 - e) };
  let sum = 0;
  for (const k of MOOD_KEYS) { raw[k] **= 2; sum += raw[k]; }
  for (const k of MOOD_KEYS) raw[k] /= sum || 1;
  return raw;
}

export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ---------- audio features (ReccoBeats, by Spotify track ID) ----------
const FEAT_KEY = 'moodline.features.v1';
export async function fetchAudioFeatures(ids, onProgress) {
  const cache = JSON.parse(localStorage.getItem(FEAT_KEY) || '{}');
  const out = new Map();
  const missing = [];
  for (const id of ids) {
    if (cache[id] !== undefined) { if (cache[id]) out.set(id, unpack(cache[id])); } else missing.push(id);
  }
  const batches = [];
  for (let i = 0; i < missing.length; i += 40) batches.push(missing.slice(i, i + 40));
  let done = ids.length - missing.length;
  onProgress?.(done, ids.length);
  let failures = 0;
  const worker = async () => {
    while (batches.length) {
      const batch = batches.shift();
      try {
        const res = await fetch(`https://api.reccobeats.com/v1/audio-features?ids=${batch.join(',')}`, { headers: { Accept: 'application/json' } });
        if (res.status === 429) { batches.unshift(batch); await new Promise((r) => setTimeout(r, 2000)); continue; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const found = new Set();
        for (const f of json.content || []) {
          const sid = (f.href || '').match(/track\/([A-Za-z0-9]{22})/)?.[1];
          if (!sid || f.valence == null || f.energy == null) continue;
          found.add(sid);
          const packed = [f.valence, f.energy, f.danceability ?? null, f.acousticness ?? null, f.tempo ?? null].map((x) => (x == null ? null : +(+x).toFixed(3)));
          cache[sid] = packed;
          out.set(sid, unpack(packed));
        }
        for (const id of batch) if (!found.has(id)) cache[id] = 0; // known: no data
      } catch (e) {
        failures++;
        console.warn('audio features batch failed', e);
        if (failures > 4) { batches.length = 0; }
      }
      done += batch.length;
      onProgress?.(done, ids.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  try { localStorage.setItem(FEAT_KEY, JSON.stringify(cache)); } catch { /* quota: fine */ }
  return out;
}
const unpack = ([valence, energy, danceability, acousticness, tempo]) => ({ valence, energy, danceability, acousticness, tempo });

// ---------- title lexicon fallback ----------
const W = (s) => new Set(s.split(' '));
const POS = W('love lover loving happy happiness sun sunny sunshine light smile smiling dance dancing joy good sweet gold golden summer alive free freedom heaven paradise kiss kisses bright shine shining celebrate celebration party fun lucky beautiful wonderful dream dreams hope yes glow together best sugar honey baby fly flying wings magic laugh friends home');
const NEG = W('sad sadness cry crying tears alone lonely lost broken break hurt hurts pain die dying dead death goodbye gone cold dark darkness rain blue sorry fall falling never without empty ghost ghosts hate war bleed bleeding nightmare grave miss missing regret lie lies lonesome heartbreak heartache cruel sick ashes funeral fear afraid wrong bad numb drown drowning');
const HIGH = W('fire run running wild fast rage burn burning bang boom jump party dance dancing electric crazy fight rush power thunder loud scream riot rock energy kill killer gun guns rave club tonight fever bounce shake hype go adrenaline storm');
const LOW = W('slow sleep sleeping quiet calm lullaby soft still moon night ocean sea float floating gentle acoustic piano breathe breathing silence silent whisper lonely alone blue rain sunday morning dream dreams home stars interlude ballad');
export function lexiconMood(track) {
  const words = `${track.name} ${track.album}`.toLowerCase().replace(/[^a-z\s']/g, ' ').split(/\s+/);
  let p = 0, n = 0, h = 0, l = 0;
  for (const w of words) { if (POS.has(w)) p++; if (NEG.has(w)) n++; if (HIGH.has(w)) h++; if (LOW.has(w)) l++; }
  if (p + n + h + l === 0) return null;
  const clamp = (x) => Math.max(0.1, Math.min(0.9, x));
  return { valence: clamp(0.5 + 0.16 * (p - n) + (p === n ? 0 : 0)), energy: clamp(0.5 + 0.16 * (h - l)) };
}

// ---------- the model ----------
const TOP_WEIGHT = { long: 3, medium: 2, short: 1.2 };

/** Rank of each value within its own list, 0..1. Turns absolute scores into "for you" scores. */
function percentiles(values) {
  const order = values.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const out = new Array(values.length);
  order.forEach(([, i], r) => { out[i] = values.length > 1 ? r / (values.length - 1) : 0.5; });
  return out;
}

export function buildModel(tracks, features, signals) {
  const list = [...tracks].sort((a, b) => a.addedAt - b.addedAt);
  const tMin = list[0].addedAt;
  const tMax = list[list.length - 1].addedAt;
  let featureCount = 0, lexCount = 0;

  // 1. Audio mood relative to this listener's own taste. Someone who mostly likes energetic
  //    music would otherwise see almost nothing in the calm/heavy corner.
  const withF = list.filter((t) => features?.get(t.id));
  const pv = percentiles(withF.map((t) => features.get(t.id).valence));
  const pe = percentiles(withF.map((t) => features.get(t.id).energy));
  withF.forEach((t, i) => { t.pv = pv[i]; t.pe = pe[i]; });

  for (const t of list) {
    const f = features?.get(t.id);
    if (f) { Object.assign(t, { av: f.valence, ae: f.energy, dance: f.danceability, acoustic: f.acousticness, tempo: f.tempo }); featureCount++; }
    let v = null, e = null, src = null;
    if (f) { v = t.pv; e = t.pe; src = 'features'; }
    if (v == null) {
      const lex = lexiconMood(t);
      if (lex) { v = lex.valence; e = lex.energy; src = 'lexicon'; lexCount++; }
    }
    Object.assign(t, { v, e, src });
    t.mood = v == null ? null : quadrant(v, e);
    t.mem = v == null ? null : membership(v, e);
    t.jy = ((hash(t.id) % 1000) / 1000 - 0.5) * 0.045;

    // Listening weight: how much this song has actually been played.
    const top = signals?.top?.get(t.id) || null;
    const plays = signals?.plays?.get(t.id) || 0;
    let w = 1;
    if (top) for (const k of Object.keys(TOP_WEIGHT)) if (top[k] != null) w += TOP_WEIGHT[k] * (1 - top[k] / 50);
    w += 0.9 * Math.log2(1 + plays);
    Object.assign(t, { top, plays, listenW: w });
  }

  // 2. Cluster weight: how much similar-feeling music was liked in the same stretch of time.
  const WIN = 10 * DAY;
  let lo = 0, hi = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    while (list[lo].addedAt < t.addedAt - WIN) lo++;
    while (hi + 1 < list.length && list[hi + 1].addedAt <= t.addedAt + WIN) hi++;
    let mass = 0, same = 0, near = 0;
    if (t.v != null) {
      for (let j = lo; j <= hi; j++) {
        if (j === i) continue;
        const o = list[j];
        near++;
        if (o.v == null) continue;
        const d2 = (o.v - t.v) ** 2 + (o.e - t.e) ** 2;
        const sim = Math.exp(-d2 / (2 * 0.17 ** 2));
        mass += sim * Math.sqrt(o.listenW);
        if (o.mood === t.mood) same++;
      }
    }
    Object.assign(t, { clusterSame: same, clusterNear: near, clusterW: 1 + Math.log1p(mass) });
    t.extremity = t.v == null ? 0 : Math.min(1, Math.hypot(t.v - 0.5, t.e - 0.5) / 0.5);
    t.impact = t.v == null ? t.listenW * 0.6 : t.listenW ** 0.85 * t.clusterW * (0.45 + t.extremity);
  }

  // 3. Eras, judged against this listener's own baseline.
  const bins = buildBins(list, tMin, tMax);
  const baseline = baselineOf(list);
  const eras = buildEras(bins, baseline);
  const bursts = buildBursts(bins);
  const binSize = bins[0].t1 - bins[0].t0;
  for (const t of list) {
    t.era = eras.find((e) => t.addedAt >= e.t0 && t.addedAt < e.t1) || null;
    t.burst = bursts.find((b) => t.addedAt >= b.t0 && t.addedAt < b.t1) || null;
    t.fit = fitOf(t, bins[Math.min(bins.length - 1, Math.floor((t.addedAt - tMin) / binSize))]);
  }

  // 4. High-impact songs are the defining songs of a spell: liked inside it, in its mood. A song
  //    outside every spell, or in another mood than its spell (say an old favourite re-liked on a
  //    whim), is never highlighted, however much it was played; the next-best fitting song is.
  const target = Math.max(6, Math.min(40, Math.round(list.length * 0.025)));
  const minGap = (tMax - tMin) / (target * 2.6);
  const eligible = (t) => t.v != null && t.era && t.mood === t.era.mood;
  const score = (t) => t.impact * (0.3 + t.fit);
  const ranked = list.filter(eligible).sort((a, b) => score(b) - score(a));
  const severe = [];
  const tooClose = (t) => severe.some((s) => Math.abs(s.addedAt - t.addedAt) < minGap);
  for (const t of list) t.severe = false;
  const pick = (t) => { t.severe = true; severe.push(t); };
  // First give every spell its most defining song, strongest spells first...
  for (const era of [...eras].sort((a, b) => b.lift - a.lift)) {
    if (severe.length >= target) break;
    const best = ranked.find((t) => t.era === era && !tooClose(t));
    if (best) pick(best);
  }
  // ...then give the strongest spells a second defining song.
  for (const t of ranked) {
    if (severe.length >= target) break;
    if (!t.severe && !tooClose(t)) pick(t);
  }
  const maxImpact = Math.max(...list.map((t) => t.impact), 1e-9);
  for (const t of list) t.impactNorm = t.impact / maxImpact;
  severe.sort((a, b) => b.addedAt - a.addedAt); // reverse chronology
  for (const t of list) t.reasons = t.severe ? reasonsFor(t) : null;

  return {
    tracks: list, severe, bins, eras, bursts, baseline, tMin, tMax,
    stats: { total: list.length, featureCount, lexCount, unknown: list.filter((t) => t.v == null).length },
  };
}

/**
 * How well a song matches the mood of the weeks around it, 0..1: its share in each mood,
 * weighed by how strongly that mood stands out (against the listener's baseline) in that period.
 */
function fitOf(t, bin) {
  if (!t.mem || !bin?.share) return 0;
  let fit = 0, max = 0;
  for (const k of MOOD_KEYS) {
    const w = bin.share[k] * (bin.liftBy?.[k] ?? 1);
    fit += t.mem[k] * w;
    max = Math.max(max, w);
  }
  return max ? fit / max : 0;
}

function baselineOf(list) {
  const q = Object.fromEntries(MOOD_KEYS.map((k) => [k, 0]));
  let tot = 0;
  for (const t of list) if (t.mem) { for (const k of MOOD_KEYS) q[k] += t.mem[k] * t.listenW; tot += t.listenW; }
  for (const k of MOOD_KEYS) q[k] = tot ? q[k] / tot : 0.25;
  return { share: q };
}

function buildBins(list, tMin, tMax) {
  const span = tMax - tMin;
  const size = span > 8 * 365 * DAY ? 14 * DAY : 7 * DAY;
  const n = Math.max(1, Math.ceil((tMax - tMin + 1) / size));
  const bins = Array.from({ length: n }, (_, i) => ({
    t0: tMin + i * size, t1: tMin + (i + 1) * size, count: 0, total: 0, vSum: 0, vW: 0,
    q: Object.fromEntries(MOOD_KEYS.map((k) => [k, 0])),
  }));
  for (const t of list) {
    const b = bins[Math.min(n - 1, Math.floor((t.addedAt - tMin) / size))];
    b.count++;
    if (t.v == null) continue;
    const w = t.listenW;
    b.total += w; b.vSum += t.v * w; b.vW += w;
    for (const k of MOOD_KEYS) b.q[k] += t.mem[k] * w;
  }
  // Gaussian smoothing so eras and the river read as moods, not noise.
  const R = 3, sig = 1.3;
  for (let i = 0; i < n; i++) {
    let tot = 0, vs = 0, vw = 0, cnt = 0;
    const q = Object.fromEntries(MOOD_KEYS.map((k) => [k, 0]));
    for (let j = Math.max(0, i - R); j <= Math.min(n - 1, i + R); j++) {
      const g = Math.exp(-((j - i) ** 2) / (2 * sig * sig));
      const o = bins[j];
      tot += o.total * g; vs += o.vSum * g; vw += o.vW * g; cnt += o.count * g;
      for (const k of MOOD_KEYS) q[k] += o.q[k] * g;
    }
    const b = bins[i];
    Object.assign(b, { sTotal: tot, sv: vw ? vs / vw : null, sCount: cnt });
    b.share = Object.fromEntries(MOOD_KEYS.map((k) => [k, tot ? q[k] / tot : 0]));
  }
  const max = Math.max(...bins.map((b) => b.sTotal), 1);
  for (const b of bins) b.intensity = b.sTotal / max;
  return bins;
}

/**
 * Eras are judged against the listener's own baseline: a "melancholic spell" is a stretch with
 * clearly more melancholic music than usual for them, not more than some global average.
 */
function buildEras(bins, baseline) {
  for (const b of bins) {
    let best = null, bestLift = 0;
    b.liftBy = {};
    for (const k of MOOD_KEYS) {
      const lift = b.share[k] / Math.max(0.04, baseline.share[k]);
      b.liftBy[k] = lift;
      if (lift > bestLift) { best = k; bestLift = lift; }
    }
    b.dom = best; b.lift = bestLift; b.domShare = best ? b.share[best] : 0;
  }
  const qualifies = (b) => b.lift >= 1.35 && b.domShare >= 0.22 && b.intensity >= 0.05;
  const eras = [];
  let cur = null;
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    const mood = qualifies(b) ? b.dom : null;
    if (cur && mood === cur.mood) { cur.t1 = b.t1; cur.bins.push(b); continue; }
    if (cur && !mood && bins[i + 1] && qualifies(bins[i + 1]) && bins[i + 1].dom === cur.mood) { cur.t1 = b.t1; cur.bins.push(b); continue; }
    if (cur) eras.push(cur);
    cur = mood ? { mood, t0: b.t0, t1: b.t1, bins: [b] } : null;
  }
  if (cur) eras.push(cur);
  return eras
    .filter((e) => e.bins.length >= 3)
    .map((e) => {
      const lift = e.bins.reduce((s, b) => s + b.share[e.mood], 0) / e.bins.length / Math.max(0.04, baseline.share[e.mood]);
      return { mood: e.mood, t0: e.t0, t1: e.t1, lift, label: MOODS[e.mood].era };
    });
}

/** Weeks where far more songs were liked than usual: often a sign that something was going on. */
function buildBursts(bins) {
  const counts = bins.map((b) => b.count).filter((c) => c > 0).sort((a, b) => a - b);
  if (counts.length < 8) return [];
  const median = counts[Math.floor(counts.length / 2)];
  const mad = counts.map((c) => Math.abs(c - median)).sort((a, b) => a - b)[Math.floor(counts.length / 2)] || 1;
  return bins
    .filter((b) => b.count >= Math.max(6, median + 4 * mad * 1.48))
    .map((b) => ({ t0: b.t0, t1: b.t1, count: b.count, ratio: b.count / Math.max(1, median) }));
}

const fmtMonth = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
function reasonsFor(t) {
  const r = [];
  if (t.top?.long != null) r.push(`#${t.top.long + 1} in your all-time top tracks`);
  if (t.top?.medium != null) r.push(`#${t.top.medium + 1} over the last 6 months`);
  if (t.top?.short != null) r.push(`#${t.top.short + 1} over the last 4 weeks`);
  if (t.plays) r.push(`${t.plays} recent play${t.plays > 1 ? 's' : ''} seen`);
  if (t.mood && t.clusterSame >= 2 && t.mood) r.push(`liked alongside ${t.clusterSame} other ${MOODS[t.mood].label.toLowerCase()} songs within 10 days`);
  if (t.extremity > 0.6) r.push(`a strongly ${MOODS[t.mood].label.toLowerCase()} song for your taste`);
  if (t.era && t.mood === t.era.mood) r.push(`typical of your ${t.era.label.toLowerCase()} (${fmtMonth(t.era.t0)} – ${fmtMonth(t.era.t1)})`);
  if (t.burst) r.push(`liked in a burst week: ${t.burst.count} songs saved, ${t.burst.ratio.toFixed(1)}× your normal`);
  return r;
}

/** Context for the hover card: mood mix and neighbours around the moment a song was liked. */
export function eraContext(model, t, radius = 14 * DAY) {
  const near = model.tracks.filter((o) => Math.abs(o.addedAt - t.addedAt) <= radius);
  const mix = Object.fromEntries(MOOD_KEYS.map((k) => [k, 0]));
  let tot = 0;
  for (const o of near) if (o.mem) for (const k of MOOD_KEYS) { mix[k] += o.mem[k] * o.listenW; tot += o.mem[k] * o.listenW; }
  for (const k of MOOD_KEYS) mix[k] = tot ? mix[k] / tot : 0;
  const neighbours = near.filter((o) => o !== t).sort((a, b) => b.impact - a.impact).slice(0, 4);
  return { count: near.length, mix, neighbours };
}

export const moodColor = (t) => (t.mood ? MOODS[t.mood].color : UNKNOWN_COLOR);

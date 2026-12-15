import { getAccessToken } from './auth.js';

const API = 'https://api.spotify.com/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ApiError extends Error {
  constructor(message, status, kind) { super(message); this.status = status; this.kind = kind; }
}

/** Web API call with token refresh and the two kinds of 429 the docs describe. */
export async function api(path, { method = 'GET', body, retries = 4 } = {}) {
  let token = await getAccessToken();
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !refreshed) { refreshed = true; token = await getAccessToken(true); continue; }
    if (res.status === 429) {
      const text = await res.text();
      if (text.includes('QUOTA_EXCEEDED')) throw new ApiError('Spotify quota for this app is used up for now. Try again later.', 429, 'quota');
      if (attempt >= retries) throw new ApiError('Spotify is rate-limiting this app. Try again in a minute.', 429, 'rate');
      const ra = Number(res.headers.get('Retry-After'));
      await sleep((ra > 0 ? ra : 2 ** attempt) * 1000 + 250);
      continue;
    }
    if (res.status === 204) return null;
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!res.ok) throw new ApiError(json?.error?.message || res.statusText || `HTTP ${res.status}`, res.status);
    return json;
  }
}

function pickImage(images, target) {
  if (!images?.length) return null;
  const sorted = [...images].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (sorted.find((i) => (i.width || 0) >= target) || sorted[sorted.length - 1]).url;
}

export function normalizeTrack(t, addedAt) {
  if (!t?.id || t.is_local) return null;
  const imgs = t.album?.images;
  return {
    id: t.id,
    uri: t.uri,
    name: t.name,
    artists: (t.artists || []).map((a) => a.name),
    album: t.album?.name || '',
    releaseDate: t.album?.release_date || '',
    image: pickImage(imgs, 280),
    thumb: pickImage(imgs, 60),
    addedAt: Date.parse(addedAt),
    durationMs: t.duration_ms,
    url: t.external_urls?.spotify,
    explicit: !!t.explicit,
  };
}

/** Every Liked Song, with the moment it was liked. */
export async function fetchLikedSongs(onProgress) {
  const first = await api('/me/tracks?limit=50&offset=0');
  const total = first.total;
  const pages = [first];
  onProgress?.(first.items.length, total);
  const offsets = [];
  for (let o = 50; o < total; o += 50) offsets.push(o);
  let done = first.items.length;
  const worker = async () => {
    while (offsets.length) {
      const o = offsets.shift();
      const page = await api(`/me/tracks?limit=50&offset=${o}`);
      pages.push(page);
      done += page.items.length;
      onProgress?.(done, total);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const seen = new Set();
  const tracks = [];
  for (const p of pages) for (const it of p.items) {
    const t = normalizeTrack(it.track, it.added_at);
    if (t && !seen.has(t.id)) { seen.add(t.id); tracks.push(t); }
  }
  return tracks;
}

/** Listening signals. The Web API has no play counts, so we combine what it does give. */
export async function fetchListeningSignals() {
  const top = new Map(); // id -> { short, medium, long } rank (0 = most played)
  const terms = ['short_term', 'medium_term', 'long_term'];
  const results = await Promise.allSettled(terms.map((t) => api(`/me/top/tracks?time_range=${t}&limit=50`)));
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') { console.warn('top tracks', terms[i], r.reason); return; }
    r.value.items.forEach((t, rank) => {
      const e = top.get(t.id) || {};
      e[terms[i].split('_')[0]] = rank;
      top.set(t.id, e);
    });
  });
  let recent = [];
  try {
    const r = await api('/me/player/recently-played?limit=50');
    recent = r.items.map((it) => ({ id: it.track?.id, at: Date.parse(it.played_at) })).filter((x) => x.id);
  } catch (e) { console.warn('recently played', e); }
  return { top, plays: mergePlayHistory(recent) };
}

/**
 * Recently-played only covers the last 50 plays, so every visit adds what it sees to a
 * history kept in this browser. Counts grow more meaningful the more the app is used.
 */
function mergePlayHistory(recent) {
  const KEY = 'moodline.plays';
  const hist = JSON.parse(localStorage.getItem(KEY) || '{}');
  for (const { id, at } of recent) {
    const list = (hist[id] ||= []);
    if (!list.includes(at)) list.push(at);
  }
  try { localStorage.setItem(KEY, JSON.stringify(hist)); } catch { /* storage full: keep in memory only */ }
  const counts = new Map();
  for (const [id, list] of Object.entries(hist)) counts.set(id, list.length);
  return counts;
}

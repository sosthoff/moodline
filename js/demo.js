// Made-up library for trying the app without logging in. Every name here is invented.
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const ADJ = ['Neon', 'Velvet', 'Hollow', 'Golden', 'Paper', 'Silent', 'Electric', 'Midnight', 'Glass', 'Wild', 'Quiet', 'Burning', 'Northern', 'Faded', 'Lucky', 'Cold', 'Crimson', 'Slow', 'Endless', 'Sugar'];
const NOUN = ['Harbor', 'Echoes', 'Summer', 'Rooms', 'Satellites', 'Rain', 'Coast', 'Static', 'Hearts', 'Motel', 'Lanterns', 'Tides', 'Avenue', 'Ghosts', 'Gardens', 'Signals', 'Weather', 'Machines', 'Waves', 'Bridges'];
const ARTISTS = ['The Lumen Club', 'Mara Vey', 'Kites Over Oslo', 'Juniper & Ash', 'Low Orbit', 'Sable Coast', 'Ines Calloway', 'Parallel Youth', 'Ottoline', 'Brass Atlas', 'Night Swimmer', 'Fen Harlow', 'Polar Ghosts', 'Dune Theory', 'Ruby Lantern'];

export function demoData() {
  const r = rng(42);
  const now = Date.now();
  const DAY = 864e5;
  const start = now - 6.2 * 365 * DAY;
  // Life phases: [length in days, valence, energy, likes per day]
  const phases = [[160, 0.7, 0.75, 0.5], [120, 0.55, 0.35, 0.35], [90, 0.25, 0.3, 1.1], [200, 0.45, 0.55, 0.3], [140, 0.78, 0.8, 0.9], [110, 0.3, 0.8, 0.7],
    [180, 0.62, 0.3, 0.4], [70, 0.2, 0.22, 1.4], [220, 0.55, 0.6, 0.3], [130, 0.8, 0.65, 0.8], [160, 0.4, 0.4, 0.35], [100, 0.28, 0.75, 0.9], [150, 0.7, 0.4, 0.5], [90, 0.75, 0.85, 1.0]];
  const tracks = [], features = new Map(), top = new Map(), plays = new Map();
  let t = start, i = 0;
  while (t < now) {
    for (const [len, v, e, rate] of phases) {
      const end = Math.min(now, t + len * DAY);
      while (t < end) {
        t += (-Math.log(1 - r()) / rate) * DAY;
        if (t >= end) break;
        const id = `demo${String(i++).padStart(18, '0')}`;
        const name = `${ADJ[Math.floor(r() * ADJ.length)]} ${NOUN[Math.floor(r() * NOUN.length)]}`;
        tracks.push({ id, uri: `spotify:track:${id}`, name, artists: [ARTISTS[Math.floor(r() * ARTISTS.length)]], album: `${NOUN[Math.floor(r() * NOUN.length)]} (Demo)`,
          releaseDate: String(new Date(t).getFullYear()), image: null, thumb: null, addedAt: t, durationMs: 150000 + r() * 120000, url: null, explicit: false });
        const jitter = () => (r() - 0.5) * 0.38;
        features.set(id, { valence: Math.min(0.98, Math.max(0.02, v + jitter())), energy: Math.min(0.98, Math.max(0.02, e + jitter())), danceability: r(), acousticness: r(), tempo: 80 + r() * 90 });
        const roll = r();
        if (roll < 0.02) top.set(id, { long: Math.floor(r() * 50) });
        else if (roll < 0.035 && now - t < 200 * DAY) top.set(id, { short: Math.floor(r() * 50), medium: Math.floor(r() * 50) });
        else if (roll < 0.05) top.set(id, { medium: Math.floor(r() * 50) });
        if (r() < 0.08) plays.set(id, 1 + Math.floor(r() * 6));
      }
      if (t >= now) break;
    }
  }
  return { tracks, features, signals: { top, plays } };
}

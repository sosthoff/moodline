import { CONFIG } from './config.js';
import { login, logout, handleCallback, isLoggedIn, needsNewScopes, getAccessToken, getClientId, setClientId, redirectUri } from './auth.js';
import { fetchLikedSongs, fetchListeningSignals } from './spotify.js';
import { buildModel, fetchAudioFeatures, eraContext, MOODS, MOOD_KEYS, moodColor } from './mood.js';
import { EmotionGraph } from './graph.js';
import { Player } from './player.js';
import { demoData } from './demo.js';
import { MobileView, isPhone } from './mobile.js';

// Spotify does not accept "localhost" redirect URIs; it wants the loopback IP.
if (location.hostname === 'localhost') location.replace(location.href.replace('//localhost', '//127.0.0.1'));

const $ = (id) => document.getElementById(id);
const DAY = 864e5;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FEAT_PREF = 'moodline.useFeatures';

let model, graph, player, mobile, current = null, started = false;

// ---------- landing ----------
function showLanding(error) {
  $('landing').classList.remove('hidden');
  $('loading').classList.add('hidden');
  $('app').classList.add('hidden');
  $('clientIdRow').classList.toggle('hidden', !!CONFIG.clientId);
  $('clientId').value = getClientId();
  $('redirectUri').textContent = redirectUri();
  const pref = localStorage.getItem(FEAT_PREF);
  $('useFeatures').checked = pref == null ? CONFIG.useAudioFeatures : pref === '1';
  if (error) { $('landingError').textContent = error; $('landingError').classList.remove('hidden'); }
}
$('useFeatures').addEventListener('change', (e) => localStorage.setItem(FEAT_PREF, e.target.checked ? '1' : '0'));
$('loginBtn').addEventListener('click', () => {
  const id = $('clientId').value.trim() || CONFIG.clientId;
  if (!/^[0-9a-f]{32}$/i.test(id)) { showLanding('Enter the 32-character Client ID of your Spotify app first.'); $('clientId').focus(); return; }
  setClientId(id);
  login();
});
$('demoBtn').addEventListener('click', () => runDemo());
$('logoutBtn').addEventListener('click', () => { logout(); location.href = location.pathname; });
$('resetZoom').addEventListener('click', () => graph?.animateTo(graph.full));

// ---------- loading steps ----------
const STEPS = {};
function step(key, label) {
  let li = STEPS[key];
  if (!li) { li = document.createElement('li'); li.innerHTML = '<span></span><span></span>'; $('steps').append(li); STEPS[key] = li; }
  for (const other of Object.values(STEPS)) if (other !== li && other.classList.contains('active')) { other.classList.remove('active'); other.classList.add('done'); }
  li.className = 'active';
  li.firstChild.textContent = label;
  return {
    progress: (n, total) => { li.lastChild.textContent = total ? `${n.toLocaleString()} / ${total.toLocaleString()}` : ''; },
    done: (note) => { li.className = 'done'; if (note) li.lastChild.textContent = note; },
    warn: (note) => { li.className = 'warn'; li.lastChild.textContent = note; },
  };
}

async function runLive() {
  $('landing').classList.add('hidden');
  $('loading').classList.remove('hidden');
  const s1 = step('liked', 'Reading your Liked Songs');
  const tracks = await fetchLikedSongs(s1.progress);
  if (!tracks.length) throw new Error('Your Liked Songs library is empty, so there is nothing to map yet.');
  s1.done(`${tracks.length.toLocaleString()} songs`);

  const s2 = step('listen', 'Weighing what you actually play');
  const signals = await fetchListeningSignals();
  s2.done(`${signals.top.size} top · ${signals.plays.size} played`);

  let features = new Map();
  const useFeatures = (localStorage.getItem(FEAT_PREF) ?? (CONFIG.useAudioFeatures ? '1' : '0')) === '1';
  if (useFeatures) {
    const s3 = step('mood', 'Reading the mood of each song');
    features = await fetchAudioFeatures(tracks.map((t) => t.id), s3.progress);
    const pct = Math.round((features.size / tracks.length) * 100);
    if (pct < 30) s3.warn(`only ${pct}% found, titles used for the rest`); else s3.done(`${pct}% matched`);
  } else {
    step('mood', 'Reading moods from titles').done('audio features off');
  }

  const s4 = step('build', 'Finding your emotional eras');
  model = buildModel(tracks, features, signals);
  s4.done(`${model.eras.length} eras · ${model.severe.length} high-impact songs`);
  await new Promise((r) => setTimeout(r, 350));
  await showApp({ demo: false });
}

async function runDemo() {
  const { tracks, features, signals } = demoData();
  model = buildModel(tracks, features, signals);
  await showApp({ demo: true });
}

// ---------- app ----------
async function showApp({ demo }) {
  if (isPhone()) return showPhone({ demo });
  document.body.classList.add('in-app');
  $('landing').classList.add('hidden');
  $('loading').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('demoBadge').classList.toggle('hidden', !demo);
  $('logoutBtn').textContent = demo ? 'Exit demo' : 'Log out';
  renderHeader();
  updateLayoutMode();

  graph = new EmotionGraph($('graph'), { onHover, onSelect: (t) => playTrack(t) });
  graph.setData(model);

  player = new Player({ getToken: () => getAccessToken(), onTrack: onPlayerTrack, embedHost: $('embedHost'), demo });
  player.onPaused = (p) => { $('playBtn').textContent = p ? '▶' : '❚❚'; };
  player.onError = (e) => { $('modeNote').textContent = `Playback failed: ${e.message}`; };
  player.onNeedGesture = () => $('soundToast').classList.remove('hidden');
  player.onUnlocked = () => $('soundToast').classList.add('hidden');
  renderDock(null);

  const first = model.severe[0]; // most recent high-impact song
  if (first) setNow(first, true);

  const mode = await player.init();
  // Start right away with the latest high-impact song. If the browser blocks sound until the
  // first click or key press, the player waits and the sound toast asks for one.
  if (first) playTrack(first, { auto: true });
  $('modeNote').textContent = {
    sdk: 'Playing in this browser via Spotify Web Playback.',
    embed: `Using Spotify's embed player${player.sdkError ? ` (${player.sdkError})` : ''}.`,
    demo: 'Demo mode: no audio, the graph follows along.',
    none: 'Playback unavailable in this browser.',
  }[mode];
}

// Phones get their own view: a reel of spells, then a vertical scroll-to-play timeline.
async function showPhone({ demo }) {
  document.body.classList.add('in-app', 'phone');
  for (const id of ['landing', 'loading', 'app']) $(id).classList.add('hidden');
  $('mobile').classList.remove('hidden');
  player = new Player({ getToken: () => getAccessToken(), onTrack: onPlayerTrack, embedHost: null, demo });
  mobile = new MobileView($('mobile'), {
    model, cardHTML, demo,
    onPlay: (t) => playTrack(t, { hover: true }),
    onToggle: () => player.toggle(),
    onLogout: () => { logout(); location.href = location.pathname; },
    onUseSpotifyApp: async () => { if (await player.tryConnect()) { mobile.setMode(player); if (current) playTrack(current, { hover: true }); } },
  });
  player.embedHost = mobile.embedHost;
  player.onPaused = (p) => mobile.setPaused(p);
  player.onError = (e) => mobile.setNote(`Playback failed: ${e.message}`);
  player.onNeedGesture = () => mobile.setNote('Tap anywhere to turn the sound on.');
  player.onUnlocked = () => mobile.setMode(player);
  await player.init({ preferConnect: true });
  mobile.setMode(player);
}

function renderHeader() {
  const s = model.stats;
  const years = (model.tMax - model.tMin) / (365.25 * DAY);
  const dominant = MOOD_KEYS.map((k) => [k, model.tracks.filter((t) => t.mood === k).length]).sort((a, b) => b[1] - a[1])[0];
  $('stats').innerHTML = [
    [s.total.toLocaleString(), 'liked songs'],
    [years >= 1 ? `${years.toFixed(1)} yrs` : `${Math.round(years * 12)} mo`, 'of history'],
    [model.eras.length, 'emotional eras'],
    [model.severe.length, 'high-impact songs'],
    [dominant ? MOODS[dominant[0]].label : '–', 'most common mood'],
    [`${Math.round((s.featureCount / s.total) * 100)}%`, 'mood from audio'],
  ].map(([v, l]) => `<div><b>${esc(v)}</b>${esc(l)}</div>`).join('');
  $('legend').innerHTML = MOOD_KEYS.map((k) => `<span><i style="background:${MOODS[k].color};color:${MOODS[k].color}"></i>${MOODS[k].label} <em>${MOODS[k].hint}</em></span>`).join('');
}

// Ultra-wide (21:9, 32:9) and very large screens get a docked detail column.
function updateLayoutMode() {
  const ultra = innerWidth >= 2200 || (innerWidth >= 1900 && innerWidth / innerHeight >= 2.1);
  document.body.classList.toggle('ultrawide', ultra);
}
addEventListener('resize', updateLayoutMode);

// ---------- details ----------
function fmtDate(t) { return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }); }
function ago(t) {
  const d = (Date.now() - t) / DAY;
  if (d < 1) return 'today';
  if (d < 31) return `${Math.round(d)} days ago`;
  if (d < 365) return `${Math.round(d / 30.4)} months ago`;
  const y = Math.floor(d / 365.25), m = Math.round((d - y * 365.25) / 30.4);
  return `${y} year${y > 1 ? 's' : ''}${m ? ` ${m} mo` : ''} ago`;
}
const pct = (x) => `${Math.round(x * 100)}%`;
function meter(label, val, color) {
  if (val == null) return '';
  return `<span>${label}</span><div class="meter"><i style="width:${pct(val)};background:${color}"></i></div><span>${pct(val)}</span>`;
}

function cardHTML(t, { forDock = false } = {}) {
  const col = moodColor(t);
  const ctx = eraContext(model, t);
  const art = t.image ? `background-image:url('${esc(t.image)}')` : `background:linear-gradient(135deg, ${col}, #1a1a28)`;
  const mood = t.mood ? `<span class="chip mood" style="background:${col}">${MOODS[t.mood].label}</span>` : '<span class="chip">Mood unknown</span>';
  const impact = t.severe ? '<span class="chip impact">High impact</span>' : `<span class="chip">Impact ${Math.round(t.impactNorm * 100)}</span>`;
  const playedChip = t.top || t.plays ? `<span class="chip">Weight ×${t.listenW.toFixed(1)}</span>` : '';
  const why = (t.reasons && t.reasons.length) ? `<div class="section"><h4>Why it stands out</h4><ul class="why">${t.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : '';
  const mix = MOOD_KEYS.map((k) => `<i style="width:${pct(ctx.mix[k])};background:${MOODS[k].color}"></i>`).join('');
  const era = t.era ? `<b style="color:${MOODS[t.era.mood].color}">${esc(t.era.label)}</b> <small style="opacity:.6">${t.era.lift.toFixed(1)}× your usual</small> · ` : '';
  const neigh = ctx.neighbours.map((o) => `<div><i style="background:${moodColor(o)}"></i><span>${esc(o.name)} <small>· ${esc(o.artists[0] || '')}</small></span></div>`).join('');
  const src = {
    features: 'Mood from sound (valence, energy), relative to your own taste.',
    lexicon: 'Mood guessed from the title only.',
  }[t.src] || 'No mood data for this song.';
  return `
    <div class="card-head">
      <div class="card-art" style="${art}"></div>
      <div>
        <div class="card-title">${esc(t.name)}</div>
        <div class="card-artist">${esc(t.artists.join(', '))}${t.album ? ` · ${esc(t.album)}` : ''}</div>
        <div class="card-when">Liked ${fmtDate(t.addedAt)}<br><span style="opacity:.6">${ago(t.addedAt)}</span></div>
      </div>
    </div>
    <div class="chips">${mood}${impact}${playedChip}</div>
    <div class="meters">${meter('Valence', t.v, '#ffd27a')}${meter('Energy', t.e, '#ff7a8f')}${forDock ? meter('Dance', t.dance, '#42e0bd') + meter('Acoustic', t.acoustic, '#8a8dff') : ''}</div>
    ${why}
    <div class="section"><h4>That era · ${ctx.count} songs liked within 2 weeks</h4>
      <div class="era-line">${era}${t.era ? esc(rangeText(t.era)) : 'No single dominant mood'}</div>
      <div class="mixbar">${mix}</div>
      <div class="neigh">${neigh || '<small style="color:var(--muted)">Nothing else liked around then.</small>'}</div>
    </div>
    <div class="src">${src}</div>
    <div class="click-hint">${current?.id === t.id ? 'Now playing' : 'Keep hovering to play'}</div>`;
}
function rangeText(e) {
  const f = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  return `${f(e.t0)} – ${f(e.t1)}`;
}

// Hovering a song for a moment switches the music to it. The short delay keeps a mouse
// sweeping across the graph from firing a burst of song changes.
const HOVER_PLAY_MS = 550;
let hoverTimer = null;
function onHover(t, x, y) {
  clearTimeout(hoverTimer);
  if (t && t !== current) hoverTimer = setTimeout(() => {
    playTrack(t, { hover: true });
    document.querySelectorAll('.click-hint').forEach((el) => { el.textContent = 'Now playing'; });
  }, HOVER_PLAY_MS);
  showCard(t, x, y);
}
function showCard(t, x, y) {
  const tip = $('tip');
  if (document.body.classList.contains('ultrawide')) { renderDock(t || current); return; }
  if (!t) { tip.classList.add('hidden'); return; }
  tip.innerHTML = cardHTML(t);
  tip.classList.remove('hidden');
  const stage = $('graph').getBoundingClientRect();
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x + 24, top = y - h / 2;
  if (left + w > stage.width - 12) left = x - w - 24;
  top = Math.max(8, Math.min(stage.height - h - 8, top));
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function renderDock(t) {
  const dock = $('dock');
  if (!t) {
    dock.innerHTML = `<div class="dock-empty"><div class="card-title" style="margin-bottom:10px">Your emotional history</div>
      Newest songs are on the left; the further right, the further back. Higher means brighter, lower means heavier.
      Bigger dots are songs you play more. The glowing ones are your high-impact songs: played a lot, strongly felt, and liked in a wave of the same mood.<br><br>Hover any song for its story.</div>`;
    return;
  }
  dock.innerHTML = cardHTML(t, { forDock: true });
}

// ---------- playback ----------
function queueAfter(t) {
  // Keep the journey going: after this song, continue back through the high-impact songs.
  const older = model.severe.filter((s) => s.addedAt < t.addedAt);
  return older.length ? older : model.severe.filter((s) => s !== t);
}
function playTrack(t, { hover = false } = {}) {
  started = true;
  player.play(t, queueAfter(t));
  setNow(t, false);
  if (!hover) graph?.focusTrack(t); // never pan the graph out from under the mouse
}
function setNow(t, preview) {
  current = t;
  graph?.setPlaying(preview ? null : t.id);
  $('nowArt').style.backgroundImage = t.image ? `url('${t.image}')` : `linear-gradient(135deg, ${moodColor(t)}, #1a1a28)`;
  $('nowTitle').textContent = t.name;
  $('nowSub').innerHTML = `${esc(t.artists.join(', '))} · liked ${esc(ago(t.addedAt))}${t.mood ? ` · <span style="color:${moodColor(t)}">${MOODS[t.mood].label}</span>` : ''}${t.era ? ` · ${esc(t.era.label)}` : ''}`;
  $('playBtn').textContent = preview ? '▶' : '❚❚';
  if (document.body.classList.contains('ultrawide')) renderDock(t);
  mobile?.setCurrent(t);
}
function onPlayerTrack({ id, paused }) {
  $('playBtn').textContent = paused ? '▶' : '❚❚';
  const t = model.tracks.find((x) => x.id === id);
  if (t && t !== current) { setNow(t, false); graph?.focusTrack(t); }
}
function stepSevere(dir) {
  const list = model.severe; // newest first
  if (!list.length) return;
  let i = current ? list.findIndex((s) => s.id === current.id) : -1;
  if (i === -1 && current) i = list.findIndex((s) => s.addedAt < current.addedAt) - (dir > 0 ? 1 : 0);
  const next = list[Math.max(0, Math.min(list.length - 1, i + dir))];
  playTrack(next);
}
$('prevBtn').addEventListener('click', () => stepSevere(-1));
$('nextBtn').addEventListener('click', () => stepSevere(1));
$('playBtn').addEventListener('click', () => {
  if (!started && current) return playTrack(current);
  player?.toggle();
});
for (const ev of ['pointerdown', 'keydown', 'touchstart']) addEventListener(ev, () => player?.unlock(), { capture: true });
addEventListener('keydown', (e) => {
  if (!model || $('app').classList.contains('hidden') || e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight') { e.preventDefault(); stepSevere(1); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); stepSevere(-1); }
  if (e.key === ' ') { e.preventDefault(); $('playBtn').click(); }
});

// ?debug exposes the model in the console, for tuning the weighting.
if (new URLSearchParams(location.search).has('debug')) Object.defineProperty(window, 'moodline', { get: () => model });

// ---------- boot ----------
(async () => {
  try {
    await handleCallback();
    if (new URLSearchParams(location.search).has('demo')) return runDemo();
    // Logged in with an older set of scopes: renew straight away. Spotify only shows its consent
    // screen again for the new scopes, then sends the visitor back here.
    if (needsNewScopes() && getClientId()) { logout(); return login(); }
    if (isLoggedIn()) return await runLive();
    showLanding();
  } catch (e) {
    console.error(e);
    if (e.status === 403) {
      // Personal-tier Spotify apps only serve the owner plus up to five people added by hand.
      logout();
      return showLanding('Spotify has not let you in yet. This Moodline runs as a personal Spotify app, so only people its owner has added can use it (Spotify allows five). Ask the person who sent you the link to add the email address of your Spotify account, exactly as it is in your Spotify settings, then log in again. Until then, try the demo.');
    }
    showLanding(e.message || String(e));
  }
})();

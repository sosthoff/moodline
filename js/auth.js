import { CONFIG } from './config.js';

const AUTHORIZE = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const STORE = 'moodline.auth';
const PKCE = 'moodline.pkce';

export const SCOPES = [
  'user-library-read',          // Liked Songs + added_at
  'user-read-recently-played',  // recent plays -> listening weight
  'user-top-read',              // top tracks (4 weeks / 6 months / all time) -> listening weight
  'streaming',                  // Web Playback SDK (Premium)
  'user-read-email',            // the Web Playback SDK refuses tokens without these two
  'user-read-private',          //   ("Invalid token scopes"); the app reads neither
  'user-read-playback-state',
  'user-modify-playback-state',
].join(' ');

export const getClientId = () => localStorage.getItem('moodline.clientId') || CONFIG.clientId || '';
export const setClientId = (id) => localStorage.setItem('moodline.clientId', id.trim());
// Spotify rejects "localhost"; main.js moves the page to 127.0.0.1 before we get here.
export const redirectUri = () => `${location.origin}/`;

function randomString(n) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => chars[x % chars.length]).join('');
}
async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export async function login() {
  const verifier = randomString(64);
  const state = randomString(16);
  sessionStorage.setItem(PKCE, JSON.stringify({ verifier, state }));
  const params = new URLSearchParams({
    client_id: getClientId(),
    response_type: 'code',
    redirect_uri: redirectUri(),
    state,
    code_challenge_method: 'S256',
    code_challenge: await challengeFor(verifier),
    scope: SCOPES,
  });
  location.assign(`${AUTHORIZE}?${params}`);
}

const cleanUrl = () => history.replaceState(null, '', location.pathname);

/** Finishes the redirect from Spotify. Returns true when a new token was stored. */
export async function handleCallback() {
  const q = new URLSearchParams(location.search);
  if (q.get('error')) { cleanUrl(); throw new Error(`Spotify login did not complete (${q.get('error')}).`); }
  const code = q.get('code');
  if (!code) return false;
  const saved = JSON.parse(sessionStorage.getItem(PKCE) || 'null');
  cleanUrl();
  sessionStorage.removeItem(PKCE);
  if (!saved || saved.state !== q.get('state')) throw new Error('Login state did not match. Please log in again.');
  const tok = await tokenRequest({
    client_id: getClientId(),
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    code_verifier: saved.verifier,
  });
  store(tok);
  return true;
}

async function tokenRequest(body) {
  const res = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error_description || json.error || `Token request failed (${res.status})`);
    err.code = json.error;
    throw err;
  }
  return json;
}

function store(tok, previous = {}) {
  const data = {
    scopes: previous.scopes || SCOPES, // what this login was granted, to spot outdated logins
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || previous.refresh_token,
    expires_at: Date.now() + (tok.expires_in || 3600) * 1000,
  };
  localStorage.setItem(STORE, JSON.stringify(data));
  return data;
}

const read = () => JSON.parse(localStorage.getItem(STORE) || 'null');
export const isLoggedIn = () => !!read()?.refresh_token || !!read()?.access_token;
/** A login made before the app asked for its current scopes has to be renewed once. */
export const needsNewScopes = () => isLoggedIn() && read().scopes !== SCOPES;
export function logout() { localStorage.removeItem(STORE); }

let refreshing = null;
export async function getAccessToken(force = false) {
  const cur = read();
  if (!cur) throw new Error('Not logged in');
  if (!force && cur.expires_at - 60_000 > Date.now()) return cur.access_token;
  if (!cur.refresh_token) throw new Error('Session expired. Please log in again.');
  refreshing ??= tokenRequest({ client_id: getClientId(), grant_type: 'refresh_token', refresh_token: cur.refresh_token })
    .then((tok) => store(tok, cur).access_token)
    .catch((e) => { if (e.code === 'invalid_grant') logout(); throw e; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

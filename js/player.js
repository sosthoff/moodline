import { api } from './spotify.js';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(s);
  });
}

/**
 * Plays in the browser through the Web Playback SDK (Spotify Premium).
 * Without Premium it falls back to Spotify's embed player, which plays whatever the
 * visitor's own Spotify web session allows (often 30-second previews).
 * In demo mode nothing is played; the UI just follows along.
 */
export class Player {
  constructor({ getToken, onTrack, embedHost, demo = false }) {
    this.getToken = getToken;
    this.onTrack = onTrack;
    this.embedHost = embedHost;
    this.mode = demo ? 'demo' : 'none';
    this.paused = true;
  }

  async init({ preferConnect = false } = {}) {
    if (this.mode === 'demo') return this.mode;
    // On phones, play through the Spotify app when it is reachable (Spotify Connect): full
    // quality, keeps playing with the screen locked, and needs no tap to start.
    if (preferConnect && await this.tryConnect()) return this.mode;
    try { await this._initSdk(); this.mode = 'sdk'; }
    catch (e) {
      console.warn('Web Playback SDK unavailable, using embed player:', e.message);
      this.sdkError = e.message;
      try { await this._initEmbed(); this.mode = 'embed'; } catch (e2) { console.warn(e2); this.mode = 'none'; }
    }
    return this.mode;
  }

  /** Switches to a Spotify app on this account (preferably this phone) if one is reachable. */
  async tryConnect() {
    try {
      const { devices = [] } = (await api('/me/player/devices')) || {};
      const usable = devices.filter((d) => !d.is_restricted && d.name !== 'Moodline');
      const dev = usable.find((d) => d.is_active && d.type === 'Smartphone') || usable.find((d) => d.type === 'Smartphone') || usable.find((d) => d.is_active);
      if (!dev) return false;
      this.mode = 'connect';
      this.deviceId = dev.id;
      this.deviceName = dev.name;
      this._pollConnect();
      return true;
    } catch (e) { console.warn('Spotify Connect unavailable', e); return false; }
  }

  /** Connect sends no events, so the page asks now and then what is playing. */
  _pollConnect() {
    clearInterval(this.poll);
    this.poll = setInterval(async () => {
      if (document.hidden || this.mode !== 'connect') return;
      try {
        const s = await api('/me/player');
        if (!s?.item) return;
        this.paused = !s.is_playing;
        this.onPaused?.(this.paused);
        this.onTrack?.({ id: s.item.linked_from?.id || s.item.id, uri: s.item.uri, paused: this.paused });
      } catch { /* keep trying */ }
    }, 5000);
  }

  _initSdk() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Web Playback SDK did not become ready')), 12000);
      const fail = (e) => { clearTimeout(timer); this.sdk?.disconnect(); this.sdk = null; reject(new Error(e?.message || String(e))); };
      window.onSpotifyWebPlaybackSDKReady = () => {
        const p = new window.Spotify.Player({ name: 'Moodline', getOAuthToken: (cb) => this.getToken().then(cb), volume: 0.7 });
        this.sdk = p;
        p.addListener('ready', ({ device_id }) => { clearTimeout(timer); this.deviceId = device_id; resolve(); });
        p.addListener('account_error', (e) => fail({ message: `Spotify Premium is needed for full playback (${e.message})` }));
        p.addListener('initialization_error', fail);
        p.addListener('authentication_error', fail);
        p.addListener('playback_error', (e) => console.warn('playback error', e));
        p.addListener('autoplay_failed', () => { this.blocked = true; this.unlocked = false; this.onNeedGesture?.(); });
        p.addListener('player_state_changed', (s) => {
          if (!s) return;
          this.paused = s.paused;
          const ct = s.track_window?.current_track;
          if (ct) this.onTrack?.({ id: ct.linked_from?.id || ct.id, uri: ct.linked_from?.uri || ct.uri, paused: s.paused });
        });
        p.connect().then((ok) => { if (!ok) fail({ message: 'Could not connect the Web Playback SDK' }); });
      };
      loadScript('https://sdk.scdn.co/spotify-player.js').catch(fail);
    });
  }

  async _initEmbed() {
    this.iframeApi = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Embed player did not load')), 10000);
      window.onSpotifyIframeApiReady = (IFrameAPI) => { clearTimeout(timer); resolve(IFrameAPI); };
      loadScript('https://open.spotify.com/embed/iframe-api/v1').catch(reject);
    });
  }

  /**
   * Browsers only allow sound after the visitor has clicked, tapped or pressed a key on the
   * page once. We try right away; if that is blocked, the first interaction anywhere unlocks it.
   */
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;
    if (this.mode === 'sdk') { this.sdk.activateElement?.(); if (this.blocked) this.sdk.resume(); }
    if (this.mode === 'embed' && this.blocked) this.embed?.play();
    this.blocked = false;
    this.onUnlocked?.();
  }

  play(track, queue = []) {
    const uris = [track, ...queue].map((t) => t.uri).slice(0, 50);
    if (this.mode === 'sdk') {
      this.sdk.activateElement?.();
      this.onTrack?.({ id: track.id, uri: track.uri, paused: false, optimistic: true });
      return api(`/me/player/play?device_id=${this.deviceId}`, { method: 'PUT', body: { uris } })
        .catch((e) => { console.warn(e); this.onError?.(e); });
    }
    if (this.mode === 'connect') {
      this.paused = false;
      this.onTrack?.({ id: track.id, uri: track.uri, paused: false, optimistic: true });
      return api(`/me/player/play?device_id=${this.deviceId}`, { method: 'PUT', body: { uris } })
        .catch((e) => { console.warn(e); this.onError?.(e); });
    }
    if (this.mode === 'embed') {
      if (!this.embed) {
        const el = document.createElement('div');
        this.embedHost.replaceChildren(el);
        this.iframeApi.createController(el, { uri: track.uri, width: '100%', height: 80 }, (ctrl) => {
          this.embed = ctrl;
          ctrl.addListener('ready', () => {
            ctrl.play();
            // The embed gives no "blocked" event; if it is still paused shortly after, ask for a click.
            setTimeout(() => { if (this.paused && !this.unlocked) { this.blocked = true; this.onNeedGesture?.(); } }, 1500);
          });
          ctrl.addListener('playback_update', (e) => { this.paused = e.data.isPaused; this.onPaused?.(this.paused); });
        });
      } else {
        this.embed.loadUri(track.uri);
        this.embed.play();
      }
    }
    this.paused = false;
    this.onTrack?.({ id: track.id, uri: track.uri, paused: false });
    return Promise.resolve();
  }

  toggle() {
    if (this.mode === 'sdk') return this.sdk.togglePlay();
    if (this.mode === 'connect') {
      this.paused = !this.paused;
      this.onPaused?.(this.paused);
      return api(`/me/player/${this.paused ? 'pause' : 'play'}?device_id=${this.deviceId}`, { method: 'PUT' }).catch((e) => console.warn(e));
    }
    if (this.mode === 'embed') return this.embed?.togglePlay();
    this.paused = !this.paused;
    this.onPaused?.(this.paused);
  }
}

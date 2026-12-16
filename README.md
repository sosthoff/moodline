# Moodline

Your Spotify **Liked Songs** as an emotional timeline. Each song sits at the moment you liked it
(newest on the left, reverse chronology), at the height of its mood, sized by how much you play it.
High-impact songs glow, and the app starts by playing your most recent one.

Live: **https://moodline-9rj.pages.dev**

## Run it

```bash
python3 -m http.server 5173 --bind 127.0.0.1
```

Open http://127.0.0.1:5173 (not `localhost`: Spotify rejects localhost redirect URIs).
Click **Try with demo data** to see it without a Spotify login.

## Connect Spotify

1. Create an app at https://developer.spotify.com/dashboard (Web API + Web Playback SDK).
2. Add the Redirect URI `http://127.0.0.1:5173/` (exactly, with the trailing slash).
3. While the app is in the Personal tier, add each person who will log in under *User Management*.
4. Put the Client ID in `js/config.js` (it is public by design; PKCE uses no client secret).
   With no Client ID there, the start screen asks for one.

The live site's Redirect URI is `https://moodline-9rj.pages.dev/`. For another host, register `https://your-domain/` too.

**Who can use it:** while the Spotify app is in the Personal tier, only the owner plus up to 5 people added
under *User Management* (full name + the exact email of their Spotify account) get data. Everyone else can
authorize but then gets `403`, which Moodline explains on its start screen. Opening it to everyone needs
Spotify's Business tier: a registered business, business verification and approval of the integration.

## Deploy

```bash
./deploy.sh
```

Uploads `index.html`, `css/` and `js/` to the Cloudflare Pages project `moodline`. Needs `npx wrangler login` once.

## How the model works

Spotify's Web API gives the date each song was liked, but no mood data and no play counts, so:

| Signal | Source |
|---|---|
| When | `added_at` from `GET /me/tracks` |
| Mood (valence, energy) | ReccoBeats audio features by Spotify ID (opt-out on the start screen). Fallback: a word list over song and album titles, marked as a guess in the UI |
| Listening weight | Rank in your top 50 tracks for 4 weeks / 6 months / all time (`GET /me/top/tracks`) + plays seen in `GET /me/player/recently-played`, collected in this browser across visits |

- **Mood** = quadrant of valence × energy: Euphoric, Serene, Turbulent, Melancholic. Valence and energy are
  ranked against your own library first, so moods are relative to your taste, not a global average.
- **Cluster weight** = how much similar-mood music you liked within ±10 days (Gaussian similarity in mood space, scaled by listening weight).
- **Impact** = listening weight^0.85 × cluster weight × (0.45 + how far the mood is from neutral).
- **Spells (eras)** = runs of 3+ weeks where one mood is clearly above your own usual share of it
  (shown as e.g. "Melancholic spell · 2.1× usual").
- **High-impact songs** = the defining songs of each spell: liked inside it, in its mood, ranked by impact and by how
  well they match the weeks around them. Songs outside any spell, or in another mood than their spell, are never
  highlighted. Every spell gets one first; the strongest spells then get a second (6–40 in total, spaced out).
- **Burst weeks** = weeks with far more likes than usual, marked on the mood-mix strip.

## On phones

Narrow or touch screens get their own view:

- **Spell reel** first: one full-screen card per spell, newest first. Swipe sideways; each card plays its defining song.
- **Vertical timeline**: time runs down the screen (scroll down = back in time), mood runs across (heavy left,
  bright right). Spells are coloured chapters with a pinned header. A needle across the screen plays whatever song
  it rests on when scrolling stops, and scrolling snaps gently onto defining songs. Tap the bottom sheet for details.
- **Playback** goes through the Spotify app on the phone when it is reachable (Spotify Connect: full songs, keeps
  playing with the screen locked). Otherwise the in-browser player or the embed. "Use the Spotify app" opens the
  app; on returning, Moodline switches playback over to it.
- Installable to the home screen (web app manifest and icons).

## Playback

With Spotify Premium, audio plays in the page through the Web Playback SDK, and Spotify continues
back through your high-impact songs. Without Premium, Spotify's embed player is used.
The Web Playback SDK may not be used commercially without Spotify's written approval.

## Controls

Playback starts by itself with your latest high-impact song (browsers may hold sound until your first click or key press).
Hover a song for its story; keep hovering and it starts playing. Scroll to zoom, drag to pan, double-click to reset.
Add `?debug` to the URL to inspect the model in the console as `moodline`.
← → move between high-impact songs; space pauses. On ultra-wide screens the song details dock in a column on the right.

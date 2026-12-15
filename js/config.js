// Paste your Spotify app's Client ID here, or enter it on the start screen
// (it is then kept in this browser's localStorage).
export const CONFIG = {
  clientId: '78e541d643f04487847dcb1d78785fe1',
  // Mood source. When true, the app asks ReccoBeats (a free third-party service,
  // https://reccobeats.com) for valence/energy of each liked track, by Spotify track ID,
  // because Spotify's Web API no longer offers audio features. Users can switch it off
  // on the start screen; the app then estimates mood from song and album titles only.
  useAudioFeatures: true,
};

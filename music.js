const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
// The audio comes from SoundCloud, because YouTube blocks requests from hosting servers.
// "preview" formats are 30-second samples of subscriber-only songs, so they are excluded.
const BASE_ARGS = ['--no-playlist', '--no-warnings', '-f', 'bestaudio[format_id!*=preview]/best[format_id!*=preview]'];
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];
const SOUNDCLOUD_HOSTS = ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com'];

// Spotify has no audio to stream, so read the song's name and find it on SoundCloud.
async function spotifySearchTerms(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; bot)' },
    signal: AbortSignal.timeout(10_000)
  });
  const html = await res.text();
  const meta = (name) => html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];
  const title = meta('og:title');
  if (!title) throw new Error('Could not read that Spotify track');
  return `${title} ${meta('music:musician_description') || ''}`
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .trim();
}

// A YouTube link is only used to learn the song's name.
async function youtubeSearchTerms(url) {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) throw new Error('Could not read that YouTube link');
  const { title } = await res.json();
  // Drop "(Official Video)", "[4K Remaster]" and the like, which narrow the search too much.
  return title.replace(/[([][^)\]]*(official|video|audio|lyric|remaster|4k|hd)[^)\]]*[)\]]/gi, '').trim();
}

// Several results, because many popular songs are locked and have to be skipped.
const search = (terms) => `scsearch8:${terms}`;

async function toTarget(input) {
  if (!/^https?:\/\//i.test(input)) return search(input);
  const { hostname, pathname } = new URL(input);
  if (hostname === 'open.spotify.com' && pathname.includes('/track/')) {
    return search(await spotifySearchTerms(input));
  }
  if (YOUTUBE_HOSTS.includes(hostname)) return search(await youtubeSearchTerms(input));
  if (SOUNDCLOUD_HOSTS.includes(hostname)) return input;
  throw new Error('Only SoundCloud, YouTube and Spotify track links are supported');
}

// Runs yt-dlp and parses the JSON it prints. With -i it skips locked results, and still
// exits with an error when it skipped any, so the output decides whether it worked.
async function dumpJson(args) {
  const stdout = await new Promise((resolve, reject) => {
    execFile(
      YTDLP,
      [...BASE_ARGS, '-i', '--dump-single-json', ...args],
      { timeout: 45_000, maxBuffer: 20 * 1024 * 1024 },
      (err, out, errOut) => (out.trim() ? resolve(out) : reject(new Error(errOut.trim() || err?.message)))
    );
  });
  return JSON.parse(stdout);
}

async function findTrack(input) {
  const data = await dumpJson(['--', await toTarget(input)]);
  const found = data?.entries ? data.entries.find(Boolean) : data;
  if (!found) throw new Error('No playable results');
  return { id: String(found.id), title: found.title, url: found.webpage_url };
}

// The next song from SoundCloud's recommendations, skipping played and locked ones.
async function findRelated(track, played) {
  const page = `${track.url.split('?')[0]}/recommended`;
  const data = await dumpJson(['--flat-playlist', '--playlist-end', '15', '--', page]);
  for (const next of data?.entries ?? []) {
    if (played.has(String(next.id))) continue;
    try {
      return await findTrack(next.url);
    } catch (err) {
      console.error('Skipped a related track:', err.message);
    }
  }
  throw new Error('No related track found');
}

// Returns the yt-dlp process; its stdout is the audio.
function openAudio(url) {
  // yt-dlp saves pieces of the song in its working folder under fixed names. A skipped song leaves
  // its pieces behind, and a shared folder would let the next song play them.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'song-'));
  const child = spawn(YTDLP, [...BASE_ARGS, '--quiet', '-o', '-', '--', url], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('close', () => fs.rm(cwd, { recursive: true, force: true }, () => {}));
  child.on('error', (err) => console.error('yt-dlp failed to start:', err.message));
  child.stderr.on('data', (data) => console.error('yt-dlp:', data.toString().trim()));
  return child;
}

module.exports = { findTrack, findRelated, openAudio };

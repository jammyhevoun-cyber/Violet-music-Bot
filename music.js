const { execFile, spawn } = require('child_process');

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
// yt-dlp needs a JavaScript runtime for YouTube; use the Node running the bot.
const BASE_ARGS = ['--js-runtimes', `node:${process.execPath}`, '--no-playlist', '--no-warnings', '-f', 'bestaudio/best'];
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];

// Spotify has no audio to stream, so read the song's name and find it on YouTube.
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

async function toTarget(input) {
  if (!/^https?:\/\//i.test(input)) return `ytsearch1:${input}`;
  const { hostname, pathname } = new URL(input);
  if (hostname === 'open.spotify.com' && pathname.includes('/track/')) {
    return `ytsearch1:${await spotifySearchTerms(input)}`;
  }
  if (YOUTUBE_HOSTS.includes(hostname)) return input;
  throw new Error('Only YouTube links and Spotify track links are supported');
}

async function findTrack(input) {
  const target = await toTarget(input);
  const stdout = await new Promise((resolve, reject) => {
    execFile(
      YTDLP,
      [...BASE_ARGS, '--dump-single-json', '--', target],
      { timeout: 45_000, maxBuffer: 20 * 1024 * 1024 },
      (err, out, errOut) => (err ? reject(new Error(errOut.trim() || err.message)) : resolve(out))
    );
  });
  const data = JSON.parse(stdout);
  const video = data.entries ? data.entries[0] : data;
  if (!video) throw new Error('No results');
  return { title: video.title, url: video.webpage_url };
}

// Returns the yt-dlp process; its stdout is the audio.
function openAudio(url) {
  const child = spawn(YTDLP, [...BASE_ARGS, '--quiet', '-o', '-', '--', url], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', (err) => console.error('yt-dlp failed to start:', err.message));
  child.stderr.on('data', (data) => console.error('yt-dlp:', data.toString().trim()));
  return child;
}

module.exports = { findTrack, openAudio };

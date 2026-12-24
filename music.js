const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
// yt-dlp needs a JavaScript runtime for YouTube; use the Node running the bot.
const BASE_ARGS = ['--js-runtimes', `node:${process.execPath}`, '--no-playlist', '--no-warnings', '-f', 'bestaudio/best'];

// YouTube blocks many hosting servers unless the request is signed in. YOUTUBE_COOKIES holds a
// cookies.txt export, either as is or base64-encoded (which survives single-line inputs).
const cookies = process.env.YOUTUBE_COOKIES?.trim();
if (cookies) {
  const text = cookies.includes('\t') ? cookies : Buffer.from(cookies, 'base64').toString('utf8');
  if (text.includes('\t')) {
    // A private directory; yt-dlp writes refreshed cookies back to the file.
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yt-')), 'cookies.txt');
    fs.writeFileSync(file, `# Netscape HTTP Cookie File\n${text}\n`, { mode: 0o600 });
    BASE_ARGS.push('--cookies', file);
  } else {
    console.error('YOUTUBE_COOKIES is not a cookies.txt export; ignoring it.');
  }
}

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

// Runs yt-dlp and parses the JSON it prints.
async function dumpJson(args) {
  const stdout = await new Promise((resolve, reject) => {
    execFile(
      YTDLP,
      [...BASE_ARGS, '--dump-single-json', ...args],
      { timeout: 45_000, maxBuffer: 20 * 1024 * 1024 },
      (err, out, errOut) => (err ? reject(new Error(errOut.trim() || err.message)) : resolve(out))
    );
  });
  return JSON.parse(stdout);
}

async function findTrack(input) {
  const data = await dumpJson(['--', await toTarget(input)]);
  const video = data.entries ? data.entries[0] : data;
  if (!video) throw new Error('No results');
  return { id: video.id, title: video.title, url: video.webpage_url };
}

// The next song from YouTube's mix for this track, skipping ones already played.
async function findRelated(track, played) {
  const mix = `https://www.youtube.com/watch?v=${track.id}&list=RD${track.id}`;
  const data = await dumpJson(['--yes-playlist', '--flat-playlist', '--playlist-end', '25', '--', mix]);
  const next = data.entries?.find((video) => !played.has(video.id));
  if (!next) throw new Error('No related track found');
  return { id: next.id, title: next.title, url: `https://www.youtube.com/watch?v=${next.id}` };
}

// Returns the yt-dlp process; its stdout is the audio.
function openAudio(url) {
  const child = spawn(YTDLP, [...BASE_ARGS, '--quiet', '-o', '-', '--', url], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', (err) => console.error('yt-dlp failed to start:', err.message));
  child.stderr.on('data', (data) => console.error('yt-dlp:', data.toString().trim()));
  return child;
}

module.exports = { findTrack, findRelated, openAudio };

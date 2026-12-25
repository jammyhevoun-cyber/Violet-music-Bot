const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
// The audio comes from YouTube, with SoundCloud as the backup because YouTube sometimes blocks
// hosting servers. yt-dlp needs a JavaScript runtime for YouTube, and Node is already here.
// "preview" formats are 30-second samples of subscriber-only songs, so they are excluded.
// YouTube often asks hosting servers to "confirm you're not a bot"; its embedded player usually
// gets through, so it is asked too. The default players still cover videos that can't be embedded.
const BASE_ARGS = ['--no-playlist', '--no-warnings', '--js-runtimes', 'node', '--extractor-args', 'youtube:player_client=default,web_embedded', '-f', 'bestaudio[format_id!*=preview]/18/best[format_id!*=preview]'];
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];
const SOUNDCLOUD_HOSTS = ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com'];

// The cookies.txt of a signed-in (spare) Google account gets past YouTube's bot check.
// The variable holds the file's text, or that text in base64.
function readCookies(value = '') {
  const isCookieFile = (text) => text.split('\n').some((line) => /youtube\.com\t/.test(line) && line.split('\t').length === 7);
  const text = [value, Buffer.from(value, 'base64').toString()].map((v) => v.replaceAll('\r', '')).find(isCookieFile);
  if (value && !text) console.error('YOUTUBE_COOKIES ignored: it is not a cookies.txt file with youtube.com cookies.');
  if (!text) return null;
  console.log('Using YouTube cookies.');
  return `# Netscape HTTP Cookie File\n${text}\n`;
}
const COOKIES = readCookies(process.env.YOUTUBE_COOKIES);

// yt-dlp rewrites its cookie file, so every run gets its own copy in its own folder.
function cookieArgs(dir) {
  if (!COOKIES) return [];
  const file = path.join(dir, 'cookies.txt');
  fs.writeFileSync(file, COOKIES, { mode: 0o600 });
  return ['--cookies', file];
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'song-'));
const removeDir = (dir) => fs.rm(dir, { recursive: true, force: true }, () => {});

// Spotify's audio is protected, so read the song's name and search for it.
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

// The song's name, for finding it on SoundCloud when YouTube refuses the link.
async function youtubeSearchTerms(url) {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) throw new Error('Could not read that YouTube link');
  const { title } = await res.json();
  // Drop "(Official Video)", "[4K Remaster]" and the like, which narrow the search too much.
  return title.replace(/[([][^)\]]*(official|video|audio|lyric|remaster|4k|hd)[^)\]]*[)\]]/gi, '').trim();
}

// Runs yt-dlp and parses the JSON it prints. With -i it skips locked results, and still
// exits with an error when it skipped any, so what it found decides whether it worked.
async function dumpJson(args) {
  const dir = tempDir();
  try {
    return await new Promise((resolve, reject) => {
      execFile(
        YTDLP,
        [...BASE_ARGS, ...cookieArgs(dir), '-i', '--dump-single-json', ...args],
        { timeout: 45_000, maxBuffer: 20 * 1024 * 1024 },
        (err, out, errOut) => {
          let data = null;
          try {
            data = JSON.parse(out);
          } catch {} // nothing usable was printed
          if (data?.entries ? data.entries.some(Boolean) : data) return resolve(data);
          reject(new Error(errOut.trim() || err?.message || 'No playable results'));
        }
      );
    });
  } finally {
    removeDir(dir);
  }
}

// The first playable track at a link or search.
async function lookUp(target) {
  const data = await dumpJson(['--playlist-items', '1:8', '--', target]);
  const found = data?.entries ? data.entries.find(Boolean) : data;
  if (!found) throw new Error('No playable results');
  const { title, webpage_url: url, duration, thumbnail } = found;
  return { id: String(found.id), title, url, duration, thumbnail };
}

// Tries YouTube first. The backup is marked, since it can be a different version of the song.
async function youtubeOrSoundcloud(target, terms) {
  try {
    return await lookUp(target);
  } catch (err) {
    console.error('YouTube failed, trying SoundCloud:', err.message);
    // Several results, because many popular songs are locked and have to be skipped.
    const track = await lookUp(`scsearch8:${await terms()}`);
    return { ...track, title: `${track.title} (SoundCloud version, YouTube failed)` };
  }
}

async function findTrack(input) {
  const byName = (terms) => youtubeOrSoundcloud(`ytsearch1:${terms}`, () => terms);
  if (!/^https?:\/\//i.test(input)) return byName(input);
  const { hostname, pathname } = new URL(input);
  if (hostname === 'open.spotify.com' && pathname.includes('/track/')) {
    return byName(await spotifySearchTerms(input));
  }
  if (YOUTUBE_HOSTS.includes(hostname)) return youtubeOrSoundcloud(input, () => youtubeSearchTerms(input));
  if (SOUNDCLOUD_HOSTS.includes(hostname)) return lookUp(input);
  throw new Error('Only SoundCloud, YouTube and Spotify track links are supported');
}

// The next song from YouTube's mix or SoundCloud's recommendations, skipping played and locked ones.
async function findRelated(track, played) {
  const page = YOUTUBE_HOSTS.includes(new URL(track.url).hostname)
    ? `https://www.youtube.com/watch?v=${track.id}&list=RD${track.id}`
    : `${track.url.split('?')[0]}/recommended`;
  const data = await dumpJson(['--yes-playlist', '--flat-playlist', '--playlist-end', '15', '--', page]);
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
  const cwd = tempDir();
  const child = spawn(YTDLP, [...BASE_ARGS, ...cookieArgs(cwd), '--quiet', '-o', '-', '--', url], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('close', () => removeDir(cwd));
  child.on('error', (err) => console.error('yt-dlp failed to start:', err.message));
  child.stderr.on('data', (data) => console.error('yt-dlp:', data.toString().trim()));
  return child;
}

module.exports = { findTrack, findRelated, openAudio };

const { Client, GatewayIntentBits, ActivityType, Events } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  getVoiceConnection,
  entersState,
  AudioPlayerStatus,
  VoiceConnectionStatus
} = require('@discordjs/voice');
const { findTrack, findRelated, openAudio } = require('./music');

const PREFIX = 'v!';
// The command list shown by v!help.
const HELP = {
  embeds: [{ image: { url: 'attachment://help.jpg' }, color: 0x5865f2 }],
  files: [`${__dirname}/help.jpg`]
};
// Without 24/7 the bot leaves after this long with nothing playing.
const IDLE_LEAVE_MS = 5 * 60_000;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates
  ]
});

// One player per server, so servers don't take over each other's music.
const sessions = new Map();

function getSession(guildId) {
  let session = sessions.get(guildId);
  if (!session) {
    session = {
      guildId,
      player: createAudioPlayer(),
      audio: null,
      queue: [],
      loading: 0, // v!p songs still being looked up
      adding: Promise.resolve(), // keeps looked-up songs in the order they were asked for
      picking: false, // autoplay is looking for a song
      skipped: false,
      stops: 0, // counts v!stop, so songs asked for before it are dropped
      autoplay: false,
      loop: false, // repeats the current song
      stay: false, // 24/7
      track: null, // last track started, which autoplay follows on from
      played: new Set(),
      failures: 0,
      textChannel: null, // the chat of the voice channel the bot is in
      idleTimer: null
    };
    session.player.on('error', (error) => console.error('Audio player error:', error.message));
    session.player.on(AudioPlayerStatus.Idle, (oldState) => onTrackEnd(session, oldState));
    sessions.set(guildId, session);
  }
  return session;
}

function stopAudio(session) {
  session.audio?.kill();
  session.audio = null;
}

// Every message the bot sends is an embed (needs the Embed Links permission).
function embed(text) {
  if (typeof text !== 'string') {
    const { plain, ...whole } = text; // already a whole message
    return whole;
  }
  return { embeds: [{ description: text, color: 0x5865f2 }] };
}

// The text under the voice channel's name (needs Set Voice Channel Status). null clears it.
function setVoiceStatus(guildId, status) {
  const channelId = getVoiceConnection(guildId)?.joinConfig.channelId;
  if (!channelId) return Promise.resolve();
  return client.rest
    .put(`/channels/${channelId}/voice-status`, { body: { status: status?.slice(0, 500) ?? null } })
    .catch((err) => console.error('Voice status failed:', err.message));
}

const showSong = (session) => setVoiceStatus(session.guildId, `🎶 ${session.track.title}`);

// A "Playing" message, decorated with the animated GIF.
function nowPlaying(text) {
  return {
    embeds: [{ description: text, color: 0x5865f2, thumbnail: { url: 'attachment://playing.gif' } }],
    files: [`${__dirname}/playing.gif`],
    plain: text // sent instead if the GIF is refused (no Attach Files permission)
  };
}

// Tells people what the bot did on its own: in the voice channel's chat.
async function notify(session, text) {
  try {
    await session.textChannel.send(embed(text)).catch((err) => {
      if (!text.plain) throw err;
      return session.textChannel.send(embed(text.plain));
    });
  } catch (err) {
    console.error('Message failed:', err.message);
  }
}

function startTrack(session, track) {
  clearTimeout(session.idleTimer);
  stopAudio(session);
  session.track = track;
  session.played.add(track.id);
  if (session.played.size > 50) session.played.delete(session.played.values().next().value);
  session.audio = openAudio(track.url);
  session.player.play(createAudioResource(session.audio.stdout));
  showSong(session);
}

function waitThenLeave(session) {
  clearTimeout(session.idleTimer);
  if (session.stay) return;
  session.idleTimer = setTimeout(() => {
    if (session.loading || session.picking || session.player.state.status !== AudioPlayerStatus.Idle) return;
    leave(session.guildId);
    notify(session, 'Left the voice channel because nothing was playing for 5 minutes.');
  }, IDLE_LEAVE_MS);
}

function onTrackEnd(session, oldState) {
  if (sessions.get(session.guildId) !== session) return; // the bot is leaving
  stopAudio(session);
  const { skipped } = session;
  if (session.skipped) {
    session.skipped = false;
    session.failures = 0;
  } else {
    // A track that ends almost at once did not really play.
    session.failures = oldState.resource?.playbackDuration < 5_000 ? session.failures + 1 : 0;
    if (session.track) {
      const what = session.failures ? 'Could not play' : 'Finished playing';
      // A looping song restarts quietly; failures are still reported.
      if (!session.loop || session.failures) notify(session, `${what} **${session.track.title}**.`);
    }
  }

  if (session.loop && !skipped && session.track) {
    if (session.failures < 3) return startTrack(session, session.track);
    session.loop = false;
    notify(session, 'Loop turned off because the song keeps failing.');
  }

  const next = session.queue.shift();
  if (next) {
    startTrack(session, next);
    notify(session, nowPlaying(`Playing: **${next.title}**`));
    return;
  }
  setVoiceStatus(session.guildId, null);
  whenQueueEmpty(session);
}

function whenQueueEmpty(session) {
  if (session.loading) return; // a song is on its way
  if (session.autoplay) {
    if (session.failures < 3) return playRelated(session);
    notify(session, 'Autoplay stopped because several songs failed.');
  }
  waitThenLeave(session);
}

async function playRelated(session) {
  if (!session.track) return waitThenLeave(session);
  if (session.picking) return;
  // True once the bot left or stopped, autoplay was turned off, or someone asked for a song meanwhile.
  const from = session.track;
  const outdated = () =>
    session.track !== from ||
    sessions.get(session.guildId) !== session ||
    !session.autoplay ||
    session.loading > 0 ||
    session.player.state.status !== AudioPlayerStatus.Idle;
  session.picking = true;
  try {
    const track = await findRelated(session.track, session.played);
    if (outdated()) return;
    startTrack(session, track);
    await notify(session, nowPlaying(`Autoplay: **${track.title}**`));
  } catch (err) {
    console.error('Autoplay failed:', err.message);
    if (!outdated()) {
      waitThenLeave(session);
      await notify(session, 'Autoplay could not find another song.');
    }
  } finally {
    session.picking = false;
  }
}

function leave(guildId) {
  const session = sessions.get(guildId);
  if (session) {
    clearTimeout(session.idleTimer);
    sessions.delete(guildId); // songs still being looked up are dropped
    session.player.stop(true);
    stopAudio(session);
  }
  const connection = getVoiceConnection(guildId);
  if (!connection) return;
  // Clear the status while still in the channel; afterwards it needs Manage Channels.
  const cleared = setVoiceStatus(guildId, null);
  Promise.race([cleared, new Promise((resolve) => setTimeout(resolve, 2_000))]).then(() => {
    // Someone may have asked the bot back in the meantime.
    if (!sessions.has(guildId) && connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
  });
}

function connect(channel) {
  const existing = getVoiceConnection(channel.guild.id);
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: channel.guild.id,
    adapterCreator: channel.guild.voiceAdapterCreator
  });
  if (connection !== existing) {
    connection.on('error', (err) => console.error('Voice connection error:', err.message));
    // Kicked from the channel: leave cleanly unless Discord is only moving the bot.
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000)
        ]);
      } catch {
        if (connection.state.status === VoiceConnectionStatus.Destroyed) return;
        const session = sessions.get(channel.guild.id);
        if (session?.stay) {
          connection.rejoin();
          notify(session, 'I was disconnected. Rejoining because 24/7 is on.');
        } else {
          leave(channel.guild.id);
          if (session) notify(session, 'I was disconnected from the voice channel.');
        }
      }
    });
  }
  return connection;
}

// A reply can fail (missing permission, deleted message); log it and keep running.
// Answers go to the voice channel's chat. Outside a voice channel, reply where the command was typed.
function reply(message, text, channel = sessions.get(message.guild.id)?.textChannel ?? message.member?.voice?.channel) {
  const sent = channel && channel.id !== message.channel.id ? channel.send(embed(text)) : message.reply(embed(text));
  return sent
    .catch((err) => {
      if (!text.plain) throw err;
      return reply(message, text.plain, channel);
    })
    .catch((err) => console.error('Reply failed:', err.message));
}

// Joins the author's voice channel. Returns the session, or null after telling them why not.
async function join(message) {
  const channel = message.member?.voice?.channel;
  if (!channel) {
    await reply(message, 'Join a voice channel first!');
    return null;
  }

  const session = getSession(message.guild.id);
  session.textChannel = channel;
  try {
    const from = getVoiceConnection(channel.guild.id)?.joinConfig.channelId;
    if (from && from !== channel.id) await setVoiceStatus(channel.guild.id, null); // moving
    const connection = connect(channel);
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    if (sessions.get(message.guild.id) !== session) return null; // v!l while connecting
    connection.subscribe(session.player);
    if (session.player.state.status === AudioPlayerStatus.Idle) waitThenLeave(session);
    else if (from !== channel.id) showSong(session);
    return session;
  } catch (err) {
    console.error('Join failed:', err.message);
    leave(message.guild.id);
    await reply(message, 'Could not join your voice channel. Check that I can Connect and Speak there.');
    return null;
  }
}

async function play(message, input) {
  if (!input) return reply(message, 'Type `v!p` followed by a song name or a SoundCloud, YouTube or Spotify link.');

  const session = await join(message);
  if (!session) return;
  session.loading++;
  const { stops } = session;
  // Look up right away, but add to the queue in the order the songs were asked for.
  const lookup = findTrack(input);
  lookup.catch(() => {}); // handled below, once earlier songs are in
  session.adding = session.adding.then(() => addTrack(session, message, lookup, stops));
  await session.adding;
}

async function addTrack(session, message, lookup, stops) {
  let track;
  try {
    track = await lookup;
  } catch (err) {
    console.error('Play failed:', err.message);
  }
  session.loading--;
  if (sessions.get(session.guildId) !== session) return; // v!l while looking up

  const idle = session.player.state.status === AudioPlayerStatus.Idle;
  if (stops !== session.stops) {
    if (idle && !session.loading) waitThenLeave(session);
  } else if (!track) {
    reply(message, 'Could not play that. Try another link or song name.');
    if (idle) whenQueueEmpty(session);
  } else if (idle) {
    session.failures = 0;
    startTrack(session, track);
    reply(message, nowPlaying(`Playing: **${track.title}**`));
  } else {
    session.queue.push(track);
    reply(message, `Added to queue (#${session.queue.length}): **${track.title}**`);
  }
}

async function skip(message) {
  const session = sessions.get(message.guild.id);
  if (!session || session.player.state.status === AudioPlayerStatus.Idle) {
    return reply(message, 'Nothing is playing.');
  }
  await reply(message, `Skipped **${session.track.title}**.`);
  if (session.player.state.status === AudioPlayerStatus.Idle) return; // it ended meanwhile
  session.skipped = true;
  session.player.stop(true);
}

// Stops the music and empties the queue, but stays in the voice channel.
async function stop(message) {
  const session = sessions.get(message.guild.id);
  const idle = !session || session.player.state.status === AudioPlayerStatus.Idle;
  if (idle && !session?.loading && !session?.picking) return reply(message, 'Nothing is playing.');

  session.stops++;
  session.queue = [];
  session.track = null; // gives autoplay nothing to follow on from
  session.loop = false;
  if (!idle) {
    session.skipped = true;
    session.player.stop(true);
  }
  waitThenLeave(session);
  await reply(message, 'Stopped the music and cleared the queue.');
}

async function toggleAutoplay(message) {
  const session = getSession(message.guild.id);
  session.autoplay = !session.autoplay;
  session.failures = 0;
  await reply(message, `Autoplay is **${session.autoplay ? 'on' : 'off'}**.`);
  const idle = session.player.state.status === AudioPlayerStatus.Idle;
  if (session.autoplay && idle && !session.loading && getVoiceConnection(message.guild.id)) {
    await playRelated(session);
  }
}

async function toggleLoop(message) {
  const session = getSession(message.guild.id);
  session.loop = !session.loop;
  await reply(message, `Loop is **${session.loop ? 'on' : 'off'}**.`);
}

async function toggleStay(message) {
  let session = sessions.get(message.guild.id);
  if (!session?.stay || !getVoiceConnection(message.guild.id)) {
    session = await join(message);
    if (!session) return;
    session.stay = true;
    clearTimeout(session.idleTimer);
  } else {
    session.stay = false;
    if (session.player.state.status === AudioPlayerStatus.Idle) waitThenLeave(session);
  }
  await reply(message, `24/7 is **${session.stay ? 'on' : 'off'}**.`);
}

client.once(Events.ClientReady, () => {
  console.log(`Logged in as ${client.user.tag}!`);
  client.user.setActivity('Made by ahsahav', { type: ActivityType.Playing });
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;

  const [first, ...words] = message.content.trim().split(/\s+/);
  if (!first.toLowerCase().startsWith(PREFIX)) return;
  const command = first.slice(PREFIX.length).toLowerCase();

  if (command === 'help') await reply(message, HELP);
  if (command === 'join') {
    if (await join(message)) await reply(message, 'Joined your voice channel.');
  }
  if (command === 'p') await play(message, words.join(' '));
  if (command === 's') await skip(message);
  if (command === 'stop') await stop(message);
  if (command === 'loop') await toggleLoop(message);
  if (command === 'auto') await toggleAutoplay(message);
  if (command === '247') await toggleStay(message);
  if (command === 'l') {
    const channel = sessions.get(message.guild.id)?.textChannel; // forgotten by leave()
    leave(message.guild.id);
    await reply(message, 'Left the voice channel.', channel ?? message.member?.voice?.channel);
  }
});

client.on('error', (err) => console.error('Discord client error:', err.message));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

if (!process.env.BOT_TOKEN) {
  console.error('BOT_TOKEN is not set. Add it as a variable on the service that runs the bot.');
  process.exit(1);
}

client.login(process.env.BOT_TOKEN).catch((err) => {
  console.error('Login failed:', err.message);
  if (err.message.includes('disallowed intents')) {
    console.error('Turn on Message Content Intent under Bot in the Discord Developer Portal.');
  }
  process.exit(1);
});

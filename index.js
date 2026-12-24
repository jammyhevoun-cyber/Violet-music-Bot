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
const { findTrack, openAudio } = require('./music');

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
    session = { player: createAudioPlayer(), audio: null, request: 0 };
    session.player.on('error', (error) => console.error('Audio player error:', error.message));
    session.player.on(AudioPlayerStatus.Idle, () => stopAudio(session));
    sessions.set(guildId, session);
  }
  return session;
}

function stopAudio(session) {
  session.audio?.kill();
  session.audio = null;
}

function leave(guildId) {
  const session = sessions.get(guildId);
  if (session) {
    session.request++; // cancels a !play that is still loading
    session.player.stop(true);
    stopAudio(session);
    sessions.delete(guildId);
  }
  getVoiceConnection(guildId)?.destroy();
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
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) leave(channel.guild.id);
      }
    });
  }
  return connection;
}

// A reply can fail (missing permission, deleted message); log it and keep running.
function reply(message, text) {
  return message.reply(text).catch((err) => console.error('Reply failed:', err.message));
}

async function play(message, input) {
  const channel = message.member?.voice?.channel;
  if (!channel) return reply(message, 'Join a voice channel first!');
  if (!input) return reply(message, 'Type `!play` followed by a song name, YouTube link or Spotify track link.');

  const session = getSession(message.guild.id);
  const request = ++session.request;
  // True once a newer !play or a !stop has replaced this one.
  const outdated = () => request !== session.request;

  try {
    const track = await findTrack(input);
    if (outdated()) return;

    const connection = connect(channel);
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    if (outdated()) return;

    stopAudio(session);
    session.audio = openAudio(track.url);
    connection.subscribe(session.player);
    session.player.play(createAudioResource(session.audio.stdout));
    return reply(message, `Playing: **${track.title}**`);
  } catch (err) {
    if (outdated()) return;
    console.error('Play failed:', err.message);
    if (session.player.state.status === AudioPlayerStatus.Idle) leave(message.guild.id);
    return reply(message, 'Could not play that. Try another link or song name.');
  }
}

client.once(Events.ClientReady, () => {
  console.log(`Logged in as ${client.user.tag}!`);
  client.user.setActivity('Made by ahsahav', { type: ActivityType.Playing });
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;

  const [command, ...words] = message.content.trim().split(/\s+/);

  if (command === '!play') await play(message, words.join(' '));

  if (command === '!stop') {
    leave(message.guild.id);
    await reply(message, 'Stopped and left the voice channel.');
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

const { Client, GatewayIntentBits, ActivityType } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  StreamType,
  getVoiceConnection
} = require('@discordjs/voice');
const play = require('play-dl');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates
  ]
});

const player = createAudioPlayer();

// A reply can fail (missing permission, deleted message); log it and keep running.
function reply(message, text) {
  return message.reply(text).catch((err) => console.error('Reply failed:', err.message));
}

client.on('error', (err) => console.error('Discord client error:', err.message));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}!`);
  client.user.setActivity('Made by ahsahav', { type: ActivityType.Playing });
});

async function resolveQuery(input) {
  if (input.includes('open.spotify.com/track/')) {
    const info = await play.spotify(input);
    const artists = info.artists?.map((a) => a.name).join(' ') || '';
    return `${info.name} ${artists}`.trim();
  }
  return input;
}

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  if (message.content.startsWith('!play ')) {
    const rawInput = message.content.slice(6).trim();
    const channel = message.member?.voice?.channel;
    if (!channel) return reply(message, 'Join a voice channel first!');
    if (!rawInput) return reply(message, 'Paste a YouTube or Spotify URL.');

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator
    });
    if (connection.listenerCount('error') === 0) {
      connection.on('error', (err) => console.error('Voice connection error:', err.message));
    }

    try {
      const target = await resolveQuery(rawInput);
      const source =
        play.yt_validate(target) === 'video'
          ? await play.stream(target)
          : await play.stream(
              (await play.search(target, { limit: 1 }))[0].url
            );

      const resource = createAudioResource(source.stream, {
        inputType: source.type ?? StreamType.Arbitrary
      });

      player.play(resource);
      connection.subscribe(player);
      reply(message, `Playing: **${target}**`);
    } catch (err) {
      console.error(err);
      reply(message, 'Could not stream that URL right now (host/source block or invalid link).');
    }
  }

  if (message.content === '!stop') {
    player.stop();
    const connection = getVoiceConnection(message.guild.id);
    if (connection) connection.destroy();
    reply(message, 'Stopped and left the voice channel.');
  }
});

player.on('error', (error) => {
  console.error('Audio player error:', error.message);
});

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

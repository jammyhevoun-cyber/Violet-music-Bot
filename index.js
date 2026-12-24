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
    if (!channel) return message.reply('Join a voice channel first!');
    if (!rawInput) return message.reply('Paste a YouTube or Spotify URL.');

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator
    });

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
      message.reply(`Playing: **${target}**`);
    } catch (err) {
      console.error(err);
      message.reply('Could not stream that URL right now (host/source block or invalid link).');
    }
  }

  if (message.content === '!stop') {
    player.stop();
    const connection = getVoiceConnection(message.guild.id);
    if (connection) connection.destroy();
    message.reply('Stopped and left the voice channel.');
  }
});

player.on('error', (error) => {
  console.error('Audio player error:', error.message);
});

client.login(process.env.BOT_TOKEN MTU4NTYwOTM1MDk0NzI3ODg2MA.G8MbXZ.J7-DFxS_G2_lFuqSoOZ5dyrUgtC916Kj7teStA);

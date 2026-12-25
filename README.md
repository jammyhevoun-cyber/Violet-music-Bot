# T3zzY-music-Bot

| Command | What it does |
| --- | --- |
| `v!help` | Shows the command list (needs **Attach Files**) |
| `v!join` | Joins your voice channel |
| `v!p <song name, or a SoundCloud, YouTube or Spotify track link>` | Plays it, or adds it to the queue if a song is playing |
| `v!s` | Skips to the next song |
| `v!stop` | Stops the music and clears the queue, without leaving |
| `v!l` | Leaves the voice channel and clears the queue |
| `v!loop` | Turns repeating the current song on or off |
| `v!auto` | Turns autoplay of related songs on or off |
| `v!247` | Turns 24/7 on or off |

The bot posts in the chat of its voice channel when a song finishes, autoplay picks or fails, or it leaves or is
disconnected. Replies to commands go there too, all as embeds, so the bot needs **Embed Links**.

While a song plays, its name shows as the voice channel's status, which needs **Set Voice Channel Status**.
The "Playing" message shows the song's photo, a timer that moves every 5 seconds, and a button for every command.

With 24/7 off, the bot leaves after 5 minutes with nothing playing. Settings reset when the bot
leaves or restarts.

Set the `BOT_TOKEN` variable and turn on **Message Content Intent** in the Discord Developer Portal.

A YouTube link plays that video's audio. Song names and Spotify links are searched on YouTube, since
Spotify's own audio is protected. If YouTube refuses, the bot plays a SoundCloud match and says so.

YouTube often refuses hosting servers ("Sign in to confirm you're not a bot"). To get past that, set
`YOUTUBE_COOKIES` to the contents of a `cookies.txt` exported from a **spare** Google account, since YouTube
may block it: sign in to YouTube in a private window, open `youtube.com/robots.txt`, export the cookies with a
cookies.txt browser extension, then close the window.

Railway builds the bot from the `Dockerfile`. To run it on your own computer, install
[yt-dlp](https://github.com/yt-dlp/yt-dlp) and Node 22.12 or newer, then `npm install && npm start`.

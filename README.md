# T3zzY-music-Bot

| Command | What it does |
| --- | --- |
| `r!join` | Joins your voice channel |
| `r!p <song name, YouTube link or Spotify track link>` | Plays it |
| `r!l` | Leaves the voice channel |
| `r!auto` | Turns autoplay of related songs on or off |
| `r!247` | Turns 24/7 on or off |

With 24/7 off, the bot leaves after 5 minutes with nothing playing. Settings reset when the bot
leaves or restarts.

Set the `BOT_TOKEN` variable and turn on **Message Content Intent** in the Discord Developer Portal.

If YouTube answers "Sign in to confirm you're not a bot", set `YOUTUBE_COOKIES` to a `cookies.txt`
export from a spare Google account (base64-encoded if your input box is a single line).

Railway builds the bot from the `Dockerfile`. To run it on your own computer, install
[yt-dlp](https://github.com/yt-dlp/yt-dlp) and Node 22.12 or newer, then `npm install && npm start`.

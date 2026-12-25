FROM node:22-bookworm-slim

# yt-dlp fetches the audio from SoundCloud.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
  && pip3 install --no-cache-dir --break-system-packages "yt-dlp[default]" \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY index.js music.js help.jpg playing.gif ./

CMD ["node", "index.js"]

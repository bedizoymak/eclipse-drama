FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV DATA_DIR=/data/db MEDIA_DIR=/data/media PORT=8080
VOLUME /data
EXPOSE 8080
CMD ["node", "server.mjs"]

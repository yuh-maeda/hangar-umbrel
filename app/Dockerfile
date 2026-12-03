FROM node:22-alpine

RUN apk add --no-cache aria2 tini ca-certificates

WORKDIR /app
COPY package.json server.js ./
COPY public ./public

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    DOWNLOAD_DIR=/downloads \
    GAMES_SUBDIR=Jogos

# usuário "node" (uid 1000) = mesmo dono das pastas do umbrelOS
RUN mkdir -p /data /downloads && chown -R node:node /data /downloads
USER node

EXPOSE 3000 6885 6885/udp
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.js"]

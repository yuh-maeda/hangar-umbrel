FROM node:22-alpine

RUN apk add --no-cache aria2 tini ca-certificates

# 7-Zip oficial: o pacote do Alpine vem sem suporte a RAR
# (xz: o descompactador do BusyBox não abre o arquivo x64)
RUN set -e; apk add --no-cache --virtual .xz xz; \
    case "$(apk --print-arch)" in \
      x86_64) A=x64; SUM=2b539cf067b2ad48e1baa5093dbaa8818b73542d1222a0ffde9dc5f2922ea62e ;; \
      aarch64) A=arm64; SUM=edcc408aacce77da5223728f2eceb5e9f6dc713b8a9df934ad21e2a7f7560627 ;; \
      *) echo "arquitetura sem suporte"; exit 1 ;; \
    esac; \
    wget -qO /tmp/7z.tar.xz "https://github.com/ip7z/7zip/releases/download/26.06/7z2606-linux-$A.tar.xz"; \
    echo "$SUM  /tmp/7z.tar.xz" | sha256sum -c -; \
    xz -dc /tmp/7z.tar.xz | tar -x -C /tmp 7zzs; \
    install -m 755 /tmp/7zzs /usr/local/bin/7zz; \
    rm /tmp/7z.tar.xz /tmp/7zzs; apk del .xz

WORKDIR /app
COPY package.json server.js extract.js catalog.js played.js ./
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

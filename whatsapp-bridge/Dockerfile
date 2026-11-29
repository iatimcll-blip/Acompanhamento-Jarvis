FROM node:20-bookworm-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium \
    fonts-liberation \
    fonts-noto-color-emoji \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnss3 \
    libpango-1.0-0 \
    libx11-6 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
  && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV WPP_AUTH_DIR=/data/.wwebjs_auth

RUN mkdir -p /data/.wwebjs_auth && chown node:node /data/.wwebjs_auth /app

COPY --chown=node:node package*.json ./
RUN npm install --omit=dev

COPY --chown=node:node server.js wa-fiel.js ./

# O volume persistente do provedor e montado em runtime como root. O bridge
# precisa gravar a sessao do WhatsApp em /data para manter o QR autenticado.
# Chromium continua isolado com --no-sandbox no server.js.

EXPOSE 8788
CMD ["node", "server.js"]

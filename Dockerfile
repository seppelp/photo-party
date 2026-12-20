FROM node:24-slim
WORKDIR /app
# Texterkennung für analoge Fotoaufgaben (liest den Text der Karte, bleibt auf dem eigenen Server)
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-deu && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY web ./web
RUN mkdir -p /data && chown -R node:node /app /data
USER node
ENV PORT=8097 HOST=0.0.0.0 WEB_DIR=/app/web DATA_DIR=/data NODE_ENV=production NODE_NO_WARNINGS=1
EXPOSE 8097
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:8097/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.ts"]

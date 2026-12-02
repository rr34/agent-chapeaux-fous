FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium ffmpeg fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY video/src/session-render-worker.mjs video/src/session-timeline.mjs ./video/src/
COPY video/src/session-remotion/ ./video/src/session-remotion/
ENV REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium
USER node
ENTRYPOINT ["node", "video/src/session-render-worker.mjs"]

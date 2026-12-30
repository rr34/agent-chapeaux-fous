FROM node:22-bookworm-slim AS render-dependencies
WORKDIR /worker
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM python:3.12-slim-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates chromium fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir runpod==1.7.13 scipy==1.18.1 librosa==1.0.1
WORKDIR /worker
COPY --from=render-dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=render-dependencies /worker/node_modules ./node_modules
COPY video/runpod-extraction/worker.py video/runpod-extraction/audio_analysis.py video/runpod-extraction/analyser-node.mjs video/runpod-extraction/harmony.py video/runpod-extraction/audio_matte.py ./
COPY video/src/session-render-worker.mjs video/src/session-timeline.mjs ./video/src/
COPY video/src/session-remotion/ ./video/src/session-remotion/
ENV REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium
CMD ["python", "-u", "worker.py"]

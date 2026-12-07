FROM python:3.12-slim-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir runpod==1.7.13
WORKDIR /worker
COPY video/runpod-extraction/worker.py .
CMD ["python", "-u", "worker.py"]

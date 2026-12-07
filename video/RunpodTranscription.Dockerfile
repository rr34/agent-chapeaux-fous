FROM nvidia/cuda:12.9.2-cudnn-runtime-ubuntu24.04
COPY voice/requirements.txt /tmp/whisper-requirements.txt
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3-venv ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/worker \
    && /opt/worker/bin/pip install --no-cache-dir runpod==1.7.13 ctranslate2==4.9.1 -r /tmp/whisper-requirements.txt
WORKDIR /worker
COPY video/runpod-extraction/worker.py video/runpod-extraction/gpu_worker.py ./
CMD ["/opt/worker/bin/python", "-u", "gpu_worker.py"]

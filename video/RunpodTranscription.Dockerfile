FROM nvidia/cuda:12.9.2-cudnn-runtime-ubuntu24.04
COPY voice/requirements.txt /tmp/whisper-requirements.txt
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3-venv ffmpeg ca-certificates libgl1 libglib2.0-0t64 \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/worker \
    && /opt/worker/bin/pip install --no-cache-dir runpod==1.7.13 ctranslate2==4.9.1 -r /tmp/whisper-requirements.txt
RUN python3 -m venv /opt/screen-ocr \
    && /opt/screen-ocr/bin/pip install --no-cache-dir --no-deps paddlepaddle-gpu==3.3.0 \
        --index-url https://www.paddlepaddle.org.cn/packages/stable/cu129/ \
    && /opt/screen-ocr/bin/pip install --no-cache-dir paddlepaddle-gpu==3.3.0 paddleocr==3.8.0
WORKDIR /worker
COPY video/runpod-extraction/worker.py video/runpod-extraction/gpu_worker.py video/runpod-extraction/screen_ocr.py ./
CMD ["/opt/worker/bin/python", "-u", "gpu_worker.py"]

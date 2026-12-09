"""Read text from changing screen snapshots in a CUDA-only OCR subprocess."""

import json
import math
from pathlib import Path
import subprocess
import sys

DETECTION_MODEL = "PP-OCRv6_small_det"
RECOGNITION_MODEL = "PP-OCRv6_small_rec"
SAMPLE_MS = 500
MAX_OUTPUT_BYTES = 48 * 1024 ** 2


def sampled_frames(video, ffmpeg):
    import cv2
    import numpy as np

    with subprocess.Popen([
        ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
        "-i", str(video), "-map", "0:v:0", "-an", "-vf", "fps=2:start_time=0",
        "-c:v", "mjpeg", "-q:v", "2", "-threads:v", "1", "-f", "mpjpeg", "pipe:1",
    ], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        try:
            frame_index = 0
            while True:
                line = process.stdout.readline(1024)
                if not line:
                    break
                boundary = line.strip()
                if not boundary:
                    continue
                if not boundary.startswith(b"--"):
                    raise ValueError("Invalid sampled video frame boundary.")
                headers = {}
                while line := process.stdout.readline(1024).strip():
                    key, value = line.split(b":", 1)
                    headers[key.lower()] = value.strip()
                if b"content-length" not in headers:
                    break
                size = int(headers[b"content-length"])
                if not 0 < size <= 32 * 1024 ** 2:
                    raise ValueError("Sampled video frame exceeds the supported size.")
                jpeg = process.stdout.read(size)
                if len(jpeg) != size:
                    raise ValueError("Sampled video frame is incomplete.")
                image = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
                if image is None:
                    raise ValueError("Could not decode a sampled video frame.")
                yield frame_index * SAMPLE_MS, image
                frame_index += 1
            if process.wait() or not frame_index:
                raise ValueError("FFmpeg could not read the screen video.")
        finally:
            if process.poll() is None:
                process.kill()


def fingerprint(image):
    import cv2

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape
    scale = min(1, 1280 / max(height, width))
    return cv2.resize(gray, (max(1, round(width * scale)), max(1, round(height * scale))),
                      interpolation=cv2.INTER_AREA) if scale < 1 else gray


def changed(previous, current):
    import cv2
    import numpy as np

    mask = cv2.absdiff(previous, current) > 24
    if int(mask.sum()) < 24:
        return False
    # Favor localized glyph changes over small compression differences across the screen.
    total = cv2.boxFilter(mask.astype(np.float32), -1, (12, 12), normalize=False)
    return bool(np.max(total) >= 12)


def changed_snapshots(frames, focus_times=()):
    reference = None
    candidate = None
    burst_start = None
    previous = None
    emitted_ms = -1
    focus = iter(focus_times)
    target = next(focus, None)
    for ms, image in frames:
        keep_previous = False
        while target is not None and target < ms:
            keep_previous = previous is not None and previous[0] <= target
            target = next(focus, None)
        if keep_previous and previous[0] > emitted_ms:
            emitted_ms = previous[0]
            yield previous
            if candidate and candidate[0] <= emitted_ms:
                candidate = None
                burst_start = None
        previous = (ms, image)
        current = fingerprint(image)
        if reference is None:
            reference = current
            emitted_ms = ms
            yield previous
            continue
        if changed(reference, current):
            reference = current
            candidate = (ms, image)
            if burst_start is None:
                burst_start = ms
        if candidate and (ms - candidate[0] >= 750 or ms - burst_start >= 4000):
            emitted_ms = candidate[0]
            yield candidate
            candidate = None
            burst_start = None
    if candidate:
        yield candidate
        emitted_ms = candidate[0]
    if target is not None and previous and previous[0] <= target and previous[0] > emitted_ms:
        yield previous


def recognized_lines(result, width, height):
    payload = result.json["res"]
    lines = []
    for text, confidence, polygon in zip(payload["rec_texts"], payload["rec_scores"], payload["rec_polys"], strict=True):
        text = str(text)
        confidence = float(confidence)
        if not text.strip() or not math.isfinite(confidence) or not 0 <= confidence <= 1:
            continue
        text = text.replace("\x00", "").replace("\r", " ").replace("\n", " ")[:1000]
        if not text.strip():
            continue
        xs, ys = zip(*polygon)
        left, right = (max(0, min(width, round(value))) for value in (min(xs), max(xs)))
        top, bottom = (max(0, min(height, round(value))) for value in (min(ys), max(ys)))
        if left < right and top < bottom:
            lines.append({"text": text, "confidence": round(confidence, 4), "box": [left, top, right, bottom]})
    return sorted(lines, key=lambda line: (line["box"][1], line["box"][0]))


def recognize(video, output, specification, ffmpeg, engine=None):
    if engine is None:
        import paddle
        from paddleocr import PaddleOCR

        if not paddle.is_compiled_with_cuda() or paddle.device.cuda.device_count() < 1:
            raise RuntimeError("The worker requires a CUDA-enabled PaddlePaddle runtime.")
        engine = PaddleOCR(device="gpu:0", engine="paddle",
                           text_detection_model_name=DETECTION_MODEL, text_recognition_model_name=RECOGNITION_MODEL,
                           use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=False,
                           text_recognition_batch_size=16, text_det_limit_type="max",
                           text_det_limit_side_len=max(specification["width"], specification["height"]))

    width, height = specification["width"], specification["height"]
    written = 0
    signature = None
    batch = []

    with output.open("wb") as stream:
        def write(record):
            nonlocal written
            row = (json.dumps(record, ensure_ascii=True, separators=(",", ":"), allow_nan=False) + "\n").encode("ascii")
            if len(row) > 1024 ** 2:
                raise ValueError("One screen snapshot exceeds the 1 MiB text limit.")
            written += len(row)
            if written > MAX_OUTPUT_BYTES:
                raise ValueError("Screen text exceeded the 48 MiB result limit.")
            stream.write(row)

        def submit():
            nonlocal signature
            if not batch:
                return
            results = engine.predict_iter([image for _, image in batch])
            for (position, _), result in zip(batch, results, strict=True):
                lines = recognized_lines(result, width, height)
                # Compare the text past stable geometry to skip OCR duplicates from cursor changes.
                updated = tuple((line["text"], *(round(value / 8) for value in line["box"][:2])) for line in lines)
                if signature != updated:
                    if lines or signature is not None:
                        write({"sourceMs": position + specification["sourceOffsetMs"], "lines": lines})
                    signature = updated
            batch.clear()

        clock = {key: value for key, value in specification.items() if key != "focusFrames"}
        write({"version": 1, **clock, "timebase": "recording_elapsed_ms", "sampleIntervalMs": SAMPLE_MS,
               "detectionModel": DETECTION_MODEL, "recognitionModel": RECOGNITION_MODEL})
        for position, image in changed_snapshots(sampled_frames(video, ffmpeg), specification.get("focusFrames", ())):
            if image.shape[:2] != (height, width):
                raise ValueError("The screen video dimensions changed.")
            if position >= specification["durationMs"]:
                break
            batch.append((position, image))
            if len(batch) >= 4:
                submit()
        submit()


if __name__ == "__main__":
    recognize(Path(sys.argv[1]), Path(sys.argv[2]), json.loads(sys.argv[3]), sys.argv[4])

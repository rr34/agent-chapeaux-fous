"""Agent Director RunPod worker for CUDA transcription and combined extraction."""

import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from worker import MAX_SOURCE_BYTES, ExtractionError, digest, download, media_probe, put, r2_url, run_extraction

TRANSCRIPTION_MODEL = "large-v3"
TRANSCRIPTION_OUTPUTS = {"transcript": "application/json", "receipt": "application/json"}
RUNPOD_MODEL_CACHE = Path("/runpod-volume/huggingface-cache/hub")
whisper_model = None


def model_source():
    if RUNPOD_MODEL_CACHE.is_dir():
        from faster_whisper.utils import download_model
        from huggingface_hub.errors import LocalEntryNotFoundError

        try:
            snapshot = Path(download_model(TRANSCRIPTION_MODEL, cache_dir=str(RUNPOD_MODEL_CACHE), local_files_only=True))
        except LocalEntryNotFoundError:
            pass
        else:
            if all((snapshot / name).is_file() for name in ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json")):
                return str(snapshot)
    return TRANSCRIPTION_MODEL


def transcribe_audio(audio, spec):
    vocabulary = spec.get("vocabulary") or []
    if (not isinstance(vocabulary, list) or len(vocabulary) > 40
            or any(not isinstance(term, str) or len(term) > 100 for term in vocabulary)
            or len(", ".join(vocabulary)) > 500):
        raise ExtractionError("Invalid preferred spellings.")
    global whisper_model
    if whisper_model is None:
        from faster_whisper import WhisperModel

        try:
            whisper_model = WhisperModel(model_source(), device="cuda", compute_type="float16")
        except Exception:
            raise ExtractionError("Could not load Whisper large-v3 with CUDA on the GPU worker.") from None
    hints = {"hotwords": ", ".join(vocabulary)} if vocabulary else {}
    segments, info = whisper_model.transcribe(
        str(audio), beam_size=5, vad_filter=True, word_timestamps=True, **hints,
    )

    def timed(entry):
        return {"startMs": round(entry.start * 1000), "endMs": round(entry.end * 1000)}

    transcript_segments = []
    for segment in segments:
        transcript_segments.append({
            **timed(segment), "text": segment.text, "avgLogprob": segment.avg_logprob,
            "noSpeechProbability": segment.no_speech_prob,
            "words": [
                {**timed(word), "word": word.word, "probability": word.probability}
                for word in segment.words or []
            ],
        })
    return {
        "version": 1, "requestId": spec["requestId"], "sourceAudioFileId": spec["sourceFileId"],
        "recording": spec.get("recording"), "timebase": "audio_elapsed_ms",
        "durationMs": round(info.duration * 1000), "model": TRANSCRIPTION_MODEL,
        "language": info.language, "languageProbability": info.language_probability,
        "text": "".join(segment["text"] for segment in transcript_segments).strip(),
        "segments": transcript_segments,
    }


def decode_audio(source, pcm):
    try:
        subprocess.run([
            os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
            "-protocol_whitelist", "file,pipe", "-i", str(source),
            "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(pcm),
        ], check=True, capture_output=True, timeout=15 * 60)
    except (OSError, subprocess.SubprocessError):
        raise ExtractionError("FFmpeg could not decode the audio clip.") from None


def write_transcription(audio, spec, transcript, url):
    result = transcribe_audio(audio, spec)
    transcript.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    if transcript.stat().st_size > 8 * 1024 ** 2:
        raise ExtractionError("The word-timed transcript exceeds 8 MiB.")
    report = {
        "version": 1, "requestId": spec["requestId"], "durationMs": result["durationMs"],
        "wordCount": sum(len(segment["words"]) for segment in result["segments"]),
        "transcript": {"bytes": transcript.stat().st_size, "sha256": digest(transcript)},
    }
    put(url, transcript, TRANSCRIPTION_OUTPUTS["transcript"])
    return report


def run_transcription(spec):
    request_id = spec.get("requestId")
    if spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id):
        raise ExtractionError("Invalid transcription request.")
    size = spec.get("sourceBytes")
    source_file_id = spec.get("sourceFileId")
    if type(size) is not int or not 0 < size <= 4 * 1024 ** 3 or type(source_file_id) is not int or source_file_id < 1:
        raise ExtractionError("Invalid audio file.")
    source = r2_url(spec.get("sourceUrl"))
    output = spec.get("outputUrls") or {}
    urls = {name: r2_url(output.get(name)) for name in TRANSCRIPTION_OUTPUTS}
    with TemporaryDirectory(prefix="director-audio-") as directory:
        root = Path(directory)
        audio, transcript, receipt = (root / name for name in ("audio", "transcript.json", "result.json"))
        download(source, audio, size)
        _, audio_track, duration, _ = media_probe(audio)
        if not audio_track or not 0 < duration <= 24 * 60 * 60 * 1000:
            raise ExtractionError("Choose audio with a known duration of up to 24 hours.")
        pcm = root / "audio.wav"
        decode_audio(audio, pcm)
        report = write_transcription(pcm, spec, transcript, urls["transcript"])
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(urls["receipt"], receipt, TRANSCRIPTION_OUTPUTS["receipt"])
        return report


def run_screen_ocr(spec):
    request_id = spec.get("requestId")
    source_id, screen_id, size = (spec.get(field) for field in ("sourceFileId", "screenFileId", "sourceBytes"))
    offset, duration = spec.get("sourceOffsetMs"), spec.get("durationMs")
    width, height = spec.get("width"), spec.get("height")
    if (spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id)
            or any(type(value) is not int or value < 1 for value in (source_id, screen_id, width, height))
            or max(width, height) > 8192 or type(size) is not int or not 0 < size <= MAX_SOURCE_BYTES
            or type(offset) is not int or abs(offset) > 86_400_000 or type(duration) is not int or not 0 < duration <= 86_400_000):
        raise ExtractionError("Invalid screen OCR request.")
    focus_frames = spec.get("focusFrames", [])
    if (not isinstance(focus_frames, list) or len(focus_frames) > 2000
            or any(type(ms) is not int or not 0 <= ms < duration for ms in focus_frames)
            or any(left >= right for left, right in zip(focus_frames, focus_frames[1:]))):
        raise ExtractionError("Invalid screen OCR focus times.")
    source_url = r2_url(spec.get("sourceUrl"))
    output = spec.get("outputUrls") or {}
    result_url, receipt_url = (r2_url(output.get(key)) for key in ("ocr", "receipt"))
    clock = {"sourceFileId": source_id, "screenFileId": screen_id, "sourceOffsetMs": offset,
             "durationMs": duration, "width": width, "height": height}
    with TemporaryDirectory(prefix="director-screen-ocr-") as directory:
        video, result, receipt = (Path(directory) / name for name in ("screen.mp4", "screen-text.jsonl", "result.json"))
        download(source_url, video, size)
        try:
            # Keep the Paddle and Whisper runtimes in separate processes.
            global whisper_model
            whisper_model = None
            environment = dict(os.environ)
            if Path("/runpod-volume").is_mount():
                environment.setdefault("PADDLE_PDX_CACHE_HOME", "/runpod-volume/paddleocr-cache")
            subprocess.run([
                os.environ.get("DIRECTOR_OCR_PYTHON", "/opt/screen-ocr/bin/python"),
                str(Path(__file__).with_name("screen_ocr.py")), str(video), str(result),
                json.dumps({**clock, "focusFrames": focus_frames}), os.environ.get("FFMPEG", "ffmpeg"),
            ], check=True, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3300)
        except (OSError, subprocess.SubprocessError):
            raise ExtractionError("PaddleOCR could not read the screen crop on the GPU worker.") from None
        report = {"version": 1, "requestId": request_id, **clock,
                  "ocr": {"bytes": result.stat().st_size, "sha256": digest(result)}}
        put(result_url, result, "application/x-ndjson")
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(receipt_url, receipt, "application/json")
        return report


def handler(event):
    spec = event.get("input")
    try:
        if isinstance(spec, dict) and spec.get("task") == "session.transcribe":
            return run_transcription(spec)
        if isinstance(spec, dict) and spec.get("task") == "session.screen-ocr":
            return run_screen_ocr(spec)
        if isinstance(spec, dict) and spec.get("task") == "session.extract-and-transcribe":
            return run_extraction(spec, write_transcription)
        raise ExtractionError("Unsupported GPU worker job.")
    except ExtractionError as error:
        return {"error": str(error)}
    except Exception:
        return {"error": "The GPU worker encountered an unexpected transcription, media, or transfer error."}


if __name__ == "__main__":
    import runpod
    runpod.serverless.start({"handler": handler})

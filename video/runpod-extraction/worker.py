"""RunPod adapter for the Agent Director extraction job."""

from array import array
from bisect import bisect_left
import hashlib
from http.client import IncompleteRead
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_SOURCE_BYTES = 32 * 1024 ** 3
MAX_OUTPUT_BYTES = 5 * 1024 ** 3 - 1024 ** 2
ALLOWED_OUTPUTS = {"face": "video/mp4", "audio": "audio/wav", "receipt": "application/json"}
TRANSCRIPTION_OUTPUTS = {"transcript": "application/json", "receipt": "application/json"}
TRANSCRIPTION_MODEL = "small"


class ExtractionError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


HTTP = build_opener(NoRedirect())


def r2_url(value):
    account = os.environ.get("R2_ACCOUNT_ID", "").lower()
    bucket = os.environ.get("R2_BUCKET", "")
    if not re.fullmatch(r"[a-f0-9]{32}", account) or not bucket:
        raise ExtractionError("The worker needs its R2 account ID and bucket name.")
    if not isinstance(value, str) or len(value) > 8192:
        raise ExtractionError("Invalid signed media URL.")
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or parsed.netloc != f"{account}.r2.cloudflarestorage.com"
            or not parsed.path.startswith(f"/{bucket}/") or parsed.fragment
            or not parse_qs(parsed.query).get("X-Amz-Signature")):
        raise ExtractionError("The media URL is outside the configured R2 bucket.")
    return value


def retry_transfer(operation, label):
    for attempt in range(3):
        try:
            return operation()
        except HTTPError as error:
            code = error.code
            error.close()
            if code not in {408, 429, 500, 502, 503, 504} or attempt == 2:
                raise ExtractionError(f"{label} failed with R2 HTTP {code}.") from None
        except (URLError, OSError, IncompleteRead) as error:
            if attempt == 2:
                raise ExtractionError(f"{label} failed ({type(error).__name__}).") from None
        time.sleep(2 ** attempt)


def download(url, filename, expected_size):
    def transfer():
        total = 0
        with HTTP.open(url, timeout=120) as response, filename.open("wb") as output:
            while chunk := response.read(8 * 1024 ** 2):
                total += len(chunk)
                if total > expected_size:
                    raise ExtractionError("The R2 recording is larger than its file record.")
                output.write(chunk)
        if total != expected_size:
            raise OSError("Incomplete recording")
    retry_transfer(transfer, "Recording download")


def put(url, filename, mime):
    size = filename.stat().st_size
    if not 0 < size <= MAX_OUTPUT_BYTES:
        raise ExtractionError("An output is too large for this extraction job.")

    def transfer():
        with filename.open("rb") as body:
            request = Request(url, data=body, method="PUT", headers={
                "Content-Type": mime, "Content-Length": str(size),
            })
            with HTTP.open(request, timeout=120) as response:
                response.read()
    retry_transfer(transfer, "Output upload")


def media_probe(filename):
    try:
        result = subprocess.run([
            os.environ.get("FFPROBE", "ffprobe"), "-v", "error", "-protocol_whitelist", "file,pipe",
            "-show_entries", "format=duration,start_time:stream=codec_type,width,height,start_time,sample_aspect_ratio:stream_side_data=rotation",
            "-of", "json", str(filename),
        ], check=True, capture_output=True, timeout=45)
        probe = json.loads(result.stdout)
        video = next((stream for stream in probe["streams"] if stream["codec_type"] == "video"), None)
        audio = next((stream for stream in probe["streams"] if stream["codec_type"] == "audio"), None)
        duration_ms = round(float(probe["format"]["duration"]) * 1000)
        origin = float(probe["format"].get("start_time", 0))
        return video, audio, duration_ms, origin
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, OverflowError):
        raise ExtractionError("Could not read the media tracks or duration.") from None


def crop_parameters(crop):
    names = ("x", "y", "width", "height", "sourceWidth", "sourceHeight")
    if not isinstance(crop, dict) or any(type(crop.get(name)) is not int for name in names):
        raise ExtractionError("The crop needs integer source pixel coordinates.")
    x, y, w, h, sw, sh = (crop[name] for name in names)
    if (any(value % 2 for value in (x, y, w, h)) or min(x, y) < 0 or min(w, h) < 2
            or max(sw, sh) > 16384 or x + w > sw or y + h > sh):
        raise ExtractionError("The crop is outside the source or not aligned to even pixels.")
    return x, y, w, h, sw, sh


def extract(recording, face, voice, crop):
    x, y, width, height, source_width, source_height = crop_parameters(crop)
    video, audio, duration, origin = media_probe(recording)
    if video is None or audio is None or not 0 < duration <= 24 * 60 * 60 * 1000:
        raise ExtractionError("The recording needs both video and audio and a known duration of up to 24 hours.")
    if ((video["width"], video["height"]) != (source_width, source_height)
            or video.get("sample_aspect_ratio", "1:1") not in {"1:1", "N/A", "0:1"}
            or any(int(side.get("rotation", 0)) % 360 for side in video.get("side_data_list", []))):
        raise ExtractionError("The recording dimensions or orientation do not match the crop preview.")
    # Leave room for MP4 overhead so long encodes fit the R2 single-PUT limit.
    max_rate_kbps = min(40_000, max(100, (4 * 1024 ** 3 * 8) // duration))
    FFmpeg = os.environ.get("FFMPEG", "ffmpeg")
    try:
        subprocess.run([
            FFmpeg, "-nostdin", "-hide_banner", "-v", "error", "-protocol_whitelist", "file,pipe",
            "-i", str(recording),
            "-map", "0:v:0", "-an", "-vf", f"crop={width}:{height}:{x}:{y}:exact=1",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
            "-maxrate", f"{max_rate_kbps}k", "-bufsize", f"{2 * max_rate_kbps}k", "-movflags", "+faststart",
            "-fps_mode", "passthrough", str(face),
            "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(voice),
        ], check=True, capture_output=True, timeout=6 * 60 * 60)
    except (OSError, subprocess.SubprocessError):
        raise ExtractionError("FFmpeg could not finish the face and audio extraction.") from None
    face_video, _, face_duration, _ = media_probe(face)
    _, voice_audio, voice_duration, _ = media_probe(voice)
    if (not face_video or not voice_audio or min(face_duration, voice_duration) <= 0
            or (face_video["width"], face_video["height"]) != (width, height)):
        raise ExtractionError("The extracted tracks do not match the requested crop.")

    def offset(stream):
        return round((float(stream.get("start_time", origin)) - origin) * 1000)

    return {
        "sourceDurationMs": duration,
        "videoStartMs": offset(video), "audioStartMs": offset(audio),
        "faceDurationMs": face_duration, "audioDurationMs": voice_duration,
        "width": width, "height": height,
    }


def digest(filename):
    digest = hashlib.sha256()
    with filename.open("rb") as data:
        while chunk := data.read(8 * 1024 ** 2):
            digest.update(chunk)
    return digest.hexdigest()


def run_extraction(spec):
    task = spec.get("task")
    if spec.get("version") != 1 or task not in {"session.extract", "session.extract-and-transcribe"}:
        raise ExtractionError("Unsupported worker job.")
    request_id = spec.get("requestId")
    if not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id):
        raise ExtractionError("Invalid extraction request ID.")
    size = spec.get("sourceBytes")
    if type(size) is not int or not 0 < size <= MAX_SOURCE_BYTES:
        raise ExtractionError("Invalid source file size.")
    crop = spec.get("crop")
    crop_parameters(crop)
    source = r2_url(spec.get("sourceUrl"))
    output = spec.get("outputUrls") or {}
    urls = {name: r2_url(output.get(name)) for name in ALLOWED_OUTPUTS}
    if task == "session.extract-and-transcribe":
        if type(spec.get("sourceFileId")) is not int or spec["sourceFileId"] < 1:
            raise ExtractionError("Invalid video source ID.")
        urls["transcript"] = r2_url(output.get("transcript"))
    with TemporaryDirectory(prefix="director-") as directory:
        root = Path(directory)
        recording, face, audio, receipt = (root / name for name in ("source.mp4", "face.mp4", "audio.wav", "result.json"))
        started = time.monotonic()
        download(source, recording, size)
        downloaded = time.monotonic()
        metadata = extract(recording, face, audio, crop)
        extracted = time.monotonic()
        tracks = {}
        for name, file in (("face", face), ("audio", audio)):
            tracks[name] = {"bytes": file.stat().st_size, "sha256": digest(file)}
            put(urls[name], file, ALLOWED_OUTPUTS[name])
        report = {"version": 1, "requestId": request_id, **metadata, **tracks,
                  "downloadMs": round((downloaded - started) * 1000),
                  "extractMs": round((extracted - downloaded) * 1000)}
        if "transcript" in urls:
            try:
                context = {**spec, "recording": {"fileId": spec["sourceFileId"], "audioStartMs": metadata["audioStartMs"]}}
                report["transcription"] = write_transcription(audio, context, root / "transcript.json", urls["transcript"])
            except ExtractionError as error:
                report["transcriptionError"] = str(error)
            except Exception:
                report["transcriptionError"] = "Could not transcribe the extracted audio."
        if spec.get("syncPatterns"):
            try:
                report["syncMatches"] = analyze_keyboard_sync(
                    audio, validate_patterns(spec["syncPatterns"]), metadata["audioStartMs"],
                    metadata["sourceDurationMs"], metadata["audioDurationMs"],
                )
            except ExtractionError as error:
                report["syncError"] = str(error)
            except Exception:
                report["syncError"] = "Could not match tap patterns against the extracted audio."
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(urls["receipt"], receipt, ALLOWED_OUTPUTS["receipt"])
        return report


def transcribe_audio(audio, spec):
    from faster_whisper import WhisperModel

    global whisper_model
    if whisper_model is None:
        whisper_model = WhisperModel(
            TRANSCRIPTION_MODEL, device="cpu", compute_type="int8",
            cpu_threads=len(os.sched_getaffinity(0)),
        )
    vocabulary = spec.get("vocabulary") or []
    if (not isinstance(vocabulary, list) or len(vocabulary) > 40
            or any(not isinstance(term, str) or len(term) > 100 for term in vocabulary)
            or len(", ".join(vocabulary)) > 500):
        raise ExtractionError("Invalid preferred spellings.")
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


whisper_model = None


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


def audio_transients(source, start_ms, end_ms):
    try:
        result = subprocess.run([
            os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
            "-protocol_whitelist", "file,pipe", "-ss", str(start_ms / 1000), "-i", str(source),
            "-t", str((end_ms - start_ms) / 1000), "-map", "0:a:0", "-vn", "-ac", "1",
            "-ar", "8000", "-f", "s16le", "pipe:1",
        ], check=True, capture_output=True, timeout=120)
    except (OSError, subprocess.SubprocessError):
        raise ExtractionError("Could not read recording audio for keyboard sync.") from None
    samples = array("h", result.stdout)
    if sys.byteorder != "little":
        samples.byteswap()
    # Measure short high-frequency bursts. Speech raises the local floor.
    frames = [sum(abs(right - left) for left, right in zip(frame, frame[1:]))
              for index in range(0, len(samples), 40) if (frame := samples[index:index + 40])]
    peaks = []
    for index in range(8, len(frames) - 3):
        value = frames[index]
        floor = sum(frames[index - 8:index - 2]) / 6
        if value >= 400 and value >= floor * 3 and value == max(frames[index - 3:index + 4]):
            timestamp = start_ms + index * 5
            strength = min(1, value / max(floor, 150) / 12)
            if peaks and timestamp - peaks[-1][0] < 45:
                if strength > peaks[-1][1]:
                    peaks[-1] = (timestamp, strength)
            else:
                peaks.append((timestamp, strength))
    return peaks


def match_taps(patterns, peaks, audio_offset, source_duration):
    times = [peak[0] for peak in peaks]
    ranked = []
    for pattern in patterns:
        offsets = pattern["offsetsMs"]
        for index, (start, strength) in enumerate(peaks):
            errors = []
            strengths = [strength]
            prior = index
            for offset in offsets[1:]:
                expected = start + offset
                position = bisect_left(times, expected, lo=prior + 1)
                choices = [i for i in (position - 1, position) if prior < i < len(times)]
                if not choices:
                    break
                match = min(choices, key=lambda i: abs(times[i] - expected))
                error = abs(times[match] - expected)
                if error > 38:
                    break
                errors.append(error)
                strengths.append(peaks[match][1])
                prior = match
            source_ms = start + audio_offset
            if len(strengths) == len(offsets) and 0 <= source_ms <= source_duration:
                timing = 1 - sum(errors) / len(errors) / 38
                score = round(0.63 * timing + 0.23 * sum(strengths) / len(strengths)
                              + 0.14 * min(1, (len(offsets) - 2) / 4), 3)
                if score >= 0.55:
                    ranked.append({"keyboardUs": pattern["keyboardUs"], "sourceUs": source_ms * 1000, "score": score})
    matches = []
    for match in sorted(ranked, key=lambda row: row["score"], reverse=True):
        if any(abs(match["sourceUs"] - other["sourceUs"]) < 600_000
               and abs(match["keyboardUs"] - other["keyboardUs"]) < 600_000 for other in matches):
            continue
        matches.append(match)
        if len(matches) == 5:
            break
    return matches


def validate_patterns(patterns):
    for edge in ("first", "last", "checks"):
        candidates = patterns.get(edge, [])
        minimum, maximum = (0, 3) if edge == "checks" else (1, 24)
        if not isinstance(candidates, list) or not minimum <= len(candidates) <= maximum:
            raise ExtractionError("Missing keyboard tap patterns.")
        for pattern in candidates:
            offsets = pattern.get("offsetsMs")
            max_gap = 5000 if pattern.get("marked") is True else 800
            if (type(pattern.get("keyboardUs")) is not int or not isinstance(offsets, list) or not 3 <= len(offsets) <= 8
                    or any(type(offset) is not int for offset in offsets) or offsets[0] != 0
                    or any(not 65 <= end - start <= max_gap for start, end in zip(offsets, offsets[1:]))):
                raise ExtractionError("Invalid keyboard tap pattern.")
    return patterns


def analyze_keyboard_sync(source, patterns, audio_offset, source_duration, audio_duration):
    first_end = min(180_000, audio_duration)
    last_start = max(0, audio_duration - 180_000)
    first = audio_transients(source, 0, first_end)
    last = audio_transients(source, last_start, audio_duration) if last_start else first
    matches = {
        "first": match_taps(patterns["first"], first, audio_offset, source_duration),
        "last": match_taps(patterns["last"], last, audio_offset, source_duration),
        "checks": [],
    }
    if not matches["first"] or not matches["last"]:
        return matches
    start, end = matches["first"][0], matches["last"][0]
    capture_span = end["keyboardUs"] - start["keyboardUs"]
    recording_span = end["sourceUs"] - start["sourceUs"]
    if capture_span <= 0 or not 0.97 < recording_span / capture_span < 1.03:
        return matches
    for pattern in patterns.get("checks", []):
        if start["keyboardUs"] < pattern["keyboardUs"] < end["keyboardUs"]:
            estimate = round((start["sourceUs"] + (pattern["keyboardUs"] - start["keyboardUs"])
                              * recording_span / capture_span) / 1000) - audio_offset
            low = max(0, estimate - 3500)
            high = min(audio_duration, estimate + 3500 + pattern["offsetsMs"][-1])
            if low < high:
                peaks = audio_transients(source, low, high)
                matches["checks"].extend(match_taps([pattern], peaks, audio_offset, source_duration)[:1])
    return matches


def run_keyboard_sync(spec):
    request_id = spec.get("requestId")
    size = spec.get("sourceBytes")
    patterns = spec.get("patterns") or {}
    if (spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id)
            or type(size) is not int or not 0 < size <= MAX_SOURCE_BYTES):
        raise ExtractionError("Invalid keyboard sync request.")
    patterns = validate_patterns(patterns)
    source_url = r2_url(spec.get("sourceUrl"))
    receipt_url = r2_url((spec.get("outputUrls") or {}).get("receipt"))
    with TemporaryDirectory(prefix="director-sync-") as directory:
        source = Path(directory) / "source"
        download(source_url, source, size)
        _, audio, duration, _ = media_probe(source)
        if not audio or not 0 < duration <= 86_400_000:
            raise ExtractionError("The recording needs an audio track and a known duration.")
        audio_offset = spec.get("audioOffsetMs")
        if audio_offset is None:
            audio_offset = 0
        source_duration = spec.get("sourceDurationMs") or duration
        report = {
            "version": 1, "requestId": request_id, "sourceDurationMs": source_duration,
            "matches": analyze_keyboard_sync(source, patterns, audio_offset, source_duration, duration),
        }
        receipt = Path(directory) / "result.json"
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(receipt_url, receipt, "application/json")
        return report


def handler(event):
    spec = event.get("input") or {}
    task = spec.get("task") if isinstance(spec, dict) else None
    try:
        if task == "session.keyboard-sync":
            return run_keyboard_sync(spec)
        return run_transcription(spec) if task == "session.transcribe" else run_extraction(spec)
    except ExtractionError as error:
        return {"error": str(error)}
    except Exception:
        # Do not echo provider input or signed URLs in external logs.
        return {"error": "The Director worker encountered an unexpected media or transfer error."}


if __name__ == "__main__":
    import runpod
    runpod.serverless.start({"handler": handler})

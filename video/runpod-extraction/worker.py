"""RunPod adapter for the Agent Director extraction job."""

from array import array
from bisect import bisect_left
from contextlib import ExitStack, contextmanager
import hashlib
from http.client import IncompleteRead
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import struct
import sys
from tempfile import TemporaryDirectory, TemporaryFile
from threading import Thread, Timer
import time
import wave
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_SOURCE_BYTES = 32 * 1024 ** 3
MAX_OUTPUT_BYTES = 5 * 1024 ** 3 - 1024 ** 2
ALLOWED_OUTPUTS = {"face": "video/mp4", "screen": "video/mp4", "audio": "audio/wav", "receipt": "application/json"}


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
            "-show_entries", "format=duration,start_time:stream=codec_type,codec_name,codec_tag_string,pix_fmt,width,height,start_time,sample_aspect_ratio,avg_frame_rate:stream_side_data=rotation",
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


def crop_filter(video, crop):
    x, y, width, height, source_width, source_height = crop_parameters(crop)
    if ((video["width"], video["height"]) != (source_width, source_height)
            or video.get("sample_aspect_ratio", "1:1") not in {"1:1", "N/A", "0:1"}
            or any(int(side.get("rotation", 0)) % 360 for side in video.get("side_data_list", []))):
        raise ExtractionError("The recording dimensions or orientation do not match the crop preview.")
    return f"crop={width}:{height}:{x}:{y}:exact=1"


AUDIO_FORMAT = "aformat=sample_rates=16000:channel_layouts=mono"
LOUDNESS_TARGET = -16


def measure_audio_gain(recording):
    try:
        result = subprocess.run([
            os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-nostats",
            "-v", "info", "-protocol_whitelist", "file,pipe", "-i", str(recording),
            "-map", "0:a:0", "-af", f"{AUDIO_FORMAT},ebur128=framelog=verbose", "-f", "null", "-",
        ], check=True, capture_output=True, text=True, errors="replace", timeout=30 * 60)
    except (OSError, subprocess.SubprocessError):
        raise ExtractionError("Could not measure the recording's audio loudness.") from None
    match = re.search(r"Integrated loudness:\s+I:\s+(-?\d+\.\d+) LUFS", result.stderr)
    if not match:
        raise ExtractionError("FFmpeg did not report an audio loudness measurement.")
    measured = float(match[1])
    # The EBU absolute gate leaves silent recordings without a usable measurement.
    gain = round(min(18, LOUDNESS_TARGET - measured), 1) if measured > -70 else 0
    return {"integratedLufs": measured if measured > -70 else None, "gainDb": gain, "targetLufs": LOUDNESS_TARGET}


def extract(recording, video_outputs, voice, probe, normalize_audio):
    video, audio, duration, origin = probe
    result = {"sourceDurationMs": duration}
    outputs = []

    def offset(stream):
        return round((float(stream.get("start_time", origin)) - origin) * 1000)

    for path, crop in video_outputs.values():
        region = crop_filter(video, crop)
        # Leave room for MP4 overhead below the R2 single-PUT limit.
        max_rate_kbps = min(40_000, max(100, (4 * 1024 ** 3 * 8) // duration))
        outputs.extend([
            "-map", "0:v:0", "-an", "-vf", region,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p",
            "-maxrate", f"{max_rate_kbps}k", "-bufsize", f"{2 * max_rate_kbps}k", "-movflags", "+faststart",
            "-fps_mode", "passthrough", str(path),
        ])
    if video_outputs:
        result["videoStartMs"] = offset(video)
    if voice is not None:
        if audio is None:
            raise ExtractionError("Audio extraction needs a recording with an audio track.")
        filters = AUDIO_FORMAT
        if normalize_audio:
            measurement = measure_audio_gain(recording)
            result["audioNormalization"] = measurement
            if measurement["integratedLufs"] is not None:
                filters += f',volume={measurement["gainDb"]}dB,alimiter=limit=0.841395:level=false:latency=true'
        outputs.extend(["-map", "0:a:0", "-vn", "-af", filters, "-c:a", "pcm_s16le", str(voice)])
        result["audioStartMs"] = offset(audio)
    if not outputs:
        return result
    try:
        subprocess.run([
            os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
            "-protocol_whitelist", "file,pipe", "-i", str(recording), *outputs,
        ], check=True, capture_output=True, timeout=6 * 60 * 60)
    except (OSError, subprocess.SubprocessError):
        raise ExtractionError("FFmpeg could not finish the selected media extraction.") from None

    for role, (path, crop) in video_outputs.items():
        cropped_video, cropped_audio, cropped_duration, _ = media_probe(path)
        width, height = crop["width"], crop["height"]
        if (not cropped_video or cropped_audio or cropped_duration <= 0
                or (cropped_video["width"], cropped_video["height"]) != (width, height)):
            raise ExtractionError("The extracted video does not match the requested crop.")
        if role == "face":
            result.update(width=width, height=height, faceDurationMs=cropped_duration)
        else:
            result[role] = {"width": width, "height": height, "durationMs": cropped_duration}
    if voice is not None:
        _, voice_audio, voice_duration, _ = media_probe(voice)
        if not voice_audio or voice_duration <= 0:
            raise ExtractionError("The extracted audio has no playable audio track.")
        result["audioDurationMs"] = voice_duration
    return result


MIN_STILL_MS = 5000
FREEZE_EVENT = re.compile(r"lavfi\.freezedetect\.freeze_(start|end): (-?\d+(?:\.\d+)?)")


def analyze_video_activity(recording, crop, probe):
    video, _, duration, origin = probe
    offset = round((float(video.get("start_time", origin)) - origin) * 1000)
    filters = [crop_filter(video, crop)] if crop is not None else []
    filters.extend(["setpts=PTS-STARTPTS", "fps=2", "scale=320:180:force_original_aspect_ratio=decrease",
                    "format=gray", f"freezedetect=n=0.002:d={MIN_STILL_MS / 1000:g}"])
    try:
        completed = subprocess.run([
            os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "info", "-nostats",
            "-progress", "pipe:1", "-protocol_whitelist", "file,pipe", "-i", str(recording),
            "-map", "0:v:0", "-an", "-vf", ",".join(filters), "-f", "null", "-",
        ], check=True, capture_output=True, text=True, errors="replace", timeout=55 * 60)
    except (OSError, subprocess.SubprocessError):
        raise ExtractionError("FFmpeg could not finish video activity detection.") from None
    frame_ends = re.findall(r"^out_time_us=(\d+)$", completed.stdout, re.MULTILINE)
    start = max(0, offset)
    end = min(duration, offset + (round(int(frame_ends[-1]) / 1000) if frame_ends else 0))
    if end <= start:
        raise ExtractionError("The recording did not contain enough video to analyze.")
    ranges = []
    still_start = None
    for event, timestamp in FREEZE_EVENT.findall(completed.stderr):
        at = offset + round(float(timestamp) * 1000)
        if event == "start":
            still_start = max(start, at)
        elif still_start is not None:
            still_end = min(at, end)
            if still_end - still_start >= MIN_STILL_MS:
                ranges.append([still_start, still_end])
            still_start = None
    if still_start is not None and end - still_start >= MIN_STILL_MS:
        ranges.append([still_start, end])
    return {"version": 1, "coverageMs": [start, end], "stillRangesMs": ranges}


def digest(filename):
    digest = hashlib.sha256()
    with filename.open("rb") as data:
        while chunk := data.read(8 * 1024 ** 2):
            digest.update(chunk)
    return digest.hexdigest()


def run_extraction(spec, write_transcription=None):
    task = "session.extract-and-transcribe" if write_transcription else "session.extract"
    if spec.get("version") != 1 or spec.get("task") != task:
        raise ExtractionError("Unsupported worker job.")
    request_id = spec.get("requestId")
    if not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id):
        raise ExtractionError("Invalid extraction request ID.")
    size = spec.get("sourceBytes")
    if type(size) is not int or not 0 < size <= MAX_SOURCE_BYTES:
        raise ExtractionError("Invalid source file size.")
    crop = spec.get("crop")
    screen_crop = spec.get("screenCrop")
    extract_crop = spec.get("extractCrop", True)
    extract_audio = spec.get("extractAudio", extract_crop)
    normalize_audio = spec.get("normalizeAudio", False)
    detect_activity = spec.get("detectActivity", False)
    per_video_activity = spec.get("perVideoActivity", False)
    if (any(type(flag) is not bool for flag in (extract_crop, extract_audio, normalize_audio, detect_activity, per_video_activity))
            or not (extract_crop or extract_audio or detect_activity)
            or (per_video_activity and not (detect_activity and extract_crop))
            or ((normalize_audio or write_transcription) and not extract_audio)):
        raise ExtractionError("Invalid media operations.")
    if extract_crop or crop is not None:
        crop_parameters(crop)
    if screen_crop is not None:
        _, _, _, _, source_width, source_height = crop_parameters(screen_crop)
        if not extract_crop or (source_width, source_height) != (crop["sourceWidth"], crop["sourceHeight"]):
            raise ExtractionError("Draw both video crops on the same source frame.")
    source = r2_url(spec.get("sourceUrl"))
    output = spec.get("outputUrls") or {}
    crops = {"face": crop} if extract_crop else {}
    if screen_crop is not None:
        crops["screen"] = screen_crop
    roles = [*crops, *(["audio"] if extract_audio else [])]
    urls = {name: r2_url(output.get(name)) for name in [*roles, "receipt"]}
    if write_transcription:
        if type(spec.get("sourceFileId")) is not int or spec["sourceFileId"] < 1:
            raise ExtractionError("Invalid video source ID.")
        urls["transcript"] = r2_url(output.get("transcript"))
    with TemporaryDirectory(prefix="director-") as directory:
        root = Path(directory)
        recording, audio, receipt = (root / name for name in ("source.mp4", "audio.wav", "result.json"))
        video_outputs = {role: (root / f"{role}.mp4", region) for role, region in crops.items()}
        started = time.monotonic()
        download(source, recording, size)
        downloaded = time.monotonic()
        probe = media_probe(recording)
        if probe[0] is None or not 0 < probe[2] <= 86_400_000:
            raise ExtractionError("The recording needs video and a known duration of up to 24 hours.")
        metadata = extract(recording, video_outputs, audio if extract_audio else None, probe, normalize_audio)
        extracted = time.monotonic()
        sync_result = {}
        if spec.get("syncPatterns"):
            try:
                patterns = validate_patterns(spec["syncPatterns"])
                sync_source = audio if extract_audio else recording
                offset_ms = metadata.get("audioStartMs", 0)
                duration_ms = metadata.get("audioDurationMs", probe[2])
                sync_audio = spec.get("syncAudio")
                if sync_audio is not None:
                    if (extract_audio or not isinstance(sync_audio, dict) or type(sync_audio.get("offsetMs")) is not int
                            or type(sync_audio.get("fileId")) is not int or sync_audio["fileId"] < 1
                            or type(sync_audio.get("bytes")) is not int or not 0 < sync_audio["bytes"] <= MAX_SOURCE_BYTES):
                        raise ExtractionError("Invalid audio source for tap matching.")
                    sync_source = root / "sync-audio"
                    download(r2_url(sync_audio.get("url")), sync_source, sync_audio["bytes"])
                    _, sound, duration_ms, _ = media_probe(sync_source)
                    if not sound or not 0 < duration_ms <= 86_400_000:
                        raise ExtractionError("Tap matching needs playable audio with a known duration.")
                    offset_ms = sync_audio["offsetMs"]
                    sync_result["syncAudioFileId"] = sync_audio["fileId"]
                sync_result["syncMatches"] = analyze_keyboard_sync(
                    sync_source, patterns, offset_ms, metadata["sourceDurationMs"], duration_ms,
                )
            except ExtractionError as error:
                sync_result["syncError"] = str(error)
            except Exception:
                sync_result["syncError"] = "Could not match tap patterns against the extracted audio."
        tracks = {}
        for name in roles:
            file = audio if name == "audio" else video_outputs[name][0]
            tracks[name] = {**metadata.pop(name, {}), "bytes": file.stat().st_size, "sha256": digest(file)}
            put(urls[name], file, ALLOWED_OUTPUTS[name])
        report = {"version": 1, "requestId": request_id, **metadata, **tracks, **sync_result,
                  "downloadMs": round((downloaded - started) * 1000),
                  "extractMs": round((extracted - downloaded) * 1000)}
        if per_video_activity:
            reports, errors = {}, {}
            activity_sources = [("source", recording)]
            activity_sources.extend((role, path) for role, (path, _) in video_outputs.items())
            for role, path in activity_sources:
                try:
                    reports[role] = analyze_video_activity(path, None, probe if role == "source" else media_probe(path))
                except ExtractionError as error:
                    errors[role] = str(error)
                except Exception:
                    errors[role] = "Could not analyze visual changes in this video."
            report["videoActivities"] = reports
            if errors:
                report["videoActivityErrors"] = errors
        elif detect_activity:
            try:
                report["videoActivity"] = analyze_video_activity(recording, crop, probe)
            except ExtractionError as error:
                report["videoActivityError"] = str(error)
            except Exception:
                report["videoActivityError"] = "Could not analyze visual changes in the recording."
        if "transcript" in urls:
            try:
                context = {**spec, "recording": {"fileId": spec["sourceFileId"], "audioStartMs": metadata["audioStartMs"]}}
                report["transcription"] = write_transcription(audio, context, root / "transcript.json", urls["transcript"])
            except ExtractionError as error:
                report["transcriptionError"] = str(error)
            except Exception:
                report["transcriptionError"] = "Could not transcribe the extracted audio."
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(urls["receipt"], receipt, ALLOWED_OUTPUTS["receipt"])
        # Keep the range data in the R2 receipt. The RunPod status response only needs the summary.
        return {key: value for key, value in report.items() if key not in ("videoActivity", "videoActivities")}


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
            prominence = value / max(floor, 150)
            strength = min(1, prominence / 12)
            single_score = prominence / (prominence + 3)
            if peaks and timestamp - peaks[-1][0] < 45:
                if single_score > peaks[-1][2]:
                    peaks[-1] = (timestamp, strength, single_score)
            else:
                peaks.append((timestamp, strength, single_score))
    return peaks


def match_taps(patterns, peaks, audio_offset, source_duration):
    times = [peak[0] for peak in peaks]
    ranked = []
    for pattern in patterns:
        offsets = pattern["offsetsMs"]
        for index, (start, strength, single_score) in enumerate(peaks):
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
                score = single_score
                if errors:
                    timing = 1 - sum(errors) / len(errors) / 38
                    score = 0.63 * timing + 0.23 * sum(strengths) / len(strengths) + 0.14 * min(1, (len(offsets) - 2) / 4)
                score = round(score, 3)
                if score >= 0.55:
                    ranked.append({"keyboardUs": pattern["keyboardUs"], "sourceUs": source_ms * 1000, "score": score})
    separation_us = 45_000 if any(len(pattern["offsetsMs"]) == 1 for pattern in patterns) else 600_000
    return best_tap_matches(ranked, separation_us)


def best_tap_matches(ranked, separation_us):
    matches = []
    for match in sorted(ranked, key=lambda row: row["score"], reverse=True):
        if any(abs(match["sourceUs"] - other["sourceUs"]) < separation_us
               and abs(match["keyboardUs"] - other["keyboardUs"]) < 600_000 for other in matches):
            continue
        matches.append(match)
        if len(matches) == 5:
            break
    return matches


def validate_patterns(patterns):
    if not isinstance(patterns, dict):
        raise ExtractionError("Invalid keyboard tap patterns.")
    marked = patterns.get("marked") is True
    for edge in ("first", "last", "checks"):
        required = edge == "first" or (edge == "last" and not marked)
        candidates = patterns.get(edge, [])
        minimum = 1 if required else 0
        maximum = 3 if edge == "checks" else 24
        if not isinstance(candidates, list) or not minimum <= len(candidates) <= maximum:
            raise ExtractionError("Missing keyboard tap patterns.")
        for pattern in candidates:
            if not isinstance(pattern, dict):
                raise ExtractionError("Invalid keyboard tap pattern.")
            offsets = pattern.get("offsetsMs")
            max_gap = 5000 if pattern.get("marked") is True else 800
            min_taps = 1 if marked and pattern.get("marked") is True else 3
            if (type(pattern.get("keyboardUs")) is not int or pattern["keyboardUs"] < 0
                    or not isinstance(offsets, list) or not min_taps <= len(offsets) <= 8
                    or any(type(offset) is not int for offset in offsets) or offsets[0] != 0
                    or any(not 65 <= end - start <= max_gap for start, end in zip(offsets, offsets[1:]))):
                raise ExtractionError("Invalid keyboard tap pattern.")
    return patterns


def analyze_keyboard_sync(source, patterns, audio_offset, source_duration, audio_duration):
    if not patterns.get("last"):
        pattern = patterns["first"][0]
        offsets = pattern["offsetsMs"]
        ranked = []
        # A lone marked sequence can be anywhere. Overlap reads so taps at a
        # window boundary have enough audio on each side for detection.
        for start in range(0, audio_duration, 180_000):
            end = min(start + 180_000, audio_duration)
            peaks = audio_transients(source, max(0, start - 100), min(audio_duration, end + offsets[-1] + 100))
            matches = match_taps([pattern], peaks, audio_offset, source_duration)
            ranked.extend(matches)
        separation_us = 45_000 if len(offsets) == 1 else 600_000
        return {"first": best_tap_matches(ranked, separation_us), "last": [], "checks": []}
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


@contextmanager
def seekable_recording(source_url):
    # FFmpeg sees a single loopback file. The signed R2 URL stays in the
    # Python transfer code, which enforces the same no-redirect rule as downloads.
    class RangeHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/recording.mp4":
                self.send_error(404)
                return
            byte_range = self.headers.get("Range")
            if byte_range and not re.fullmatch(r"bytes=\d{1,15}-\d{0,15}", byte_range):
                self.send_error(416)
                return
            headers = {"Range": byte_range} if byte_range else {}
            try:
                response = HTTP.open(Request(source_url, headers=headers), timeout=90)
            except HTTPError as error:
                error.close()
                self.send_error(416 if error.code == 416 else 502)
                return
            except (URLError, OSError):
                self.send_error(502)
                return
            with response:
                try:
                    self.send_response(response.status)
                    for name in ("Content-Length", "Content-Range", "Accept-Ranges", "Content-Type"):
                        if response.headers.get(name):
                            self.send_header(name, response.headers[name])
                    self.end_headers()
                    while chunk := response.read(256 * 1024):
                        self.wfile.write(chunk)
                except (OSError, IncompleteRead):
                    # FFmpeg closes a range when it seeks or has enough data.
                    pass

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), RangeHandler) as server:
        serving = Thread(target=server.serve_forever, daemon=True)
        serving.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/recording.mp4"
        finally:
            server.shutdown()
            serving.join()


def run_harmony_analysis(spec):
    from harmony import SAMPLE_RATE, write_harmony

    request_id, source_id = spec.get("requestId"), spec.get("sourceFileId")
    start, end = spec.get("startMs"), spec.get("endMs")
    tuning_cents = spec.get("tuningCents")
    if (spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id)
            or type(source_id) is not int or source_id < 1
            or type(start) is not int or type(end) is not int or not 0 <= start < end <= 86_400_000
            or not 1000 <= end - start <= 480_000):
        raise ExtractionError("Choose a music range of 1 second to 8 minutes.")
    if tuning_cents is not None and (type(tuning_cents) is not int or not -100 <= tuning_cents <= 100):
        raise ExtractionError("Choose automatic tuning or a whole-cent offset from -100 to 100.")
    urls = spec.get("outputUrls") or {}
    source_url, result_url, receipt_url = (r2_url(url) for url in (
        spec.get("sourceUrl"), urls.get("harmony"), urls.get("receipt"),
    ))
    with TemporaryDirectory(prefix="director-harmony-") as directory:
        root = Path(directory)
        audio, result, receipt = (root / name for name in ("selection.wav", "harmony.json", "result.json"))
        filters = f"aresample={SAMPLE_RATE}:async=1:first_pts=0"
        if spec.get("sourceMimeType") in ("audio/mpeg", "audio/mp3"):
            # An MP3's reported duration can include encoder delay and end padding.
            filters += ",apad=pad_dur=0.06"
        try:
            with seekable_recording(source_url) as url:
                subprocess.run([
                    os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
                    "-protocol_whitelist", "http,tcp", "-rw_timeout", "120000000",
                    "-ss", str(start / 1000), "-i", url, "-t", str((end - start) / 1000),
                    "-map", "0:a:0", "-vn", "-af", filters,
                    "-ac", "1", "-c:a", "pcm_s16le", str(audio),
                ], check=True, capture_output=True, timeout=300)
            write_harmony(audio, result, source_id, start, end, tuning_cents)
        except (OSError, subprocess.SubprocessError, ValueError, ImportError) as error:
            raise ExtractionError(f"Could not analyze the selected audio for harmony ({type(error).__name__}).") from None
        report = {"version": 1, "requestId": request_id, "sourceFileId": source_id, "startMs": start, "endMs": end,
                  "harmony": {"bytes": result.stat().st_size, "sha256": digest(result)}}
        put(result_url, result, "application/json")
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(receipt_url, receipt, "application/json")
        return report


def run_audio_analysis(spec):
    from audio_analysis import TOOLS, analyze_audio

    request_id, source_id, size = (spec.get(key) for key in ("requestId", "sourceFileId", "sourceBytes"))
    if (spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id)
            or type(source_id) is not int or source_id < 1 or type(size) is not int or not 0 < size <= MAX_SOURCE_BYTES):
        raise ExtractionError("Invalid audio analysis request.")
    source_url = r2_url(spec.get("sourceUrl"))
    output = spec.get("outputUrls") or {}
    requested = spec.get("tools", list(TOOLS))
    if (not isinstance(requested, list) or not 1 <= len(requested) <= len(TOOLS)
            or any(tool not in TOOLS for tool in requested) or len(set(requested)) != len(requested)):
        raise ExtractionError("Choose valid audio analyzers.")
    tools = tuple(tool for tool in TOOLS if tool in requested)
    urls = {tool: r2_url(output.get(tool)) for tool in (*tools, "audio", "receipt")}
    saved = spec.get("audioSource")
    with TemporaryDirectory(prefix="director-audio-analysis-") as directory:
        work = Path(directory)
        recording, audio = work / "recording.media", work / "normalized.wav"
        if saved is None:
            download(source_url, recording, size)
            probe = media_probe(recording)
            if probe[1] is None or not 0 < probe[2] <= 86_400_000:
                raise ExtractionError("Choose an audio file or recording with audio and a known duration of up to 24 hours.")
            timing = extract(recording, {}, audio, probe, True)
            recording.unlink()
            audio_file = {"bytes": audio.stat().st_size, "sha256": digest(audio)}
        else:
            if (not isinstance(saved, dict) or type(saved.get("fileId")) is not int or saved["fileId"] < 1
                    or type(saved.get("bytes")) is not int or not 0 < saved["bytes"] < 5 * 1024 ** 3
                    or not isinstance(saved.get("sha256"), str) or not re.fullmatch(r"[a-f0-9]{64}", saved["sha256"])
                    or not isinstance(saved.get("timing"), dict) or not isinstance(saved.get("normalization"), dict)):
                raise ExtractionError("Invalid saved WAV for audio analysis.")
            timing = {name: saved["timing"].get(name) for name in ("sourceDurationMs", "audioDurationMs", "audioStartMs")}
            if (any(type(value) is not int for value in timing.values())
                    or any(not 0 < timing[name] <= 86_400_000 for name in ("sourceDurationMs", "audioDurationMs"))
                    or abs(timing["audioStartMs"]) > 86_400_000):
                raise ExtractionError("The saved WAV has invalid recording times.")
            download(r2_url(saved.get("url")), audio, saved["bytes"])
            if digest(audio) != saved["sha256"]:
                raise ExtractionError("The downloaded WAV did not match the saved audio.")
            timing["audioNormalization"] = saved["normalization"]
            audio_file = {"bytes": saved["bytes"], "sha256": saved["sha256"]}
        try:
            grid, outputs = analyze_audio(audio, work, source_id, timing["audioStartMs"], tools)
        except (OSError, ValueError, subprocess.SubprocessError, ImportError) as error:
            raise ExtractionError(f"Could not complete the selected audio analyses ({type(error).__name__}).") from None
        artifacts = {}
        for tool, artifact in outputs.items():
            filename = artifact["path"]
            artifacts[tool] = {"bytes": filename.stat().st_size, "sha256": digest(filename), "frameDataOffset": artifact["frameDataOffset"]}
            put(urls[tool], filename, "application/json")
        if saved is None:
            put(urls["audio"], audio, "audio/wav")
        report = {"version": 1, "requestId": request_id, "sourceFileId": source_id, **timing,
                  "grid": grid, "artifacts": artifacts, "audio": audio_file}
        if saved is not None:
            report["audioSourceFileId"] = saved["fileId"]
        receipt = work / "result.json"
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(urls["receipt"], receipt, "application/json")
        return report


def clip_audio_features(analysis, start, duration):
    import math

    from audio_analysis import COLUMNS, HOP_MS, ROW_BYTES, TOOLS

    origin, count = analysis["audioStartMs"], analysis["frameCount"]
    if (type(origin) is not int or type(count) is not int or not 1 <= count <= 1_350_000
            or analysis.get("hopMs") != HOP_MS or analysis.get("rowBytes") != ROW_BYTES):
        raise ExtractionError("Saved audio analysis has an invalid recording clock.")
    first = max(0, math.floor((start - origin) / HOP_MS) - 1)
    stop = min(count, math.ceil((start + duration - origin) / HOP_MS) + 1)
    if stop <= first:
        raise ExtractionError("Saved audio analysis does not cover the selected speech.")
    rows = {}
    for tool in TOOLS:
        if "measurements" in analysis:
            if analysis.get("firstFrame") != first:
                raise ExtractionError("Saved audio measurements start at the wrong frame.")
            supplied = analysis["measurements"][tool]
            if not isinstance(supplied, list) or not stop - first <= len(supplied) <= stop - first + 2:
                raise ExtractionError("The selected audio measurements were incomplete.")
            values = supplied[:stop - first]
        else:
            source = analysis["artifacts"][tool]
            offset = source["frameDataOffset"]
            if type(offset) is not int or not 1 <= offset <= 4096:
                raise ExtractionError("Saved audio analysis has an invalid frame index.")
            left, right = offset + first * ROW_BYTES, offset + stop * ROW_BYTES
            request = Request(r2_url(source["url"]), headers={"Range": f"bytes={left}-{right - 1}"})
            with HTTP.open(request, timeout=90) as response:
                if response.status != 206 or not response.headers.get("Content-Range", "").startswith(f"bytes {left}-{right - 1}/"):
                    raise ExtractionError("Could not seek to the selected audio measurements.")
                body = response.read(right - left + 1)
            if len(body) != right - left:
                raise ExtractionError("The selected audio measurements were incomplete.")
            values = [json.loads(row.lstrip(b" ,")) for row in body.splitlines()]
        if len(values) != stop - first or any(not isinstance(row, list) or len(row) != len(COLUMNS[tool])
                or any(value is not None and (type(value) not in (float, int) or not math.isfinite(value)) for value in row) for row in values):
            raise ExtractionError("Saved audio measurements could not be read.")
        rows[tool] = values

    def frame_at(index):
        ffmpeg, scipy, librosa, analyser = (rows[tool][index] for tool in TOOLS)
        energy = min(1, 3 * (10 ** (ffmpeg[0] / 20) + 10 ** (scipy[0] / 20)))
        brightness = 0
        for bands in (scipy[2:], analyser):
            powers = [10 ** (db / 10) for db in bands]
            brightness += sum(powers[4:]) / sum(powers) / 2
        hz, probability, onset = librosa
        pitch = 0 if hz is None or probability is None else max(-1, min(1, math.log2(hz / 150))) * probability
        return [energy, brightness, pitch, min(1, max(0, (onset or 0) / 5))]

    controls = [frame_at(index) for index in range(stop - first)]
    frames = []
    for frame in range(math.ceil(duration * 30 / 1000)):
        source_ms = start + frame * 1000 / 30
        if not origin <= source_ms < origin + count * HOP_MS:
            frames.append([0, 0, 0, 0])
            continue
        at = max(0, min(len(controls) - 1, (source_ms - origin) / HOP_MS - 1 - first))
        index = math.floor(at)
        frames.append([round(left + (right - left) * (at - index), 4) for left, right in
                       zip(controls[index], controls[min(index + 1, len(controls) - 1)])])
    return frames


def short_render_request(spec, untimed=False):
    request_id = spec.get("requestId")
    start, end = spec.get("startMs"), spec.get("endMs")
    orientation = spec.get("orientation")
    words = spec.get("captions")
    if (spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id)
            or type(start) is not int or type(end) is not int or not 0 <= start < end <= 86_400_000
            or not 1000 <= end - start <= 480_000 or orientation not in ("portrait", "landscape")
            or (not untimed and (not isinstance(words, list) or not 1 <= len(words) <= 8000))):
        raise ExtractionError("Invalid short render request.")
    return request_id, start, end, orientation, words


def short_render_captions(words, duration, limit):
    captions = []
    for cue in words:
        if (not isinstance(cue, dict) or type(cue.get("startMs")) is not int or type(cue.get("endMs")) is not int
                or not isinstance(cue.get("text"), str) or not 1 <= len(cue["text"]) <= 200
                or not 0 <= cue["startMs"] < cue["endMs"] <= limit):
            raise ExtractionError("Invalid timed word in the selected range.")
        if cue["startMs"] < duration:
            captions.append({**cue, "endMs": min(duration, cue["endMs"])})
    if not captions:
        raise ExtractionError("The selected range has no timed words.")
    return captions


def renderer_events(log):
    log.seek(0, os.SEEK_END)
    log.seek(max(0, log.tell() - 16384))
    for line in log:
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if isinstance(event, dict):
            yield event


def renderer_failure(error, progress, diagnostics):
    stages = {"preparing media", "bundling the composition", "opening the composition in Chromium",
              "rendering the story cover", "rendering video frames", "encoding the video", "muxing the video"}
    stage, percent = None, None
    for event in renderer_events(progress):
        if event.get("type") == "stage" and isinstance(event.get("name"), str) and event["name"] in stages:
            stage, percent = event["name"], None
        if event.get("type") == "progress" and type(event.get("percent")) is int and 0 <= event["percent"] <= 100:
            percent = event["percent"]
    location = f" while {stage}" if stage else ""
    if percent is not None:
        location += f" ({percent}%)"
    detail = None
    if isinstance(error, subprocess.TimeoutExpired):
        detail = "Worker render exceeded 45 minutes."
    elif isinstance(error, subprocess.CalledProcessError):
        # Use only the renderer's final diagnostic. Its raw logs may include
        # browser console messages or media URLs.
        for event in renderer_events(diagnostics):
            message = event.get("message")
            if event.get("type") == "error" and isinstance(message, str):
                clean = re.sub(r"https?://\S+", "[URL]", message, flags=re.IGNORECASE)
                if not re.search(r"X-Amz-|Authorization\s*:", clean, flags=re.IGNORECASE):
                    detail = next((line.strip() for line in clean.splitlines() if line.strip()), "")[:170]
        if not detail:
            detail = ("Renderer process was killed (SIGKILL)." if error.returncode in (-9, 137)
                      else f"Renderer exited with code {error.returncode}.")
    else:
        detail = f"Could not start the renderer ({type(error).__name__})."
    return f"Remotion failed{location}. {detail}"


def run_session_renderer(staged, rendered, manifest):
    job = staged / "job.json"
    job.write_text(json.dumps(manifest), encoding="utf-8")
    with TemporaryFile() as progress, TemporaryFile() as diagnostics:
        try:
            subprocess.run(["node", "/worker/video/src/session-render-worker.mjs", str(job), str(staged), str(rendered)],
                           check=True, stdout=progress, stderr=diagnostics, timeout=45 * 60)
        except (OSError, subprocess.SubprocessError) as error:
            message = renderer_failure(error, progress, diagnostics)
            print(json.dumps({"type": "render-error", "message": message}), flush=True)
            raise ExtractionError(message) from None


def render_dimensions(orientation, resolution):
    if orientation not in ("portrait", "landscape") or type(resolution) is not int or resolution not in (1080, 720, 420):
        raise ExtractionError("Choose a portrait or landscape 1080p, 720p, or 420p render.")
    long_edge = resolution * 3 // 2
    return (resolution, long_edge) if orientation == "portrait" else (long_edge, resolution)


def publish_short(export, video_url, receipt_url, mime, report):
    report["video"] = {"bytes": export.stat().st_size, "sha256": digest(export)}
    put(video_url, export, mime)
    if receipt_url:
        receipt = export.with_name("receipt.json")
        receipt.write_text(json.dumps(report), encoding="utf-8")
        put(receipt_url, receipt, "application/json")
    return report


def matte_codecs(alpha_output):
    return (["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-c:a", "pcm_s16le"]
            if alpha_output else ["-c:v", "libx264", "-preset", "fast", "-crf", "12", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "320k"])


def verify_matte(export, width, height, alpha_output):
    picture, sound, duration, _ = media_probe(export)
    valid_video = picture and ((picture.get("codec_name") == "prores" and picture.get("codec_tag_string") == "ap4h"
                                 and re.fullmatch(r"yuva444p(?:10|12|16)le", picture.get("pix_fmt", "")))
                                if alpha_output else picture.get("codec_name") == "h264" and picture.get("pix_fmt") == "yuv420p")
    if not valid_video or not sound or (picture.get("width"), picture.get("height")) != (width, height):
        raise ExtractionError("The export did not contain the selected matte format and source audio.")
    max_bytes = MAX_OUTPUT_BYTES if alpha_output else 512 * 1024 ** 2 - 1
    if export.stat().st_size > max_bytes:
        raise ExtractionError("The matte is too large. Choose a smaller render size or a shorter range.")
    return {"width": width, "height": height, "durationMs": duration, "hasAudio": True}


def render_pattern_matte(spec, publish_receipt=True):
    from audio_matte import decode_stripe_levels, matte_frames, matte_signals, stripe_frames

    request_id, start, end, orientation, _ = short_render_request(spec, untimed=True)
    pattern, signals = spec.get("mattePattern"), spec.get("signals")
    stripe_signal = spec.get("stripeSignal")
    stripe_levels = decode_stripe_levels(stripe_signal) if pattern == "stripes" else None
    resolution, matte_format = spec.get("resolution", 1080), spec.get("matteFormat")
    valid_pattern = stripe_levels is not None if pattern == "stripes" else matte_signals(pattern, signals)
    if resolution not in (420, 720, 1080) or matte_format not in ("alpha", "luma") or not valid_pattern:
        raise ExtractionError("Invalid audio matte pattern or mappings.")
    width, height = (resolution, resolution * 3 // 2) if orientation == "portrait" else (resolution * 3 // 2, resolution)
    if stripe_levels is not None:
        raw_width, raw_height = stripe_signal["stripeCount"] * 2, 2
    elif pattern == "whole":
        raw_width = raw_height = 2
    else:
        base = {420: 240, 720: 320, 1080: 384}[resolution]
        raw_width, raw_height = (base, base * 3 // 2) if orientation == "portrait" else (base * 3 // 2, base)
    layer_count = 2 if pattern == "flame" else 1
    alpha_output = matte_format == "alpha"
    extension = "mov" if alpha_output else "mp4"
    mime = "video/quicktime" if alpha_output else "video/mp4"
    output_urls = spec.get("outputUrls") or {}
    source_url, video_url = (r2_url(url) for url in (spec.get("sourceUrl"), output_urls.get("video")))
    receipt_url = r2_url(output_urls.get("receipt")) if publish_receipt else None
    core_url = r2_url(output_urls.get("core")) if layer_count == 2 else None
    duration_ms = end - start

    with TemporaryDirectory(prefix="director-pattern-matte-") as directory:
        root = Path(directory)
        exports = [root / f"matte.{extension}"]
        if core_url:
            exports.append(root / f"core.{extension}")
        scaling = "neighbor" if stripe_levels is not None else "bilinear"
        filters = ";".join(
            f"[0:v]crop={raw_width}:{raw_height}:{index * raw_width}:0,scale={width}:{height}:flags={scaling}[v{index}]"
            for index in range(layer_count))
        audio_filter = "aresample=48000:async=1:first_pts=0,apad"
        try:
            with seekable_recording(source_url) as url, TemporaryFile() as errors:
                command = [
                    os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
                    "-protocol_whitelist", "file,pipe", "-f", "rawvideo", "-pixel_format", "rgba" if alpha_output else "gray",
                    "-video_size", f"{raw_width * layer_count}x{raw_height}", "-framerate", "30", "-i", "pipe:0",
                    "-protocol_whitelist", "http,tcp", "-rw_timeout", "120000000",
                    "-ss", str(start / 1000), "-i", url, "-filter_complex_threads", "2", "-filter_complex", filters,
                ]
                for index, export in enumerate(exports):
                    command.extend(["-map", f"[v{index}]", "-map", "1:a:0", "-t", str(duration_ms / 1000),
                                    *matte_codecs(alpha_output), "-threads:v", "2", "-af", audio_filter, "-movflags", "+faststart", str(export)])
                with subprocess.Popen(command, stdin=subprocess.PIPE, stderr=errors) as process:
                    timeout = Timer(60 * 60, process.kill)
                    timeout.start()
                    try:
                        frames = (stripe_frames(stripe_signal, stripe_levels, start, duration_ms, alpha_output)
                                  if stripe_levels is not None else matte_frames(pattern, signals, start, duration_ms, raw_width, raw_height, alpha_output))
                        for pixels in frames:
                            process.stdin.write(pixels)
                        process.stdin.close()
                        if process.wait():
                            raise ExtractionError("Could not encode the matte with its source audio.")
                    finally:
                        timeout.cancel()
                        if process.poll() is None:
                            process.kill()
        except (OSError, subprocess.SubprocessError):
            raise ExtractionError("Could not render the matte with its source audio.") from None
        reports = [verify_matte(export, width, height, alpha_output) for export in exports]
        report = {
            "version": 1, "requestId": request_id, "startMs": start, "endMs": end, **reports[0],
            "format": "prores-4444-alpha" if alpha_output else "mp4", "mattePattern": pattern,
        }
        if stripe_levels is not None:
            report["stripeCount"] = stripe_signal["stripeCount"]
        if core_url:
            core = exports[1]
            report["core"] = {**reports[1], "bytes": core.stat().st_size, "sha256": digest(core)}
            put(core_url, core, mime)
        return publish_short(exports[0], video_url, receipt_url, mime, report)


def render_audio_matte(spec):
    if "stagedMatteLayers" in spec:
        manifest = spec["stagedMatteLayers"]
        if (not isinstance(manifest, dict) or type(manifest.get("bytes")) is not int
                or not 0 < manifest["bytes"] <= 20 * 1024 ** 2
                or not isinstance(manifest.get("sha256"), str) or not re.fullmatch(r"[a-f0-9]{64}", manifest["sha256"])):
            raise ExtractionError("Invalid staged matte measurements.")
        with TemporaryDirectory(prefix="director-matte-input-") as directory:
            path = Path(directory) / "matte-input.json"
            download(r2_url(manifest.get("url")), path, manifest["bytes"])
            if digest(path) != manifest["sha256"]:
                raise ExtractionError("The staged matte measurements did not match the job.")
            spec = {**spec, "matteLayers": json.loads(path.read_text(encoding="utf-8"))}
    if "matteLayers" in spec:
        request_id, start, end, _, _ = short_render_request(spec, untimed=True)
        layers = spec["matteLayers"]
        if not isinstance(layers, list) or not 1 <= len(layers) <= 6 or any(not isinstance(layer, dict) for layer in layers):
            raise ExtractionError("Choose one or more matte layers to render.")
        receipt_url = r2_url((spec.get("outputUrls") or {}).get("receipt"))
        reports = []
        for layer in layers:
            request = {**spec, **{key: layer.get(key) for key in ("mattePattern", "stripeSignal", "signals", "outputUrls")}}
            reports.append(render_pattern_matte(request, publish_receipt=False))
        report = {"version": 1, "requestId": request_id, "startMs": start, "endMs": end, "layers": reports}
        with TemporaryDirectory(prefix="director-matte-receipt-") as directory:
            receipt = Path(directory) / "receipt.json"
            receipt.write_text(json.dumps(report), encoding="utf-8")
            put(receipt_url, receipt, "application/json")
        return report
    if "mattePattern" in spec:
        return render_pattern_matte(spec)
    request_id, start, end, orientation, _ = short_render_request(spec, untimed=True)
    resolution = spec.get("resolution", 1080)
    metric = spec.get("matteMetric")
    matte_format = spec.get("matteFormat", "luma")
    first, hop, audio_start, audio_end = (spec.get(key) for key in ("firstFrameMs", "hopMs", "audioStartMs", "audioEndMs"))
    alpha = spec.get("alpha")
    if (resolution not in (420, 720, 1080) or metric not in ("volume", "bass", "midrange", "treble", "onset")
            or matte_format not in ("alpha", "luma")
            or any(type(value) is not int for value in (first, hop, audio_start, audio_end))
            or hop != 64 or not audio_start < audio_end or first < audio_start
            or not isinstance(alpha, list) or not 1 <= len(alpha) <= 7504
            or any(type(value) is not int or not 0 <= value <= 255 for value in alpha)):
        raise ExtractionError("Invalid audio matte measurements.")
    width, height = (resolution, resolution * 3 // 2) if orientation == "portrait" else (resolution * 3 // 2, resolution)
    alpha_output = matte_format == "alpha"
    pixel_format = "rgba" if alpha_output else "gray"
    format_name = "prores-4444-alpha" if alpha_output else "mp4"
    mime = "video/quicktime" if alpha_output else "video/mp4"
    codecs = matte_codecs(alpha_output)
    outputs = spec.get("outputUrls") or {}
    source_url, video_url, receipt_url = (r2_url(url) for url in (spec.get("sourceUrl"), outputs.get("video"), outputs.get("receipt")))
    duration_ms = end - start
    with TemporaryDirectory(prefix="director-audio-matte-") as directory:
        root = Path(directory)
        raw, export = root / "matte.raw", root / ("matte.mov" if alpha_output else "matte.mp4")
        with raw.open("wb") as stream:
            for frame in range((duration_ms * 30 + 999) // 1000):
                timestamp = start + frame * 1000 / 30
                opacity = 0
                if audio_start <= timestamp < audio_end:
                    sample = max(0, min(len(alpha) - 1, (timestamp - first) / hop))
                    left = int(sample)
                    opacity = round(alpha[left] + (alpha[min(left + 1, len(alpha) - 1)] - alpha[left]) * (sample - left))
                stream.write((bytes((255, 255, 255, opacity)) if alpha_output else bytes((opacity,))) * 4)
        try:
            with seekable_recording(source_url) as url:
                subprocess.run([
                    os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
                    "-protocol_whitelist", "file,pipe", "-f", "rawvideo", "-pixel_format", pixel_format,
                    "-video_size", "2x2", "-framerate", "30", "-i", str(raw),
                    "-protocol_whitelist", "http,tcp", "-rw_timeout", "120000000",
                    "-ss", str(start / 1000), "-i", url, "-t", str(duration_ms / 1000),
                    "-map", "0:v:0", "-map", "1:a:0", "-vf", f"scale={width}:{height}:flags=neighbor",
                    *codecs, "-af", "aresample=48000:async=1:first_pts=0,apad",
                    "-movflags", "+faststart", str(export),
                ], check=True, capture_output=True, timeout=60 * 60)
        except (OSError, subprocess.SubprocessError):
            raise ExtractionError("Could not render the matte with its source audio.") from None
        media = verify_matte(export, width, height, alpha_output)
        return publish_short(export, video_url, receipt_url, mime, {
            "version": 1, "requestId": request_id, "startMs": start, "endMs": end, **media,
            "format": format_name, "matteMetric": metric,
        })


def cut_caption_media(source, output, start_ms, duration_ms, kind, delay_ms=None):
    is_video = kind == "video"
    if is_video:
        encoding = ["-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                    "-vf", "scale=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p",
                    "-af", "aresample=async=1:first_pts=0", "-c:a", "aac", "-movflags", "+faststart"]
    else:
        audio_filter = "aresample=async=1:first_pts=0"
        if delay_ms is not None:
            audio_filter += f",adelay={delay_ms}:all=1,apad"
        encoding = ["-map", "0:a:0", "-af", audio_filter, "-c:a", "pcm_s16le"]
    protocols = "http,tcp" if str(source).startswith("http://") else "file,pipe"
    subprocess.run([
        os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
        "-protocol_whitelist", protocols, "-rw_timeout", "120000000",
        "-ss", str(start_ms / 1000), "-i", str(source), "-t", str(duration_ms / 1000), *encoding, str(output),
    ], check=True, capture_output=True, timeout=10 * 60)


def mux_caption_voice(silent, voice, output):
    subprocess.run([
        os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
        "-protocol_whitelist", "file,pipe", "-i", str(silent), "-i", str(voice),
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "pcm_s16le", "-movflags", "+faststart", str(output),
    ], check=True, capture_output=True, timeout=10 * 60)


def caption_output_sources(spec, untimed):
    voice = spec.get("voice")
    clips = spec.get("clips")
    if (not untimed and (not isinstance(voice, dict) or type(voice.get("offsetMs")) is not int or abs(voice["offsetMs"]) > 86_400_000)
            or not isinstance(clips, list) or len(clips) > 200):
        raise ExtractionError("Invalid caption export sources.")
    voice_url = None if untimed else r2_url(voice.get("sourceUrl"))
    for clip in clips:
        if (not isinstance(clip, dict) or type(clip.get("sourceFileId")) is not int or clip["sourceFileId"] < 1
                or clip.get("kind") not in ("audio", "video") or type(clip.get("localStartMs")) is not int
                or not 0 <= clip["localStartMs"] <= 172_800_000):
            raise ExtractionError("Invalid matching clip source.")
        r2_url(clip.get("sourceUrl"))
        r2_url(clip.get("outputUrl"))
    if len({clip["sourceFileId"] for clip in clips}) != len(clips):
        raise ExtractionError("Matching clip sources must be unique.")
    return voice_url, None if untimed else voice["offsetMs"], clips


def publish_matching_clips(clips, root, duration):
    receipts = []
    for clip in clips:
        video = clip["kind"] == "video"
        extension, mime = ("mp4", "video/mp4") if video else ("wav", "audio/wav")
        target = root / f'clip-{clip["sourceFileId"]}.{extension}'
        try:
            with seekable_recording(clip["sourceUrl"]) as source:
                cut_caption_media(source, target, clip["localStartMs"], duration, clip["kind"])
        except (OSError, subprocess.SubprocessError):
            raise ExtractionError(f'Could not cut matching clip from file #{clip["sourceFileId"]}.') from None
        picture, sound, actual_duration, _ = media_probe(target)
        if not (picture if video else sound) or abs(actual_duration - duration) > (150 if video else 34):
            raise ExtractionError(f'File #{clip["sourceFileId"]} did not cover the selected timeline range.')
        receipt = {"sourceFileId": clip["sourceFileId"], "bytes": target.stat().st_size,
                   "sha256": digest(target), "durationMs": actual_duration}
        if video:
            receipt.update({"width": picture["width"], "height": picture["height"]})
        put(clip["outputUrl"], target, mime)
        receipts.append(receipt)
        target.unlink()
    return receipts


def render_caption_overlay(spec):
    style = spec.get("captionStyle")
    untimed = style in ("credits-scrolling", "credits-scrolling-portrait")
    typing = style == "rgb-typing"
    mentions = style == "narration-3"
    silent_overlay = untimed or typing
    if not silent_overlay and not mentions and style not in (
        "cartoonish", "guitar-string", "guitar-string-v2", "guitar-string-v3", "narration-1", "narration-2", "rgb-pop"
    ):
        raise ExtractionError("Unknown caption style.")
    request_id, start, end, orientation, words = short_render_request(spec, silent_overlay)
    resolution = spec.get("resolution", 1080)
    expected_size = render_dimensions(orientation, resolution)
    output = spec.get("outputUrls") or {}
    video_url, receipt_url = (r2_url(output.get(key)) for key in ("video", "receipt"))
    duration = end - start
    with_media = spec.get("task") == "session.render-caption-outputs"
    has_voice = with_media and not silent_overlay
    if with_media:
        voice_url, voice_offset, clip_specs = caption_output_sources(spec, silent_overlay)
    if untimed:
        credits = spec.get("creditsText")
        if not isinstance(credits, str) or not credits.strip() or len(credits) > 6000:
            raise ExtractionError("Enter credits text up to 6,000 characters.")
        style_input = {"creditsText": credits}
    elif typing:
        style_input = {"typingCues": spec.get("typingCues")}
    elif mentions:
        style_input = {"captions": short_render_captions(words, duration, duration),
                       "mentions": spec.get("mentions"), "cast": spec.get("cast")}
    else:
        captions = short_render_captions(words, duration, duration)
        try:
            features = clip_audio_features(spec["analysis"], start, duration)
        except (OSError, ValueError, KeyError, TypeError, ArithmeticError):
            raise ExtractionError("The saved audio analysis could not be loaded for this range.") from None
        style_input = {"captions": captions, "audioFeatures": features}
    with TemporaryDirectory(prefix="director-captions-") as directory:
        root = Path(directory)
        staged, rendered = root / "input", root / "output"
        staged.mkdir()
        rendered.mkdir()
        if mentions:
            stage_render_assets(spec.get("assets"), staged, r"icon-[0-9]+\.(?:svg|png|jpg|webp)", 100, 128 * 1024 ** 2)
        if has_voice:
            voice = root / "voice.wav"
            try:
                with seekable_recording(voice_url) as source:
                    cut_caption_media(source, voice, max(0, start - voice_offset), duration, "audio", max(0, voice_offset - start))
            except (OSError, subprocess.SubprocessError):
                raise ExtractionError("Could not cut the recorded voice for the caption MOV.") from None
        manifest = {
            "version": 1, "task": "session.render-captions", "captionStyle": style,
            "orientation": orientation, "resolution": resolution, "durationMs": duration, **style_input,
        }
        if style in ("guitar-string-v2", "guitar-string-v3") and "guitarString" in spec:
            manifest["guitarString"] = spec["guitarString"]
        if style == "narration-2" or mentions:
            color = spec.get("highlightColor", "#ffbf57")
            if not isinstance(color, str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", color):
                raise ExtractionError("Invalid narration highlight color.")
            manifest["highlightColor"] = color.lower()
        run_session_renderer(staged, rendered, manifest)
        export = rendered / "captions.mov"
        if has_voice:
            silent = export
            export = rendered / "captions-with-voice.mov"
            try:
                mux_caption_voice(silent, voice, export)
            except (OSError, subprocess.SubprocessError):
                raise ExtractionError("Could not add recorded voice to the caption MOV.") from None
            silent.unlink()
        picture, sound, rendered_duration, _ = media_probe(export)
        if (not picture or (picture.get("width"), picture.get("height")) != expected_size
                or bool(sound) != has_voice or picture.get("codec_name") != "prores" or picture.get("codec_tag_string") != "ap4h"
                or not re.fullmatch(r"yuva444p(?:10|12|16)le", picture.get("pix_fmt", ""))):
            raise ExtractionError("The caption render did not match the ProRes 4444 alpha and audio settings.")
        report = {
            "version": 1, "requestId": request_id, "startMs": start, "endMs": end, "durationMs": rendered_duration,
            "width": picture["width"], "height": picture["height"], "format": "prores-4444-alpha",
        }
        if "guitarString" in manifest:
            report["guitarString"] = manifest["guitarString"]
        if "highlightColor" in manifest:
            report["highlightColor"] = manifest["highlightColor"]
        if with_media:
            report.update({"hasVoice": has_voice, "clips": publish_matching_clips(clip_specs, root, duration)})
        return publish_short(export, video_url, receipt_url, "video/quicktime", report)


def render_short(spec):
    request_id, start, end, orientation, words = short_render_request(spec)
    output = spec.get("outputUrls") or {}
    source_url, video_url, receipt_url = (r2_url(url) for url in (spec.get("sourceUrl"), output.get("video"), output.get("receipt")))
    with TemporaryDirectory(prefix="director-short-") as directory:
        root = Path(directory)
        staged, rendered = root / "input", root / "output"
        staged.mkdir()
        rendered.mkdir()
        clip = staged / "source.mp4"
        analysis = spec.get("analysis")
        if analysis is not None and (not isinstance(analysis, dict) or type(analysis.get("audioStartMs")) is not int
                                     or type(analysis.get("audioDurationMs")) is not int):
            raise ExtractionError("The normalized audio is missing its recording offset.")
        # Seek against R2 using byte ranges. Only the short is staged for Remotion.
        try:
            with ExitStack() as stack:
                local_url = stack.enter_context(seekable_recording(source_url))
                network = ["-protocol_whitelist", "http,tcp", "-rw_timeout", "120000000"]
                audio_input, audio_map, audio_filter = [], "0:a:0", "aresample=async=1:first_pts=0"
                if analysis is not None:
                    audio_url = stack.enter_context(seekable_recording(r2_url(analysis["audioUrl"])))
                    offset = analysis["audioStartMs"]
                    if end <= offset or start >= offset + analysis["audioDurationMs"]:
                        raise ExtractionError("The selected range does not contain normalized audio.")
                    audio_input = [*network, "-ss", str(max(0, start - offset) / 1000), "-i", audio_url]
                    audio_map = "1:a:0"
                    audio_filter += f",adelay={max(0, offset - start)}:all=1,apad"
                subprocess.run([
                    os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-hide_banner", "-v", "error",
                    *network, "-ss", str(start / 1000), "-i", local_url, *audio_input, "-t", str((end - start) / 1000),
                    "-map", "0:v:0", "-map", audio_map, "-vf",
                    "scale=w='min(iw,1620)':h='min(ih,1620)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                    "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-af", audio_filter, "-movflags", "+faststart", str(clip),
                ], check=True, capture_output=True, timeout=10 * 60)
        except (OSError, subprocess.SubprocessError):
            raise ExtractionError("Could not read the selected range of the recording from R2.") from None
        video, audio, clip_duration, _ = media_probe(clip)
        duration = min(end - start, clip_duration)
        if not video or not audio or duration < end - start - 100 or duration < 1:
            raise ExtractionError("The recording did not contain audio and video for the whole selected range.")
        captions = short_render_captions(words, duration, end - start)
        features = {}
        if analysis is not None:
            try:
                features["audioFeatures"] = clip_audio_features(analysis, start, duration)
            except (OSError, ValueError, KeyError, TypeError, ArithmeticError):
                raise ExtractionError("The saved audio analysis could not be loaded for this range.") from None
        run_session_renderer(staged, rendered, {
            "version": 1, "task": "session.render", "style": "speech-3d", "source": clip.name,
            "title": "Speech short", "orientation": orientation, "startMs": 0, "endMs": duration,
            "openingMs": 0, "creditsMs": 0, "captions": captions, **features,
        })
        export = rendered / "video.mp4"
        picture, sound, rendered_duration, _ = media_probe(export)
        if not picture or not sound:
            raise ExtractionError("The short render did not contain video and audio.")
        return publish_short(export, video_url, receipt_url, "video/mp4", {
            "version": 1, "requestId": request_id, "startMs": start, "endMs": end,
            "durationMs": rendered_duration, "width": picture["width"], "height": picture["height"],
        })


def stage_story_music(staged, render):
    source = staged / "music.audio"
    output = staged / "music.wav"
    duration = render.get("durationMs")
    if type(duration) is not int or not 500 <= duration <= 480000:
        raise ExtractionError("Invalid story music duration.")
    command = [os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe"]

    def decode(options):
        subprocess.run([*command, *options], check=True, capture_output=True, timeout=180)

    loop = render.get("musicLoop")
    try:
        if loop is None:
            decode(["-i", str(source), "-t", str(duration / 1000), "-vn", "-ar", "48000", "-ac", "2", str(output)])
        else:
            _, audio, audio_duration, _ = media_probe(source)
            if loop == "whole":
                loop = {"startMs": 0, "endMs": audio_duration}
            if not isinstance(loop, dict):
                raise ExtractionError("Invalid story music loop.")
            start, end = loop.get("startMs"), loop.get("endMs")
            if type(start) is not int or type(end) is not int or not 0 <= start <= end - 34 or end > 86400000:
                raise ExtractionError("Invalid story music loop.")
            if not audio or start >= audio_duration or end > audio_duration + 50:
                raise ExtractionError("The story music loop is outside the audio track.")
            period = end - start
            segment = staged / "music-cycle.wav" if period < duration else output
            samples = min(period, duration) * 48
            decode(["-ss", str(start / 1000), "-i", str(source), "-vn",
                    "-af", f"aresample=48000,apad,atrim=end_sample={samples}", "-ac", "2", "-c:a", "pcm_s16le", str(segment)])
            if period < duration:
                # Repeat the exact decoded PCM samples on the same millisecond
                # period the server uses for the cut marks.
                with wave.open(str(segment), "rb") as cycle, wave.open(str(output), "wb") as track:
                    if cycle.getnframes() != samples:
                        raise ExtractionError("The decoded music loop does not match its marked duration.")
                    track.setparams(cycle.getparams())
                    frame_bytes = cycle.getnchannels() * cycle.getsampwidth()
                    for offset in range(0, duration * 48, samples):
                        cycle.rewind()
                        remaining = min(samples, duration * 48 - offset)
                        while remaining:
                            frames = min(remaining, 48000)
                            pcm = cycle.readframes(frames)
                            if len(pcm) != frames * frame_bytes:
                                raise ExtractionError("The decoded music loop is incomplete.")
                            track.writeframesraw(pcm)
                            remaining -= frames
    except (OSError, subprocess.SubprocessError, EOFError, wave.Error):
        raise ExtractionError("The music could not be decoded.") from None
    return {**render, "music": output.name}


def stage_render_assets(assets, staged, file_pattern, max_count, max_bytes):
    if not isinstance(assets, list) or len(assets) > max_count:
        raise ExtractionError("Invalid render asset list.")
    read_bytes = 0
    names = set()
    for asset in assets:
        if not isinstance(asset, dict):
            raise ExtractionError("Invalid render asset.")
        name, size = asset.get("file"), asset.get("bytes")
        if (not isinstance(name, str) or not re.fullmatch(file_pattern, name)
                or name in names or type(size) is not int or not 0 < size <= 256 * 1024 ** 2):
            raise ExtractionError("Invalid render asset.")
        names.add(name)
        read_bytes += size
        if read_bytes > max_bytes:
            raise ExtractionError("The render media exceeds the staging limit.")
        download(r2_url(asset.get("url")), staged / name, size)
    return names


def render_story(spec):
    request_id = spec.get("requestId")
    render, assets, output = spec.get("render"), spec.get("assets"), spec.get("outputUrls")
    if (spec.get("version") != 1 or not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9-]{36}", request_id)
            or not isinstance(render, dict) or not isinstance(assets, list) or len(assets) > 1000 or not isinstance(output, dict)):
        raise ExtractionError("Invalid story render job.")
    expected_size = render_dimensions(render.get("orientation"), render.get("resolution", 1080))
    video_url, cover_url, receipt_url = (r2_url(output.get(name)) for name in ("video", "cover", "receipt"))
    with TemporaryDirectory(prefix="director-story-") as directory:
        root = Path(directory)
        staged, rendered = root / "input", root / "output"
        staged.mkdir()
        rendered.mkdir()
        names = stage_render_assets(assets, staged, r"(?:icon-[0-9]+\.(?:svg|png|jpg|webp)|voice-[0-9]+\.wav|music\.audio)",
                                    1000, 512 * 1024 ** 2)
        cuts = spec.get("voiceCuts", [])
        if not isinstance(cuts, list) or len(cuts) > 15000:
            raise ExtractionError("Invalid recorded speech cut list.")
        for cut in cuts:
            if not isinstance(cut, dict):
                raise ExtractionError("Invalid recorded speech cut.")
            name, start, duration = cut.get("file"), cut.get("startMs"), cut.get("durationMs")
            if (not isinstance(name, str) or not re.fullmatch(r"voice-[0-9]+(?:-[0-9]+)?\.wav", name) or name in names
                    or type(start) is not int or type(duration) is not int or start < 0 or not 34 <= duration <= 480000):
                raise ExtractionError("Invalid recorded speech cut.")
            names.add(name)
            try:
                with seekable_recording(r2_url(cut.get("sourceUrl"))) as source:
                    cut_caption_media(source, staged / name, start, duration, "audio")
            except (OSError, subprocess.SubprocessError):
                raise ExtractionError("Could not cut recorded speech for the story.") from None
        if render.get("music") == "music.audio":
            render = stage_story_music(staged, render)
        run_session_renderer(staged, rendered, {"version": 1, "task": "session.render-story", "render": render})
        export = rendered / "video.mp4"
        picture, sound, duration, _ = media_probe(export)
        expects_audio = render.get("music") or any(
            scene.get("voice") or scene.get("voiceClips") or scene.get("caption") == "rgb-typing" for scene in render["scenes"]
        )
        if (not picture or (picture.get("width"), picture.get("height")) != expected_size
                or (not render.get("range") and expects_audio and not sound)):
            raise ExtractionError("The story is missing its expected frame size or media streams.")
        cover = rendered / "cover.png"
        put(cover_url, cover, "image/png")
        return publish_short(export, video_url, receipt_url, "video/mp4", {
            "cover": {"bytes": cover.stat().st_size, "sha256": digest(cover)},
            "version": 1, "requestId": request_id, "durationMs": duration,
            "width": picture["width"], "height": picture["height"],
        })


def render_clock_scene(spec):
    request_id, output = spec.get("requestId"), spec.get("outputUrls")
    if (spec.get("version") != 1 or not isinstance(request_id, str)
            or not re.fullmatch(r"[a-f0-9-]{36}", request_id) or not isinstance(output, dict)):
        raise ExtractionError("Invalid Clock Scene render job.")
    formats = {
        "sky": ("sky-background.mp4", "video/mp4", "h264"),
        "overlay": ("sky-overlay.mov", "video/quicktime", "prores"),
        "photo": ("original-photo.png", "image/png", None),
    }
    if set(output) - {"video", "receipt", *formats}:
        raise ExtractionError("Unknown Clock Scene export.")
    video_url, receipt_url = (r2_url(output.get(name)) for name in ("video", "receipt"))
    extras = {name: r2_url(output[name]) for name in formats if name in output}
    with TemporaryDirectory(prefix="clock-scene-") as directory:
        root = Path(directory)
        staged, rendered = root / "input", root / "output"
        staged.mkdir()
        rendered.mkdir()
        names = stage_render_assets(spec.get("assets"), staged, r"clock\.(?:png|json)", 2, 100_000_000 + 4 * 1024 ** 2)
        if names != {"clock.png", "clock.json"} or (staged / "clock.json").stat().st_size > 4 * 1024 ** 2:
            raise ExtractionError("The Clock Scene photo or edit is missing or too large.")
        manifest = json.loads((staged / "clock.json").read_text(encoding="utf-8"))
        with (staged / "clock.png").open("rb") as png:
            header = png.read(24)
        if len(header) != 24 or header[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
            raise ExtractionError("The original Clock Scene PNG is invalid.")
        photo_width, photo_height = struct.unpack(">II", header[16:])
        photo_size = manifest.get("photoSize")
        if photo_size is not None and photo_size != {"width": photo_width, "height": photo_height}:
            raise ExtractionError("The Clock Scene PNG dimensions do not match the staged render.")
        width, height = (1080, 1350)
        if photo_size and manifest["edit"].get("fullFrame"):
            width, height = photo_width + photo_width % 2, photo_height + photo_height % 2
        music = spec.get("music")
        if music is not None:
            if not isinstance(music, dict):
                raise ExtractionError("Invalid Clock Scene music excerpt.")
            start, length = music.get("startMs"), music.get("durationMs")
            if (type(start) is not int or type(length) is not int or not 0 <= start <= 86400000
                    or not 333 <= length <= 480000):
                raise ExtractionError("Invalid Clock Scene music excerpt.")
            try:
                with seekable_recording(r2_url(music.get("url"))) as source:
                    cut_caption_media(source, staged / "music.wav", start, length, "audio")
                _, audio, audio_duration, _ = media_probe(staged / "music.wav")
                if not audio or abs(audio_duration - length) > 34:
                    raise ExtractionError("The music excerpt is outside the uploaded audio.")
            except (OSError, subprocess.SubprocessError):
                raise ExtractionError("Could not read the selected music excerpt.") from None
        run_session_renderer(staged, rendered, {"version": 1, "task": "session.render-clock-scene", "outputs": list(extras)})
        export = rendered / "video.mp4"
        if music is not None:
            scored = rendered / "scored.mp4"
            # Match the editor's one-second fade, shortened for subsecond cuts.
            fade_ms = min(1000, length)
            fade = f"afade=t=out:st={(length - fade_ms) / 1000}:d={fade_ms / 1000}"
            try:
                subprocess.run([
                    os.environ.get("FFMPEG", "ffmpeg"), "-nostdin", "-v", "error",
                    "-protocol_whitelist", "file,pipe", "-i", str(export), "-i", str(staged / "music.wav"),
                    "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-ar", "48000",
                    "-af", fade, "-t", str(length / 1000), "-movflags", "+faststart", str(scored),
                ], check=True, capture_output=True, timeout=180)
            except (OSError, subprocess.SubprocessError):
                raise ExtractionError("Could not mix the music excerpt into the Clock Scene.") from None
            export = scored
        picture, audio, duration, _ = media_probe(export)
        if not picture or (picture.get("width"), picture.get("height")) != (width, height) or picture.get("codec_name") != "h264":
            raise ExtractionError("The Clock Scene MP4 is missing its expected video stream.")
        if music is not None and not audio:
            raise ExtractionError("The Clock Scene MP4 is missing its music excerpt.")
        if picture.get("avg_frame_rate") != "30/1":
            raise ExtractionError("The Clock Scene MP4 does not run at 30 fps.")
        report = {"version": 1, "requestId": request_id, "durationMs": duration, "width": width, "height": height, "fps": 30}
        if extras:
            report["outputs"] = {}
        for name, url in extras.items():
            filename, mime, codec = formats[name]
            file = rendered / filename
            if name == "photo":
                metadata = {"width": photo_width, "height": photo_height}
            else:
                layer, _, layer_duration, _ = media_probe(file)
                if (not layer or (layer.get("width"), layer.get("height")) != (width, height)
                        or layer.get("codec_name") != codec or layer.get("avg_frame_rate") != "30/1"
                        or (name == "overlay" and not layer.get("pix_fmt", "").startswith("yuva444p"))):
                    raise ExtractionError("A Clock Scene layer has an unexpected format.")
                metadata = {"width": width, "height": height, "fps": 30, "durationMs": layer_duration}
            report["outputs"][name] = {**metadata, "bytes": file.stat().st_size, "sha256": digest(file)}
            put(url, file, mime)
        return publish_short(export, video_url, receipt_url, "video/mp4", report)



def handler(event):
    spec = event.get("input") or {}
    task = spec.get("task") if isinstance(spec, dict) else None
    try:
        if task == "session.keyboard-sync":
            return run_keyboard_sync(spec)
        if task == "session.extract":
            return run_extraction(spec)
        if task == "session.render-clock-scene":
            return render_clock_scene(spec)
        if task == "session.render-story":
            return render_story(spec)
        if task == "session.render-3d-short":
            return render_short(spec)
        if task in ("session.render-captions", "session.render-caption-outputs"):
            return render_caption_overlay(spec)
        if task == "session.render-audio-matte":
            return render_audio_matte(spec)
        if task == "session.analyze-audio":
            return run_audio_analysis(spec)
        if task == "session.analyze-harmony":
            return run_harmony_analysis(spec)
        raise ExtractionError("Unsupported CPU worker job.")
    except ExtractionError as error:
        return {"error": str(error)}
    except Exception:
        # Do not echo provider input or signed URLs in external logs.
        return {"error": "The Director worker encountered an unexpected media or transfer error."}


if __name__ == "__main__":
    import runpod
    runpod.serverless.start({"handler": handler})

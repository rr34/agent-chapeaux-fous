import hashlib
import importlib.util
from contextlib import nullcontext
from io import BytesIO
import json
import math
import os
from pathlib import Path
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import wave
import zlib

import audio_analysis
import worker


def frame_png(width, height):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    pixels = b"".join(b"\0" + bytes((180, 72, y)) * width for y in range(height))
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


class ExtractionTest(unittest.TestCase):
    def test_render_failure_keeps_stage_and_safe_diagnostic(self):
        progress = BytesIO(b'{"type":"stage","name":"encoding the video"}\n{"type":"progress","percent":45}\n')
        diagnostics = BytesIO(b'{"type":"error","message":"Browser closed while opening https://r2.example/private?secret=123"}\n')
        error = subprocess.CalledProcessError(1, "node")
        self.assertEqual(worker.renderer_failure(error, progress, diagnostics),
                         "Remotion failed while encoding the video (45%). Browser closed while opening [URL]")
        self.assertEqual(worker.renderer_failure(subprocess.CalledProcessError(-9, "node"), progress, BytesIO()),
                         "Remotion failed while encoding the video (45%). Renderer process was killed (SIGKILL).")

    def test_clip_character_mentions_stage_icons_without_audio_measurements(self):
        spec = {
            "version": 1, "task": "session.render-caption-outputs", "requestId": "a" * 36,
            "startMs": 2000, "endMs": 3000, "orientation": "landscape", "resolution": 420, "captionStyle": "narration-3",
            "voice": {"sourceUrl": "aligned.wav", "offsetMs": 500}, "clips": [],
            "captions": [{"startMs": 100, "endMs": 500, "text": "Postgres"}],
            "mentions": [{"start": 0, "end": 8, "text": "Postgres", "characterId": "pg"}],
            "cast": [{"id": "pg", "name": "PostgreSQL", "icon": "icon-72.svg"}],
            "assets": [{"file": "icon-72.svg", "url": "logo.svg", "bytes": 5}],
            "outputUrls": {"video": "captions.mov", "receipt": "receipt.json"},
        }

        def render(staged, rendered, manifest):
            self.assertEqual((staged / "icon-72.svg").read_text(), "<svg>")
            self.assertEqual(manifest["durationMs"], 1000)
            self.assertEqual(manifest["resolution"], 420)
            self.assertEqual(manifest["mentions"], spec["mentions"])
            self.assertEqual(manifest["cast"], spec["cast"])
            self.assertNotIn("audioFeatures", manifest)
            (rendered / "captions.mov").touch()

        picture = {"width": 630, "height": 420, "codec_name": "prores", "codec_tag_string": "ap4h", "pix_fmt": "yuva444p10le"}
        with patch.object(worker, "r2_url", side_effect=lambda url: url), \
                patch.object(worker, "download", side_effect=lambda url, path, size: path.write_text("<svg>")), \
                patch.object(worker, "seekable_recording", side_effect=nullcontext), \
                patch.object(worker, "cut_caption_media") as cut, patch.object(worker, "mux_caption_voice"), \
                patch.object(worker, "run_session_renderer", side_effect=render), \
                patch.object(worker, "media_probe", return_value=(picture, {"codec_name": "pcm_s16le"}, 1000, None)), \
                patch.object(worker, "publish_short", side_effect=lambda *args: args[-1]):
            result = worker.render_caption_overlay(spec)
        self.assertEqual(cut.call_args.args[2:], (1500, 1000, "audio", 0))
        self.assertTrue(result["hasVoice"])
        self.assertEqual(result["format"], "prores-4444-alpha")

    @unittest.skipUnless(
        shutil.which(os.environ.get("FFMPEG", "ffmpeg")) and shutil.which(os.environ.get("FFPROBE", "ffprobe")),
        "FFmpeg and ffprobe are required to check decoded music loops.",
    )
    def test_story_music_repeats_the_selected_samples_at_the_same_phase(self):
        with TemporaryDirectory() as directory:
            staged = Path(directory)
            with wave.open(str(staged / "music.audio"), "wb") as source:
                source.setparams((2, 2, 48000, 0, "NONE", "not compressed"))
                for value in (1000, 3000, 6000, 9000):
                    source.writeframes(struct.pack("<hh", value, value) * 24000)
            render = worker.stage_story_music(staged, {
                "durationMs": 3200, "music": "music.audio", "musicLoop": {"startMs": 500, "endMs": 1500},
            })
            self.assertEqual(render["music"], "music.wav")
            with wave.open(str(staged / "music.wav"), "rb") as music:
                self.assertEqual(music.getnframes(), 3200 * 48)
                for ms, expected in [(100, 3000), (650, 6000), (1100, 3000), (1650, 6000), (2100, 3000), (2650, 6000), (3100, 3000)]:
                    music.setpos(ms * 48)
                    self.assertEqual(struct.unpack("<hh", music.readframes(1)), (expected, expected))
            (staged / "music.wav").unlink()
            (staged / "music-cycle.wav").unlink()
            render = worker.stage_story_music(staged, {"durationMs": 4500, "music": "music.audio", "musicLoop": "whole"})
            self.assertEqual(render["music"], "music.wav")
            with wave.open(str(staged / "music.wav"), "rb") as music:
                self.assertEqual(music.getnframes(), 4500 * 48)
                for ms, expected in [(100, 1000), (1750, 9000), (2100, 1000), (3750, 9000), (4100, 1000)]:
                    music.setpos(ms * 48)
                    self.assertEqual(struct.unpack("<hh", music.readframes(1)), (expected, expected))

    def test_single_marked_tap_searches_beyond_the_recording_edges(self):
        patterns = worker.validate_patterns({
            "first": [{"keyboardUs": 211_000_000, "offsetsMs": [0], "marked": True}],
            "last": [], "checks": [], "marked": True,
        })

        def transients(_source, low, high):
            return [peak for peak in [(200_000, 1, 0.96), (250_000, 1, 0.78)] if low <= peak[0] < high]

        with patch.object(worker, "audio_transients", side_effect=transients):
            matches = worker.analyze_keyboard_sync("audio", patterns, 250, 600_250, 600_000)
        self.assertEqual(matches, {"first": [
            {"keyboardUs": 211_000_000, "sourceUs": 200_250_000, "score": 0.96},
            {"keyboardUs": 211_000_000, "sourceUs": 250_250_000, "score": 0.78},
        ], "last": [], "checks": []})

    def test_audio_analysis_reuses_the_saved_normalized_wav(self):
        audio_bytes = b"fixed saved wav"
        normalization = {"integratedLufs": None, "targetLufs": -16, "gainDb": 0}
        timing = {"sourceDurationMs": 3000, "audioDurationMs": 2900, "audioStartMs": 100}
        selected_tools = ("ffmpeg", "scipy")

        def download(url, path, size):
            self.assertEqual((url, size), ("saved-wav", len(audio_bytes)))
            path.write_bytes(audio_bytes)

        def analyze(path, work, source_id, offset_ms, tools):
            self.assertEqual((path.read_bytes(), source_id, offset_ms), (audio_bytes, 42, 100))
            self.assertEqual(tools, selected_tools)
            outputs = {}
            for tool in tools:
                artifact = work / f"{tool}.json"
                artifact.write_text("{}")
                outputs[tool] = {"path": artifact, "frameDataOffset": 1}
            return {"hopMs": 64}, outputs

        with (patch.object(worker, "r2_url", side_effect=lambda value: value),
              patch.object(worker, "download", side_effect=download),
              patch.object(worker, "put") as upload,
              patch.object(audio_analysis, "analyze_audio", side_effect=analyze)):
            report = worker.run_audio_analysis({
                "version": 1, "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                "sourceFileId": 42, "sourceBytes": 100, "sourceUrl": "recording",
                "tools": list(reversed(selected_tools)),
                "audioSource": {"fileId": 51, "url": "saved-wav", "bytes": len(audio_bytes),
                                "sha256": hashlib.sha256(audio_bytes).hexdigest(), "timing": timing,
                                "normalization": normalization},
                "outputUrls": {name: name for name in (*selected_tools, "audio", "receipt")},
            })
        self.assertEqual(report["audioSourceFileId"], 51)
        self.assertEqual(tuple(report["artifacts"]), selected_tools)
        self.assertEqual([call.args[0] for call in upload.call_args_list], [*selected_tools, "receipt"])

    def test_audio_analysis_decodes_a_source_with_no_video_stream(self):
        source = b"compressed audio fixture"
        timing = {"sourceDurationMs": 3000, "audioDurationMs": 2980, "audioStartMs": 0,
                  "audioNormalization": {"gainDb": 0, "targetLufs": -16, "integratedLufs": None}}

        def download(url, path, size):
            self.assertEqual((url, size), ("track.mp3", len(source)))
            path.write_bytes(source)

        def extract(path, crops, audio, probe, normalize):
            self.assertEqual(path.read_bytes(), source)
            self.assertFalse(crops)
            self.assertIsNone(probe[0])
            self.assertTrue(normalize)
            audio.write_bytes(b"normalized WAV")
            return timing

        def analyze(audio, work, source_id, start, tools):
            self.assertEqual((audio.read_bytes(), source_id, start, tools), (b"normalized WAV", 42, 0, ("ffmpeg",)))
            measurements = work / "ffmpeg.json"
            measurements.write_text("{}")
            return {"hopMs": 64}, {"ffmpeg": {"path": measurements, "frameDataOffset": 1}}

        with (patch.object(worker, "r2_url", side_effect=lambda value: value),
              patch.object(worker, "download", side_effect=download),
              patch.object(worker, "media_probe", return_value=(None, {"codec_type": "audio"}, 3000, 0)),
              patch.object(worker, "extract", side_effect=extract),
              patch.object(worker, "put") as upload,
              patch.object(audio_analysis, "analyze_audio", side_effect=analyze)):
            report = worker.run_audio_analysis({
                "version": 1, "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                "sourceFileId": 42, "sourceBytes": len(source), "sourceUrl": "track.mp3",
                "tools": ["ffmpeg"], "outputUrls": {"ffmpeg": "frames", "audio": "wav", "receipt": "receipt"},
            })
        self.assertEqual(report["audioDurationMs"], 2980)
        self.assertEqual([call.args[0] for call in upload.call_args_list], ["frames", "wav", "receipt"])

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "SciPy is not installed")
    def test_scipy_only_produces_one_measurement_track(self):
        with TemporaryDirectory() as directory:
            work = Path(directory)
            audio = work / "audio.wav"
            with wave.open(str(audio), "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                wav.writeframes(b"\0" * 32000)
            grid, outputs = audio_analysis.analyze_audio(audio, work, 42, 100, ("scipy",))
            self.assertEqual(tuple(outputs), ("scipy",))
            report = json.loads(outputs["scipy"]["path"].read_text())
            self.assertEqual(len(report["frames"]), grid["frameCount"])
            self.assertEqual(report["firstFrameMs"], 164)
            self.assertEqual(sorted(path.name for path in work.iterdir()), ["audio.wav", "scipy.json"])

    def test_tap_matching_uses_the_local_extracted_audio_before_upload(self):
        timing = {"sourceDurationMs": 3000, "audioDurationMs": 2900, "audioStartMs": 100}

        def extract(recording, _crops, audio, _probe, _normalize):
            self.assertTrue(recording.is_file())
            audio.write_bytes(b"local wav")
            return timing.copy()

        with (patch.object(worker, "r2_url", side_effect=lambda value: value),
              patch.object(worker, "download", side_effect=lambda _url, target, _size: target.write_bytes(b"video")),
              patch.object(worker, "media_probe", return_value=({}, {}, 3000, 0)),
              patch.object(worker, "extract", side_effect=extract),
              patch.object(worker, "put") as upload):
            def match(audio, _patterns, offset, source_duration, audio_duration):
                self.assertEqual((offset, source_duration, audio_duration), (100, 3000, 2900))
                self.assertEqual(audio.read_bytes(), b"local wav")
                upload.assert_not_called()
                return {"first": [], "last": []}

            with patch.object(worker, "analyze_keyboard_sync", side_effect=match):
                pattern = {"keyboardUs": 100000, "offsetsMs": [0, 140, 310]}
                report = worker.run_extraction({
                    "version": 1, "task": "session.extract", "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                    "sourceBytes": 5, "sourceUrl": "recording", "extractCrop": False, "extractAudio": True,
                    "outputUrls": {"audio": "audio", "receipt": "receipt"}, "syncPatterns": {"first": [pattern], "last": [pattern]},
                })
        self.assertEqual(report["syncMatches"], {"first": [], "last": []})
        self.assertEqual([call.args[0] for call in upload.call_args_list], ["audio", "receipt"])

    def test_returns_two_crops_one_audio_and_separate_activity_reports_from_one_download(self):
        width, height = 160, 90
        ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
        account = "a" * 32
        bucket = "example"
        base = f"https://{account}.r2.cloudflarestorage.com/{bucket}"
        signed = {name: f"{base}/{name}?X-Amz-Signature=example"
                  for name in ("source", "face", "screen", "audio", "receipt")}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.mp4"
            still = root / "source.png"
            still.write_bytes(frame_png(width, height))
            subprocess.run([ffmpeg, "-v", "error", "-loop", "1", "-framerate", "10", "-i", str(still),
                            "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-c:v", "libx264",
                            "-pix_fmt", "yuv420p", "-c:a", "aac", str(source)], check=True)
            crop = {"x": 20, "y": 18, "width": 80, "height": 46, "sourceWidth": width, "sourceHeight": height}
            screen_crop = {**crop, "x": 100, "y": 0, "width": 60, "height": 90}
            uploaded = []

            def download(url, filename, size):
                self.assertEqual(url, signed["source"])
                self.assertEqual(size, source.stat().st_size)
                shutil.copyfile(source, filename)

            def put(url, filename, mime):
                role = next(name for name, value in signed.items() if url == value)
                uploaded.append(role)
                self.assertEqual(mime, worker.ALLOWED_OUTPUTS[role])
                shutil.copyfile(filename, root / filename.name)

            with (patch.dict(os.environ, {"R2_ACCOUNT_ID": account, "R2_BUCKET": bucket}),
                  patch.object(worker, "download", side_effect=download) as retrieved,
                  patch.object(worker, "put", side_effect=put),
                  patch.object(worker, "analyze_video_activity", wraps=worker.analyze_video_activity) as scan):
                result = worker.run_extraction({
                    "version": 1, "task": "session.extract", "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                    "sourceBytes": source.stat().st_size, "sourceUrl": signed["source"], "crop": crop, "detectActivity": True,
                    "screenCrop": screen_crop, "perVideoActivity": True,
                    "outputUrls": {name: signed[name] for name in worker.ALLOWED_OUTPUTS},
                })
                retrieved.assert_called_once()
                self.assertEqual([(call.args[0].name, call.args[1]) for call in scan.call_args_list], [
                    ("source.mp4", None), ("face.mp4", None), ("screen.mp4", None),
                ])

            self.assertEqual(uploaded, ["face", "screen", "audio", "receipt"], result)
            report = json.loads((root / "result.json").read_text())
            self.assertEqual(report.pop("videoActivities"), {role: {"version": 1, "coverageMs": [0, 1000], "stillRangesMs": []}
                                                             for role in ("source", "face", "screen")})
            self.assertEqual(result, report)
            for name, dimensions in (("face", (80, 46)), ("screen", (60, 90))):
                video, audio, duration, _ = worker.media_probe(root / f"{name}.mp4")
                self.assertEqual((video["width"], video["height"]), dimensions)
                self.assertEqual(duration, 1000)
                self.assertIsNone(audio)
            self.assertEqual((result["screen"]["width"], result["screen"]["height"], result["screen"]["durationMs"]),
                             (60, 90, 1000))
            video, audio, duration, _ = worker.media_probe(root / "audio.wav")
            self.assertIsNone(video)
            self.assertIsNotNone(audio)
            self.assertGreaterEqual(duration, 1000)
            for role, name in (("face", "face.mp4"), ("screen", "screen.mp4"), ("audio", "audio.wav")):
                body = (root / name).read_bytes()
                self.assertEqual(result[role]["bytes"], len(body))
                self.assertEqual(result[role]["sha256"], hashlib.sha256(body).hexdigest())

    def test_activity_only_uses_crop_and_saves_the_final_still_range(self):
        ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
        with TemporaryDirectory() as directory:
            source = Path(directory) / "source.mp4"
            subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                            "color=gray:s=80x96:r=10[left];testsrc2=s=80x96:r=10[right];[left][right]hstack",
                            "-t", "8", "-c:v", "libx264", str(source)], check=True)
            crop = {"x": 0, "y": 0, "width": 80, "height": 96, "sourceWidth": 160, "sourceHeight": 96}
            probe = worker.media_probe(source)
            self.assertEqual(worker.analyze_video_activity(source, None, probe)["stillRangesMs"], [])
            uploaded = []
            with (patch.object(worker, "r2_url", side_effect=lambda value: value),
                  patch.object(worker, "download", side_effect=lambda _, filename, size: shutil.copyfile(source, filename)),
                  patch.object(worker, "put", side_effect=lambda url, file, mime: uploaded.append((url, json.loads(file.read_text()))))):
                worker.handler({"input": {
                    "version": 1, "task": "session.extract", "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                    "sourceBytes": source.stat().st_size, "sourceUrl": "source", "crop": crop,
                    "extractCrop": False, "detectActivity": True, "outputUrls": {"receipt": "receipt"},
                }})
            self.assertEqual([url for url, _ in uploaded], ["receipt"])
            self.assertEqual(uploaded[0][1]["videoActivity"], {
                "version": 1, "coverageMs": [0, 8000], "stillRangesMs": [[0, 8000]],
            })

    def test_combined_pass_matches_selected_audio_on_the_recording_clock(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            recording, voice = root / "recording.mp4", root / "voice.wav"
            ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
            subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=5",
                            "-t", "5", "-c:v", "libx264", str(recording)], check=True)
            with wave.open(str(voice), "wb") as wav:
                wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                wav.writeframes(bytes(8000 * 2 * 3))
            input_files = {"recording": recording, "voice": voice}
            pattern = {"keyboardUs": 100000, "offsetsMs": [0, 140, 310]}
            patterns = {"first": [pattern], "last": [pattern]}
            with (patch.object(worker, "r2_url", side_effect=lambda value: value),
                  patch.object(worker, "download", side_effect=lambda url, target, _: shutil.copyfile(input_files[url], target)),
                  patch.object(worker, "put"),
                  patch.object(worker, "analyze_keyboard_sync", return_value={"first": [], "last": []}) as match):
                report = worker.run_extraction({
                    "version": 1, "task": "session.extract", "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                    "sourceBytes": recording.stat().st_size, "sourceUrl": "recording", "extractCrop": False,
                    "detectActivity": True, "outputUrls": {"receipt": "receipt"}, "syncPatterns": patterns,
                    "syncAudio": {"fileId": 42, "url": "voice", "bytes": voice.stat().st_size, "offsetMs": 1000},
                })
            source_path, *args = match.call_args.args
            self.assertEqual(source_path.name, "sync-audio")
            self.assertEqual(args, [patterns, 1000, 5000, 3000])
            self.assertEqual(report["syncAudioFileId"], 42)

    def test_audio_only_normalization_boosts_quiet_material_despite_one_peak(self):
        ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
        with TemporaryDirectory() as directory:
            root = Path(directory)
            recording, voice = root / "recording.mp4", root / "normalized.wav"
            subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=5",
                            "-f", "lavfi", "-i",
                            "aevalsrc=0.035*sin(2*PI*440*t)+0.8*between(t\\,3\\,3.004):s=16000",
                            "-t", "8", "-c:v", "libx264", "-c:a", "alac", str(recording)], check=True)
            uploaded = []

            def save(url, file, _mime):
                uploaded.append(url)
                if url == "audio":
                    shutil.copyfile(file, voice)
                else:
                    shutil.copyfile(file, root / "receipt.json")

            with (patch.object(worker, "r2_url", side_effect=lambda value: value),
                  patch.object(worker, "download", side_effect=lambda _, filename, size: shutil.copyfile(recording, filename)),
                  patch.object(worker, "put", side_effect=save)):
                worker.handler({"input": {
                    "version": 1, "task": "session.extract", "requestId": "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
                    "sourceBytes": recording.stat().st_size, "sourceUrl": "source",
                    "extractCrop": False, "extractAudio": True, "normalizeAudio": True,
                    "outputUrls": {"audio": "audio", "receipt": "receipt"},
                }})
            self.assertEqual(uploaded, ["audio", "receipt"])
            report = json.loads((root / "receipt.json").read_text())
            self.assertGreater(report["audioNormalization"]["gainDb"], 8)
            self.assertEqual((report["audioStartMs"], report["audioDurationMs"]), (0, 8000))
            with wave.open(str(voice)) as wav:
                samples = struct.unpack("<128000h", wav.readframes(wav.getnframes()))
            rms = math.sqrt(sum(sample ** 2 for sample in samples[:16000]) / 16000) / 32768
            self.assertGreater(rms, 0.07)
            self.assertLess(max(map(abs, samples)) / 32768, 0.85)

    def test_short_uses_only_the_supplied_measurement_range(self):
        from audio_analysis import COLUMNS

        values = {tool: [(-20 if column.endswith(("Db", "Dbfs")) else None) for column in columns]
                  for tool, columns in COLUMNS.items()}
        values["librosa"] = [150, .9, .2]
        analysis = {"audioStartMs": 1000, "frameCount": 500, "hopMs": 64, "rowBytes": 128,
                    "firstFrame": 14, "measurements": {tool: [row] * 19 for tool, row in values.items()}}
        with patch.object(worker.HTTP, "open", side_effect=AssertionError("Unexpected network read")):
            frames = worker.clip_audio_features(analysis, 2000, 1000)
        self.assertEqual(len(frames), 30)
        self.assertEqual(frames[0], [0.6, 0.5, 0.0, 0.04])
        with self.assertRaisesRegex(worker.ExtractionError, "wrong frame"):
            worker.clip_audio_features({**analysis, "firstFrame": 15}, 2000, 1000)

    @unittest.skipUnless(importlib.util.find_spec("librosa"), "librosa is available in the CPU worker image")
    def test_harmony_preserves_octaves_hz_and_recording_time(self):
        import numpy as np
        from scipy.io import wavfile

        from harmony import SAMPLE_RATE, write_harmony

        with TemporaryDirectory() as directory:
            audio, output = (Path(directory) / name for name in ("music.wav", "harmony.json"))
            time = np.arange(2 * SAMPLE_RATE) / SAMPLE_RATE
            tones = [261.63, 329.63, 392]
            tuning = 50
            shifted = [hz * 2 ** (tuning / 1200) for hz in tones]
            mix = sum(np.sin(2 * np.pi * hz * time) for hz in shifted)
            wavfile.write(audio, SAMPLE_RATE, np.int16(mix * 4500))
            write_harmony(audio, output, 42, 7000, 9000, tuning)
            report = json.loads(output.read_text())
            wavfile.write(audio, SAMPLE_RATE, np.int16(sum(np.sin(2 * np.pi * hz * 2 ** (35 / 1200) * time)
                                                           for hz in tones) * 4500))
            write_harmony(audio, output, 42, 7000, 9000)
            automatic = json.loads(output.read_text())
        frame_ms, _, chroma, cqt, peaks = report["frames"][36]
        self.assertEqual(frame_ms, 7836)
        self.assertEqual(len(cqt), 88)
        self.assertEqual(report["cqt"]["firstMidi"], 21)
        self.assertEqual(set(np.argsort(chroma)[-3:]), {0, 4, 7})
        self.assertEqual(report["cqt"]["tuningMethod"], "manual")
        self.assertAlmostEqual(report["cqt"]["effectiveA4Hz"], 452.8929841, places=4)
        self.assertEqual(automatic["cqt"]["tuningMethod"], "estimated")
        self.assertAlmostEqual(automatic["cqt"]["tuningCents"], 35, delta=2)
        for actual, expected in zip(sorted(hz for hz, _ in peaks[:3]), shifted):
            self.assertAlmostEqual(actual, expected, delta=1)
        self.assertEqual([(chord["symbol"], chord["startMs"], chord["endMs"])
                          for chord in report["chordSegments"]], [("C", 7000, 9000)])

    @unittest.skipUnless(importlib.util.find_spec("numpy"), "NumPy is not installed")
    def test_chords_follow_tonal_changes_above_a_shared_chroma_floor(self):
        import numpy as np
        from harmony import estimate_chords

        chroma = np.full((12, 80), .58)
        chroma[[0, 4, 7], :32] = np.array([1, .89, .78])[:, None]
        chroma[11, :32] = .76
        chroma[[2, 5, 9], 32:64] = np.array([1, .87, .81])[:, None]
        chords = estimate_chords(chroma, np.full(80, -24), 1000, 2858)
        self.assertEqual([(chord["symbol"], chord["endMs"], chord["tentative"]) for chord in chords],
                         [("Cmaj7", 1743, True), ("Dm", 2486, False)])

    def test_tuning_handles_peaks_on_both_sides_of_the_semitone_boundary(self):
        from harmony import tuning_from_peaks

        peaks = [[(440 * 2 ** (cents / 1200), -14)] for cents in [49, -49, 48, -48]]
        cents, method, rejected = tuning_from_peaks([-20] * 4, peaks)
        self.assertIsNone(rejected)
        self.assertEqual(method, "estimated")
        self.assertAlmostEqual(abs(cents), 50, delta=0.1)
        self.assertEqual(tuning_from_peaks([-90] * 4, peaks), (0, "concert_pitch_fallback", None))
        mixed = [[(440 * 2 ** (cents / 1200), -14)] for cents in [-20, 20, -20, 20]]
        self.assertEqual(tuning_from_peaks([-20] * 4, mixed), (0, "concert_pitch_fallback", 0))

    def test_rejects_odd_crop_and_other_bucket(self):
        with self.assertRaises(worker.ExtractionError):
            worker.crop_parameters({"x": 1, "y": 0, "width": 40, "height": 40, "sourceWidth": 50, "sourceHeight": 50})
        with patch.dict(os.environ, {"R2_ACCOUNT_ID": "a" * 32, "R2_BUCKET": "one"}):
            with self.assertRaises(worker.ExtractionError):
                worker.r2_url(f"https://{'a' * 32}.r2.cloudflarestorage.com/two/source?X-Amz-Signature=example")


if __name__ == "__main__":
    unittest.main()

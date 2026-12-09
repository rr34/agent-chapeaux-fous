import importlib.util
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import gpu_worker
import screen_ocr


class ScreenOcrTest(unittest.TestCase):
    def test_focus_hint_keeps_the_last_sample_before_the_window_changes(self):
        frames = [(0, "empty"), (500, "partial"), (1000, "full reply"), (1500, "new window"),
                  (2000, "new window"), (2500, "new window")]
        with (patch.object(screen_ocr, "fingerprint", side_effect=lambda image: image),
              patch.object(screen_ocr, "changed", side_effect=lambda before, after: before != after)):
            self.assertEqual(list(screen_ocr.changed_snapshots(iter(frames), [1200, 1400])),
                             [(0, "empty"), (1000, "full reply"), (1500, "new window")])

    @unittest.skipUnless(importlib.util.find_spec("cv2"), "OpenCV is available in the OCR worker image")
    def test_batches_changed_frames_and_preserves_the_recording_clock(self):
        import numpy as np

        class Recognizer:
            def __init__(self):
                self.batches = []

            def predict_iter(self, images):
                self.batches.append(len(images))
                for image in images:
                    modified = int(image[30:50, 30:50].mean()) > 100
                    yield SimpleNamespace(json={"res": {"rec_texts": ["npm run test" if modified else "cwd: ~/"],
                        "rec_scores": [0.94], "rec_polys": [[[4, 8], [100, 8], [100, 30], [4, 30]]]}})

        ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
        with TemporaryDirectory() as directory:
            source, raw, output = (Path(directory) / name for name in ("screen.mp4", "screen.rgb", "ocr.jsonl"))
            first = np.zeros((96, 160, 3), dtype=np.uint8)
            second = first.copy()
            second[30:50, 30:50] = 255
            raw.write_bytes(first.tobytes() * 16 + second.tobytes() * 16)
            subprocess.run([ffmpeg, "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "160x96",
                            "-r", "8", "-i", str(raw), "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source)], check=True)
            clock = {"sourceFileId": 42, "screenFileId": 51, "sourceOffsetMs": 225,
                     "durationMs": 4000, "width": 160, "height": 96}
            engine = Recognizer()
            screen_ocr.recognize(source, output, clock, ffmpeg, engine)
            header, *snapshots = map(json.loads, output.read_text().splitlines())
        self.assertEqual(engine.batches, [2])
        self.assertEqual(header["timebase"], "recording_elapsed_ms")
        self.assertEqual([record["sourceMs"] for record in snapshots], [225, 2225])
        self.assertEqual(snapshots[1]["lines"], [{"text": "npm run test", "confidence": 0.94, "box": [4, 8, 100, 30]}])

    def test_gpu_worker_dispatches_screen_ocr(self):
        task = {"task": "session.screen-ocr"}
        with patch.object(gpu_worker, "run_screen_ocr", return_value={"version": 1}) as recognize:
            self.assertEqual(gpu_worker.handler({"input": task}), {"version": 1})
        recognize.assert_called_once_with(task)


if __name__ == "__main__":
    unittest.main()

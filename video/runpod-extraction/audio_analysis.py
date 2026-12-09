"""Build seekable JSON measurements on the source recording's audio clock."""

import json
import math
import os
from pathlib import Path
import subprocess

RATE = 16_000
HOP = 1024
HOP_MS = 64
FFT = 2048
ROW_BYTES = 128
BANDS = [0, 80, 160, 320, 640, 1280, 2560, 5120, 8000]
TOOLS = ("ffmpeg", "scipy", "librosa", "analyserNode")
LEVELS = ["rmsDbfs", "peakDbfs"]
SPECTRUM = [f"{low}-{high}HzDb" for low, high in zip(BANDS, BANDS[1:])]
COLUMNS = {"ffmpeg": LEVELS, "scipy": LEVELS + SPECTRUM,
           "librosa": ["pitchHz", "voicingProbability", "onsetStrength"], "analyserNode": SPECTRUM}


def write_frames(filename, tool, version, source_id, audio_start, count, settings, frames):
    header = {"version": 1, "analyzer": tool, "toolVersion": version, "sourceFileId": source_id,
              "timebase": "recording_elapsed_ms", "firstFrameMs": audio_start + HOP_MS, "hopMs": HOP_MS,
              "frameCount": count, "rowBytes": ROW_BYTES, "columns": COLUMNS[tool],
              "settings": {"sampleRateHz": RATE, "hopSamples": HOP, **settings}}
    prefix = (json.dumps(header, separators=(",", ":"))[:-1] + ',"frames":[\n').encode("ascii")
    written = 0
    with filename.open("wb") as output:
        output.write(prefix)
        for index, values in enumerate(frames):
            if len(values) != len(COLUMNS[tool]):
                raise ValueError(f"Unexpected {tool} frame size")
            values = [round(float(value), 3) if value is not None and math.isfinite(float(value)) else None for value in values]
            row = (("," if index else " ") + json.dumps(values, separators=(",", ":"))).encode("ascii")
            if len(row) >= ROW_BYTES or index >= count:
                raise ValueError(f"Unexpected {tool} output size")
            output.write(row.ljust(ROW_BYTES - 1) + b"\n")
            written += 1
        if written != count:
            raise ValueError(f"Incomplete {tool} frame count")
        output.write(b"]}\n")
    return len(prefix)


def ffmpeg_levels(audio, work):
    ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
    result = subprocess.run([ffmpeg, "-version"], check=True, capture_output=True, text=True, timeout=10)
    subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-i", str(audio),
                    "-af", f"asetnsamples=n={HOP}:p=1,astats=metadata=1:reset=1:measure_perchannel=none:"
                    "measure_overall=RMS_level+Peak_level,ametadata=mode=print:file=levels.txt", "-f", "null", "-"],
                   cwd=work, check=True, capture_output=True, timeout=600)

    def rows():
        values = {}
        with (work / "levels.txt").open() as output:
            for line in output:
                if line.startswith("frame:"):
                    if values:
                        yield [values["RMS_level"], values["Peak_level"]]
                    values = {}
                elif line.startswith("lavfi.astats.Overall."):
                    name, number = line.strip().removeprefix("lavfi.astats.Overall.").split("=", 1)
                    values[name] = max(-120, float(number))
        if values:
            yield [values["RMS_level"], values["Peak_level"]]

    return result.stdout.splitlines()[0].split()[2], rows()


def scipy_frames(samples, count):
    import numpy as np
    from scipy import fft, signal

    window = signal.windows.blackman(FFT, sym=False)
    frequencies = fft.rfftfreq(FFT, 1 / RATE)
    masks = [(frequencies >= low) & (frequencies < high) for low, high in zip(BANDS, BANDS[1:])]

    def db(power):
        return 10 * np.log10(np.maximum(1e-12, power))

    for begin in range(0, count, 512):
        end = min(count, begin + 512)
        left = begin * HOP - (FFT - HOP)
        right = end * HOP
        block = np.asarray(samples[max(0, left):right], dtype=np.float64) / 32768
        block = np.pad(block, (max(0, -left), max(0, right - len(samples))))
        windows = np.lib.stride_tricks.sliding_window_view(block, FFT)[::HOP]
        levels = windows[:, -HOP:]
        spectrum = (np.abs(fft.rfft(windows * window, axis=-1)) / FFT) ** 2
        yield from zip(db((levels ** 2).mean(axis=-1)), db((levels ** 2).max(axis=-1)),
                       *(db(spectrum[:, mask].mean(axis=-1)) for mask in masks))


def librosa_frames(samples, count):
    import librosa
    import numpy as np

    # Bound pYIN's working set and use overlap to smooth estimates across block edges.
    for begin in range(0, count, 512):
        end = min(count, begin + 512)
        left_frame = max(0, begin - 24)
        right_frame = min(count, end + 24)
        right = right_frame * HOP
        block = np.asarray(samples[left_frame * HOP:right], dtype=np.float32) / 32768
        block = np.pad(block, (0, max(0, right - len(samples))))
        pitch, _, probability = librosa.pyin(block, fmin=60, fmax=520, sr=RATE, frame_length=FFT,
                                              hop_length=HOP, resolution=0.25)
        onsets = librosa.onset.onset_strength(y=block, sr=RATE, hop_length=HOP, n_fft=FFT, n_mels=40)
        left, right = begin - left_frame + 1, end - left_frame + 1
        yield from zip(pitch[left:right], probability[left:right], onsets[left:right])


def analyze_audio(audio, work, source_id, audio_start, tools=TOOLS):
    from scipy.io import wavfile

    rate, samples = wavfile.read(audio, mmap=True)
    if rate != RATE or samples.ndim != 1 or samples.dtype.str != "<i2" or not len(samples):
        raise ValueError("Expected normalized mono PCM16 at 16 kHz")
    count = math.ceil(len(samples) / HOP)
    results = {}

    def save(tool, version, settings, frames):
        filename = work / f"{tool}.json"
        offset = write_frames(filename, tool, version, source_id, audio_start, count, settings, frames)
        results[tool] = {"path": filename, "frameDataOffset": offset}

    if "ffmpeg" in tools:
        version, frames = ffmpeg_levels(audio, work)
        save("ffmpeg", version, {"filter": "astats", "windowSamples": HOP}, frames)
    if "scipy" in tools:
        import scipy

        save("scipy", scipy.__version__, {"fftSize": FFT, "window": "blackman", "bandEdgesHz": BANDS}, scipy_frames(samples, count))
    if "librosa" in tools:
        import librosa

        save("librosa", librosa.__version__, {"pitch": "pYIN", "pitchMinHz": 60, "pitchMaxHz": 520,
             "fftSize": FFT, "onsets": "melSpectralFlux"}, librosa_frames(samples, count))
    if "analyserNode" in tools:
        runner = Path(__file__).with_name("analyser-node.mjs")
        raw = work / "analyser-rows.jsonl"
        result = subprocess.run(["node", str(runner), str(audio), str(raw), json.dumps({
            "hop": HOP, "fftSize": FFT, "bandEdgesHz": BANDS, "sampleRate": RATE,
        })], check=True, capture_output=True, text=True, timeout=45 * 60)
        with raw.open() as rows:
            save("analyserNode", result.stdout.strip(), {"fftSize": FFT, "window": "blackman",
                 "smoothingTimeConstant": 0, "bandEdgesHz": BANDS}, (json.loads(row) for row in rows))
    return {"frameCount": count, "hopMs": HOP_MS, "rowBytes": ROW_BYTES}, results

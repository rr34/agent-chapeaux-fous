"""Detailed, recording-clock harmony measurements for a short audio selection."""

import json
import math
from collections import defaultdict

SAMPLE_RATE = 22_050
HOP = 512
FFT = 4096
FIRST_MIDI = 21
BINS_PER_OCTAVE = 12
BIN_COUNT = 88
CHORD_METHOD = "contrast_continuity_v2"
PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
CHORDS = {
    "": (0, 4, 7), "m": (0, 3, 7), "dim": (0, 3, 6),
    "aug": (0, 4, 8), "sus2": (0, 2, 7), "sus4": (0, 5, 7),
    "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "m7": (0, 3, 7, 10),
}


def estimate_chords(chroma, levels, start_ms, end_ms):
    import numpy as np

    # sus2 and sus4 can produce identical pitch-class sets under inversion.
    # Score these sets once and put the stronger candidate root first.
    templates = defaultdict(list)
    for root, name in enumerate(PITCH_CLASSES):
        for suffix, intervals in CHORDS.items():
            classes = tuple(sorted((root + interval) % 12 for interval in intervals))
            templates[classes].append((root, name + suffix))

    segments = []
    for first in range(0, len(levels), 16):
        stop = min(first + 16, len(levels))
        voiced = levels[first:stop] > -55
        if not voiced.any():
            continue
        profile = chroma[:, first:stop][:, voiced].mean(axis=1)
        # Remove the shared chroma floor from a dense mix before matching.
        profile = np.maximum(0, profile - np.percentile(profile, 25))
        strongest = float(profile.max())
        norm = np.linalg.norm(profile)
        if strongest < .10 or np.count_nonzero(profile >= strongest * .16) < 3:
            continue
        start = start_ms + round(first * HOP * 1000 / SAMPLE_RATE)
        end = min(end_ms, start_ms + round(stop * HOP * 1000 / SAMPLE_RATE))
        if end <= start:
            continue
        previous = segments[-1]["symbol"] if segments and segments[-1]["endMs"] == start else None
        candidates = []
        for classes, roots in templates.items():
            notes = profile[list(classes)]
            if float(notes.min()) < strongest * .12:
                continue
            similarity = float(notes.sum() / (math.sqrt(len(classes)) * norm))
            if similarity < .68:
                continue
            for root, symbol in roots:
                rank = similarity + .04 * float(profile[root]) / strongest - (.015 if len(classes) > 3 else 0)
                candidates.append((rank, similarity, symbol))
        if not candidates:
            continue
        candidates.sort(reverse=True)
        preferred = next((candidate for candidate in candidates if candidate[2] == previous), None)
        best = candidates[0]
        rank, similarity, symbol = preferred if preferred and best[0] - preferred[0] < .035 else best
        alternative = next((candidate for candidate in candidates if candidate[2] != symbol), None)
        tentative = similarity < .78 or (alternative is not None and rank - alternative[0] < .035)
        score = round(min(1, similarity), 3)
        if previous == symbol and segments[-1]["tentative"] == tentative:
            segments[-1]["endMs"] = end
            segments[-1]["score"] = min(segments[-1]["score"], score)
        else:
            segments.append({"symbol": symbol, "startMs": start, "endMs": end, "score": score, "tentative": tentative})
    return segments


def spectral_peaks(frame, window):
    import numpy as np
    from scipy import fft, signal

    magnitudes = 2 * np.abs(fft.rfft(frame * window)) / window.sum()
    spectrum = 20 * np.log10(np.maximum(magnitudes, 1e-6))
    first_bin = math.ceil(30 * FFT / SAMPLE_RATE)
    indices, _ = signal.find_peaks(spectrum, height=max(-84, float(spectrum[first_bin:].max()) - 48), distance=2)
    peaks = []
    for index in sorted(indices, key=lambda index: spectrum[index], reverse=True):
        if index * SAMPLE_RATE / FFT < 30:
            continue
        left, center, right = spectrum[index - 1:index + 2]
        denominator = left - 2 * center + right
        shift = .5 * (left - right) / denominator if denominator else 0
        peaks.append([round((index + shift) * SAMPLE_RATE / FFT, 2), round(float(center - .25 * (left - right) * shift), 2)])
        if len(peaks) == 8:
            break
    return sorted(peaks, key=lambda peak: peak[1], reverse=True)


def measure_spectrum(samples, count):
    import numpy as np
    from scipy.signal.windows import hann

    windows = np.lib.stride_tricks.sliding_window_view(np.pad(samples, FFT // 2), FFT)[::HOP][:count]
    window = hann(FFT, sym=False)
    levels = np.empty(count, dtype=np.float32)
    peaks = []
    for first in range(0, count, 256):
        batch = windows[first:first + 256]
        levels[first:first + len(batch)] = 10 * np.log10(np.maximum((batch ** 2).mean(axis=1), 1e-12))
        peaks.extend(spectral_peaks(frame, window) for frame in batch)
    return levels, peaks


def tuning_from_peaks(levels, peaks):
    # A circular mean joins +49 and -49 cents at the same boundary.
    # Weak or spread-out peaks leave the reference at concert pitch.
    real = imag = weight = 0.0
    for level, frame in zip(levels, peaks):
        if level < -55:
            continue
        for hz, db in frame[:3]:
            if not 55 <= hz <= 1800:
                continue
            energy = 10 ** ((db - frame[0][1]) / 20)
            phase = 2 * math.pi * 12 * math.log2(hz / 440)
            real += energy * math.cos(phase)
            imag += energy * math.sin(phase)
            weight += energy
    if weight < 3:
        return 0, "concert_pitch_fallback", None
    cents = round(math.atan2(imag, real) * 100 / (2 * math.pi), 2)
    if math.hypot(real, imag) / weight < .45:
        return 0, "concert_pitch_fallback", cents
    return cents, "estimated", None


def write_harmony(wav, output, source_id, start_ms, end_ms, tuning_cents=None):
    import librosa
    import numpy as np
    from scipy.io import wavfile

    rate, samples = wavfile.read(wav)
    expected_samples = round((end_ms - start_ms) * SAMPLE_RATE / 1000)
    if rate != SAMPLE_RATE or samples.ndim != 1 or samples.dtype.kind != "i" or samples.dtype.itemsize != 2:
        raise ValueError("Expected mono PCM16 audio.")
    if abs(len(samples) - expected_samples) > HOP:
        raise ValueError("The recording did not cover the selected range.")
    samples = np.pad(samples[:expected_samples], (0, max(0, expected_samples - len(samples)))).astype(np.float32) / 32768
    count = math.ceil(len(samples) / HOP)
    levels, peaks = measure_spectrum(samples, count)
    cents, tuning_method, rejected_cents = tuning_from_peaks(levels, peaks) if tuning_cents is None else (tuning_cents, "manual", None)
    nominal_hz = float(librosa.midi_to_hz(FIRST_MIDI))
    correction = 2 ** (cents / 1200)
    first_hz = nominal_hz * correction
    # Zero-pad short inputs for the lowest octave and discard frames outside the selection.
    cqt_input = np.pad(samples, (0, max(0, 4 * rate - len(samples))))
    # The CQT grid follows the recording. Chroma maps its bins to the intended note names.
    magnitude = np.abs(librosa.cqt(cqt_input, sr=rate, hop_length=HOP, fmin=first_hz,
                                 n_bins=BIN_COUNT, bins_per_octave=BINS_PER_OCTAVE, tuning=0))[:, :count]
    chroma = librosa.feature.chroma_cqt(C=magnitude, sr=rate, hop_length=HOP, fmin=nominal_hz, tuning=0,
                                        n_chroma=12, bins_per_octave=BINS_PER_OCTAVE)
    relative_db = 20 * np.log10(np.maximum(1e-5, magnitude / max(float(magnitude.max()), 1e-8)))
    relative_db = np.clip(relative_db, -96, 0)
    chroma[:, levels <= -90] = 0
    chord_segments = estimate_chords(chroma, levels, start_ms, end_ms)
    header = {"version": 1, "sourceFileId": source_id, "startMs": start_ms, "endMs": end_ms,
              "timebase": "recording_elapsed_ms", "librosaVersion": librosa.__version__,
              "sampleRateHz": rate, "hopSamples": HOP, "frameCount": count, "peakFftSize": FFT,
              "pitchClasses": PITCH_CLASSES, "chromaReference": "frame_max",
              "peakWindow": "hann", "peakLimit": 8, "chordMethod": CHORD_METHOD,
              "cqt": {"firstMidi": FIRST_MIDI, "firstHz": first_hz, "binsPerOctave": BINS_PER_OCTAVE,
                      "binCount": BIN_COUNT, "referenceHz": 440, "effectiveA4Hz": 440 * correction,
                      "tuningCents": cents, "tuningMethod": tuning_method,
                      "floorDb": -96, "levelReference": "clip_cqt_max",
                      **({"rejectedTuningCents": rejected_cents} if rejected_cents is not None else {})},
              "chordSegments": chord_segments,
              "columns": ["sourceMs", "rmsDbfs", "chroma", "cqtDb", "spectralPeaksHzDbfs"]}
    with output.open("w", encoding="ascii", newline="\n") as stream:
        stream.write(json.dumps(header, separators=(",", ":"), allow_nan=False)[:-1] + ',"frames":[\n')
        for index, spectral in enumerate(peaks):
            source_ms = start_ms + round(index * HOP * 1000 / rate)
            row = [source_ms, round(float(levels[index]), 2),
                   [round(float(value), 4) for value in chroma[:, index]],
                   [round(float(value), 1) for value in relative_db[:, index]], spectral]
            stream.write(("," if index else "") + json.dumps(row, separators=(",", ":"), allow_nan=False) + "\n")
        stream.write("]}\n")
    return count

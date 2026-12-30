"""Deterministic, grayscale matte shapes driven by measured audio envelopes."""

import base64
import math

import numpy as np


PATTERN_CONTROLS = {
    "whole": ("opacity",),
    "gradient": ("height", "softness", "opacity"),
    "ripple": ("size", "speed", "opacity"),
    "flame": ("height", "width", "speed", "core", "opacity"),
}


def matte_signals(pattern, signals):
    if not isinstance(pattern, str) or pattern not in PATTERN_CONTROLS or not isinstance(signals, list) or not 1 <= len(signals) <= 6:
        return False
    for signal in signals:
        if not isinstance(signal, dict) or signal.get("control") not in PATTERN_CONTROLS[pattern]:
            return False
        amount, first, hop, start, end = (signal.get(key) for key in ("amount", "firstFrameMs", "hopMs", "audioStartMs", "audioEndMs"))
        alpha = signal.get("alpha")
        if (any(type(value) is not int for value in (amount, first, start, end))
                or not 1 <= amount <= 100 or hop not in (64, 512_000 / 22_050) or not start < end or first < start
                or not isinstance(alpha, list) or not 1 <= len(alpha) <= math.ceil(480_000 / hop) + 4
                or any(type(value) is not int or not 0 <= value <= 255 for value in alpha)):
            return False
    return True


def signal_value(signal, time_ms):
    if not signal["audioStartMs"] <= time_ms < signal["audioEndMs"]:
        return 0
    alpha = signal["alpha"]
    position = max(0, min(len(alpha) - 1, (time_ms - signal["firstFrameMs"]) / signal["hopMs"]))
    left = int(position)
    return (alpha[left] + (position - left) * (alpha[min(left + 1, len(alpha) - 1)] - alpha[left])) / 255


def decode_stripe_levels(signal):
    if not isinstance(signal, dict):
        return None
    first, hop, start, end, count = (signal.get(key) for key in
                                    ("firstFrameMs", "hopMs", "audioStartMs", "audioEndMs", "stripeCount"))
    encoded = signal.get("levels")
    max_frames = math.ceil(481_100 / (512_000 / 22_050))
    if (any(type(value) is not int for value in (first, start, end, count)) or hop != 512_000 / 22_050
            or not start <= first < end or not 1 <= count <= 88
            or not isinstance(encoded, str) or len(encoded) > 4 * math.ceil(count * max_frames / 3)):
        return None
    try:
        decoded = base64.b64decode(encoded, validate=True)
    except ValueError:
        return None
    if not decoded or len(decoded) % count or len(decoded) > count * max_frames:
        return None
    return np.frombuffer(decoded, dtype=np.uint8).reshape(-1, count)


def stripe_frames(signal, levels, start_ms, duration_ms, alpha_output):
    # Two identical samples per stripe keep raw frames even-sized, including a one-key range.
    width = signal["stripeCount"] * 2
    canvas = np.full((2, width, 4), 255, dtype=np.uint8) if alpha_output else np.zeros((2, width), dtype=np.uint8)
    for frame in range((duration_ms * 30 + 999) // 1000):
        time_ms = start_ms + frame * 1000 / 30
        samples = 0
        if signal["audioStartMs"] <= time_ms < signal["audioEndMs"]:
            index = max(0, min(len(levels) - 1, (time_ms - signal["firstFrameMs"]) / signal["hopMs"]))
            left = int(index)
            fraction = index - left
            notes = levels[left] * (1 - fraction) + levels[min(left + 1, len(levels) - 1)] * fraction
            samples = np.repeat(np.rint(notes).astype(np.uint8), 2)
        if alpha_output:
            canvas[:, :, 3] = samples
        else:
            canvas[:, :] = samples
        yield canvas.tobytes()


def flame_masks(x, y, phase, height, width, core_width):
    # The rise, sway, and tongues of both mattes come from this one heat field.
    rise = y / (.22 + .73 * height)
    sway = rise * (.10 * np.sin(rise * 6 - phase * 2.7) + .055 * np.sin(rise * 11 - phase * 4.1))
    distance = np.abs(x - sway)
    width_profile = (.23 + .48 * width) * (.19 + .81 * np.maximum(0, 1 - rise) ** .64)
    tongues = 1 + .12 * np.sin(x * 15 - phase * 3) + .07 * np.sin(x * 31 + phase * 5 - rise * 6)
    turbulence = .10 * np.sin(x * 21 + rise * 13 - phase * 5) + .065 * np.sin(x * 42 - rise * 26 + phase * 8)
    sides = (width_profile - distance) / np.maximum(.025, width_profile)
    tip = (tongues - rise) * 3
    heat = np.minimum(sides, tip) + turbulence * np.minimum(1, rise)
    body = np.clip((heat + .10) / .30, 0, 1)
    core = np.clip((heat - (.64 - .30 * core_width)) / .26, 0, 1)
    return body, np.minimum(body, core)


def matte_frames(pattern, signals, start_ms, duration_ms, width, height, alpha_output):
    layer_count = 2 if pattern == "flame" else 1
    x = np.linspace(-1, 1, width, dtype=np.float32)[None, :]
    y = np.linspace(1, 0, height, dtype=np.float32)[:, None]
    phase = start_ms / 1000
    radius = np.hypot(x * width / height, 2 * y - 1) if pattern == "ripple" else None
    canvas = np.full((height, width * layer_count, 4), 255, dtype=np.uint8) if alpha_output else np.empty(
        (height, width * layer_count), dtype=np.uint8)
    weighted_signals = [(signal, signal["amount"] / 100) for signal in signals]
    for frame in range((duration_ms * 30 + 999) // 1000):
        timestamp = start_ms + frame * 1000 / 30
        totals, weights = {}, {}
        for signal, strength in weighted_signals:
            control = signal["control"]
            totals[control] = totals.get(control, 0) + signal_value(signal, timestamp) * strength
            weights[control] = weights.get(control, 0) + strength
        values = {control: total / max(1, weights[control]) for control, total in totals.items()}
        activity = max(values.values())
        opacity = values.get("opacity", min(1, math.sqrt(activity) * 1.4))
        phase += (.45 + 2.4 * values.get("speed", .35)) / 30
        if pattern == "flame":
            masks = flame_masks(x, y, phase, values.get("height", .65), values.get("width", .55), values.get("core", .45))
        elif pattern == "ripple":
            size = .22 + .90 * values.get("size", .55)
            ring = np.maximum(0, np.cos((radius * 2.4 / size - phase) * 2 * math.pi)) ** 6
            masks = (ring * np.clip(1 - radius / (size * 1.35), 0, 1),)
        elif pattern == "gradient":
            height_at = .04 + .92 * values.get("height", .55)
            softness = .035 + .60 * values.get("softness", .30)
            masks = (np.clip((height_at - y) / softness + .5, 0, 1),)
        else:
            masks = (1,)
        for index, mask in enumerate(masks):
            pixels = np.rint(mask * opacity * 255).astype(np.uint8) if isinstance(mask, np.ndarray) else round(opacity * 255)
            target = canvas[:, index * width:(index + 1) * width]
            if alpha_output:
                target[:, :, 3] = pixels
            else:
                target[:, :] = pixels
        yield canvas.tobytes()

import { lastCueAt } from "../session-timeline.mjs";

export const transferMs = 280;
export const driftMs = 4200;
const maxCenterMs = 380;
const maxVisibleWords = 40;
const quiet = [0, 0, 0, 0];

export function captionAudioAt(audioFeatures, timeMs, fps) {
  return audioFeatures?.[Math.max(0, Math.floor(timeMs * fps / 1000 + 1e-6))] ?? quiet;
}

export function guitarStringProgress(elapsed) {
  return elapsed * 0.28 + 0.72 * (1 - (1 - elapsed) ** 2.6);
}

export function guitarStringWordsAt(captions, timeMs) {
  const last = lastCueAt(captions, timeMs + 0.01);
  const oldest = lastCueAt(captions, timeMs - maxCenterMs - transferMs - driftMs);
  const words = [];
  for (let index = Math.max(0, oldest, last - maxVisibleWords + 1); index <= last; index++) {
    const cue = captions[index];
    const nextStart = captions[index + 1]?.startMs ?? Infinity;
    const depart = Math.min(nextStart, cue.startMs + Math.max(100, Math.min(maxCenterMs, cue.endMs - cue.startMs)));
    const landingMs = depart + transferMs;
    const driftAge = timeMs - landingMs;
    if (driftAge >= driftMs) continue;
    const transfer = Math.max(0, Math.min(1, (timeMs - depart) / transferMs));
    const elapsed = Math.max(0, driftAge / driftMs);
    words.push({
      index, text: cue.text, ageMs: Math.max(0, timeMs - cue.startMs), landingMs, driftAge,
      mix: transfer * transfer * (3 - 2 * transfer),
      progress: guitarStringProgress(elapsed),
      opacity: Math.min(1, (1 - elapsed) / 0.24),
    });
  }
  return words;
}

export function guitarStringPoint(progress, timeMs, [energy, brightness, pitch, onset], coil = 0) {
  const seconds = timeMs / 1000;
  const phase = progress * 22 - seconds * (8 + 2 * pitch);
  const taper = (1 - 0.78 * progress) * (0.6 + 0.4 * Math.sin(progress * Math.PI));
  const wave = (0.01 + 0.09 * energy + 0.035 * onset) * Math.sin(phase)
    + (0.008 + 0.02 * brightness) * Math.sin(phase * 2 - seconds * 4);
  const spin = coil * (0.022 + 0.024 * energy) * Math.cos(phase + coil * Math.PI / 2);
  const displacement = taper * (wave + spin);
  return {
    x: -0.70 + 1.46 * progress + displacement,
    y: -0.67 + 1.43 * progress - displacement,
    depth: 14 + 42 * progress + taper * coil * Math.sin(phase + coil * Math.PI / 2) * 1.4,
  };
}

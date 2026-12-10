import { lastCueAt } from "../session-timeline.mjs";

export const transferMs = 280;
export const driftMs = 4200;
export const surfaceShardLifeMs = 620;
const maxCenterMs = 380;
const maxVisibleWords = 40;
const quiet = [0, 0, 0, 0];

export function captionAudioAt(audioFeatures, timeMs, fps) {
  return audioFeatures?.[Math.max(0, Math.floor(timeMs * fps / 1000 + 1e-6))] ?? quiet;
}

export function guitarStringProgress(elapsed) {
  return elapsed * 0.28 + 0.72 * (1 - (1 - elapsed) ** 2.6);
}

export function guitarStringSurfaceMotion(word, timeMs, [energy, , pitch, onset]) {
  const fadeIn = Math.max(0, Math.min(1, word.driftAge / 180));
  const phase = timeMs * (0.013 + 0.002 * pitch) + word.index * 1.3;
  const strength = fadeIn * (0.035 + 0.22 * energy + 0.12 * onset);
  const pulse = fadeIn * (0.16 * onset + 0.12 * energy * Math.sin(phase * 1.4));
  return [phase, strength, pulse];
}

export function deformGuitarStringVertex(x, y, z, [phase, strength, pulse]) {
  const twist = Math.sin(x * 1.6 - phase) * strength * 1.65;
  const cosine = Math.cos(twist);
  const sine = Math.sin(twist);
  return [
    x * (1 + pulse * 0.35) + Math.sin(y * 3 + phase) * strength * 0.24,
    (y * cosine - z * sine) * (1 + pulse) + Math.sin(x * 2.3 - phase) * strength * 0.58,
    (y * sine + z * cosine) * (1 + pulse * 0.75) + Math.sin(x * 2.7 + y * 2.1 - phase * 1.2) * strength,
  ];
}

export function* guitarStringSurfaceBursts(word, audioAt) {
  const spacing = 240;
  const first = 320 + (word.index * 61) % 150;
  const earliest = Math.max(0, Math.ceil((word.driftAge - surfaceShardLifeMs - first) / spacing));
  for (let index = earliest; ; index++) {
    const offset = first + spacing * index;
    const age = word.driftAge - offset;
    if (age < 0 || offset >= driftMs - surfaceShardLifeMs) break;
    if (age >= surfaceShardLifeMs) continue;
    const born = word.landingMs + offset;
    const audio = audioAt(born);
    const [energy, brightness, , onset] = audio;
    if (energy < 0.08 && onset < 0.12) continue;
    yield { index, offset, age, born, audio, count: 1 + Math.floor(Math.min(3, energy * 2 + brightness * 0.4 + onset * 1.8)) };
  }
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

export function guitarStringCenterline(progress) {
  return { x: -0.70 + 1.46 * progress, y: -0.67 + 1.43 * progress, depth: 14 + 42 * progress };
}

export function guitarStringPoint(progress, timeMs, [energy, brightness, pitch, onset], coil = 0) {
  const seconds = timeMs / 1000;
  const phase = progress * 22 - seconds * (8 + 2 * pitch);
  const taper = (1 - 0.78 * progress) * (0.6 + 0.4 * Math.sin(progress * Math.PI));
  const wave = (0.01 + 0.09 * energy + 0.035 * onset) * Math.sin(phase)
    + (0.008 + 0.02 * brightness) * Math.sin(phase * 2 - seconds * 4);
  const spin = coil * (0.022 + 0.024 * energy) * Math.cos(phase + coil * Math.PI / 2);
  const displacement = taper * (wave + spin);
  const point = guitarStringCenterline(progress);
  point.x += displacement;
  point.y -= displacement;
  point.depth += taper * coil * Math.sin(phase + coil * Math.PI / 2) * 1.4;
  return point;
}

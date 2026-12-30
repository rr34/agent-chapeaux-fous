import { lastCueAt } from "../session-timeline.mjs";

export const transferMs = 280;
export const driftMs = 4200;
export const surfaceShardLifeMs = 620;
const maxCenterMs = 380;
const maxVisibleWords = 40;
const fixedWordStep = 0.12;
const fixedAdvanceMs = 220;
const quiet = [0, 0, 0, 0];

export function normalizeGuitarStringSettings(settings = {}) {
  const { fontSizePercent = 100, spacing = "time" } = settings ?? {};
  if (!settings || typeof settings !== "object" || Array.isArray(settings)
    || !Number.isInteger(fontSizePercent) || fontSizePercent < 50 || fontSizePercent > 150
    || !["time", "fixed"].includes(spacing)) {
    throw new Error("Choose a guitar string word size from 50% to 150% and time-based or fixed spacing.");
  }
  return { fontSizePercent, spacing };
}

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

export function* guitarStringSurfaceBursts(word, audioAt, fixedSpacing = false, intense = false) {
  const spacing = intense ? 135 : 240;
  const first = intense ? 165 + (word.index * 61) % 95 : 320 + (word.index * 61) % 150;
  const earliest = Math.max(0, Math.ceil((word.driftAge - surfaceShardLifeMs - first) / spacing));
  for (let index = earliest; ; index++) {
    const offset = first + spacing * index;
    const age = word.driftAge - offset;
    if (age < 0 || (!fixedSpacing && offset >= driftMs - surfaceShardLifeMs)) break;
    if (age >= surfaceShardLifeMs) continue;
    const born = word.landingMs + offset;
    const audio = audioAt(born);
    const [energy, brightness, , onset] = audio;
    if (energy < 0.08 && onset < 0.12) continue;
    const force = energy * 2 + brightness * 0.4 + onset * 1.8;
    const count = 1 + Math.floor(intense ? Math.min(8, force * 2.5) : Math.min(3, force));
    yield { index, offset, age, born, audio, count };
  }
}

function guitarStringLanding(captions, index) {
  const cue = captions[index];
  const nextStart = captions[index + 1]?.startMs ?? Infinity;
  return Math.min(nextStart, cue.startMs + Math.max(100, Math.min(maxCenterMs, cue.endMs - cue.startMs))) + transferMs;
}

export function fixedGuitarStringLandings(captions) {
  let lineStart = 0;
  let previous = -Infinity;
  return captions.map((_, index) => {
    const startMs = guitarStringLanding(captions, index);
    if (startMs - previous >= driftMs) lineStart = index;
    previous = startMs;
    return { startMs, lineStart };
  });
}

function fixedGuitarStringTrail(landings, timeMs, solidTrail) {
  if (!landings) return null;
  const last = lastCueAt(landings, timeMs);
  const landing = landings[last];
  if (!landing) return { last, lineStart: 0, advance: 0, opacity: 1 };
  const age = timeMs - landing.startMs;
  const next = landings[last + 1]?.startMs ?? Infinity;
  const advanceMs = Math.min(fixedAdvanceMs, next - landing.startMs);
  const step = Math.min(1, age / advanceMs);
  const drain = solidTrail && next - landing.startMs >= driftMs
    ? guitarStringProgress(Math.max(0, Math.min(1, (age - advanceMs) / (driftMs - advanceMs)))) : 0;
  return {
    last, lineStart: landing.lineStart,
    advance: step * step * (3 - 2 * step) + drain * (1 / fixedWordStep - 1),
    opacity: solidTrail ? 1 : Math.max(0, Math.min(1, (1 - age / driftMs) / 0.24)),
  };
}

function wordAt(captions, index, timeMs, trail, solidTrail) {
  const cue = captions[index];
  const landingMs = guitarStringLanding(captions, index);
  const driftAge = timeMs - landingMs;
  const transfer = Math.max(0, Math.min(1, 1 + driftAge / transferMs));
  const word = {
    index, text: cue.text, ageMs: Math.max(0, timeMs - cue.startMs), landingMs, driftAge,
    mix: transfer * transfer * (3 - 2 * transfer),
  };
  if (trail && driftAge >= 0) {
    const progress = (trail.last - index + trail.advance) * fixedWordStep;
    const opacity = solidTrail ? 1 : trail.opacity * Math.min(1, (1 - progress) / 0.24);
    return index >= trail.lineStart && progress < 1 && opacity > 0 ? { ...word, progress, opacity } : null;
  }
  if (driftAge >= driftMs) return null;
  const elapsed = Math.max(0, driftAge / driftMs);
  return { ...word, progress: guitarStringProgress(elapsed), opacity: solidTrail ? 1 : Math.min(1, (1 - elapsed) / 0.24) };
}

export function guitarStringWordAt(captions, index, timeMs, landings, solidTrail = false) {
  return wordAt(captions, index, timeMs, fixedGuitarStringTrail(landings, timeMs, solidTrail), solidTrail);
}

export function guitarStringWordsAt(captions, timeMs, landings = null, solidTrail = false) {
  const last = lastCueAt(captions, timeMs + 0.01);
  const trail = fixedGuitarStringTrail(landings, timeMs, solidTrail);
  const oldest = trail ? Math.max(trail.lineStart, trail.last - Math.ceil(1 / fixedWordStep))
    : lastCueAt(captions, timeMs - maxCenterMs - transferMs - driftMs);
  const words = [];
  for (let index = Math.max(0, oldest, last - maxVisibleWords + 1); index <= last; index++) {
    const word = wordAt(captions, index, timeMs, trail, solidTrail);
    if (word) words.push(word);
  }
  return words;
}

export function guitarStringCenterline(progress) {
  return { x: -0.70 + 1.46 * progress, y: -0.67 + 1.43 * progress, depth: 14 + 42 * progress };
}

export function guitarStringV3Point(progress, timeMs) {
  const seconds = timeMs / 1000;
  const originAngle = seconds * 0.57 - 2.36;
  // Keep a visible screen-space span while both ends sweep around the frame.
  const destinationAngle = originAngle + Math.PI + 0.34 * Math.sin(seconds * 0.31 + 0.6);
  const originX = 0.75 * Math.cos(originAngle) + 0.06 * Math.sin(seconds * 0.79 + 0.3);
  const originY = 0.75 * Math.sin(originAngle) + 0.08 * Math.sin(seconds * 0.62);
  const destinationX = 0.79 * Math.cos(destinationAngle) + 0.06 * Math.sin(seconds * 0.63 + 1.1);
  const destinationY = 0.75 * Math.sin(destinationAngle) + 0.07 * Math.sin(seconds * 0.71 + 1.7);
  return {
    x: originX + (destinationX - originX) * progress,
    y: originY + (destinationY - originY) * progress,
    depth: 14 + 42 * progress,
  };
}

export const guitarStringV3TrailScale = 2.5;
const rippleThreshold = 0.17;

export function guitarStringV3Pop(ageMs) {
  const remaining = Math.min(1, Math.max(0, ageMs / 110)) - 1;
  return 1 + 2.8 * remaining ** 3 + 1.8 * remaining ** 2;
}

export function guitarStringV3SpeechAt(audioAt, timeMs, fps) {
  const audio = audioAt(timeMs);
  const step = 1000 / fps;
  const nearby = Math.max(timeMs >= step ? audioAt(timeMs - step)[0] : 0, audioAt(timeMs + step)[0]);
  return audio[0] > rippleThreshold && nearby > rippleThreshold ? audio : quiet;
}

export function guitarStringV3Ripple(timeMs, [energy, brightness, pitch, onset]) {
  const speech = Math.max(0, (energy - rippleThreshold) / (1 - rippleThreshold)) ** 0.8;
  return [
    timeMs * 0.016 + 0.55 * pitch,
    speech * (0.24 + 0.14 * onset),
    Math.min(0.98, speech * (2.25 + 0.32 * brightness + 0.4 * onset)),
  ];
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

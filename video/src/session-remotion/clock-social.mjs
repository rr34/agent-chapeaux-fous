import { clockCardLines, clockSceneTiming, clockVideo, maxClockDurationSeconds, minimumPartFrames } from "./clock-scene.mjs";

export const clockMessageGapMs = 150;
export const defaultClockTextLayout = { fontSize: 148, position: 83, align: "bottom" };
export const clockTextLayoutLimits = { minFontSize: 32, maxFontSize: 200, minPosition: 5, maxPosition: 95 };
const clockVideoFadeFrames = clockVideo.fps / 2;
const clockAudioFadeMs = 1000;

export function clockSocialEndOpacity(frame, totalFrames) {
  const fadeFrames = Math.min(clockVideoFadeFrames, totalFrames - 1);
  return fadeFrames > 0 ? Math.max(0, Math.min(1, (totalFrames - 1 - frame) / fadeFrames)) : 1;
}

export function clockSocialEndVolume(elapsedMs, durationMs) {
  return Math.max(0, Math.min(1, (durationMs - elapsedMs) / Math.min(clockAudioFadeMs, durationMs)));
}
const changes = new Set(["chord", "key"]);
const beats = new Set(["beat", "hard", "soft"]);
export const clockAudioAnchors = {
  start: { label: "Good start point", position: 0, key: "s" },
  middle: { label: "Good middle exclamation", position: 0.5, key: "m" },
  end: { label: "Good end point", position: 1, key: "e" },
};
export const maxMusicMarkTypes = 36 + Object.keys(clockAudioAnchors).length;

export function withClockAnchorTypes(types) {
  const existing = new Set(types.map(({ id }) => id));
  const shortcuts = new Set(types.map(({ key }) => key.toLowerCase()));
  const missing = Object.entries(clockAudioAnchors).filter(([id]) => !existing.has(id));
  return missing.length ? [...types, ...missing.map(([id, { label, key }]) => ({
    id, name: label, key: shortcuts.has(key) ? "" : key,
  }))] : types;
}

export function clockReadoutText(source) {
  if (source.scene.clockStrings.text) return source.scene.clockStrings.text;
  const { location, date, elapsed, previous, remaining, next } = clockCardLines(source, 0);
  return [location, date, `${elapsed} since ${previous}, ${remaining} until ${next}`].join("\n");
}

export function defaultClockSocial(source, edit) {
  const { elapsed, previous } = clockCardLines(source, 0);
  const { totalFrames } = clockSceneTiming(source.scene, { ...edit, fullFrame: false, social: true });
  const secondMessageMs = Math.min(2000, Math.floor(totalFrames * 500 / clockVideo.fps));
  return {
    audioFileId: null, startMs: 0, messages: [
      { atMs: 0, text: source.scene.clockStrings.location.slice(0, 200) },
      { atMs: secondMessageMs, text: `${elapsed} since ${previous}` },
    ],
    pulses: [], pulse: 25, pulseColor: "natural", reveal: null,
  };
}

export function clockPublishingSettings(source, edit) {
  if (edit.fullFrame || edit.social != null) return edit;
  return { ...edit, social: defaultClockSocial(source, edit) };
}

export function fitClockEditTiming(scene, edit, previousDurationMs) {
  const social = edit.fullFrame ? null : edit.social;
  const count = social?.messages.length ?? 0;
  const minimumFrames = Math.max(minimumPartFrames, Math.ceil(count * clockMessageGapMs * clockVideo.fps / 1000));
  const skySpeed = Math.max(scene.sky.durationSeconds / maxClockDurationSeconds,
    Math.min(edit.skySpeed, scene.sky.durationSeconds * clockVideo.fps / minimumFrames));
  const next = { ...edit, skySpeed };
  if (!social) return next;

  const { totalFrames } = clockSceneTiming(scene, next);
  const durationMs = Math.round(totalFrames * 1000 / clockVideo.fps);
  const { messages, reveal } = social;
  const oldDurationMs = previousDurationMs ?? Math.max(durationMs,
    ...messages.map(({ atMs }) => atMs + clockMessageGapMs), reveal?.endMs ?? 0);
  const rescale = (ms) => Math.round(ms * durationMs / oldDurationMs);
  const orderly = messages.every(({ atMs }, index) => index === 0 || atMs > messages[index - 1].atMs);
  const fitted = [];
  for (const [index, message] of messages.entries()) {
    const minimum = index === 0 ? 0 : fitted[index - 1].atMs + clockMessageGapMs;
    const maximum = durationMs - (count - index) * clockMessageGapMs;
    const desired = orderly ? rescale(message.atMs) : Math.round(index * durationMs / count);
    fitted.push({ ...message, atMs: index === 0 ? 0 : Math.max(minimum, Math.min(maximum, desired)) });
  }
  let fittedReveal = null;
  if (reveal) {
    const hasRange = reveal.startMs < reveal.endMs;
    const startMs = hasRange ? Math.max(0, Math.min(durationMs - 1, rescale(reveal.startMs))) : Math.floor(durationMs / 3);
    const endMs = hasRange ? Math.max(startMs + 1, Math.min(durationMs, rescale(reveal.endMs))) : Math.ceil(durationMs * 2 / 3);
    fittedReveal = { ...reveal, startMs, endMs };
  }
  return { ...next, social: { ...social, messages: fitted, pulses: social.pulses.filter((mark) => mark < durationMs),
    reveal: fittedReveal } };
}

export function clockPulseMarks(marks, startMs, durationMs) {
  return [...new Set(marks.filter(({ type, ms }) => (changes.has(type) || beats.has(type))
    && ms >= startMs && ms < startMs + durationMs).map(({ ms }) => ms - startMs))]
    .sort((a, b) => a - b);
}

export function suggestClockMusicCut({ durationMs, musicDurationMs, marks, anchor, placement, count }) {
  const available = Math.max(0, musicDurationMs - durationMs);
  const offset = anchor ? anchor.ms - (placement?.atMs ?? durationMs * clockAudioAnchors[anchor.type].position) : 0;
  const startMs = Math.round(Math.max(0, Math.min(available, offset)));
  const pinnedIndex = anchor && startMs === offset ? placement?.messageIndex : undefined;
  const nearby = marks.map(({ type, ms }) => ({ type, time: ms - startMs }));
  const transitions = [0];
  for (let n = 1; n < count; n += 1) {
    if (n === pinnedIndex) {
      transitions.push(placement.atMs);
      continue;
    }
    const minimum = transitions.at(-1) + clockMessageGapMs;
    const maximum = pinnedIndex !== undefined && n < pinnedIndex ? placement.atMs - (pinnedIndex - n) * clockMessageGapMs
      : durationMs - (count - n) * clockMessageGapMs;
    const ideal = Math.round(n * durationMs / count);
    const nearest = (types) => nearby.filter(({ type, time }) => types.has(type) && time >= minimum && time <= maximum)
      .reduce((best, { time }) => best === undefined || Math.abs(time - ideal) < Math.abs(best - ideal) ? time : best, undefined);
    transitions.push(nearest(changes) ?? nearest(beats) ?? Math.max(minimum, Math.min(maximum, ideal)));
  }
  return { startMs, transitions, pulses: clockPulseMarks(marks, startMs, durationMs) };
}

export function clockSocialFrame(social, frame) {
  const ms = Math.round(frame * 1000 / clockVideo.fps);
  const messageFrame = ({ atMs }) => Math.round(atMs * clockVideo.fps / 1000);
  const index = social.messages.findLastIndex((message) => messageFrame(message) <= frame);
  let text = social.messages[index]?.text ?? "";
  const next = social.messages[index + 1];
  let textOpacity = 1;
  if (next) {
    const framesToChange = messageFrame(next) - frame;
    if (framesToChange === 3) textOpacity = 0.5;
    if (framesToChange === 2) textOpacity = 0;
    if (framesToChange === 1) {
      text = next.text;
      textOpacity = 0.5;
    }
  }
  const onset = social.pulses.findLast((atMs) => atMs <= ms);
  const pulse = onset === undefined ? 0 : Math.max(0, 1 - (ms - onset) / 240) ** 2 * social.pulse / 100;
  const { reveal } = social;
  const fade = reveal ? Math.max(0, Math.min(1, (ms - reveal.startMs) / 320, (reveal.endMs - ms) / 320)) : 0;
  return {
    text,
    textOpacity,
    pulse,
    photoOpacity: 1 - fade * fade * (3 - 2 * fade) * (reveal?.amount ?? 0) / 100,
  };
}

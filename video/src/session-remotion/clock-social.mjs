import { clockCardLines, clockSceneTiming, clockVideo } from "./clock-scene.mjs";

export const clockSocialMaxFrames = 9 * clockVideo.fps;
export const clockMessageGapMs = 150;
const changes = new Set(["chord", "key"]);
const beats = new Set(["beat", "hard", "soft"]);
export const clockAudioAnchors = {
  start: { label: "Good start", position: 0 },
  middle: { label: "Good middle exclamation", position: 0.5 },
  end: { label: "Good end", position: 1 },
};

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

export function clockPulseMarks(marks, startMs, durationMs) {
  return [...new Set(marks.filter(({ type, ms }) => (changes.has(type) || beats.has(type))
    && ms >= startMs && ms < startMs + durationMs).map(({ ms }) => ms - startMs))]
    .sort((a, b) => a - b).slice(0, clockSocialMaxFrames);
}

export function suggestClockMusicCut({ durationMs, musicDurationMs, marks, anchor, count }) {
  const available = Math.max(0, musicDurationMs - durationMs);
  const offset = anchor ? anchor.ms - durationMs * clockAudioAnchors[anchor.type].position : 0;
  const startMs = Math.round(Math.max(0, Math.min(available, offset)));
  const nearby = marks.map(({ type, ms }) => ({ type, time: ms - startMs }));
  const transitions = [0];
  for (let n = 1; n < count; n += 1) {
    const minimum = transitions.at(-1) + clockMessageGapMs;
    const maximum = durationMs - (count - n) * clockMessageGapMs;
    const ideal = Math.round(n * durationMs / count);
    const nearest = (types) => nearby.filter(({ type, time }) => types.has(type) && time >= minimum && time <= maximum)
      .reduce((best, { time }) => best === undefined || Math.abs(time - ideal) < Math.abs(best - ideal) ? time : best, undefined);
    transitions.push(nearest(changes) ?? nearest(beats) ?? Math.max(minimum, Math.min(maximum, ideal)));
  }
  return { startMs, transitions, pulses: clockPulseMarks(marks, startMs, durationMs) };
}

export function clockSocialFrame(social, frame) {
  const ms = Math.round(frame * 1000 / clockVideo.fps);
  const onset = social.pulses.findLast((atMs) => atMs <= ms);
  const pulse = onset === undefined ? 0 : Math.max(0, 1 - (ms - onset) / 240) ** 2 * social.pulse / 100;
  const { reveal } = social;
  const fade = reveal ? Math.max(0, Math.min(1, (ms - reveal.startMs) / 320, (reveal.endMs - ms) / 320)) : 0;
  return {
    text: social.messages.findLast(({ atMs }) => atMs <= ms)?.text ?? "",
    pulse,
    photoOpacity: 1 - fade * fade * (3 - 2 * fade) * (reveal?.amount ?? 0) / 100,
  };
}

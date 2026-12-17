import { filterKeyboardEvents } from "./director-keyboard-privacy.mjs";
import { keyboardWindowEvents } from "./director-keyboard-text.mjs";
import { speechOriginalWords, speechSegmentText, speechWorkingWord } from "./director-speech.mjs";

export function matchesTranscriptWindow(window, selected) {
  const part = (value) => typeof value === "string" ? value.slice(0, 1024).toWellFormed() : null;
  return selected.app === part(window?.app) && selected.title === part(window?.title);
}

export function transcriptFocusIntervals(events, privacy, clock, window) {
  const visible = filterKeyboardEvents(events, privacy);
  const changes = visible.filter(({ type }) => keyboardWindowEvents.has(type) || type === "privacy_boundary" || type === "session_end");
  for (const { startUs } of privacy?.ranges ?? []) changes.push({ elapsedUs: startUs, type: "privacy_boundary" });
  changes.sort((left, right) => left.elapsedUs - right.elapsedUs);
  const intervals = [];
  let startUs = null;
  function close(endUs) {
    if (startUs == null) return;
    const startMs = clock.at(startUs) / 1000;
    const endMs = clock.at(endUs) / 1000;
    if (endMs > startMs) intervals.push({ startMs, endMs });
    startUs = null;
  }
  for (const { type, data, elapsedUs } of changes) {
    if (keyboardWindowEvents.has(type) && matchesTranscriptWindow(data, window)) startUs ??= elapsedUs;
    else close(elapsedUs);
  }
  close(events.reduce((endUs, event) => Math.max(endUs, event.elapsedUs), 0));
  return intervals;
}

export function focusedSpeechAnchors(segments, offset, intervals) {
  if (!Number.isSafeInteger(offset) || !intervals.length) return [];
  const anchors = [];
  let first = 0;
  for (const segment of segments) {
    const startMs = segment.startMs + offset;
    const endMs = segment.endMs + offset;
    while (first < intervals.length && intervals[first].endMs <= startMs) first++;
    for (let index = first; index < intervals.length && intervals[index].startMs < endMs; index++) {
      const focus = intervals[index];
      if (focus.startMs <= startMs && focus.endMs >= endMs) {
        anchors.push({ text: speechSegmentText(segment).trim(), recordingMs: endMs });
        continue;
      }
      const originals = speechOriginalWords(segment);
      const words = segment.words.flatMap((word, wordIndex) => word.startMs + offset >= focus.startMs
        && word.endMs + offset <= focus.endMs ? [{ text: speechWorkingWord(word, originals[wordIndex]), endMs: word.endMs + offset }] : []);
      if (words.length) anchors.push({ text: words.map(({ text }) => text).join("").trim(), recordingMs: words.at(-1).endMs });
    }
  }
  return anchors;
}

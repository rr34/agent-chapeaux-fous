import { filterKeyboardEvents } from "./director-keyboard-privacy.mjs";
import { keyboardWindowEvents } from "./director-keyboard-text.mjs";
import { speechOriginalWords, speechSegmentText, speechWorkingWord } from "./director-speech.mjs";

const windowPart = (value) => typeof value === "string" ? value.slice(0, 1024).toWellFormed() : null;

export function transcriptWindowIdentity({ app, title, handle, processId }) {
  return handle == null ? [app, title] : [app, processId, handle];
}

export function capturedWindowGroups(events) {
  const groups = new Map();
  for (const { type, data } of events) {
    if (!keyboardWindowEvents.has(type)) continue;
    const app = windowPart(data?.app);
    const title = windowPart(data?.title);
    const { handle, processId } = data ?? {};
    const identified = Number.isSafeInteger(handle) && handle > 0 && Number.isSafeInteger(processId) && processId > 0;
    if (!app && !title) continue;
    const window = { app, title, ...(identified && { handle, processId }) };
    const key = JSON.stringify(transcriptWindowIdentity(window));
    if (!groups.has(key) && groups.size < 200) groups.set(key, { window, titles: new Map() });
    const group = groups.get(key);
    if (group && (group.titles.has(title) || group.titles.size < 200)) {
      group.titles.set(title, (group.titles.get(title) ?? 0) + 1);
    }
  }
  return [...groups.values()].map(({ window, titles }) => {
    const ordered = [...titles].sort((left, right) => right[1] - left[1]).map(([title]) => title);
    return { window: { ...window, title: ordered.find(Boolean) ?? null }, titles: ordered };
  });
}

export function matchesTranscriptWindow(window, selected) {
  if (selected.app !== windowPart(window?.app)) return false;
  const title = windowPart(window?.title);
  if (selected.handle == null) return selected.title === title;
  return selected.handle === window?.handle && selected.processId === window?.processId
    && (!selected.titleContains || (title ?? "").toLowerCase().includes(selected.titleContains.toLowerCase()));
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

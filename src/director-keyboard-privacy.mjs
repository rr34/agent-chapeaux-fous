import { keyboardWindowEvents } from "./director-keyboard-text.mjs";
const sessionEvents = new Set(["session_start", "session_end"]);
const messagingTitle = /\b(?:whatsapp|google messages|messages for web)\b/iu;
const messagingApp = /^(?:whatsapp(?:\.root)?|google\s*messages)(?:\.exe)?$/iu;

function invalid() {
  return Object.assign(new Error("Choose valid personal windows or keyboard time ranges."), { statusCode: 400 });
}

function focusKey(window) {
  return JSON.stringify([window?.app ?? null, window?.title ?? null]);
}

export function validateKeyboardPrivacy(input, lastUs) {
  const { excludeMessaging, windows, ranges } = input ?? {};
  if (typeof excludeMessaging !== "boolean" || !Array.isArray(windows) || windows.length > 200
    || !Array.isArray(ranges) || ranges.length > 200) throw invalid();
  const distinctWindows = new Map();
  for (const window of windows) {
    const { app, title } = window ?? {};
    if (![app, title].every((part) => part === null || (typeof part === "string" && part.length <= 1024
      && part.isWellFormed() && !part.includes("\0"))) || (!app && !title)) throw invalid();
    distinctWindows.set(focusKey(window), { app, title });
  }
  const ordered = ranges.map((range) => {
    const { startUs, endUs } = range ?? {};
    if (![startUs, endUs].every(Number.isSafeInteger) || startUs < 0 || endUs < startUs || endUs > lastUs) throw invalid();
    return { startUs, endUs };
  }).sort((a, b) => a.startUs - b.startUs);
  const merged = [];
  for (const range of ordered) {
    const previous = merged.at(-1);
    if (previous && range.startUs <= previous.endUs) previous.endUs = Math.max(previous.endUs, range.endUs);
    else merged.push(range);
  }
  return { excludeMessaging, windows: [...distinctWindows.values()], ranges: merged };
}

export function hasKeyboardPrivacy(privacy) {
  return Boolean(privacy && (privacy.excludeMessaging || privacy.windows.length || privacy.ranges.length));
}

export function keyboardWindowOptions(events) {
  const windows = new Map();
  for (const { type, data } of events) {
    if (!keyboardWindowEvents.has(type)) continue;
    const app = typeof data?.app === "string" ? data.app.slice(0, 1024).toWellFormed() : null;
    const title = typeof data?.title === "string" ? data.title.slice(0, 1024).toWellFormed() : null;
    if ((app || title) && windows.size < 200) windows.set(focusKey({ app, title }), { app, title });
  }
  return [...windows.values()];
}

export function filterKeyboardEvents(events, privacy) {
  if (!hasKeyboardPrivacy(privacy)) return events;
  const rules = new Set(privacy.windows.map(focusKey));
  const ordered = [...events].sort((a, b) => a.elapsedUs - b.elapsedUs || (a.line ?? 0) - (b.line ?? 0));
  const cleaned = [];
  let focus = null;
  let personal = false;
  let excluded = false;
  let rangeIndex = 0;
  let lastUs = -1;

  for (const event of ordered) {
    const elapsedUs = event.elapsedUs;
    const focusChanged = keyboardWindowEvents.has(event.type);
    if (focusChanged) {
      focus = event;
      const app = typeof event.data?.app === "string" ? event.data.app.slice(0, 1024).toWellFormed() : null;
      const title = typeof event.data?.title === "string" ? event.data.title.slice(0, 1024).toWellFormed() : null;
      personal = rules.has(focusKey({ app, title })) || (privacy.excludeMessaging
        && (messagingApp.test(app ?? "") || messagingTitle.test(title ?? "")));
    }
    const crossedRange = privacy.ranges[rangeIndex]?.endUs < elapsedUs && privacy.ranges[rangeIndex].endUs >= lastUs;
    while (privacy.ranges[rangeIndex]?.endUs < elapsedUs) rangeIndex++;
    const hidden = personal || (privacy.ranges[rangeIndex]?.startUs <= elapsedUs);
    if (excluded !== hidden || crossedRange) {
      cleaned.push({ type: "privacy_boundary", elapsedUs, line: event.line });
      if (!hidden && focus && !focusChanged) cleaned.push({ ...focus, elapsedUs, line: event.line });
    }
    excluded = hidden;
    lastUs = elapsedUs;
    if (!hidden || sessionEvents.has(event.type)) cleaned.push(event);
  }
  return cleaned;
}

export function downloadableKeyboardTrack(data) {
  const { events, text, privacy, windows, windowGroups, keyboardTextEdits, ...cleaned } = data;
  return cleaned;
}

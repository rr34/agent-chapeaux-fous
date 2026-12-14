import { createHash } from "node:crypto";
import { speechWordsInRange } from "./director-speech.mjs";
import { storyError } from "./director-story.mjs";

const tokens = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const smallNumbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

function phrase(value) {
  if (typeof value !== "string" || value.length > 120) throw storyError("Use marker phrases of up to 120 characters.");
  return tokens(value);
}

export function directorClipMarkers(track, fileId, durationMs, { startPhrase, endPhrase, hindsightPhrase } = {}) {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > 86_400_000
    || track.kind !== "speech" || track.data.recording?.fileId !== fileId) {
    throw storyError("Choose a timed speech transcript aligned to the original recording.");
  }
  const startCue = phrase(startPhrase);
  const endCue = phrase(endPhrase);
  const hindsightCue = phrase(hindsightPhrase);
  if (startCue.join(" ") === endCue.join(" ") && startCue.length) throw storyError("Choose different start and end phrases.");
  if (!hindsightCue.length && !(startCue.length && endCue.length)) throw storyError("Enter a start and end pair or a hindsight phrase.");
  const words = speechWordsInRange(track.data, 0, durationMs)
    .flatMap(({ text, startMs, endMs }) => tokens(text).map((token) => ({ token, startMs, endMs })));
  const matches = (index, cue) => cue.length > 0 && cue.every((token, offset) => words[index + offset]?.token === token);
  const candidates = new Map();
  let open = null;
  function add(startMs, endMs, markerTimeMs, method) {
    if (endMs - startMs < 250 || candidates.size >= 100) return;
    const id = createHash("sha256").update(`${fileId}:${startMs}:${endMs}`).digest("hex").slice(0, 32);
    candidates.set(id, { version: 1, id, title: `Marked short ${candidates.size + 1}`,
      source: { fileId, startMs, endMs }, marker: { method, atMs: markerTimeMs, trackId: track.id, revision: track.revision } });
  }
  for (let i = 0; i < words.length; i++) {
    if (matches(i, hindsightCue)) {
      const before = words[i].startMs;
      const after = i + hindsightCue.length;
      for (let j = after; j < Math.min(words.length - 2, after + 6); j++) {
        if (words[j].startMs - before > 5000 || !["last", "previous"].includes(words[j].token)) continue;
        const amount = words[j + 1].token;
        const count = /^\d+$/u.test(amount) ? Number(amount) : smallNumbers.indexOf(amount);
        const units = words[j + 2].token;
        const scale = /^minutes?$/u.test(units) ? 60000 : /^seconds?$/u.test(units) ? 1000 : 0;
        if (count > 0 && scale) add(Math.max(0, before - count * scale), before, before, "hindsight");
        break;
      }
    }
    if (matches(i, startCue)) open = words[i + startCue.length - 1].endMs;
    else if (open != null && matches(i, endCue)) {
      add(open, words[i].startMs, words[i].startMs, "spoken-range");
      open = null;
    }
  }
  return [...candidates.values()];
}

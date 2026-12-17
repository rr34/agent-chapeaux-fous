export const directorTerminalPrompt = /^(?:PS\s+[^>]*>|\$\s+|[^\s]+@[^\s]+[: ][^$#\n]*[$#]\s+|[A-Z]:\\[^>]*>)/iu;

export function splitDirectorTranscript(track, { speakerNames = [], lines = (track.data.text ?? track.originalText ?? "").split(/\r?\n/u),
  timedLines } = {}) {
  const blocks = [];
  let start = 0;
  const chatSpeaker = /^(?:(?:#+|\*\*)\s*)?(?:(you(?: said)?|user|human)|(assistant|codex(?: said)?|chatgpt(?: said)?|claude(?: said)?))(?:\*\*)?\s*(?::|$)/iu;
  const names = [...new Set(speakerNames)].filter((name) => name.trim() && !/[:\n\r]/u.test(name)).slice(0, 1500);
  const customSpeaker = names.length ? new RegExp(
    `^(?:(?:#+|\\*\\*)\\s*)?(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|")})(?: said)?(?:\\*\\*)?\\s*(?::|$)`, "iu",
  ) : null;
  const isBoundary = (line) => track.kind === "chat" ? chatSpeaker.test(line) || customSpeaker?.test(line)
    : track.kind === "terminal" && directorTerminalPrompt.test(line);
  const structured = timedLines?.size || lines.some((line) => isBoundary(line.trimStart()));
  for (let index = 1; index <= lines.length; index++) {
    if (index !== lines.length && !timedLines?.has(index) &&
      !(structured ? isBoundary(lines[index].trimStart()) : !lines[index - 1].trim())) continue;
    const excerpt = lines.slice(start, index).join("\n").trim();
    if (excerpt) {
      const speaker = track.kind === "chat" ? chatSpeaker.exec(excerpt.split("\n", 1)[0]) : null;
      const speakerName = speaker?.[1] ?? speaker?.[2]
        ?? (track.kind === "chat" ? customSpeaker?.exec(excerpt.split("\n", 1)[0])?.[1] : null);
      blocks.push({ line: start + 1, endLine: index, ...(speakerName && { speaker: speakerName }) });
    }
    start = index;
  }
  return blocks;
}

const tokens = (text) => text.toLowerCase().match(/[\p{L}\p{N}_./-]{2,}/gu) ?? [];
const pairs = (words) => new Set(words.slice(1).map((word, index) => words[index] + " " + word));

export function indexDirectorText(evidence) {
  const byPair = new Map();
  const byWord = new Map();
  for (const entry of evidence) {
    const words = tokens(entry.text.slice(0, 1500));
    for (const [index, keys] of [[byPair, pairs(words)], [byWord, new Set(words)]]) {
      for (const key of keys) {
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(entry);
      }
    }
  }
  return { byPair, byWord };
}

export function scoreDirectorText({ byPair, byWord }, text) {
  const scores = new Map();
  const words = tokens(text);
  for (const phrase of pairs(words)) {
    const matches = byPair.get(phrase) ?? [];
    if (matches.length > 50) continue;
    for (const match of matches) scores.set(match, (scores.get(match) ?? 0) + 2 / Math.sqrt(matches.length));
  }
  for (const word of new Set(words)) {
    if (word.length < 3) continue;
    const matches = byWord.get(word) ?? [];
    if (matches.length > 30) continue;
    for (const match of matches) scores.set(match, (scores.get(match) ?? 0) + 0.3 / Math.sqrt(matches.length));
  }
  return scores;
}

export function matchKeyboardScreenText(track, screenEvidence) {
  if (!screenEvidence.length) return [];
  const phrases = new Map();
  for (const { text, endUs } of track.data.textEntries ?? []) {
    const words = tokens(text).slice(-12);
    if (words.length < 3 || words.join(" ").length < 16 || !Number.isSafeInteger(endUs)) continue;
    const prefix = words.slice(0, 3).join(" ");
    const phrase = words.join(" ");
    const entries = phrases.get(prefix) ?? new Map();
    const existing = entries.get(phrase);
    entries.set(phrase, existing ? { ...existing, repeated: true } : { keyboardUs: endUs, excerpt: phrase, matches: [] });
    phrases.set(prefix, entries);
  }
  for (const { text, sourceUs } of screenEvidence) {
    const words = tokens(text);
    for (let i = 0; i <= words.length - 3; i += 1) {
      const entries = phrases.get(words.slice(i, i + 3).join(" "));
      if (!entries) continue;
      const remaining = words.slice(i, i + 12).join(" ");
      for (const [phrase, entry] of entries) {
        if (!entry.repeated && (remaining === phrase || remaining.startsWith(phrase + " ")) && entry.matches.length < 2
          && !entry.matches.includes(sourceUs)) entry.matches.push(sourceUs);
      }
    }
  }
  const candidates = [...phrases.values()].flatMap((entries) => [...entries.values()]
    .filter(({ repeated, matches }) => !repeated && matches.length === 1)
    .map(({ keyboardUs, excerpt, matches }) => ({ keyboardUs, sourceUs: matches[0], excerpt })))
    .sort((left, right) => left.keyboardUs - right.keyboardUs);
  return candidates.length > 20 ? [...candidates.slice(0, 10), ...candidates.slice(-10)] : candidates;
}

export function activityBins(ranges, endUs) {
  const width = Math.max(100_000, Math.ceil(endUs / 650));
  const bins = new Map();
  for (const range of ranges) {
    const bin = Math.floor(range[0] / width);
    const previous = bins.get(bin);
    bins.set(bin, previous ? [Math.min(range[0], previous[0]), Math.max(range[1], previous[1])] : range);
  }
  return [...bins.values()];
}

export function directorActivity(track) {
  let ranges = [];
  if (track.kind === "keyboard") ranges = track.data.activityRanges
    ?? (track.data.textEntries ?? []).map((entry) => [entry.startUs, entry.endUs]);
  if (track.kind === "speech") ranges = (track.data.segments ?? []).map((segment) => [segment.startMs * 1000, segment.endMs * 1000]);
  return {
    id: track.id, revision: track.revision,
    ranges: activityBins(ranges, track.data.lastUs ?? (track.data.durationMs ?? 0) * 1000),
    recording: track.data.recording ?? null,
    startUs: track.data.startUs ?? null, endUs: track.data.endUs ?? null, lastUs: track.data.lastUs ?? null,
  };
}

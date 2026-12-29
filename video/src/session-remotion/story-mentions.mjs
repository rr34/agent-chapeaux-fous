export const mentionCaption = "narration-3";

export function quotedCharacterText(text) {
  return `“${text}”`;
}
const fadeInMs = 45;
const holdMs = 2000;
const fadeOutMs = 650;
export const mentionPopupDurationMs = fadeInMs + holdMs + fadeOutMs;

export function mentionPopupOpacity(elapsedMs) {
  if (elapsedMs < 0 || elapsedMs >= mentionPopupDurationMs) return 0;
  if (elapsedMs < fadeInMs) return .75 + .25 * elapsedMs / fadeInMs;
  return Math.min(1, (mentionPopupDurationMs - elapsedMs) / fadeOutMs);
}

export function mentionOverlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

export function validateStoryMentions(message, mentions) {
  if (!Array.isArray(mentions) || mentions.length > 100) throw new Error("Use up to 100 character mentions per scene.");
  const ordered = mentions.map((mention) => {
    const { start, end, characterId } = mention ?? {};
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > message.length
      || typeof characterId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/u.test(characterId)) {
      throw new Error("Each character mention needs a valid caption text range and character key.");
    }
    const text = message.slice(start, end);
    if (!text.trim() || !text.isWellFormed() || (mention.text !== undefined && mention.text !== text)) {
      throw new Error("A linked phrase changed. Select the caption text again to confirm the character.");
    }
    return { start, end, text, characterId };
  }).sort((a, b) => a.start - b.start);
  if (ordered.some((mention, i) => i > 0 && mentionOverlaps(ordered[i - 1], mention))) {
    throw new Error("Choose separate, non-overlapping phrases for character mentions.");
  }
  return ordered;
}

export function suggestStoryMentions(message, characters, confirmed) {
  const phrases = new Map();
  for (const { id, name, aliases } of characters) {
    for (const label of [name, ...aliases]) {
      const phrase = label.trim().replace(/\s+/gu, " ").toLowerCase();
      if (!phrase) continue;
      if (!phrases.has(phrase)) phrases.set(phrase, new Set());
      phrases.get(phrase).add(id);
    }
  }
  const suggestions = new Map();
  for (const [phrase, ids] of phrases) {
    const pattern = phrase.split(" ").map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("\\s+");
    const expression = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${pattern}(?![\\p{L}\\p{M}\\p{N}_])`, "giu");
    for (const match of message.matchAll(expression)) {
      const start = match.index;
      const end = start + match[0].length;
      if (confirmed.some((mention) => mentionOverlaps(mention, { start, end }))) continue;
      const key = `${start}:${end}`;
      if (!suggestions.has(key)) suggestions.set(key, { start, end, text: match[0], characterIds: new Set() });
      for (const id of ids) suggestions.get(key).characterIds.add(id);
    }
  }
  return [...suggestions.values()].sort((a, b) => a.start - b.start || b.end - a.end)
    .filter((phrase, index, ordered) => index === 0 || ordered[index - 1].start !== phrase.start)
    .map(({ characterIds, ...phrase }) => ({ ...phrase, characterIds: [...characterIds] }));
}

export function timeStoryMentions(words, mentions) {
  let end = 0;
  const ranges = words.pieces.map((piece) => {
    const start = end;
    end += piece.length;
    return { start, end };
  });
  return mentions.map((mention) => {
    const cue = words.timings.find(({ piece }) => mentionOverlaps(mention, ranges[piece]));
    if (!cue) throw new Error(`No speech timing for “${mention.text}”. Select a spoken phrase.`);
    return { ...mention, atMs: cue.startMs };
  });
}

export function clipMentionWords(captions) {
  return {
    pieces: captions.flatMap(({ text }, index) => index ? [" ", text] : [text]),
    timings: captions.map(({ startMs, endMs }, index) => ({ piece: index * 2, startMs, endMs })),
  };
}

export function autoClipMentions(message, characters, reviewed = [], dismissed = []) {
  const automatic = [];
  for (const { characterIds, ...phrase } of suggestStoryMentions(message, characters, [...reviewed, ...dismissed])) {
    if (reviewed.length + automatic.length === 100) break;
    const previous = automatic.at(-1);
    if (characterIds.length === 1 && (!previous || !mentionOverlaps(previous, phrase))) {
      automatic.push({ ...phrase, characterId: characterIds[0] });
    }
  }
  return [...reviewed, ...automatic].sort((a, b) => a.start - b.start);
}

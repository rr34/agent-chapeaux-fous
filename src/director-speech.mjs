// A Whisper segment sometimes carries punctuation that is absent from its timed words.
export function speechOriginalWords(segment) {
  const originals = segment.words.map(({ word }) => word);
  const tokens = segment.text.match(/\s*\S+/gu) ?? [];
  const letters = (value) => value.replace(/[^\p{L}\p{N}\p{M}]/gu, "").toLowerCase();
  if (tokens.length === originals.length && tokens.every((token, index) =>
    letters(token) === letters(originals[index])
    && (letters(token) || token.trim() === originals[index].trim()))) {
    const marks = (value) => value.replace(/[\p{L}\p{N}\p{M}\s]/gu, "").length;
    return tokens.map((token, index) => {
      const original = originals[index];
      if (marks(original) > marks(token)) return original;
      const space = token.match(/^\s*/u)[0] || original.match(/^\s*/u)[0];
      return space + token.trim();
    });
  }
  return originals;
}

export function speechSegmentText(segment) {
  if (!segment.words.length) return segment.text;
  const originals = speechOriginalWords(segment);
  return segment.words.map(({ corrected }, index) => corrected ?? originals[index]).join("");
}

export function reviewSpeechData(data) {
  return {
    ...data,
    segments: data.segments.map((segment) => {
      const originals = speechOriginalWords(segment);
      return originals.some((word, i) => word !== segment.words[i].word)
        ? { ...segment, displayWords: originals } : segment;
    }),
  };
}

export function speechWordsInRange(data, startMs, endMs) {
  const offset = data.recording.audioStartMs;
  const captions = [];
  for (const segment of data.segments) {
    if (segment.endMs + offset <= startMs || segment.startMs + offset >= endMs) continue;
    const originals = speechOriginalWords(segment);
    for (const [index, word] of segment.words.entries()) {
      const parts = (word.corrected ?? originals[index]).match(/\S+/gu) ?? [];
      const duration = word.endMs - word.startMs;
      for (const [part, text] of parts.entries()) {
        const from = Math.max(startMs, offset + word.startMs + Math.round(duration * part / parts.length));
        const to = Math.min(endMs, offset + word.startMs + Math.round(duration * (part + 1) / parts.length));
        if (to > from) captions.push({ startMs: from - startMs, endMs: to - startMs, text });
      }
    }
  }
  return captions.sort((left, right) => left.startMs - right.startMs);
}

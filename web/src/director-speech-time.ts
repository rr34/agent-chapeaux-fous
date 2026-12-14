import { groupSpeechPositions, type SpeechPosition } from "../../src/director-speech-passages.mjs";

export type SpeechWord = { word: string; corrected?: string; punctuated?: string; startMs: number; endMs: number; probability: number };
export type SpeechSegment = { text: string; startMs: number; endMs: number; words: SpeechWord[]; displayWords?: string[] };

type TimedWord = { segment: number; word: number; part: number; startMs: number; endMs: number; latestEndMs: number };
export type SpeechCursor = { segment: number; word: number | null; part: number | null };
export type SpeechMatch = SpeechPosition & { key: string; startMs: number; from: number; to: number };

export function speechWordText(segment: SpeechSegment, index: number) {
  const word = segment.words[index];
  return word.punctuated ?? word.corrected ?? segment.displayWords?.[index] ?? word.word;
}

export function speechWordParts(segment: SpeechSegment, index: number) {
  const { startMs, endMs } = segment.words[index];
  const tokens = speechWordText(segment, index).match(/\s*\S+/gu) ?? [];
  const duration = endMs - startMs;
  return tokens.map((text, part) => ({
    text, part, startMs: startMs + duration * part / tokens.length,
    endMs: startMs + duration * (part + 1) / tokens.length,
  }));
}

export function buildSpeechReview(segments: SpeechSegment[]) {
  const passages = groupSpeechPositions(segments, (segment, word) => speechWordText(segments[segment], word));
  const bySegment: number[] = [];
  const byWord: number[][] = [];
  for (const [index, { positions }] of passages.entries()) {
    for (const { segment, word } of positions) {
      bySegment[segment] ??= index;
      if (word != null) (byWord[segment] ??= [])[word] = index;
    }
  }
  return { passages, passageAt: (segment: number, word: number | null) =>
    (word == null ? undefined : byWord[segment]?.[word]) ?? bySegment[segment] ?? 0 };
}

export function findSpeechMatches(segments: SpeechSegment[], query: string) {
  const word = query.trim();
  if (!word) return [];
  const literal = word.replace(/[.*+?^\${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${literal}(?![\\p{L}\\p{M}\\p{N}_])`, "giu");
  const matches: SpeechMatch[] = [];
  const collect = (text: string, key: string, segment: number, word: number | null, startMs: number) => {
    for (const match of text.matchAll(pattern)) {
      matches.push({ key, segment, word, startMs, from: match.index, to: match.index + match[0].length });
    }
  };
  for (const [segment, passage] of segments.entries()) {
    if (!passage.words.length) collect(passage.text, String(segment), segment, null, passage.startMs);
    for (const [index] of passage.words.entries()) {
      for (const { text, part, startMs } of speechWordParts(passage, index)) {
        collect(text.trim(), `${segment}:${index}:${part}`, segment, index, startMs);
      }
    }
  }
  return matches;
}

function lastAtOrBefore<T extends { startMs: number }>(items: T[], time: number) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (items[middle].startMs <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export function buildSpeechClock(segments: SpeechSegment[]) {
  const passages = segments.map(({ startMs }, segment) => ({ startMs, segment }))
    .sort((left, right) => left.startMs - right.startMs);
  const words: TimedWord[] = segments.flatMap((passage, segment) => passage.words.flatMap((_, word) =>
    speechWordParts(passage, word).map(({ part, startMs, endMs }) => ({ segment, word, part, startMs, endMs, latestEndMs: endMs }))));
  words.sort((left, right) => left.startMs - right.startMs);
  let latestEnd = 0;
  for (const word of words) {
    latestEnd = Math.max(latestEnd, word.endMs);
    word.latestEndMs = latestEnd;
  }
  return { passages, words };
}

export function speechCursorAt(clock: ReturnType<typeof buildSpeechClock>, recordingMs: number, audioOffsetMs: number): SpeechCursor {
  const time = recordingMs - audioOffsetMs;
  for (let index = lastAtOrBefore(clock.words, time); index >= 0; index--) {
    const word = clock.words[index];
    if (word.latestEndMs <= time) break;
    if (word.endMs > time) return { segment: word.segment, word: word.word, part: word.part };
  }
  const passage = clock.passages[Math.max(0, lastAtOrBefore(clock.passages, time))];
  return { segment: passage?.segment ?? 0, word: null, part: null };
}

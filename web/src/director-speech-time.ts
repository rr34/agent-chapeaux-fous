export type SpeechWord = { word: string; corrected?: string; startMs: number; endMs: number; probability: number };
export type SpeechSegment = { text: string; startMs: number; endMs: number; words: SpeechWord[] };

type TimedWord = { segment: number; word: number; startMs: number; endMs: number; latestEndMs: number };
export type SpeechCursor = { segment: number; word: number | null };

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
  const words: TimedWord[] = segments.flatMap(({ words }, segment) =>
    words.map(({ startMs, endMs }, word) => ({ segment, word, startMs, endMs, latestEndMs: endMs })));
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
    if (word.endMs > time) return { segment: word.segment, word: word.word };
  }
  const passage = clock.passages[Math.max(0, lastAtOrBefore(clock.passages, time))];
  return { segment: passage?.segment ?? 0, word: null };
}

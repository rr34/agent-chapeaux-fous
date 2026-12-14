export type SpeechPosition = { segment: number; word: number | null };
export function groupSpeechPositions(
  segments: { startMs: number; words: { startMs: number }[] }[],
  readWord: (segment: number, word: number) => string,
): { startMs: number; positions: SpeechPosition[] }[];

export type StoryHighlight = { start: number; end: number } | { startLine: number; endLine: number };
export type StoryAudioRange = { startMs: number; endMs: number } | { startWord: number; endWord: number };
type TextSpan = { start: number; end: number };
export function storyTextSpans(message: string, highlights: StoryHighlight[]): TextSpan[];
export function markedTextPieces(text: string, spans: TextSpan[], offset?: number): { text: string; marked: boolean }[];
export function escapeStoryMarkup(message: string): string;
export function parseStoryMarkup(message: string): { message: string; spans: TextSpan[] };
export function storyMessagePresentation(
  line: { M: string; highlights?: StoryHighlight[]; audioRanges?: StoryAudioRange[] },
  options?: { recordedSpeech?: boolean },
): { message: string; highlights: TextSpan[]; audioRanges: StoryAudioRange[] | undefined };
export function storyCaptionPresentation(
  line: { M: string; caption?: string; highlights?: StoryHighlight[]; audioRanges?: StoryAudioRange[] }, caption?: string,
): { message: string; highlights: TextSpan[]; offsets: number[] | null };

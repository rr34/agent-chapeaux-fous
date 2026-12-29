export type StoryMention = { start: number; end: number; text: string; characterId: string };
export type TimedStoryMention = StoryMention & { atMs: number };
export type NarrationWords = { pieces: string[]; timings: { piece: number; startMs: number; endMs: number }[] };
export const mentionCaption: "narration-3";
export function quotedCharacterText(text: string): string;
export const mentionPopupDurationMs: number;
export function mentionPopupOpacity(elapsedMs: number): number;
export function mentionOverlaps(a: Pick<StoryMention, "start" | "end">, b: Pick<StoryMention, "start" | "end">): boolean;
export function validateStoryMentions(message: string, mentions: unknown): StoryMention[];
export function suggestStoryMentions(message: string, characters: { id: string; name: string; aliases: string[] }[], confirmed: StoryMention[]):
  { start: number; end: number; text: string; characterIds: string[] }[];
export function timeStoryMentions(words: NarrationWords, mentions: StoryMention[]): TimedStoryMention[];
export function clipMentionWords(captions: { text: string; startMs: number; endMs: number }[]): NarrationWords;
export function autoClipMentions(message: string, characters: { id: string; name: string; aliases: string[] }[],
  reviewed?: StoryMention[], dismissed?: StoryMention[]): StoryMention[];

import type { storyMessagePresentation } from "./story-emphasis.mjs";

export const storyCaptionStyles: Readonly<Record<string, string>>;
export const exportCaptionStyles: Readonly<Record<string, string>>;
export const guitarStringV3Caption: "guitar-string-v3";
export function isTimedGuitarCaption(caption: string | undefined): boolean;
export function supportsGuitarStringSettings(caption: string | undefined): boolean;
export function isRecordedSpeechCaption(caption: string | undefined): boolean;
export const storyCardMs: number;
export const defaultStoryPacing: { minimumCutMs: number; fastCps: number; slowCps: number; readingWpm: number };
export function storyOverlayChannel(line: { C: string; X: string; caption?: string; senderLabel?: string }): string | null;
export function storyAgentRevealMs(message: string): number;
export function isScrollingStoryCaption(caption: string | undefined): boolean;
export function storyScrollTiming(message: string, highlights: ReturnType<typeof storyMessagePresentation>["highlights"], caption: string, width: number,
  pacing: typeof defaultStoryPacing, textPace?: "slow", durationMs?: number): {
  minimumMs: number;
  rows: { text: string; offset: number; marked: boolean; startMs: number }[];
};
export function hasInteractionCard(alternating: boolean, caption: string): boolean;

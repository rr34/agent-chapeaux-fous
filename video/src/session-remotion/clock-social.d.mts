import type { ClockEditSettings, ClockSceneSource } from "./clock-scene.mjs";
export type ClockSocial = {
  audioFileId: number | null; startMs: number; messages: { atMs: number; text: string }[];
  musicAnchor?: { markId: string; target: ClockAnchorTarget };
  textLayout?: ClockTextLayout;
  pulses: number[]; pulse: number; pulseColor: "natural" | "violet";
  reveal: { startMs: number; endMs: number; amount: number } | null;
};
export type ClockTextLayout = { fontSize: number; position: number; align: "top" | "bottom" };
export const defaultClockTextLayout: ClockTextLayout;
export const clockTextLayoutLimits: { minFontSize: number; maxFontSize: number; minPosition: number; maxPosition: number };
export type ClockAnchorTarget = "start" | "end" | number;
export type ClockMusicMark = { id: string; type: string; ms: number };
export const clockAudioAnchors: Record<"start" | "middle" | "end", { label: string; position: number; key: string }>;
export const maxMusicMarkTypes: number;
export function withClockAnchorTypes<T extends { id: string; name: string; key: string }>(types: T[]): { id: string; name: string; key: string }[];
export const clockMessageGapMs: number;
export function clockSocialEndOpacity(frame: number, totalFrames: number): number;
export function clockSocialEndVolume(elapsedMs: number, durationMs: number): number;
export function clockReadoutText(source: ClockSceneSource): string;
export function defaultClockSocial(source: ClockSceneSource, edit: ClockEditSettings): ClockSocial;
export function clockPublishingSettings(source: ClockSceneSource, edit: ClockEditSettings): ClockEditSettings;
export function fitClockEditTiming(scene: ClockSceneSource["scene"], edit: ClockEditSettings, previousDurationMs?: number): ClockEditSettings;
export function clockPulseMarks(marks: ClockMusicMark[], startMs: number, durationMs: number): number[];
export function suggestClockMusicCut(input: {
  durationMs: number; musicDurationMs: number; marks: ClockMusicMark[];
  anchor?: { ms: number; type: keyof typeof clockAudioAnchors };
  placement?: { atMs: number; messageIndex?: number }; count: number;
}): { startMs: number; transitions: number[]; pulses: number[] };

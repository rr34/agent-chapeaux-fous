type Band = "0-80" | "80-160" | "160-320" | "320-640" | "640-1280" | "1280-2560" | "2560-5120" | "5120-8000";
export type MatteMetric = "volume" | "bass" | "midrange" | "treble" | "onset" | "peak" | "scipy-rms" | "scipy-peak" | "pitch" | "voicing"
  | `${"scipy" | "analyserNode"}-${Band}` | "harmony-rms" | `note-${number}` | `chroma-${number}`;
export type MatteControl = "opacity" | "height" | "softness" | "size" | "speed" | "width" | "core";
export type MattePattern = "whole" | "gradient" | "ripple" | "flame" | "stripes";
export type MatteResponse = "instant" | "smooth" | "pulse" | "slow";
export type MatteMapping = { metric: MatteMetric; control: MatteControl; response: MatteResponse; amount: number };
export const matteMetrics: Record<MatteMetric, {
  label: string; tool: "ffmpeg" | "scipy" | "librosa" | "analyserNode" | "harmony"; columns: string[]; range?: [number, number];
}>;
export const mattePatterns: Record<MattePattern, { label: string; controls: MatteControl[] }>;
export const matteControls: Record<MatteControl, string>;
export const matteResponses: Record<MatteResponse, { label: string; attack: number; release: number }>;
export const maxMatteMappings: number;
export const harmonyEndToleranceMs: number;
export function harmonyCoversMatte(analysisStartMs: number, analysisEndMs: number, startMs: number, endMs: number, sourceEndMs: number): boolean;
export type MatteStripeResponse = MatteResponse | "average250" | "average500" | "average1000";
export type MatteStripes = { response: MatteStripeResponse } & (
  { source: "pitch-class" } | { source: "cqt"; lowMidi: number; highMidi: number; blackDb: number; whiteDb: number }
);
export const stripeResponses: Record<MatteStripeResponse, { label: string }>;
export const pianoMatteNotes: { midi: number; label: string }[];
export function matteStripeLabels(options: MatteStripes): string[];

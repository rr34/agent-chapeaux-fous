import type { ClockSocial } from "./clock-social.mjs";
export type ClockCrop = { x: number; y: number; width: number; height: number };
export type ClockEditSettings = { first: "card" | "sky"; cardSeconds: number; skySpeed: number; crop: ClockCrop; fullFrame?: boolean; social?: ClockSocial | null };
export type ClockSceneSource = {
  sceneId: number; clock: string; photoId: number; industrialMomentUtc: string; createdAtUtc: string;
  scene: {
    photo: { imageUrl: string; width: number; height: number; imageOpacity: number };
    sky: { svg: string; durationSeconds: number; moments: string[] };
    clockStrings: { text?: string; location: string; css: string; locale: string; timeZone: string; dateFormat: Intl.DateTimeFormatOptions;
      sunEvents: { atUtc: string; kind: string }[] };
  };
};
export const clockVideo: { width: number; height: number; fps: number; dissolveFrames: number };
export const minimumPartFrames: number;
export const maxClockDurationSeconds: number;
export function defaultClockEdit(scene: ClockSceneSource["scene"]): ClockEditSettings;
export function clockSceneTiming(scene: ClockSceneSource["scene"], edit: ClockEditSettings): {
  cardFrames: number; skyFrames: number; dissolveStart: number; totalFrames: number;
};

export type ClockExtraOutput = "sky" | "overlay" | "photo";
export const clockExtraOutputs: Record<ClockExtraOutput, { filename: string; mimeType: string; label: string }>;

export type ClockPhotoSize = { width: number; height: number };
export function clockOutputSize(photoSize: ClockPhotoSize, fullFrame?: boolean): ClockPhotoSize;

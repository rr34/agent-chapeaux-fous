import type { ComponentType, ReactEventHandler } from "react";
import type { ClockSceneSource, ClockCrop, ClockEditSettings, ClockPhotoSize } from "./clock-scene.mjs";

export const ClockSky: ComponentType<{ scene: ClockSceneSource["scene"]; time: number; crop?: ClockCrop; onPhotoLoad?: ReactEventHandler<HTMLImageElement> }>;
export const ClockScene: ComponentType<{
  source: ClockSceneSource; edit: ClockEditSettings; frame: number; photoSize?: ClockPhotoSize; onError?: (error: Error) => void;
}>;

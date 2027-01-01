import type { ComponentType } from "react";
import type { ClockSceneSource, ClockCrop, ClockEditSettings } from "./clock-scene.mjs";

export const ClockSky: ComponentType<{ scene: ClockSceneSource["scene"]; time: number; crop?: ClockCrop }>;
export const ClockScene: ComponentType<{
  source: ClockSceneSource; edit: ClockEditSettings; frame: number; onError?: (error: Error) => void;
}>;

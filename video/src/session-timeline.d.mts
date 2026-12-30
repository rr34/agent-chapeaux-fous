export type ExportResolution = 1080 | 720 | 420;
export const exportResolutions: readonly ExportResolution[];
export function normalizeExportResolution(resolution?: unknown): ExportResolution;
export function sessionDimensions(orientation: "portrait" | "landscape", resolution?: ExportResolution): { width: number; height: number };

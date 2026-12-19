export function isScrollingCreditsCaption(caption: string | undefined): boolean;
export function creditsRows(text: string): { left: string; right: string }[];
export function normalizeCreditsText(text: unknown): string;
export function creditsDurationMs(text: string, caption?: string): number;

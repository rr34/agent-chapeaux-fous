export function objectTitleTerms(text: string): string[];
export function objectTitleId(query: string): number | null;
export function matchingObjectTitles<T extends { id: number | string; title: string; ref: string }>(
  objects: readonly T[], query: string, limit: number,
): T[];

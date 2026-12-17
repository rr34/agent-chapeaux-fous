export function objectTitleTerms(text: string): string[];
export function objectTitleSequence(query: string): { number: number; terms: string[]; sequenceOnly: boolean } | null;
export function matchingObjectTitles<T extends { title: string; ref: string; sequence?: number; groupName?: string }>(
  objects: readonly T[], query: string, limit: number,
): T[];

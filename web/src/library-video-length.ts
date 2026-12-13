export type LibraryVideoLength = "all" | "short" | "medium" | "long" | "unknown";
export type LibraryVideoLimits = { mediumStartsMs: number; longStartsMs: number };

const storageKey = "library-video-length-limits";
const defaults = { mediumStartsMs: 60_000, longStartsMs: 600_000 };

export function validLibraryVideoLimits(limits: LibraryVideoLimits) {
  return Number.isSafeInteger(limits.mediumStartsMs) && Number.isSafeInteger(limits.longStartsMs)
    && limits.mediumStartsMs > 0 && limits.longStartsMs > limits.mediumStartsMs;
}

export function loadLibraryVideoLimits(): LibraryVideoLimits {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (saved && validLibraryVideoLimits(saved)) return saved;
  } catch { /* Keep the defaults when browser storage is unavailable. */ }
  return defaults;
}

export function saveLibraryVideoLimits(limits: LibraryVideoLimits) {
  try { localStorage.setItem(storageKey, JSON.stringify(limits)); }
  catch { /* The current session can still use the new limits. */ }
}

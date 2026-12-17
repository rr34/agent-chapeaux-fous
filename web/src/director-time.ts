export function formatDirectorTime(milliseconds: number) {
  const absolute = Math.round(Math.abs(milliseconds));
  if (!Number.isSafeInteger(absolute)) return "";
  const minutes = Math.floor(absolute / 60_000);
  const seconds = Math.floor(absolute / 1000) % 60;
  const fraction = absolute % 1000;
  return `${milliseconds < 0 && absolute ? "-" : ""}${minutes}:${String(seconds).padStart(2, "0")}.${String(fraction).padStart(3, "0")}`;
}

export function parseDirectorTime(entry: string) {
  const match = /^([+-]?)(?:(\d+):)?(\d+(?:\.\d*)?|\.\d+)$/u.exec(entry.trim());
  if (!match) return NaN;
  const [, sign, minutes, seconds] = match;
  if (minutes !== undefined && Number(seconds) >= 60) return NaN;
  const milliseconds = Math.round(((Number(minutes ?? 0) * 60) + Number(seconds)) * 1000);
  if (!Number.isSafeInteger(milliseconds)) return NaN;
  return sign === "-" && milliseconds ? -milliseconds : milliseconds;
}

export function normalizeDirectorTime(entry: string) {
  const milliseconds = parseDirectorTime(entry);
  return Number.isFinite(milliseconds) ? formatDirectorTime(milliseconds) : entry;
}

export function directorRoute(view: string) {
  const route = /^director(?:\/(?<contentId>[1-9]\d*)(?:\?at=(?<start>\d+)(?:&out=(?<end>\d+))?&source=(?<source>[1-9]\d*))?)?$/u.exec(view);
  if (!route?.groups) return null;
  const { contentId, start, end, source } = route.groups;
  const startMs = start == null ? undefined : Number(start);
  const endMs = end == null ? undefined : Number(end);
  const sourceId = source == null ? undefined : Number(source);
  if ([startMs, endMs, sourceId].some((value) => value != null && !Number.isSafeInteger(value))
    || (endMs != null && (startMs == null || endMs <= startMs))) return null;
  return { contentId, startMs, endMs, sourceId };
}

import { directorTerminalPrompt } from "./director-cleanup.mjs";

const marker = /^andaction(?:(\d{1,64})|[ \t]+([a-z0-9][a-z0-9_-]{0,63}))?$/iu;
const stamp = String.raw`(?:(\d{4}-\d{2}-\d{2})[T ])?(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?: ?(AM|PM))?(Z|[+-]\d{2}:?\d{2})?`;
const stampedLine = new RegExp(String.raw`^(\[?)${stamp}(\]?)(?:[ \t]+|(?<=\])|$)(.*)$`, "iu");
const dayMs = 86_400_000;

export function directorSyncMarker(text) {
  const match = marker.exec(text.trim());
  return match ? (match[1] ?? match[2] ?? "").toLowerCase() : null;
}

export const directorSyncMarkerLabel = (id) => /^\d+$/u.test(id) ? `andaction${id}` : id ? `andaction ${id}` : "andaction";

function readTimestamp(line) {
  const match = stampedLine.exec(line.trim());
  if (!match) return null;
  const [, open, date, hours, minutes, seconds, fraction, meridiem, zone, close, body] = match;
  if (Boolean(open) !== Boolean(close)) return null;
  const hour = Number(hours);
  if (hour > 23 || Number(minutes) > 59 || Number(seconds ?? 0) > 59
    || (meridiem && (hour < 1 || hour > 12 || zone)) || (zone && !date)) return null;
  const clockHour = meridiem ? hour % 12 + (meridiem.toUpperCase() === "PM" ? 12 : 0) : hour;
  const clockMs = ((clockHour * 60 + Number(minutes)) * 60 + Number(seconds ?? 0)) * 1000 + Number(fraction?.padEnd(3, "0") ?? 0);
  const precisionMs = fraction ? 10 ** (3 - fraction.length) : seconds ? 1000 : 60_000;
  if (!date) return { body, clock: "time", ms: clockMs, precisionMs };
  const midnight = Date.parse(date);
  if (!Number.isFinite(midnight) || !new Date(midnight).toISOString().startsWith(date)) return null;
  if (!zone) return { body, clock: "local", ms: midnight + clockMs, precisionMs };
  const time = new Date(midnight + clockMs).toISOString().slice(0, -1);
  const ms = Date.parse(time + zone.toUpperCase());
  return Number.isFinite(ms) ? { body, clock: "zoned", ms, precisionMs } : null;
}

function chatMarker(text) {
  return directorSyncMarker(text.trim().replace(/^>\s*/u, "").replace(/^[^:\n]{1,80}:\s*/u, ""));
}

function transcriptRows(track, lines) {
  const rows = new Map();
  let previousTime;
  for (const [index, line] of lines.entries()) {
    const time = readTimestamp(line);
    if (!time) {
      const id = track.kind === "chat" ? chatMarker(line) : null;
      if (id != null) rows.set(index, { id, line: index, body: line });
      continue;
    }
    if (time.clock === "time" && previousTime != null) {
      time.ms += Math.round((previousTime - time.ms) / dayMs) * dayMs;
    }
    if (time.clock === "time") previousTime = time.ms;
    const precedingLine = lines[index - 1]?.trimStart() ?? "";
    const command = track.kind === "terminal" && directorTerminalPrompt.exec(precedingLine);
    const previousMarker = track.kind === "terminal"
      ? directorSyncMarker(precedingLine.slice(command?.[0].length ?? 0)) : null;
    const body = time.body.trim();
    const id = track.kind === "terminal" ? directorSyncMarker(body.replace(directorTerminalPrompt, "")) : chatMarker(body);
    // Bash PS0 prints its timestamp directly after the entered command.
    // A shell function can also echo the same marker on that command's output line.
    if (((command || previousMarker != null) && !body) || (id != null && id === previousMarker)) {
      if (!rows.has(index - 1)) rows.set(index - 1, { ...time, id: previousMarker, line: index });
    } else if (id != null && rows.get(index - 2)?.id === id && rows.get(index - 2).line === index - 1) {
      continue;
    } else if (body) rows.set(index, { ...time, id, line: index });
  }
  return rows;
}

export function directorTranscriptSync(track, lines, keyboardMarkers) {
  if (!keyboardMarkers.size) return null;
  const rows = transcriptRows(track, lines);
  const matches = new Map();
  for (const [index, row] of rows) {
    if (row.id == null || keyboardMarkers.get(row.id) == null) continue;
    const entries = matches.get(row.id) ?? [];
    entries.push({ ...row, index, offset: keyboardMarkers.get(row.id) - row.ms });
    matches.set(row.id, entries);
  }
  const unique = [...matches.values()].filter((entries) => entries.length === 1).map(([entry]) => entry);
  const anchors = unique.filter(({ clock }) => clock)
    .sort((a, b) => a.precisionMs - b.precisionMs);
  const best = anchors[0];
  if (!unique.length) return null;
  if (best && anchors.some(({ clock, offset, precisionMs }) => clock !== best.clock ||
    Math.abs(offset - best.offset) > Math.max(precisionMs, best.precisionMs, 1000))) {
    return { conflict: true };
  }
  const timed = new Map();
  const lineAnchors = new Map(unique.filter(({ clock }) => !clock).map(({ index, id }) => [index, keyboardMarkers.get(id)]));
  let lastMs = -Infinity;
  for (const [index, row] of rows) {
    const recordingMs = row.clock && row.clock === best?.clock ? row.ms + best.offset : lineAnchors.get(index);
    if (recordingMs == null) continue;
    if (recordingMs < lastMs) return { conflict: true };
    lastMs = recordingMs;
    timed.set(index, { recordingMs,
      body: row.line === index ? row.body : lines[index], marker: row.id != null });
  }
  return { timed, markers: unique.map(({ id }) => directorSyncMarkerLabel(id)) };
}

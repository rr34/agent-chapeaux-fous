import { directorSyncMarker, directorTranscriptSync } from "../../src/director-transcript-sync.mjs";
import { readDirectorYouTubeChat } from "../../src/director-youtube-chat.mjs";
import { formatDirectorTime } from "./director-time";
import { speechWordText } from "./director-speech-time";
import type { TrackDetails } from "./components/DirectorMetadata";
import type { Snapshots } from "./components/DirectorScreenOcr";

export type TextEntry = { text: string; sourceUs: number | null; endUs?: number; context?: string; keyTimes?: number[];
  replay?: [time: number, index: number, remove: number, insert?: string][] };
export type TextReveal = { source: string; query: string; entry: number; from: number; page?: number;
  speechMatch?: number; revision?: number };
export type ScreenTextSource = { id: number; label: string; pages: number; savedOffsetMs: number; offsetMs: number | null };

export const trackTextUrl = (contentId: number, id: number, revision: number) =>
  `/api/content-items/${contentId}/metadata-tracks/${id}?revision=${revision}`;

export function typingTextAt({ text, keyTimes, replay }: TextEntry, position: number) {
  if (replay?.length) {
    if (position >= replay.at(-1)![0]) return text;
    let characters: string[] = [];
    for (const [time, index, remove, insert] of replay) {
      if (time > position) break;
      if (insert && insert.length > 2) {
        characters = characters.slice(0, index).concat(Array.from(insert), characters.slice(index + remove));
      } else characters.splice(index, remove, ...Array.from(insert ?? ""));
    }
    return characters.join("");
  }
  return keyTimes?.some((time) => time > position)
    ? Array.from(text).filter((_, index) => keyTimes[index] <= position).join("") : text;
}

export function trackTextEntries(track: TrackDetails, keyboardTime?: (time: number) => number,
  alignedKeyboard?: TrackDetails | null, youtubeTiming = true): TextEntry[] {
  if (track.kind === "keyboard") return (track.data.textEntries ?? []).map(({ startUs, endUs, text, window, keyTimes, replay }) => ({
    sourceUs: keyboardTime?.(startUs) ?? null, text, context: window?.title || window?.app || undefined,
    endUs: keyboardTime?.(endUs),
    keyTimes: keyboardTime && keyTimes?.map(keyboardTime),
    replay: keyboardTime && replay?.map(([time, index, remove, insert]) => [keyboardTime(time), index, remove, insert]),
  }));
  if (track.kind === "speech") return (track.data.segments ?? []).map((segment) => ({
    sourceUs: null,
    context: `Audio time ${formatDirectorTime(segment.startMs)}`,
    text: segment.words.length ? segment.words.map((_, index) => speechWordText(segment, index)).join("") : segment.text,
  }));

  const text = track.data.text ?? track.originalText ?? "";
  if (!text.trim()) return [];
  const youtube = track.kind === "chat" ? readDirectorYouTubeChat(text) : null;
  if (youtube) return youtube.map(({ text, sender, recordingMs }) => ({
    text, context: sender, sourceUs: youtubeTiming ? recordingMs * 1000 : null,
  }));

  const lines = text.split(/\r?\n/u);
  const markers = new Map<string, number | null>();
  if (keyboardTime && alignedKeyboard) {
    for (const { text, endUs, boundary } of alignedKeyboard.data.textEntries ?? []) {
      if (boundary !== "enter") continue;
      const id = directorSyncMarker(text);
      if (id != null) markers.set(id, markers.has(id) ? null : Math.round(keyboardTime(endUs) / 1000));
    }
  }
  const timed = directorTranscriptSync(track, lines, markers)?.timed;
  return lines.flatMap((text, index) => {
    const source = timed?.get(index);
    return text.trim() ? [{ text, sourceUs: source ? source.recordingMs * 1000 : null }] : [];
  });
}

export function screenTextEntries({ snapshots }: Snapshots, { offsetMs, savedOffsetMs }:
  Pick<ScreenTextSource, "offsetMs" | "savedOffsetMs">): TextEntry[] {
  return snapshots.map(({ sourceMs, lines }) => ({
    sourceUs: offsetMs == null ? null : (sourceMs + offsetMs - savedOffsetMs) * 1000,
    context: offsetMs == null ? `Screen video time ${formatDirectorTime(sourceMs - savedOffsetMs)}` : undefined,
    text: lines.map(({ text }) => text).join("\n"),
  }));
}

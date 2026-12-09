import { useEffect, useRef, useState, useId, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { keyboardClock, type Anchor } from "../../../src/director-keyboard-clock.mjs";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, trackKinds, type DirectorTrack } from "./DirectorMetadata";
import type { VideoActivity } from "./DirectorExtraction";
import { DirectorSpeechTranscript } from "./DirectorSpeechTranscript";
import { analyzers, DirectorShort, useDirectorAudioAnalysisJobs, type ShortRange } from "./DirectorShort";
import { useDirectorHarmonyJobs } from "./DirectorHarmony";
import type { useDirectorScreenOcrJobs } from "./DirectorScreenOcr";

type KeyboardAlignment = { trackId: number; recordingFileId: number; trackRevision?: number; first: Anchor; last: Anchor; intermediate?: Anchor[] };
type SyncPointInput = { id: string; keyboard: string; recording: string };
type Evidence = { trackId: number; trackRevision?: number; kind: string; method: "matched" | "inferred"; sourceUs: number; screenOffsetMs?: number };
type Placement = { line: number; endLine: number; excerpt?: string; sourceUs: number | null; evidence: Evidence | null; reviewed: boolean };
type Transcript = { trackId: number; revision: number; placements: Placement[] };
export type CleanupState = {
  keyboard?: KeyboardAlignment;
  cleanup?: { version: 1; recordingFileId: number; durationUs: number; transcripts: Transcript[] };
};
export type TimelineFile = {
  fileId: number; title?: string | null; filename: string | null; sourceOffsetMs: number | null; durationMs: number | null;
  role: string; mediaKind: string; screenCrop?: boolean; uploadedVideo?: boolean;
  sourceVideoFileId?: number;
};
type Range = [number, number];
const sourceMethods = {
  upload: { label: "Upload", icon: "M8 10V2.5m-3 3 3-3 3 3M3 10v3h10v-3" },
  generate: { label: "Generate", icon: "M7.5 2.5 8.8 6.2l3.7 1.3-3.7 1.3-1.3 3.7-1.3-3.7-3.7-1.3 3.7-1.3 1.3-3.7ZM12.5 1.5v3m-1.5-1.5h3" },
  either: { label: "Upload or Generate", icon: "M5 10V4m-2 2 2-2 2 2M2 10v3h6v-3m3.5-8 1 2.5L15 5.5l-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1 1-2.5Z" },
};
type SourceMethod = keyof typeof sourceMethods;
export type SourceUploadKind = "recording" | "face" | "screen" | "audio" | "keyboard" | "chat" | "terminal" | "text";
export type SourceLaneActions = {
  fileId?: number; trackId?: number; uploadKind?: SourceUploadKind; downloadHref?: string; label: string;
};
export type TimelineSources = {
  controls: ReactNode;
  onUpload: (kind: SourceUploadKind) => void;
  actions: (lane: SourceLaneActions) => ReactNode;
};
type Lane = SourceLaneActions & {
  key: string; detail?: string; ranges: Range[]; coverage?: Range;
  method: SourceMethod; present: boolean; children?: Lane[];
};
type LaneGroup = {
  title: string; lanes: Lane[];
};
const laneLabels = {
  main: "Main source video",
  face: "Face video",
  screen: "Screen capture video",
  previousRecording: "Previous source video",
  extractedAudio: "Extracted audio",
  sourceAudio: "Source audio",
  ...trackKinds,
  videoActivity: "Video activity",
  ffmpeg: `${analyzers.ffmpeg} audio analysis`,
  scipy: `${analyzers.scipy} audio analysis`,
  librosa: `${analyzers.librosa} audio analysis`,
  analyserNode: `${analyzers.analyserNode} audio analysis`,
  harmony: "Music harmony analysis",
};
type LaneKind = keyof typeof laneLabels;
const sourceUploads: Partial<Record<LaneKind, SourceUploadKind>> = {
  main: "recording", previousRecording: "recording", face: "face", screen: "screen", sourceAudio: "audio",
  keyboard: "keyboard", chat: "chat", terminal: "terminal", text: "text",
};

function sourceMethod(kind: LaneKind | undefined): SourceMethod {
  if (kind === "face" || kind === "screen") return "either";
  return !kind || sourceUploads[kind] ? "upload" : "generate";
}

function SourceStatus({ method, present, source, onUpload }: Pick<Lane, "method" | "present"> & { source: string; onUpload?: () => void }) {
  const label = `${sourceMethods[method].label} · ${present ? "Present" : "Missing"}`;
  const icon = <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d={sourceMethods[method].icon} />
  </svg>;
  if (onUpload) return <button type="button" className="director-source-status" data-present={false}
    aria-label={`Upload ${source.toLowerCase()}`} title={`Upload ${source.toLowerCase()}`} onClick={onUpload}>{icon}</button>;
  return <span className="director-source-status" data-present={present} role="img" aria-label={label} title={label}>
    {icon}
    {present && <span className="director-source-status-check" aria-hidden="true">✓</span>}
  </span>;
}

function mediaCoverage(file: TimelineFile | undefined): Range | undefined {
  if (file?.sourceOffsetMs == null || !file.durationMs) return undefined;
  return [file.sourceOffsetMs * 1000, (file.sourceOffsetMs + file.durationMs) * 1000];
}
type Activity = {
  id: number; revision: number; ranges: Range[]; startUs: number | null; endUs: number | null; lastUs: number | null;
  recording: { fileId: number; audioStartMs: number } | null;
};
type TrackView = {
  activity: Activity; blocks: Pick<Placement, "line" | "endLine" | "excerpt">[];
};
type TapMatch = Anchor & { score: number };
type ScreenMatch = Anchor & { excerpt: string };
export type SyncJob = {
  id: number; status: string; error: string | null; trackId: number; trackRevision: number; sourceFileId: number;
  sourceDurationMs: number | null; matches: { first: TapMatch[]; last: TapMatch[]; checks?: TapMatch[] } | null;
};
export const syncUrl = "/api/director/keyboard-sync";
export const pendingStatus = new Set(["queued", "preparing", "rendering"]);
export type KeyboardSyncJobs = ReturnType<typeof useApi<{ configured: boolean; jobs: SyncJob[] }>>;
const usPerSecond = 1_000_000;
const anchorLabels = ["First tap in capture", "First tap in recording", "Last tap in capture", "Last tap in recording"];
const seconds = (value: number) => `${(value / usPerSecond).toFixed(3)} s`;
const failureMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

function anchorInputs(alignment?: KeyboardAlignment) {
  return alignment
    ? [alignment.first.keyboardUs, alignment.first.sourceUs, alignment.last.keyboardUs, alignment.last.sourceUs].map((time) => String(time / usPerSecond))
    : ["", "", "", ""];
}

function intermediateInputs(alignment?: KeyboardAlignment): SyncPointInput[] {
  return (alignment?.intermediate ?? []).map(({ keyboardUs, sourceUs }, index) => ({
    id: String(index), keyboard: String(keyboardUs / usPerSecond), recording: String(sourceUs / usPerSecond),
  }));
}

function sameSyncPoint(left: Anchor, right: Anchor) {
  return left.keyboardUs === right.keyboardUs && left.sourceUs === right.sourceUs;
}

export function DirectorCleanup({ contentId, recordingId, files, tracks, saved, syncEnabled, jobList, screenOcrJobs, videoActivity, timelineHost, shortHost, sources, extraction, gpu, review, keyboardId, onKeyboardChange, busy, onSave, onReload, onTracksSaved, onTrackDeleted, deletedTrackId, detachedTrackIds }: {
  contentId: number; recordingId: number | null; files: TimelineFile[]; tracks: DirectorTrack[]; saved?: CleanupState;
  syncEnabled: boolean; jobList: KeyboardSyncJobs; keyboardId: number | null;
  videoActivity: VideoActivity[];
  timelineHost: HTMLElement | null; shortHost: HTMLDivElement | null;
  sources: TimelineSources; extraction: ReactNode; gpu: ReactNode; review: ReactNode; screenOcrJobs: ReturnType<typeof useDirectorScreenOcrJobs>;
  detachedTrackIds: number[];
  onKeyboardChange: (value: number | null) => void; busy: boolean; onSave: (values: CleanupState, scope: "keyboard" | "cleanup") => Promise<void>; onReload: () => void; onTracksSaved: () => Promise<void>; onTrackDeleted: (id: number) => Promise<void>; deletedTrackId: number | null;
}) {
  const alignment = saved?.keyboard?.recordingFileId === recordingId ? saved?.keyboard : undefined;
  const keyboardTracks = tracks.filter((track) => track.kind === "keyboard");
  const transcriptTracks = tracks.filter((track) => track.kind === "chat" || track.kind === "terminal");
  const keyboard = keyboardTracks.find((track) => track.id === keyboardId);
  const selectedAlignment = alignment?.trackId === keyboardId ? alignment : undefined;
  const previousKeyboardId = useRef(keyboardId);
  const [anchors, setAnchors] = useState(() => anchorInputs(selectedAlignment));
  const [intermediate, setIntermediate] = useState(() => intermediateInputs(selectedAlignment));
  const [detectedDuration, setDetectedDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [skipSeconds, setSkipSeconds] = useState("5");
  const [shortRange, setShortRange] = useState<ShortRange>([null, null]);
  const [minimumStillSeconds, setMinimumStillSeconds] = useState("60");
  const [stillLimit, setStillLimit] = useState(20);
  const video = useRef<HTMLVideoElement>(null);
  const pendingSeek = useRef<number | null>(null);
  const previewEnd = useRef<number | null>(null);
  const [activities, setActivities] = useState<Record<number, Activity>>({});
  const [activityFailure, setActivityFailure] = useState("");
  const [transcriptId, setTranscriptId] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, Transcript>>({});
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const [matching, setMatching] = useState(false);
  const [syncFailure, setSyncFailure] = useState("");
  const [screenMatchRequest, setScreenMatchRequest] = useState<{ keyboardId: number; url: string } | null>(null);
  const base = `/api/content-items/${contentId}/director-cleanup`;
  const latest = jobList.data?.jobs.find((job) => job.sourceFileId === recordingId && job.trackId === keyboardId
    && job.trackRevision === keyboard?.revision);
  const firstTap = latest?.matches?.first.length === 1 ? latest.matches.first[0] : null;
  const lastTap = latest?.matches?.last.length === 1 ? latest.matches.last[0] : null;
  const pending = jobList.data?.jobs.find((job) => pendingStatus.has(job.status));
  const pendingId = pending?.id;
  const updateJobs = jobList.setData;
  const transcript = transcriptTracks.find(({ id }) => id === transcriptId);
  const transcriptRevision = transcript?.revision;
  const view = useApi<TrackView>(transcript ? `${base}/${transcript.id}?revision=${transcriptRevision}` : null);
  const active = files.find((file) => file.fileId === recordingId);

  const duration = (active?.durationMs ?? (detectedDuration || latest?.sourceDurationMs || 0)) * 1000;
  const screenClockKey = JSON.stringify(files.filter(({ screenCrop }) => screenCrop)
    .map(({ fileId, sourceOffsetMs }) => [fileId, sourceOffsetMs]).sort(([left], [right]) => (left ?? 0) - (right ?? 0)));
  const screenMatches = useApi<{ matches: ScreenMatch[] }>(screenMatchRequest?.keyboardId === keyboardId ? screenMatchRequest?.url ?? null : null);
  const hasScreenEvidence = screenOcrJobs.data?.jobs.some((job) => job.status === "complete" && (job.result?.snapshots ?? 0) > 0
    && files.some((file) => file.fileId === job.screenFileId && file.sourceOffsetMs != null));
  const analysisList = useDirectorAudioAnalysisJobs(contentId, Boolean(recordingId));
  const harmonyList = useDirectorHarmonyJobs(contentId, Boolean(recordingId));
  const skipUs = Math.round(Number(skipSeconds) * usPerSecond);
  const canSkip = Number.isSafeInteger(skipUs) && skipUs > 0;
  const savedTranscripts: Transcript[] = saved?.cleanup && saved.cleanup.recordingFileId === recordingId ? saved.cleanup.transcripts : [];
  const stored = savedTranscripts.find(({ trackId, revision }) => trackId === transcriptId && revision === transcriptRevision);
  const draft = drafts[transcriptId]?.revision === transcriptRevision ? drafts[transcriptId] : stored;
  const activityKey = tracks.filter(({ kind }) => kind === "speech" || kind === "keyboard")
    .map(({ id, revision }) => `${id}:${revision}`).join(",");
  const [firstKeyboard, firstSource, lastKeyboard, lastSource] = anchors.map((time) => Math.round(Number(time) * usPerSecond));
  const intermediatePoints = intermediate.map(({ keyboard, recording }) => ({
    keyboardUs: keyboard.trim() ? Math.round(Number(keyboard) * usPerSecond) : NaN,
    sourceUs: recording.trim() ? Math.round(Number(recording) * usPerSecond) : NaN,
  })).sort((a, b) => a.keyboardUs - b.keyboardUs);
  const orderedIntermediate = intermediatePoints.every(({ keyboardUs, sourceUs }, index) =>
    Number.isSafeInteger(keyboardUs) && Number.isSafeInteger(sourceUs)
    && keyboardUs > (intermediatePoints[index - 1]?.keyboardUs ?? firstKeyboard) && keyboardUs < lastKeyboard
    && sourceUs > (intermediatePoints[index - 1]?.sourceUs ?? firstSource) && sourceUs < lastSource);
  const validAnchors = Boolean(keyboard && recordingId && anchors.every((time) => time.trim())
    && [firstKeyboard, firstSource, lastKeyboard, lastSource].every((time) => Number.isSafeInteger(time) && time >= 0)
    && lastKeyboard > firstKeyboard && lastSource > firstSource && (!duration || lastSource <= duration));
  const draftAlignment: KeyboardAlignment | undefined = validAnchors && orderedIntermediate && keyboard && recordingId ? {
    trackId: keyboard.id, trackRevision: keyboard.timingRevision ?? keyboard.revision, recordingFileId: recordingId,
    first: { keyboardUs: firstKeyboard, sourceUs: firstSource }, last: { keyboardUs: lastKeyboard, sourceUs: lastSource },
    ...(intermediatePoints.length > 0 && { intermediate: intermediatePoints }),
  } : undefined;
  const currentAlignment = alignment && (alignment.trackRevision == null
    || keyboardTracks.some((track) => track.id === alignment.trackId && (track.timingRevision ?? track.revision) === alignment.trackRevision)) ? alignment : undefined;
  const draftClock = draftAlignment && keyboardClock(draftAlignment);
  const savedClock = currentAlignment && keyboardClock(currentAlignment);
  const savedIntermediate = currentAlignment?.intermediate ?? [];
  const alignmentSaved = Boolean(draftAlignment && currentAlignment?.trackId === draftAlignment.trackId
    && sameSyncPoint(currentAlignment.first, draftAlignment.first) && sameSyncPoint(currentAlignment.last, draftAlignment.last)
    && intermediatePoints.length === savedIntermediate.length
    && intermediatePoints.every((point, index) => sameSyncPoint(point, savedIntermediate[index])));
  const keyboardActivity = keyboardId == null ? undefined : activities[keyboardId];
  const captureStart = draftClock && keyboardActivity?.startUs != null ? draftClock.at(keyboardActivity.startUs) : null;
  const captureEnd = draftClock && keyboardActivity?.endUs != null ? draftClock.at(keyboardActivity.endUs) : null;
  const drift = draftClock ? (draftClock.rate - 1) * 1e6 : null;

  useEffect(() => {
    if (keyboardTracks.some(({ id }) => id === keyboardId)) return;
    const next = keyboardTracks.find(({ id }) => id === alignment?.trackId)?.id ?? keyboardTracks[0]?.id ?? null;
    if (next !== keyboardId) onKeyboardChange(next);
  }, [alignment, keyboardId, keyboardTracks, onKeyboardChange]);

  useEffect(() => {
    if (keyboardId === previousKeyboardId.current) return;
    previousKeyboardId.current = keyboardId;
    setAnchors(anchorInputs(selectedAlignment));
    setIntermediate(intermediateInputs(selectedAlignment));
    setSyncFailure("");
  }, [keyboardId, selectedAlignment]);

  useEffect(() => {
    if (deletedTrackId == null && !detachedTrackIds.length) return;
    const removed = new Set([deletedTrackId, ...detachedTrackIds]);
    setTranscriptId((selected) => removed.has(selected) ? 0 : selected);
    setDrafts((current) => Object.fromEntries(Object.values(current)
      .filter(({ trackId }) => !removed.has(trackId))
      .map((track) => [track.trackId, { ...track, placements: track.placements.map((entry) =>
        entry.evidence && removed.has(entry.evidence.trackId) ? { ...entry, evidence: null, sourceUs: entry.reviewed ? entry.sourceUs : null } : entry,
      ) }])));
  }, [deletedTrackId, detachedTrackIds]);
  useEffect(() => {
    setScreenMatchRequest(null);
    setDrafts((current) => Object.fromEntries(Object.values(current).map((track) => [track.trackId, {
      ...track, placements: track.placements.map((entry) => entry.evidence?.kind === "screen"
        ? { ...entry, evidence: null, sourceUs: entry.reviewed ? entry.sourceUs : null } : entry),
    }])));
  }, [screenClockKey]);
  useEffect(() => {
    if (!activityKey) return;
    const controller = new AbortController();
    // Limit simultaneous track reads while keeping each track's independent clock.
    const load = async () => {
      const ids = activityKey.split(",").map((entry) => entry.split(":")[0]);
      for (let index = 0; index < ids.length && !controller.signal.aborted; index += 6) {
        const batch = await Promise.allSettled(ids.slice(index, index + 6).map((id) =>
          api<TrackView>(`${base}/${id}`, { signal: controller.signal })));
        if (controller.signal.aborted) return;
        setActivities((previous) => ({ ...previous, ...Object.fromEntries(batch.flatMap((result) =>
          result.status === "fulfilled" ? [[result.value.activity.id, result.value.activity]] : [])) }));
        if (batch.some((result) => result.status === "rejected")) setActivityFailure("Some track activity could not be loaded.");
      }
    };
    setActivityFailure("");
    void load();
    return () => controller.abort();
  }, [activityKey, base]);

  useEffect(() => {
    if (!pendingId) return;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const { job } = await api<{ job: SyncJob }>(`${syncUrl}/${pendingId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setSyncFailure("");
        updateJobs((data) => data && { ...data, jobs: data.jobs.map((old) => old.id === job.id ? job : old) });
        if (!pendingStatus.has(job.status)) return;
      } catch (error) {
        if (controller.signal.aborted) return;
        setSyncFailure(failureMessage(error));
      }
      timer = window.setTimeout(() => void poll(), 6000);
    };
    timer = window.setTimeout(() => void poll(), 2500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pendingId, updateJobs]);

  function seek(us: number) {
    if (!video.current) return;
    previewEnd.current = null;
    const time = Math.max(0, duration > 0 ? Math.min(duration, us) : us) / usPerSecond;
    if (video.current.readyState > 0) video.current.currentTime = time;
    else { pendingSeek.current = time; video.current.load(); }
    setPosition(time * usPerSecond);
  }

  function skip(direction: -1 | 1) {
    const player = video.current;
    if (!player || !canSkip) return;
    const currentUs = Math.round((pendingSeek.current ?? player.currentTime) * usPerSecond);
    seek(currentUs + direction * skipUs);
  }

  function seekForReview(us: number) {
    seek(us);
    const player = video.current;
    if (player) {
      const rect = player.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) player.scrollIntoView({ block: "center" });
    }
  }

  async function playShort(start: number, end: number) {
    const player = video.current;
    if (!player) throw new Error("The original recording is unavailable.");
    seekForReview(start);
    previewEnd.current = end;
    try { await player.play(); }
    catch (error) { previewEnd.current = null; throw error; }
  }

  function addIntermediate(match?: Anchor) {
    const point = {
      id: crypto.randomUUID(),
      keyboard: match ? String(match.keyboardUs / usPerSecond) : "",
      recording: match ? String(match.sourceUs / usPerSecond) : "",
    };
    setIntermediate((values) => values.length < 32 ? [...values, point] : values);
  }

  function draftFor(blocks: TrackView["blocks"], previous = draft): Placement[] {
    return blocks.map((entry) => ({
      ...entry, sourceUs: null, evidence: null, reviewed: false,
      ...previous?.placements.find(({ line }) => line === entry.line),
    }));
  }

  const placements = view.data?.activity.id === transcriptId && view.data.activity.revision === transcriptRevision
    ? draftFor(view.data.blocks) : [];

  async function suggest(ai: boolean) {
    if (!transcript || !duration || matching) return;
    setFailure("");
    setMessage("");
    setMatching(true);
    try {
      const fixed = placements.filter(({ reviewed, sourceUs }) => sourceUs != null && (reviewed || ai));
      const result = await api<{ revision: number; placements: Placement[] }>(`${base}/${transcript.id}`, {
        method: "POST", body: JSON.stringify({ ai, durationMs: Math.round(duration / 1000), revision: transcript.revision,
          fixed: fixed.map(({ line, sourceUs }) => ({ line, sourceUs })) }),
      });
      if (result.revision !== transcript.revision) throw new Error("The source text changed. Reload the track before matching.");
      const revised = result.placements.map((entry) => {
        const prior = fixed.find(({ line }) => line === entry.line);
        return prior ? { ...entry, ...prior } : entry;
      });
      let floor = 0;
      for (const [index, entry] of revised.entries()) {
        const ceiling = revised.slice(index + 1).find(({ reviewed }) => reviewed)?.sourceUs ?? duration;
        if (entry.sourceUs == null) continue;
        if (!entry.reviewed && (entry.sourceUs < floor || entry.sourceUs > ceiling)) {
          entry.sourceUs = null;
          entry.evidence = null;
        } else floor = entry.sourceUs;
      }
      setDrafts((current) => ({ ...current, [transcript.id]: { trackId: transcript.id, revision: result.revision, placements: revised } }));
      setMessage(`${revised.filter((entry) => entry.sourceUs != null).length} of ${revised.length} blocks placed. Review the suggested times before saving.`);
    } catch (error) { setFailure(failureMessage(error)); }
    finally { setMatching(false); }
  }

  function editPlacement(line: number, changes: Partial<Placement>) {
    if (!transcript) return;
    const updated = placements.map((entry) => entry.line === line ? { ...entry, ...changes } : entry);
    setDrafts((current) => ({ ...current, [transcript.id]: { trackId: transcript.id, revision: transcript.revision, placements: updated } }));
  }

  async function save(keyboardOnly: boolean) {
    if (!duration || !recordingId || busy) return;
    setFailure("");
    setMessage("");
    const current = Object.fromEntries(transcriptTracks.map(({ id, revision }) => [id, revision]));
    try {
      if (keyboardOnly) {
        await onSave({ keyboard: draftAlignment }, "keyboard");
        setMessage("Keyboard alignment saved.");
        return;
      }
      const transcripts = Object.values(shownTranscripts).filter(({ trackId, revision }) => current[trackId] === revision).map((track) => ({
        ...track, placements: track.placements.map(({ line, endLine, sourceUs, evidence, reviewed }) =>
          ({ line, endLine, sourceUs, evidence, reviewed })),
      }));
      await onSave({ cleanup: { version: 1, recordingFileId: recordingId, durationUs: duration, transcripts } }, "cleanup");
      setDrafts({});
      setMessage("Cleanup timeline saved.");
    } catch (error) { setFailure(failureMessage(error)); }
  }

  const lanesByKind = new Map<LaneKind, Lane[]>();
  const otherLanes: Lane[] = [];
  function addLane(kind: LaneKind | undefined, row: Omit<Lane, "method" | "present">, method = sourceMethod(kind)) {
    const lane = { ...row, method, present: true };
    if (!kind) { otherLanes.push(lane); return; }
    const existing = lanesByKind.get(kind);
    if (existing) existing.push(lane);
    else lanesByKind.set(kind, [lane]);
  }
  for (const file of files) {
    const main = file.fileId === recordingId;
    let kind: LaneKind | undefined;
    if (file.role === "face_crop") kind = file.screenCrop ? "screen" : "face";
    else if (main) kind = "main";
    else if (["recording", "primary"].includes(file.role) && file.mediaKind === "video") kind = "previousRecording";
    else if (file.mediaKind === "audio") kind = file.role === "extracted_audio" ? "extractedAudio" : "sourceAudio";
    const range = main && duration > 0 ? [0, duration] as Range : mediaCoverage(file);
    const name = file.title || file.filename || `File #${file.fileId}`;
    const timing = main || file.sourceOffsetMs != null ? "Duration unknown" : "Awaiting alignment";
    const method = kind === "face" || kind === "screen" ? file.uploadedVideo ? "upload" : "generate"
      : file.role === "export" && !kind ? "generate" : sourceMethod(kind);
    addLane(kind, { key: `file:${file.fileId}`, label: kind ? laneLabels[kind] : name,
      fileId: file.fileId, uploadKind: kind ? sourceUploads[kind] : file.role === "keyboard_capture" ? "keyboard" : undefined,
      detail: [kind && name, main && "Master clock", !range && timing].filter(Boolean).join(" · "), ranges: range ? [range] : [] }, method);
  }
  if (recordingId && !active) addLane("main", { key: `file:${recordingId}`, label: laneLabels.main, fileId: recordingId, detail: "Master clock",
    ranges: duration > 0 ? [[0, duration]] : [] });
  const scans = files.flatMap((file) => {
    const scan = videoActivity.find(({ sourceFileId }) => file.fileId === sourceFileId);
    if (!scan) return [];
    const offset = file.sourceOffsetMs == null ? null : file.sourceOffsetMs * 1000;
    const stillRanges = scan.stillRangesMs
      .filter(([start, end]) => end - start >= Math.max(5, Number(minimumStillSeconds) || 60) * 1000)
      .map(([start, end]): Range => [start * 1000, end * 1000]);
    addLane("videoActivity", { key: `video-activity:${file.fileId}`, label: laneLabels.videoActivity, fileId: file.fileId,
      detail: offset == null ? "Awaiting video alignment" : scan.crop ? "Little change in crop" : "Little change in full frame",
      ranges: offset == null ? [] : stillRanges.map(([start, end]) => [start + offset, end + offset]),
      coverage: offset == null ? undefined : [scan.coverageMs[0] * 1000 + offset, scan.coverageMs[1] * 1000 + offset] });
    return [{ file, scan, stillRanges, offset }];
  });
  for (const job of screenOcrJobs.data?.jobs ?? []) {
    if (job.status !== "complete" || !job.result) continue;
    const screen = files.find(({ fileId }) => fileId === job.screenFileId);
    if (!screen) continue;
    addLane("screen_ocr", { key: `ocr:${job.id}`, label: laneLabels.screen_ocr, fileId: screen.fileId,
      downloadHref: `/api/director/screen-ocr/${job.id}/download`,
      detail: `${job.result.snapshots} snapshots · Alignment evidence${screen.sourceOffsetMs == null ? " · Awaiting video alignment" : ""}`,
      ranges: [], coverage: mediaCoverage(screen) });
  }
  for (const job of analysisList.data?.jobs ?? []) {
    if (job.status !== "complete" || !job.artifacts || job.audioFileId == null) continue;
    for (const tool of Object.keys(analyzers) as (keyof typeof analyzers)[]) {
      if (!job.artifacts[tool]) continue;
      addLane(tool, { key: `analysis:${job.id}:${tool}`, label: laneLabels[tool], detail: `Job #${job.id}`,
        downloadHref: job.storedAsMetadata ? `/api/director/audio-analysis/${job.id}/download/${tool}`
          : job.artifacts[tool].fileId ? `/api/files/${job.artifacts[tool].fileId}/download` : undefined,
        fileId: job.audioFileId, ranges: [], coverage: mediaCoverage(files.find(({ fileId }) => fileId === job.audioFileId)) });
    }
  }
  const harmonyAudioFileId = (analysisList.data?.jobs.find((job) => job.sourceFileId === recordingId && job.status === "complete")?.audioFileId
    ?? files.find((file) => file.role === "extracted_audio" && file.sourceVideoFileId === recordingId)?.fileId);
  for (const job of harmonyList.data?.jobs ?? []) {
    if (job.sourceFileId !== recordingId || job.status !== "complete" || !job.measurements) continue;
    addLane("harmony", { key: `harmony:${job.id}`, label: laneLabels.harmony, detail: `Job #${job.id}`,
      downloadHref: `/api/director/harmony/${job.id}/download`,
      fileId: harmonyAudioFileId, ranges: [], coverage: [job.startMs * 1000, job.endMs * 1000] });
  }
  const shownTranscripts: Record<number, Transcript> = { ...Object.fromEntries(savedTranscripts.map((track) => [track.trackId, track])), ...drafts };
  const speechTracks: { track: DirectorTrack; offsetMs: number }[] = [];
  for (const track of tracks) {
    if (track.kind === "screen_ocr" || track.kind === "audio_analysis") continue;
    const storedActivity = activities[track.id];
    const activity = storedActivity?.revision === track.revision ? storedActivity : undefined;
    const placements = shownTranscripts[track.id];
    let offset: ((time: number) => number) | null = null;
    let ranges: Range[] = [];
    let coverage: Range | undefined;
    if (track.kind === "keyboard") {
      if (draftAlignment?.trackId === track.id && draftClock) offset = draftClock.at;
      else if (currentAlignment?.trackId === track.id && savedClock) offset = savedClock.at;
    }
    const audio = files.find((file) => file.fileId === track.fileId);
    const provenance = storedActivity?.recording;
    const audioOffset = provenance
      ? (provenance.fileId === recordingId ? provenance.audioStartMs : audio?.sourceOffsetMs)
      : audio?.sourceOffsetMs;
    if (track.kind === "speech" && audioOffset != null) {
      offset = (time) => time + audioOffset * 1000;
      speechTracks.push({ track, offsetMs: audioOffset });
    }
    if (offset && activity) {
      const align = offset;
      ranges = activity.ranges.map(([start, end]) => [align(start), align(end)]);
      if (activity.startUs != null && activity.endUs != null) coverage = [align(activity.startUs), align(activity.endUs)];
    }
    if (placements?.revision === track.revision) {
      ranges = placements.placements.flatMap(({ sourceUs }) => sourceUs == null ? [] : [[sourceUs, sourceUs] as Range]);
    }
    const timing = track.kind === "text" ? "Untimed text"
      : track.kind === "chat" || track.kind === "terminal" ? "Awaiting placement" : "Awaiting alignment";
    const detail = [track.label !== laneLabels[track.kind] && track.label, `#${track.id}`,
      !offset && ranges.length === 0 && timing].filter(Boolean).join(" · ");
    addLane(track.kind, { key: `track:${track.id}`, label: laneLabels[track.kind], detail, ranges, coverage,
      trackId: track.id, uploadKind: sourceUploads[track.kind], fileId: track.fileId ?? undefined });
  }
  function missingLane(kind: LaneKind, owner?: string): Lane {
    return { key: owner ? `${owner}:${kind}` : kind, label: laneLabels[kind], detail: "No source yet",
      ranges: [], method: sourceMethod(kind), present: false, uploadKind: sourceUploads[kind] };
  }
  function sourceLanes(...kinds: LaneKind[]) {
    return kinds.flatMap((kind) => lanesByKind.get(kind) ?? [missingLane(kind)]);
  }
  function childLanes(parent: Lane, kinds: LaneKind[], includeOrphans = false) {
    return kinds.flatMap((kind) => {
      const matches = lanesByKind.get(kind)?.filter((lane) => lane.fileId != null && lane.fileId === parent.fileId
        || includeOrphans && !files.some(({ fileId }) => fileId === lane.fileId));
      return matches?.length ? matches : kind === "audio_analysis" ? [] : [missingLane(kind, parent.key)];
    });
  }
  const extractedAudio = sourceLanes("extractedAudio");
  if (!harmonyAudioFileId && lanesByKind.has("harmony") && extractedAudio[0].present) {
    extractedAudio.unshift({ ...missingLane("extractedAudio", "master"), detail: "Master clock audio" });
  }
  const laneGroups: LaneGroup[] = [
    {
      title: "Video sources",
      lanes: [...sourceLanes("main", "face", "screen"), ...(lanesByKind.get("previousRecording") ?? [])].map((lane) => ({
        ...lane, children: childLanes(lane, lane.label === laneLabels.screen ? ["videoActivity", "screen_ocr"] : ["videoActivity"]),
      })),
    },
    {
      title: "Audio sources",
      lanes: [...extractedAudio.map((lane, index) => ({
        ...lane, children: childLanes(lane, ["speech", "ffmpeg", "scipy", "librosa", "analyserNode", "harmony", "audio_analysis"], index === 0),
      })), ...sourceLanes("sourceAudio").map((lane) => ({
        ...lane, children: childLanes(lane, ["speech"]),
      }))],
    },
    { title: "Other sources", lanes: [...sourceLanes("keyboard", "chat", "terminal", "text"), ...otherLanes] },
  ];

  return <>
    {timelineHost && createPortal(<div className="director-recording">
      {recordingId ? <>
        <video ref={video} controls preload="metadata" aria-label="Main source video" src={`/api/files/${recordingId}/preview`}
          onLoadedMetadata={(event) => {
            const player = event.currentTarget;
            if (Number.isFinite(player.duration)) setDetectedDuration(Math.round(player.duration * 1000));
            if (pendingSeek.current != null) {
              player.currentTime = Number.isFinite(player.duration) ? Math.min(player.duration, pendingSeek.current) : pendingSeek.current;
              pendingSeek.current = null;
            }
          }} onTimeUpdate={(event) => {
            const player = event.currentTarget;
            const time = Math.round(player.currentTime * usPerSecond);
            if (previewEnd.current != null && time >= previewEnd.current) {
              const end = previewEnd.current;
              player.pause();
              seek(end);
            } else setPosition(time);
          }} />
        <div className="director-timeline-tools">
          <button className="button button--quiet" type="button" onClick={() => seek(0)}>
            Go to start
          </button>
          <button className="button button--quiet" type="button" disabled={!canSkip} onClick={() => skip(-1)}>
            Back{canSkip ? ` ${Number(skipSeconds)} s` : ""}
          </button>
          <button className="button button--quiet" type="button" disabled={!canSkip} onClick={() => skip(1)}>
            Forward{canSkip ? ` ${Number(skipSeconds)} s` : ""}
          </button>
          <label>Skip interval (seconds)
            <input type="number" min="0.000001" step="any" value={skipSeconds}
              onChange={(event) => setSkipSeconds(event.target.value)} />
          </label>
        </div>
      </> : <p className="object-editor-note">Attach a video source to establish the recording clock.</p>}
      <Timeline duration={duration} position={position} groups={laneGroups} sources={sources} seek={seek}
        shortRange={shortRange} setShortRange={setShortRange} />
    </div>, timelineHost)}
    <section className="director-workflow-stage" aria-labelledby="director-extract-stage">
      <h2 id="director-extract-stage">2. CPU extraction and keyboard sync</h2>
      {extraction}
    {(keyboardTracks.length > 0 || syncEnabled) && <DirectorRow title="Keyboard synchronization">
      {!syncEnabled && <label>Keyboard capture<select value={keyboardId || ""} onChange={(event) => onKeyboardChange(Number(event.target.value) || null)}>
        <option value="">Choose a keyboard capture</option>
        {keyboardTracks.map((track) => <option key={track.id} value={track.id}>{track.label}</option>)}
      </select></label>}
      {syncEnabled && keyboard && <p>{keyboard.label}</p>}
      {!keyboardTracks.length && <p className="object-editor-note">Import a keyboard capture under Text sources or extract an attached keyboard log above.</p>}
      {keyboard && !recordingId && <p className="object-editor-note">Attach a video under Video sources to align this capture.</p>}
      {keyboard && hasScreenEvidence && duration > 0 && <details className="director-screen-sync">
        <summary>Screen text fallback</summary>
        <button className="button button--quiet" type="button" disabled={screenMatches.loading} onClick={() => {
          const url = `${base}/${keyboard.id}?screenAnchors=1&durationMs=${Math.round(duration / 1000)}`;
          if (screenMatchRequest?.url === url) void screenMatches.reload();
          else setScreenMatchRequest({ keyboardId: keyboard.id, url });
        }}>{screenMatches.loading ? "Matching screen text…" : "Find screen-text sync points"}</button>
        {screenMatchRequest?.keyboardId === keyboardId && !screenMatches.loading && <>
          {screenMatches.error != null && <p className="inline-error" role="alert">{String(screenMatches.error)}</p>}
          {screenMatches.data && (screenMatches.data.matches.length ? <ul className="director-screen-matches">
            {screenMatches.data.matches.map(({ keyboardUs, sourceUs, excerpt }) => <li key={`${keyboardUs}:${sourceUs}:${excerpt}`}>
              <p>{excerpt} · Capture {seconds(keyboardUs)} · Master clock {seconds(sourceUs)}</p>
              <div className="director-actions">
                <button className="button button--quiet" type="button" onClick={() => seekForReview(sourceUs)}>Review on video</button>
                {([["First", 0], ["Last", 2]] as const).map(([label, index]) =>
                  <button key={label} className="button button--quiet" type="button" onClick={() =>
                    setAnchors((current) => current.map((value, slot) => slot === index ? String(keyboardUs / usPerSecond)
                      : slot === index + 1 ? String(sourceUs / usPerSecond) : value))
                  }>Use as {label.toLowerCase()} sync point</button>)}
                <button className="button button--quiet" type="button" disabled={intermediate.length >= 32}
                  onClick={() => addIntermediate({ keyboardUs, sourceUs })}>Use as intermediate sync point</button>
              </div>
            </li>)}
          </ul> : <p>No unique matches between typed text and screen text.</p>)}
        </>}
      </details>}
      {latest && pendingStatus.has(latest.status) && <p role="status">Finding tap patterns…</p>}
      {syncFailure && <p className="inline-error" role="alert">{syncFailure}</p>}
      {jobList.error != null && <p className="inline-error" role="alert">{String(jobList.error)}</p>}
      {latest?.error && <p className="inline-error" role="alert">{latest.error}</p>}
      {firstTap && lastTap && firstTap.keyboardUs < lastTap.keyboardUs && firstTap.sourceUs < lastTap.sourceUs &&
        <button className="button button--quiet" type="button" onClick={() => {
          setAnchors([firstTap.keyboardUs, firstTap.sourceUs, lastTap.keyboardUs, lastTap.sourceUs]
            .map((time) => String(time / usPerSecond)));
          setIntermediate([]);
        }}>Use the two tap matches</button>}
      {latest?.matches && (["first", "last"] as const).map((edge, index) => <div key={edge}>
        <strong>{index === 0 ? "Start" : "End"} candidates</strong>
        {!latest.matches?.[edge].length && <p>No match found. Enter the tap times manually.</p>}
        {latest.matches?.[edge].map((match) => <div className="director-actions" key={`${match.keyboardUs}:${match.sourceUs}`}>
          <button className="button button--quiet" type="button" onClick={() => seekForReview(match.sourceUs)}>Seek to {seconds(match.sourceUs)}</button>
          <button className="button button--quiet" type="button" onClick={() => setAnchors((values) =>
            values.map((value, slot) => slot === index * 2 ? String(match.keyboardUs / usPerSecond)
              : slot === index * 2 + 1 ? String(match.sourceUs / usPerSecond) : value))}>
            Use tap from {seconds(match.keyboardUs)} in capture (match score {Math.round(match.score * 100)}%)
          </button>
        </div>)}
      </div>)}
      {latest?.matches?.checks?.map((match) => <div className="director-actions" key={match.keyboardUs}>
        <button className="button button--quiet" type="button" onClick={() => seekForReview(match.sourceUs)}>
          Review intermediate candidate at {seconds(match.sourceUs)}
        </button>
        <button className="button button--quiet" type="button"
          disabled={intermediate.length >= 32 || intermediatePoints.some((point) => point.keyboardUs === match.keyboardUs)}
          onClick={() => addIntermediate(match)}>
          Include sync at {seconds(match.keyboardUs)} in capture
        </button>
        {draftClock && <small>Difference from fitted time {seconds(match.sourceUs - draftClock.at(match.keyboardUs))}</small>}
      </div>)}
      {keyboard && recordingId && <>
        <div className="object-editor-grid">{anchorLabels.map((label, index) => <div key={label}>
          <label>{label} (seconds)
            <input type="number" min="0" step="any" value={anchors[index]}
              onChange={(event) => setAnchors((values) => values.map((value, slot) => slot === index ? event.target.value : value))} />
          </label>
          {index % 2 === 1 && <button type="button" className="button button--quiet" disabled={!duration}
            onClick={() => setAnchors((values) => values.map((value, slot) => slot === index ? String(position / usPerSecond) : value))}>
            Use playhead for {index === 1 ? "first" : "last"} recording tap
          </button>}
        </div>)}</div>
        <fieldset>
          <legend>Intermediate sync points (optional)</legend>
          <p className="object-editor-note">Use the first and last taps alone, or add points between them to fit the clock correction across all selected taps.</p>
          {intermediate.map((point, index) => <div className="director-actions" key={point.id}>
            <label>Intermediate tap {index + 1} in capture (seconds)
              <input type="number" min="0" step="any" value={point.keyboard} onChange={(event) => {
                const keyboard = event.target.value;
                setIntermediate((values) => values.map((entry) => entry.id === point.id ? { ...entry, keyboard } : entry));
              }} />
            </label>
            <label>Intermediate tap {index + 1} in recording (seconds)
              <input type="number" min="0" step="any" value={point.recording} onChange={(event) => {
                const recording = event.target.value;
                setIntermediate((values) => values.map((entry) => entry.id === point.id ? { ...entry, recording } : entry));
              }} />
            </label>
            <button className="button button--quiet" type="button" disabled={!duration} onClick={() =>
              setIntermediate((values) => values.map((entry) => entry.id === point.id
                ? { ...entry, recording: String(position / usPerSecond) } : entry))}>Use playhead for intermediate tap {index + 1}</button>
            <button className="button button--quiet" type="button" onClick={() =>
              setIntermediate((values) => values.filter(({ id }) => id !== point.id))}>Remove intermediate tap {index + 1}</button>
          </div>)}
          <button className="button button--quiet" type="button" disabled={intermediate.length >= 32}
            onClick={() => addIntermediate()}>Add intermediate sync point</button>
          {intermediate.length > 0 && <button className="button button--quiet" type="button"
            onClick={() => setIntermediate([])}>Use first and last only</button>}
          {validAnchors && !orderedIntermediate &&
            <p className="inline-error">Intermediate taps must be between the first and last taps and follow the same order on both clocks.</p>}
        </fieldset>
        <div className="director-actions">
          {draftAlignment && <button className="button button--quiet" type="button" onClick={() => seekForReview((firstSource + lastSource) / 2)}>Review midpoint</button>}
          <button type="button" className="button" disabled={!draftAlignment || !duration || busy} onClick={() => void save(true)}>Save keyboard alignment</button>
        </div>
        {draftAlignment && <p role="status">
          {alignmentSaved ? "Saved alignment" : "Unsaved alignment preview"} using {intermediatePoints.length + 2} sync points.{" "}
          Capture starts {captureStart == null ? "at an unknown time" : `at ${seconds(captureStart)}`} and ends {captureEnd == null ? "without a stop marker" : `at ${seconds(captureEnd)}`} on the recording clock.
          {captureStart != null && captureStart > 0 ? " The recording starts before keyboard capture." : ""}
          {captureEnd != null && duration && captureEnd < duration ? " The recording ends after keyboard capture." : ""}
          {drift != null && ` Clock correction ${drift.toFixed(1)} ppm.`}
        </p>}
      </>}
    </DirectorRow>}
    </section>
    <section className="director-workflow-stage" aria-labelledby="director-gpu-stage">
      <h2 id="director-gpu-stage">3. GPU transcription and screen OCR</h2>
      {gpu}
    </section>
    <section className="director-workflow-stage" aria-labelledby="director-analysis-stage">
      <h2 id="director-analysis-stage">4. CPU analysis and transcript placement</h2>
      {recordingId && duration > 0 && <DirectorRow title="Audio analyses">
          <DirectorShort contentId={contentId} recordingId={recordingId} duration={duration} position={position}
            range={shortRange} setRange={setShortRange} play={playShort} seek={seek} onSaved={onTracksSaved}
            analysisList={analysisList} harmonyList={harmonyList} renderHost={shortHost}
            tracks={speechTracks.map(({ track }) => track).filter(({ id, revision }) =>
              activities[id]?.revision === revision && activities[id].recording?.fileId === recordingId)} />
      </DirectorRow>}
    {transcriptTracks.length > 0 && <DirectorRow title="Transcript placement">
      <label>Transcript<select value={transcriptId || ""} onChange={(event) => setTranscriptId(Number(event.target.value))}>
        <option value="">Choose a transcript</option>
        {transcriptTracks.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      {transcript && <>
        <div className="director-actions">
          <button type="button" className="button button--quiet" disabled={!duration || matching} onClick={() => void suggest(false)}>Match recording evidence</button>
          <button type="button" className="button button--quiet" disabled={!duration || matching} onClick={() => void suggest(true)}>Ask AI about unmatched passages</button>
          {matching && <span role="status">Finding placements…</span>}
        </div>
        <p>Save keyboard alignment first to include typed text and submit keystrokes as evidence. Screen text from aligned videos also helps locate transcript passages.</p>
        {view.error != null && <p className="inline-error" role="alert">{String(view.error)}</p>}
        {placements.map((entry) => <div key={entry.line} className="director-placement">
          <pre>{entry.excerpt}</pre>
          <div className="director-actions">
            <label>Recording time (seconds)<input type="number" step="0.001" min="0" max={duration / usPerSecond}
              value={entry.sourceUs == null ? "" : entry.sourceUs / usPerSecond} onChange={(event) => {
                const value = event.target.valueAsNumber;
                editPlacement(entry.line, { sourceUs: Number.isFinite(value) ? Math.round(value * usPerSecond) : null,
                  reviewed: false, evidence: null });
              }} /></label>
            <button type="button" className="button button--quiet" onClick={() =>
              editPlacement(entry.line, { sourceUs: Math.round(position), reviewed: true, evidence: null })}>Use playhead</button>
            {entry.sourceUs != null && <button type="button" className="button button--quiet" onClick={() => seekForReview(entry.sourceUs!)}>Seek</button>}
            <label className="object-editor-check"><input type="checkbox" checked={entry.reviewed} disabled={entry.sourceUs == null}
              onChange={(event) => editPlacement(entry.line, { reviewed: event.target.checked })} />Reviewed</label>
          </div>
          <small>{entry.sourceUs == null ? "Awaiting placement" : entry.evidence
            ? `Approximate · ${entry.evidence.method} from ${entry.evidence.kind} in track #${entry.evidence.trackId}`
            : "Manually placed"}</small>
        </div>)}
      </>}
    </DirectorRow>}
    <DirectorRow title="Cleanup timeline">
      {recordingId ? <>
        {scans.length > 0 && <div className="director-operation">
          <label>Minimum time with little visual change (seconds)
            <input type="number" min={5} step={1} value={minimumStillSeconds} onChange={(event) => {
              setMinimumStillSeconds(event.target.value);
              setStillLimit(20);
            }} />
          </label>
          {scans.map(({ file, scan, stillRanges, offset }) => <details key={file.fileId} open={file.fileId === recordingId}>
            <summary>{file.title || file.filename || `Video #${file.fileId}`} · {stillRanges.length} ranges</summary>
            {scan.crop && <p className="object-editor-note">
              Analyzed crop {scan.crop.width} × {scan.crop.height} at {scan.crop.x}, {scan.crop.y}.
            </p>}
            {stillRanges.length ? <ul>{stillRanges.slice(0, stillLimit).map(([start, end]) => {
              const range = `${seconds(start + (offset ?? 0))} to ${seconds(end + (offset ?? 0))} · ${seconds(end - start)} long`;
              return <li key={start}>{offset == null ? range
                : <button className="button button--quiet" type="button" onClick={() => seekForReview(start + offset)}>{range}</button>}
              </li>;
            })}</ul> : <p className="object-editor-note">No ranges meet this duration.</p>}
            {stillRanges.length > stillLimit && <button className="button button--quiet" type="button"
              onClick={() => setStillLimit((limit) => limit + 20)}>Show more ranges</button>}
          </details>)}
        </div>}
        {speechTracks.length > 0 && <DirectorSpeechTranscript contentId={contentId} sources={speechTracks}
          player={video} seek={seek} onSaved={onTracksSaved} onDeleted={onTrackDeleted} />}
        {speechTracks.length === 0 && tracks.some(({ id, kind }) => kind === "speech" && activities[id]) &&
          <p className="object-editor-note">Transcribe the recording’s extracted audio to review words in sync with the video.</p>}
        {activityFailure && <p className="object-editor-note" role="status">{activityFailure}</p>}
        <button type="button" className="button" disabled={busy || !duration || matching} onClick={() => void save(false)}>Save cleanup timeline</button>
      </> : <p>Attach a video source to establish the recording clock.</p>}
      {message && <p role="status">{message}</p>}
      {failure && <p className="inline-error" role="alert">{failure} <button className="button button--quiet" type="button"
        onClick={() => { onReload(); setFailure(""); }}>Reload saved timeline</button></p>}
    </DirectorRow>
      {review}
    </section>
  </>;
}

function Timeline({ duration, position, groups, sources, seek, shortRange, setShortRange }: {
  duration: number; position: number; groups: LaneGroup[]; sources: TimelineSources;
  seek: (time: number) => void; shortRange: ShortRange; setShortRange: (value: ShortRange) => void;
}) {
  const timelineId = useId();
  const [expandedLanes, setExpandedLanes] = useState<Set<string>>(() => new Set());
  const [zoom, setZoom] = useState<Range | null>(null);
  const [selection, setSelection] = useState<Range | null>(null);
  const [rangeError, setRangeError] = useState("");
  const drag = useRef<{ id: number; x: number; time: number; selecting: boolean } | null>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const margin = Math.min(30 * usPerSecond, Math.max(usPerSecond, duration * 0.04));
  let earliest = 0;
  let latest = duration;
  for (const lane of groups.flatMap(({ lanes }) => lanes.flatMap((lane) => [lane, ...(lane.children ?? [])]))) {
    for (const [start, end] of lane.coverage ? [lane.coverage, ...lane.ranges] : lane.ranges) {
      earliest = Math.min(earliest, start);
      latest = Math.max(latest, end);
    }
  }
  const fullLeft = Math.max(-margin, earliest);
  const fullRight = Math.min(duration + margin, latest);
  const zoomLeft = Math.max(fullLeft, zoom?.[0] ?? fullLeft);
  const zoomRight = Math.min(fullRight, zoom?.[1] ?? fullRight);
  const zoomed = zoomLeft < zoomRight && (zoomLeft > fullLeft || zoomRight < fullRight);
  const left = zoomed ? zoomLeft : fullLeft;
  const right = zoomed ? zoomRight : fullRight;
  const percent = (time: number) => (time - left) / (right - left) * 100;
  const bandStyle = (start: number, end: number) => ({
    left: `${percent(Math.max(left, start))}%`,
    width: `${percent(Math.min(right, end)) - percent(Math.max(left, start))}%`,
  });
  const timeAtPointer = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    return fraction === 1 ? right : left + fraction * (right - left);
  };
  const rangeAtPointer = (event: PointerEvent<HTMLButtonElement>) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId) return null;
    const time = timeAtPointer(event);
    gesture.selecting ||= Math.abs(event.clientX - gesture.x) >= 6;
    return { time, range: [Math.min(gesture.time, time), Math.max(gesture.time, time)] as Range, selecting: gesture.selecting };
  };
  const clearDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setSelection(null);
  };
  const applyZoom = (range: Range | null) => {
    setZoom(range);
    setRangeError("");
  };
  const sliderMin = Math.max(0, Math.min(duration, left));
  const sliderMax = Math.max(0, Math.min(duration, right));
  const sliderValue = Math.min(sliderMax, Math.max(sliderMin, position));
  const [shortStart, shortEnd] = shortRange;

  function zoomAroundPlayhead(multiplier: number) {
    const span = Math.min(fullRight - fullLeft, Math.max(Math.min(usPerSecond, duration), (right - left) * multiplier));
    const center = position >= left && position <= right ? position : (left + right) / 2;
    const start = Math.max(fullLeft, Math.min(fullRight - span, center - span / 2));
    applyZoom([start, start + span]);
  }

  function setBoundFromPlayhead(field: HTMLInputElement | null) {
    if (!field) return;
    field.value = String(position / usPerSecond);
    setRangeError("");
  }

  function actionsFor(lane: Lane) {
    if (!lane.present) return null;
    if (lane.downloadHref) return <a href={lane.downloadHref}>Download {lane.label.toLowerCase()}</a>;
    if (lane.trackId || lane.key.startsWith("file:")) return sources.actions(lane);
    return null;
  }
  function expandable(lane: Lane) {
    return Boolean(lane.children?.length || lane.present && (lane.downloadHref || lane.trackId || lane.key.startsWith("file:")));
  }
  const expandableKeys = groups.flatMap(({ lanes }) => lanes.flatMap((lane) => [lane, ...(lane.children ?? [])]))
    .filter(expandable).map(({ key }) => key);
  function renderLane(lane: Lane) {
    const { key, label, detail, ranges, coverage, method, present, children, uploadKind } = lane;
    const expanded = expandedLanes.has(key);
    const childId = `${timelineId}-${key}`;
    return <div className="director-timeline-lane" key={key}>
      <div className="director-timeline-lane-label">
        {expandable(lane) ? <button type="button" className="director-lane-toggle" aria-label={`${label} details${detail ? ` · ${detail}` : ""}`}
          aria-expanded={expanded} aria-controls={childId} onClick={() => setExpandedLanes((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
          })}><span aria-hidden="true">▸</span></button> : <span className="director-lane-toggle-space" aria-hidden="true" />}
        <SourceStatus method={method} present={present} source={label}
          onUpload={!present && uploadKind ? () => sources.onUpload(uploadKind) : undefined} />
        <span>{label}{detail && <small>{detail}</small>}</span>
      </div>
      <button type="button" className="director-timeline-bar" disabled={duration <= 0}
        aria-label={`Seek in ${label}${detail ? ` · ${detail}` : ""}`}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          drag.current = { id: event.pointerId, x: event.clientX, time: timeAtPointer(event), selecting: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const target = rangeAtPointer(event);
          if (target?.selecting) setSelection(target.range);
        }}
        onPointerUp={(event) => {
          const target = rangeAtPointer(event);
          if (!target) return;
          clearDrag(event);
          if (!target.selecting) seek(target.time);
          else if (target.range[0] < target.range[1]) applyZoom(target.range);
        }}
        onPointerCancel={clearDrag}
        onLostPointerCapture={clearDrag}
        onClick={(event) => {
          if (event.detail === 0) {
            const firstVisible = ranges.find(([start, end]) => start <= right && end >= left);
            seek(Math.max(left, Math.min(right, firstVisible?.[0] ?? position)));
          }
        }}>
        {duration > 0 && <>
          {left < duration && right > 0 && <i className="director-timeline-source" style={bandStyle(0, duration)} />}
          {coverage && coverage[0] < right && coverage[1] > left &&
            <i className="director-timeline-coverage" style={bandStyle(...coverage)} />}
          {ranges.filter(([start, end]) => start <= right && end >= left).map(([start, end], index) => <i
            key={index} className="director-timeline-activity" style={bandStyle(start, end)} />)}
          {shortStart != null && shortEnd != null && shortStart < shortEnd && shortStart < right && shortEnd > left &&
            <i className="director-timeline-short" style={bandStyle(shortStart, shortEnd)} />}
          {selection && <i className="director-timeline-selection" style={bandStyle(...selection)} />}
          {position >= left && position <= right && <i className="director-timeline-position" style={{ left: `${percent(position)}%` }} />}
        </>}
      </button>
      {expandable(lane) ? <div className="director-timeline-children" id={childId} hidden={!expanded}>
        {expanded && <>{actionsFor(lane)}{children?.map(renderLane)}</>}
      </div> : null}
    </div>;
  }

  return <div className="director-timeline">
    <div className="director-timeline-tools">
      <button className="button button--quiet" type="button" disabled={!expandableKeys.length || expandableKeys.every((key) => expandedLanes.has(key))}
        onClick={() => setExpandedLanes(new Set(expandableKeys))}>Expand all</button>
      <button className="button button--quiet" type="button" disabled={!expandableKeys.some((key) => expandedLanes.has(key))}
        onClick={() => setExpandedLanes(new Set())}>Collapse all</button>
      {sources.controls}
    </div>
    {duration > 0 && <>
      <div className="director-timeline-tools">
        <span className="object-editor-note">Click to seek. Drag across a lane to zoom all lanes.</span>
        <button className="button button--quiet" type="button" disabled={right - left <= usPerSecond}
          onClick={() => zoomAroundPlayhead(0.5)}>Zoom in</button>
        <button className="button button--quiet" type="button" disabled={!zoomed}
          onClick={() => zoomAroundPlayhead(2)}>Zoom out</button>
        {zoomed && <button className="button button--quiet" type="button" onClick={() => applyZoom(null)}>Full recording</button>}
        {zoomed && sliderMin < sliderMax && <button className="button button--quiet" type="button" onClick={() =>
          setShortRange([Math.ceil(sliderMin / 1000) * 1000, Math.floor(sliderMax / 1000) * 1000])}>Use zoom range for short</button>}
        {shortStart != null && shortEnd != null && shortStart >= 0 && shortEnd <= duration && shortStart < shortEnd &&
          (shortStart !== left || shortEnd !== right) && <button className="button button--quiet" type="button"
            onClick={() => applyZoom([shortStart, shortEnd])}>Zoom to short</button>}
      </div>
      <details>
        <summary>Set zoom range</summary>
        <form key={`${left}:${right}`} className="director-timeline-tools" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const start = Math.max(fullLeft, Number(fields.get("start")) * usPerSecond);
          const end = Math.min(fullRight, Number(fields.get("end")) * usPerSecond);
          if (start >= end) {
            setRangeError("Enter a forward range that overlaps the recording timeline.");
            return;
          }
          applyZoom([start, end]);
        }}>
          <div className="director-zoom-bound">
            <label>Start (seconds)<input ref={startInput} name="start" type="number" step="any" required defaultValue={left / usPerSecond} /></label>
            <button className="button button--quiet" type="button" onClick={() => setBoundFromPlayhead(startInput.current)}>Use current point as start</button>
          </div>
          <div className="director-zoom-bound">
            <label>End (seconds)<input ref={endInput} name="end" type="number" step="any" required defaultValue={right / usPerSecond} /></label>
            <button className="button button--quiet" type="button" onClick={() => setBoundFromPlayhead(endInput.current)}>Use current point as end</button>
          </div>
          <button className="button" type="submit">Zoom to range</button>
        </form>
        {rangeError && <p className="inline-error" role="alert">{rangeError}</p>}
      </details>
      <label>Recording playhead · {seconds(position)}
        <input type="range" min={sliderMin} max={sliderMax} step={sliderMax - sliderMin < 1000 ? "any" : 1000} value={sliderValue}
          aria-valuetext={seconds(sliderValue)} disabled={sliderMax <= sliderMin}
          onChange={(event) => seek(Number(event.target.value))} />
      </label>
      <div className="director-timeline-labels"><span>{seconds(left)}</span><span>{seconds(right)}</span></div>
    </>}
    {groups.map(({ title, lanes }) => <section className="director-timeline-group" aria-label={title} key={title}>
      <h3>{title}</h3>
      {lanes.map(renderLane)}
    </section>)}
  </div>;
}

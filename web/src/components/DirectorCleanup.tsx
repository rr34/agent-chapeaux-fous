import { formatDirectorTime, normalizeDirectorTime, parseDirectorTime } from "../director-time";
import type { ExportResolution } from "../../../video/src/session-timeline.mjs";
import { createDirectorFrameIndex } from "../director-frames";
import { DirectorTimeInput } from "./DirectorTimeInput";
import { useCallback, useEffect, useMemo, useRef, useState, useId, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { keyboardClock, type Anchor } from "../../../src/director-keyboard-clock.mjs";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, trackKinds, type DirectorTrack } from "./DirectorMetadata";
import type { VideoActivity } from "./DirectorExtraction";
import { DirectorSpeechTranscript } from "./DirectorSpeechTranscript";
import { DirectorPunctuation } from "./DirectorPunctuation";
import { DirectorScreenTextPreview, DirectorTrackTextPreview } from "./DirectorTextPreview";
import { DirectorTextSearch } from "./DirectorTextSearch";
import type { ScreenTextSource, TextReveal } from "../director-text-sources";
import { analyzers, DirectorShort, useDirectorAudioAnalysisJobs, type DirectorVideoType, type SetSelectionPoint, type ShortRange } from "./DirectorShort";
import { useDirectorHarmonyJobs } from "./DirectorHarmony";
import { DirectorAudioPlayback } from "./DirectorAudioPlayback";
import type { useDirectorCast } from "./DirectorCast";
import { DirectorClipPromotion } from "./DirectorClipDrafts";
import type { useDirectorScreenOcrJobs } from "./DirectorScreenOcr";

type KeyboardAlignment = { trackId: number; recordingFileId: number; trackRevision?: number; first: Anchor; last?: Anchor; intermediate?: Anchor[] };
export type CleanupState = {
  keyboard?: KeyboardAlignment;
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
  title: (track: DirectorTrack) => ReactNode;
  search?: { trackIds: Set<number>; jobIds: Set<number> };
};
type Lane = SourceLaneActions & {
  key: string; detail?: string; ranges: Range[]; coverage?: Range;
  method: SourceMethod; present: boolean; children?: Lane[]; track?: DirectorTrack;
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
  chat: "Chat transcripts",
  terminal: "Terminal transcripts",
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
type TapMatch = Anchor & { score: number };
export type SyncJob = {
  id: number; status: string; error: string | null; trackId: number; trackRevision: number; sourceFileId: number;
  sourceDurationMs: number | null; alignmentSaved?: boolean; matches: { first: TapMatch[]; last: TapMatch[]; checks?: TapMatch[] } | null;
};
export const syncUrl = "/api/director/keyboard-sync";
export const pendingStatus = new Set(["queued", "preparing", "rendering"]);
export type KeyboardSyncJobs = ReturnType<typeof useApi<{ configured: boolean; jobs: SyncJob[] }>>;
const usPerSecond = 1_000_000;
const timelineTime = (value: number) => formatDirectorTime(value / 1000);
const failureMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
type PlaybackFocus = Pick<HTMLAttributes<HTMLElement>, "onFocus" | "onBlur" | "onKeyDown">;

export function DirectorCleanup({ audioItem, gpuRunning, registry, contentId, recordingId, audioOnly, files, tracks, saved, jobList, screenOcrJobs, videoActivity, timelineHost, shortHost, renderHost, videoType, setVideoType, captionStyle, setCaptionStyle, creditsText, orientation, resolution, outputFileIds, settingsBusy, sources, extraction, gpu, keyboardId, onReload, onTracksSaved, initialPositionMs, initialEndMs, allowPromotion, onClipPromoted }: {
  audioItem: boolean; gpuRunning: boolean; registry: ReturnType<typeof useDirectorCast>; contentId: number; recordingId: number | null; audioOnly: boolean; files: TimelineFile[]; tracks: DirectorTrack[]; saved?: CleanupState;
  jobList: KeyboardSyncJobs; keyboardId: number | null;
  videoActivity: VideoActivity[];
  timelineHost: HTMLElement | null; shortHost: HTMLDivElement | null; renderHost: HTMLDivElement | null;
  videoType: DirectorVideoType; setVideoType: (value: DirectorVideoType) => void;
  captionStyle: string; setCaptionStyle: (style: string) => void; creditsText: string;
  orientation: "portrait" | "landscape"; resolution: ExportResolution; settingsBusy: boolean;
  outputFileIds: number[];
  sources: TimelineSources; extraction: (runHost: HTMLDivElement | null) => ReactNode;
  gpu: ReactNode; screenOcrJobs: ReturnType<typeof useDirectorScreenOcrJobs>;
  initialPositionMs?: number; initialEndMs?: number;
  allowPromotion: boolean;
  onReload: () => void; onTracksSaved: () => Promise<void>; onClipPromoted: () => void;
}) {
  const alignment = saved?.keyboard?.recordingFileId === recordingId ? saved?.keyboard : undefined;
  const keyboardTracks = tracks.filter((track) => track.kind === "keyboard");
  const keyboard = keyboardTracks.find((track) => track.id === keyboardId);
  const [detectedDuration, setDetectedDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [skipInterval, setSkipInterval] = useState("0:05.000");
  const [shortRange, setShortRange] = useState<ShortRange>(() => initialPositionMs != null && initialEndMs != null
    ? [initialPositionMs * 1000, initialEndMs * 1000] : [null, null]);
  const previewEnd = useRef<number | null>(null);
  const previewFrame = useRef(0);
  useEffect(() => () => window.cancelAnimationFrame(previewFrame.current), []);
  const [minimumStillTime, setMinimumStillTime] = useState("1:00.000");
  const [stillLimit, setStillLimit] = useState(20);
  const [extractionRunHost, setExtractionRunHost] = useState<HTMLDivElement | null>(null);
  const [analysisRunHost, setAnalysisRunHost] = useState<HTMLDivElement | null>(null);
  const media = useRef<HTMLMediaElement>(null);
  const setMedia = useCallback((element: HTMLMediaElement | null) => { media.current = element; }, []);
  const Player = audioOnly ? "audio" : "video";
  const initialSeek = useRef(initialPositionMs == null ? null : initialPositionMs / 1000);
  const frameIndex = useRef<ReturnType<typeof createDirectorFrameIndex> | null>(null);
  const frameSteps = useRef<Promise<void> | null>(null);
  const seekVersion = useRef(0);
  const [playbackError, setPlaybackError] = useState("");
  const [shortcutsActive, setShortcutsActive] = useState(false);
  const [textSource, setTextSource] = useState("");
  const [textReveal, setTextReveal] = useState<TextReveal | null>(null);
  const [textQuery, setTextQuery] = useState("");
  const textSourceLabel = useId();
  const pendingSeek = useRef<number | null>(null);
  const [activities, setActivities] = useState<Record<number, Activity>>({});
  const [activityFailure, setActivityFailure] = useState("");
  const [syncFailure, setSyncFailure] = useState("");
  const base = `/api/content-items/${contentId}/director-cleanup`;
  const latest = jobList.data?.jobs.find((job) => job.sourceFileId === recordingId && job.trackId === keyboardId
    && job.trackRevision === keyboard?.revision);
  const pending = jobList.data?.jobs.find((job) => pendingStatus.has(job.status));
  const pendingId = pending?.id;
  const updateJobs = jobList.setData;
  const active = files.find((file) => file.fileId === recordingId);

  const analysisList = useDirectorAudioAnalysisJobs(contentId, Boolean(recordingId), audioOnly ? recordingId ?? undefined : undefined);
  const harmonyList = useDirectorHarmonyJobs(contentId, Boolean(recordingId));
  const analyzedDuration = analysisList.data?.jobs.find((job) => job.sourceFileId === recordingId && job.status === "complete")?.sourceDurationMs;
  const duration = (active?.durationMs ?? analyzedDuration ?? latest?.sourceDurationMs ?? detectedDuration) * 1000;
  const startMs = shortRange[0] == null ? null : Math.round(shortRange[0] / 1000);
  const endMs = shortRange[1] == null ? null : Math.round(shortRange[1] / 1000);
  const clipRange = startMs != null && endMs != null && startMs >= 0 && endMs > startMs
    && (duration === 0 || endMs * 1000 <= duration) ? { startMs, endMs } : null;
  const skipUs = parseDirectorTime(skipInterval) * 1000;
  const canSkip = Number.isSafeInteger(skipUs) && skipUs > 0;
  const activityKey = tracks.filter(({ kind }) => kind === "speech" || kind === "keyboard")
    .map(({ id, revision }) => `${id}:${revision}`).join(",");
  const alignedKeyboardTrack = alignment && keyboardTracks.find((track) => track.id === alignment.trackId
    && (alignment.trackRevision == null || (track.timingRevision ?? track.revision) === alignment.trackRevision));
  const currentAlignment = alignedKeyboardTrack ? alignment : undefined;
  const savedClock = useMemo(() => currentAlignment && keyboardClock(currentAlignment), [currentAlignment]);

  useEffect(() => () => {
    frameIndex.current?.dispose();
    frameIndex.current = null;
    frameSteps.current = null;
    seekVersion.current += 1;
    pendingSeek.current = null;
  }, [recordingId]);

  useEffect(() => {
    if (!activityKey) return;
    const controller = new AbortController();
    // Limit simultaneous track reads while keeping each track's independent clock.
    const load = async () => {
      const ids = activityKey.split(",").map((entry) => entry.split(":")[0]);
      for (let index = 0; index < ids.length && !controller.signal.aborted; index += 6) {
        const batch = await Promise.allSettled(ids.slice(index, index + 6).map((id) =>
          api<{ activity: Activity }>(`${base}/${id}`, { signal: controller.signal })));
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
        if (!pendingStatus.has(job.status)) {
          if (job.alignmentSaved) onReload();
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setSyncFailure(failureMessage(error));
      }
      timer = window.setTimeout(() => void poll(), 6000);
    };
    timer = window.setTimeout(() => void poll(), 2500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pendingId, updateJobs, onReload]);

  function stopRangePreview() {
    previewEnd.current = null;
    window.cancelAnimationFrame(previewFrame.current);
  }

  function finishRangePreview(player: HTMLMediaElement) {
    const end = previewEnd.current;
    if (end == null || player.currentTime < end) return;
    stopRangePreview();
    player.pause();
    player.currentTime = end;
    setPosition(Math.round(end * usPerSecond));
  }

  function playRange() {
    const player = media.current;
    const [start, end] = shortRange;
    if (!player || start == null || end == null || start >= end) return;
    setPlaybackError("");
    seek(start);
    const stopAt = end / usPerSecond;
    previewEnd.current = stopAt;
    const check = () => {
      if (previewEnd.current !== stopAt || media.current !== player) return;
      finishRangePreview(player);
      if (previewEnd.current !== null) previewFrame.current = window.requestAnimationFrame(check);
    };
    previewFrame.current = window.requestAnimationFrame(check);
    void player.play().catch(() => {
      if (previewEnd.current !== stopAt || media.current !== player) return;
      stopRangePreview();
      setPlaybackError("Could not play the marked range.");
    });
  }

  function seek(us: number, frameStep = false) {
    if (!media.current) return;
    if (!frameStep) {
      stopRangePreview();
      seekVersion.current += 1;
      frameSteps.current = null;
    }
    const time = Math.max(0, duration > 0 ? Math.min(duration, us) : us) / usPerSecond;
    if (media.current.readyState > 0) media.current.currentTime = time;
    else { pendingSeek.current = time; media.current.load(); }
    setPosition(time * usPerSecond);
  }

  function skip(direction: -1 | 1) {
    const player = media.current;
    if (!player || !canSkip) return;
    const currentUs = Math.round((pendingSeek.current ?? player.currentTime) * usPerSecond);
    seek(currentUs + direction * skipUs);
  }

  function stepFrames(count: number) {
    const player = media.current;
    if (audioOnly || !recordingId || !player?.paused || !Number.isFinite(player.duration) || player.duration <= 0) return;
    const version = seekVersion.current;
    const run = async () => {
      if (version !== seekVersion.current || media.current !== player || !player.paused) return;
      const time = player.currentTime;
      frameIndex.current ??= createDirectorFrameIndex(recordingId);
      try {
        const target = await frameIndex.current.step(time, count, player.duration);
        if (version === seekVersion.current && player === media.current && player.paused && player.currentTime === time && target != null) {
          seek(target, true);
        }
      } catch {
        if (version === seekVersion.current && player === media.current) {
          frameIndex.current?.dispose();
          frameIndex.current = null;
          setPlaybackError("Could not read frame timing for this recording.");
        }
      }
    };
    const next = (frameSteps.current ?? Promise.resolve()).then(run);
    frameSteps.current = next;
    void next.finally(() => { if (frameSteps.current === next) frameSteps.current = null; });
  }

  const setPoint: SetSelectionPoint = (edge, time) => {
    const target = time === undefined ? (pendingSeek.current ?? media.current?.currentTime ?? 0) * usPerSecond : time;
    const value = target == null || !Number.isFinite(target) ? null
      : Math.round(Math.max(0, Math.min(duration, target)) / 1000) * 1000;
    setShortRange(([start, end]) => edge === 0 ? [value, end] : [start, value]);
  };

  function onPlaybackKey(event: KeyboardEvent<HTMLElement>) {
    const player = media.current;
    if (!player || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    const keys = audioOnly ? [" ", "arrowleft", "arrowright", "i", "o"]
      : [" ", "arrowleft", "arrowright", ",", ".", "<", ">", "i", "o"];
    if (!keys.includes(key)) return;
    event.preventDefault();
    setPlaybackError("");
    if (key === " ") {
      if (event.repeat) return;
      seekVersion.current += 1;
      frameSteps.current = null;
      if (player.paused) void player.play().catch(() => setPlaybackError("Could not play the recording."));
      else player.pause();
    } else if (key === "arrowleft" || key === "arrowright") {
      skip(key === "arrowleft" ? -1 : 1);
    } else if (key === "i" || key === "o") {
      if (duration > 0) setPoint(key === "i" ? 0 : 1);
    } else {
      const direction = key === "," || key === "<" ? -1 : 1;
      stepFrames(direction * (event.shiftKey || key === "<" || key === ">" ? 5 : 1));
    }
  }

  const playbackFocus: PlaybackFocus = {
    onFocus: () => setShortcutsActive(true),
    onBlur: () => setShortcutsActive(false),
    onKeyDown: onPlaybackKey,
  };

  function seekForReview(us: number) {
    seek(us);
    const player = media.current;
    if (player) {
      const rect = player.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) player.scrollIntoView({ block: "center" });
    }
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
    else if (main) kind = audioOnly ? "sourceAudio" : "main";
    else if (["recording", "primary"].includes(file.role) && file.mediaKind === "video") kind = "previousRecording";
    else if (file.mediaKind === "audio") kind = file.role === "extracted_audio" ? "extractedAudio" : "sourceAudio";
    const range = main && duration > 0 ? [0, duration] as Range : mediaCoverage(file);
    const name = file.title || file.filename || `File #${file.fileId}`;
    const timing = main || file.sourceOffsetMs != null ? "Duration unknown" : "Awaiting alignment";
    const isCrop = kind === "face" || kind === "screen";
    const method = isCrop ? file.uploadedVideo ? "upload" : "generate" : sourceMethod(kind);
    const useFileTitle = isCrop && !file.uploadedVideo;
    addLane(kind, { key: `file:${file.fileId}`, label: main && audioOnly ? "Main source audio" : kind && !useFileTitle ? laneLabels[kind] : name,
      fileId: file.fileId, uploadKind: kind ? sourceUploads[kind] : file.role === "keyboard_capture" ? "keyboard" : undefined,
      detail: [kind && !useFileTitle && name, main && "Master clock", !range && timing].filter(Boolean).join(" · "), ranges: range ? [range] : [] }, method);
  }
  if (recordingId && !active) addLane("main", { key: `file:${recordingId}`, label: laneLabels.main, fileId: recordingId, detail: "Master clock",
    ranges: duration > 0 ? [[0, duration]] : [] });
  const scans = files.flatMap((file) => {
    const scan = videoActivity.find(({ sourceFileId }) => file.fileId === sourceFileId);
    if (!scan) return [];
    const offset = file.sourceOffsetMs == null ? null : file.sourceOffsetMs * 1000;
    const stillRanges = scan.stillRangesMs
      .filter(([start, end]) => end - start >= Math.max(5000, parseDirectorTime(minimumStillTime) || 60_000))
      .map(([start, end]): Range => [start * 1000, end * 1000]);
    addLane("videoActivity", { key: `video-activity:${file.fileId}`, label: laneLabels.videoActivity, fileId: file.fileId,
      detail: offset == null ? "Awaiting video alignment" : scan.crop ? "Little change in crop" : "Little change in full frame",
      ranges: offset == null ? [] : stillRanges.map(([start, end]) => [start + offset, end + offset]),
      coverage: offset == null ? undefined : [scan.coverageMs[0] * 1000 + offset, scan.coverageMs[1] * 1000 + offset] });
    return [{ file, scan, stillRanges, offset }];
  });
  const screenTextSources: ScreenTextSource[] = [];
  for (const job of screenOcrJobs.data?.jobs ?? []) {
    if (job.status !== "complete" || !job.result) continue;
    const screen = files.find(({ fileId }) => fileId === job.screenFileId);
    if (!screen) continue;
    screenTextSources.push({ id: job.id, label: `Screen text · ${screen.title || screen.filename || `Video #${screen.fileId}`} · #${job.id}`,
      pages: job.result.pages, savedOffsetMs: job.sourceOffsetMs, offsetMs: screen.sourceOffsetMs });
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
        fileId: audioOnly ? job.sourceFileId : job.audioFileId, ranges: [],
        coverage: audioOnly && job.audioStartMs != null && job.sourceDurationMs != null
          ? [Math.max(0, job.audioStartMs) * 1000, job.sourceDurationMs * 1000]
          : mediaCoverage(files.find(({ fileId }) => fileId === job.audioFileId)) });
    }
  }
  const harmonyAudioFileId = (analysisList.data?.jobs.find((job) => job.sourceFileId === recordingId && job.status === "complete")?.audioFileId
    ?? files.find((file) => file.role === "extracted_audio" && file.sourceVideoFileId === recordingId)?.fileId);
  for (const job of harmonyList.data?.jobs ?? []) {
    if (job.sourceFileId !== recordingId || job.status !== "complete" || !job.measurements) continue;
    addLane("harmony", { key: `harmony:${job.id}`, label: laneLabels.harmony, detail: `Job #${job.id}`,
      downloadHref: `/api/director/harmony/${job.id}/download`,
      fileId: audioOnly ? recordingId : harmonyAudioFileId, ranges: [], coverage: [job.startMs * 1000, job.endMs * 1000] });
  }
  const speechTracks: { track: DirectorTrack; offsetMs: number }[] = [];
  for (const track of tracks) {
    if (track.kind === "screen_ocr" || track.kind === "audio_analysis") continue;
    const storedActivity = activities[track.id];
    const activity = storedActivity?.revision === track.revision ? storedActivity : undefined;
    let offset: ((time: number) => number) | null = null;
    let ranges: Range[] = [];
    let coverage: Range | undefined;
    if (track.kind === "keyboard") {
      if (currentAlignment?.trackId === track.id && savedClock) offset = savedClock.at;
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
    const importedTranscript = track.kind === "chat" || track.kind === "terminal";
    const timing = track.kind === "music_marks" || importedTranscript ? "" : track.kind === "text" ? "Untimed text" : "Awaiting alignment";
    const detail = [`#${track.id}`,
      !offset && ranges.length === 0 && timing].filter(Boolean).join(" · ");
    addLane(track.kind, { key: `track:${track.id}`, label: laneLabels[track.kind],
      detail, ranges, coverage, track, trackId: track.id, uploadKind: sourceUploads[track.kind], fileId: track.fileId ?? undefined },
      importedTranscript ? "upload" : sourceMethod(track.kind));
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
      return matches?.length ? matches : kind === "audio_analysis" || kind === "music_marks" ? [] : [missingLane(kind, parent.key)];
    });
  }
  const extractedAudio = audioItem ? [...(lanesByKind.get("extractedAudio") ?? [])] : sourceLanes("extractedAudio");
  if (!audioOnly && !harmonyAudioFileId && lanesByKind.has("harmony") && extractedAudio[0]?.present) {
    extractedAudio.unshift({ ...missingLane("extractedAudio", "master"), detail: "Master clock audio" });
  }
  const laneGroups: LaneGroup[] = [
    ...(!audioItem ? [{
      title: "Video sources",
      lanes: [
        ...sourceLanes("main", "face").map((lane) => ({ ...lane, children: childLanes(lane, ["videoActivity"]) })),
        ...sourceLanes("screen").map((lane) => ({ ...lane, children: childLanes(lane, ["videoActivity", "screen_ocr"]) })),
        ...(lanesByKind.get("previousRecording") ?? []).map((lane) => ({ ...lane, children: childLanes(lane, ["videoActivity"]) })),
      ],
    }] : []),
    {
      title: "Audio sources",
      lanes: [...extractedAudio.map((lane, index) => ({
        ...lane, children: childLanes(lane, ["speech", "ffmpeg", "scipy", "librosa", "analyserNode", "harmony", "audio_analysis"], index === 0),
      })), ...sourceLanes("sourceAudio").map((lane) => ({
        ...lane, children: childLanes(lane, audioOnly && lane.fileId === recordingId
          ? ["speech", "music_marks", "ffmpeg", "scipy", "librosa", "analyserNode", "harmony"] : ["speech", "music_marks"]),
      }))],
    },
    { title: "Text metadata", lanes: [...sourceLanes("keyboard", "chat", "terminal", "text"), ...otherLanes] },
  ];
  const textTracks = tracks.filter(({ kind }) => kind === "chat" || kind === "terminal" || kind === "text" || kind === "speech" || kind === "keyboard");
  const selectedTextTrack = textTracks.find(({ id }) => textSource === `track:${id}`);
  const selectedScreenText = screenTextSources.find(({ id }) => textSource === `ocr:${id}`);
  const selectedSpeech = speechTracks.find(({ track }) => track.id === selectedTextTrack?.id);
  const previewingText = Boolean(selectedTextTrack || selectedScreenText);
  const hasTextSources = textTracks.length > 0 || screenTextSources.length > 0;
  const textPreviewLabel = audioOnly ? "Text beside audio" : "Text beside video";
  const reveal = textReveal?.source === textSource && textReveal.revision === selectedTextTrack?.revision ? textReveal : null;
  const previewPlayback = { position, seek, reveal, query: textQuery, clearReveal: () => setTextReveal(null) };
  const imported = selectedTextTrack?.kind === "chat" || selectedTextTrack?.kind === "terminal" || selectedTextTrack?.kind === "text";
  const markerTrack = imported ? keyboardTracks.find(({ id }) => id === currentAlignment?.trackId) : undefined;

  return <>
    {timelineHost && createPortal(<div className="director-recording">
      {hasTextSources && <DirectorTextSearch
        key={JSON.stringify([textTracks.map(({ id, revision }) => [id, revision]), screenTextSources.map(({ id }) => id)])}
        contentId={contentId} tracks={textTracks} screens={screenTextSources}
        onClear={() => { setTextQuery(""); setTextReveal(null); }}
        onOpen={(result) => {
          media.current?.pause();
          setTextSource(result.source);
          setTextQuery(result.query);
          setTextReveal({ ...result });
          media.current?.scrollIntoView({ block: "nearest" });
        }} />}
      {hasTextSources && <label className="director-text-source-select">
        <span id={textSourceLabel}>{textPreviewLabel}</span>
        <select aria-labelledby={textSourceLabel} value={previewingText ? textSource : ""} onChange={(event) => {
          setTextReveal(null);
          setTextSource(event.target.value);
        }}>
          <option value="">None</option>
          {textTracks.map(({ id, label }) => <option key={id} value={`track:${id}`}>{label} · #{id}</option>)}
          {screenTextSources.map(({ id, label }) => <option key={id} value={`ocr:${id}`}>{label}</option>)}
        </select>
      </label>}
      <div className="director-player-layout" data-text={Boolean(recordingId && previewingText)}>
        {recordingId && <Player key={recordingId} ref={setMedia} controls tabIndex={0} preload="metadata"
          aria-label={audioOnly ? "Main source audio" : "Main source video"}
          src={`/api/files/${recordingId}/preview`} {...playbackFocus}
          onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
          onLoadedMetadata={(event) => {
            const player = event.currentTarget;
            if (Number.isFinite(player.duration)) setDetectedDuration(Math.round(player.duration * 1000));
            const target = pendingSeek.current ?? initialSeek.current;
            if (target != null) {
              player.currentTime = Number.isFinite(player.duration) ? Math.min(player.duration, target) : target;
              setPosition(Math.round(player.currentTime * usPerSecond));
              pendingSeek.current = null;
              initialSeek.current = null;
            }
          }}
          onPause={stopRangePreview} onPlay={() => setTextReveal(null)}
          onTimeUpdate={(event) => {
            const player = event.currentTarget;
            finishRangePreview(player);
            setPosition(Math.round(player.currentTime * usPerSecond));
          }} />}
        {previewingText && <section className="director-player-text" aria-label={textPreviewLabel}>
          {selectedTextTrack?.id === alignedKeyboardTrack?.id && alignedKeyboardTrack && <div className="director-actions">
            <button type="button" className="button button--quiet" onClick={() => {
              setVideoType("captions");
              setCaptionStyle("rgb-typing");
              const heading = document.getElementById("director-short-clips");
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: "start" });
            }}>Set up typing caption</button>
          </div>}
          {selectedSpeech && <DirectorSpeechTranscript key={selectedSpeech.track.id} contentId={contentId} sources={[selectedSpeech]}
            player={media} seek={seek} onSaved={onTracksSaved} reveal={reveal} clearReveal={previewPlayback.clearReveal} />}
          {selectedTextTrack && !selectedSpeech && <DirectorTrackTextPreview key={selectedTextTrack.id}
            {...previewPlayback} contentId={contentId} track={selectedTextTrack} player={media}
            alignedKeyboard={markerTrack} hasRecording={recordingId != null}
            keyboardTime={markerTrack || currentAlignment?.trackId === selectedTextTrack.id ? savedClock?.at : undefined} />}
          {selectedScreenText && <DirectorScreenTextPreview key={selectedScreenText.id}
            {...previewPlayback} source={selectedScreenText} />}
        </section>}
      </div>
      {!recordingId && <p className="object-editor-note">Attach a video or audio file to establish the playback clock.</p>}
      {playbackError && <p className="inline-error" role="alert">{playbackError}</p>}
      <Timeline duration={duration} position={position} groups={laneGroups} sources={sources} seek={seek} audioOnly={audioOnly}
        audioPlayback={recordingId == null ? null : <DirectorAudioPlayback key={recordingId} recordingId={recordingId}
          player={media} positionMs={position / 1000} jobs={analysisList.data?.jobs} harmonies={harmonyList.data?.jobs} />}
        playbackFocus={playbackFocus} shortcutsActive={shortcutsActive}
        shortRange={shortRange} setShortRange={setShortRange} setPoint={setPoint} seekControls={recordingId ? <>
      <button className="button button--quiet" type="button"
        disabled={shortRange[0] == null || shortRange[1] == null || shortRange[0] >= shortRange[1]
          || (duration > 0 && shortRange[1] > duration)} onClick={playRange}>Play In to Out</button>
      <button className="button button--quiet" type="button" onClick={() => seek(0)}>Go to start</button>
      <button className="button button--quiet" type="button" disabled={!canSkip} onClick={() => skip(-1)}>
        Back{canSkip ? ` ${timelineTime(skipUs)}` : ""}
      </button>
      <button className="button button--quiet" type="button" disabled={!canSkip} onClick={() => skip(1)}>
        Forward{canSkip ? ` ${timelineTime(skipUs)}` : ""}
      </button>
      <label>Skip interval
        <input type="text" value={skipInterval} placeholder="0:05.000" onChange={(event) => setSkipInterval(event.target.value)}
          onBlur={() => setSkipInterval(normalizeDirectorTime(skipInterval))} />
      </label>
      </> : null} />
      {allowPromotion && recordingId != null && <DirectorClipPromotion contentId={contentId} recordingId={recordingId} range={clipRange}
        onPromoted={onClipPromoted} />}
    </div>, timelineHost)}
    {!audioItem && <section className="director-workflow-stage" aria-labelledby="director-extract-stage">
      <h2 id="director-extract-stage">2. CPU extraction and keyboard sync</h2>
      {extraction(extractionRunHost)}
      {currentAlignment && <p className="object-editor-note">{currentAlignment.last
        ? "Keyboard capture synchronized to the master clock."
        : "Keyboard capture synchronized to the master clock using one sync point."}</p>}
      {(syncFailure || latest?.error || jobList.error != null) &&
        <p className="inline-error" role="alert">{syncFailure || latest?.error || String(jobList.error)}</p>}
      <div className="director-actions" ref={setExtractionRunHost} />
    </section>}
    <section className="director-workflow-stage" aria-labelledby="director-gpu-stage">
      <h2 id="director-gpu-stage">3. {audioItem ? "GPU audio transcription" : "GPU transcription and screen OCR"}</h2>
      {gpu}
    </section>
    <section className="director-workflow-stage" aria-labelledby="director-analysis-stage">
      <h2 id="director-analysis-stage">4. CPU analysis</h2>
      {recordingId && (audioOnly || duration > 0) && <DirectorRow title="Audio analyses">
          {audioOnly && <p className="object-editor-note">Director prepares a normalized WAV from the selected audio for the audio analyzers.</p>}
          <DirectorShort key={recordingId} registry={registry} contentId={contentId} recordingId={recordingId}
            audioOnly={audioOnly} duration={duration} position={position}
            range={shortRange} setRange={setShortRange} seek={seek} onSaved={onTracksSaved}
            analysisList={analysisList} harmonyList={harmonyList} runHost={analysisRunHost} controlsHost={shortHost} renderHost={renderHost}
            videoType={videoType} setVideoType={setVideoType} captionStyle={captionStyle} setCaptionStyle={setCaptionStyle}
            creditsText={creditsText} orientation={orientation} resolution={resolution} outputFileIds={outputFileIds} settingsBusy={settingsBusy}
            gpuRunning={gpuRunning} keyboardTrack={alignedKeyboardTrack}
            tracks={speechTracks.map(({ track }) => track).filter(({ id, revision }) =>
              activities[id]?.revision === revision && activities[id].recording?.fileId === recordingId)} />
      </DirectorRow>}
    {(scans.length > 0 || (speechTracks.length > 0 && !selectedSpeech) || activityFailure
      || (speechTracks.length === 0 && tracks.some(({ id, kind }) => kind === "speech" && activities[id]))) &&
    <DirectorRow title="Recording review">
      {recordingId ? <>
        {scans.length > 0 && <div className="director-operation">
          <label>Minimum time with little visual change
            <input type="text" value={minimumStillTime} placeholder="1:00.000" onChange={(event) => {
              setMinimumStillTime(event.target.value);
              setStillLimit(20);
            }} onBlur={() => setMinimumStillTime(normalizeDirectorTime(minimumStillTime))} />
          </label>
          {scans.map(({ file, scan, stillRanges, offset }) => <details key={file.fileId} open={file.fileId === recordingId}>
            <summary>{file.title || file.filename || `Video #${file.fileId}`} · {stillRanges.length} ranges</summary>
            {scan.crop && <p className="object-editor-note">
              Analyzed crop {scan.crop.width} × {scan.crop.height} at {scan.crop.x}, {scan.crop.y}.
            </p>}
            {stillRanges.length ? <ul>{stillRanges.slice(0, stillLimit).map(([start, end]) => {
              const range = `${timelineTime(start + (offset ?? 0))} to ${timelineTime(end + (offset ?? 0))} · ${timelineTime(end - start)} long`;
              return <li key={start}>{offset == null ? range
                : <button className="button button--quiet" type="button" onClick={() => seekForReview(start + offset)}>{range}</button>}
              </li>;
            })}</ul> : <p className="object-editor-note">No ranges meet this duration.</p>}
            {stillRanges.length > stillLimit && <button className="button button--quiet" type="button"
              onClick={() => setStillLimit((limit) => limit + 20)}>Show more ranges</button>}
          </details>)}
        </div>}
        {speechTracks.length > 0 && !selectedSpeech && <DirectorSpeechTranscript contentId={contentId} sources={speechTracks}
          player={media} seek={seek} onSaved={onTracksSaved} />}
        {speechTracks.length === 0 && tracks.some(({ id, kind }) => kind === "speech" && activities[id]) &&
          <p className="object-editor-note">Transcribe the recording’s extracted audio to review words in sync with the video.</p>}
        {activityFailure && <p className="object-editor-note" role="status">{activityFailure}</p>}
      </> : <p>Attach a video source to establish the recording clock.</p>}
    </DirectorRow>}
    <DirectorPunctuation contentId={contentId} tracks={tracks.filter(({ kind }) => kind === "speech")}
      alignedTracks={speechTracks} recordingRange={shortRange} onSaved={onTracksSaved} />
    <div className="director-actions" ref={setAnalysisRunHost} aria-live="polite" />
    </section>
  </>;
}

function Timeline({ duration, position, groups, sources, seek, shortRange, setShortRange, setPoint, seekControls, playbackFocus, shortcutsActive, audioPlayback, audioOnly }: {
  duration: number; position: number; groups: LaneGroup[]; sources: TimelineSources; seekControls: ReactNode;
  audioPlayback: ReactNode; audioOnly: boolean;
  seek: (time: number) => void; shortRange: ShortRange; setShortRange: (value: ShortRange) => void;
  setPoint: SetSelectionPoint;
  playbackFocus: PlaybackFocus; shortcutsActive: boolean;
}) {
  const timelineId = useId();
  const shortcutGuide = useRef<HTMLDivElement>(null);
  const [expandedLanes, setExpandedLanes] = useState<Set<string>>(() => new Set());
  const [zoom, setZoom] = useState<Range | null>(null);
  const [selection, setSelection] = useState<Range | null>(null);
  const drag = useRef<{ id: number; x: number; time: number; selecting: boolean } | null>(null);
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
  const timeAtPointer = (event: { currentTarget: HTMLButtonElement; clientX: number }) => {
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
  const visibleIn = Math.ceil(Math.max(0, left) / 1000) * 1000;
  const visibleOut = Math.floor(Math.min(duration, right) / 1000) * 1000;
  const [inPoint, outPoint] = shortRange;
  const hasBothPoints = inPoint != null && outPoint != null;
  const validPoints = hasBothPoints && inPoint < outPoint;

  function actionsFor(lane: Lane) {
    if (!lane.present) return null;
    if (lane.downloadHref) return <a href={lane.downloadHref}>Download {lane.label.toLowerCase()}</a>;
    if (lane.trackId || lane.key.startsWith("file:")) return sources.actions(lane);
    return null;
  }
  function expandable(lane: Lane) {
    return Boolean(lane.children?.length || lane.present && (lane.downloadHref || lane.trackId || lane.key.startsWith("file:")));
  }
  const search = sources.search;
  function matchesSearch(lane: Lane) {
    if (!search) return true;
    if (lane.trackId != null) return search.trackIds.has(lane.trackId);
    const job = /^(?:ocr|harmony|analysis):(\d+)/u.exec(lane.key);
    return Boolean(job && search.jobIds.has(Number(job[1])));
  }
  const visibleGroups = search ? groups.map((group) => ({
    ...group,
    lanes: group.lanes.flatMap((lane) => {
      if (matchesSearch(lane)) return [lane];
      const children = lane.children?.filter(matchesSearch);
      return children?.length ? [{ ...lane, children }] : [];
    }),
  })).filter(({ lanes }) => lanes.length > 0) : groups;
  const expandableKeys = visibleGroups.flatMap(({ lanes }) =>
    lanes.flatMap((lane) => [lane, ...(lane.children ?? [])]))
    .filter(expandable).map(({ key }) => key);
  function renderLane(lane: Lane) {
    const { key, label, detail, ranges, coverage, method, present, children, uploadKind, track } = lane;
    const description = [track?.label, detail].filter(Boolean).join(" · ");
    const expanded = expandedLanes.has(key);
    const childId = `${timelineId}-${key}`;
    return <div className="director-timeline-lane" key={key}>
      <div className="director-timeline-lane-label">
        {expandable(lane) ? <button type="button" className="director-lane-toggle" aria-label={`${label} details${description ? ` · ${description}` : ""}`}
          aria-expanded={expanded} aria-controls={childId} onClick={() => setExpandedLanes((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
          })}><span aria-hidden="true">▸</span></button> : <span className="director-lane-toggle-space" aria-hidden="true" />}
        <SourceStatus method={method} present={present} source={label}
          onUpload={!present && uploadKind ? () => sources.onUpload(uploadKind) : undefined} />
        <div><span>{label}</span>
          {track ? <div className="director-track-description">{sources.title(track)}
            {detail && <small>{detail}</small>}
          </div> : detail && <small>{detail}</small>}
        </div>
      </div>
      <button type="button" className="director-timeline-bar" disabled={duration <= 0}
        aria-label={`Seek in ${label}${description ? ` · ${description}` : ""}`}
        {...playbackFocus}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.currentTarget.focus({ preventScroll: true });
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
          else if (target.range[0] < target.range[1]) setZoom(target.range);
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
          {validPoints && inPoint < right && outPoint > left &&
            <i className="director-timeline-short" style={bandStyle(inPoint, outPoint)} />}
          {shortRange.map((time, index) => time != null && time >= left && time <= right &&
            <i key={index} className="director-timeline-mark" data-point={index === 0 ? "in" : "out"}
              style={{ left: `clamp(0px, ${percent(time)}%, calc(100% - 2px))` }} />)}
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
    {seekControls && <div className="director-timeline-tools director-seek-tools">
      {seekControls}
      <button className="button button--quiet" type="button" disabled={inPoint == null}
        onClick={() => { if (inPoint != null) seek(inPoint); }}>Go to In point</button>
      <button className="button button--quiet" type="button" disabled={outPoint == null}
        onClick={() => { if (outPoint != null) seek(outPoint); }}>Go to Out point</button>
      {zoomed && <button className="button button--quiet" type="button" onClick={() => setZoom(null)}>Full recording</button>}
      <div className="director-shortcut-status">
        <details className="director-playback-shortcuts" onToggle={(event) => {
          if (event.currentTarget.open) shortcutGuide.current?.focus({ preventScroll: true });
        }}>
          <summary className="button button--quiet">Playback shortcuts</summary>
          <div ref={shortcutGuide} tabIndex={-1} role="region" aria-label="Playback shortcut guide" {...playbackFocus}>
            <p>Click the player, ruler, or a track bar to use these keys.</p>
            <dl>
              <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Back or forward by the skip interval</dd>
              <dt><kbd>Space</kbd></dt><dd>Play or pause</dd>
              {!audioOnly && <>
                <dt><kbd>,</kbd> <kbd>.</kbd></dt><dd>Back or forward one frame while paused</dd>
                <dt><kbd>&lt;</kbd> <kbd>&gt;</kbd></dt><dd>Back or forward five frames while paused</dd>
              </>}
              <dt><kbd>I</kbd> <kbd>O</kbd></dt><dd>Set the In or Out point at the playhead</dd>
            </dl>
          </div>
        </details>
        <small className="director-shortcut-indicator" data-active={shortcutsActive} role="status">
          {shortcutsActive ? "Shortcuts active" : "Shortcuts inactive"}
        </small>
      </div>
    </div>}
    {duration > 0 && <div>
      <div className="director-timeline-tools director-range-tools" role="group" aria-label="Time range">
        <strong>Time range</strong>
        {(["In", "Out"] as const).map((label, index) => {
          const edge = index === 0 ? 0 : 1;
          const time = shortRange[edge];
          return <div className="director-range-bound" key={label}>
            <label>{label}<DirectorTimeInput milliseconds={time == null ? null : time / 1000} maximum={duration / 1000}
              onChange={(value) => setPoint(edge, value == null ? null : value * 1000)} /></label>
            <button className="button button--quiet" type="button" aria-label={`Set ${label} at playhead`}
              aria-keyshortcuts={label === "In" ? "I" : "O"} onClick={() => setPoint(edge)}>
              Set {label} <kbd>{label === "In" ? "I" : "O"}</kbd>
            </button>
          </div>;
        })}
        <button className="button" type="button" disabled={!validPoints || (inPoint === left && outPoint === right)}
          onClick={() => { if (validPoints) setZoom([inPoint, outPoint]); }}>Show range</button>
        {zoomed && visibleIn < visibleOut && (visibleIn !== inPoint || visibleOut !== outPoint) &&
          <button className="button button--quiet" type="button" onClick={() => setShortRange([visibleIn, visibleOut])}>
            Set In/Out to visible range
          </button>}
      </div>
      {hasBothPoints && !validPoints && <p className="inline-error" role="status">In must be earlier than Out.</p>}
    </div>}
    <div className="director-timeline-tools">{sources.controls}</div>
    <div className="director-timeline-tools">
      <button className="button button--quiet" type="button" disabled={!expandableKeys.length || expandableKeys.every((key) => expandedLanes.has(key))}
        onClick={() => setExpandedLanes(new Set(expandableKeys))}>Expand all</button>
      <button className="button button--quiet" type="button" disabled={!expandableKeys.some((key) => expandedLanes.has(key))}
        onClick={() => setExpandedLanes(new Set())}>Collapse all</button>
    </div>
    {duration > 0 && <button type="button" className="director-timeline-labels" aria-label="Timeline ruler"
      {...playbackFocus} onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        if (event.detail > 0) seek(timeAtPointer(event));
      }}><span>{timelineTime(left)}</span><span>{timelineTime(right)}</span></button>}
    {search && !visibleGroups.length && <p role="status">No matching timeline tracks.</p>}
    {visibleGroups.map(({ title, lanes }) => <section className="director-timeline-group" aria-label={title} key={title}>
      <h3>{title}</h3>
      {lanes.map(renderLane)}
    </section>)}
    {audioPlayback}
  </div>;
}

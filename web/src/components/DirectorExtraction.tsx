import { formatDirectorTime } from "../director-time";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, downloadAuthenticated } from "../api";
import { pendingStatus, syncUrl, type KeyboardSyncJobs, type SyncJob, type TimelineFile } from "./DirectorCleanup";

type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Rectangle = Point & Size;
type Crop = Rectangle & { sourceWidth: number; sourceHeight: number };
type ActivityReport = { version: 1; coverageMs: [number, number]; stillRangesMs?: [number, number][] };
export type VideoActivity = {
  sourceFileId: number; crop: Crop | null; coverageMs: [number, number]; stillRangesMs: [number, number][];
};
type SourceFile = { fileId: number; title?: string | null; originalFilename: string | null };
type Extraction = {
  id: number; status: "queued" | "preparing" | "rendering" | "complete" | "error" | "cancelled";
  sourceFilename: string; sourceFileId: number; crop: Crop | null; screenCrop: Crop | null;
  cropTitle?: string | null; screenCropTitle?: string | null;
  error: string | null; faceFileId: number | null; screenFileId: number | null; audioFileId: number | null;
  trackId: number | null; transcriptionError: string | null;
  videoActivity: ActivityReport | null; videoActivityError: string | null;
  videoActivityFiles?: (ActivityReport & Pick<VideoActivity, "sourceFileId" | "crop">)[];
  timing: { width?: number; height?: number; downloadMs: number; extractMs: number } | null;
  audioNormalization?: { integratedLufs: number | null; gainDb: number; targetLufs: number } | null;
};
const endpoint = "/api/director/extractions";
const pending = (job: Extraction) => ["queued", "preparing", "rendering"].includes(job.status);
const labels = { queued: "Queued", preparing: "Submitting to RunPod", rendering: "On RunPod",
  complete: "Complete", error: "Failed", cancelled: "Cancelled" };
const even = (value: number) => Math.floor(value / 2) * 2;
const firstCropLabel = "Crop 1";
const secondCropLabel = "Crop 2";

function activityFiles(job: Extraction) {
  return job.videoActivityFiles ?? (job.videoActivity ? [{ ...job.videoActivity, sourceFileId: job.sourceFileId, crop: job.crop }] : []);
}

function sameCrop(saved: Crop | null, selected: Crop | null) {
  if (!saved || !selected) return saved === selected;
  return saved.x === selected.x && saved.y === selected.y && saved.width === selected.width && saved.height === selected.height
    && saved.sourceWidth === selected.sourceWidth && saved.sourceHeight === selected.sourceHeight;
}

function rectangle(a: Point, b: Point): Rectangle {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

type CropView = "face" | "screen";

function CropPicker({ src, remote, dualCrop, onChange }: {
  src: string; remote: boolean; dualCrop: boolean; onChange: (view: CropView, crop: Crop | null) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const anchor = useRef<Point | null>(null);
  const captureOnSeek = useRef(false);
  const [still, setStill] = useState<{ url: string; time: number } | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [selectedView, setSelectedView] = useState<CropView>("face");
  const [rectangles, setRectangles] = useState<Partial<Record<CropView, Rectangle>>>({});
  const view = dualCrop ? selectedView : "face";
  const crop = rectangles[view];
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");

  const capture = () => {
    const element = video.current;
    if (!element || element.readyState < 2 || !element.videoWidth) return;
    element.pause();
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(960, element.videoWidth);
    canvas.height = Math.max(1, Math.round(canvas.width * element.videoHeight / element.videoWidth));
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No video canvas");
      context.drawImage(element, 0, 0, canvas.width, canvas.height);
      setStill({ url: canvas.toDataURL("image/jpeg", .88), time: element.currentTime });
      setSize({ width: element.videoWidth, height: element.videoHeight });
      setError("");
    } catch {
      setError(remote ? "Could not sample the R2 preview. Check the bucket’s GET CORS rule or select the local recording."
        : "This browser could not capture a frame from the recording.");
    }
  };

  const sample = (seconds: number) => {
    const element = video.current;
    if (!element) return;
    const time = Math.min(Math.max(0, duration - .1), seconds);
    element.pause();
    if (Math.abs(element.currentTime - time) < .01 && !element.seeking) capture();
    else {
      captureOnSeek.current = true;
      element.currentTime = time;
    }
  };

  const update = (next: Rectangle) => {
    setRectangles((previous) => ({ ...previous, [view]: next }));
    if (!size || next.x < 0 || next.y < 0 || next.width < 2 || next.height < 2
      || next.x + next.width > size.width || next.y + next.height > size.height
      || Object.values(next).some((value) => !Number.isInteger(value) || value % 2)) {
      onChange(view, null);
    } else onChange(view, { ...next, sourceWidth: size.width, sourceHeight: size.height });
  };

  const position = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: even(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * (size?.width ?? 0)),
      y: even(Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) * (size?.height ?? 0)),
    };
  };

  return <div className="director-crop">
    <video ref={video} crossOrigin={remote ? "anonymous" : undefined} src={src} controls playsInline preload={remote ? "metadata" : "auto"}
      aria-label="Source recording preview"
      onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
      onLoadedData={() => { if (!still) capture(); }}
      onSeeked={() => { if (captureOnSeek.current) { captureOnSeek.current = false; capture(); } }}
      onError={() => setError(remote ? "This R2 preview could not load. Check GET access for the Agent origin or select the local recording."
        : "This browser could not play the selected recording.")} />
    <div className="director-actions">
      <button className="button button--quiet" type="button" onClick={capture}>Use current frame</button>
      {duration > 0 && [10, duration / 4, duration / 2, 3 * duration / 4].map((time, i) =>
        <button className="button button--quiet" key={i} type="button" onClick={() => sample(time)}>
          {formatDirectorTime(Math.min(Math.max(0, duration - 0.1), time) * 1000)}
        </button>)}
    </div>
    {still && size && <>
      {dualCrop && <div className="director-actions" role="group" aria-label="Crop to edit">
        {(["face", "screen"] as const).map((target) => <button key={target} type="button"
          className={view === target ? "button" : "button button--quiet"} aria-pressed={view === target}
          onClick={() => setSelectedView(target)}>{target === "face" ? firstCropLabel : secondCropLabel}</button>)}
      </div>}
      <div className="director-crop-frame"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          anchor.current = position(event);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => { if (anchor.current) update(rectangle(anchor.current, position(event))); }}
        onPointerUp={(event) => {
          if (!anchor.current) return;
          update(rectangle(anchor.current, position(event)));
          anchor.current = null;
        }}
        onPointerCancel={() => { anchor.current = null; }}>
        <img src={still.url} alt={`Source frame at ${formatDirectorTime(still.time * 1000)}`} draggable={false} />
        {crop && <div className="director-crop-selection" style={{
          left: `${100 * crop.x / size.width}%`, top: `${100 * crop.y / size.height}%`,
          width: `${100 * crop.width / size.width}%`, height: `${100 * crop.height / size.height}%`,
        }} />}
      </div>
      <p className="object-editor-note">Draw a rectangle or enter its coordinates. The same crop applies across the recording.</p>
      <div className="director-crop-coordinates">
        {([["x", "Left"], ["y", "Top"], ["width", "Width"], ["height", "Height"]] as const).map(([field, label]) =>
          <label key={field}>{label} (px)<input type="number" min={field === "x" || field === "y" ? 0 : 2} step={2}
            value={crop?.[field] ?? ""} onChange={(event) => update({
              ...(crop ?? { x: 0, y: 0, width: even(size.width), height: even(size.height) }),
              [field]: event.target.valueAsNumber || 0,
            })} /></label>)}
      </div>
    </>}
    {error && <p className="inline-error" role="status">{error}</p>}
  </div>;
}

export function DirectorExtraction({ open, runHost, extractCrop, extractScreen, extractAudio, normalizeAudio, detectActivity, syncEnabled, keyboardTrack, keyboardSyncJobs, audioSources, videoSourceIds,
  localUrl, uploadedId, contentId, attachedId, onAttach, onOutputsSaved, onActivityChange, deletedTrackId }: {
  open: boolean; localUrl: string; uploadedId: number | null;
  runHost: HTMLDivElement | null;
  extractCrop: boolean; extractScreen: boolean; extractAudio: boolean; normalizeAudio: boolean; detectActivity: boolean;
  syncEnabled: boolean; keyboardTrack?: { id: number; revision: number };
  keyboardSyncJobs: KeyboardSyncJobs; audioSources: TimelineFile[]; videoSourceIds: number[];
  contentId?: number; attachedId: number | null; onAttach?: (fileId: number) => Promise<void>;
  onOutputsSaved?: () => Promise<void>; onActivityChange: (activity: VideoActivity[]) => void; deletedTrackId: number | null;
}) {
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [selectedFile, setSelectedFile] = useState<number | null>(null);
  const [remotePreview, setRemotePreview] = useState<{ fileId: number; url: string } | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [screenCrop, setScreenCrop] = useState<Crop | null>(null);
  const [cropTitle, setCropTitle] = useState("");
  const [screenCropTitle, setScreenCropTitle] = useState("");
  const [restrictActivity, setRestrictActivity] = useState(false);
  const [jobs, setJobs] = useState<Extraction[]>([]);
  const [savedActivityJobs, setSavedActivityJobs] = useState<{ id: number; fileId: number }[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  const submission = useRef<{ key: string; requestId: string; scans: { file: SourceFile; requestId: string }[] } | null>(null);
  const [selectedSyncAudio, setSelectedSyncAudio] = useState<{ recordingId: number; fileId: number | null } | null>(null);
  const mediaEnabled = extractCrop || extractAudio || detectActivity;
  const syncOnly = syncEnabled && !mediaEnabled;
  const needsCrop = extractCrop || (detectActivity && restrictActivity);
  const videoSourceKey = videoSourceIds.join(",");

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void api<{ configured: boolean; jobs: Extraction[]; sources: SourceFile[]; videoActivityJobs?: { id: number; fileId: number }[] }>(
      contentId ? `${endpoint}?contentId=${contentId}` : endpoint, options)
      .then((result) => {
        if (controller.signal.aborted) return;
        setConfigured(result.configured);
        setJobs(result.jobs);
        setFiles(result.sources);
        setSavedActivityJobs(result.videoActivityJobs ?? []);
      })
      .catch((caught) => { if (!controller.signal.aborted) setError(String(caught.message || caught)); });
    return () => controller.abort();
  }, [open, contentId, attachedId, deletedTrackId, videoSourceKey]);

  useEffect(() => { setSelectedFile(null); }, [localUrl, attachedId]);
  const remoteFileId = selectedFile ?? (localUrl ? null : attachedId);
  const cropSource = remoteFileId ?? localUrl;
  useEffect(() => { setCrop(null); setScreenCrop(null); }, [open, needsCrop, cropSource]);
  useEffect(() => {
    if (!open || !needsCrop || !remoteFileId) return;
    const controller = new AbortController();
    void api<{ url: string }>(`/api/files/${remoteFileId}/preview?delivery=url`, { signal: controller.signal })
      .then((result) => setRemotePreview({ fileId: remoteFileId, url: result.url }))
      .catch((caught) => { if (!controller.signal.aborted) setError(String(caught.message || caught)); });
    return () => controller.abort();
  }, [open, needsCrop, remoteFileId]);

  const activityJobs = new Map(savedActivityJobs.map(({ fileId, id }) => [fileId, id]));
  for (const job of jobs.filter(({ status }) => status === "complete")) {
    for (const { sourceFileId } of activityFiles(job)) {
      if (job.id > (activityJobs.get(sourceFileId) ?? 0)) activityJobs.set(sourceFileId, job.id);
    }
  }
  const activityKey = JSON.stringify([...activityJobs].sort(([left], [right]) => left - right));
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const load = async () => {
      const latest = new Map<number, number>(JSON.parse(activityKey));
      const ids = [...new Set(latest.values())];
      const activity: VideoActivity[] = [];
      for (let index = 0; index < ids.length && !controller.signal.aborted; index += 6) {
        const results = await Promise.allSettled(ids.slice(index, index + 6).map((id) =>
          api<{ job: Extraction }>(`${endpoint}/${id}`, { signal: controller.signal })));
        if (controller.signal.aborted) return;
        for (const result of results) {
          if (result.status === "rejected") { setError(String(result.reason)); continue; }
          const { job } = result.value;
          for (const { sourceFileId, crop, coverageMs, stillRangesMs } of activityFiles(job)) {
            if (stillRangesMs && latest.get(sourceFileId) === job.id) activity.push({ sourceFileId, crop, coverageMs, stillRangesMs });
          }
        }
      }
      if (!controller.signal.aborted) onActivityChange(activity);
    };
    void load();
    return () => controller.abort();
  }, [open, activityKey, onActivityChange]);

  const pendingIds = jobs.filter(pending).map(({ id }) => id).join(",");
  useEffect(() => {
    if (!open || !pendingIds) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async () => {
      const results = await Promise.allSettled(pendingIds.split(",").slice(0, 10).map((id) =>
        api<{ job: Extraction }>(`${endpoint}/${id}`, { signal: controller.signal })));
      if (controller.signal.aborted) return;
      const fresh = results.flatMap((result) => result.status === "fulfilled" ? [result.value.job] : []);
      setJobs((previous) => previous.map((job) => fresh.find(({ id }) => id === job.id) ?? job));
      if (fresh.some(({ status }) => status === "complete")) void onOutputsSaved?.();
      timer = window.setTimeout(() => void refresh(), 8000);
    };
    void refresh();
    return () => { controller.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [open, pendingIds, onOutputsSaved]);

  const sourceFileId = syncOnly ? attachedId : remoteFileId ?? uploadedId;
  const sourceUrl = remoteFileId ? (remotePreview?.fileId === remoteFileId ? remotePreview.url : "") : localUrl;
  const activityOnly = detectActivity && !extractCrop && !extractAudio && !syncEnabled;
  const canScanAttached = activityOnly && files.some(({ fileId }) => fileId === sourceFileId);
  const needsAttachment = Boolean(contentId && sourceFileId && sourceFileId !== attachedId && !canScanAttached);
  const syncTrack = syncEnabled ? keyboardTrack : undefined;
  const scanAllSources = detectActivity && selectedFile == null && sourceFileId === attachedId && (extractCrop || !restrictActivity);
  const additionalVideos = scanAllSources ? files.filter(({ fileId }) => fileId !== sourceFileId && videoSourceIds.includes(fileId)) : [];
  const alignedAudio = sourceFileId != null && sourceFileId === attachedId
    ? audioSources.filter(({ sourceOffsetMs, sourceVideoFileId }) =>
      sourceOffsetMs != null && (sourceVideoFileId == null || sourceVideoFileId === sourceFileId)) : [];
  const chosenAudio = selectedSyncAudio?.recordingId === sourceFileId ? selectedSyncAudio.fileId : undefined;
  const audioFileId = alignedAudio.length > 1 && (chosenAudio === null || alignedAudio.some(({ fileId }) => fileId === chosenAudio))
    ? chosenAudio : alignedAudio[0]?.fileId ?? null;
  const workerReady = syncOnly ? keyboardSyncJobs.data?.configured : configured;
  const syncPending = keyboardSyncJobs.data?.jobs.some((job) => pendingStatus.has(job.status));
  const completed = jobs.filter((job) => job.status === "complete" && job.sourceFileId === sourceFileId);
  const firstTitle = cropTitle.trim() || firstCropLabel;
  const secondTitle = screenCropTitle.trim() || secondCropLabel;
  const savedCropTitle = (selected: Crop | null) => {
    if (!selected) return null;
    for (const job of completed) {
      if (job.faceFileId != null && sameCrop(job.crop, selected)) return job.cropTitle || firstCropLabel;
      if (job.screenFileId != null && sameCrop(job.screenCrop, selected)) return job.screenCropTitle || secondCropLabel;
    }
    return null;
  };
  const completedSteps = [
    extractCrop && savedCropTitle(crop),
    extractScreen && savedCropTitle(screenCrop),
    extractAudio && completed.some((job) => job.audioFileId != null && Boolean(job.audioNormalization) === normalizeAudio) && "audio extraction",
    detectActivity && completed.some((job) => activityFiles(job).some((scan) => scan.sourceFileId === sourceFileId
      && sameCrop(scan.crop, restrictActivity && !extractCrop ? crop : null))) && "video activity detection",
    syncTrack && keyboardSyncJobs.data?.jobs.some((job) => job.status === "complete" && job.alignmentSaved
      && job.sourceFileId === sourceFileId && job.trackId === syncTrack.id && job.trackRevision === syncTrack.revision) && "keyboard sync",
  ].filter(Boolean);
  const completedLabel = completedSteps.join(", ");
  const selectedStepCount = [extractCrop, extractScreen, extractAudio, detectActivity, syncEnabled].filter(Boolean).length;
  const complete = selectedStepCount > 0 && completedSteps.length === selectedStepCount;
  const canStart = workerReady && (!syncEnabled || (syncTrack && keyboardSyncJobs.data)) && (!needsCrop || crop) && (!extractScreen || screenCrop) && sourceFileId
    && !busy && !pendingIds && !(syncEnabled && syncPending) && !needsAttachment;
  async function start() {
    if (!canStart) return;
    if (completedLabel && !window.confirm(`Already saved for this source: ${completedLabel}. Continue with all checked operations?`)) return;
    setBusy(true);
    setError("");
    const input = syncOnly ? { sourceFileId, contentId, trackId: syncTrack?.id, audioFileId, autoAlignKeyboard: true }
      : { sourceFileId, contentId, crop: needsCrop ? crop : null, extractCrop, extractAudio, normalizeAudio, detectActivity,
        ...(extractCrop && { cropTitle: firstTitle }),
        ...(extractScreen && { screenCrop, screenCropTitle: secondTitle }),
        keyboardTrackId: syncTrack?.id ?? null, autoAlignKeyboard: Boolean(syncTrack),
        ...(syncTrack && !extractAudio && { syncAudioFileId: audioFileId }) };
    const key = JSON.stringify({ ...input, trackRevision: syncTrack?.revision });
    if (submission.current?.key !== key) submission.current = { key, requestId: crypto.randomUUID(),
      scans: additionalVideos.map((file) => ({ file, requestId: crypto.randomUUID() })) };
    const request = submission.current;
    try {
      const options = { method: "POST", body: JSON.stringify({ requestId: request.requestId, ...input }) };
      if (syncOnly) {
        const { job } = await api<{ job: SyncJob }>(syncUrl, options);
        keyboardSyncJobs.setData((data) => data && { ...data, jobs: [job, ...data.jobs.filter(({ id }) => id !== job.id)] });
      } else {
        const { job } = await api<{ job: Extraction }>(endpoint, options);
        setJobs((previous) => [job, ...previous.filter(({ id }) => id !== job.id)]);
        if (job.status === "complete") void onOutputsSaved?.();
        if (syncTrack) void keyboardSyncJobs.reload();
        const failures: string[] = [];
        for (const { file, requestId } of request.scans) {
          try {
            const { job: scan } = await api<{ job: Extraction }>(endpoint, {
              method: "POST", body: JSON.stringify({ requestId, contentId, sourceFileId: file.fileId,
                extractCrop: false, extractAudio: false, detectActivity: true }),
            });
            setJobs((previous) => [scan, ...previous.filter(({ id }) => id !== scan.id)]);
            if (scan.status === "complete") void onOutputsSaved?.();
          } catch (caught) {
            failures.push(`${file.title || file.originalFilename || `Video #${file.fileId}`} · ${caught instanceof Error ? caught.message : String(caught)}`);
          }
        }
        if (failures.length) throw new Error(failures.join(" "));
        if (job.status !== "error" && job.status !== "cancelled") {
          if (extractCrop) setCropTitle("");
          if (extractScreen) setScreenCropTitle("");
        }
      }
      submission.current = null;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  }

  return <div className="director-operation">
    {(mediaEnabled || syncEnabled) && <>
    {mediaEnabled && files.length > 0 && <label>Video source<select value={selectedFile ?? ""}
      onChange={(event) => {
        setSelectedFile(Number(event.target.value) || null); setError("");
      }}>
      <option value="">{localUrl ? "Use selected video" : attachedId ? "Use main source video" : "Choose an attached video"}</option>
      {files.map((file) => <option key={file.fileId} value={file.fileId}>
        #{file.fileId} {file.title || file.originalFilename || "Video"}
      </option>)}
    </select></label>}
    {needsAttachment && sourceFileId && onAttach && <div className="director-actions">
      <button type="button" className="button button--quiet" disabled={attaching} onClick={async () => {
        setAttaching(true);
        try { await onAttach(sourceFileId); } finally { setAttaching(false); }
      }}>{attachedId ? "Set as main source video" : "Attach video"}</button>
    </div>}
    {detectActivity && !extractCrop && <label className="object-editor-check"><input type="checkbox" checked={restrictActivity}
      onChange={(event) => setRestrictActivity(event.target.checked)} />Use a crop for activity detection</label>}
    {detectActivity && <p className="object-editor-note">{scanAllSources
      ? "Scan each attached source video and any new crops for visual changes."
      : extractCrop ? "Scan the recording and each new crop for visual changes."
        : needsCrop ? "Scan the selected region for visual changes." : "Scan the full source frame for visual changes."}</p>}
    {extractCrop && <label>Crop 1 title
      <input type="text" maxLength={200} placeholder={firstCropLabel} value={cropTitle} disabled={busy}
        onChange={(event) => setCropTitle(event.target.value)} />
    </label>}
    {extractScreen && <label>Crop 2 title
      <input type="text" maxLength={200} placeholder={secondCropLabel} value={screenCropTitle} disabled={busy}
        onChange={(event) => setScreenCropTitle(event.target.value)} />
    </label>}
    {open && needsCrop && sourceUrl && <CropPicker key={cropSource} src={sourceUrl} remote={Boolean(remoteFileId)} dualCrop={extractScreen}
      onChange={(view, next) => { if (view === "screen") setScreenCrop(next); else setCrop(next); }} />}
    {workerReady === false && <p className="object-editor-note">
      Set up the RunPod CPU endpoint to run this pass.
    </p>}
    {syncEnabled && !extractAudio && alignedAudio.length > 1 && sourceFileId != null && <label>Audio for tap matching
      <select value={audioFileId ?? ""} onChange={(event) => {
        setSelectedSyncAudio({ recordingId: sourceFileId, fileId: Number(event.target.value) || null });
      }}>
        {alignedAudio.map(({ fileId, title, filename }) => <option key={fileId} value={fileId}>{title || filename || `Audio #${fileId}`}</option>)}
        <option value="">Audio in the main source video</option>
      </select>
    </label>}
    {syncEnabled && !extractAudio && alignedAudio.length <= 1 && sourceFileId && <p className="object-editor-note">
      Audio for tap matching: {alignedAudio[0] ? alignedAudio[0].title || alignedAudio[0].filename || `Audio #${alignedAudio[0].fileId}` : "Audio in the main source video"}
    </p>}
    {syncOnly && !attachedId && <p className="object-editor-note">Attach a main source video to find tap patterns.</p>}
    {mediaEnabled && localUrl && !sourceFileId && <p className="object-editor-note">Upload the selected MP4 before running the pass.</p>}
    {runHost && createPortal(<>
      {completedLabel && <span role="status">{complete ? "Extraction complete" : "Already saved"} · {completedLabel}</span>}
      <button className={complete ? "button button--quiet" : "button"} type="button" disabled={!canStart} onClick={() => void start()}>
        {busy ? "Submitting…" : pendingIds || (syncEnabled && syncPending) ? "CPU extraction in progress…"
          : complete ? "Rerun CPU extraction…" : completedLabel ? "Run CPU extraction…" : "Run CPU extraction"}
      </button>
    </>, runHost)}
    </>}
    {(pendingIds || syncPending) && <p className="director-status-note" role="status">
      {pendingIds ? "CPU pass in progress." : "Keyboard sync in progress."}
    </p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {jobs.length > 0 && <ul className="director-jobs" aria-label="Media extraction jobs" aria-live="polite">{jobs.map((job) => {
      const hasOutputs = job.faceFileId != null || job.screenFileId != null || job.audioFileId != null;
      const expanded = open && preview === job.id;
      const message = job.error || (job.transcriptionError ? `Transcription failed. ${job.transcriptionError}` : "");
      const activity = activityFiles(job);
      const firstOutputTitle = job.cropTitle || firstCropLabel;
      const secondOutputTitle = job.screenCropTitle || secondCropLabel;
      return <li key={job.id}>
        <div className="director-job-row">
          <strong className="director-job-source" title={job.sourceFilename}>#{job.id} {job.sourceFilename}</strong>
          <span className="director-job-status" data-status={job.status}>{labels[job.status]}</span>
          <div className="director-job-detail">
            {message ? <span className="director-job-note" title={message}>{message}</span> : job.timing && <span className="director-job-note">
              {job.timing.width != null && `${firstOutputTitle} · ${job.timing.width} × ${job.timing.height} · `}
              {job.screenCrop && `${secondOutputTitle} · ${job.screenCrop.width} × ${job.screenCrop.height} · `}
              R2 download {formatDirectorTime(job.timing.downloadMs)} · extraction {formatDirectorTime(job.timing.extractMs)}
            </span>}
            {activity.length > 0 && <span className="director-job-note">Video activity saved · {activity.length > 1
              ? `${activity.length} videos` : activity[0].crop ? "Selected crop" : "Full frame"}</span>}
            {job.videoActivityError && <span className="director-job-note" title={job.videoActivityError}>
              Video activity · {job.videoActivityError}
            </span>}
            {open && hasOutputs && <button type="button" className="director-job-toggle" aria-expanded={expanded}
              onClick={() => setPreview(expanded ? null : job.id)}>{expanded ? "Hide outputs" : "Preview outputs"}</button>}
          </div>
        </div>
        {expanded && hasOutputs && <div className="director-job-outputs">
          <div className="director-actions">
            {job.trackId && job.trackId !== deletedTrackId && contentId && <a href={`/api/content-items/${contentId}/metadata-tracks/${job.trackId}/data`}>Download timed transcript</a>}
            {job.faceFileId != null && <button type="button" className="button button--quiet" onClick={() =>
              void downloadAuthenticated(`/api/files/${job.faceFileId}/download`, "crop-1.mp4")
                .catch((caught) => setError(String(caught.message || caught)))}>
              Download {firstOutputTitle}
            </button>}
            {job.screenFileId != null && <button type="button" className="button button--quiet" onClick={() =>
              void downloadAuthenticated(`/api/files/${job.screenFileId}/download`, "crop-2.mp4").catch((caught) => setError(String(caught.message || caught)))}>
              Download {secondOutputTitle}
            </button>}
            {job.audioFileId != null && <button type="button" className="button button--quiet" onClick={() =>
              void downloadAuthenticated(`/api/files/${job.audioFileId}/download`, "audio.wav").catch((caught) => setError(String(caught.message || caught)))}>
              Download audio
            </button>}
          </div>
          {job.faceFileId != null && <video controls playsInline preload="metadata" aria-label={firstOutputTitle}
            src={`/api/files/${job.faceFileId}/preview`} />}
          {job.screenFileId != null && <video controls playsInline preload="metadata" aria-label={secondOutputTitle}
            src={`/api/files/${job.screenFileId}/preview`} />}
          {job.audioFileId != null && <audio controls preload="metadata" aria-label="Extracted audio" src={`/api/files/${job.audioFileId}/preview`} />}
          {job.audioNormalization && <p className="object-editor-note">{job.audioNormalization.integratedLufs == null
            ? "No measurable loudness. Audio gain stayed at 0 dB."
            : `Measured ${job.audioNormalization.integratedLufs} LUFS · ${job.audioNormalization.gainDb > 0 ? "+" : ""}${job.audioNormalization.gainDb} dB gain`}</p>}
        </div>}
      </li>;
    })}</ul>}
  </div>;
}

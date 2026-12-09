import { useCallback, useMemo, useEffect, useRef, useState, type ReactNode } from "react";
import { uploadDirectorSource } from "../r2-multipart";
import { DirectorExtraction, type VideoActivity } from "./DirectorExtraction";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorKeyboardFileExtraction, DirectorRow, DirectorTextImport, DirectorTrackDelete, DirectorTrackRow, trackKinds, type DirectorTrackList } from "./DirectorMetadata";
import { syncUrl, type SyncJob, type SourceUploadKind, type SourceLaneActions } from "./DirectorCleanup";
import { DirectorScreenOcr, useDirectorScreenOcrJobs } from "./DirectorScreenOcr";
import { DirectorPlan } from "./DirectorPlan";

type DirectorFile = {
  fileId: number; role: string; title: string | null; filename: string | null; mediaKind: string;
  byteSize: number | null; durationMs: number | null; sourceOffsetMs: number | null; screenCrop?: boolean; uploadedVideo?: boolean;
  sourceVideoFileId?: number;
};
export type DirectorContent = { id: number; title: string; groupName: string; sequence: number | null; primaryFileId: number | null };
const sourceLabels = {
  recording: { name: "Video file (MP4)", button: "Upload video", accept: ".mp4,video/mp4" },
  face: { name: "Face video (MP4)", button: "Upload face video", accept: ".mp4,video/mp4" },
  screen: { name: "Screen capture video (MP4)", button: "Upload screen video", accept: ".mp4,video/mp4" },
  audio: { name: "Audio file (WAV, MP3, or M4A)", button: "Add audio", accept: ".wav,.mp3,.m4a" },
};
type VideoMetadata = { durationMs: number; width: number; height: number };

function readVideoMetadata(file: File, signal: AbortSignal) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  return new Promise<VideoMetadata>((resolve, reject) => {
    const error = () => reject(new Error("Could not read the MP4 duration and frame size."));
    const abort = () => reject(signal.reason);
    video.preload = "metadata";
    video.addEventListener("error", error, { once: true });
    video.addEventListener("loadedmetadata", () => {
      const durationMs = Math.round(video.duration * 1000);
      if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || !video.videoWidth || !video.videoHeight) { error(); return; }
      resolve({ durationMs, width: video.videoWidth, height: video.videoHeight });
    }, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    video.src = url;
  }).finally(() => {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  });
}

function sourceSize(bytes: number | null) {
  if (bytes == null) return "Size unavailable";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function sourceDuration(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const fields = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return (fields[0] ? fields : fields.slice(1)).map((field) => String(field).padStart(2, "0")).join(":");
}

function SourceDetails({ title, href, downloadLabel, byteSize, duration, action, children }: {
  title: string; href: string; downloadLabel: string; byteSize: number | null; duration?: string; action?: ReactNode; children?: ReactNode;
}) {
  return <div className="director-source-facts">
    <div className="director-source-heading">
      <h4>{title}</h4>
      <span>{sourceSize(byteSize)}</span>
      {duration && <span>{duration}</span>}
    </div>
    <div className="director-actions"><a href={href}>{downloadLabel}</a>{action}</div>
    {children}
  </div>;
}

function SourceFileDetails({ file, title, onRenamed, actions, children }: {
  file: DirectorFile; title: string; onRenamed: (fileId: number, name: string) => void; actions: ReactNode; children?: ReactNode;
}) {
  const [detected, setDetected] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const displayName = file.title && file.title !== file.filename ? file.title : null;
  const downloadLabel = `Download ${displayName ?? title.toLowerCase()}`;
  const duration = file.durationMs ?? detected;
  const Media = file.mediaKind === "video" ? "video" : file.mediaKind === "audio" ? "audio" : null;
  const durationLabel = duration != null ? sourceDuration(duration)
    : Media && !failed ? "Reading duration…"
      : Media || file.role === "keyboard_capture" ? "Duration unavailable" : undefined;
  return <SourceDetails title={title} href={`/api/files/${file.fileId}/download`}
    downloadLabel={downloadLabel} byteSize={file.byteSize} duration={durationLabel} action={<>{draft == null && <button className="button button--quiet" type="button"
      aria-label={`Rename ${displayName ?? title.toLowerCase()}${file.filename ? ` (${file.filename})` : ""}`}
      onClick={() => setDraft(displayName ?? title)}>Rename</button>}{actions}</>}>
    {file.filename && <small className="object-editor-note">{file.filename}</small>}
    {children}
    {draft != null && <form className="director-actions" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !draft.trim()) return;
        setSaving(true);
        setError("");
        try {
          const { file: saved } = await api<{ file: { title: string } }>(`/api/files/${file.fileId}`, {
            method: "PATCH", body: JSON.stringify({ title: draft.trim() }),
          });
          onRenamed(file.fileId, saved.title);
          setDraft(null);
        } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
        finally { setSaving(false); }
      }}>
      <label>Display name<input autoFocus required maxLength={200} disabled={saving} value={draft}
        onChange={(event) => setDraft(event.target.value)} /></label>
      <button className="button button--quiet" type="submit" disabled={saving || !draft.trim()}>{saving ? "Saving…" : "Save name"}</button>
      <button className="button button--quiet" type="button" disabled={saving}
        onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
    </form>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {Media && duration == null && !failed && <Media hidden preload="metadata" src={`/api/files/${file.fileId}/preview`}
      onError={() => setFailed(true)} onLoadedMetadata={(event) => {
        const length = event.currentTarget.duration;
        if (Number.isFinite(length) && length > 0) setDetected(Math.round(length * 1000));
        else setFailed(true);
      }} />}
  </SourceDetails>;
}

function DirectorSourceUpload({ kind, replacing = false, onSelect, onSaved }: {
  kind: keyof typeof sourceLabels;
  replacing?: boolean;
  onSelect?: (file: File | null) => void;
  onSaved?: (id: number, metadata?: VideoMetadata) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null);
  const busy = progress !== null;
  const labels = sourceLabels[kind];
  useEffect(() => () => controller.current?.abort(), []);

  async function upload() {
    if (!file || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setMessage("");
    setProgress(0);
    try {
      const separate = kind === "face" || kind === "screen";
      const metadata = separate ? await readVideoMetadata(file, current.signal) : undefined;
      const result = await uploadDirectorSource(file, separate ? "recording" : kind, {
        signal: current.signal,
        onProgress: (bytes, total) => setProgress(bytes / total),
      });
      setSavedId(result.fileId);
      onSaved?.(result.fileId, metadata);
    } catch (error) {
      setMessage(current.signal.aborted
        ? "Upload paused. Select Resume upload to continue."
        : error instanceof Error ? error.message : "Upload failed.");
    } finally {
      controller.current = null;
      setProgress(null);
    }
  }

  return <div className="coding-session-source">
    <label>{labels.name}
      <input type="file" disabled={busy}
        accept={labels.accept}
        onChange={(event) => {
          const selected = event.target.files?.[0] ?? null;
          setFile(selected);
          setSavedId(null);
          setMessage("");
          onSelect?.(selected);
        }} />
    </label>
    {file && savedId === null && <div className="coding-session-source-actions">
      {busy
        ? <button className="button button--quiet" type="button" onClick={() => controller.current?.abort()}>Pause upload</button>
        : <button className="button button--quiet" type="button" onClick={() => void upload()}>
          {message ? "Resume upload" : replacing ? "Replace main source video" : labels.button}
        </button>}
    </div>}
    {busy && <progress value={progress} max={1} aria-label={`Uploading ${kind}`} />}
    {message && <p className="object-editor-note" role="status">{message}</p>}
    {savedId !== null && <p className="object-editor-note" role="status">Saved in Files as #{savedId}.</p>}
  </div>;
}

function isMediaUpload(kind: SourceUploadKind): kind is keyof typeof sourceLabels {
  return Object.hasOwn(sourceLabels, kind);
}

function DirectorFileDelete({ label, master, onDelete }: { label: string; master: boolean; onDelete: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!confirm) return <button type="button" className="button button--quiet" aria-label={`Delete ${label} from Director`}
    onClick={() => setConfirm(true)}>Delete</button>;
  return <section className="group-delete-confirmation" role="alertdialog" aria-label={`Confirm removal of ${label}`}>
    <p>Remove {label} from this item? The file stays in Files.{master && " Choose another master clock to resume playback."}</p>
    <div>
      <button type="button" className="button button--quiet" disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>Cancel</button>
      <button type="button" className="button button--danger" disabled={busy} onClick={async () => {
        setBusy(true);
        setError("");
        try { await onDelete(); } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
        finally { setBusy(false); }
      }}>{busy ? "Removing…" : "Remove source"}</button>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>;
}

export function CodingSessionEditor({ content }: { content: DirectorContent }) {
  const [uploadKind, setUploadKind] = useState<SourceUploadKind | null>(null);
  const uploadDialog = useRef<HTMLDialogElement>(null);
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [uploadedRecordingId, setUploadedRecordingId] = useState<number | null>(null);
  const [attachedId, setAttachedId] = useState(content.primaryFileId);
  const attachedFile = useRef(content.primaryFileId);
  const [attachError, setAttachError] = useState("");
  const attaching = useRef(false);
  const [videoSourceBusy, setVideoSourceBusy] = useState(false);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [unattachedVideos, setUnattachedVideos] = useState<Partial<Record<"face" | "screen", { fileId: number; metadata: VideoMetadata }>>>({});
  const [selectedAudio, setSelectedAudio] = useState<AudioSource | null>(null);
  const pendingAudio = useRef<File | null>(null);
  const [unattachedRecording, setUnattachedRecording] = useState<number | null>(null);
  const [unattachedAudio, setUnattachedAudio] = useState<number | null>(null);
  const [deletedTrackId, setDeletedTrackId] = useState<number | null>(null);
  const [detachedTrackIds, setDetachedTrackIds] = useState<number[]>([]);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [extractVideo, setExtractVideo] = useState(false);
  const [extractScreen, setExtractScreen] = useState(false);
  const [extractAudio, setExtractAudio] = useState(false);
  const [normalizeAudio, setNormalizeAudio] = useState(true);
  const [detectActivity, setDetectActivity] = useState(false);
  const [videoActivity, setVideoActivity] = useState<VideoActivity[]>([]);
  const [syncKeyboard, setSyncKeyboard] = useState(false);
  const [syncTrackId, setSyncTrackId] = useState<number | null>(null);
  const [preferredTerms, setPreferredTerms] = useState("");
  const vocabulary = useMemo(() => preferredTerms.split(/[\n,]/).map((term) => term.trim()).filter(Boolean), [preferredTerms]);
  const contentId = content.id;
  const tracksUrl = `/api/content-items/${contentId}/metadata-tracks`;
  const keyboardTextUrl = `/api/content-items/${contentId}/keyboard-text`;
  const sources = useApi<{ files: DirectorFile[]; personId: number }>(`/api/content-items/${contentId}/director-files`);
  const catalog = useApi<DirectorTrackList>(tracksUrl);
  const searchResults = useApi<DirectorTrackList>(query ? `${tracksUrl}?q=${encodeURIComponent(query)}` : null);
  const personId = sources.data?.personId;
  const vocabularyKey = personId == null ? null : `director-preferred-terms:${personId}`;
  useEffect(() => {
    if (vocabularyKey) setPreferredTerms(localStorage.getItem(vocabularyKey) ?? "");
  }, [vocabularyKey]);
  const files = sources.data?.files ?? [];
  const tracks = catalog.data?.tracks ?? [];
  const keyboardTracks = tracks.filter(({ kind }) => kind === "keyboard");
  const keyboardSyncJobs = useApi<{ configured: boolean; jobs: SyncJob[] }>(
    attachedId && keyboardTracks.length ? `${syncUrl}?contentId=${contentId}` : null,
  );
  const results = query ? searchResults : catalog;
  const visibleTracks = results.data?.tracks ?? [];
  const refreshAll = useCallback(async () => {
    await Promise.all([sources.reload(), catalog.reload(), searchResults.reload()]);
  }, [sources.reload, catalog.reload, searchResults.reload]);

  function closeUpload(kind: SourceUploadKind) {
    if (uploadDialog.current?.dataset.kind === kind) uploadDialog.current.close();
  }

  async function trackDeleted(id: number) {
    setDeletedTrackId(id);
    const withoutDeleted = (list: DirectorTrackList | null) =>
      list && { ...list, tracks: list.tracks.filter((track) => track.id !== id) };
    catalog.setData(withoutDeleted);
    searchResults.setData(withoutDeleted);
    await refreshAll();
  }

  async function attachRecording(fileId: number) {
    if (attaching.current) return;
    attaching.current = true;
    setAttachError("");
    try {
      await api(`/api/content-items/${contentId}/recording`, {
        method: "PUT", body: JSON.stringify({ fileId, previousFileId: attachedFile.current }),
      });
      setUnattachedRecording(null);
      attachedFile.current = fileId;
      setAttachedId(fileId);
      setSourceRevision((revision) => revision + 1);
      await sources.reload();
      closeUpload("recording");
    } catch (error) {
      setUnattachedRecording(fileId);
      setAttachError(error instanceof Error ? error.message : "Could not attach the recording.");
    } finally { attaching.current = false; }
  }

  async function changeVideoSource(fileId: number, action: "face" | "screen" | "clock" | "offset", values?: VideoMetadata | { offsetMs: number }) {
    // Uploads can finish together. Each source update has its own server-side transaction.
    setAttachError("");
    if (action === "clock" || action === "offset") setVideoSourceBusy(true);
    try {
      const result = await api<{ recordingId: number | null }>(`/api/content-items/${contentId}/director-video-source`, {
        method: "PUT", body: JSON.stringify({ fileId, action, recordingFileId: attachedFile.current, ...values }),
      });
      if (action === "clock") {
        attachedFile.current = result.recordingId;
        setAttachedId(result.recordingId);
        setRecording(null);
        setUploadedRecordingId(null);
      }
      if (action === "face" || action === "screen") {
        setUnattachedVideos((current) => ({ ...current, [action]: undefined }));
      }
      setSourceRevision((revision) => revision + 1);
      await sources.reload();
      if (action === "face" || action === "screen") closeUpload(action);
    } catch (error) {
      if ((action === "face" || action === "screen") && values && "durationMs" in values) {
        setUnattachedVideos((current) => ({ ...current, [action]: { fileId, metadata: values } }));
      }
      setAttachError(error instanceof Error ? error.message : "Could not save the video source.");
    } finally {
      if (action === "clock" || action === "offset") setVideoSourceBusy(false);
    }
  }

  async function attachAudio(fileId: number) {
    setUnattachedAudio(null);
    setAttachError("");
    try {
      await api(`/api/content-items/${contentId}/director-audio`, { method: "PUT", body: JSON.stringify({ fileId }) });
      setSelectedAudio({ fileId, originalFilename: pendingAudio.current?.name ?? null });
      await refreshAll();
      closeUpload("audio");
    } catch (error) {
      setUnattachedAudio(fileId);
      setAttachError(error instanceof Error ? error.message : "Could not attach the audio.");
    }
  }

  useEffect(() => {
    const url = recording ? URL.createObjectURL(recording) : "";
    setRecordingUrl(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [recording]);

  const distinctFiles = new Map<number, DirectorFile>();
  for (const file of files) {
    const previous = distinctFiles.get(file.fileId);
    if (!previous || (previous.role !== "face_crop" && file.role !== "primary")) distinctFiles.set(file.fileId, file);
  }
  const attachedFiles = [...distinctFiles.values()];
  const videoSources = attachedFiles.filter((file) =>
    file.mediaKind === "video" && (["recording", "face_crop", "primary"].includes(file.role) || file.fileId === attachedId))
    .sort((left, right) => Number(right.fileId === attachedId) - Number(left.fileId === attachedId));
  const audioSources = attachedFiles.filter((file) => file.mediaKind === "audio");
  const screenCrops = videoSources.filter((file) => file.screenCrop);
  const screenOcrJobs = useDirectorScreenOcrJobs(contentId, screenCrops.length > 0);
  const textFiles = attachedFiles.filter((file) => ["keyboard_capture", "transcript", "summary"].includes(file.role));
  const unprocessedKeyboardFiles = textFiles.filter(({ fileId, role }) => role === "keyboard_capture"
    && !tracks.some((track) => track.kind === "keyboard" && track.fileId === fileId));
  function openUpload(kind: SourceUploadKind) {
    setAttachError("");
    setUploadKind(kind);
    uploadDialog.current?.showModal();
  }

  async function removeFile(fileId: number) {
    const { recordingId } = await api<{ recordingId: number | null }>(`/api/content-items/${contentId}/director-files/${fileId}`, {
      method: "DELETE", body: JSON.stringify({ recordingFileId: attachedFile.current }),
    });
    if (attachedFile.current !== recordingId) {
      attachedFile.current = recordingId;
      setAttachedId(recordingId);
      setRecording(null);
      setUploadedRecordingId(null);
    }
    setSelectedAudio((current) => current?.fileId === fileId ? null : current);
    setDetachedTrackIds(tracks.filter((track) => track.fileId === fileId).map(({ id }) => id));
    setSourceRevision((revision) => revision + 1);
    await refreshAll();
  }

  function sourceActions({ fileId, trackId, uploadKind: kind, label }: SourceLaneActions) {
    const track = trackId == null ? undefined : tracks.find(({ id }) => id === trackId);
    if (track) {
      const speech = track.kind === "speech";
      return <div className="director-lane-actions director-actions">
        {kind && <button type="button" className="button button--quiet" onClick={() => openUpload(kind)}>Upload or paste another</button>}
        <a href={`${tracksUrl}/${track.id}/${speech ? "data" : "original"}`}>Download {speech ? "transcript JSON" : "original text"}</a>
        <DirectorTrackDelete endpoint={tracksUrl} track={track} onDeleted={trackDeleted} />
      </div>;
    }
    const file = attachedFiles.find((entry) => entry.fileId === fileId);
    if (!file) return null;
    return <div className="director-lane-actions">
      <SourceFileDetails file={file} title={label} onRenamed={(id, name) => {
        sources.setData((current) => current && { ...current, files: current.files.map((entry) =>
          entry.fileId === id ? { ...entry, title: name } : entry) });
        void sources.reload();
      }} actions={<>
        {kind && <button type="button" className="button button--quiet" onClick={() => openUpload(kind)}>
          {kind === "recording" ? "Upload main video" : kind === "keyboard" ? "Upload or paste capture" : "Upload another"}
        </button>}
        <DirectorFileDelete label={file.title || file.filename || label} master={file.fileId === attachedId}
          onDelete={() => removeFile(file.fileId)} />
      </>}>
        {videoSources.some((entry) => entry.fileId === file.fileId) && file.fileId !== attachedId && attachedId != null &&
          <form className="director-actions" key={`${attachedId}:${file.sourceOffsetMs}`} onSubmit={(event) => {
            event.preventDefault();
            const offset = new FormData(event.currentTarget).get("offset");
            if (typeof offset === "string" && offset.trim()) {
              void changeVideoSource(file.fileId, "offset", { offsetMs: Math.round(Number(offset) * 1000) });
            }
          }}>
            <label>Starts at on master clock (seconds)
              <input name="offset" type="number" step="0.001" min="-86400" max="86400" required disabled={videoSourceBusy}
                defaultValue={file.sourceOffsetMs == null ? "" : file.sourceOffsetMs / 1000} />
            </label>
            <button className="button button--quiet" type="submit" disabled={videoSourceBusy}>Save video offset</button>
          </form>}
      </SourceFileDetails>
    </div>;
  }

  const sourceControls = <>
    {videoSources.length > 0 && <label><span id="director-master-clock">Master clock</span>
      <select aria-labelledby="director-master-clock" value={attachedId ?? ""} disabled={videoSourceBusy} onChange={(event) => {
        if (event.target.value) void changeVideoSource(Number(event.target.value), "clock");
      }}>
        {attachedId == null && <option value="">Choose a video</option>}
        {videoSources.map(({ fileId, title, filename, screenCrop, role }) => <option value={fileId} key={fileId}>
          {screenCrop ? "Screen capture" : role === "face_crop" ? "Face video" : "Recording"} · {title || filename || `File #${fileId}`}
        </option>)}
      </select>
    </label>}
    {!uploadKind && attachError && <p className="inline-error" role="alert">{attachError}</p>}
    {sources.error != null && <p className="inline-error" role="alert">{String(sources.error)}</p>}
  </>;
  const mediaKind = uploadKind && isMediaUpload(uploadKind) ? uploadKind : null;
  const textKind = uploadKind && !isMediaUpload(uploadKind) ? uploadKind : null;

  return <div className="coding-session-fields">
    <DirectorPlan contentId={contentId} recordingId={attachedId} tracks={tracks} files={attachedFiles} syncEnabled={syncKeyboard}
      keyboardSyncJobs={keyboardSyncJobs} screenOcrJobs={screenOcrJobs} videoActivity={videoActivity} sources={{ controls: sourceControls, onUpload: openUpload, actions: sourceActions }} sourceRevision={sourceRevision}
      syncTrackId={syncTrackId} onSyncTrackChange={setSyncTrackId} onTracksSaved={refreshAll} onTrackDeleted={trackDeleted}
      deletedTrackId={deletedTrackId} detachedTrackIds={detachedTrackIds} extraction={<>
      <DirectorRow title="Metadata extraction">
        <label className="object-editor-check"><input type="checkbox" checked={extractVideo}
          onChange={(event) => setExtractVideo(event.target.checked)} />Extract a crop</label>
        {extractVideo && <label className="object-editor-check"><input type="checkbox" checked={extractScreen}
          onChange={(event) => setExtractScreen(event.target.checked)} />Add a screen crop</label>}
        <label className="object-editor-check"><input type="checkbox" checked={extractAudio}
          onChange={(event) => setExtractAudio(event.target.checked)} />Extract audio as a separate WAV</label>
        {extractAudio && <label className="object-editor-check"><input type="checkbox" checked={normalizeAudio}
          onChange={(event) => setNormalizeAudio(event.target.checked)} />Normalize audio loudness</label>}
        <label className="object-editor-check"><input type="checkbox" checked={detectActivity}
          onChange={(event) => setDetectActivity(event.target.checked)} />Detect video activity</label>
        <label className="object-editor-check"><input type="checkbox" checked={syncKeyboard}
          onChange={(event) => setSyncKeyboard(event.target.checked)} />Find tap patterns on RunPod</label>
        {syncKeyboard && <label>Keyboard capture<select value={syncTrackId ?? ""}
          onChange={(event) => setSyncTrackId(Number(event.target.value) || null)}>
          <option value="" disabled>Choose a keyboard capture</option>
          {keyboardTracks.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>}
        {extractAudio && syncKeyboard && <p className="object-editor-note">
          Tap matching uses the WAV generated in this pass.
        </p>}
        <DirectorExtraction open extractCrop={extractVideo} extractScreen={extractVideo && extractScreen}
          extractAudio={extractAudio} normalizeAudio={extractAudio && normalizeAudio}
          detectActivity={detectActivity}
          syncEnabled={syncKeyboard} keyboardTrack={keyboardTracks.find(({ id }) => id === syncTrackId)}
          keyboardSyncJobs={keyboardSyncJobs} audioSources={audioSources} videoSourceKey={videoSources.map(({ fileId }) => fileId).join(",")}
          localUrl={recordingUrl} uploadedId={uploadedRecordingId}
          contentId={contentId} attachedId={attachedId} onAttach={attachRecording}
          onOutputsSaved={refreshAll} onActivityChange={setVideoActivity} deletedTrackId={deletedTrackId} />
      </DirectorRow>
      {unprocessedKeyboardFiles.map(({ fileId }) => <DirectorKeyboardFileExtraction key={fileId}
        endpoint={keyboardTextUrl} fileId={fileId} onSaved={refreshAll} />)}
    </>} gpu={<>
      <DirectorRow title="Whisper voice transcript">
        <label>Preferred spellings (comma separated)
          <input value={preferredTerms} maxLength={500} disabled={!vocabularyKey} placeholder="Time v3, JSON"
            onChange={(event) => {
              setPreferredTerms(event.target.value);
              if (vocabularyKey) localStorage.setItem(vocabularyKey, event.target.value);
            }} />
        </label>
        <DirectorTranscription vocabulary={vocabulary} contentId={contentId} extractedAudio={selectedAudio}
          preferredAudioId={audioSources.find((file) => file.role === "extracted_audio" && file.sourceVideoFileId === attachedId)?.fileId}
          attachedAudio={audioSources} onSaved={refreshAll} deletedTrackId={deletedTrackId} />
      </DirectorRow>
      <DirectorRow title="Screen text for alignment">
        <DirectorScreenOcr contentId={contentId} crops={screenCrops} list={screenOcrJobs} onSaved={refreshAll} />
      </DirectorRow>
    </>} review={<>
      <form className="director-actions" role="search" onSubmit={(event) => {
        event.preventDefault();
        if (search.trim() === query) void results.reload(); else setQuery(search.trim());
      }}>
        <input aria-label="Search metadata tracks" value={search} maxLength={200} placeholder="Search transcripts and text tracks"
          onChange={(event) => setSearch(event.target.value)} />
        <button type="submit" className="button button--quiet">Search tracks</button>
        {query && <button type="button" className="button button--quiet" onClick={() => { setSearch(""); setQuery(""); }}>Clear search</button>}
      </form>
      {results.loading && <p className="object-editor-note" role="status">Loading tracks…</p>}
      {results.error != null && <p className="inline-error" role="alert">{String(results.error)}</p>}
      {query && !results.loading && results.data && visibleTracks.length === 0 && <p>No matching tracks.</p>}
      {visibleTracks.filter((track, index) => track.kind !== "screen_ocr" || visibleTracks.findIndex((entry) =>
        entry.kind === "screen_ocr" && entry.analysisJobId === track.analysisJobId) === index).map((track) => track.kind === "screen_ocr"
        ? <DirectorRow key={track.id} title={track.label} detail={track.originalFilename}>
          <a href={`/api/director/screen-ocr/${track.analysisJobId}/download`}>Download screen text JSONL</a>
        </DirectorRow> : track.kind === "audio_analysis"
        ? <DirectorRow key={track.id} title={track.label} detail={"Audio analysis"}>
          <a href={track.analysisTool === "harmony" ? `/api/director/harmony/${track.analysisJobId}/download`
            : `/api/director/audio-analysis/${track.analysisJobId}/download/${track.analysisTool}`}>Download {track.label} JSON</a>
        </DirectorRow>
        : <DirectorTrackRow key={track.id} endpoint={tracksUrl} keyboardTextEndpoint={keyboardTextUrl}
          track={track} onSaved={refreshAll} onDeleted={trackDeleted} />)}
      {results.data?.hasMore && <p className="object-editor-note">Showing the first 200 tracks. Search to narrow the list.</p>}
    </>} />
    <dialog ref={uploadDialog} className="director-upload-dialog" data-kind={uploadKind ?? undefined} aria-labelledby="director-upload-title"
      onClose={() => { setUploadKind(null); setAttachError(""); }}>
      <header className="director-actions">
        <h2 id="director-upload-title">{mediaKind ? `Upload ${sourceLabels[mediaKind].name}`
          : textKind ? `Upload or paste ${trackKinds[textKind].toLowerCase()}` : "Upload source"}</h2>
        <button className="button button--quiet" type="button" onClick={() => uploadDialog.current?.close()}>Close</button>
      </header>
      {mediaKind && <DirectorSourceUpload key={mediaKind} kind={mediaKind} replacing={mediaKind === "recording" && attachedId != null}
        onSelect={(file) => {
          if (mediaKind === "recording") { setRecording(file); setUploadedRecordingId(null); }
          if (mediaKind === "audio") pendingAudio.current = file;
        }} onSaved={(fileId, metadata) => {
          if (mediaKind === "recording") { setUploadedRecordingId(fileId); void attachRecording(fileId); }
          else if (mediaKind === "audio") void attachAudio(fileId);
          else if (metadata) void changeVideoSource(fileId, mediaKind, metadata);
        }} />}
      {textKind && <DirectorTextImport key={textKind} endpoint={tracksUrl} sourceKind={textKind}
        onSaved={async () => { await refreshAll(); closeUpload(textKind); }} />}
      {attachError && <p className="inline-error" role="alert">{attachError}</p>}
      {mediaKind === "recording" && unattachedRecording != null && <button className="button button--quiet" type="button"
        onClick={() => void attachRecording(unattachedRecording)}>Attach uploaded video</button>}
      {mediaKind === "audio" && unattachedAudio != null && <button className="button button--quiet" type="button"
        onClick={() => void attachAudio(unattachedAudio)}>Attach uploaded audio</button>}
      {(mediaKind === "face" || mediaKind === "screen") && unattachedVideos[mediaKind] &&
        <button className="button button--quiet" type="button" onClick={() => {
          const pending = unattachedVideos[mediaKind];
          if (pending) void changeVideoSource(pending.fileId, mediaKind, pending.metadata);
        }}>Attach uploaded video</button>}
    </dialog>
  </div>;
}

type AudioSource = { fileId: number; originalFilename: string | null };
type TranscriptJob = {
  id: number; status: "queued" | "preparing" | "rendering" | "complete" | "error" | "cancelled";
  sourceFilename: string; transcriptFileId: number | null; trackId: number | null; wordCount: number | null; error: string | null;
};
const transcriptionEndpoint = "/api/director/transcriptions";
const transcriptionLabels = {
  queued: "Queued", preparing: "Submitting to RunPod", rendering: "On RunPod",
  complete: "Transcript saved", error: "Failed", cancelled: "Cancelled",
};

function DirectorTranscription({ contentId, extractedAudio, preferredAudioId, attachedAudio, vocabulary, onSaved, deletedTrackId }: {
  vocabulary: string[]; preferredAudioId?: number;
  contentId: number; extractedAudio: AudioSource | null; attachedAudio: DirectorFile[]; onSaved: () => Promise<void>; deletedTrackId: number | null;
}) {
  const { data, error, loading, setData, reload } = useApi<{ configured: boolean; sources: AudioSource[]; jobs: TranscriptJob[] }>(
    `${transcriptionEndpoint}?contentId=${contentId}`,
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const submission = useRef<{ key: string; requestId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const jobs = data?.jobs ?? [];
  const pending = jobs.find(({ status }) => ["queued", "preparing", "rendering"].includes(status));
  const pendingId = pending?.id;
  const sources = new Map<number, AudioSource>();
  for (const file of attachedAudio) sources.set(file.fileId, { fileId: file.fileId, originalFilename: file.filename });
  for (const file of data?.sources ?? []) sources.set(file.fileId, file);
  if (extractedAudio) sources.set(extractedAudio.fileId, extractedAudio);
  const sourceFileId = (selectedId && sources.has(selectedId) ? selectedId : preferredAudioId ?? attachedAudio[0]?.fileId) || "";

  useEffect(() => { if (deletedTrackId != null) void reload(); }, [deletedTrackId, reload]);

  useEffect(() => {
    if (extractedAudio) setSelectedId(extractedAudio.fileId);
  }, [extractedAudio]);

  useEffect(() => {
    if (pendingId === undefined) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const { job } = await api<{ job: TranscriptJob }>(`${transcriptionEndpoint}/${pendingId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setFailure("");
        setData((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
        if (job.status === "complete") void onSaved();
      } catch (caught) {
        if (controller.signal.aborted) return;
        setFailure(caught instanceof Error ? caught.message : "Could not refresh the transcription.");
      }
      timer = window.setTimeout(() => void refresh(), 8000);
    };
    timer = window.setTimeout(() => void refresh(), 8000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pendingId, onSaved, setData]);

  async function start() {
    if (!sourceFileId || pending || busy) return;
    setBusy(true);
    setFailure("");
    try {
      const key = JSON.stringify({ sourceFileId, vocabulary });
      if (submission.current?.key !== key) submission.current = { key, requestId: crypto.randomUUID() };
      const { job } = await api<{ job: TranscriptJob }>(transcriptionEndpoint, {
        method: "POST", body: JSON.stringify({ contentId, sourceFileId, vocabulary, requestId: submission.current.requestId }),
      });
      setData((current) => current && { ...current, jobs: [job, ...current.jobs.filter(({ id }) => id !== job.id)] });
      submission.current = null;
      if (job.status === "complete") void onSaved();
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : "Could not start transcription.");
    } finally { setBusy(false); }
  }

  return <div className="director-operation">
    <div className="object-editor-grid">
      <label>Audio source<select value={sourceFileId} onChange={(event) => setSelectedId(Number(event.target.value))}>
        <option value="">Choose stored audio</option>
        {[...sources.values()].map((file) => <option value={file.fileId} key={file.fileId}>
          #{file.fileId} {file.originalFilename || "Audio"}
        </option>)}
      </select></label>
    </div>
    {sourceFileId && <audio key={sourceFileId} controls preload="none" aria-label="Audio to transcribe" src={`/api/files/${sourceFileId}/preview`} />}
    {data?.configured === false && <p className="object-editor-note">Set up the RunPod GPU endpoint to transcribe audio.</p>}
    <div className="director-actions">
      <button type="button" className="button" disabled={loading || !data?.configured || !sourceFileId || !!pending || busy}
        onClick={() => void start()}>{busy ? "Submitting…" : "Transcribe stored audio"}</button>
    </div>
    {(failure || error instanceof Error) && <p className="inline-error" role="alert">{failure || (error as Error).message}</p>}
    {jobs.length > 0 && <ul className="director-jobs" aria-label="Transcription jobs" aria-live="polite">{jobs.map((job) => <li key={job.id}>
      <div className="director-job-row">
        <strong className="director-job-source" title={job.sourceFilename}>{job.sourceFilename}</strong>
        <span className="director-job-status" data-status={job.status}>{transcriptionLabels[job.status]}</span>
        <div className="director-job-detail">
          {job.error && <span className="director-job-note" title={job.error}>{job.error}</span>}
          {job.wordCount != null && <span className="director-job-note">{job.wordCount.toLocaleString()} words</span>}
          {job.trackId && job.trackId !== deletedTrackId && <a href={`/api/content-items/${contentId}/metadata-tracks/${job.trackId}/data`}>Download timed transcript</a>}
          {job.transcriptFileId && <a href={`/api/files/${job.transcriptFileId}/download`}>Download transcript JSON</a>}
        </div>
      </div>
    </li>)}</ul>}
  </div>;
}

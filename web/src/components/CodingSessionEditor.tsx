import { DirectorVideoReview } from "./DirectorVideoReview";
import type { ContentSuggestions } from "./EditableItems";
import { formatDirectorTime, normalizeDirectorTime, parseDirectorTime } from "../director-time";
import type { ClipRange } from "./DirectorClipDrafts";
import { useCallback, useId, useMemo, useEffect, useRef, useState, type ReactNode } from "react";
import { uploadDirectorSource } from "../r2-multipart";
import { DirectorExtraction, type VideoActivity } from "./DirectorExtraction";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorKeyboardFileExtraction, DirectorRow, DirectorTextImport, DirectorTrackRow, DirectorTrackTitle, trackKinds, type DirectorTrackList } from "./DirectorMetadata";
import { syncUrl, type SyncJob, pendingStatus, type SourceUploadKind, type SourceLaneActions } from "./DirectorCleanup";
import { DirectorScreenOcr, useDirectorScreenOcrJobs } from "./DirectorScreenOcr";
import { DirectorGpuJob, type GpuJob } from "./DirectorGpuJob";
import { DirectorMusicMarks } from "./DirectorMusicMarks";
import { DirectorPlan } from "./DirectorPlan";

type DirectorFile = {
  fileId: number; role: string; title: string | null; filename: string | null; mediaKind: string;
  byteSize: number | null; durationMs: number | null; sourceOffsetMs: number | null; screenCrop?: boolean; uploadedVideo?: boolean;
  sourceVideoFileId?: number;
};
export type DirectorContent = { id: number; medium?: "audio" | "video"; title: string; groupName: string; sequence: number | null; primaryFileId: number | null; hasTranscript: boolean;
  description: string | null; compactClip: boolean; parentSourceVersion: string;
  isParentSource: boolean;
  children: { id: number; title: string; sequence: number | null; groupName: string; available: boolean }[];
  original?: { id: number; title: string; sequence: number | null; available: boolean;
    fileId?: number; ranges?: ClipRange[]; canPreview?: boolean } };
const sourceLabels = {
  recording: { name: "Video file (MP4)", button: "Upload video", accept: ".mp4,video/mp4" },
  face: { name: "Face video (MP4)", button: "Upload face video", accept: ".mp4,video/mp4" },
  screen: { name: "Screen capture video (MP4)", button: "Upload screen video", accept: ".mp4,video/mp4" },
  audio: { name: "Audio file (WAV, MP3, or M4A)", button: "Add audio", accept: ".wav,.mp3,.m4a" },
};
type VideoMetadata = { durationMs: number; width: number; height: number };
type VideoClassification = "recording" | "face" | "screen";
type MediaKind = keyof typeof sourceLabels;
type UploadedMedia = { fileId: number; metadata?: VideoMetadata };
type MediaUpload =
  | { phase: "uploading" | "paused" | "failed"; file: File; progress: number; error?: string }
  | { phase: "attaching" | "attach-failed"; file: File; uploaded: UploadedMedia; error?: string }
  | { phase: "complete"; filename: string };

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
  const durationLabel = duration != null ? formatDirectorTime(duration)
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

function DirectorSourcePicker({ kind, replacing = false, onStart, existingAudio }: {
  kind: MediaKind;
  replacing?: boolean;
  onStart: (file: File) => void;
  existingAudio?: { attached: DirectorFile[]; attach: (fileId: number) => Promise<void> };
}) {
  const [file, setFile] = useState<File | null>(null);
  const [choosingFromFiles, setChoosingFromFiles] = useState(false);
  const labels = sourceLabels[kind];
  if (choosingFromFiles && existingAudio) return <DirectorExistingAudioPicker {...existingAudio}
    onBack={() => setChoosingFromFiles(false)} />;
  return <div className="coding-session-source">
    <label>{labels.name}
      <input type="file" accept={labels.accept} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
    </label>
    <p className="object-editor-note">When you start the upload, this window closes and progress appears on the Director page. Keep this page open while the upload runs.</p>
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={!file} onClick={() => file && onStart(file)}>
        {replacing ? "Replace main source video" : labels.button}
      </button>
      {existingAudio && <button className="button button--quiet" type="button" onClick={() => {
        setFile(null);
        setChoosingFromFiles(true);
      }}>Choose from Files</button>}
    </div>
  </div>;
}

const audioPickerLimit = 100;

function DirectorExistingAudioPicker({ attached, attach, onBack }: {
  attached: DirectorFile[]; attach: (fileId: number) => Promise<void>; onBack: () => void;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [fileId, setFileId] = useState<number | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState("");
  const params = new URLSearchParams({ mediaKind: "audio", limit: String(audioPickerLimit), query });
  const { data, loading, error, reload } = useApi<{
    query: string | null; files: { fileId: number; title: string; originalFilename: string | null }[];
  }>(`/api/files?${params}`);
  const results = data?.query === (query || null) ? data.files : [];
  const files = results.filter((file) => !attached.some((source) => source.fileId === file.fileId));
  const selected = files.find((file) => file.fileId === fileId);
  const available = !loading && error == null;

  return <div className="coding-session-source">
    <form className="director-actions" onSubmit={(event) => {
      event.preventDefault();
      if (attaching) return;
      setFileId(null);
      setAttachError("");
      const nextQuery = search.trim();
      if (nextQuery === query) void reload();
      else setQuery(nextQuery);
    }}>
      <label>Search audio files
        <input autoFocus type="search" value={search} disabled={attaching} onChange={(event) => setSearch(event.target.value)} />
      </label>
      <button className="button button--quiet" disabled={attaching}>Search</button>
    </form>
    {loading && <p role="status">Loading audio files…</p>}
    {error != null && <p className="inline-error" role="alert">{String(error)}</p>}
    {available && files.length === 0 && <p role="status">No available audio files found.</p>}
    {available && files.length > 0 && <label>Audio file from Files
      <select value={selected?.fileId ?? ""} disabled={attaching} onChange={(event) => {
        setFileId(event.target.value ? Number(event.target.value) : null);
        setAttachError("");
      }}>
        <option value="">Choose audio</option>
        {files.map((file) => <option key={file.fileId} value={file.fileId}>{file.title}
          {file.originalFilename && file.originalFilename !== file.title ? ` · ${file.originalFilename}` : ` · #${file.fileId}`}
        </option>)}
      </select>
    </label>}
    {available && results.length === audioPickerLimit && <p className="object-editor-note">Showing the first {audioPickerLimit} matches. Search by title or filename to narrow the list.</p>}
    {attachError && <p className="inline-error" role="alert">{attachError}</p>}
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={attaching} onClick={onBack}>Upload a file</button>
      <button className="button" type="button" disabled={!available || !selected || attaching} onClick={async () => {
        if (!selected || attaching) return;
        setAttaching(true);
        setAttachError("");
        try { await attach(selected.fileId); }
        catch (caught) { setAttachError(caught instanceof Error ? caught.message : String(caught)); }
        finally { setAttaching(false); }
      }}>{attaching ? "Adding audio…" : "Add selected audio"}</button>
    </div>
  </div>;
}

function isMediaUpload(kind: SourceUploadKind): kind is MediaKind {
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

export function CodingSessionEditor({ content, initialPositionMs, initialEndMs, parentSource, onSuggestions, onClipPromoted }: {
  content: DirectorContent; initialPositionMs?: number; initialEndMs?: number; parentSource?: ReactNode;
  onSuggestions: (suggestions: ContentSuggestions) => void; onClipPromoted: () => void;
}) {
  const [uploadKind, setUploadKind] = useState<SourceUploadKind | null>(null);
  const uploadDialog = useRef<HTMLDialogElement>(null);
  const [mediaUploads, setMediaUploads] = useState<Partial<Record<MediaKind, MediaUpload>>>({});
  const uploadControllers = useRef(new Map<MediaKind, AbortController>());
  const uploadStatus = useRef<HTMLElement>(null);
  const focusUploadStatus = useRef(false);
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [uploadedRecordingId, setUploadedRecordingId] = useState<number | null>(null);
  const [attachedId, setAttachedId] = useState(content.primaryFileId);
  const [analysisAudioId, setAnalysisAudioId] = useState<number | null>(null);
  const attachedFile = useRef(content.primaryFileId);
  const [attachError, setAttachError] = useState("");
  const attaching = useRef(false);
  const [videoSourceBusy, setVideoSourceBusy] = useState(false);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [deletedTrackId, setDeletedTrackId] = useState<number | null>(null);
  const [detachedSource, setDetachedSource] = useState<{ fileId: number; trackIds: number[] } | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [extractVideo, setExtractVideo] = useState(true);
  const [extractScreen, setExtractScreen] = useState(true);
  const [extractAudio, setExtractAudio] = useState(true);
  const [normalizeAudio, setNormalizeAudio] = useState(true);
  const [detectActivity, setDetectActivity] = useState(true);
  const [gpuRunning, setGpuRunning] = useState(false);
  const [videoActivity, setVideoActivity] = useState<VideoActivity[]>([]);
  const [syncKeyboard, setSyncKeyboard] = useState(true);
  const [preferredTerms, setPreferredTerms] = useState("");
  const vocabulary = useMemo(() => preferredTerms.split(/[\n,]/).map((term) => term.trim()).filter(Boolean), [preferredTerms]);
  const contentId = content.id;
  const audioItem = content.medium === "audio";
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
  const keyboard = tracks.find(({ kind }) => kind === "keyboard");
  const keyboardSyncJobs = useApi<{ configured: boolean; jobs: SyncJob[] }>(
    attachedId && keyboard ? `${syncUrl}?contentId=${contentId}` : null,
  );
  const refreshAll = useCallback(async () => {
    await Promise.all([sources.reload(), catalog.reload(), searchResults.reload()]);
  }, [sources.reload, catalog.reload, searchResults.reload]);
  const refreshAfterExtraction = useCallback(async () => {
    await refreshAll();
    setSourceRevision((revision) => revision + 1);
  }, [refreshAll]);

  function closeUpload(kind: SourceUploadKind) {
    if (uploadDialog.current?.open && uploadDialog.current.dataset.kind === kind) uploadDialog.current.close();
  }

  useEffect(() => {
    const controllers = uploadControllers.current;
    return () => { for (const controller of controllers.values()) controller.abort(); };
  }, []);

  useEffect(() => {
    if (focusUploadStatus.current) {
      focusUploadStatus.current = false;
      uploadStatus.current?.focus();
    }
  }, [mediaUploads]);

  async function trackDeleted(id: number) {
    const track = tracks.find((entry) => entry.id === id);
    if (track?.kind === "music_marks" && track.fileId != null) {
      window.dispatchEvent(new CustomEvent("director-marks-deleted", { detail: track.fileId }));
    }
    setDeletedTrackId(id);
    const withoutDeleted = (list: DirectorTrackList | null) =>
      list && { ...list, tracks: list.tracks.filter((track) => track.id !== id) };
    catalog.setData(withoutDeleted);
    await refreshAll();
  }

  function trackRenamed(id: number, label: string) {
    catalog.setData((current) => current && { ...current,
      tracks: current.tracks.map((track) => track.id === id ? { ...track, label } : track),
    });
    void catalog.reload();
    if (query) void searchResults.reload();
  }

  async function attachRecording(fileId: number, durationMs?: number) {
    if (attaching.current) throw new Error("A recording is already being attached.");
    attaching.current = true;
    setAttachError("");
    try {
      await api(`/api/content-items/${contentId}/recording`, {
        method: "PUT", body: JSON.stringify({ fileId, previousFileId: attachedFile.current, durationMs }),
      });
      attachedFile.current = fileId;
      setAttachedId(fileId);
      setSourceRevision((revision) => revision + 1);
      await sources.reload();
    } finally { attaching.current = false; }
  }

  async function changeVideoSource(fileId: number, action: "face" | "screen" | "clock" | "offset" | "classify",
    values?: VideoMetadata | { offsetMs: number } | { classification: VideoClassification }) {
    // Uploads can finish together. Each source update has its own server-side transaction.
    const editingSource = action !== "face" && action !== "screen";
    setAttachError("");
    if (editingSource) setVideoSourceBusy(true);
    try {
      const result = await api<{ recordingId: number | null }>(`/api/content-items/${contentId}/director-video-source`, {
        method: "PUT", body: JSON.stringify({ fileId, action, recordingFileId: attachedFile.current, ...values }),
      });
      if ((action === "clock" || action === "classify") && result.recordingId !== attachedFile.current) {
        attachedFile.current = result.recordingId;
        setAttachedId(result.recordingId);
        setRecording(null);
        setUploadedRecordingId(null);
      }
      setSourceRevision((revision) => revision + 1);
      await sources.reload();
    } catch (error) {
      if (!editingSource) throw error;
      setAttachError(error instanceof Error ? error.message : "Could not save the video source.");
    } finally {
      if (editingSource) setVideoSourceBusy(false);
    }
  }

  function setMediaUpload(kind: MediaKind, upload: MediaUpload | undefined) {
    setMediaUploads((current) => ({ ...current, [kind]: upload }));
  }

  async function attachAudio(fileId: number) {
    await api(`/api/content-items/${contentId}/director-audio`, { method: "PUT", body: JSON.stringify({ fileId }) });
    setAnalysisAudioId(fileId);
    await refreshAll();
  }

  async function runMediaUpload(kind: MediaKind, file: File, previous?: UploadedMedia) {
    if (uploadControllers.current.has(kind)) return;
    const controller = new AbortController();
    uploadControllers.current.set(kind, controller);
    let uploaded = previous;
    let progress = 0;
    try {
      if (!uploaded) {
        setMediaUpload(kind, { phase: "uploading", file, progress });
        const separate = kind === "face" || kind === "screen";
        const recordingMetadata = kind === "recording" ? readVideoMetadata(file,
          AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])).catch(() => undefined) : undefined;
        const metadata = separate ? await readVideoMetadata(file, controller.signal) : undefined;
        const result = await uploadDirectorSource(file, separate ? "recording" : kind, {
          signal: controller.signal,
          onProgress: (bytes, total) => {
            progress = bytes / total;
            setMediaUpload(kind, { phase: "uploading", file, progress });
          },
        });
        uploaded = { fileId: result.fileId, metadata: metadata ?? await recordingMetadata };
      }
      setMediaUpload(kind, { phase: "attaching", file, uploaded });
      const { fileId, metadata } = uploaded;
      if (kind === "recording") {
        const measured = metadata?.durationMs;
        await attachRecording(fileId, measured != null && measured <= 86_400_000 ? measured : undefined);
        setRecording(file);
        setUploadedRecordingId(fileId);
      } else if (kind === "audio") {
        await attachAudio(fileId);
      } else {
        await changeVideoSource(fileId, kind, metadata);
      }
      setMediaUpload(kind, { phase: "complete", filename: file.name });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (uploaded) setMediaUpload(kind, { phase: "attach-failed", file, uploaded, error: message });
      else if (controller.signal.aborted) setMediaUpload(kind, { phase: "paused", file, progress });
      else setMediaUpload(kind, { phase: "failed", file, progress, error: message });
    } finally {
      uploadControllers.current.delete(kind);
    }
  }

  function startMediaUpload(kind: MediaKind, file: File) {
    closeUpload(kind);
    focusUploadStatus.current = true;
    void runMediaUpload(kind, file);
  }

  useEffect(() => {
    const url = recording ? URL.createObjectURL(recording) : "";
    setRecordingUrl(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [recording]);

  const distinctFiles = new Map<number, DirectorFile>();
  const exportFiles: DirectorFile[] = [];
  for (const file of files) {
    if (file.role === "export") {
      exportFiles.push(file);
      continue;
    }
    const previous = distinctFiles.get(file.fileId);
    if (!previous || (previous.role !== "face_crop" && file.role !== "primary")) distinctFiles.set(file.fileId, file);
  }
  const attachedFiles = [...distinctFiles.values()];
  const videoSources = attachedFiles.filter((file) =>
    file.mediaKind === "video" && (["recording", "face_crop", "primary"].includes(file.role) || file.fileId === attachedId))
    .sort((left, right) => Number(right.fileId === attachedId) - Number(left.fileId === attachedId));
  const audioSources = attachedFiles.filter((file) => file.mediaKind === "audio");
  const primaryAudio = audioSources.find(({ fileId }) => fileId === attachedId);
  const videoRecordingId = audioItem || primaryAudio ? null : attachedId;
  const audioAnalysisSources = audioSources.filter(({ role, fileId }) => role === "source_audio" || fileId === attachedId);
  const analysisAudio = videoRecordingId == null
    ? audioAnalysisSources.find(({ fileId }) => fileId === analysisAudioId) ?? primaryAudio ?? audioAnalysisSources[0]
    : undefined;
  const screenCrops = audioItem ? [] : videoSources.filter((file) => file.screenCrop);
  const screenOcrJobs = useDirectorScreenOcrJobs(contentId, screenCrops.length > 0);
  const textFiles = attachedFiles.filter((file) => ["keyboard_capture", "transcript", "summary"].includes(file.role));
  const unprocessedKeyboardFiles = textFiles.filter(({ fileId, role }) => role === "keyboard_capture"
    && !tracks.some((track) => track.kind === "keyboard" && track.fileId === fileId));
  function openUpload(kind: SourceUploadKind) {
    if (isMediaUpload(kind) && mediaUploads[kind] && mediaUploads[kind].phase !== "complete") {
      uploadStatus.current?.focus();
      return;
    }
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
    setDetachedSource({ fileId, trackIds: tracks.filter((track) => track.fileId === fileId).map(({ id }) => id) });
    setSourceRevision((revision) => revision + 1);
    await refreshAll();
  }

  function sourceActions({ fileId, trackId, uploadKind: kind, label }: SourceLaneActions) {
    const track = trackId == null ? undefined : tracks.find(({ id }) => id === trackId);
    if (track) {
      return <div className="director-lane-actions">
        <DirectorTrackRow endpoint={tracksUrl} track={track} onSaved={refreshAll} onDeleted={trackDeleted}
          keyboardTextEndpoint={keyboardTextUrl} embedded extraAction={kind && kind !== "keyboard" &&
            <button type="button" className="button button--quiet" onClick={() => openUpload(kind)}>Upload or paste another</button>} />
      </div>;
    }
    const file = attachedFiles.find((entry) => entry.fileId === fileId);
    if (!file) return null;
    const isVideoSource = videoSources.some((entry) => entry.fileId === file.fileId);
    const classificationLabel = `director-video-classification-${file.fileId}`;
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
        {isVideoSource && <label><span id={classificationLabel}>Video classification</span>
          <select aria-labelledby={classificationLabel} value={file.screenCrop ? "screen" : file.role === "face_crop" ? "face" : "recording"}
            disabled={videoSourceBusy} onChange={(event) => {
              const classification = event.target.value as VideoClassification;
              if (file.fileId === attachedId && classification !== "recording"
                && !window.confirm("This video is the master clock. Changing its classification will clear the master clock so you can select or upload another recording. Continue?")) return;
              void changeVideoSource(file.fileId, "classify", { classification });
            }}>
            <option value="recording">Recording</option>
            <option value="face">Face video</option>
            <option value="screen">Screen capture</option>
          </select>
        </label>}
        {isVideoSource && file.fileId !== attachedId && attachedId != null &&
          <form className="director-actions" key={`${attachedId}:${file.sourceOffsetMs}`} onSubmit={(event) => {
            event.preventDefault();
            const offset = parseDirectorTime(String(new FormData(event.currentTarget).get("offset") ?? ""));
            if (Number.isFinite(offset) && Math.abs(offset) <= 86_400_000) {
              void changeVideoSource(file.fileId, "offset", { offsetMs: offset });
            } else {
              setAttachError("Enter a video start time within 1440 minutes of the master clock.");
            }
          }}>
            <label>Starts at on master clock
              <input name="offset" type="text" placeholder="0:00.000" required disabled={videoSourceBusy}
                defaultValue={file.sourceOffsetMs == null ? "" : formatDirectorTime(file.sourceOffsetMs)}
                onBlur={(event) => { event.currentTarget.value = normalizeDirectorTime(event.currentTarget.value); }} />
            </label>
            <button className="button button--quiet" type="submit" disabled={videoSourceBusy}>Save video offset</button>
          </form>}
        {file.mediaKind === "audio" && file.role !== "extracted_audio" && <DirectorMusicMarks contentId={contentId} fileId={file.fileId} onSaved={refreshAll} allowImport={audioItem} />}
      </SourceFileDetails>
    </div>;
  }

  const sourceControls = <>
    <form className="director-actions" role="search" onSubmit={(event) => {
      event.preventDefault();
      if (query === search.trim()) void searchResults.reload();
      else setQuery(search.trim());
    }}>
      <input aria-label="Search metadata tracks" maxLength={200} placeholder="Search metadata tracks"
        value={search} onChange={(event) => setSearch(event.target.value)} />
      <button type="submit" className="button button--quiet">Search tracks</button>
      {query && <button type="button" className="button button--quiet" onClick={() => {
        setSearch(""); setQuery("");
      }}>Clear search</button>}
    </form>
    {query && searchResults.loading && <span role="status">Searching tracks…</span>}
    {query && searchResults.error != null && <p className="inline-error" role="alert">{String(searchResults.error)}</p>}
    {!audioItem && videoSources.length > 0 && <label><span id="director-master-clock">Master clock</span>
      <select aria-labelledby="director-master-clock" value={videoRecordingId ?? ""} disabled={videoSourceBusy} onChange={(event) => {
        if (event.target.value) void changeVideoSource(Number(event.target.value), "clock");
      }}>
        {videoRecordingId == null && <option value="">Choose a video</option>}
        {videoSources.map(({ fileId, title, filename, screenCrop, role, uploadedVideo }) => <option value={fileId} key={fileId}>
          {(role !== "face_crop" || uploadedVideo) && `${screenCrop ? "Screen capture" : role === "face_crop" ? "Face video" : "Recording"} · `}
          {title || filename || `File #${fileId}`}
        </option>)}
      </select>
    </label>}
    {analysisAudio && audioAnalysisSources.length > 1 && <label>Audio analysis source
      <select value={analysisAudio.fileId} onChange={(event) => setAnalysisAudioId(Number(event.target.value))}>
        {audioAnalysisSources.map(({ fileId, filename, title }) => <option key={fileId} value={fileId}>
          {title || filename || `Audio #${fileId}`}
        </option>)}
      </select>
    </label>}
    {!uploadKind && attachError && <p className="inline-error" role="alert">{attachError}</p>}
    {sources.error != null && <p className="inline-error" role="alert">{String(sources.error)}</p>}
  </>;
  const mediaKind = uploadKind && isMediaUpload(uploadKind) ? uploadKind : null;
  const textKind = uploadKind && !isMediaUpload(uploadKind) ? uploadKind : null;
  const matches = query && !searchResults.loading && searchResults.data ? {
    trackIds: new Set(searchResults.data.tracks.map(({ id }) => id)),
    jobIds: new Set(searchResults.data.tracks.flatMap(({ analysisJobId }) => analysisJobId == null ? [] : [analysisJobId])),
  } : undefined;
  const uploads = (Object.keys(sourceLabels) as MediaKind[]).flatMap((kind) => {
    const upload = mediaUploads[kind];
    return upload ? [{ kind, upload }] : [];
  });

  return <div className="coding-session-fields">
    {uploads.length > 0 && <section ref={uploadStatus} tabIndex={-1} aria-label="Source uploads" className="director-upload-status">
      {uploads.map(({ kind, upload }) => {
        const filename = upload.phase === "complete" ? upload.filename : upload.file.name;
        const busy = upload.phase === "uploading" || upload.phase === "attaching";
        return <div key={kind} className="director-upload-entry">
          <p role="status" className="director-upload-message">
            <strong>{filename}</strong>{" · "}
            {upload.phase === "uploading" ? "Uploading"
              : upload.phase === "attaching" ? "Adding to Director…"
              : upload.phase === "complete" ? "Added to Director"
              : upload.phase === "paused" ? "Upload paused"
              : upload.phase === "attach-failed" ? "Uploaded. Could not add to Director."
              : "Upload failed"}
          </p>
          {upload.phase === "uploading" &&
            <progress value={upload.progress} max={1} aria-label={`Uploading ${filename}`} />}
          {"error" in upload && upload.error && <p className="inline-error" role="alert">{upload.error}</p>}
          <div className="director-actions">
            {upload.phase === "uploading" && <button className="button button--quiet" type="button"
              onClick={() => uploadControllers.current.get(kind)?.abort()}>Pause upload</button>}
            {(upload.phase === "paused" || upload.phase === "failed") &&
              <button className="button button--quiet" type="button" onClick={() => void runMediaUpload(kind, upload.file)}>Resume upload</button>}
            {upload.phase === "attach-failed" && <button className="button button--quiet" type="button"
              onClick={() => void runMediaUpload(kind, upload.file, upload.uploaded)}>Retry adding source</button>}
            {!busy && <button className="button button--quiet" type="button" aria-label={`Dismiss upload status for ${filename}`}
              onClick={() => setMediaUpload(kind, undefined)}>Dismiss</button>}
          </div>
        </div>;
      })}
    </section>}
    <DirectorPlan audioItem={audioItem} gpuRunning={gpuRunning} contentId={contentId} recordingId={videoRecordingId} analysisAudioId={analysisAudio?.fileId}
      tracks={tracks} files={attachedFiles} exportFiles={exportFiles}
      parentSource={parentSource} parentSourceVersion={content.parentSourceVersion} hasParent={Boolean(content.original)}
      onClipPromoted={onClipPromoted}
      videoReview={!audioItem && (content.hasTranscript || tracks.some(({ kind }) => kind === "speech")) &&
        <DirectorVideoReview contentId={contentId} onSuggestions={onSuggestions} />}
      initialPositionMs={(videoRecordingId ?? analysisAudio?.fileId) === content.primaryFileId ? initialPositionMs : undefined}
      initialEndMs={(videoRecordingId ?? analysisAudio?.fileId) === content.primaryFileId ? initialEndMs : undefined}
      keyboardSyncJobs={keyboardSyncJobs} screenOcrJobs={screenOcrJobs} videoActivity={videoActivity}
      sources={{ controls: sourceControls, onUpload: openUpload, actions: sourceActions, search: matches,
        title: (track) => <DirectorTrackTitle endpoint={tracksUrl} track={track}
          onRenamed={trackRenamed} onConflict={() => void catalog.reload()} /> }} sourceRevision={sourceRevision}
      syncTrackId={keyboard?.id ?? null} onTracksSaved={refreshAll}
      deletedTrackId={deletedTrackId} detachedSource={detachedSource} extraction={(runHost) => <>
      <DirectorRow title="Metadata extraction">
        <label className="object-editor-check"><input type="checkbox" checked={extractVideo}
          onChange={(event) => setExtractVideo(event.target.checked)} />Extract crop 1</label>
        {extractVideo && <label className="object-editor-check"><input type="checkbox" checked={extractScreen}
          onChange={(event) => setExtractScreen(event.target.checked)} />Extract crop 2</label>}
        <label className="object-editor-check"><input type="checkbox" checked={extractAudio}
          onChange={(event) => setExtractAudio(event.target.checked)} />Extract audio as a separate WAV</label>
        {extractAudio && <label className="object-editor-check"><input type="checkbox" checked={normalizeAudio}
          onChange={(event) => setNormalizeAudio(event.target.checked)} />Normalize audio loudness</label>}
        <label className="object-editor-check"><input type="checkbox" checked={detectActivity}
          onChange={(event) => setDetectActivity(event.target.checked)} />Detect video activity</label>
        <label className="object-editor-check"><input type="checkbox" checked={Boolean(keyboard && syncKeyboard)} disabled={!keyboard}
          onChange={(event) => setSyncKeyboard(event.target.checked)} />Synchronize keyboard capture</label>
        {!keyboard && <p className="object-editor-note">Upload a keyboard capture to include automatic sync.</p>}
        <DirectorExtraction open runHost={runHost} extractCrop={extractVideo} extractScreen={extractVideo && extractScreen}
          extractAudio={extractAudio} normalizeAudio={extractAudio && normalizeAudio}
          detectActivity={detectActivity}
          syncEnabled={Boolean(keyboard && syncKeyboard)} keyboardTrack={keyboard}
          keyboardSyncJobs={keyboardSyncJobs} audioSources={audioSources} videoSourceIds={videoSources.map(({ fileId }) => fileId)}
          localUrl={recordingUrl} uploadedId={uploadedRecordingId}
          contentId={contentId} attachedId={attachedId} onAttach={async (fileId) => {
            try { await attachRecording(fileId); }
            catch (error) { setAttachError(error instanceof Error ? error.message : "Could not attach the recording."); }
          }}
          onOutputsSaved={refreshAfterExtraction} onActivityChange={setVideoActivity} deletedTrackId={deletedTrackId} />
      </DirectorRow>
      {unprocessedKeyboardFiles.map(({ fileId }) => <DirectorKeyboardFileExtraction key={fileId}
        endpoint={keyboardTextUrl} fileId={fileId} onSaved={refreshAll} />)}
    </>} gpu={
      <DirectorGpuPass contentId={contentId} audioItem={audioItem} recordingId={audioItem ? analysisAudio?.fileId ?? null : attachedId} audio={audioSources} screen={screenCrops}
        screenJobs={screenOcrJobs} onRunningChange={setGpuRunning} vocabulary={vocabulary} hasSpeech={tracks.filter(({ kind }) => kind === "speech")}
        onSaved={refreshAll} deletedTrackId={deletedTrackId}>
        <label>Additional preferred spellings (comma separated)
          <input value={preferredTerms} maxLength={500} disabled={!vocabularyKey} placeholder="Time v3, JSON"
            onChange={(event) => {
              setPreferredTerms(event.target.value);
              if (vocabularyKey) localStorage.setItem(vocabularyKey, event.target.value);
            }} />
        </label>
        <p className="director-status-note">Whisper also uses active <code>user_vocabulary</code> facts from <a href="#account">your profile</a>.</p>
      </DirectorGpuPass>
    } />
    <dialog ref={uploadDialog} className="director-upload-dialog" data-kind={uploadKind ?? undefined} aria-labelledby="director-upload-title"
      onClose={(event) => { if (!event.currentTarget.open) setUploadKind(null); }}>
      <header className="director-actions">
        <h2 id="director-upload-title">{mediaKind === "audio" ? "Add source audio"
          : mediaKind ? `Upload ${sourceLabels[mediaKind].name}`
          : textKind ? `Upload or paste ${trackKinds[textKind].toLowerCase()}` : "Upload source"}</h2>
        <button className="button button--quiet" type="button" onClick={() => uploadDialog.current?.close()}>Close</button>
      </header>
      {mediaKind && <DirectorSourcePicker key={mediaKind} kind={mediaKind} replacing={mediaKind === "recording" && attachedId != null}
        onStart={(file) => startMediaUpload(mediaKind, file)}
        existingAudio={mediaKind === "audio" ? { attached: audioSources, attach: async (fileId) => {
          await attachAudio(fileId);
          closeUpload("audio");
        } } : undefined} />}
      {textKind && <DirectorTextImport key={textKind} endpoint={tracksUrl} sourceKind={textKind}
        onSaved={async () => { await refreshAll(); closeUpload(textKind); }} />}
    </dialog>
  </div>;
}

const transcriptionEndpoint = "/api/director/transcriptions";

function DirectorGpuPass({ contentId, audioItem, recordingId, audio, screen, screenJobs, vocabulary, hasSpeech, onRunningChange, onSaved, deletedTrackId, children }: {
  contentId: number; audioItem: boolean; recordingId: number | null; audio: DirectorFile[]; screen: DirectorFile[];
  screenJobs: ReturnType<typeof useDirectorScreenOcrJobs>; vocabulary: string[];
  hasSpeech: DirectorTrackList["tracks"]; onRunningChange: (running: boolean) => void; onSaved: () => Promise<void>; deletedTrackId: number | null; children: ReactNode;
}) {
  const { data, error, setData, reload } = useApi<{ configured: boolean; jobs: GpuJob[] }>(
    `${transcriptionEndpoint}?contentId=${contentId}`,
  );
  const wav = (audioItem ? audio.find((file) => file.fileId === recordingId) : undefined)
    ?? audio.find((file) => file.role === "extracted_audio" && file.sourceVideoFileId === recordingId)
    ?? audio.find((file) => recordingId != null && file.sourceOffsetMs != null) ?? audio[0];
  const [screenId, setScreenId] = useState<number | null>(null);
  const screenFile = screen.find((file) => file.fileId === screenId)
    ?? screen.find((file) => file.fileId === recordingId) ?? screen.find((file) => file.sourceOffsetMs != null) ?? screen[0];
  const jobs = data?.jobs ?? [];
  const pending = jobs.find(({ status }) => pendingStatus.has(status));
  const pendingId = pending?.id;
  const screenPending = screenJobs.data?.jobs.some(({ status }) => pendingStatus.has(status));
  const voiceReady = hasSpeech.some((track) => track.fileId === wav?.fileId);
  const screenReady = screenJobs.data?.jobs.some((job) => job.screenFileId === screenFile?.fileId && job.status === "complete");
  const [busy, setBusy] = useState(false);
  const [includeWhisper, setIncludeWhisper] = useState(true);
  const [includeOcr, setIncludeOcr] = useState(false);
  const [failure, setFailure] = useState("");
  const requests = useRef(new Map<string, string>());
  const whisperSelected = includeWhisper && !voiceReady;
  const ocrSelected = !audioItem && includeOcr && !screenReady;
  const missingSources = [whisperSelected && !wav && "an audio track", ocrSelected && !screenFile && "a screen video"].filter(Boolean);
  const sourceNote = missingSources.length
    ? `Add ${missingSources.join(" and ")}, or generate ${missingSources.length === 1 ? "it" : "them"} in the CPU pass.`
    : null;
  const sourceNoteId = useId();
  const needsWhisper = whisperSelected && !pending && Boolean(wav);
  const needsOcr = ocrSelected && !screenPending && Boolean(screenFile);
  const transcribe = needsWhisper && data?.configured === true;
  const recognize = needsOcr && screenJobs.data?.configured === true;
  const requiresGpu = (needsWhisper && data?.configured === false) || (needsOcr && screenJobs.data?.configured === false);
  const canStart = !missingSources.length && !busy && (!needsWhisper || transcribe) && (!needsOcr || recognize)
    && (transcribe || recognize);
  const canRefresh = screenReady && !busy && !screenPending && screenJobs.data?.configured === true;
  const runLabel = busy ? "Submitting…" : !canStart && (pending || screenPending) ? "GPU jobs running…"
    : (voiceReady || screenReady) && !whisperSelected && !ocrSelected ? "GPU pass complete" : "Run GPU pass";

  useEffect(() => { onRunningChange(busy || Boolean(pending || screenPending)); }, [busy, pending, screenPending, onRunningChange]);
  useEffect(() => { if (deletedTrackId != null) void reload(); }, [deletedTrackId, reload]);
  useEffect(() => {
    if (pendingId === undefined) return;
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const { job } = await api<{ job: GpuJob }>(`${transcriptionEndpoint}/${pendingId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
        if (job.status === "complete") void onSaved();
        if (!pendingStatus.has(job.status)) return;
      } catch (caught) {
        if (!controller.signal.aborted) setFailure(caught instanceof Error ? caught.message : String(caught));
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 5000);
    }
    timer = window.setTimeout(() => void poll(), 2500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pendingId, onSaved, setData]);

  async function submit<T extends { id: number }>(endpoint: string, input: object) {
    const key = JSON.stringify([endpoint, input]);
    const requestId = requests.current.get(key) ?? crypto.randomUUID();
    requests.current.set(key, requestId);
    const { job } = await api<{ job: T }>(endpoint, { method: "POST", body: JSON.stringify({ ...input, requestId }) });
    requests.current.delete(key);
    return job;
  }

  async function start(refreshOcr = false) {
    if (refreshOcr ? !canRefresh : !canStart) return;
    setBusy(true);
    setFailure("");
    try {
      const outcomes = await Promise.allSettled([
        !refreshOcr && transcribe && wav && submit<GpuJob>(transcriptionEndpoint, { contentId, sourceFileId: wav.fileId, vocabulary }).then((job) => {
          setData((current) => current && { ...current, jobs: [job, ...current.jobs.filter((old) => old.id !== job.id)] });
          if (job.status === "complete") void onSaved();
        }),
        (refreshOcr || recognize) && screenFile && submit<NonNullable<typeof screenJobs.data>["jobs"][number]>("/api/director/screen-ocr",
          { contentId, screenFileId: screenFile.fileId, ...(refreshOcr && { refresh: true }) }).then((job) => {
          screenJobs.setData((current) => current && { ...current, jobs: [job, ...current.jobs.filter((old) => old.id !== job.id)] });
          if (job.status === "complete") void onSaved();
        }),
      ]);
      setFailure(outcomes.flatMap((result, index) => result.status === "rejected"
        ? [`${index === 0 ? "Whisper" : "Screen OCR"} · ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`]
        : []).join(" "));
    } finally { setBusy(false); }
  }

  return <div className="director-operation">
    {!audioItem && <p className="director-status-note">Whisper and Screen OCR run as separate GPU jobs.</p>}
    <div className="director-actions">
      <label className="object-editor-check">
        <input type="checkbox" checked={whisperSelected} disabled={busy || voiceReady}
          onChange={(event) => setIncludeWhisper(event.target.checked)} />Whisper audio transcription
      </label>
      {voiceReady && <span className="director-job-status" data-status="complete">Transcript saved</span>}
    </div>
    {!audioItem && <div className="director-actions">
      <label className="object-editor-check">
        <input type="checkbox" checked={ocrSelected} disabled={busy || screenReady}
          onChange={(event) => setIncludeOcr(event.target.checked)} />Screen OCR
      </label>
      {screenReady && <span className="director-job-status" data-status="complete">Screen text saved</span>}
      {screen.length > 1 && <label>Screen video<select value={screenFile?.fileId}
        onChange={(event) => setScreenId(Number(event.target.value))}>
        {screen.map(({ fileId, title, filename }) => <option value={fileId} key={fileId}>{title || filename || `Screen video #${fileId}`}</option>)}
      </select></label>}
    </div>}
    {sourceNote && <p id={sourceNoteId} className="director-status-note">{sourceNote}</p>}
    {requiresGpu && <p className="director-status-note">Configure the RunPod GPU endpoint.</p>}
    {children}
    {(failure || error != null) && <p className="inline-error" role="alert">{failure || String(error)}</p>}
    <DirectorScreenOcr crops={screen} list={screenJobs} onSaved={onSaved} />
    {screenReady && <details>
      <summary>Screen OCR options</summary>
      <button type="button" className="button button--quiet" disabled={!canRefresh}
        onClick={() => void start(true)}>Refresh screen text using keyboard timing</button>
    </details>}
    {jobs.length > 0 && <ul className="director-jobs" aria-label="Whisper transcription jobs" aria-live="polite">
      {jobs.map((job) => <DirectorGpuJob key={job.id} job={job} task="Whisper" />)}
    </ul>}
    <div className="director-actions">
      <button type="button" className="button" disabled={!canStart} aria-describedby={sourceNote ? sourceNoteId : undefined}
        onClick={() => void start()}>
        {runLabel}
      </button>
    </div>
  </div>;
}

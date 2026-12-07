import { useCallback, useEffect, useRef, useState } from "react";
import { uploadDirectorSource } from "../r2-multipart";
import { DirectorExtraction } from "./DirectorExtraction";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, DirectorTextImport, DirectorTrackRow, type DirectorTrackList } from "./DirectorMetadata";
import { DirectorPlan } from "./DirectorPlan";

type DirectorFile = { fileId: number; role: string; filename: string | null };
export type DirectorContent = { id: number; title: string; groupName: string; sequence: number | null; primaryFileId: number | null };
const sourceLabels = {
  recording: { name: "OBS recording (MP4)", button: "Upload recording", accept: ".mp4,video/mp4" },
  audio: { name: "Audio clip (WAV, MP3, or M4A)", button: "Upload audio", accept: ".wav,.mp3,.m4a" },
};

function DirectorSourceUpload({ kind, replacing = false, onSelect, onSaved }: {
  kind: keyof typeof sourceLabels;
  replacing?: boolean;
  onSelect?: (file: File | null) => void;
  onSaved?: (id: number) => void;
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
      const result = await uploadDirectorSource(file, kind, {
        signal: current.signal,
        onProgress: (bytes, total) => setProgress(bytes / total),
      });
      setSavedId(result.fileId);
      onSaved?.(result.fileId);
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
          {message ? "Resume upload" : replacing ? "Upload replacement recording" : labels.button}
        </button>}
    </div>}
    {busy && <progress value={progress} max={1} aria-label={`Uploading ${kind}`} />}
    {message && <p className="object-editor-note" role="status">{message}</p>}
    {savedId !== null && <p className="object-editor-note" role="status">Saved in Files as #{savedId}.</p>}
  </div>;
}

export function CodingSessionEditor({ content }: { content: DirectorContent }) {
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [uploadedRecordingId, setUploadedRecordingId] = useState<number | null>(null);
  const [attachedId, setAttachedId] = useState(content.primaryFileId);
  const attachedFile = useRef(content.primaryFileId);
  const [attachError, setAttachError] = useState("");
  const attaching = useRef(false);
  const [selectedAudio, setSelectedAudio] = useState<AudioSource | null>(null);
  const pendingAudio = useRef<File | null>(null);
  const [unattachedAudio, setUnattachedAudio] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const contentId = content.id;
  const tracksUrl = `/api/content-items/${contentId}/metadata-tracks`;
  const sources = useApi<{ files: DirectorFile[] }>(`/api/content-items/${contentId}/director-files`);
  const catalog = useApi<DirectorTrackList>(tracksUrl);
  const searchResults = useApi<DirectorTrackList>(query ? `${tracksUrl}?q=${encodeURIComponent(query)}` : null);
  const files = sources.data?.files ?? [];
  const tracks = catalog.data?.tracks ?? [];
  const results = query ? searchResults : catalog;
  const visibleTracks = results.data?.tracks ?? [];
  const refreshAll = useCallback(async () => {
    await Promise.all([sources.reload(), catalog.reload(), searchResults.reload()]);
  }, [sources.reload, catalog.reload, searchResults.reload]);

  async function attachRecording(fileId: number) {
    if (attaching.current) return;
    attaching.current = true;
    setAttachError("");
    try {
      await api(`/api/content-items/${contentId}/recording`, {
        method: "PUT", body: JSON.stringify({ fileId, previousFileId: attachedFile.current }),
      });
      attachedFile.current = fileId;
      setAttachedId(fileId);
      await sources.reload();
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : "Could not attach the recording.");
    } finally { attaching.current = false; }
  }

  async function attachAudio(fileId: number) {
    setUnattachedAudio(null);
    setAttachError("");
    try {
      await api(`/api/content-items/${contentId}/director-audio`, { method: "PUT", body: JSON.stringify({ fileId }) });
      setSelectedAudio({ fileId, originalFilename: pendingAudio.current?.name ?? null });
      await refreshAll();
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

  const fileNames: Record<string, string> = { primary: "Primary file", recording: "Recording", keyboard_capture: "Keyboard log",
    transcript: "Transcript file", face_crop: "Face crop", extracted_audio: "Extracted audio", source_audio: "Source audio",
    cover: "Cover", export: "Export", summary: "Summary" };
  const distinctFiles = new Map<number, DirectorFile>();
  for (const file of files) {
    if (!distinctFiles.has(file.fileId) || file.role !== "primary") distinctFiles.set(file.fileId, file);
  }

  return <div className="coding-session-fields">
    <section className="director-stage" aria-labelledby="director-sources">
      <h2 id="director-sources">Sources</h2>
      <DirectorRow title="Recording">
        <DirectorSourceUpload kind="recording" replacing={attachedId !== null}
          onSelect={(file) => { setRecording(file); setUploadedRecordingId(null); }}
          onSaved={(id) => { setUploadedRecordingId(id); void attachRecording(id); }} />
      </DirectorRow>
      <DirectorRow title="Audio">
        <DirectorSourceUpload kind="audio" onSelect={(file) => { pendingAudio.current = file; }}
          onSaved={(id) => void attachAudio(id)} />
        {unattachedAudio != null && <div><button type="button" className="button button--quiet"
          onClick={() => void attachAudio(unattachedAudio)}>Attach uploaded audio</button></div>}
      </DirectorRow>
      <DirectorTextImport endpoint={tracksUrl} onSaved={refreshAll} />
      {attachError && <p className="inline-error" role="alert">{attachError}</p>}
      {sources.error != null && <p className="inline-error" role="alert">{String(sources.error)}</p>}
      {[...distinctFiles.values()].map((file) => <DirectorRow key={file.fileId}
        title={file.filename || `File #${file.fileId}`} detail={fileNames[file.role] ?? file.role}>
        <a href={`/api/files/${file.fileId}/download`}>Download file</a>
      </DirectorRow>)}
    </section>

    <DirectorPlan contentId={contentId} recordingId={attachedId} tracks={tracks} cleanup={<>
      <DirectorRow title="Extract face and audio">
        <DirectorExtraction open localUrl={recordingUrl} uploadedId={uploadedRecordingId}
          contentId={contentId} attachedId={attachedId} onAttach={attachRecording} onUseAudio={setSelectedAudio}
          onOutputsSaved={refreshAll} />
      </DirectorRow>
      <DirectorRow title="Transcribe audio">
        <DirectorTranscription contentId={contentId} extractedAudio={selectedAudio}
          attachedAudio={files.filter(({ role }) => role === "extracted_audio" || role === "source_audio")}
          onSaved={refreshAll} />
      </DirectorRow>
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
      {visibleTracks.map((track) => <DirectorTrackRow key={track.id} endpoint={tracksUrl} track={track} onSaved={refreshAll} />)}
      {results.data?.hasMore && <p className="object-editor-note">Showing the first 200 tracks. Search to narrow the list.</p>}
    </>} />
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

function DirectorTranscription({ contentId, extractedAudio, attachedAudio, onSaved }: {
  contentId: number; extractedAudio: AudioSource | null; attachedAudio: DirectorFile[]; onSaved: () => Promise<void>;
}) {
  const { data, error, loading, setData } = useApi<{ configured: boolean; sources: AudioSource[]; jobs: TranscriptJob[] }>(
    `${transcriptionEndpoint}?contentId=${contentId}`,
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const submission = useRef<{ sourceFileId: number; requestId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const jobs = data?.jobs ?? [];
  const pending = jobs.find(({ status }) => ["queued", "preparing", "rendering"].includes(status));
  const pendingId = pending?.id;
  const sources = new Map<number, AudioSource>();
  for (const file of attachedAudio) sources.set(file.fileId, { fileId: file.fileId, originalFilename: file.filename });
  for (const file of data?.sources ?? []) sources.set(file.fileId, file);
  if (extractedAudio) sources.set(extractedAudio.fileId, extractedAudio);
  const sourceFileId = (selectedId ?? attachedAudio[0]?.fileId) || "";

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
      if (submission.current?.sourceFileId !== sourceFileId) submission.current = { sourceFileId, requestId: crypto.randomUUID() };
      const { job } = await api<{ job: TranscriptJob }>(transcriptionEndpoint, {
        method: "POST", body: JSON.stringify({ contentId, sourceFileId, requestId: submission.current.requestId }),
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
    {data?.configured === false && <p className="object-editor-note">Set up the RunPod endpoint to transcribe audio.</p>}
    <div className="director-actions">
      <button type="button" className="button" disabled={loading || !data?.configured || !sourceFileId || !!pending || busy}
        onClick={() => void start()}>{busy ? "Submitting…" : "Generate word timestamps"}</button>
    </div>
    {(failure || error instanceof Error) && <p className="inline-error" role="alert">{failure || (error as Error).message}</p>}
    {jobs.length > 0 && <div className="director-jobs" aria-live="polite">{jobs.map((job) => <section key={job.id}>
      <strong>{job.sourceFilename}</strong>
      <span>{transcriptionLabels[job.status]}{job.wordCount != null && ` · ${job.wordCount.toLocaleString()} words`}</span>
      {job.error && <p className="object-editor-note">{job.error}</p>}
      {job.trackId && <a href={`/api/content-items/${contentId}/metadata-tracks/${job.trackId}/data`}>Download timed transcript</a>}
      {job.transcriptFileId && <div className="director-actions">
        <a className="button button--quiet" href={`/api/files/${job.transcriptFileId}/download`}>Download transcript JSON</a>
      </div>}
    </section>)}</div>}
  </div>;
}

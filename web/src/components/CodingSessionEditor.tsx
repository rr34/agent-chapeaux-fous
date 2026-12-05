import { useCallback, useEffect, useRef, useState } from "react";
import { uploadDirectorSource } from "../r2-multipart";
import { DirectorExtraction } from "./DirectorExtraction";
import { api } from "../api";
import { useApi } from "../hooks";

type DirectorFile = { fileId: number; role: string; filename: string | null };
export type DirectorContent = { id: number; title: string; groupName: string; sequence: number | null; primaryFileId: number | null };
const sourceLabels = {
  recording: { name: "OBS recording (MP4)", button: "Upload recording", accept: ".mp4,video/mp4" },
  keyboard: { name: "Keyboard log (JSONL)", button: "Upload keyboard log", accept: ".jsonl,.ndjson,application/x-ndjson" },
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
  const [orientation, setOrientation] = useState("portrait");
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [uploadedRecordingId, setUploadedRecordingId] = useState<number | null>(null);
  const attachedFile = useRef(content.primaryFileId);
  const [attachedId, setAttachedId] = useState(attachedFile.current);
  const [attachError, setAttachError] = useState("");
  const attaching = useRef(false);
  const [files, setFiles] = useState<DirectorFile[]>([]);
  const [uploadedKeyboardId, setUploadedKeyboardId] = useState<number | null>(null);
  const keyboardFile = useRef<number | null>(null);
  const [keyboardBusy, setKeyboardBusy] = useState(false);
  const [extractedAudio, setExtractedAudio] = useState<{ fileId: number; originalFilename: string } | null>(null);
  const contentId = content.id;
  const filesUrl = `/api/content-items/${contentId}/director-files`;

  const refreshFiles = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await api<{ files: DirectorFile[] }>(filesUrl, { signal });
      if (signal?.aborted) return;
      keyboardFile.current = result.files.find(({ role }) => role === "keyboard_capture")?.fileId ?? null;
      setFiles(result.files);
    } catch (error) {
      if (!signal?.aborted) setAttachError(error instanceof Error ? error.message : "Could not load attached files.");
    }
  }, [filesUrl]);

  useEffect(() => {
    const controller = new AbortController();
    void refreshFiles(controller.signal);
    return () => controller.abort();
  }, [refreshFiles]);

  async function attachRecording(fileId: number) {
    if (attaching.current) return;
    attaching.current = true;
    setAttachError("");
    try {
      await api(`/api/content-items/${content.id}/recording`, {
        method: "PUT", body: JSON.stringify({ fileId, previousFileId: attachedFile.current }),
      });
      attachedFile.current = fileId;
      setAttachedId(fileId);
      await refreshFiles();
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : "Could not attach the recording.");
    } finally { attaching.current = false; }
  }

  async function attachKeyboard(fileId: number) {
    if (keyboardBusy) return;
    setKeyboardBusy(true);
    setAttachError("");
    try {
      await api(`/api/content-items/${contentId}/keyboard-capture`, {
        method: "PUT", body: JSON.stringify({ fileId, previousFileId: keyboardFile.current }),
      });
      await refreshFiles();
      setUploadedKeyboardId(null);
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : "Could not attach the keyboard log.");
    } finally { setKeyboardBusy(false); }
  }

  useEffect(() => {
    const url = recording ? URL.createObjectURL(recording) : "";
    setRecordingUrl(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [recording]);

  return <div className="coding-session-fields">
      <div className="object-editor-grid">
        <label>Output orientation<select value={orientation} onChange={(event) => setOrientation(event.target.value)}>
          <option value="portrait">Portrait (2:3)</option>
          <option value="landscape">Landscape (3:2)</option>
        </select></label>
      </div>
      <fieldset>
        <legend>Source files</legend>
        <div className="object-editor-grid">
          <DirectorSourceUpload kind="recording" replacing={attachedId !== null}
            onSelect={(file) => { setRecording(file); setUploadedRecordingId(null); }}
            onSaved={(id) => { setUploadedRecordingId(id); void attachRecording(id); }} />
          <DirectorSourceUpload kind="keyboard" onSelect={() => setUploadedKeyboardId(null)}
            onSaved={(id) => { setUploadedKeyboardId(id); void attachKeyboard(id); }} />
        </div>
        {uploadedKeyboardId !== null && !keyboardBusy && <div className="director-actions">
          <button type="button" className="button button--quiet" onClick={() => void attachKeyboard(uploadedKeyboardId)}>Attach uploaded keyboard log</button>
        </div>}
        {files.length > 0 && <details className="library-transcript">
          <summary>Attached files</summary>
          <ul>{files.map((file) => <li key={`${file.role}:${file.fileId}`}>
            {file.role.replaceAll("_", " ")} · <a href={`/api/files/${file.fileId}/download`}>{file.filename || `File #${file.fileId}`}</a>
          </li>)}</ul>
        </details>}
      </fieldset>
      <DirectorExtraction open localUrl={recordingUrl} uploadedId={uploadedRecordingId}
        contentId={contentId} attachedId={attachedId} onAttach={attachRecording} onUseAudio={setExtractedAudio}
        onOutputsSaved={refreshFiles} />
      <DirectorTranscription contentId={contentId} extractedAudio={extractedAudio}
        attachedAudio={files.filter(({ role }) => role === "extracted_audio")}
        onSaved={refreshFiles} />
      {attachError && <p className="inline-error" role="alert">{attachError}</p>}
      <fieldset>
        <legend>Codex chats</legend>
        <div className="object-editor-grid">
          <label>First chat<textarea rows={4} /></label>
          <label>Second chat (optional)<textarea rows={4} /></label>
        </div>
      </fieldset>
      <fieldset>
        <legend>Opening, credits, and cover</legend>
        <div className="object-editor-grid">
          <label>Opening text<textarea rows={2} maxLength={300} /></label>
          <label>Credits<textarea rows={2} maxLength={1200} /></label>
          <label>Thumbnail hook<input maxLength={200} /></label>
        </div>
      </fieldset>
  </div>;
}

type AudioSource = { fileId: number; originalFilename: string | null };
type TranscriptJob = {
  id: number; status: "queued" | "preparing" | "rendering" | "complete" | "error" | "cancelled";
  sourceFilename: string; transcriptFileId: number | null; wordCount: number | null; error: string | null;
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
  const [uploadedAudio, setUploadedAudio] = useState<AudioSource | null>(null);
  const uploadSelection = useRef<File | null>(null);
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
  if (uploadedAudio) sources.set(uploadedAudio.fileId, uploadedAudio);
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

  return <fieldset>
    <legend>Transcribe audio</legend>
    <div className="object-editor-grid">
      <label>Audio source<select value={sourceFileId} onChange={(event) => setSelectedId(Number(event.target.value))}>
        <option value="">Choose stored audio</option>
        {[...sources.values()].map((file) => <option value={file.fileId} key={file.fileId}>
          #{file.fileId} {file.originalFilename || "Audio"}
        </option>)}
      </select></label>
      <DirectorSourceUpload kind="audio" onSelect={(file) => { uploadSelection.current = file; }} onSaved={(fileId) => {
        setUploadedAudio({ fileId, originalFilename: uploadSelection.current?.name ?? null });
        setSelectedId(fileId);
      }} />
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
      {job.transcriptFileId && <div className="director-actions">
        <a className="button button--quiet" href={`/api/files/${job.transcriptFileId}/download`}>Download transcript JSON</a>
      </div>}
    </section>)}</div>}
  </fieldset>;
}

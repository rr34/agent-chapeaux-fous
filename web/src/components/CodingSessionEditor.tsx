import { useEffect, useId, useRef, useState } from "react";
import { uploadDirectorSource } from "../r2-multipart";
import { DirectorExtraction } from "./DirectorExtraction";
import { api } from "../api";

type DirectorFile = { fileId: number; role: string; filename: string | null };

function DirectorSourceUpload({ kind, replacing = false, onSelect, onSaved }: {
  kind: "recording" | "keyboard";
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
    <label>{kind === "recording" ? "OBS recording (MP4)" : "Keyboard log (JSONL)"}
      <input type="file" disabled={busy}
        accept={kind === "recording" ? ".mp4,video/mp4" : ".jsonl,.ndjson,application/x-ndjson"}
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
          {message ? "Resume upload" : kind === "keyboard" ? "Upload keyboard log" : replacing ? "Upload replacement recording" : "Upload recording"}
        </button>}
    </div>}
    {busy && <progress value={progress} max={1} aria-label={`Uploading ${kind}`} />}
    {message && <p className="object-editor-note" role="status">{message}</p>}
    {savedId !== null && <p className="object-editor-note" role="status">Saved in Files as #{savedId}.</p>}
  </div>;
}

export function CodingSessionEditor({ open, groups, selectedGroupId, content, onRecordingAttached, onClose }: {
  open: boolean;
  groups: { value: string; label: string }[];
  selectedGroupId: string;
  content?: { id: number; title: string; groupId: string; primaryFileId: number | null };
  onRecordingAttached?: () => void | Promise<void>;
  onClose: () => void;
}) {
  const headingId = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [groupOverride, setGroupOverride] = useState("");
  const [orientation, setOrientation] = useState("portrait");
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [uploadedRecordingId, setUploadedRecordingId] = useState<number | null>(null);
  const attachedFile = useRef(content?.primaryFileId ?? null);
  const [attachedId, setAttachedId] = useState(attachedFile.current);
  const [attachError, setAttachError] = useState("");
  const attaching = useRef(false);
  const [files, setFiles] = useState<DirectorFile[]>([]);
  const [uploadedKeyboardId, setUploadedKeyboardId] = useState<number | null>(null);
  const keyboardFile = useRef<number | null>(null);
  const [keyboardBusy, setKeyboardBusy] = useState(false);
  const contentId = content?.id;
  const filesUrl = contentId ? `/api/content-items/${contentId}/director-files` : "";

  useEffect(() => {
    if (!open || !filesUrl) return;
    const controller = new AbortController();
    void api<{ files: DirectorFile[] }>(filesUrl, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        keyboardFile.current = result.files.find(({ role }) => role === "keyboard_capture")?.fileId ?? null;
        setFiles(result.files);
      })
      .catch((error) => { if (!controller.signal.aborted) setAttachError(error.message); });
    return () => controller.abort();
  }, [open, filesUrl]);

  async function refreshFiles() {
    const result = await api<{ files: DirectorFile[] }>(filesUrl);
    keyboardFile.current = result.files.find(({ role }) => role === "keyboard_capture")?.fileId ?? null;
    setFiles(result.files);
  }

  async function attachRecording(fileId: number) {
    if (!content || attaching.current) return;
    attaching.current = true;
    setAttachError("");
    try {
      await api(`/api/content-items/${content.id}/recording`, {
        method: "PUT", body: JSON.stringify({ fileId, previousFileId: attachedFile.current }),
      });
      attachedFile.current = fileId;
      setAttachedId(fileId);
      await refreshFiles();
      await onRecordingAttached?.();
    } catch (error) {
      setAttachError(error instanceof Error ? error.message : "Could not attach the recording.");
    } finally { attaching.current = false; }
  }

  async function attachKeyboard(fileId: number) {
    if (!contentId || keyboardBusy) return;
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

  const fallbackGroupId = groups.some((group) => group.value === selectedGroupId)
    ? selectedGroupId : groups[0]?.value ?? "";
  const groupId = content?.groupId ?? (groups.some((group) => group.value === groupOverride) ? groupOverride : fallbackGroupId);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      titleInput.current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  useEffect(() => {
    const url = recording ? URL.createObjectURL(recording) : "";
    setRecordingUrl(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [recording]);

  return <dialog ref={dialog} className="object-editor coding-session-editor" aria-labelledby={headingId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className="object-editor-heading">
      <h2 id={headingId}>{content ? "Upload content" : "Agent Director"}</h2>
      <button className="button button--quiet" type="button" onClick={onClose}>Close</button>
    </header>
    <div className="coding-session-fields">
      <p className="object-editor-note">{content
        ? "Upload a recording or keyboard log to attach it to this Library video."
        : "Upload source files to save them in Files. Draft fields stay in this editor while the Library is open."}</p>
      <div className="object-editor-grid">
        <label>Title<input ref={titleInput} maxLength={200} defaultValue={content?.title} readOnly={Boolean(content)} /></label>
        <label>Library group<select value={groupId} disabled={Boolean(content)} onChange={(event) => setGroupOverride(event.target.value)}>
          {!groups.length && <option value="">No groups available</option>}
          {groups.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select></label>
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
            onSaved={(id) => { if (contentId) { setUploadedKeyboardId(id); void attachKeyboard(id); } }} />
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
      <DirectorExtraction open={open} localUrl={recordingUrl} uploadedId={uploadedRecordingId}
        contentId={content?.id} attachedId={attachedId} onAttach={content ? attachRecording : undefined} />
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
    </div>
  </dialog>;
}

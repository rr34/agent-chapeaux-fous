import { useEffect, useId, useRef, useState } from "react";
import { uploadDirectorSource } from "../r2-multipart";

function DirectorSourceUpload({ kind, onSelect }: {
  kind: "recording" | "keyboard";
  onSelect?: (file: File | null) => void;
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
          {message ? "Resume upload" : kind === "recording" ? "Upload recording" : "Upload keyboard log"}
        </button>}
    </div>}
    {busy && <progress value={progress} max={1} aria-label={`Uploading ${kind}`} />}
    {message && <p className="object-editor-note" role="status">{message}</p>}
    {savedId !== null && <p className="object-editor-note" role="status">Saved in Files as #{savedId}.</p>}
  </div>;
}

export function CodingSessionEditor({ open, groups, selectedGroupId, onClose }: {
  open: boolean;
  groups: { value: string; label: string }[];
  selectedGroupId: string;
  onClose: () => void;
}) {
  const headingId = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [groupOverride, setGroupOverride] = useState("");
  const [orientation, setOrientation] = useState("portrait");
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [playbackError, setPlaybackError] = useState(false);

  const fallbackGroupId = groups.some((group) => group.value === selectedGroupId)
    ? selectedGroupId : groups[0]?.value ?? "";
  const groupId = groups.some((group) => group.value === groupOverride) ? groupOverride : fallbackGroupId;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      titleInput.current?.focus();
    } else if (!open && element.open) {
      video.current?.pause();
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
      <h2 id={headingId}>Agent Director</h2>
      <button className="button button--quiet" type="button" onClick={onClose}>Close</button>
    </header>
    <div className="coding-session-fields">
      <p className="object-editor-note">Upload source files to save them in Files. The remaining draft fields stay in this editor while the Library is open.</p>
      <div className="object-editor-grid">
        <label>Title<input ref={titleInput} maxLength={200} /></label>
        <label>Library group<select value={groupId} onChange={(event) => setGroupOverride(event.target.value)}>
          {!groups.length && <option value="">No groups available</option>}
          {groups.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Orientation<select value={orientation} onChange={(event) => setOrientation(event.target.value)}>
          <option value="portrait">Portrait (2:3)</option>
          <option value="landscape">Landscape (16:9)</option>
        </select></label>
      </div>
      <fieldset>
        <legend>Source files</legend>
        <div className="object-editor-grid">
          <DirectorSourceUpload kind="recording" onSelect={(file) => { setRecording(file); setPlaybackError(false); }} />
          <DirectorSourceUpload kind="keyboard" />
        </div>
        {recordingUrl && <video key={recordingUrl} ref={video} src={recordingUrl} controls playsInline
          preload="metadata" aria-label="Source recording preview" onError={() => setPlaybackError(true)} />}
        {playbackError && <p role="status" className="object-editor-note">This browser couldn’t play the selected recording.</p>}
      </fieldset>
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

import { useEffect, useId, useRef, useState } from "react";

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
      <p className="object-editor-note">This draft stays in the editor while the Library is open. Uploads and rendering aren’t connected yet.</p>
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
          <label>OBS recording (MP4)<input type="file" accept=".mp4,video/mp4"
            onChange={(event) => { setRecording(event.target.files?.[0] ?? null); setPlaybackError(false); }} /></label>
          <label>Keyboard log (JSONL)<input type="file" accept=".jsonl,.ndjson,application/x-ndjson" /></label>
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

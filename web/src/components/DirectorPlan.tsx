import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, type DirectorTrack } from "./DirectorMetadata";

type Anchor = { keyboardUs: number; sourceUs: number };
type KeyboardAlignment = { trackId: number; recordingFileId: number; first: Anchor; last: Anchor };
type Studio = {
  orientation: "portrait" | "landscape"; opening: string; credits: string; hook: string;
  trackIds: number[]; keyboard?: KeyboardAlignment;
};
type Plan = { plan: { studio?: Studio } | null; version: string };
const empty: Studio = { orientation: "portrait", opening: "", credits: "", hook: "", trackIds: [] };
const anchorFields = ["firstKeyboard", "firstRecording", "lastKeyboard", "lastRecording"] as const;
const anchorLabels = ["First tap in capture (seconds)", "First tap in recording (seconds)",
  "Last tap in capture (seconds)", "Last tap in recording (seconds)"];

export function DirectorPlan({ contentId, recordingId, tracks, cleanup }: {
  contentId: number; recordingId: number | null; tracks: DirectorTrack[]; cleanup: ReactNode;
}) {
  const path = `/api/content-items/${contentId}/director-plan`;
  const { data, error, reload, setData } = useApi<Plan>(path);
  const [studio, setStudio] = useState(empty);
  const [syncTrack, setSyncTrack] = useState<number | null>(null);
  const [anchors, setAnchors] = useState(["", "", "", ""]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [loaded, setLoaded] = useState(false);
  const previousRecording = useRef(recordingId);
  const keyboardTracks = tracks.filter((track) => track.kind === "keyboard");

  useEffect(() => {
    if (!data || loaded) return;
    const value = data.plan?.studio ?? empty;
    setStudio(value);
    if (value.keyboard && value.keyboard.recordingFileId === recordingId) {
      const { trackId, first, last } = value.keyboard;
      setSyncTrack(trackId);
      setAnchors([first.keyboardUs, first.sourceUs, last.keyboardUs, last.sourceUs].map((time) => String(time / 1_000_000)));
    }
    setLoaded(true);
  }, [data, loaded, recordingId]);

  useEffect(() => {
    if (previousRecording.current === recordingId) return;
    previousRecording.current = recordingId;
    setSyncTrack(null);
    setAnchors(["", "", "", ""]);
    void reload();
  }, [recordingId, reload]);

  async function save() {
    if (!data || busy) return;
    setFailure("");
    setMessage("");
    setBusy(true);
    try {
      const selected: Studio = { ...studio, keyboard: undefined };
      if (syncTrack != null) {
        if (!recordingId || anchors.some((value) => value.trim() === "")) throw new Error("Select a recording and enter all four sync times.");
        const [firstKeyboard, firstRecording, lastKeyboard, lastRecording] = anchors.map((value) => Math.round(Number(value) * 1_000_000));
        selected.keyboard = { trackId: syncTrack, recordingFileId: recordingId,
          first: { keyboardUs: firstKeyboard, sourceUs: firstRecording },
          last: { keyboardUs: lastKeyboard, sourceUs: lastRecording } };
      }
      const result = await api<Plan>(`${path}/studio`, {
        method: "PUT", body: JSON.stringify({ version: data.version, studio: selected }),
      });
      setData(result);
      setMessage("Director setup saved.");
    } catch (caught) { setFailure(caught instanceof Error ? caught.message : "Could not save Director setup."); }
    finally { setBusy(false); }
  }

  return <>
    <section className="director-stage" aria-labelledby="director-cleanup">
    <h2 id="director-cleanup">Clean up</h2>
    {cleanup}
    <DirectorRow title="Keyboard alignment">
      <label>Keyboard track<select value={syncTrack ?? ""} disabled={!loaded || busy || !recordingId}
        onChange={(event) => setSyncTrack(Number(event.target.value) || null)}>
        <option value="">No alignment selected</option>
        {keyboardTracks.map((track) => <option key={track.id} value={track.id}>{track.label}</option>)}
      </select></label>
      {syncTrack != null && <div className="object-editor-grid">{anchorFields.map((field, index) => <label key={field}>
        {anchorLabels[index]}<input type="number" step="any" min="0" value={anchors[index]} disabled={busy}
          onChange={(event) => {
            const value = event.target.value;
            setAnchors((current) => current.map((time, position) => position === index ? value : time));
          }} />
      </label>)}</div>}
      {syncTrack != null && anchors.every((time) => time.trim() !== "") && Number(anchors[2]) > Number(anchors[0])
        && Number(anchors[3]) > Number(anchors[1]) && <p className="object-editor-note">
        Capture start on recording clock: {(Number(anchors[1]) - Number(anchors[0]) *
          (Number(anchors[3]) - Number(anchors[1])) / (Number(anchors[2]) - Number(anchors[0]))).toFixed(3)} s
      </p>}
    </DirectorRow>
    </section>
    <section className="director-stage" aria-labelledby="director-use">
    <h2 id="director-use">Use in video</h2>
    <DirectorRow title="Production settings">
      <div className="object-editor-grid">
        <label>Output orientation<select value={studio.orientation} disabled={!loaded || busy} onChange={(event) =>
          setStudio({ ...studio, orientation: event.target.value === "landscape" ? "landscape" : "portrait" })}>
          <option value="portrait">Portrait (2:3)</option><option value="landscape">Landscape (3:2)</option>
        </select></label>
        <label>Thumbnail hook<input value={studio.hook} disabled={!loaded || busy} maxLength={200}
          onChange={(event) => setStudio({ ...studio, hook: event.target.value })} /></label>
        <label>Opening text<textarea rows={2} value={studio.opening} disabled={!loaded || busy} maxLength={300}
          onChange={(event) => setStudio({ ...studio, opening: event.target.value })} /></label>
        <label>Credits<textarea rows={2} value={studio.credits} disabled={!loaded || busy} maxLength={1200}
          onChange={(event) => setStudio({ ...studio, credits: event.target.value })} /></label>
      </div>
      {tracks.length > 0 && <fieldset>
        <legend>Tracks to use</legend>
        {tracks.map((track) => <label className="object-editor-check" key={track.id}>
          <input type="checkbox" disabled={!loaded || busy} checked={studio.trackIds.includes(track.id)}
            onChange={(event) => {
              const checked = event.target.checked;
              setStudio((current) => ({ ...current, trackIds: checked
                ? [...current.trackIds, track.id] : current.trackIds.filter((id) => id !== track.id) }));
            }} />
          {track.label} · #{track.id}
        </label>)}
      </fieldset>}
      <div className="director-actions">
        <button type="button" className="button" disabled={!loaded || busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save Director setup"}
        </button>
        {(failure || error != null) && <button type="button" className="button button--quiet" disabled={busy}
          onClick={() => { setFailure(""); setLoaded(false); setData(null); void reload(); }}>Reload saved setup</button>}
      </div>
      {message && <p className="object-editor-note" role="status">{message}</p>}
      {(failure || error != null) && <p className="inline-error" role="alert">{failure || String(error)}</p>}
    </DirectorRow>
    </section>
  </>;
}

import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import type { DirectorTrack } from "./DirectorMetadata";

export type ShortRange = [number | null, number | null];
type ShortJob = {
  id: number; sourceFileId: number; startMs: number; endMs: number; outputFileId: number | null;
  status: "preparing" | "rendering" | "complete" | "error" | "cancelled"; error: string | null;
};

const endpoint = "/api/director/shorts";
const labels = { preparing: "Submitting to RunPod", rendering: "On RunPod", complete: "Ready", error: "Failed", cancelled: "Cancelled" };
const pending = (job: ShortJob) => job.status === "preparing" || job.status === "rendering";
const second = 1_000_000;

export function DirectorShort({ contentId, recordingId, duration, position, range, setRange, tracks, play, onSaved }: {
  contentId: number; recordingId: number; duration: number; position: number; range: ShortRange;
  setRange: (range: ShortRange) => void; tracks: DirectorTrack[]; play: (start: number, end: number) => Promise<void>;
  onSaved: () => Promise<void>;
}) {
  const { data, error, reload, setData } = useApi<{ configured: boolean; jobs: ShortJob[] }>(`${endpoint}?contentId=${contentId}`);
  const jobs = data?.jobs ?? [];
  const active = jobs.find(pending);
  const update = useApi<{ job: ShortJob }>(active ? `${endpoint}/${active.id}` : null, 5000);
  const [trackId, setTrackId] = useState(0);
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  const request = useRef<{ key: string; requestId: string } | null>(null);
  const track = tracks.find(({ id }) => id === trackId) ?? tracks[0];
  const [start, end] = range;
  const validRange = start != null && end != null && start >= 0 && end > start && end <= duration;
  const renderable = validRange && end - start >= second && end - start <= 120 * second;

  useEffect(() => {
    const job = update.data?.job;
    if (!job || job.id !== active?.id || pending(job)) return;
    setData((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
    if (job.status === "complete") void onSaved();
  }, [active?.id, update.data, setData, onSaved]);

  function mark(edge: 0 | 1, time: number | null) {
    const value = time != null && Number.isFinite(time) ? Math.round(time / 1000) * 1000 : null;
    setRange(edge === 0 ? [value, end] : [start, value]);
    setFailure("");
  }

  async function render() {
    if (!renderable || !track || active || busy || !data?.configured) return;
    const input = { contentId, sourceFileId: recordingId, trackId: track.id, trackRevision: track.revision,
      startMs: Math.round(start / 1000), endMs: Math.round(end / 1000), orientation };
    const key = JSON.stringify(input);
    if (request.current?.key !== key) request.current = { key, requestId: crypto.randomUUID() };
    setFailure("");
    setBusy(true);
    try {
      const result = await api<{ job: ShortJob }>(endpoint, {
        method: "POST", body: JSON.stringify({ ...input, requestId: request.current.requestId }),
      });
      setData((current) => current && { ...current, jobs: [result.job, ...current.jobs.filter((job) => job.id !== result.job.id)] });
      if (result.job.status === "complete") void onSaved();
      request.current = null;
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  }

  return <div className="director-operation">
    <div className="director-actions">
      {(["Short start", "Short end"] as const).map((label, index) => {
        const edge = index === 0 ? 0 : 1;
        return <label key={label}>{label} (seconds)
          <input type="number" min={0} max={duration / second} step="0.001" value={range[edge] == null ? "" : range[edge] / second}
            onChange={(event) => mark(edge, event.target.valueAsNumber * second)} />
        </label>;
      })}
      <button type="button" className="button button--quiet" onClick={() => mark(0, position)}>Set start at playhead</button>
      <button type="button" className="button button--quiet" onClick={() => mark(1, position)}>Set end at playhead</button>
      <button type="button" className="button button--quiet" disabled={!validRange}
        onClick={() => void play(start!, end!).catch(() => setFailure("Could not play the selected range."))}>Play selection</button>
    </div>
    <div className="director-actions">
      {tracks.length > 0 && <label>Speech transcript<select value={track?.id ?? ""} onChange={(event) => setTrackId(Number(event.target.value))}>
        {tracks.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>}
      <label>Short orientation<select value={orientation} onChange={(event) => setOrientation(event.target.value === "landscape" ? "landscape" : "portrait")}>
        <option value="portrait">Portrait (2:3)</option><option value="landscape">Landscape (3:2)</option>
      </select></label>
      <button type="button" className="button" disabled={!renderable || !track || busy || !!active || !data?.configured}
        onClick={() => void render()}>{busy ? "Submitting…" : "Render 3D speech short"}</button>
    </div>
    {validRange && <p className="object-editor-note">{((end - start) / second).toFixed(3)} s selected{renderable ? "" : " · Choose 1 to 120 seconds to render"}.</p>}
    {tracks.length === 0 && <p className="object-editor-note">Transcribe this recording’s extracted audio to render timed speech.</p>}
    {data?.configured === false && <p className="object-editor-note">Configure the RunPod CPU endpoint to render a short.</p>}
    {(failure || error != null || update.error != null) && <p className="inline-error" role="alert">{failure || String(error ?? update.error)}
      {error != null && <button className="button button--quiet" type="button" onClick={() => void reload()}>Reload render jobs</button>}</p>}
    {jobs.length > 0 && <ul className="director-jobs" aria-label="Speech short renders" aria-live="polite">{jobs.map((job) => <li key={job.id}>
      <div className="director-actions">
        <strong>#{job.id} · {job.startMs / 1000}s–{job.endMs / 1000}s</strong>
        <span>{labels[job.status]}</span>
        {job.error && <span>{job.error}</span>}
        {job.sourceFileId === recordingId && <button type="button" className="button button--quiet"
          onClick={() => setRange([job.startMs * 1000, job.endMs * 1000])}>Use range</button>}
        {job.outputFileId != null && <>
          <button className="button button--quiet" type="button" aria-expanded={preview === job.id}
            onClick={() => setPreview(preview === job.id ? null : job.id)}>{preview === job.id ? "Hide short" : "Preview short"}</button>
          <a href={`/api/files/${job.outputFileId}/download`}>Download MP4</a>
        </>}
      </div>
      {preview === job.id && job.outputFileId != null && <video controls playsInline preload="metadata" aria-label="Rendered short"
        src={`/api/files/${job.outputFileId}/preview`} />}
    </li>)}</ul>}
  </div>;
}

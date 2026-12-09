import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";

type Chord = { symbol: string; startMs: number; endMs: number; score: number };
type Harmony = {
  id: number; sourceFileId: number; startMs: number; endMs: number;
  status: "preparing" | "rendering" | "complete" | "error" | "cancelled"; error: string | null;
  measurements: { pitchClasses: string[]; cqt: { firstMidi: number; binsPerOctave: number; tuningCents?: number;
    tuningMethod?: "estimated" | "manual" | "concert_pitch_fallback"; effectiveA4Hz?: number }; chordSegments: Chord[] } | null;
};
type Frame = { sourceMs: number; rmsDbfs: number; chroma: number[]; cqtDb: number[]; spectralPeaksHzDbfs: [number, number][] };
const endpoint = "/api/director/harmony";
const pending = (job: Harmony) => job.status === "preparing" || job.status === "rendering";
const seconds = (ms: number) => (ms / 1000).toFixed(3);
const centsLabel = (cents: number) => `${cents > 0 ? "+" : ""}${cents}¢`;

export function useDirectorHarmonyJobs(contentId: number, enabled: boolean) {
  return useApi<{ configured: boolean; jobs: Harmony[] }>(enabled ? `${endpoint}?contentId=${contentId}` : null);
}

export function DirectorHarmony({ contentId, recordingId, startMs, endMs, positionMs, seek, list }: {
  contentId: number; recordingId: number; startMs: number | null; endMs: number | null;
  positionMs: number; seek: (microseconds: number) => void; list: ReturnType<typeof useDirectorHarmonyJobs>;
}) {
  const jobs = list.data?.jobs.filter(({ sourceFileId }) => sourceFileId === recordingId) ?? [];
  const running = jobs.find(pending);
  const update = useApi<{ job: Harmony }>(running ? `${endpoint}/${running.id}` : null, 5000);
  const setJobs = list.setData;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tuningOffset, setTuningOffset] = useState("");
  const tuningCents = tuningOffset.trim() ? Number(tuningOffset) : null;
  const validTuning = tuningCents == null || (Number.isInteger(tuningCents) && Math.abs(tuningCents) <= 100);
  const request = useRef<{ key: string; id: string } | null>(null);
  const completed = jobs.filter(({ status, measurements }) => status === "complete" && measurements);
  const selection = completed.find(({ id }) => id === selectedId) ?? completed[0];
  const [frameRequest, setFrameRequest] = useState<{ id: number; at: number } | null>(null);
  const activeFrame = frameRequest && frameRequest.id === selection?.id ? frameRequest : null;
  const frameView = useApi<Frame>(activeFrame ? `${endpoint}/${activeFrame.id}/frame?sourceMs=${activeFrame.at}` : null);

  useEffect(() => {
    const job = update.data?.job;
    if (!job || job.id !== running?.id || pending(job)) return;
    setJobs((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
    if (job.status === "complete") setSelectedId(job.id);
  }, [running?.id, setJobs, update.data]);

  async function analyze() {
    if (busy || running || startMs == null || endMs == null || !validTuning || !list.data?.configured) return;
    const input = { contentId, sourceFileId: recordingId, startMs, endMs, tuningCents };
    const key = JSON.stringify(input);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setFailure("");
    try {
      const { job } = await api<{ job: Harmony }>(endpoint, {
        method: "POST", body: JSON.stringify({ ...input, requestId: request.current.id }),
      });
      setJobs((current) => current && { ...current, jobs: [job, ...current.jobs.filter(({ id }) => id !== job.id)] });
      setSelectedId(job.id);
      setFrameRequest(null);
      request.current = null;
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  const findings = selection?.measurements;
  const canInspect = selection && positionMs >= selection.startMs && positionMs < selection.endMs;
  const frame = frameView.data;
  const currentFrame = activeFrame && frame && Math.abs(activeFrame.at - frame.sourceMs) <= 24
    && !frameView.loading && !frameView.error ? frame : null;
  const noteLevels = findings && currentFrame ? currentFrame.cqtDb.filter((_, index) => index % 3 === 0)
    .map((level, index) => {
      const midi = findings.cqt.firstMidi + index;
      const middle = index * 3;
      return { note: `${findings.pitchClasses[midi % 12]}${Math.floor(midi / 12) - 1}`,
        db: Math.max(level, currentFrame.cqtDb[middle - 1] ?? -96, currentFrame.cqtDb[middle + 1] ?? -96) };
    }).sort((a, b) => b.db - a.db).slice(0, 8) : [];
  const failureMessage = failure || jobs[0]?.error || (list.error || update.error ? String(list.error ?? update.error) : "");

  return <section className="director-operation" aria-label="Harmony analysis">
    <div className="director-actions" aria-live="polite">
      <label>Tuning offset (cents)
        <input type="number" min={-100} max={100} step={1} value={tuningOffset} placeholder="Auto"
          aria-describedby="director-harmony-tuning" onChange={(event) => setTuningOffset(event.target.value)} />
      </label>
      <button className="button button--quiet" type="button" disabled={startMs == null || endMs == null || !validTuning || busy || Boolean(running) || !list.data?.configured}
        onClick={() => void analyze()}>{busy ? "Submitting…" : "Analyze harmony"}</button>
      {running ? <span>Analyzing {seconds(running.startMs)}–{seconds(running.endMs)} s on RunPod…</span>
        : startMs == null && <span className="object-editor-note">Select 1 second to 8 minutes of music.</span>}
    </div>
    <p className="object-editor-note" id="director-harmony-tuning">{validTuning
      ? "Leave blank to estimate tuning. Enter +50 for halfway sharp or −50 for halfway flat."
      : "Enter a whole number from −100 to +100 cents."}</p>
    {failureMessage && <p className="inline-error" role="alert">{failureMessage}</p>}
    {selection && findings && <>
      <div className="director-actions">
        <label>Analyzed music range<select value={selection.id} onChange={(event) => {
          setSelectedId(Number(event.target.value));
          setFrameRequest(null);
        }}>
          {completed.map(({ id, startMs, endMs, measurements }) => <option key={id} value={id}>
            {seconds(startMs)}–{seconds(endMs)} s · {measurements?.cqt.tuningCents == null ? "A440" : centsLabel(measurements.cqt.tuningCents)}
          </option>)}
        </select></label>
        <a href={`${endpoint}/${selection.id}/download`}>Download harmony JSON</a>
        <button type="button" className="button button--quiet" onClick={() => seek(selection.startMs * 1000)}>Go to music start</button>
        <button type="button" className="button button--quiet" disabled={!canInspect || frameView.loading} onClick={() => {
          if (activeFrame?.at === positionMs) void frameView.reload();
          else setFrameRequest({ id: selection.id, at: positionMs });
        }}>Inspect harmony at playhead</button>
      </div>
      {findings.cqt.tuningCents != null && <p className="object-editor-note">
        {findings.cqt.tuningMethod === "manual" ? "Manual tuning" : findings.cqt.tuningMethod === "estimated" ? "Estimated tuning" : "Concert pitch fallback"}
        {findings.cqt.effectiveA4Hz != null && ` · A4 ${findings.cqt.effectiveA4Hz.toFixed(2)} Hz`}
      </p>}
      {frameView.error != null && <p className="inline-error" role="alert">{String(frameView.error)}</p>}
      {currentFrame && <div className="director-audio-comparison">
        <table>
          <caption>Harmony at {seconds(currentFrame.sourceMs)} s · {currentFrame.rmsDbfs.toFixed(1)} dBFS</caption>
          <thead><tr><th scope="col">Pitch class</th><th scope="col">CQT note energy relative to clip peak</th><th scope="col">Spectral peak</th></tr></thead>
          <tbody><tr>
            <td><dl>{findings.pitchClasses.map((pitch, index) => <div key={pitch}><dt>{pitch}</dt>
              <dd><meter aria-label={`${pitch} relative energy`} min={0} max={1} value={currentFrame.chroma[index]} /> {Math.round(currentFrame.chroma[index] * 100)}%</dd>
            </div>)}</dl></td>
            <td><dl>{noteLevels.map(({ note, db }) => <div key={note}><dt>{note}</dt><dd>{db} dB</dd></div>)}</dl></td>
            <td><dl>{currentFrame.spectralPeaksHzDbfs.map(([hz, db]) => <div key={hz}><dt>{hz} Hz</dt><dd>{db} dBFS</dd></div>)}</dl></td>
          </tr></tbody>
        </table>
      </div>}
      <details>
        <summary>Estimated chords ({findings.chordSegments.length})</summary>
        {findings.chordSegments.length > 0 ? <ul>{findings.chordSegments.map((chord) => <li key={chord.startMs}>
          <button type="button" className="button button--quiet" onClick={() => {
            seek(chord.startMs * 1000);
            setFrameRequest({ id: selection.id, at: chord.startMs });
          }}>{chord.symbol} · {seconds(chord.startMs)}–{seconds(chord.endMs)} s</button>
        </li>)}</ul> : <p>No clear chord estimates in this range.</p>}
      </details>
    </>}
  </section>;
}

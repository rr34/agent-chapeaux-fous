import { formatDirectorTime } from "../director-time";
import { useEffect, useState } from "react";
import { useApi } from "../hooks";
import { noteFloorDb, pianoFirstMidi, pianoNoteLevels } from "../director-harmony-notes";

type Chord = { symbol: string; startMs: number; endMs: number; score: number; tentative?: boolean };
export type Harmony = {
  id: number; sourceFileId: number; startMs: number; endMs: number;
  status: "preparing" | "rendering" | "complete" | "error" | "cancelled"; error: string | null;
  measurements: { pitchClasses: string[]; currentChordEstimates?: boolean; cqt: {
    firstMidi: number; binsPerOctave: number; binCount: number; tuningCents?: number; rejectedTuningCents?: number;
    tuningMethod?: "estimated" | "manual" | "concert_pitch_fallback"; effectiveA4Hz?: number }; chordSegments: Chord[] } | null;
};
type Frame = { sourceMs: number; rmsDbfs: number; chroma: number[]; cqtDb: number[]; spectralPeaksHzDbfs: [number, number][] };
export const harmonyEndpoint = "/api/director/harmony";
const pending = (job: Harmony) => job.status === "preparing" || job.status === "rendering";
const centsLabel = (cents: number) => `${cents > 0 ? "+" : ""}${cents}¢`;

export function useDirectorHarmonyJobs(contentId: number, enabled: boolean) {
  return useApi<{ configured: boolean; jobs: Harmony[] }>(enabled ? `${harmonyEndpoint}?contentId=${contentId}` : null);
}

export function DirectorHarmony({ recordingId, positionMs, seek, list }: {
  recordingId: number;
  positionMs: number; seek: (microseconds: number) => void; list: ReturnType<typeof useDirectorHarmonyJobs>;
}) {
  const jobs = list.data?.jobs.filter(({ sourceFileId }) => sourceFileId === recordingId) ?? [];
  const running = jobs.find(pending);
  const update = useApi<{ job: Harmony }>(running ? `${harmonyEndpoint}/${running.id}` : null, 5000);
  const setJobs = list.setData;
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const completed = jobs.filter(({ status, measurements }) => status === "complete" && measurements);
  const selection = completed.find(({ id }) => id === selectedId) ?? completed[0];
  const [frameRequest, setFrameRequest] = useState<{ id: number; at: number } | null>(null);
  const activeFrame = frameRequest && frameRequest.id === selection?.id ? frameRequest : null;
  const frameView = useApi<Frame>(activeFrame ? `${harmonyEndpoint}/${activeFrame.id}/frame?sourceMs=${activeFrame.at}` : null);

  useEffect(() => {
    const job = update.data?.job;
    if (!job || job.id !== running?.id || pending(job)) return;
    setJobs((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
    if (job.status === "complete") setSelectedId(job.id);
  }, [running?.id, setJobs, update.data]);

  const findings = selection?.measurements;
  const canInspect = selection && positionMs >= selection.startMs && positionMs < selection.endMs;
  const frame = frameView.data;
  const currentFrame = activeFrame && frame && Math.abs(activeFrame.at - frame.sourceMs) <= 24
    && !frameView.loading && !frameView.error ? frame : null;
  const noteLevels = findings && currentFrame ? pianoNoteLevels(currentFrame.cqtDb, findings.cqt)
    .flatMap((level, index) => {
      if (level == null || level <= noteFloorDb) return [];
      const midi = pianoFirstMidi + index;
      return { note: `${findings.pitchClasses[midi % 12]}${Math.floor(midi / 12) - 1}`,
        db: level };
    }).sort((a, b) => b.db - a.db).slice(0, 8) : [];
  const failureMessage = jobs[0]?.error || (list.error || update.error ? String(list.error ?? update.error) : "");

  return <section className="director-operation" aria-label="Harmony analysis">
    {running && <p role="status">Analyzing harmony on RunPod…</p>}
    {failureMessage && <p className="inline-error" role="alert">{failureMessage}</p>}
    {selection && findings && <>
      <div className="director-actions">
        <label>Analyzed music range<select value={selection.id} onChange={(event) => {
          setSelectedId(Number(event.target.value));
          setFrameRequest(null);
        }}>
          {completed.map(({ id, startMs, endMs, measurements }) => <option key={id} value={id}>
            {formatDirectorTime(startMs)}–{formatDirectorTime(endMs)} · {measurements?.cqt.tuningCents == null ? "A440" : centsLabel(measurements.cqt.tuningCents)}
            {!measurements?.currentChordEstimates && " · Earlier estimates"}
            {measurements?.cqt.binCount === 252 && " · Earlier frequency grid"}
          </option>)}
        </select></label>
        <a href={`${harmonyEndpoint}/${selection.id}/download`}>Download harmony JSON</a>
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
          <caption>Harmony at {formatDirectorTime(currentFrame.sourceMs)} · {currentFrame.rmsDbfs.toFixed(1)} dBFS</caption>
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
          }}>{chord.symbol}{chord.tentative && " (tentative)"} · {formatDirectorTime(chord.startMs)}–{formatDirectorTime(chord.endMs)}</button>
        </li>)}</ul> : <p>No clear chord estimates in this range.</p>}
      </details>
    </>}
  </section>;
}

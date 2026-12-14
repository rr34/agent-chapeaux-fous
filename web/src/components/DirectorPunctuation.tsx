import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, type DirectorTrack } from "./DirectorMetadata";
import { formatDirectorTime } from "../director-time";
import type { ShortRange } from "./DirectorShort";

type PunctuationRange = { startMs: number; endMs: number };

type PunctuationStatus = {
  revision: number;
  punctuated: boolean;
  job: {
    status: "running" | "complete" | "error";
    processedWords: number;
    totalWords: number;
    skippedBatches: number;
    failedBatches?: number;
    changedWords?: number;
    scoped?: boolean;
    error?: string;
  } | null;
};

export function DirectorPunctuation({ contentId, tracks, alignedTracks, recordingRange, onSaved }: {
  contentId: number; tracks: DirectorTrack[]; alignedTracks: { track: DirectorTrack; offsetMs: number }[];
  recordingRange: ShortRange; onSaved: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const track = tracks.find(({ id }) => id === selectedId) ?? tracks.at(-1);
  if (!track) return null;
  const offset = alignedTracks.find(({ track: aligned }) => aligned.id === track.id)?.offsetMs;
  const [start, end] = recordingRange;
  const range = offset != null && start != null && end != null && Math.round(end / 1000) > Math.round(start / 1000)
    ? { startMs: Math.round(start / 1000) - offset, endMs: Math.round(end / 1000) - offset } : undefined;
  const rangeLabel = range && `${formatDirectorTime(range.startMs + (offset ?? 0))}–${formatDirectorTime(range.endMs + (offset ?? 0))}`;
  return <DirectorRow title="Speech transcript punctuation">
    {tracks.length > 1 ? <label>Speech transcript<select value={track.id}
      onChange={(event) => setSelectedId(Number(event.target.value))}>
      {tracks.map(({ id, label }) => <option key={id} value={id}>{label} · #{id}</option>)}
    </select></label> : <span>{track.label} · #{track.id}</span>}
    <PunctuationAction key={track.id} path={`/api/content-items/${contentId}/metadata-tracks/${track.id}`}
      track={track} range={range} rangeLabel={rangeLabel} onSaved={onSaved} />
  </DirectorRow>;
}

function PunctuationAction({ path, track, range, rangeLabel, onSaved }: {
  path: string; track: DirectorTrack; range?: PunctuationRange; rangeLabel?: string; onSaved: () => Promise<void>;
}) {
  const endpoint = `${path}/punctuation`;
  const { data, error, reload, setData } = useApi<PunctuationStatus>(endpoint);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState("");
  const refreshedRevision = useRef(0);
  const job = data?.job;
  const running = job?.status === "running";
  const revision = data?.revision;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void reload(), 3000);
    return () => window.clearInterval(timer);
  }, [reload, running]);
  useEffect(() => {
    if (revision == null || revision <= track.revision || revision <= refreshedRevision.current || running) return;
    refreshedRevision.current = revision;
    void onSaved().catch(() => setFailure("Could not refresh the transcript list."));
  }, [onSaved, revision, running, track.revision]);
  useEffect(() => {
    if (revision != null && track.revision > revision) void reload();
  }, [reload, revision, track.revision]);

  async function start(selectedRange?: PunctuationRange) {
    setSubmitting(true);
    setFailure("");
    try {
      setData(await api<PunctuationStatus>(endpoint, {
        method: "POST", body: JSON.stringify({ revision, range: selectedRange }),
      }));
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : "Could not start transcript punctuation.");
      void reload();
    } finally { setSubmitting(false); }
  }

  return <>
    <p className="director-status-note">Runs separately from CPU analysis. Set In and Out on the timeline to repair a specific passage.</p>
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={!data || submitting || running || data.punctuated}
        onClick={() => void start()}>
        {submitting || running ? "Punctuating transcript…" : data?.punctuated ? "Punctuation complete" : "Punctuate transcript"}
      </button>
      <button className="button button--quiet" type="button" disabled={!data || submitting || running || !range}
        onClick={() => void start(range)}>Punctuate In/Out range</button>
      {rangeLabel && <span>{rangeLabel}</span>}
      <a href={`${path}/text`}>Download transcript text</a>
    </div>
    {running && job.totalWords > 0 && <p role="status">
      {job.processedWords.toLocaleString()} of {job.totalWords.toLocaleString()} words processed
    </p>}
    {data?.punctuated && !job && <p role="status">Transcript punctuation saved.</p>}
    {job?.status === "complete" && <p role="status">
      {job.changedWords ? `Punctuation saved for ${job.changedWords.toLocaleString()} ${job.changedWords === 1 ? "word" : "words"}.`
        : job.scoped ? "No punctuation changes saved in the selected range." : "No punctuation changes saved."}{" "}
      {job.skippedBatches > 0 && `${job.skippedBatches} ${job.skippedBatches === 1 ? "passage kept" : "passages kept"} the previous text.`}{" "}
      {Boolean(job.failedBatches) && "Some model requests failed."}
    </p>}
    {(failure || error != null || job?.status === "error") && <p className="inline-error" role="alert">
      {failure || (error instanceof Error ? error.message : job?.error)}
      {error != null && <button className="button button--quiet" type="button" onClick={() => void reload()}>Reload status</button>}
    </p>}
  </>;
}

import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, type DirectorTrack } from "./DirectorMetadata";
import { formatDirectorTime } from "../director-time";
import type { ShortRange } from "./DirectorShort";

type PunctuationRange = { startMs: number; endMs: number };

const issueLabels: Record<string, string> = {
  input_too_long: "A word exceeded the model input limit.",
  invalid_text: "The model returned invalid transcript text.",
  word_count_changed: "The model returned a different number of words.",
  words_changed: "The model changed the words or their order.",
  invalid_punctuation: "The model returned unsupported punctuation for this word.",
  model_invalid_response: "The model returned an invalid punctuation response.",
  model_output_limit: "The model reached its output limit.",
  model_timeout: "The model request timed out.",
  model_request_failed: "The model request failed.",
};

type PunctuationStatus = {
  revision: number;
  punctuated: boolean;
  job: {
    status: "running" | "complete" | "error";
    processedWords: number;
    totalWords: number;
    skippedBatches: number;
    failedBatches?: number;
    skippedWords?: number;
    modelRequests?: number;
    issues?: { reason: string; modelStatus?: number; words: number; startMs?: number }[];
    changedWords?: number;
    scoped?: boolean;
    range?: PunctuationRange;
    model?: string;
    operationId?: string;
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
    <PunctuationAction key={`${contentId}:${track.id}`} path={`/api/content-items/${contentId}/metadata-tracks/${track.id}`}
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
        method: "POST", body: JSON.stringify({ revision, range: selectedRange, rerun: !selectedRange && data?.punctuated }),
      }));
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : "Could not start transcript punctuation.");
      void reload();
    } finally { setSubmitting(false); }
  }

  return <>
    <p className="director-status-note">Runs separately from CPU analysis. Set In and Out on the timeline to repair a specific passage.</p>
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={!data || submitting || running}
        onClick={() => void start()}>
        {submitting || running ? "Punctuating transcript…" : data?.punctuated ? "Punctuate transcript again" : "Punctuate transcript"}
      </button>
      <button className="button button--quiet" type="button" disabled={!data || submitting || running || !range}
        onClick={() => void start(range)}>Punctuate In/Out range</button>
      {rangeLabel && <span>{rangeLabel}</span>}
      <a href={`${path}/text`}>Download transcript text</a>
    </div>
    {running && <p role="status">
      {job.totalWords > 0
        ? `${job.processedWords.toLocaleString()} of ${job.totalWords.toLocaleString()} words processed`
        : "Preparing transcript…"}
    </p>}
    {data?.punctuated && !job && <p role="status">Transcript punctuation saved.</p>}
    {job?.status === "complete" && <p role="status">
      {job.changedWords ? `Punctuation saved for ${job.changedWords.toLocaleString()} ${job.changedWords === 1 ? "word" : "words"}.`
        : job.skippedBatches === 0 ? "The model returned the same punctuation and capitalization."
          : "No punctuation changes saved."}{" "}
      {job.skippedBatches > 0 && `${job.skippedBatches} ${job.skippedBatches === 1 ? "passage kept" : "passages kept"} the previous text.`}{" "}
      {Boolean(job.failedBatches) && `${job.failedBatches?.toLocaleString()} model ${job.failedBatches === 1 ? "request" : "requests"} failed.`}
    </p>}
    {job && !running && <details>
      <summary>Punctuation diagnostics</summary>
      <p>{job.scoped ? "In/Out range" : "Full transcript"}
        {job.range && ` (${formatDirectorTime(job.range.startMs)}–${formatDirectorTime(job.range.endMs)} in the recording)`}.{" "}
        {job.totalWords.toLocaleString()} words selected.
        {job.skippedWords != null && ` ${job.skippedWords.toLocaleString()} words skipped.`}
        {job.modelRequests != null && ` ${job.modelRequests.toLocaleString()} model requests.`}
      </p>
      {Boolean(job.issues?.length) && <ul>
        {job.issues?.map(({ reason, modelStatus, words, startMs }, index) => <li key={index}>
          {startMs != null && `Recording time ${formatDirectorTime(startMs)} · `}
          {words.toLocaleString()} {words === 1 ? "word" : "words"} · {issueLabels[reason] ?? "The passage could not be punctuated."}
          {modelStatus != null && ` (HTTP ${modelStatus})`}
        </li>)}
      </ul>}
      {job.issues && job.skippedBatches > job.issues.length && <p>Showing the first {job.issues.length} skipped passages.</p>}
      {job.model && <p>Model {job.model}</p>}
      {job.operationId && <p>Run ID <code>{job.operationId}</code></p>}
    </details>}
    {(failure || error != null || job?.status === "error") && <p className="inline-error" role="alert">
      {failure || (error instanceof Error ? error.message : job?.error)}
      {error != null && <button className="button button--quiet" type="button" onClick={() => void reload()}>Reload status</button>}
    </p>}
  </>;
}

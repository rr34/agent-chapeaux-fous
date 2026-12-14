import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, type DirectorTrack } from "./DirectorMetadata";

type PunctuationStatus = {
  revision: number;
  punctuated: boolean;
  job: {
    status: "running" | "complete" | "error";
    processedWords: number;
    totalWords: number;
    skippedBatches: number;
    changedWords?: number;
    error?: string;
  } | null;
};

export function DirectorPunctuation({ contentId, tracks, onSaved }: {
  contentId: number; tracks: DirectorTrack[]; onSaved: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const track = tracks.find(({ id }) => id === selectedId) ?? tracks.at(-1);
  if (!track) return null;
  return <DirectorRow title="Speech transcript punctuation">
    {tracks.length > 1 ? <label>Speech transcript<select value={track.id}
      onChange={(event) => setSelectedId(Number(event.target.value))}>
      {tracks.map(({ id, label }) => <option key={id} value={id}>{label} · #{id}</option>)}
    </select></label> : <span>{track.label} · #{track.id}</span>}
    <PunctuationAction key={track.id} path={`/api/content-items/${contentId}/metadata-tracks/${track.id}`}
      track={track} onSaved={onSaved} />
  </DirectorRow>;
}

function PunctuationAction({ path, track, onSaved }: {
  path: string; track: DirectorTrack; onSaved: () => Promise<void>;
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

  async function start() {
    setSubmitting(true);
    setFailure("");
    try {
      setData(await api<PunctuationStatus>(endpoint, {
        method: "POST", body: JSON.stringify({ revision }),
      }));
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : "Could not start transcript punctuation.");
      void reload();
    } finally { setSubmitting(false); }
  }

  return <>
    <p className="director-status-note">Runs separately from CPU analysis. Uses AI on the full transcript and saves edits for text, search, and future captions.</p>
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={!data || submitting || running || data.punctuated}
        onClick={() => void start()}>
        {submitting || running ? "Punctuating transcript…" : data?.punctuated ? "Punctuation complete" : "Punctuate transcript"}
      </button>
      <a href={`${path}/text`}>Download transcript text</a>
    </div>
    {running && job.totalWords > 0 && <p role="status">
      {job.processedWords.toLocaleString()} of {job.totalWords.toLocaleString()} words processed
    </p>}
    {data?.punctuated && <p role="status">Transcript punctuation saved.</p>}
    {job?.status === "complete" && job.skippedBatches > 0 && <p role="status">
      {job.changedWords ? "Valid punctuation edits were saved." : "No punctuation edits were saved."}{" "}
      {job.skippedBatches} {job.skippedBatches === 1 ? "passage kept" : "passages kept"} the previous text.
    </p>}
    {(failure || error != null || job?.status === "error") && <p className="inline-error" role="alert">
      {failure || (error instanceof Error ? error.message : job?.error)}
      {error != null && <button className="button button--quiet" type="button" onClick={() => void reload()}>Reload status</button>}
    </p>}
  </>;
}

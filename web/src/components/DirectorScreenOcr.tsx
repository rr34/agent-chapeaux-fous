import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";

const endpoint = "/api/director/screen-ocr";
type ScreenCrop = { fileId: number; title: string | null; filename: string | null; sourceOffsetMs: number | null };
type Job = {
  id: number; sourceFileId: number; screenFileId: number; sourceFilename: string; sourceOffsetMs: number;
  status: "preparing" | "rendering" | "complete" | "error" | "cancelled"; error: string | null;
  result: { snapshots: number; pages: number } | null;
};
type Snapshots = {
  page: number; pages: number; snapshots: { sourceMs: number; lines: { text: string; box: number[] }[] }[];
};
const pending = ({ status }: Job) => status === "preparing" || status === "rendering";

function ScreenOcrReview({ id, pages, savedOffsetMs, currentOffsetMs }: {
  id: number; pages: number; savedOffsetMs: number; currentOffsetMs: number | null;
}) {
  const [page, setPage] = useState(0);
  const result = useApi<Snapshots>(`${endpoint}/${id}/snapshots?page=${page}`);
  return <div className="director-operation">
    <small>{currentOffsetMs == null ? "Screen video time" : "Master clock time"}</small>
    {pages > 1 && <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={page === 0 || result.loading}
        onClick={() => setPage(page - 1)}>Previous page</button>
      <span>Page {page + 1} of {pages}</span>
      <button className="button button--quiet" type="button" disabled={page + 1 >= pages || result.loading}
        onClick={() => setPage(page + 1)}>Next page</button>
    </div>}
    {result.loading && <p role="status">Loading screen text…</p>}
    {result.error != null && <p className="inline-error" role="alert">{String(result.error)}</p>}
    {result.data?.page === page && <ul className="director-ocr-snapshots">{result.data.snapshots.map(({ sourceMs, lines }) => <li key={sourceMs}>
      <details>
        <summary>{((sourceMs - savedOffsetMs + (currentOffsetMs ?? 0)) / 1000).toFixed(3)} s · {lines.length} lines</summary>
        <pre>{lines.length ? lines.map(({ text }) => text).join("\n") : "No text detected in this snapshot."}</pre>
      </details>
    </li>)}</ul>}
  </div>;
}

export function useDirectorScreenOcrJobs(contentId: number, hasCrops: boolean) {
  return useApi<{ configured: boolean; jobs: Job[] }>(hasCrops ? `${endpoint}?contentId=${contentId}` : null);
}

export function DirectorScreenOcr({ contentId, crops, list, onSaved }: {
  contentId: number; crops: ScreenCrop[];
  list: ReturnType<typeof useDirectorScreenOcrJobs>; onSaved: () => Promise<void>;
}) {
  const jobs = list.data?.jobs.filter(({ screenFileId }) => crops.some(({ fileId }) => fileId === screenFileId)) ?? [];
  const active = jobs.find(pending);
  const update = useApi<{ job: Job }>(active ? `${endpoint}/${active.id}` : null, 5000);
  const setJobs = list.setData;
  const [selected, setSelected] = useState<number | null>(null);
  const [review, setReview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const request = useRef<{ fileId: number; id: string } | null>(null);
  const crop = crops.find(({ fileId }) => fileId === selected) ?? crops[0];
  const job = jobs.find(({ screenFileId }) => screenFileId === crop?.fileId);
  const result = job?.result;

  useEffect(() => {
    const fresh = update.data?.job;
    if (!fresh || fresh.id !== active?.id || pending(fresh)) return;
    setJobs((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === fresh.id ? fresh : old) });
    if (fresh.status === "complete") void onSaved();
  }, [active?.id, update.data, setJobs, onSaved]);

  async function recognize() {
    if (!crop || busy || active || !list.data?.configured) return;
    if (request.current?.fileId !== crop.fileId) request.current = { fileId: crop.fileId, id: crypto.randomUUID() };
    setBusy(true);
    setFailure("");
    try {
      const { job: fresh } = await api<{ job: Job }>(endpoint, { method: "POST",
        body: JSON.stringify({ requestId: request.current.id, contentId, screenFileId: crop.fileId, refresh: Boolean(result) }) });
      setJobs((current) => current && { ...current, jobs: [fresh, ...current.jobs.filter(({ id }) => id !== fresh.id)] });
      if (fresh.status === "complete") void onSaved();
      request.current = null;
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  return <section className="director-operation" aria-label="Screen text recognition">
    <div className="director-actions" aria-live="polite">
      {crops.length > 1 && <label>Screen crop<select value={crop?.fileId} onChange={(event) => {
        setSelected(Number(event.target.value)); setFailure("");
      }}>
        {crops.map(({ fileId, title, filename }) => <option value={fileId} key={fileId}>{title || filename || `Screen crop #${fileId}`}</option>)}
      </select></label>}
      {crops.length === 1 && crop && <span>{crop.title || crop.filename || `Screen crop #${crop.fileId}`}</span>}
      <button className="button button--quiet" type="button" disabled={!crop || busy || !!active || !list.data?.configured}
        onClick={() => void recognize()}>{busy ? "Submitting…" : result ? "Refresh screen text using keyboard timing" : "Recognize screen text on GPU"}</button>
      {active && <span>{active.status === "preparing" ? "Submitting to RunPod…" : "Recognizing screen text on RunPod…"}</span>}
      {!crop && <span className="object-editor-note">Upload or extract a screen video to recognize its text.</span>}
      {crop && list.data?.configured === false && <span className="object-editor-note">Configure the RunPod GPU endpoint.</span>}
      {result && job && <>
        <span>{result.snapshots} screen text snapshots saved</span>
        {result.snapshots > 0 && <button className="button button--quiet" type="button" aria-expanded={review === job.id}
          onClick={() => setReview(review === job.id ? null : job.id)}>{review === job.id ? "Hide screen text" : "Review screen text"}</button>}
        <a href={`${endpoint}/${job.id}/download`}>Download screen text JSONL</a>
      </>}
    </div>
    {(failure || job?.error || list.error != null || update.error != null) && <p className="inline-error" role="alert">
      {failure || job?.error || String(list.error ?? update.error)}
    </p>}
    {job && result && review === job.id && <ScreenOcrReview key={job.id} id={job.id} pages={result.pages}
      savedOffsetMs={job.sourceOffsetMs ?? 0} currentOffsetMs={crop?.sourceOffsetMs ?? null} />}
  </section>;
}

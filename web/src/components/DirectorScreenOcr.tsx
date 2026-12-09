import { useEffect } from "react";
import { useApi } from "../hooks";
import { DirectorGpuJob, type GpuJob } from "./DirectorGpuJob";

const endpoint = "/api/director/screen-ocr";
type ScreenCrop = { fileId: number; title: string | null; filename: string | null };
type Job = GpuJob & {
  sourceFileId: number; screenFileId: number; sourceOffsetMs: number;
  result: { snapshots: number; pages: number } | null;
};
export type Snapshots = {
  page: number; pages: number; snapshots: { sourceMs: number; lines: { text: string; box: number[] }[] }[];
};
export const screenSnapshotUrl = (id: number, page: number) => `${endpoint}/${id}/snapshots?page=${page}`;
const pending = ({ status }: Job) => status === "queued" || status === "preparing" || status === "rendering";

export function useDirectorScreenOcrJobs(contentId: number, hasCrops: boolean) {
  return useApi<{ configured: boolean; jobs: Job[] }>(hasCrops ? `${endpoint}?contentId=${contentId}` : null);
}

export function DirectorScreenOcr({ crops, screenId, onSelectScreen, list, onSaved }: {
  crops: ScreenCrop[]; screenId: number | undefined; onSelectScreen: (id: number) => void;
  list: ReturnType<typeof useDirectorScreenOcrJobs>; onSaved: () => Promise<void>;
}) {
  const jobs = list.data?.jobs.filter(({ screenFileId }) => crops.some(({ fileId }) => fileId === screenFileId)) ?? [];
  const active = jobs.find(pending);
  const update = useApi<{ job: Job }>(active ? `${endpoint}/${active.id}` : null, 5000);
  const setJobs = list.setData;

  useEffect(() => {
    const fresh = update.data?.job;
    if (!fresh || fresh.id !== active?.id) return;
    setJobs((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === fresh.id ? fresh : old) });
    if (fresh.status === "complete") void onSaved();
  }, [active?.id, update.data, setJobs, onSaved]);

  if (screenId == null || (crops.length < 2 && !jobs.length && list.error == null && update.error == null)) return null;

  return <section className="director-operation" aria-label="Screen OCR jobs">
    {crops.length > 1 && <div className="director-actions">
      <label>Screen video<select aria-label="Screen video" value={screenId}
        onChange={(event) => onSelectScreen(Number(event.target.value))}>
        {crops.map(({ fileId, title, filename }) => <option value={fileId} key={fileId}>{title || filename || `Screen crop #${fileId}`}</option>)}
      </select></label>
    </div>}
    {jobs.length > 0 && <ul className="director-jobs" aria-label="Screen OCR job activity" aria-live="polite">
      {jobs.map((job) => <DirectorGpuJob key={job.id} job={job} task="Screen OCR" />)}
    </ul>}
    {(list.error != null || update.error != null) && <p className="inline-error" role="alert">
      {String(list.error ?? update.error)}
    </p>}
  </section>;
}

import { formatDirectorTime } from "../director-time";

export type GpuJob = {
  id: number;
  status: "queued" | "preparing" | "rendering" | "complete" | "error" | "cancelled";
  sourceFilename: string;
  error: string | null;
  runpod?: { status: string; delayMs?: number; executionMs?: number } | null;
};

const labels = {
  queued: "Queued", preparing: "Submitting to RunPod", rendering: "On RunPod",
  complete: "Complete", error: "Failed", cancelled: "Cancelled",
};

export function DirectorGpuJob({ job, task }: { job: GpuJob; task: "Whisper" | "Screen OCR" }) {
  const { delayMs, executionMs, status } = job.runpod ?? {};
  const label = job.status === "rendering" && status === "IN_QUEUE" ? "Queued on RunPod"
    : job.status === "rendering" && status === "IN_PROGRESS" ? "Running on RunPod" : labels[job.status];
  return <li className="director-gpu-job">
    <div className="director-job-row">
      <strong className="director-job-source" title={job.sourceFilename}>{job.sourceFilename}</strong>
      <span className="director-job-status" data-status={job.status}>{task} · {label}</span>
      {(delayMs != null || executionMs != null || job.error) && <div className="director-job-detail">
        {delayMs != null && <span className="director-job-note">Queue delay {formatDirectorTime(delayMs)}</span>}
        {executionMs != null && <span className="director-job-note">Run time {formatDirectorTime(executionMs)}</span>}
        {job.error && <span className="director-job-note" title={job.error}>{job.error}</span>}
      </div>}
    </div>
  </li>;
}

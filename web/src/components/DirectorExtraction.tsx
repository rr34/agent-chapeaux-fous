import { type PointerEvent, useEffect, useRef, useState } from "react";
import { api, downloadAuthenticated } from "../api";

type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Rectangle = Point & Size;
type Crop = Rectangle & { sourceWidth: number; sourceHeight: number };
type SourceFile = { fileId: number; originalFilename: string | null };
type Extraction = {
  id: number; status: "queued" | "preparing" | "rendering" | "complete" | "error" | "cancelled";
  sourceFilename: string; error: string | null; faceFileId: number | null; audioFileId: number | null;
  timing: { width: number; height: number; downloadMs: number; extractMs: number } | null;
};
const endpoint = "/api/director/extractions";
const pending = (job: Extraction) => ["queued", "preparing", "rendering"].includes(job.status);
const labels = { queued: "Queued", preparing: "Submitting to RunPod", rendering: "On RunPod",
  complete: "Saved in Files", error: "Failed", cancelled: "Cancelled" };
const even = (value: number) => Math.floor(value / 2) * 2;

function rectangle(a: Point, b: Point): Rectangle {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

function CropPicker({ src, remote, onChange }: { src: string; remote: boolean; onChange: (crop: Crop | null) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const anchor = useRef<Point | null>(null);
  const captureOnSeek = useRef(false);
  const [still, setStill] = useState<{ url: string; time: number } | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [crop, setCrop] = useState<Rectangle | null>(null);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");

  const capture = () => {
    const element = video.current;
    if (!element || element.readyState < 2 || !element.videoWidth) return;
    element.pause();
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(960, element.videoWidth);
    canvas.height = Math.max(1, Math.round(canvas.width * element.videoHeight / element.videoWidth));
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No video canvas");
      context.drawImage(element, 0, 0, canvas.width, canvas.height);
      setStill({ url: canvas.toDataURL("image/jpeg", .88), time: element.currentTime });
      setSize({ width: element.videoWidth, height: element.videoHeight });
      setError("");
    } catch {
      setError(remote ? "Could not sample the R2 preview. Check the bucket’s GET CORS rule or select the local recording."
        : "This browser could not capture a frame from the recording.");
    }
  };

  const sample = (seconds: number) => {
    const element = video.current;
    if (!element) return;
    const time = Math.min(Math.max(0, duration - .1), seconds);
    element.pause();
    if (Math.abs(element.currentTime - time) < .01 && !element.seeking) capture();
    else {
      captureOnSeek.current = true;
      element.currentTime = time;
    }
  };

  const update = (next: Rectangle) => {
    setCrop(next);
    if (!size || next.x < 0 || next.y < 0 || next.width < 2 || next.height < 2
      || next.x + next.width > size.width || next.y + next.height > size.height
      || Object.values(next).some((value) => !Number.isInteger(value) || value % 2)) {
      onChange(null);
    } else onChange({ ...next, sourceWidth: size.width, sourceHeight: size.height });
  };

  const position = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: even(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * (size?.width ?? 0)),
      y: even(Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) * (size?.height ?? 0)),
    };
  };

  return <div className="director-crop">
    <video ref={video} crossOrigin={remote ? "anonymous" : undefined} src={src} controls playsInline preload={remote ? "metadata" : "auto"}
      aria-label="Source recording preview"
      onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
      onLoadedData={() => { if (!still) capture(); }}
      onSeeked={() => { if (captureOnSeek.current) { captureOnSeek.current = false; capture(); } }}
      onError={() => setError(remote ? "This R2 preview could not load. Check GET access for the Agent origin or select the local recording."
        : "This browser could not play the selected recording.")} />
    <div className="director-actions">
      <button className="button button--quiet" type="button" onClick={capture}>Use current frame</button>
      {duration > 0 && [10, duration / 4, duration / 2, 3 * duration / 4].map((time, i) =>
        <button className="button button--quiet" key={i} type="button" onClick={() => sample(time)}>
          {i === 0 ? "0:10" : `${i * 25}%`}
        </button>)}
    </div>
    {still && size && <>
      <div className="director-crop-frame"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          anchor.current = position(event);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => { if (anchor.current) update(rectangle(anchor.current, position(event))); }}
        onPointerUp={(event) => {
          if (!anchor.current) return;
          update(rectangle(anchor.current, position(event)));
          anchor.current = null;
        }}
        onPointerCancel={() => { anchor.current = null; }}>
        <img src={still.url} alt={`Source frame at ${still.time.toFixed(1)} seconds. Drag a rectangle around the face camera.`} draggable={false} />
        {crop && <div className="director-crop-selection" style={{
          left: `${100 * crop.x / size.width}%`, top: `${100 * crop.y / size.height}%`,
          width: `${100 * crop.width / size.width}%`, height: `${100 * crop.height / size.height}%`,
        }} />}
      </div>
      <p className="object-editor-note">Draw around the face camera. The same rectangle applies across the recording.</p>
      <div className="director-crop-coordinates">
        {([["x", "Left"], ["y", "Top"], ["width", "Width"], ["height", "Height"]] as const).map(([field, label]) =>
          <label key={field}>{label} (px)<input type="number" min={field === "x" || field === "y" ? 0 : 2} step={2}
            value={crop?.[field] ?? ""} onChange={(event) => update({
              ...(crop ?? { x: 0, y: 0, width: even(size.width), height: even(size.height) }),
              [field]: event.target.valueAsNumber || 0,
            })} /></label>)}
      </div>
    </>}
    {error && <p className="inline-error" role="status">{error}</p>}
  </div>;
}

export function DirectorExtraction({ open, localUrl, uploadedId, contentId, attachedId, onAttach, onOutputsSaved, onUseAudio }: {
  open: boolean; localUrl: string; uploadedId: number | null;
  contentId?: number; attachedId: number | null; onAttach?: (fileId: number) => Promise<void>;
  onOutputsSaved?: () => Promise<void>;
  onUseAudio?: (file: { fileId: number; originalFilename: string }) => void;
}) {
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [selectedFile, setSelectedFile] = useState<number | null>(null);
  const [remotePreview, setRemotePreview] = useState<{ fileId: number; url: string } | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [jobs, setJobs] = useState<Extraction[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  const submission = useRef<{ key: string; requestId: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void api<{ configured: boolean; jobs: Extraction[]; sources: SourceFile[] }>(
      contentId ? `${endpoint}?contentId=${contentId}` : endpoint, options)
      .then((result) => { setConfigured(result.configured); setJobs(result.jobs); setFiles(result.sources); })
      .catch((caught) => { if (!controller.signal.aborted) setError(String(caught.message || caught)); });
    return () => controller.abort();
  }, [open, contentId]);

  useEffect(() => { setSelectedFile(null); setCrop(null); }, [localUrl]);
  useEffect(() => { if (!open) setCrop(null); }, [open]);
  const remoteFileId = selectedFile ?? (localUrl ? null : attachedId);
  useEffect(() => {
    if (!open || !remoteFileId) return;
    const controller = new AbortController();
    void api<{ url: string }>(`/api/files/${remoteFileId}/preview?delivery=url`, { signal: controller.signal })
      .then((result) => setRemotePreview({ fileId: remoteFileId, url: result.url }))
      .catch((caught) => { if (!controller.signal.aborted) setError(String(caught.message || caught)); });
    return () => controller.abort();
  }, [open, remoteFileId]);

  const pendingIds = jobs.filter(pending).map(({ id }) => id).join(",");
  useEffect(() => {
    if (!open || !pendingIds) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async () => {
      const results = await Promise.allSettled(pendingIds.split(",").slice(0, 10).map((id) =>
        api<{ job: Extraction }>(`${endpoint}/${id}`, { signal: controller.signal })));
      if (controller.signal.aborted) return;
      const fresh = results.flatMap((result) => result.status === "fulfilled" ? [result.value.job] : []);
      setJobs((previous) => previous.map((job) => fresh.find(({ id }) => id === job.id) ?? job));
      if (fresh.some(({ status }) => status === "complete")) void onOutputsSaved?.();
      timer = window.setTimeout(() => void refresh(), 8000);
    };
    void refresh();
    return () => { controller.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [open, pendingIds, onOutputsSaved]);

  const sourceFileId = remoteFileId ?? uploadedId;
  const sourceUrl = remoteFileId ? (remotePreview?.fileId === remoteFileId ? remotePreview.url : "") : localUrl;
  const needsAttachment = Boolean(contentId && sourceFileId && sourceFileId !== attachedId);
  async function start() {
    if (!crop || !sourceFileId || busy || needsAttachment) return;
    setBusy(true);
    setError("");
    const key = JSON.stringify({ sourceFileId, crop });
    if (submission.current?.key !== key) submission.current = { key, requestId: crypto.randomUUID() };
    try {
      const result = await api<{ job: Extraction }>(endpoint, {
        method: "POST", body: JSON.stringify({ requestId: submission.current.requestId, sourceFileId, contentId, crop }),
      });
      setJobs((previous) => [result.job, ...previous.filter(({ id }) => id !== result.job.id)]);
      submission.current = null;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  }

  return <fieldset>
    <legend>Extract face and audio</legend>
    {files.length > 0 && <label>Or use an uploaded recording<select value={selectedFile ?? ""}
      onChange={(event) => {
        setSelectedFile(Number(event.target.value) || null); setCrop(null); setError("");
      }}>
      <option value="">{localUrl ? "Use the recording selected above" : attachedId ? "Use attached recording" : "Choose an uploaded recording"}</option>
      {files.map((file) => <option key={file.fileId} value={file.fileId}>
        #{file.fileId} {file.originalFilename || "Recording"}
      </option>)}
    </select></label>}
    {attachedId && <p className="object-editor-note">Recording #{attachedId} is attached to this video.</p>}
    {needsAttachment && sourceFileId && onAttach && <div className="director-actions">
      <button type="button" className="button button--quiet" disabled={attaching} onClick={async () => {
        setAttaching(true);
        try { await onAttach(sourceFileId); } finally { setAttaching(false); }
      }}>{attachedId ? "Replace attached recording" : "Attach recording"}</button>
    </div>}
    {open && sourceUrl && <CropPicker key={sourceUrl} src={sourceUrl} remote={Boolean(remoteFileId)} onChange={setCrop} />}
    {configured === false && <p className="object-editor-note">Set up the RunPod extraction endpoint to run jobs.</p>}
    {crop && !sourceFileId && <p className="object-editor-note">Upload the selected MP4 before extracting.</p>}
    <div className="director-actions"><button className="button" type="button"
      disabled={!configured || !crop || !sourceFileId || busy || needsAttachment} onClick={() => void start()}>
      {busy ? "Submitting…" : "Extract face and audio"}
    </button></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {jobs.length > 0 && <div className="director-jobs" aria-live="polite">{jobs.map((job) => <section key={job.id}>
      <strong>#{job.id} {job.sourceFilename}</strong> <span>{labels[job.status]}</span>
      {job.error && <p className="object-editor-note">{job.error}</p>}
      {job.timing && <p className="object-editor-note">
        {job.timing.width} × {job.timing.height} · R2 download {Math.round(job.timing.downloadMs / 1000)}s · extraction {Math.round(job.timing.extractMs / 1000)}s
      </p>}
      {job.faceFileId && job.audioFileId && <div className="director-actions">
        {onUseAudio && <button type="button" className="button button--quiet" onClick={() =>
          onUseAudio({ fileId: job.audioFileId!, originalFilename: job.sourceFilename.replace(/\.mp4$/iu, "") + "-audio.wav" })}>
          Use audio for transcription
        </button>}
        <button type="button" className="button button--quiet" onClick={() => setPreview(preview === job.id ? null : job.id)}>
          {preview === job.id ? "Hide outputs" : "Preview outputs"}
        </button>
        <button type="button" className="button button--quiet" onClick={() =>
          void downloadAuthenticated(`/api/files/${job.faceFileId}/download`, "face.mp4").catch((caught) => setError(String(caught.message || caught)))}>
          Download face video
        </button>
        <button type="button" className="button button--quiet" onClick={() =>
          void downloadAuthenticated(`/api/files/${job.audioFileId}/download`, "audio.wav").catch((caught) => setError(String(caught.message || caught)))}>
          Download audio
        </button>
      </div>}
      {open && preview === job.id && job.faceFileId && job.audioFileId && <>
        <video controls playsInline preload="metadata" aria-label="Cropped face video" src={`/api/files/${job.faceFileId}/preview`} />
        <audio controls preload="metadata" aria-label="Extracted audio" src={`/api/files/${job.audioFileId}/preview`} />
      </>}
    </section>)}</div>}
  </fieldset>;
}

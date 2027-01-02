import { clockMessageGapMs, defaultClockSocial } from "../../../video/src/session-remotion/clock-social.mjs";
import { ClockSocialEditor } from "./ClockSocialEditor";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ClockScene, ClockSky } from "../../../video/src/session-remotion/ClockScene.jsx";
import {
  clockExtraOutputs, clockOutputSize, clockSceneTiming, clockVideo, minimumPartFrames,
  type ClockExtraOutput, type ClockCrop, type ClockPhotoSize, type ClockEditSettings, type ClockSceneSource,
} from "../../../video/src/session-remotion/clock-scene.mjs";
import { api } from "../api";
import { formatDisplayDate } from "../date-format";
import { useApi } from "../hooks";
import { DirectorCropFrame } from "./DirectorCropFrame";
import { ErrorState, Loading } from "./State";

const base = "/api/clock-admin";
const editPath = (id: number) => `${base}/scene-sequences/${id}`;
const message = (error: unknown) => error instanceof Error ? error.message : "Clock Scene request failed.";
const statusLabels = { preparing: "Preparing for RunPod", rendering: "On RunPod", complete: "Exports ready", error: "Render failed", cancelled: "Cancelled" };

type SceneSummary = Pick<ClockSceneSource, "sceneId" | "clock" | "createdAtUtc"> & { location: string };
type ScenePage = { items: SceneSummary[]; nextAfterId: number | null };
type Sequence = { id: number; sceneId: number; sequence: number; title: string; revision: number; settings: ClockEditSettings };
type Job = { id: number; revision: number; framing?: "portrait" | "native"; status: keyof typeof statusLabels; outputFileId: number | null; error: string | null; outputs?: ClockExtraOutput[]; outputFiles?: Partial<Record<ClockExtraOutput, number>> };
export type ClockRenderTarget = { contentId: number; revision: number; sequence?: number; outputs?: ClockExtraOutput[] };
type RenderResult = { contentId: number; job?: Job; error?: string };

async function queueRenders(targets: ClockRenderTarget[], requestIds: Map<string, string>) {
  const key = ({ contentId, revision, outputs }: ClockRenderTarget) => `${contentId}:${revision}:${(outputs ?? []).join(",")}`;
  const renders = targets.map((target) => {
    const requestId = requestIds.get(key(target)) ?? crypto.randomUUID();
    requestIds.set(key(target), requestId);
    return { contentId: target.contentId, revision: target.revision, requestId, outputs: target.outputs };
  });
  const result = await api<{ results: RenderResult[] }>(`${base}/scene-sequence-renders`, {
    method: "POST", body: JSON.stringify({ renders }),
  });
  targets.forEach((target) => requestIds.delete(key(target)));
  return result.results;
}

export const clockScenesRawName = "Clock Scenes Raw";

export function RawClockExports({ onOpen }: { onOpen: (sceneId: number) => void }) {
  const [items, setItems] = useState<SceneSummary[]>([]);
  const [cursor, setCursor] = useState<number | null>(0);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (afterId: number) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const page = await api<ScenePage>(`${base}/scenes?afterId=${afterId}&limit=30`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (page.nextAfterId != null && page.nextAfterId <= afterId) throw new Error("Time V3 did not advance the list cursor.");
      setItems((previous) => afterId === 0 ? page.items : [...previous, ...page.items]);
      setCursor(page.nextAfterId);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load(0);
    return () => request.current?.abort();
  }, [load]);
  return <section className="library-group" aria-label={clockScenesRawName}>
    <header className="library-group-heading"><h2>{clockScenesRawName}</h2></header>
    {error ? <ErrorState error={error} retry={() => void load(cursor ?? 0)} /> : null}
    {!loading && !error && !items.length && <p className="library-group-empty">No scenes have been exported from Time V3.</p>}
    <ul className="library-list clock-export-list">
      {items.map((item) => <li key={item.sceneId}>
        <button type="button" className="button button--quiet" onClick={() => onOpen(item.sceneId)}>
          <strong>Scene {item.sceneId}</strong> · {item.location || item.clock}
        </button>
        <small>{formatDisplayDate(item.createdAtUtc)}</small>
      </li>)}
    </ul>
    {loading ? <Loading /> : cursor !== null && cursor > 0 && !error &&
      <button className="button button--quiet" type="button" onClick={() => void load(cursor)}>Load more exports</button>}
  </section>;
}

function ScaledFrame({ width, height, children }: { width: number; height: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [width]);
  return <div ref={ref} className="clock-scaled-frame" style={{ aspectRatio: `${width} / ${height}` }}>
    <div style={{ position: "absolute", width, height, transform: `scale(${scale})`, transformOrigin: "top left" }}>{children}</div>
  </div>;
}

function ClockCropPicker({ source, crop, fullFrame, onChange, onPhotoSize }: {
  source: ClockSceneSource; crop: ClockCrop; fullFrame?: boolean; onChange: (crop: ClockCrop) => void; onPhotoSize: (size: ClockPhotoSize) => void;
}) {
  const { photo } = source.scene;
  const constrain = ({ x, y, width }: ClockCrop) => {
    const unit = Math.max(1, Math.min(Math.floor(width / 4), Math.floor(photo.width / 4), Math.floor(photo.height / 5)));
    onChange({
      x: Math.min(Math.max(0, x), photo.width - unit * 4), y: Math.min(Math.max(0, y), photo.height - unit * 5),
      width: unit * 4, height: unit * 5,
    });
  };
  return <div className="director-crop">
    <DirectorCropFrame size={photo} crop={fullFrame ? undefined : crop} step={1} onMove={fullFrame ? undefined : constrain} onDraw={(a, b) => {
      if (fullFrame) return;
      const units = Math.floor(Math.min(Math.abs(a.x - b.x) / 4, Math.abs(a.y - b.y) / 5));
      if (units > 0) constrain({ x: a.x > b.x ? a.x - units * 4 : a.x, y: a.y > b.y ? a.y - units * 5 : a.y,
        width: units * 4, height: units * 5 });
    }}>
      <ScaledFrame width={photo.width} height={photo.height}>
        <ClockSky scene={source.scene} time={source.scene.sky.durationSeconds / 2} onPhotoLoad={({ currentTarget }) => {
          onPhotoSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight });
        }} />
      </ScaledFrame>
    </DirectorCropFrame>
    {!fullFrame && <>
      <p className="object-editor-note">Drag inside the crop to move it. Drag from outside or hold Shift to draw a new 4:5 crop.</p>
      <div className="director-crop-coordinates">
        {([["x", "Left", 1], ["y", "Top", 1], ["width", "Width", 4]] as const).map(([field, label, step]) =>
          <label key={field}>{label} (px)<input type="number" min={field === "width" ? 4 : 0} step={step} value={crop[field]}
            onChange={(event) => { if (Number.isInteger(event.target.valueAsNumber)) constrain({ ...crop, [field]: event.target.valueAsNumber }); }} /></label>)}
        <label>Height (px)<input type="number" readOnly value={crop.height} /></label>
      </div>
    </>}
  </div>;
}

function ScenePreview({ source, settings, totalFrames, photoSize }: {
  source: ClockSceneSource; settings: ClockEditSettings; totalFrames: number; photoSize: ClockPhotoSize;
}) {
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const playFrom = useRef(0);
  const audio = useRef<HTMLAudioElement>(null);
  const music = settings.fullFrame ? undefined : settings.social;
  const musicFileId = music?.audioFileId;
  const musicStartMs = music?.startMs ?? 0;
  const [error, setError] = useState("");
  const current = Math.min(frame, totalFrames - 1);
  useEffect(() => {
    if (!playing) return;
    const start = performance.now();
    const startFrame = Math.min(playFrom.current, totalFrames - 1);
    const player = audio.current;
    let animation: number;
    const tick = (now: number) => {
      const position = player ? Math.floor((player.currentTime * 1000 - musicStartMs) * clockVideo.fps / 1000)
        : startFrame + Math.floor((now - start) * clockVideo.fps / 1000);
      setFrame(Math.max(0, Math.min(totalFrames - 1, position)));
      if (position >= totalFrames || player?.ended) {
        player?.pause();
        setPlaying(false);
      } else animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(animation); player?.pause(); };
  }, [playing, totalFrames, musicStartMs]);
  async function togglePlayback() {
    if (playing) {
      audio.current?.pause();
      setPlaying(false);
      return;
    }
    playFrom.current = current === totalFrames - 1 ? 0 : current;
    setFrame(playFrom.current);
    if (audio.current) {
      try {
        audio.current.currentTime = musicStartMs / 1000 + playFrom.current / clockVideo.fps;
        await audio.current.play();
      } catch (failure) { setError(message(failure)); return; }
    }
    setPlaying(true);
  }
  const onError = useCallback((cause: Error) => setError(cause.message), []);
  const { width, height } = clockOutputSize(photoSize, settings.fullFrame);
  return <div className="clock-preview">
    {musicFileId && <audio ref={audio} preload="metadata" src={`/api/files/${musicFileId}/preview`} />}
    <ScaledFrame width={width} height={height}>
      <ClockScene source={source} edit={settings} photoSize={photoSize} frame={current} onError={onError} />
    </ScaledFrame>
    <div className="clock-preview-controls">
      <button type="button" className="button button--quiet" onClick={() => void togglePlayback()}>
        {playing ? "Pause" : "Play"}
      </button>
      <input type="range" aria-label="Preview position" min={0} max={totalFrames - 1} value={current}
        onChange={(event) => { audio.current?.pause(); setPlaying(false); setFrame(event.target.valueAsNumber); }} />
      <output>{(current / clockVideo.fps).toFixed(1)} / {(totalFrames / clockVideo.fps).toFixed(1)} s</output>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}

const outputNames = Object.keys(clockExtraOutputs) as ClockExtraOutput[];

function ClockExportOptions({ outputs, onChange, disabled }: {
  outputs: ClockExtraOutput[]; onChange: (outputs: ClockExtraOutput[]) => void; disabled: boolean;
}) {
  return <fieldset className="clock-export-options" disabled={disabled}>
    <legend>Include in export</legend>
    <label className="object-editor-check"><input type="checkbox" checked disabled />Full sequence (MP4)</label>
    {outputNames.map((name) => <label key={name} className="object-editor-check">
      <input type="checkbox" checked={outputs.includes(name)} onChange={(event) => {
        const checked = event.currentTarget.checked;
        onChange(outputNames.filter((option) => option === name ? checked : outputs.includes(option)));
      }} />{clockExtraOutputs[name].label}
    </label>)}
  </fieldset>;
}

function JobStatus({ job, player = false }: { job: Job; player?: boolean }) {
  return <div className="clock-job-status">
    <p role="status">{statusLabels[job.status]} · Revision {job.revision} · Job #{job.id}</p>
    {job.error && <p className="inline-error">{job.error}</p>}
    {job.outputFileId && <>
      <a href={`/api/files/${job.outputFileId}/download`}>Download full sequence (MP4)</a>
      {player && <video controls playsInline preload="metadata" aria-label="Play rendered Clock Scene"
        src={`/api/files/${job.outputFileId}/preview`} />}
    </>}
    {outputNames.filter((name) => job.outputFiles?.[name]).map((name) =>
      <a key={name} href={`/api/files/${job.outputFiles?.[name]}/download`}>Download {clockExtraOutputs[name].label}</a>)}
  </div>;
}

function BatchStatus({ target, initial, onRetry }: { target: ClockRenderTarget; initial: RenderResult; onRetry: () => void }) {
  const jobs = useApi<{ jobs: Job[] }>(initial.job ? `${editPath(target.contentId)}/jobs` : null, 4000);
  const job = jobs.data?.jobs.find(({ id }) => id === initial.job?.id) ?? initial.job;
  return <li>
    <strong>Clock sequence #{target.sequence ?? target.contentId}</strong>
    {initial.error && <p className="inline-error">{initial.error}</p>}
    {job && <JobStatus job={job} />}
    {(initial.error || job?.status === "error" || job?.status === "cancelled") &&
      <button className="button button--quiet" type="button" onClick={onRetry}>Retry this render</button>}
  </li>;
}

export function ClockBatchRenders({ targets }: { targets: ClockRenderTarget[] }) {
  const [results, setResults] = useState<{ target: ClockRenderTarget; result: RenderResult }[]>([]);
  const [outputs, setOutputs] = useState<ClockExtraOutput[]>([]);
  const [busy, setBusy] = useState(false);
  const requestIds = useRef(new Map<string, string>());
  async function submit(selected: ClockRenderTarget[]) {
    if (busy) return;
    setBusy(true);
    let queued: RenderResult[];
    try { queued = await queueRenders(selected, requestIds.current); }
    catch (error) { queued = selected.map(({ contentId }) => ({ contentId, error: message(error) })); }
    setResults((previous) => [
      ...previous.filter(({ target }) => !selected.some(({ contentId }) => target.contentId === contentId)),
      ...selected.map((target) => ({ target, result: queued.find(({ contentId }) => contentId === target.contentId)! })),
    ]);
    setBusy(false);
  }
  if (!targets.length && !results.length) return null;
  return <section className="library-group clock-batch" aria-label="Clock Scene renders">
    {!!targets.length && <ClockExportOptions outputs={outputs} onChange={setOutputs} disabled={busy} />}
    <button className="button" type="button" disabled={busy || !targets.length || targets.length > 20}
      onClick={() => void submit(targets.map((target) => ({ ...target, outputs })))}>Queue selected Clock Scenes ({targets.length})</button>
    {targets.length > 20 && <p>Choose up to 20 sequences per batch.</p>}
    {!!results.length && <ul className="library-list">
      {results.map(({ target, result }) => <BatchStatus key={target.contentId} target={target} initial={result}
        onRetry={() => void submit([target])} />)}
    </ul>}
  </section>;
}

function SequenceEditor({ initial, source, onChanged }: { initial: Sequence; source: ClockSceneSource; onChanged: () => void }) {
  const [saved, setSaved] = useState(initial);
  const [photoSize, setPhotoSize] = useState<ClockPhotoSize>(source.scene.photo);
  const [settings, setSettings] = useState(initial.settings);
  const [outputs, setOutputs] = useState<ClockExtraOutput[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestIds = useRef(new Map<string, string>());
  const jobFeed = useApi<{ configured: boolean; jobs: Job[] }>(`${editPath(saved.id)}/jobs`, 4000);
  const jobs = jobFeed.data?.jobs ?? [];
  const active = jobs.some(({ status }) => status === "preparing" || status === "rendering");
  const dirty = JSON.stringify(saved.settings) !== JSON.stringify(settings);
  const start = Date.parse(source.industrialMomentUtc);
  const { cardFrames, skyFrames, totalFrames } = clockSceneTiming(source.scene, settings);
  const validCard = cardFrames >= minimumPartFrames && cardFrames <= 120 * clockVideo.fps
    && Date.parse(source.scene.clockStrings.sunEvents.at(-1)?.atUtc ?? "") > start + Math.floor((cardFrames - 1) / clockVideo.fps) * 1000;
  const durationMs = Math.round(totalFrames * 1000 / clockVideo.fps);
  const social = settings.fullFrame ? undefined : settings.social;
  const validSocial = social && social.messages.every(({ atMs, text }, i) => text.trim() && text.length <= 200
    && atMs >= (i ? social.messages[i - 1].atMs + clockMessageGapMs : 0) && atMs <= durationMs - clockMessageGapMs)
    && (!social.reveal || (social.reveal.startMs < social.reveal.endMs && social.reveal.endMs <= durationMs));
  const valid = settings.skySpeed > 0 && skyFrames >= minimumPartFrames && totalFrames <= 480 * clockVideo.fps
    && (settings.fullFrame || (social ? validSocial : validCard));
  function changeSkySpeed(skySpeed: number) {
    const next = { ...settings, skySpeed };
    if (social && skySpeed > 0 && durationMs > 0) {
      const timing = clockSceneTiming(source.scene, next);
      const length = Math.round(timing.totalFrames * 1000 / clockVideo.fps);
      const rescale = (ms: number) => Math.round(ms * length / durationMs);
      next.social = { ...social, messages: social.messages.map(({ atMs, text }) => ({ atMs: rescale(atMs), text })),
        pulses: social.pulses.filter((mark) => mark < length),
        reveal: social.reveal && { ...social.reveal, startMs: rescale(social.reveal.startMs), endMs: rescale(social.reveal.endMs) } };
    }
    setSettings(next);
  }
  const framing = settings.fullFrame ? "native" : "portrait";
  const latest = jobs.find((job) => job.revision === saved.revision && (job.framing ?? "portrait") === framing
    && (job.outputs ?? []).join(",") === outputs.join(","));
  async function act(render: boolean) {
    setError("");
    setBusy(true);
    try {
      let edit = saved;
      if (dirty) {
        ({ edit } = await api<{ edit: Sequence }>(editPath(saved.id), {
          method: "PATCH", body: JSON.stringify({ revision: saved.revision, settings }),
        }));
        setSaved(edit);
        setSettings(edit.settings);
        onChanged();
      }
      if (render) {
        const [result] = await queueRenders([{ contentId: edit.id, revision: edit.revision, outputs }], requestIds.current);
        if (result.error) throw new Error(result.error);
        await jobFeed.reload();
      }
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  }
  const sweep = source.scene.sky.moments;
  const hours = (Date.parse(sweep.at(-1)!) - Date.parse(sweep[0])) / 3_600_000;
  return <>
    <p>{saved.title} · Time V3 Scene {source.sceneId} · {hours} h sky sweep</p>
    <div className="clock-scene-editor">
      <div>
        <div className="clock-edit-fields">
          {!settings.fullFrame && !social && <>
            <label>First part<select value={settings.first} disabled={busy}
              onChange={(event) => setSettings({ ...settings, first: event.target.value as ClockEditSettings["first"] })}>
              <option value="card">Clock strings</option><option value="sky">Sky view</option>
            </select></label>
            <label>Clock strings (seconds)<input type="number" min={1 / 3} max={120} step="any" disabled={busy}
              value={settings.cardSeconds || ""} onChange={(event) => setSettings({ ...settings, cardSeconds: event.target.valueAsNumber || 0 })} /></label>
          </>}
          <label>Sky playback speed (×)<input type="number" min={0.001} step="any" disabled={busy}
            value={settings.skySpeed || ""} onChange={(event) => changeSkySpeed(event.target.valueAsNumber || 0)} /></label>
        </div>
        <label className="object-editor-check"><input type="checkbox" checked={settings.fullFrame === true} disabled={busy}
          onChange={(event) => setSettings({ ...settings, fullFrame: event.currentTarget.checked || undefined })} />
          Full frame (sky only)
        </label>
        <ClockCropPicker source={source} onPhotoSize={setPhotoSize} crop={settings.crop} fullFrame={settings.fullFrame} onChange={(crop) => { if (!busy) setSettings({ ...settings, crop }); }} />
        {!settings.fullFrame && <label className="object-editor-check"><input type="checkbox" checked={Boolean(social)} disabled={busy}
          onChange={(event) => {
            const value = event.currentTarget.checked ? defaultClockSocial(source) : undefined;
            if (value) {
              const { totalFrames } = clockSceneTiming(source.scene, { ...settings, social: value });
              value.messages[1].atMs = Math.min(2000, Math.floor(totalFrames * 500 / clockVideo.fps));
            }
            setSettings({ ...settings, social: value });
          }} />Social cut (up to 9 seconds)</label>}
        {social && <ClockSocialEditor source={source} social={social} durationMs={durationMs} disabled={busy}
          onChange={(value) => setSettings((current) => ({ ...current, social: value }))} onSourceCreated={onChanged} />}
        {!valid && <p className="inline-error">{settings.fullFrame ? "Use a sky duration between 10 frames and eight minutes."
          : social ? "Fit two to four messages and the optional reveal inside the cut. Leave at least 150 ms per message."
          : "Use at least 10 frames per part, a card within the saved Sun events and 120 seconds, and a total of at most eight minutes."}</p>}
        <ClockExportOptions outputs={outputs} onChange={setOutputs} disabled={busy} />
        <div className="director-actions">
          <button type="button" className="button button--quiet" disabled={busy || !dirty || !valid} onClick={() => void act(false)}>Save changes</button>
          <button type="button" className="button" disabled={busy || !valid || active || !jobFeed.data?.configured || (!dirty && latest?.status === "complete")}
            onClick={() => void act(true)}>{!dirty && (latest?.status === "error" || latest?.status === "cancelled") ? "Retry on RunPod" : "Queue on RunPod"}</button>
        </div>
        {jobFeed.data && !jobFeed.data.configured && <p className="object-editor-note">RunPod render storage or the CPU endpoint is unavailable.</p>}
        {jobFeed.error ? <ErrorState error={jobFeed.error} retry={jobFeed.reload} /> : null}
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      {valid && <ScenePreview key={`${social?.audioFileId}:${social?.startMs}:${totalFrames}`} source={source} settings={settings} totalFrames={totalFrames} photoSize={photoSize} />}
    </div>
    {jobs.length > 0 && <section className="clock-render-history" aria-label="Render history">
      <h3>Renders</h3>
      {jobs.map((job, index) => <JobStatus key={job.id} job={job} player={index === jobs.findIndex(({ status }) => status === "complete")} />)}
    </section>}
  </>;
}

export function ClockSceneDialog({ selection, onClose, onCreated, onChanged }: {
  selection: { sceneId: number } | { contentId: number }; onClose: () => void;
  onCreated: (id: number) => void; onChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rawId = "sceneId" in selection ? selection.sceneId : null;
  const contentId = "contentId" in selection ? selection.contentId : null;
  const raw = useApi<ClockSceneSource>(rawId === null ? null : `${base}/scenes/${rawId}`);
  const saved = useApi<{ edit: Sequence; source: ClockSceneSource }>(contentId === null ? null : editPath(contentId));
  const title = rawId !== null ? `Time V3 Scene ${rawId}` : saved.data ? `Clock sequence #${saved.data.edit.sequence}` : "Clock sequence";
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  async function create() {
    setBusy(true);
    setError("");
    try {
      const { content } = await api<{ content: { id: number } }>(`${base}/scene-sequences`, {
        method: "POST", body: JSON.stringify({ sceneId: rawId }),
      });
      onCreated(content.id);
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  }
  const result = rawId !== null ? raw : saved;
  return <dialog ref={dialog} className="awim-panel awim-clock-dialog clock-scene-dialog" aria-label={title}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="awim-stack">
      <header className="awim-clock-dialog-header"><h2>{title}</h2><button type="button" disabled={busy} onClick={onClose}>Close</button></header>
      {result.error ? <ErrorState error={result.error} retry={result.reload} /> : null}
      {!result.data && !result.error && <Loading />}
      {raw.data && <>
        <p>{raw.data.scene.clockStrings.location}</p>
        <div className="clock-raw-preview"><ScaledFrame width={raw.data.scene.photo.width} height={raw.data.scene.photo.height}>
          <ClockSky scene={raw.data.scene} time={raw.data.scene.sky.durationSeconds / 2} />
        </ScaledFrame></div>
        <button type="button" className="button" disabled={busy} onClick={() => void create()}>Create sequence</button>
      </>}
      {saved.data && <SequenceEditor initial={saved.data.edit} source={saved.data.source} onChanged={onChanged} />}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
  </dialog>;
}

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { DirectorClipDrafts, type ClipDraft } from "./DirectorClipDrafts";
import { useDirectorCast } from "./DirectorCast";
import { DirectorRenderSizeSelect } from "./DirectorRenderSizeSelect";
import type { ExportResolution } from "../../../video/src/session-timeline.mjs";
import { DirectorStory } from "./DirectorStory";
import { api } from "../api";
import { useApi } from "../hooks";
import type { DirectorTrack } from "./DirectorMetadata";
import type { VideoActivity } from "./DirectorExtraction";
import type { useDirectorScreenOcrJobs } from "./DirectorScreenOcr";
import { isScrollingCreditsCaption } from "../../../video/src/session-remotion/credits-scroll.mjs";
import { exportCaptionStyles } from "../../../video/src/session-remotion/story-caption-spec.mjs";
import type { DirectorVideoType } from "./DirectorShort";

import { DirectorCleanup, type CleanupState, type TimelineFile, type KeyboardSyncJobs, type TimelineSources } from "./DirectorCleanup";

type Studio = {
  orientation: "portrait" | "landscape"; opening: string; credits: string; hook: string; trackIds: number[]; outputFileIds?: number[];
} & CleanupState;
type OutputOption = { id: number; label: string; kind: "Video" | "Audio" | "Metadata"; field: "outputFileIds" | "trackIds" };
type Plan = { plan: { clips?: ClipDraft[]; studio?: Studio } | null; version: string };
const empty: Studio = { orientation: "landscape", opening: "", credits: "", hook: "", trackIds: [] };

const exampleCredits = `Human Coder:Nathan Ruffing
Coding Agent:Codex
Server:HostWinds
Object Based Storage:Cloudflare R2
High-Performance Computing:RunPod CPU/CPU
Math:Python
UI:Vite React`;

export function DirectorPlan({ audioItem, gpuRunning, contentId, recordingId, analysisAudioId, tracks, files, exportFiles, keyboardSyncJobs, screenOcrJobs, videoActivity, syncTrackId, sources, extraction, gpu, videoReview, onTracksSaved, deletedTrackId, detachedSource, sourceRevision, initialPositionMs, initialEndMs, parentSource, parentSourceVersion, hasParent, onClipPromoted }: {
  audioItem: boolean; gpuRunning: boolean; contentId: number; recordingId: number | null; analysisAudioId?: number; tracks: DirectorTrack[]; files: TimelineFile[];
  exportFiles: TimelineFile[]; keyboardSyncJobs: KeyboardSyncJobs;
  videoActivity: VideoActivity[];
  sourceRevision: number;
  parentSource: ReactNode;
  parentSourceVersion: string;
  hasParent: boolean; onClipPromoted: () => void;
  initialPositionMs?: number; initialEndMs?: number;
  detachedSource: { fileId: number; trackIds: number[] } | null;
  sources: TimelineSources; screenOcrJobs: ReturnType<typeof useDirectorScreenOcrJobs>;
  syncTrackId: number | null; extraction: (runHost: HTMLDivElement | null) => ReactNode; gpu: ReactNode; videoReview: ReactNode;
  onTracksSaved: () => Promise<void>; deletedTrackId: number | null;
}) {
  const registry = useDirectorCast(contentId);
  const path = `/api/content-items/${contentId}/director-plan`;
  const { data, error, reload, setData } = useApi<Plan>(path);
  const [studio, setStudio] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [promotionRecordingId, setPromotionRecordingId] = useState<number | null>(null);
  const [timelineHost, setTimelineHost] = useState<HTMLElement | null>(null);
  const [shortHost, setShortHost] = useState<HTMLDivElement | null>(null);
  const [renderHost, setRenderHost] = useState<HTMLDivElement | null>(null);
  const [videoType, setVideoType] = useState<DirectorVideoType>("captions");
  const outputType = recordingId == null && analysisAudioId != null ? "audio-matte" : videoType;
  const [captionStyle, setCaptionStyle] = useState("cartoonish");
  const [resolution, setResolution] = useState<ExportResolution>(1080);
  const includesCaptions = recordingId != null && videoType === "captions" && Object.hasOwn(exportCaptionStyles, captionStyle);
  const creditsSelected = includesCaptions && isScrollingCreditsCaption(captionStyle);
  const orientationHint = useId();
  useEffect(() => { if (sourceRevision) void reload(); }, [sourceRevision, reload]);
  const previousParentSource = useRef(parentSourceVersion);
  useEffect(() => {
    if (previousParentSource.current === parentSourceVersion) return;
    previousParentSource.current = parentSourceVersion;
    void reload();
  }, [parentSourceVersion, reload]);
  const outputOptions = new Map<string, OutputOption>();
  for (const { fileId, title, filename, mediaKind } of files) {
    if (mediaKind !== "audio" && mediaKind !== "video") continue;
    const kind = mediaKind === "video" ? "Video" : "Audio";
    outputOptions.set(`file:${fileId}`, { id: fileId, label: title || filename || kind, kind, field: "outputFileIds" });
  }
  for (const { id, label, kind } of tracks) {
    if (kind === "screen_ocr") continue;
    outputOptions.set(`track:${id}`, { id, label, kind: "Metadata", field: "trackIds" });
  }
  const exportedFileIds = new Set(exportFiles.map(({ fileId }) => fileId));
  const outputFileIds = (studio.outputFileIds ?? []).filter((id) => outputOptions.has(`file:${id}`) || !exportedFileIds.has(id));
  const selectedKeys = new Set([
    ...outputFileIds.map((id) => `file:${id}`),
    ...studio.trackIds.map((id) => `track:${id}`),
  ]);
  const selectedOutputs = [...selectedKeys].flatMap((key) => {
    const option = outputOptions.get(key);
    return option ? [{ key, ...option }] : [];
  });
  const availableOutputs = [...outputOptions].filter(([key]) => !selectedKeys.has(key));
  useEffect(() => {
    if (!data || loaded) return;
    setStudio(data.plan?.studio ?? empty);
    setLoaded(true);
  }, [data, loaded]);

  useEffect(() => {
    if (deletedTrackId == null) return;
    setStudio((current) => ({ ...current, trackIds: current.trackIds.filter((id) => id !== deletedTrackId) }));
    void reload();
  }, [deletedTrackId, reload]);
  useEffect(() => {
    if (detachedSource) setStudio((current) => ({
      ...current, trackIds: current.trackIds.filter((id) => !detachedSource.trackIds.includes(id)),
      outputFileIds: current.outputFileIds?.filter((id) => id !== detachedSource.fileId),
    }));
  }, [detachedSource]);

  async function save() {
    if (!data || busy) return;
    setFailure("");
    setMessage("");
    setBusy(true);
    try {
      const result = await api<Plan>(`${path}/studio`, {
        method: "PUT", body: JSON.stringify({ version: data.version, studio: {
          orientation: studio.orientation, opening: studio.opening, credits: studio.credits, hook: studio.hook,
          trackIds: studio.trackIds,
          outputFileIds,
        } }),
      });
      setData(result);
      setMessage("Output settings saved.");
    } catch (caught) { setFailure(caught instanceof Error ? caught.message : "Could not save output settings."); }
    finally { setBusy(false); }
  }

  function updateOutput({ field, id }: OutputOption, add: boolean) {
    setStudio((current) => {
      const ids = current[field] ?? [];
      return { ...current, [field]: add ? [...new Set([...ids, id])] : ids.filter((selected) => selected !== id) };
    });
  }

  return <>
    <section className="director-stage" aria-labelledby="director-recording">
      <h2 id="director-recording">1. Gather sources</h2>
      {parentSource}
      {!data && error == null && <p role="status">Loading timeline…</p>}
      <div ref={setTimelineHost} />
    </section>
    {data && <DirectorCleanup key={recordingId ?? analysisAudioId} audioItem={audioItem} gpuRunning={gpuRunning} registry={registry} contentId={contentId}
      recordingId={recordingId ?? analysisAudioId ?? null} audioOnly={analysisAudioId != null && recordingId == null}
      initialPositionMs={initialPositionMs} initialEndMs={initialEndMs} allowPromotion={!hasParent && recordingId != null}
      files={files} tracks={tracks} jobList={keyboardSyncJobs} screenOcrJobs={screenOcrJobs} videoActivity={videoActivity} timelineHost={timelineHost}
      shortHost={shortHost} renderHost={renderHost}
      videoType={outputType} setVideoType={setVideoType}
      captionStyle={captionStyle} setCaptionStyle={setCaptionStyle} creditsText={studio.credits}
      orientation={studio.orientation} resolution={resolution} outputFileIds={outputFileIds} settingsBusy={!loaded || busy}
      sources={sources} extraction={extraction} gpu={gpu}
      keyboardId={syncTrackId} saved={data.plan?.studio}
      onTracksSaved={onTracksSaved} onReload={() => void reload()} onClipPromoted={onClipPromoted} />}
    {!audioItem && <section className="director-stage" aria-labelledby="director-review">
      <h2 id="director-review">5. Improvement suggestions</h2>
      {videoReview || <p className="director-status-note">Add a transcript to generate suggestions.</p>}
    </section>}
    <section className="director-stage director-row-body director-story" aria-labelledby="director-storytelling">
      <h2 id="director-storytelling" tabIndex={-1}>6. Storytelling</h2>
      <DirectorStory key={contentId} registry={registry} contentId={contentId} files={files} recordingId={recordingId ?? (audioItem ? analysisAudioId ?? null : null)} />
    </section>
    <section className="director-stage director-row-body" aria-labelledby="director-short-clips">
      <h2 id="director-short-clips" tabIndex={-1}>7. {audioItem ? "Render audio mattes" : "Generate short clips"}</h2>
      {recordingId != null && data && !hasParent && (Boolean(data.plan?.clips?.length) || promotionRecordingId === recordingId) &&
        <DirectorClipDrafts key={recordingId} clips={data.plan?.clips ?? []} busy={busy} onPromote={async (clipId, sequence) => {
          setBusy(true);
          try {
            const { content } = await api<{ content: { id: number } }>(`${path}/promote`, {
              method: "POST", body: JSON.stringify({ version: data.version, clipId, sequence }),
            });
            setPromotionRecordingId(recordingId);
            onClipPromoted();
            await reload();
            return content.id;
          } finally { setBusy(false); }
        }} />}
      <div className="director-operation" ref={setShortHost} />
      <div className="object-editor-grid">
        <div>
          <DirectorRenderSizeSelect orientation={studio.orientation} resolution={resolution} disabled={!loaded || busy}
            descriptionId={orientationHint} onChange={(orientation, nextResolution) => {
              setStudio((current) => ({ ...current, orientation }));
              setResolution(nextResolution);
            }} />
          <span className="object-editor-note" id={orientationHint}>
            {outputType === "audio-matte" ? "Mattes export at 30 fps."
              : "Matching MP4 clips use the source orientation and dimensions, rounding odd dimensions up to even pixels."}
          </span>
        </div>
        {outputType !== "audio-matte" && <>
        <label>Thumbnail hook<input value={studio.hook} disabled={!loaded || busy} maxLength={200}
          onChange={(event) => setStudio({ ...studio, hook: event.target.value })} /></label>
        <label>Opening text<textarea rows={2} value={studio.opening} disabled={!loaded || busy} maxLength={300}
          onChange={(event) => setStudio({ ...studio, opening: event.target.value })} /></label>
        <label>Credits<textarea rows={5} value={studio.credits} disabled={!loaded || busy} maxLength={1200}
          placeholder={exampleCredits}
          onChange={(event) => setStudio({ ...studio, credits: event.target.value })} />
          <span className="object-editor-note">Enter one Role:Name pair per line.</span>
        </label>
        </>}
      </div>
      {outputType !== "audio-matte" && <fieldset>
        <legend>Outputs</legend>
        <div className="director-actions">
          <label>Add an output
            <select value="" disabled={!loaded || busy || !availableOutputs.length} onChange={(event) => {
              const option = outputOptions.get(event.target.value);
              if (option) updateOutput(option, true);
            }}>
              <option value="">{availableOutputs.length ? "Choose a file or track" : "No outputs available to add"}</option>
              {availableOutputs.map(([key, { id, kind, label }]) =>
                <option key={key} value={key}>{kind} · {label} · #{id}</option>)}
            </select>
          </label>
        </div>
        {(includesCaptions || selectedOutputs.length > 0) && <ul className="director-analysis-options" aria-label="Output files and tracks">
          {includesCaptions && <li>
            <strong>{creditsSelected || captionStyle === "rgb-typing" ? exportCaptionStyles[captionStyle] : "Caption overlay"}</strong>
            <span>{creditsSelected || captionStyle === "rgb-typing" ? "Transparent ProRes 4444 MOV" : "Transparent ProRes 4444 MOV with recorded audio"}</span>
          </li>}
          {selectedOutputs.map((option) => <li key={option.key}>
            <span>{option.kind} · {option.label} · #{option.id}</span>
            <span className="director-status-note">{option.field === "outputFileIds"
              ? videoType === "captions" ? `Matching ${option.kind === "Audio" ? "WAV" : "MP4"} clip` : "Matching clip"
              : "Track export planned"}</span>
            <button type="button" className="button button--quiet" disabled={busy}
              aria-label={`Remove ${option.kind.toLowerCase()} output ${option.label}`}
              onClick={() => updateOutput(option, false)}>
              Remove
            </button>
          </li>)}
        </ul>}
      </fieldset>}
      <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={!loaded || busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save output settings"}
        </button>
        {(failure || error != null) && <button type="button" className="button button--quiet" disabled={busy}
          onClick={() => { setFailure(""); setLoaded(false); setData(null); void reload(); }}>Reload saved setup</button>}
      </div>
      {message && <p className="object-editor-note" role="status">{message}</p>}
      {(failure || error != null) && <p className="inline-error" role="alert">{failure || String(error)}</p>}
      <div className="director-operation" ref={setRenderHost} />
      {exportFiles.length > 0 && <>
        <h3>Generated downloads</h3>
        <ul className="director-analysis-options">
          {exportFiles.map(({ fileId, title, filename }) => <li key={fileId}>
            <a href={`/api/files/${fileId}/download`}>{title || filename || `File #${fileId}`}</a>
          </li>)}
        </ul>
      </>}
    </section>
  </>;
}

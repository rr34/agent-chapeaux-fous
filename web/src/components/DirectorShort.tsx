import { creditsDurationMs, creditsRows, isScrollingCreditsCaption } from "../../../video/src/session-remotion/credits-scroll.mjs";
import { exportCaptionStyles, storyCaptionStyles, supportsGuitarStringSettings } from "../../../video/src/session-remotion/story-caption-spec.mjs";
import { defaultNarrationHighlight } from "../../../video/src/session-remotion/narration-settings.mjs";
import { autoClipMentions, clipMentionWords, mentionCaption, timeStoryMentions,
  type StoryMention } from "../../../video/src/session-remotion/story-mentions.mjs";
import { formatDirectorTime } from "../director-time";
import type { ExportResolution } from "../../../video/src/session-timeline.mjs";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorColorInput } from "./DirectorColorInput";
import { CharacterIcon, DirectorCastDialog, mergeCastCharacter, type Character, type useDirectorCast } from "./DirectorCast";
import { CharacterMentionEditor } from "./DirectorStoryMentions";
import { DirectorHarmony, harmonyEndpoint, type Harmony, type useDirectorHarmonyJobs } from "./DirectorHarmony";
import type { DirectorTrack } from "./DirectorMetadata";
import { harmonyCoversMatte, harmonyEndToleranceMs, matteMetrics, mattePatterns, type MatteMapping, type MatteMetric, type MattePattern, type MatteStripes } from "../../../src/director-audio-matte.mjs";
import { defaultMatteMapping, DirectorMatteMappings, MatteStripeAxis, type MatteMappingDraft } from "./DirectorMatteMappings";
import { pianoKeyCount } from "../director-harmony-notes";

export type ShortRange = [number | null, number | null];
export type SetSelectionPoint = (edge: 0 | 1, time?: number | null) => void;
export type DirectorVideoType = "captions" | "highlight-reel" | "audio-matte";
const creditsStyles = Object.entries(exportCaptionStyles).filter(([style]) => isScrollingCreditsCaption(style));
const storytellingCaptions = Object.entries(storyCaptionStyles)
  .filter(([style]) => !Object.hasOwn(exportCaptionStyles, style));
type GuitarStringSettings = { fontSizePercent: number; spacing: "fixed" | "time" };
type ShortJob = {
  id: number; sourceFileId: number; startMs: number; endMs: number; outputFileId: number | null;
  trackId?: number; trackRevision?: number; orientation: "portrait" | "landscape"; analysisJobId: number | null;
  resolution?: ExportResolution;
  status: "preparing" | "rendering" | "complete" | "error" | "cancelled"; error: string | null;
  providerJobId?: string;
  outputFormat: "mp4" | "prores-4444-alpha";
  captionStyle: string;
  matteMetric?: MatteMetric;
  mattePattern?: MattePattern;
  matteMappings?: MatteMapping[];
  matteStripes?: MatteStripes;
  matteLayers?: MatteLayer[];
  matteOutputs?: { pattern?: MattePattern; index?: number; layer: "matte" | "body" | "core"; fileId: number }[];
  creditsText?: string;
  guitarString?: GuitarStringSettings;
  highlightColor?: string;
  cast?: ClipCharacter[];
  mentions?: StoryMention[];
  clipOutputs?: { fileId: number; sourceFileId: number; kind: "audio" | "video"; filename: string }[];
};
type MatteLayer = { pattern: MattePattern; stripes?: MatteStripes & { analysisJobId?: number };
  mappings?: (MatteMapping & { analysisJobId?: number })[] };
type ClipCharacter = Pick<Character, "id" | "name" | "iconFileId" | "revision">;
type ClipTranscript = {
  sourceFileId: number; trackId: number; trackRevision: number; startMs: number; endMs: number;
  captions: { text: string; startMs: number; endMs: number }[];
};
type ClipMentionEdits = { key: string; reviewed: StoryMention[]; dismissed: StoryMention[] };
export const analyzers = { ffmpeg: "FFmpeg", scipy: "SciPy", librosa: "librosa", analyserNode: "AnalyserNode" };
const matteAnalyzerLabels = { ...analyzers, harmony: "Harmony" };
type AnalysisTool = keyof typeof analyzers;
export type AnalysisJob = Pick<ShortJob, "id" | "sourceFileId" | "status" | "error"> & {
  audioFileId: number | null; audioStartMs: number | null; sourceDurationMs: number | null;
  storedAsMetadata?: boolean; tools: AnalysisTool[];
  artifacts: Partial<Record<AnalysisTool, { fileId?: number }>> | null;
};
type Comparison = { sourceMs: number; measurements: { tool: AnalysisTool; columns: string[]; values: (number | null)[] }[] };

const endpoint = "/api/director/shorts";
const analysisEndpoint = "/api/director/audio-analysis";
const labels = { preparing: "Submitting to RunPod", rendering: "On RunPod", complete: "Ready", error: "Failed", cancelled: "Cancelled" };
const pending = ({ status }: Pick<ShortJob, "status">) => status === "preparing" || status === "rendering";
const second = 1_000_000;
const analysisTools = Object.keys(analyzers) as AnalysisTool[];

export function useDirectorAudioAnalysisJobs(contentId: number, enabled: boolean, sourceFileId?: number) {
  const source = sourceFileId == null ? "" : `&sourceFileId=${sourceFileId}`;
  return useApi<{ configured: boolean; jobs: AnalysisJob[] }>(enabled ? `${analysisEndpoint}?contentId=${contentId}${source}` : null);
}

export function DirectorShort({ registry, contentId, recordingId, audioOnly, duration, position, range, setRange, tracks, keyboardTrack, seek, onSaved, analysisList, harmonyList, runHost, controlsHost, renderHost, videoType, setVideoType, captionStyle, setCaptionStyle, creditsText, orientation, resolution, outputFileIds, settingsBusy, gpuRunning }: {
  registry: ReturnType<typeof useDirectorCast>;
  contentId: number; recordingId: number; audioOnly: boolean; duration: number; position: number; range: ShortRange;
  setRange: (range: ShortRange) => void;
  tracks: DirectorTrack[];
  keyboardTrack?: DirectorTrack;
  seek: (microseconds: number) => void; onSaved: () => Promise<void>;
  runHost: HTMLDivElement | null; controlsHost: HTMLDivElement | null; renderHost: HTMLDivElement | null;
  videoType: DirectorVideoType; setVideoType: (value: DirectorVideoType) => void;
  captionStyle: string; setCaptionStyle: (style: string) => void; creditsText: string;
  orientation: "portrait" | "landscape"; resolution: ExportResolution; settingsBusy: boolean;
  outputFileIds: number[];
  gpuRunning: boolean;
  analysisList: ReturnType<typeof useDirectorAudioAnalysisJobs>; harmonyList: ReturnType<typeof useDirectorHarmonyJobs>;
}) {
  const { data, error, reload, setData } = useApi<{ configured: boolean; jobs: ShortJob[] }>(
    controlsHost || renderHost ? `${endpoint}?contentId=${contentId}` : null);
  const analyses = analysisList.data?.jobs.filter((job) => job.sourceFileId === recordingId) ?? [];
  const saved = analyses.filter((job) => job.status === "complete" && job.artifacts);
  const results = analysisTools.flatMap((tool) => {
    const job = saved.find(({ artifacts }) => artifacts?.[tool]);
    return job ? [{ tool, job }] : [];
  });
  const prepared = saved[0];
  const renderAnalysis = saved.find(({ audioFileId }) => analysisTools.every((tool) =>
    saved.some((job) => job.audioFileId === audioFileId && job.artifacts?.[tool])));
  const analysisRunning = analyses.find(pending);
  const analysisUpdate = useApi<{ job: AnalysisJob }>(analysisRunning ? `${analysisEndpoint}/${analysisRunning.id}` : null, 5000);
  const jobs = data?.jobs.filter((job) => !job.matteMetric && !job.mattePattern && !job.matteLayers) ?? [];
  const matteJobs = data?.jobs.filter((job) => (job.matteMetric || job.mattePattern || job.matteLayers) && job.sourceFileId === recordingId) ?? [];
  const active = data?.jobs.find(pending);
  const update = useApi<{ job: ShortJob }>(active ? `${endpoint}/${active.id}` : null, 5000);
  const [selectedCreditsStyle, setSelectedCreditsStyle] = useState<string | null>(null);
  const [highlightColor, setHighlightColor] = useState(defaultNarrationHighlight);
  const [castOpen, setCastOpen] = useState(false);
  const [mentionEdits, setMentionEdits] = useState<ClipMentionEdits>();
  const [guitarString, setGuitarString] = useState<GuitarStringSettings>({ fontSizePercent: 100, spacing: "fixed" });
  const [trackId, setTrackId] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [excludedTools, setExcludedTools] = useState<AnalysisTool[]>([]);
  const [selectedHarmony, setSelectedHarmony] = useState<string | null>(null);
  const [analysisFailure, setAnalysisFailure] = useState("");
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [matteMappings, setMatteMappings] = useState<MatteMappingDraft[]>([defaultMatteMapping]);
  const request = useRef<{ key: string; requestId: string } | null>(null);
  const analysisRequest = useRef<{ key: string; requestId: string } | null>(null);
  const harmonyRequest = useRef<{ key: string; requestId: string } | null>(null);
  const track = tracks.find(({ id }) => id === trackId) ?? tracks[0];
  const creditsSelected = isScrollingCreditsCaption(captionStyle);
  const typingSelected = captionStyle === "rgb-typing";
  const guitarStringSelected = supportsGuitarStringSettings(captionStyle);
  const mentionsSelected = videoType === "captions" && captionStyle === mentionCaption;
  const colorSelected = captionStyle === "narration-2" || mentionsSelected;
  const storyPath = `/api/content-items/${contentId}/story`;
  const captionTrack = typingSelected ? keyboardTrack : track;
  const credits = creditsText.trim();
  const validCredits = creditsRows(credits).length > 0;
  const creditsStyle = selectedCreditsStyle ?? (creditsSelected ? captionStyle
    : orientation === "portrait" ? "credits-scrolling-portrait" : "credits-scrolling");
  const creditsEndMs = creditsDurationMs(credits, creditsStyle);
  const canSubmit = videoType === "captions" && !active && !busy && !settingsBusy && data?.configured;
  const canRenderCredits = validCredits && canSubmit;
  const unsetRange = range[0] == null && range[1] == null;
  const sourceEndMs = Math.floor(duration / 1000);
  const harmonySources = harmonyList.data?.jobs.filter((job) => job.sourceFileId === recordingId && job.status === "complete" && job.measurements) ?? [];
  const hasPianoBands = harmonySources.some((job) => job.measurements?.cqt.binCount === pianoKeyCount);
  const matteStartMs = unsetRange ? 0 : range[0] == null ? null : Math.round(range[0] / 1000);
  const matteEndMs = unsetRange ? sourceEndMs : range[1] == null ? null : Math.round(range[1] / 1000);
  const matteRange = matteStartMs != null && matteEndMs != null && matteStartMs >= 0
    && matteEndMs * 1000 <= duration && matteEndMs - matteStartMs >= 1000 && matteEndMs - matteStartMs <= 480_000;
  const matteLayers: MatteLayer[] = [];
  const missingMatteTools = new Set<string>();
  let missingPiano = false;
  let missingStripes = false;
  for (const { pattern, stripes, metric, control, response, amount } of matteMappings) {
    if (pattern === "stripes") {
      const stripeOptions: MatteStripes = stripes.source === "cqt" ? { ...stripes, source: "cqt" }
        : { source: "pitch-class", response: stripes.response };
      const compatible = harmonySources.filter((job) =>
        stripes.source === "pitch-class" || job.measurements?.cqt.binCount === pianoKeyCount);
      const analysisJobId = matteStartMs != null && matteEndMs != null
        ? (compatible.find((job) => job.startMs <= matteStartMs && job.endMs >= matteEndMs)
          ?? compatible.find((job) => harmonyCoversMatte(job.startMs, job.endMs, matteStartMs, matteEndMs, sourceEndMs)))?.id
        : undefined;
      if (analysisJobId == null) {
        missingStripes = true;
        if (stripes.source === "cqt" && !hasPianoBands) missingPiano = true;
      }
      matteLayers.push({ pattern, stripes: { ...stripeOptions, analysisJobId } });
      continue;
    }
    const { tool } = matteMetrics[metric];
    const analysisJobId = tool === "harmony"
      ? harmonySources.find((job) => (!metric.startsWith("note-") || job.measurements?.cqt.binCount === pianoKeyCount)
        && (matteStartMs == null || job.endMs > matteStartMs) && (matteEndMs == null || job.startMs < matteEndMs))?.id
      : saved.find(({ artifacts }) => artifacts?.[tool])?.id;
    if (analysisJobId == null) {
      missingMatteTools.add(matteAnalyzerLabels[tool]);
      if (metric.startsWith("note-") && !hasPianoBands) missingPiano = true;
    }
    const mapping = { metric, control, response, amount, analysisJobId };
    const layer = matteLayers.find((layer) => layer.pattern === pattern);
    if (layer?.mappings) layer.mappings.push(mapping);
    else matteLayers.push({ pattern, mappings: [mapping] });
  }
  const automaticCredits = creditsSelected && unsetRange;
  const fullRecording = !creditsSelected && unsetRange && duration >= second && duration <= 480 * second;
  const suggestedCreditsDuration = creditsDurationMs(credits, captionStyle) * 1000;
  const [start, end] = automaticCredits
    ? [0, outputFileIds.length ? Math.min(duration, suggestedCreditsDuration) : suggestedCreditsDuration]
    : fullRecording ? [0, duration] : range;
  const validRange = start != null && end != null && start >= 0 && end > start
    && (end <= duration || (automaticCredits && !outputFileIds.length));
  const renderable = validRange && end - start >= second && end - start <= 480 * second;
  const startMs = Math.round((start ?? 0) / 1000);
  const endMs = Math.round((end ?? 0) / 1000);
  const clipKey = mentionsSelected && renderable && track
    ? `sourceFileId=${recordingId}&trackId=${track.id}&trackRevision=${track.revision}&startMs=${startMs}&endMs=${endMs}` : "";
  const clip = useApi<ClipTranscript>(clipKey ? `${storyPath}/clip-mentions?${clipKey}` : null);
  const transcript = clipKey && clip.data?.sourceFileId === recordingId && clip.data?.trackId === track?.id
    && clip.data?.trackRevision === track?.revision && clip.data?.startMs === startMs && clip.data?.endMs === endMs ? clip.data : null;
  const characters = registry.data?.characters;
  const words = useMemo(() => transcript ? clipMentionWords(transcript.captions) : null, [transcript]);
  const message = useMemo(() => words?.pieces.join("") ?? "", [words]);
  const editedMentions = mentionEdits?.key === clipKey ? mentionEdits : undefined;
  const matching = clip.loading || registry.loading;
  const mentions = useMemo(() => message && characters
    ? autoClipMentions(message, characters.filter(({ archived, system }) => !archived && !system),
      editedMentions?.reviewed, editedMentions?.dismissed) : [], [message, characters, editedMentions]);
  const timedMentions = useMemo(() => words ? timeStoryMentions(words, mentions) : [], [words, mentions]);
  const byId = new Map(characters?.map((character) => [character.id, character]));
  const clipCast = [...new Set(timedMentions.map(({ characterId }) => characterId))];
  const unresolvedCast = clipCast.some((id) => !byId.has(id) || byId.get(id)?.archived);
  const mentionsReady = !!(transcript && characters && !matching && !unresolvedCast && !clip.error && !registry.error);
  const storyCaptionSelected = !Object.hasOwn(exportCaptionStyles, captionStyle);
  const canRender = canSubmit && !storyCaptionSelected && renderable
    && (creditsSelected ? validCredits : captionTrack && (mentionsSelected ? mentionsReady : typingSelected || renderAnalysis));
  const previousRender = renderable && jobs.find((job) => job.status === "complete" && job.outputFileId != null
    && job.sourceFileId === recordingId && job.startMs === Math.round(start / 1000) && job.endMs === Math.round(end / 1000)
    && job.orientation === orientation && (job.resolution ?? 1080) === resolution && job.captionStyle === captionStyle
    && (creditsSelected ? job.creditsText === credits
      : captionTrack && job.trackId === captionTrack.id && job.trackRevision === captionTrack.revision
        && (typingSelected || mentionsSelected || job.analysisJobId === renderAnalysis?.id))
    && (!guitarStringSelected || (job.guitarString?.fontSizePercent === guitarString.fontSizePercent
      && job.guitarString?.spacing === guitarString.spacing))
    && (!colorSelected || job.highlightColor === highlightColor)
    && (!mentionsSelected || (JSON.stringify(job.mentions) === JSON.stringify(mentions)
      && job.cast?.every(({ id, revision }) => byId.get(id)?.revision === revision)))
    && outputFileIds.length === (job.clipOutputs?.length ?? 0)
    && outputFileIds.every((id) => job.clipOutputs?.some(({ sourceFileId }) => sourceFileId === id)));
  const musicEnd = sourceEndMs;
  const musicRange = musicEnd >= 1000 && musicEnd <= 480_000;
  const musicKey = `0:${musicEnd}`;
  const harmonies = harmonyList.data?.jobs.filter((job) => job.sourceFileId === recordingId) ?? [];
  const harmonyRunning = harmonies.some(pending);
  const completeHarmony = musicRange ? harmonies.filter((job) =>
    job.status === "complete" && job.startMs === 0 && Math.abs(job.endMs - musicEnd) <= harmonyEndToleranceMs) : [];
  const harmonyReady = completeHarmony.some((job) => job.measurements?.currentChordEstimates && job.measurements.cqt.binCount === pianoKeyCount);
  const harmonyAvailable = musicRange && harmonyList.data?.configured && !harmonyRunning && !harmonyReady;
  const runHarmony = harmonyAvailable && selectedHarmony === musicKey;
  const selectedTools = analysisTools.filter((tool) => !results.some((result) => result.tool === tool) && !excludedTools.includes(tool));
  const runMeasurements = analysisList.data?.configured && selectedTools.length > 0;
  const canAnalyze = !gpuRunning && !analyzing && !analysisRunning
    && !harmonyRunning && (runMeasurements || runHarmony);
  const setAnalyses = analysisList.setData;

  function reviewMentions(links: StoryMention[]) {
    const sameRange = (a: StoryMention, b: StoryMention) => a.start === b.start && a.end === b.end;
    const includesLink = (list: StoryMention[], link: StoryMention) =>
      list.some((item) => item.characterId === link.characterId && sameRange(item, link));
    const dismissed = editedMentions?.dismissed ?? [];
    setMentionEdits({
      key: clipKey,
      reviewed: links.filter((link) => includesLink(editedMentions?.reviewed ?? [], link) || !includesLink(mentions, link)),
      dismissed: [...dismissed, ...mentions.filter((link) =>
        !links.some((item) => sameRange(item, link)) && !dismissed.some((item) => sameRange(item, link)))],
    });
  }

  useEffect(() => {
    const job = update.data?.job;
    if (!job || job.id !== active?.id || pending(job)) return;
    setData((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
    if (job.status === "complete") void onSaved();
  }, [active?.id, update.data, setData, onSaved]);

  useEffect(() => {
    const job = analysisUpdate.data?.job;
    if (!job || job.id !== analysisRunning?.id || pending(job)) return;
    setAnalyses((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
    if (job.status === "complete") void onSaved();
  }, [analysisRunning?.id, analysisUpdate.data, setAnalyses, onSaved]);

  async function startAnalysis() {
    if (!canAnalyze) return;
    setAnalyzing(true);
    setAnalysisFailure("");
    const outcomes = await Promise.allSettled([
      runMeasurements && (async () => {
        const key = selectedTools.join(",");
        if (analysisRequest.current?.key !== key) analysisRequest.current = { key, requestId: crypto.randomUUID() };
        const { job } = await api<{ job: AnalysisJob }>(analysisEndpoint, { method: "POST",
          body: JSON.stringify({ requestId: analysisRequest.current.requestId, contentId, sourceFileId: recordingId, tools: selectedTools }) });
        setAnalyses((current) => current && { ...current, jobs: [job, ...current.jobs.filter((old) => old.id !== job.id)] });
        if (job.status === "complete") void onSaved();
        analysisRequest.current = null;
      })(),
      runHarmony && startHarmony(),
    ]);
    setAnalysisFailure(outcomes.flatMap((result) => result.status === "rejected" ? [String(result.reason)] : []).join(" "));
    setAnalyzing(false);
  }

  async function startHarmony() {
    if (harmonyRequest.current?.key !== musicKey) harmonyRequest.current = { key: musicKey, requestId: crypto.randomUUID() };
    const { job } = await api<{ job: Harmony }>(harmonyEndpoint, {
      method: "POST",
      body: JSON.stringify({ requestId: harmonyRequest.current.requestId, contentId, sourceFileId: recordingId,
        startMs: 0, endMs: musicEnd }),
    });
    harmonyList.setData((current) => current && { ...current, jobs: [job, ...current.jobs.filter((old) => old.id !== job.id)] });
    setSelectedHarmony(null);
    harmonyRequest.current = null;
  }

  async function storeAnalysis() {
    if (analyzing || !prepared || prepared.storedAsMetadata) return;
    setAnalyzing(true);
    setAnalysisFailure("");
    try {
      const { job } = await api<{ job: AnalysisJob }>(`${analysisEndpoint}/${prepared.id}/store`, { method: "POST" });
      setAnalyses((current) => current && { ...current, jobs: current.jobs.map((old) => old.id === job.id ? job : old) });
      void onSaved();
    } catch (caught) { setAnalysisFailure(caught instanceof Error ? caught.message : String(caught)); }
    finally { setAnalyzing(false); }
  }

  async function compare() {
    if (!prepared || comparing) return;
    setComparing(true);
    setAnalysisFailure("");
    try {
      const comparable = results.filter(({ job }) => job.audioFileId === prepared.audioFileId);
      const ids = [...new Set(comparable.map(({ job }) => job.id))];
      const frames = await Promise.all(ids.map((id) =>
        api<Comparison>(`${analysisEndpoint}/${id}/frame?sourceMs=${Math.round(position / 1000)}`)));
      setComparison({ sourceMs: frames[0].sourceMs, measurements: comparable.flatMap(({ tool, job }) =>
        frames[ids.indexOf(job.id)].measurements.filter((measurement) => measurement.tool === tool)) });
    }
    catch (caught) { setComparison(null); setAnalysisFailure(caught instanceof Error ? caught.message : String(caught)); }
    finally { setComparing(false); }
  }

  async function render(creditsOnly = false) {
    if (creditsOnly ? !canRenderCredits : !canRender) return;
    if (!creditsOnly && previousRender && !window.confirm(`Render #${previousRender.id} already has these outputs. Create another render?`)) return;
    const output = creditsOnly ? {
      startMs: 0, endMs: creditsEndMs, captionStyle: creditsStyle, creditsText: credits, outputFileIds: [],
    } : {
      startMs, endMs, captionStyle, outputFileIds,
      ...(creditsSelected ? { creditsText: credits }
        : { trackId: captionTrack?.id, trackRevision: captionTrack?.revision, ...(!typingSelected && !mentionsSelected && { analysisJobId: renderAnalysis?.id }) }),
      ...(mentionsSelected && { mentions }),
      ...(guitarStringSelected && { guitarString }),
      ...(colorSelected && { highlightColor }) };
    await submitExport(output);
  }

  async function submitExport(output: object) {
    const input = { ...output, contentId, sourceFileId: recordingId, orientation, resolution };
    const key = JSON.stringify(input);
    if (request.current?.key !== key) request.current = { key, requestId: crypto.randomUUID() };
    setFailure("");
    setBusy(true);
    try {
      const result = await api<{ job: ShortJob }>(endpoint, {
        method: "POST", body: JSON.stringify({ ...input, requestId: request.current.requestId }),
      });
      setData((current) => current && { ...current, jobs: [result.job, ...current.jobs.filter((job) => job.id !== result.job.id)] });
      if (result.job.status === "complete") void onSaved();
      request.current = null;
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  }

  return <div className="director-operation">
    <ul className="director-analysis-options" aria-label="Audio analyses">
      {analysisTools.map((tool) => {
        const result = results.find((item) => item.tool === tool)?.job;
        const running = analysisRunning && (analysisRunning.tools ?? analysisTools).includes(tool);
        return <li key={tool}>
          <label className="object-editor-check">
            <input type="checkbox" checked={selectedTools.includes(tool)}
              disabled={!!result || analyzing || !!analysisRunning || !analysisList.data?.configured}
              onChange={(event) => {
                const checked = event.target.checked;
                setExcludedTools((current) => checked ? current.filter((item) => item !== tool) : [...current, tool]);
              }} />
            {analyzers[tool]}
            {result && <strong className="director-analysis-saved">Saved</strong>}
            {running && !result && <span>{labels[analysisRunning.status]}</span>}
          </label>
          {result && <a href={result.storedAsMetadata ? `${analysisEndpoint}/${result.id}/download/${tool}`
            : `/api/files/${result.artifacts?.[tool]?.fileId}/download`}>Download {analyzers[tool]} JSON</a>}
        </li>;
      })}
      {musicRange && <li>
        <label className="object-editor-check">
          <input type="checkbox" checked={!!runHarmony} disabled={!harmonyAvailable || analyzing}
            onChange={(event) => setSelectedHarmony(event.target.checked ? musicKey : null)} />
          {completeHarmony.length > 0 && !harmonyReady ? "Refresh harmony for 88 keys" : "Analyze short harmony"}
          {harmonyReady && <strong className="director-analysis-saved">Saved</strong>}
          {harmonyRunning && <span>On RunPod</span>}
        </label>
        <span className="object-editor-note">Full recording</span>
      </li>}
    </ul>
    {runHost && createPortal(<>
      <button type="button" className="button" disabled={!canAnalyze} onClick={() => void startAnalysis()}>
        {analyzing || analysisRunning || harmonyRunning ? "Running CPU analysis…"
          : !canAnalyze && results.length === analysisTools.length ? "CPU analysis complete" : "Run CPU analysis"}
      </button>
      {gpuRunning && <span className="object-editor-note">Waiting for the GPU pass to finish.</span>}
      {results.length === analysisTools.length && <span role="status">All four audio measurements saved.</span>}
    </>, runHost)}
    <div className="director-actions" aria-live="polite">
      {prepared?.artifacts ? <>
        {prepared.audioFileId != null && <a href={`/api/files/${prepared.audioFileId}/download`}>Normalized WAV</a>}
        {!prepared.storedAsMetadata && <button type="button" className="button button--quiet" disabled={analyzing || !!active}
          onClick={() => void storeAnalysis()}>{analyzing ? "Moving to metadata…" : "Move analysis files to metadata"}</button>}
        <button type="button" className="button button--quiet" disabled={comparing} onClick={() => void compare()}>
          {comparing ? "Reading…" : "Compare at playhead"}
        </button>
      </> : <span className="object-editor-note">Reuses the recording’s normalized WAV when available.</span>}
    </div>
    {(analysisFailure || analyses[0]?.error || analysisList.error != null || analysisUpdate.error != null) &&
      <p className="inline-error" role="alert">{analysisFailure || analyses[0]?.error || String(analysisList.error ?? analysisUpdate.error)}
        {analysisList.error != null && <button type="button" className="button button--quiet"
          onClick={() => void analysisList.reload()}>Reload audio analysis</button>}</p>}
    {comparison && <div className="director-audio-comparison">
      <table>
        <caption>Audio measurements at {formatDirectorTime(comparison.sourceMs)}</caption>
        <thead><tr>{comparison.measurements.map(({ tool }) => <th scope="col" key={tool}>{analyzers[tool]}</th>)}</tr></thead>
        <tbody><tr>{comparison.measurements.map(({ tool, columns, values }) => <td key={tool}><dl>
          {columns.map((column, index) => <div key={column}><dt>{column}</dt><dd>{values[index] ?? "—"}</dd></div>)}
        </dl></td>)}</tr></tbody>
      </table>
    </div>}
    <DirectorHarmony recordingId={recordingId} list={harmonyList} positionMs={Math.round(position / 1000)} seek={seek} />
    {controlsHost && createPortal(<>
        <div className="director-actions">
          <label>Video type<select value={videoType} onChange={(event) => {
            setFailure("");
            setVideoType(event.target.value as DirectorVideoType);
          }}>
            {!audioOnly && <option value="captions">Generate captions</option>}
            <option value="audio-matte">Audio-reactive matte</option>
            {!audioOnly && <option value="highlight-reel">Livestream highlight reel · Planned</option>}
          </select></label>
          {videoType === "captions" && <label>Caption style<select value={captionStyle} onChange={(event) =>
            setCaptionStyle(event.target.value)}>
            {Object.entries(exportCaptionStyles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            <optgroup label="Storytelling captions">
              {storytellingCaptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </optgroup>
          </select></label>}
        </div>
        {videoType === "highlight-reel" ? <p className="object-editor-note">
          Uses the entire current video to assemble a sequence of short highlight clips.
        </p> : <>
          {storyCaptionSelected && <div className="director-actions">
            <span>Apply this caption to a script line in Storytelling.</span>
            <button type="button" className="button button--quiet" onClick={() => {
              const heading = document.getElementById("director-storytelling");
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: "start" });
            }}>Go to Storytelling</button>
          </div>}
          {colorSelected && <DirectorColorInput label="Word highlight color"
            value={highlightColor} onChange={setHighlightColor} />}
          {guitarStringSelected && <div className="director-actions">
            <label>Guitar string font size · {guitarString.fontSizePercent}%
              <input type="range" min={50} max={150} step={5} value={guitarString.fontSizePercent}
                aria-valuetext={`${guitarString.fontSizePercent} percent of default size`}
                onChange={(event) => setGuitarString({ ...guitarString, fontSizePercent: Number(event.target.value) })} />
            </label>
            <label>Guitar string word spacing
              <select value={guitarString.spacing} onChange={(event) =>
                setGuitarString({ ...guitarString, spacing: event.target.value === "time" ? "time" : "fixed" })}>
                <option value="fixed">Fixed distance</option>
                <option value="time">By speech timing</option>
              </select>
            </label>
          </div>}
          {typingSelected && <p className="object-editor-note">{keyboardTrack
            ? `Keyboard capture · ${keyboardTrack.label}` : "Synchronize a keyboard capture to this recording to render typing captions."}</p>}
          {!creditsSelected && !typingSelected && !storyCaptionSelected && tracks.length > 0 && <div className="director-actions">
            <label>Speech transcript<select value={track?.id ?? ""} onChange={(event) => setTrackId(Number(event.target.value))}>
              {tracks.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select></label>
          </div>}
          {!storyCaptionSelected && <p className="object-editor-note">{renderable
            ? automaticCredits ? `Automatic credits duration · ${formatDirectorTime((end - start) / 1000)}`
              : `${fullRecording ? "Full recording" : "Timeline selection"} · ${formatDirectorTime(start / 1000)}–${formatDirectorTime(end / 1000)}`
            : "Set In and Out on the timeline to select a segment from 1 second to 8 minutes."}</p>}
          {videoType === "captions" && !creditsSelected && !typingSelected && !storyCaptionSelected && tracks.length === 0 && <p className="object-editor-note">Transcribe this recording’s extracted audio to render timed speech.</p>}
          {videoType === "captions" && !creditsSelected && !typingSelected && !mentionsSelected && !storyCaptionSelected && !renderAnalysis && <p className="object-editor-note">Save all four audio measurements to render captions.</p>}
          {mentionsSelected && <fieldset className="director-clip-cast" disabled={busy}>
            <legend>Clip cast</legend>
            <div className="director-actions">
              <button type="button" className="button button--quiet" disabled={!clipKey || matching}
                onClick={() => void Promise.all([registry.reload(), clip.reload()])}>
                {clipKey && matching ? "Matching characters…" : "Match characters again"}
              </button>
              <button type="button" className="button button--quiet" disabled={!characters || registry.loading}
                onClick={() => setCastOpen(true)}>Manage cast</button>
              {editedMentions && <button type="button" className="button button--quiet"
                onClick={() => setMentionEdits(undefined)}>Restore automatic matches</button>}
            </div>
            {registry.error != null && <p className="inline-error" role="alert">{String(registry.error)}
              {!clipKey && <>{" "}<button type="button" className="button button--quiet" disabled={registry.loading}
                onClick={() => void registry.reload()}>Reload cast</button></>}</p>}
            {clipKey && clip.error != null && <p className="inline-error" role="alert">{String(clip.error)}</p>}
            {transcript && characters && <>
              {unresolvedCast && <p className="inline-error">Review links to archived or missing characters before rendering.</p>}
              {clipCast.length ? <ul className="director-clip-cast-list" aria-label="Characters used in the clip">
                {clipCast.map((id) => {
                  const character = byId.get(id);
                  const links = timedMentions.filter(({ characterId }) => characterId === id);
                  return <li key={id}><button type="button" className="director-cast-card"
                    onClick={() => seek((startMs + links[0].atMs) * 1000)}>
                    <CharacterIcon character={character ?? { name: id, iconFileId: null }} />
                    <strong>{character?.name ?? id}</strong>
                    <span>{links.length} {links.length === 1 ? "mention" : "mentions"} · {formatDirectorTime(startMs + links[0].atMs)}</span>
                  </button></li>;
                })}
              </ul> : <p>No characters linked in this clip.</p>}
              <details key={clipKey}>
                <summary>Review character links</summary>
                <CharacterMentionEditor message={message} mentions={mentions} characters={characters}
                  onChange={reviewMentions} />
              </details>
            </>}
            {castOpen && characters && <DirectorCastDialog path={storyPath} characters={characters}
              onClose={() => setCastOpen(false)} onSaved={(character) => registry.setData((current) =>
                current && { characters: mergeCastCharacter(current.characters, character) })} />}
          </fieldset>}
          {data?.configured === false && <p className="object-editor-note">Configure the RunPod CPU endpoint to render captions.</p>}
        </>}
    </>, controlsHost)}
    {renderHost && createPortal(videoType === "audio-matte" ? <>
      <p className="object-editor-note">Grayscale MP4 · Matte Luma</p>
      <DirectorMatteMappings mappings={matteMappings} analyzerLabels={matteAnalyzerLabels} onMappings={setMatteMappings} />
      <p className="object-editor-note">{matteRange && matteStartMs != null && matteEndMs != null
        ? `${unsetRange ? "Full source" : "Timeline selection"} · ${formatDirectorTime(matteStartMs)}–${formatDirectorTime(matteEndMs)}`
        : "Set In and Out on the timeline to select a range from 1 second to 8 minutes."}</p>
      {missingStripes && <p className="object-editor-note">Piano key stripes need a saved harmony analysis covering the export range.</p>}
      {missingMatteTools.size > 0 && <p className="object-editor-note">Run {[...missingMatteTools].join(", ")} in CPU analysis to save the selected metrics.</p>}
      {missingPiano && <p className="object-editor-note">Piano bands require the 88-key harmony analysis.</p>}
      {data?.configured === false && <p className="object-editor-note">Configure the RunPod CPU endpoint to export an audio matte.</p>}
      <div className="director-actions">
        <button type="button" className="button" disabled={!data?.configured || !matteRange
          || missingStripes || missingMatteTools.size > 0 || busy || Boolean(active) || settingsBusy}
          onClick={() => void submitExport({ matteLayers, startMs: matteStartMs, endMs: matteEndMs })}>
          {busy ? "Submitting…" : active ? "Export in progress…" : matteLayers.length > 1 ? "Render mattes" : "Render matte"}
        </button>
      </div>
      {(failure || error != null || update.error != null) &&
        <p className="inline-error" role="alert">{failure || String(error ?? update.error)}</p>}
      {matteJobs.length > 0 && <ul className="director-jobs" aria-label="Audio matte exports" aria-live="polite">
        {matteJobs.map((job) => <li key={job.id}><div className="director-actions">
          <strong>{job.matteLayers ? [...new Set(job.matteLayers.map(({ pattern }) => mattePatterns[pattern].label))].join(", ")
            : job.mattePattern ? mattePatterns[job.mattePattern].label : job.matteMetric && matteMetrics[job.matteMetric].label}
            {" · "}{formatDirectorTime(job.startMs)}–{formatDirectorTime(job.endMs)}</strong>
          {job.matteMappings?.length ? <span>{job.matteMappings.map(({ metric }) => matteMetrics[metric].label).join(", ")}</span> : null}
          <span>{job.outputFormat === "mp4" ? "Matte Luma" : "Matte Alpha"}</span>
          <span>{labels[job.status]}</span>
          {job.error && <span>{job.error}</span>}
        </div>
          <MatteJobDownloads job={job} />
        </li>)}
      </ul>}
    </> : <>
        <div className="director-actions">
          {previousRender && <span role="status">Outputs ready · #{previousRender.id}</span>}
          <button type="button" className={previousRender ? "button button--quiet" : "button"} disabled={!canRender} onClick={() => void render()}>
            {busy ? "Submitting…" : active ? "Render in progress…" : previousRender ? "Render again…" : "Render outputs"}
          </button>
        </div>
        {videoType === "captions" && <>
          <fieldset>
            <legend>Separate credits output</legend>
            <div className="director-actions">
              <label>Credits layout
                <select value={creditsStyle} onChange={(event) => setSelectedCreditsStyle(event.target.value)}>
                  {creditsStyles.map(([style, label]) => <option key={style} value={style}>{label}</option>)}
                </select>
              </label>
              <button type="button" className="button" disabled={!canRenderCredits} onClick={() => void render(true)}>
                Render credits clip
              </button>
            </div>
            <p className="object-editor-note">{validCredits
              ? `Transparent MOV · ${formatDirectorTime(creditsEndMs)} based on the credits text`
              : "Enter text in Credits above to render a transparent MOV."}</p>
          </fieldset>
          {(failure || error != null || update.error != null) && <p className="inline-error" role="alert">{failure || String(error ?? update.error)}
            {error != null && <button className="button button--quiet" type="button" onClick={() => void reload()}>Reload render jobs</button>}</p>}
          {jobs.length > 0 && <ul className="director-jobs" aria-label="Caption renders" aria-live="polite">{jobs.map((job) => <li key={job.id}>
            <div className="director-actions">
              <strong>{exportCaptionStyles[job.captionStyle] ?? exportCaptionStyles.cartoonish} · {formatDirectorTime(job.startMs)}–{formatDirectorTime(job.endMs)}</strong>
              <span>{job.resolution ?? 1080}p</span>
              {job.highlightColor && <span>Highlight {job.highlightColor.toUpperCase()}</span>}
              {job.guitarString && <span>{job.guitarString.fontSizePercent}% · {job.guitarString.spacing === "fixed" ? "Fixed distance" : "By speech timing"}</span>}
              <span>{labels[job.status]}</span>
              {job.error && <span>{job.error}</span>}
              {job.providerJobId && <span className="object-editor-note">RunPod job <code>{job.providerJobId}</code></span>}
              {job.sourceFileId === recordingId && <button type="button" className="button button--quiet"
                onClick={() => setRange([job.startMs * 1000, job.endMs * 1000])}>Use In/Out points</button>}
              {job.outputFileId != null && (job.outputFormat === "prores-4444-alpha"
                ? <a href={`/api/files/${job.outputFileId}/download`}>{isScrollingCreditsCaption(job.captionStyle) ? "Download credits MOV" : "Download caption MOV"}</a> : <>
                <button className="button button--quiet" type="button" aria-expanded={preview === job.id}
                  onClick={() => setPreview(preview === job.id ? null : job.id)}>{preview === job.id ? "Hide short" : "Preview short"}</button>
                <a href={`/api/files/${job.outputFileId}/download`}>Download MP4</a>
              </>)}
              {job.clipOutputs?.map(({ sourceFileId, fileId, kind, filename }) =>
                <a key={sourceFileId} href={`/api/files/${fileId}/download`} title={filename}>
                  Download {kind === "audio" ? "WAV" : "MP4"} · {filename}
                </a>)}
            </div>
            {job.cast && <p className="object-editor-note">{job.cast.length
              ? `Clip cast · ${job.cast.map(({ name }) => name).join(", ")}`
              : "No linked characters in this render."}</p>}
            {preview === job.id && job.outputFileId != null && <video controls playsInline preload="metadata" aria-label="Rendered short"
              src={`/api/files/${job.outputFileId}/preview`} />}
          </li>)}</ul>}
        </>}
    </>, renderHost)}
  </div>;
}

function MatteJobDownloads({ job }: { job: ShortJob }) {
  const [previewFile, setPreviewFile] = useState<number | null>(null);
  const files = job.matteOutputs?.length ? job.matteOutputs
    : job.outputFileId == null ? [] : [{ pattern: job.mattePattern, layer: "matte", fileId: job.outputFileId, index: undefined }] as const;
  const format = job.outputFormat === "mp4" ? "MP4" : "MOV";
  const stripeSettings = (index?: number) => index == null ? job.matteStripes : job.matteLayers?.[index]?.stripes;
  const preview = files.find(({ fileId }) => fileId === previewFile);
  const settings = preview && stripeSettings(preview.index);
  return <>
    {files.length > 0 && <div className="director-actions">{files.map(({ pattern, layer, index, fileId }) => {
      const name = pattern === "flame" && layer !== "matte" ? "Flame"
        : pattern ? mattePatterns[pattern].label : layer === "matte" ? "matte" : "";
      const part = layer === "body" ? "Body" : layer === "core" ? "Core" : "";
      const duplicate = index != null && job.matteLayers?.filter((item) => item.pattern === pattern).length !== 1;
      return <span className="director-actions" key={fileId}>
        <a href={`/api/files/${fileId}/download`}>Download {[name, duplicate ? index + 1 : "", part, format].filter(Boolean).join(" ")}</a>
        {format === "MP4" && stripeSettings(index) && <button type="button" className="button button--quiet" aria-expanded={previewFile === fileId}
          onClick={() => setPreviewFile(previewFile === fileId ? null : fileId)}>
          {previewFile === fileId ? "Hide preview" : duplicate ? `Preview stripes ${index + 1}` : "Preview stripes"}
        </button>}
      </span>;
    })}</div>}
    {settings && <div className="director-matte-stripe-preview">
      <video controls playsInline preload="metadata" aria-label="Rendered piano key stripes" src={`/api/files/${previewFile}/preview`} />
      <MatteStripeAxis stripes={settings} />
    </div>}
  </>;
}

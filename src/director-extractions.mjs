import { clockAudioSource, clockEditRow, clockSceneTask, clockSceneTemplate, stageClockScene, validateClockOutputs } from "./clock-scenes.mjs";
import { clockExtraOutputs, clockOutputSize, clockSceneTiming, clockVideo } from "../video/src/session-remotion/clock-scene.mjs";
import { alignTimedWordsToDisplay } from "../video/src/word-timing.mjs";
import { captionCueText } from "../video/src/session-remotion/caption-markdown.mjs";
import { storyCaptionPresentation, storyMessagePresentation, storySpeechClock } from "../video/src/session-remotion/story-emphasis.mjs";
import { keyboardCaptionCues, matchingStoryKeyboard, resolveStoryAudioRanges, storyKeyboardEntries, storyKeyCues } from "./director-recorded-story.mjs";
import { isScrollingCreditsCaption, normalizeCreditsText } from "../video/src/session-remotion/credits-scroll.mjs";
import { exportCaptionStyles, isRecordedSpeechCaption, isTimedGuitarCaption, storyAgentRevealMs, storySpokenHighlights,
  supportsGuitarStringSettings } from "../video/src/session-remotion/story-caption-spec.mjs";
import { autoClipMentions, clipMentionWords, mentionCaption, validateStoryMentions } from "../video/src/session-remotion/story-mentions.mjs";
import { normalizeNarrationHighlight } from "../video/src/session-remotion/narration-settings.mjs";
import { normalizeExportResolution, sessionDimensions } from "../video/src/session-timeline.mjs";
import { clipMentionCaptions, mainStoryTimeline, nextStoryBeatCuts, storyCaptionTiming, storyChatOverlays, storySpeechWords } from "./director-story.mjs";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeGuitarStringSettings } from "../video/src/session-remotion/guitar-string-motion.mjs";
import { currentPersonId, runWithPerson } from "./person-context.mjs";
import { linkContentFile } from "./content-files.mjs";
import { directorMediaClocks } from "./director-video-sources.mjs";
import { automaticTapAlignment, validateDirectorStudio } from "./director-plan.mjs";
import { keyboardClock } from "./director-keyboard-clock.mjs";
import { filterKeyboardEvents } from "./director-keyboard-privacy.mjs";
import { validateTranscription } from "./director-tracks.mjs";
import { speechWordsInRange } from "./director-speech.mjs";
import { analysisTools, audioMeasurementDownload, audioMeasurementRows, saveAudioMeasurements,
  stageAudioMeasurements } from "./director-audio-metadata.mjs";
import { harmonyCoversMatte, matteEnvelope, matteMetrics, mattePatterns, matteResponses, matteStripeLabels, matteStripeLevels,
  maxMatteMappings, stripeResponses } from "./director-audio-matte.mjs";

import { currentChordMethod, harmonyDownload, harmonyFilename, harmonyFrame, harmonyRows, maxHarmonyMs, pianoBinCount, readHarmonyResult, saveHarmonyMetadata } from "./director-harmony.mjs";

import { downloadScreenOcr, readScreenOcr, saveScreenOcr, screenOcrFilename, screenOcrPage, searchScreenOcrPages } from "./director-screen-ocr.mjs";

const template = "director-extraction-v1";
const transcriptTemplate = "director-transcription-v1";
const syncTemplate = "director-keyboard-sync-v1";
const storyTemplate = "director-story-v1";
const shortTemplate = "director-speech-short-v1";
const iconSuffixes = { "image/svg+xml": "svg", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const captionFormat = "prores-4444-alpha";
const captionMime = "video/quicktime";
const maxCaptionBytes = 5 * 1024 ** 3 - 1024 ** 2;
const clipMime = { audio: "audio/wav", video: "video/mp4" };
const analysisTemplate = "director-audio-analysis-v1";
const harmonyTemplate = "director-harmony-v1";
const screenOcrTemplate = "director-screen-ocr-v1";
const jobKinds = { [clockSceneTemplate]: "clock scene render", [template]: "extraction", [transcriptTemplate]: "transcription", [syncTemplate]: "keyboard sync",
  [storyTemplate]: "story render", [shortTemplate]: "short render", [analysisTemplate]: "audio analysis", [harmonyTemplate]: "harmony analysis", [screenOcrTemplate]: "screen OCR" };
const templateFor = (type) => type === "clock" ? clockSceneTemplate : type === "story" ? storyTemplate : type === "ocr" ? screenOcrTemplate : type === "harmony" ? harmonyTemplate : type === "analysis" ? analysisTemplate : type === "short" ? shortTemplate
  : type === "sync" ? syncTemplate : type ? transcriptTemplate : template;
const typeFor = (jobTemplate) => jobTemplate === clockSceneTemplate ? "clock" : jobTemplate === storyTemplate ? "story" : jobTemplate === screenOcrTemplate ? "ocr" : jobTemplate === harmonyTemplate ? "harmony" : jobTemplate === analysisTemplate ? "analysis" : jobTemplate === shortTemplate ? "short"
  : jobTemplate === syncTemplate ? "sync" : jobTemplate === transcriptTemplate;
const rendererFor = (jobTemplate) => [shortTemplate, storyTemplate, clockSceneTemplate].includes(jobTemplate) ? "remotion" : "other";

function validateCropTitle(value, label) {
  if (value == null) return null;
  if (typeof value !== "string" || value.trim().length > 200) {
    throw inputError(`${label} title must be text up to 200 characters.`);
  }
  return value.trim() || null;
}

function vocabularyTerms(terms) {
  if (!Array.isArray(terms) || terms.length > 40 || terms.some((term) =>
    typeof term !== "string" || !term.trim() || term.length > 100 || /[\p{Cc}]/u.test(term))
    || terms.join(", ").length > 500) throw inputError("Use up to 40 preferred terms and 500 characters.");
  return [...new Set(terms.map((term) => term.trim()))];
}

function transcriptionVocabulary(terms, facts) {
  const result = vocabularyTerms(terms);
  let length = result.join(", ").length;
  for (const { text } of facts) {
    for (const entry of text.split(/[,\r\n]/u)) {
      if (result.length === 40) return result;
      const term = entry.trim();
      const nextLength = length + (result.length ? 2 : 0) + term.length;
      if (!term || term.length > 100 || /[\p{Cc}]/u.test(term) || result.includes(term) || nextLength > 500) continue;
      result.push(term);
      length = nextLength;
    }
  }
  return result;
}
const maxAudioBytes = 4 * 1024 ** 3;
const audioMimeTypes = ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a"];
const audioAnalysisStem = (filename) => filename.replace(/\.(?:mp4|mp3|m4a|wav)$/iu, "").slice(0, 160) || "recording";
const maxSourceBytes = 32 * 1024 ** 3;
const terminal = new Set(["complete", "error", "cancelled"]);
const activeRemote = new Set(["IN_QUEUE", "IN_PROGRESS"]);
const finishedRemote = new Set(["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"]);
const reportsGpuTiming = (jobTemplate) => jobTemplate === screenOcrTemplate || jobTemplate === transcriptTemplate;
const outputTypes = { face: "video/mp4", screen: "video/mp4", audio: "audio/wav", receipt: "application/json", transcript: "application/json" };
const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const runIdPattern = /^[a-z0-9_-]{1,160}$/iu;
const executionTimeoutMs = 60 * 60 * 1000;
const ttlMs = 24 * 60 * 60 * 1000;
function validatePlaybackWindow(startMs, endMs) {
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0
    || endMs <= startMs || endMs > ttlMs + 30_000 || endMs - startMs > 30_000) {
    throw inputError("Choose an audio playback window of up to 30 seconds.");
  }
}
const extractsAudio = (input) => input.extractAudio ?? (input.extractCrop !== false);

function inputError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function validateDirectorCrop(input) {
  const fields = ["x", "y", "width", "height", "sourceWidth", "sourceHeight"];
  const crop = Object.fromEntries(fields.map((field) => [field, input?.[field]]));
  if (!Object.values(crop).every(Number.isSafeInteger)) throw inputError("The crop needs whole source pixels.");
  const { x, y, width, height, sourceWidth, sourceHeight } = crop;
  if ([x, y, width, height].some((value) => value % 2) || x < 0 || y < 0 || width < 2 || height < 2
    || sourceWidth > 16384 || sourceHeight > 16384 || x + width > sourceWidth || y + height > sourceHeight) {
    throw inputError("Draw a crop inside the source frame with even coordinates and dimensions.");
  }
  return crop;
}

export function createRunpodExtractionClient({ apiKey, endpointId, fetchImpl = fetch }) {
  if (!apiKey || !/^[a-z0-9_-]{1,120}$/iu.test(endpointId ?? "")) {
    throw new Error("RunPod extraction requires an API key and endpoint ID.");
  }
  const base = `https://api.runpod.ai/v2/${endpointId}`;
  async function request(path, body) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: body ? "POST" : "GET", redirect: "error",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return await response.json();
    } catch {
      throw inputError("RunPod could not be reached. Check this job before starting another.", 502);
    }
    // Never forward an upstream body that may include the job's signed URLs.
    const error = inputError(`RunPod returned HTTP ${response.status}.`, response.status === 404 ? 404 : 502);
    error.rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
    throw error;
  }
  return {
    endpointId,
    async submit(input) {
      const result = await request("/run", { input, policy: { executionTimeout: executionTimeoutMs, ttl: ttlMs } });
      if (!runIdPattern.test(result?.id ?? "")) throw inputError("RunPod did not return a job ID.", 502);
      return result;
    },
    status(id) {
      if (!runIdPattern.test(id ?? "")) throw new Error("Invalid stored RunPod job ID.");
      return request(`/status/${encodeURIComponent(id)}`);
    },
  };
}

function data(row) {
  return JSON.parse(row.input_json);
}

function runpodActivity(result, prior) {
  const status = result?.status;
  if (!activeRemote.has(status) && !finishedRemote.has(status)) return prior;
  const validTime = (time) => Number.isSafeInteger(time) && time >= 0;
  return {
    ...prior,
    status,
    ...(status !== "IN_QUEUE" && validTime(result.delayTime) && { delayMs: result.delayTime }),
    ...(finishedRemote.has(status) && validTime(result.executionTime) && { executionMs: result.executionTime }),
  };
}

function publicSyncJob(row) {
  const input = data(row);
  const sync = input.keyboardSync ?? input;
  return {
    id: Number(row.video_job_id), status: row.status, sourceFileId: input.sourceFileId, sourceFilename: input.sourceFilename,
    createdAt: row.created_at_utc, error: row.error_text ?? sync.syncError ?? null, trackId: sync.trackId,
    trackRevision: sync.trackRevision, matches: sync.matches ?? null, sourceDurationMs: sync.sourceDurationMs ?? null, alignmentSaved: Boolean(sync.alignmentSaved),
  };
}

function validateSyncMatches(report, patterns, durationMs) {
  if (!report || !["first", "last", "checks"].every((edge) => {
    const matches = edge === "checks" ? report[edge] ?? [] : report[edge];
    return Array.isArray(matches) && matches.length <= 5 && matches.every((match) =>
      patterns[edge]?.some((pattern) => pattern.keyboardUs === match.keyboardUs)
      && Number.isSafeInteger(match.sourceUs) && match.sourceUs >= 0 && match.sourceUs <= durationMs * 1000
      && Number.isFinite(match.score) && match.score >= 0 && match.score <= 1);
  })) {
    throw new Error("The keyboard sync receipt did not match the job.");
  }
  return Object.fromEntries(["first", "last", "checks"].map((edge) => [edge, (report[edge] ?? []).map(
    ({ keyboardUs, sourceUs, score }) => ({ keyboardUs, sourceUs, score }),
  )]));
}

function publicJob(row, includeActivityRanges = true) {
  const input = data(row);
  const common = {
    id: Number(row.video_job_id), status: row.status, sourceFileId: input.sourceFileId,
    sourceFilename: input.sourceFilename, createdAt: row.created_at_utc, error: row.error_text ?? null,
  };
  const outputId = row.output_file_id == null ? null : Number(row.output_file_id);
  if (row.template === syncTemplate) return publicSyncJob(row);
  if (row.template === clockSceneTemplate) return { ...common, contentId: Number(row.content_id),
    revision: input.revision, framing: input.framing ?? "portrait", outputFileId: outputId, outputs: input.outputs ?? [], outputFiles: input.outputFiles ?? {} };
  if (row.template === storyTemplate) return { ...common, revision: input.revision, range: input.range ?? null, outputFileId: outputId,
    resolution: input.resolution ?? 1080, ...(row.status === "error" && input.providerJobId && { providerJobId: input.providerJobId }),
    coverFileId: input.coverFileId ?? null, musicFileId: input.sourceFileId ?? null };
  if (row.template === shortTemplate) return { ...common, startMs: input.startMs, endMs: input.endMs,
    orientation: input.orientation, resolution: input.resolution ?? 1080, trackId: input.trackId, trackRevision: input.trackRevision, outputFileId: outputId,
    ...(row.status === "error" && input.providerJobId && { providerJobId: input.providerJobId }),
    analysisJobId: input.analysisJobId ?? null, outputFormat: input.outputFormat ?? "mp4", captionStyle: input.captionStyle ?? "cartoonish",
    ...(input.matteMetric && { matteMetric: input.matteMetric }),
    ...(input.mattePattern && { mattePattern: input.mattePattern, matteMappings: input.matteMappings, matteOutputs: input.matteOutputs ?? [] }),
    ...(input.matteStripes && { matteStripes: input.matteStripes }),
    ...(input.matteLayers && { matteLayers: input.matteLayers, matteOutputs: input.matteOutputs ?? [] }),
    clipOutputs: input.clipOutputs ?? [], ...(input.creditsText && { creditsText: input.creditsText }),
    ...(input.highlightColor && { highlightColor: input.highlightColor }), ...(input.guitarString && { guitarString: input.guitarString }),
    ...(input.cast && { cast: input.cast, mentions: input.mentions }) };
  if (row.template === screenOcrTemplate) return { ...common, screenFileId: input.screenFileId, sourceOffsetMs: input.sourceOffsetMs,
    result: input.ocr ? { snapshots: input.ocr.snapshots, pages: input.ocr.pages } : null, runpod: input.runpod ?? null };
  if (row.template === harmonyTemplate) return { ...common, startMs: input.startMs, endMs: input.endMs,
    measurements: input.harmony ? { pitchClasses: input.harmony.pitchClasses, cqt: input.harmony.cqt,
      currentChordEstimates: input.harmony.chordMethod === currentChordMethod,
      chordSegments: input.harmony.chordSegments } : null };
  if (row.template === analysisTemplate) return { ...common, audioFileId: input.audioFileId ?? null,
    tools: input.tools ?? analysisTools,
    artifacts: input.analysis?.artifacts ?? null, storedAsMetadata: input.analysis?.storage === "metadata",
    audioStartMs: input.timing?.audioStartMs ?? null,
    sourceDurationMs: input.timing?.sourceDurationMs ?? null };
  if (row.template === transcriptTemplate) {
    return { ...common, transcriptFileId: outputId, trackId: input.trackId ?? null, wordCount: input.wordCount ?? null,
      runpod: input.runpod ?? null };
  }
  const summarize = (report) => includeActivityRanges ? report : { version: report.version, coverageMs: report.coverageMs };
  const sourceActivity = input.videoActivities?.source ?? input.videoActivity;
  const videoActivityFiles = [
    [input.sourceFileId, sourceActivity, input.videoActivities?.source ? null : input.crop],
    [outputId, input.videoActivities?.face, null],
    [input.screenFileId, input.videoActivities?.screen, null],
  ].flatMap(([sourceFileId, report, crop]) => sourceFileId && report ? [{ sourceFileId, crop, ...summarize(report) }] : []);
  return {
    ...common, crop: input.crop, faceFileId: outputId,
    screenCrop: input.screenCrop ?? null, screenFileId: input.screenFileId ?? null,
    cropTitle: input.cropTitle ?? null, screenCropTitle: input.screenCropTitle ?? null,
    audioFileId: input.audioFileId ?? null, timing: input.timing ?? null, trackId: input.trackId ?? null,
    audioNormalization: input.audioNormalization ?? null,
    transcriptionError: input.transcriptionError ?? null,
    detectActivity: Boolean(input.detectActivity), videoActivityError: input.videoActivityError ?? null,
    videoActivity: sourceActivity ? summarize(sourceActivity) : null, videoActivityFiles,
  };
}

function errorSummary(error, label = "extraction") {
  const fallback = `The remote ${label} failed.`;
  return /https?:\/\//iu.test(error?.message ?? "") ? fallback : String(error?.message || fallback).slice(0, 250);
}

function exportResolution(value) {
  try { return normalizeExportResolution(value); }
  catch (error) { throw inputError(error.message); }
}

function validateReceipt(report, input) {
  const { crop, requestId } = input;
  const validDuration = (value) => Number.isSafeInteger(value) && value > 0 && value <= ttlMs;
  const validArtifact = (file) => Number.isSafeInteger(file?.bytes) && file.bytes > 0 && file.bytes < 5 * 1024 ** 3
    && /^[a-f0-9]{64}$/u.test(file.sha256 ?? "");
  if (report?.version !== 1 || report.requestId !== requestId || !validDuration(report.sourceDurationMs)) {
    throw new Error("The extraction receipt did not match the submitted job.");
  }
  if (((input.extractCrop !== false || extractsAudio(input))
      && ![report.downloadMs, report.extractMs].every((value) => Number.isSafeInteger(value) && value >= 0))
    || (input.extractCrop !== false && (report.width !== crop.width || report.height !== crop.height
      || !Number.isSafeInteger(report.videoStartMs) || !validDuration(report.faceDurationMs) || !validArtifact(report.face)))
    || (input.screenCrop && report.screen && (report.screen.width !== input.screenCrop.width || report.screen.height !== input.screenCrop.height
      || !validDuration(report.screen.durationMs) || !validArtifact(report.screen)))
    || (extractsAudio(input) && (!Number.isSafeInteger(report.audioStartMs)
      || !validDuration(report.audioDurationMs) || !validArtifact(report.audio)))) {
    throw new Error("The extraction receipt did not match the submitted job.");
  }
  return report;
}

function validNormalization(report) {
  const { integratedLufs, gainDb, targetLufs } = report ?? {};
  return targetLufs === -16 && Number.isFinite(gainDb) && (integratedLufs === null ? gainDb === 0
    : Number.isFinite(integratedLufs) && integratedLufs > -70 && integratedLufs <= 12
      && Math.abs(gainDb - Math.min(18, targetLufs - integratedLufs)) <= 0.051);
}

function validateVideoActivity(report, durationMs) {
  const { version, coverageMs, stillRangesMs } = report ?? {};
  const validRange = (range) => Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger)
    && range[0] >= 0 && range[0] < range[1] && range[1] <= durationMs;
  if (version !== 1 || !validRange(coverageMs) || !Array.isArray(stillRangesMs)
    || stillRangesMs.length > Math.floor(ttlMs / 5000)
    || !stillRangesMs.every((range, index) => validRange(range) && range[1] - range[0] >= 5000
      && range[0] >= (index ? stillRangesMs[index - 1]?.[1] : coverageMs[0]) && range[1] <= coverageMs[1])) {
    throw new Error("The video activity report did not match the recording.");
  }
  return { version, coverageMs, stillRangesMs };
}

function validateTranscriptionReceipt(report, { requestId }) {
  if (report?.version !== 1 || report.requestId !== requestId
    || !Number.isSafeInteger(report.durationMs) || report.durationMs < 1 || report.durationMs > ttlMs
    || !Number.isSafeInteger(report.wordCount) || report.wordCount < 0
    || !Number.isSafeInteger(report.transcript?.bytes) || report.transcript.bytes < 1
    || report.transcript.bytes > 64 * 1024 ** 2 || !/^[a-f0-9]{64}$/u.test(report.transcript.sha256 ?? "")) {
    throw new Error("The transcription receipt did not match the submitted job.");
  }
  return report;
}

export class DirectorExtractions {
  constructor({ store, ledger, tracks, r2, runpod, runpodGpu, runpodForEndpoint, profileVocabulary = () => [], now = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.tracks = tracks;
    this.r2 = r2;
    this.runpod = runpod;
    this.runpodGpu = runpodGpu;
    this.runpodForEndpoint = runpodForEndpoint;
    this.profileVocabulary = profileVocabulary;
    this.now = now;
    this.refreshing = new Map();
    this.preparingClockScenes = new Set();
    this.clockStaging = Promise.resolve();
  }

  get database() { return this.store.requireReady(); }

  workerForSubmission(transcribe) {
    const worker = transcribe ? this.runpodGpu : this.runpod;
    if (!worker) {
      throw inputError(`Configure the RunPod ${transcribe ? "GPU" : "CPU"} endpoint and API key to start this job.`, 503);
    }
    return worker;
  }

  workerForStatus({ providerEndpointId }) {
    if (!providerEndpointId) return this.runpod;
    if (this.runpod?.endpointId === providerEndpointId) return this.runpod;
    if (this.runpodGpu?.endpointId === providerEndpointId) return this.runpodGpu;
    return this.runpodForEndpoint?.(providerEndpointId);
  }

  row(id, jobTemplate = template, lock = false) {
    const row = this.database.prepare(`
      SELECT * FROM video_jobs WHERE video_job_id = ? AND renderer = ? AND template = ?
      ${lock ? "FOR UPDATE" : ""}
    `).get(id, rendererFor(jobTemplate), jobTemplate);
    if (!row) throw inputError("Director job was not found.", 404);
    return row;
  }

  list(contentId = null, transcription = false, analysisSourceId = null) {
    const id = contentId === null ? null : Number(contentId);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) throw inputError("Invalid content ID.");
    if (transcription === "sync") return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND content_id = ?
        AND (template = ? OR (template = ? AND JSON_VALUE(input_json, '$.keyboardSync.trackId') IS NOT NULL))
      ORDER BY video_job_id DESC LIMIT 30
    `).all(id, syncTemplate, template).map(publicSyncJob);
    if (transcription === "analysis") {
      const recording = this.database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ?").get(id);
      const sourceId = analysisSourceId == null ? Number(recording?.primary_file_id) : Number(analysisSourceId);
      if (!sourceId && analysisSourceId == null) return [];
      if (analysisSourceId != null && (!Number.isSafeInteger(sourceId) || sourceId < 1
        || !this.analysisSourceLinked(id, sourceId, this.ledger.file(sourceId), recording))) {
        throw inputError("Choose an attached audio source or the main video.", 404);
      }
      const attached = this.database.prepare(`
        SELECT * FROM video_jobs WHERE template = ? AND content_id = ? AND status = 'complete'
        ORDER BY video_job_id DESC LIMIT 30
      `).all(analysisTemplate, id);
      const rows = [...this.audioAnalysisRows(sourceId), ...attached.filter((row) => analysisSourceId == null || data(row).sourceFileId === sourceId)];
      return [...new Map(rows.map((row) => [row.video_job_id, row])).values()]
        .sort((a, b) => Number(b.video_job_id) - Number(a.video_job_id))
        .filter((row) => row.status !== "complete" || this.analysisFiles(row)).map((row) => publicJob(row));
    }
    const jobTemplate = templateFor(transcription);
    return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = ? AND template = ?
      ${id === null ? "" : "AND content_id = ?"}
      ORDER BY video_job_id DESC LIMIT 30
    `).all(rendererFor(jobTemplate), jobTemplate, ...(id === null ? [] : [id])).map((row) => publicJob(row, false));
  }

  audioAnalysisRows(sourceFileId, analysisJobId = null) {
    return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ?
        AND CAST(JSON_VALUE(input_json, '$.sourceFileId') AS UNSIGNED) = ?
        AND (? IS NULL OR video_job_id = ?)
      ORDER BY status IN ('preparing', 'rendering') DESC, status = 'complete' DESC, video_job_id DESC LIMIT 30
    `).all(analysisTemplate, sourceFileId, analysisJobId, analysisJobId);
  }

  analysisSourceLinked(contentId, sourceFileId, source, item, lock = false) {
    if (!item || !source || source.purged_at_utc) return false;
    if (Number(item.primary_file_id) === sourceFileId) return true;
    return source.media_kind === "audio" && Boolean(this.database.prepare(`
      SELECT 1 FROM content_files_join WHERE content_id = ? AND file_id = ?
        AND file_role IN ('source_audio', 'extracted_audio')
      ${lock ? "FOR UPDATE" : ""}
    `).get(contentId, sourceFileId));
  }

  latestVideoActivityJobs(contentId) {
    return this.database.prepare(`
      WITH completed AS (
        SELECT video_job_id, output_file_id, input_json FROM video_jobs
        WHERE content_id = ? AND renderer = 'other' AND template = ? AND status = 'complete'
      )
      SELECT file_id, MAX(video_job_id) AS job_id FROM (
        SELECT CAST(JSON_VALUE(input_json, '$.sourceFileId') AS UNSIGNED) AS file_id, video_job_id FROM completed
        WHERE JSON_VALUE(input_json, '$.videoActivity.version') = 1 OR JSON_VALUE(input_json, '$.videoActivities.source.version') = 1
        UNION ALL
        SELECT output_file_id, video_job_id FROM completed WHERE JSON_VALUE(input_json, '$.videoActivities.face.version') = 1
        UNION ALL
        SELECT CAST(JSON_VALUE(input_json, '$.screenFileId') AS UNSIGNED), video_job_id FROM completed
        WHERE JSON_VALUE(input_json, '$.videoActivities.screen.version') = 1
      ) AS activity
      WHERE file_id IS NOT NULL GROUP BY file_id ORDER BY job_id DESC LIMIT 100
    `).all(Number(contentId), template).map((row) => ({ fileId: Number(row.file_id), id: Number(row.job_id) }));
  }

  sources(contentId) {
    const id = Number(contentId);
    if (!Number.isSafeInteger(id) || id < 1) return [];
    return this.database.prepare(`
      SELECT file.file_id, file.title, file.original_filename
      FROM content_items AS item JOIN files AS file ON (
        file.file_id = item.primary_file_id OR EXISTS (
          SELECT 1 FROM content_files_join AS link WHERE link.content_id = item.content_id AND link.file_id = file.file_id
        )
      )
      WHERE item.content_id = ? AND file.media_kind = 'video' AND file.mime_type = 'video/mp4' AND file.storage_provider = 'r2'
        AND file.storage_bucket = ? AND file.purged_at_utc IS NULL AND file.byte_size BETWEEN 1 AND ?
      ORDER BY file.file_id = item.primary_file_id DESC, file.file_id DESC LIMIT 100
    `).all(id, this.r2.bucket, maxSourceBytes).map((file) => ({
      fileId: Number(file.file_id), title: file.title, originalFilename: file.original_filename,
    }));
  }

  audioSources(contentId) {
    return this.database.prepare(`
      SELECT file.file_id, file.original_filename
      FROM files AS file
      WHERE file.media_kind = 'audio' AND file.mime_type IN (${audioMimeTypes.map(() => "?").join(", ")})
        AND file.storage_provider = 'r2' AND file.storage_bucket = ?
        AND file.purged_at_utc IS NULL AND file.byte_size BETWEEN 1 AND ?
      ORDER BY EXISTS (SELECT 1 FROM content_files_join AS link WHERE link.content_id = ?
        AND link.file_id = file.file_id AND link.file_role = 'extracted_audio') DESC, file.file_id DESC
      LIMIT 100
    `).all(...audioMimeTypes, this.r2.bucket, maxAudioBytes, contentId).map((file) => ({
      fileId: Number(file.file_id), originalFilename: file.original_filename,
    }));
  }

  pendingIds() {
    return this.database.prepare(`
      SELECT video_job_id, template FROM video_jobs
      WHERE (((renderer = 'other' AND template IN (?, ?, ?, ?, ?, ?)) OR (renderer = 'remotion' AND template IN (?, ?, ?)))
          AND status IN ('preparing', 'rendering'))
        OR (renderer = 'other' AND status = 'complete' AND (
          (template = ? AND JSON_VALUE(input_json, '$.audioStagingPending') IS NOT NULL)
          OR (template = ? AND JSON_VALUE(input_json, '$.harmonyStagingPending') IS NOT NULL)
          OR (template = ? AND JSON_VALUE(input_json, '$.ocrStagingPending') IS NOT NULL)))
      ORDER BY video_job_id
    `).all(template, transcriptTemplate, syncTemplate, analysisTemplate, harmonyTemplate, screenOcrTemplate, shortTemplate, storyTemplate, clockSceneTemplate, analysisTemplate, harmonyTemplate, screenOcrTemplate).map((row) => ({
      id: Number(row.video_job_id), transcription: typeFor(row.template),
    }));
  }

  recordEvent(id, type, name, status, payload, primaryFileId = null, jobTemplate = template, serviceName = "RunPod") {
    return this.ledger.append({
      type: `video.${jobKinds[jobTemplate].replaceAll(" ", "-")}.${type}`, name, status,
      actorType: type === "requested" ? "user" : "service",
      actorName: type === "requested" ? "web" : serviceName,
      channel: "web", subjectType: "video_job", subjectId: String(id),
      primaryFileId, payload,
    });
  }

  async create({ requestId, sourceFileId, contentId = null, crop: rawCrop, extractCrop = true, extractAudio = extractCrop,
    screenCrop: rawScreenCrop, cropTitle: rawCropTitle, screenCropTitle: rawScreenCropTitle, normalizeAudio = false, detectActivity = false,
    transcribe = false, vocabulary: rawVocabulary = [], keyboardTrackId = null, syncAudioFileId = null, autoAlignKeyboard = false } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || !Number.isSafeInteger(sourceFileId) || sourceFileId < 1
      || (contentId !== null && (!Number.isSafeInteger(contentId) || contentId < 1))) {
      throw inputError("A source file and extraction request ID are required.");
    }
    if (typeof transcribe !== "boolean" || (transcribe && contentId === null)) {
      throw inputError("Choose a Library video to extract a transcript.");
    }
    if (keyboardTrackId != null && (contentId == null || !Number.isSafeInteger(keyboardTrackId) || keyboardTrackId < 1)) {
      throw inputError("Choose an attached keyboard track to synchronize.");
    }
    if (![extractCrop, extractAudio, normalizeAudio, detectActivity].every((flag) => typeof flag === "boolean")
      || !(extractCrop || extractAudio || detectActivity) || ((normalizeAudio || transcribe) && !extractAudio)
      || (detectActivity && contentId === null)) {
      throw inputError("Choose a Library video and valid media operations.");
    }
    if (syncAudioFileId != null && (!keyboardTrackId || extractAudio)) {
      throw inputError("Choose separate audio only when matching taps without extracting a WAV.");
    }
    const crop = extractCrop || rawCrop != null ? validateDirectorCrop(rawCrop) : null;
    const screenCrop = rawScreenCrop == null ? null : validateDirectorCrop(rawScreenCrop);
    if (screenCrop && (!extractCrop || screenCrop.sourceWidth !== crop.sourceWidth || screenCrop.sourceHeight !== crop.sourceHeight)) {
      throw inputError("Draw both video crops on the same source frame.");
    }
    const cropTitle = validateCropTitle(rawCropTitle, "Crop 1");
    const screenCropTitle = validateCropTitle(rawScreenCropTitle, "Crop 2");
    if ((cropTitle && !extractCrop) || (screenCropTitle && !screenCrop)) {
      throw inputError("Choose a crop to save with each title.");
    }
    const vocabulary = transcribe ? transcriptionVocabulary(rawVocabulary, this.profileVocabulary()) : [];
    const find = () => this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.requestId')) = ?
      ORDER BY video_job_id DESC LIMIT 1
    `).get(template, requestId);
    const replay = (existing) => {
      const input = data(existing);
      if (input.sourceFileId !== sourceFileId || (existing.content_id == null ? null : Number(existing.content_id)) !== contentId
        || JSON.stringify(input.crop) !== JSON.stringify(crop) || Boolean(input.transcribe) !== transcribe
        || JSON.stringify(input.screenCrop ?? null) !== JSON.stringify(screenCrop)
        || (input.cropTitle ?? null) !== cropTitle || (input.screenCropTitle ?? null) !== screenCropTitle
        || (input.extractCrop !== false) !== extractCrop || Boolean(input.detectActivity) !== detectActivity
        || extractsAudio(input) !== extractAudio || Boolean(input.normalizeAudio) !== normalizeAudio
        || (input.keyboardSync?.trackId ?? null) !== keyboardTrackId
        || Boolean(input.keyboardSync?.autoAlignKeyboard) !== (keyboardTrackId != null && autoAlignKeyboard === true)
        || (input.keyboardSync?.audioFileId ?? null) !== syncAudioFileId
        || JSON.stringify(input.vocabulary ?? []) !== JSON.stringify(vocabulary)) {
        throw inputError("This extraction request ID belongs to another media pass.", 409);
      }
      return publicJob(existing);
    };
    const existing = find();
    if (existing) return replay(existing);
    const activityOnly = detectActivity && !extractCrop && !extractAudio && keyboardTrackId == null;
    const worker = this.workerForSubmission(transcribe);
    let keyboardSync = null;
    if (keyboardTrackId != null) {
      try {
        keyboardSync = { ...await this.syncPatterns(contentId, keyboardTrackId), autoAlignKeyboard: autoAlignKeyboard === true };
        if (keyboardSync.autoAlignKeyboard && !keyboardSync.patterns.marked) {
          delete keyboardSync.patterns;
          keyboardSync.syncError = "Automatic sync needs explicitly marked taps in the capture.";
        }
      } catch (error) {
        if (autoAlignKeyboard !== true || error.statusCode !== 400) throw error;
        const track = this.tracks.read(contentId, keyboardTrackId);
        if (track.kind !== "keyboard") throw error;
        keyboardSync = { trackId: track.id, trackRevision: track.revision, autoAlignKeyboard: true, syncError: error.message };
      }
    }
    const syncAudio = syncAudioFileId == null ? null : this.keyboardSyncAudio(contentId, sourceFileId, syncAudioFileId);
    const source = this.ledger.file(sourceFileId);
    if (!source || source.media_kind !== "video" || source.mime_type !== "video/mp4"
      || source.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket || source.purged_at_utc) {
      throw inputError("Choose an uploaded MP4 recording in R2.", 404);
    }
    const sourceBytes = Number(source.byte_size);
    if (!Number.isSafeInteger(sourceBytes) || sourceBytes < 1 || sourceBytes > maxSourceBytes) {
      throw inputError("Source is outside the supported recording size.", 413);
    }
    const remote = await this.r2.stat(source.storage_path);
    if (remote?.byte_size !== sourceBytes) throw inputError("R2 recording size disagrees with the file record.", 409);
    const prefix = `director/${currentPersonId()}/${requestId}`;
    const keys = { receipt: `${prefix}/result.json` };
    if (extractCrop) keys.face = `${prefix}/face.mp4`;
    if (screenCrop) keys.screen = `${prefix}/screen.mp4`;
    if (extractAudio) keys.audio = `${prefix}/audio.wav`;
    if (transcribe) keys.transcript = `${prefix}/transcript.json`;
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, syncAudioUrl, ...signed] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      syncAudio && this.r2.signDownload(syncAudio.file.storage_path, { expiresInSeconds }),
      ...Object.entries(keys).map(([name, key]) => this.r2.signUpload(key, { contentType: outputTypes[name], expiresInSeconds })),
    ]);
    const alreadyCreated = find();
    if (alreadyCreated) return replay(alreadyCreated);
    const perVideoActivity = detectActivity && extractCrop;
    const cropTitles = { ...(cropTitle && { cropTitle }), ...(screenCropTitle && { screenCropTitle }) };
    const input = { version: 1, requestId, sourceFileId, sourceFilename: source.original_filename || `recording-${sourceFileId}.mp4`,
      crop, extractCrop, extractAudio, normalizeAudio, detectActivity, keys, transcribe, vocabulary, providerEndpointId: worker.endpointId,
      ...(perVideoActivity && { perVideoActivity }),
      ...(screenCrop && { screenCrop }),
      ...cropTitles,
      ...(keyboardSync && { keyboardSync: { ...keyboardSync, audioFileId: syncAudio?.fileId ?? null } }), requestedAtMs: this.now() };
    const database = this.database;
    const now = new Date(this.now()).toISOString();
    let id;
    database.exec("START TRANSACTION");
    try {
      if (contentId !== null && !database.prepare(`
        SELECT content_id FROM content_items AS item WHERE content_id = ?
          AND medium = 'video'
          AND (primary_file_id = ? OR (? = 1 AND EXISTS (
            SELECT 1 FROM content_files_join AS link WHERE link.content_id = item.content_id AND link.file_id = ?
              AND link.file_role IN ('primary', 'recording', 'face_crop')
          )))
      `).get(contentId, sourceFileId, Number(activityOnly), sourceFileId)) {
        throw inputError("Select the master clock for extraction, or choose an attached video to scan for activity.", 409);
      }
      const row = database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(template, JSON.stringify(input), now, contentId);
      id = Number(row.video_job_id);
      const event = this.recordEvent(id, "requested", "Media pass requested", "queued",
        { sourceFileId, crop, ...(screenCrop && { screenCrop }), ...cropTitles, extractCrop, extractAudio, normalizeAudio, detectActivity, transcribe }, sourceFileId);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, {
      version: 1, task: transcribe ? "session.extract-and-transcribe" : "session.extract", requestId, sourceFileId, sourceBytes, sourceUrl, crop, vocabulary,
      extractCrop, extractAudio, normalizeAudio, detectActivity,
      ...(perVideoActivity && { perVideoActivity }),
      ...(screenCrop && { screenCrop }),
      ...(keyboardSync?.patterns && { syncPatterns: keyboardSync.patterns }),
      ...(syncAudio && { syncAudio: { fileId: syncAudio.fileId, url: syncAudioUrl, bytes: Number(syncAudio.file.byte_size), offsetMs: syncAudio.timing.audioStartMs } }),
      outputUrls: Object.fromEntries(Object.keys(keys).map((name, index) => [name, signed[index].url])),
    }, template, now, worker);
  }

  analysisFiles(row) {
    if (row?.status !== "complete") return null;
    const input = data(row);
    if (!input.analysis || !input.timing || !input.audioFileId) return null;
    const tools = analysisTools.filter((tool) => input.analysis.artifacts?.[tool]);
    if (!tools.length) return null;
    const artifactIds = input.analysis.storage === "metadata" ? {}
      : Object.fromEntries(tools.map((tool) => [tool, input.analysis.artifacts[tool].fileId]));
    const files = Object.fromEntries(Object.entries({ audio: input.audioFileId, ...artifactIds }).map(([role, id]) =>
      [role, id ? this.ledger.file(id) : null]));
    return Object.values(files).every((file) => file?.storage_provider === "r2" && file.storage_bucket === this.r2.bucket && !file.purged_at_utc)
      ? { id: Number(row.video_job_id), input, files } : null;
  }

  downloadAudioAnalysis(id, tool) {
    if (!analysisTools.includes(tool)) throw inputError("Unknown audio analyzer.", 404);
    const row = this.row(id, analysisTemplate);
    const input = data(row);
    if (row.status !== "complete" || input.analysis?.storage !== "metadata" || !input.analysis.artifacts?.[tool]) {
      throw inputError("Saved audio measurements are unavailable.", 404);
    }
    const { grid, artifacts } = input.analysis;
    return { filename: `${audioAnalysisStem(input.sourceFilename)}-${tool}-audio-analysis.json`,
      bytes: artifacts[tool].bytes, chunks: audioMeasurementDownload(this.database, id, tool, grid.frameCount) };
  }

  async compareAudioAnalysis(id, sourceMs) {
    if (!Number.isSafeInteger(sourceMs) || sourceMs < 0 || sourceMs > ttlMs) throw inputError("Choose a recording time to compare.");
    const saved = this.analysisFiles(this.row(id, analysisTemplate));
    if (!saved) throw inputError("The recording audio analysis is unavailable.", 404);
    const { audioStartMs, audioDurationMs } = saved.input.timing;
    if (sourceMs < audioStartMs || sourceMs >= audioStartMs + audioDurationMs) {
      throw inputError("The playhead is outside the analyzed audio.");
    }
    const { grid } = saved.input.analysis;
    const index = Math.max(0, Math.min(grid.frameCount - 1, Math.round((sourceMs - audioStartMs) / grid.hopMs) - 1));
    const measurements = await this.audioPlaybackRows(saved, index, index + 1);
    return { sourceMs: audioStartMs + (index + 1) * grid.hopMs,
      measurements: measurements.map(({ tool, columns, rows }) => ({ tool, columns, values: rows[0] })) };
  }

  async audioPlaybackWindow(id, startMs, endMs) {
    validatePlaybackWindow(startMs, endMs);
    const saved = this.analysisFiles(this.row(id, analysisTemplate));
    if (!saved) throw inputError("The recording audio analysis is unavailable.", 404);
    const { audioStartMs } = saved.input.timing;
    const { hopMs, frameCount } = saved.input.analysis.grid;
    const first = Math.max(0, Math.min(frameCount, Math.ceil((startMs - audioStartMs) / hopMs) - 1));
    const stop = Math.max(first, Math.min(frameCount, Math.floor((endMs - audioStartMs) / hopMs)));
    const measurements = await this.audioPlaybackRows(saved, first, stop);
    return { firstFrameMs: audioStartMs + (first + 1) * hopMs, hopMs, measurements };
  }

  async audioPlaybackRows(saved, first, stop, tools = analysisTools) {
    const { grid, artifacts } = saved.input.analysis;
    const read = async (key, start, end) => {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of await this.r2.open(key, { start, end })) {
        bytes += chunk.length;
        if (bytes > end - start + 1) throw inputError("Audio analysis returned an unexpected byte range.", 502);
        chunks.push(chunk);
      }
      if (bytes !== end - start + 1) throw inputError("Audio analysis was incomplete.", 502);
      return Buffer.concat(chunks).toString("utf8");
    };
    return Promise.all(tools.filter((tool) => artifacts[tool]).map(async (tool) => {
      if (saved.input.analysis.storage === "metadata") {
        return { tool, columns: artifacts[tool].columns,
          rows: audioMeasurementRows(this.database, saved.id, tool, artifacts[tool], first, stop) };
      }
      const { frameDataOffset } = artifacts[tool];
      const key = saved.files[tool].storage_path;
      const beginning = frameDataOffset + first * grid.rowBytes;
      const [header, body] = await Promise.all([read(key, 0, frameDataOffset - 1),
        stop > first ? read(key, beginning, frameDataOffset + stop * grid.rowBytes - 1) : ""]);
      const { columns } = JSON.parse(header.replace(/,"frames":\[\n$/u, "}"));
      const rows = Array.from({ length: stop - first }, (_, index) => {
        const offset = index * grid.rowBytes;
        return JSON.parse(body.slice(offset, offset + grid.rowBytes).replace(/^[ ,]+/u, ""));
      });
      if (!Array.isArray(columns) || !rows.every((values) => Array.isArray(values) && columns.length === values.length
        && values.every((value) => value === null || Number.isFinite(value)))) {
        throw inputError("Saved audio measurements could not be read.", 502);
      }
      return { tool, columns, rows };
    }));
  }

  async createAudioAnalysis({ requestId, contentId, sourceFileId, tools: selection = analysisTools } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId].every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError("Choose a Library recording to analyze.");
    }
    if (!Array.isArray(selection) || !selection.length || selection.length > analysisTools.length
      || new Set(selection).size !== selection.length || !selection.every((tool) => analysisTools.includes(tool))) {
      throw inputError("Choose one or more available audio analyzers.");
    }
    const requestedTools = analysisTools.filter((tool) => selection.includes(tool));
    const source = this.ledger.file(sourceFileId);
    const sourceBytes = Number(source?.byte_size);
    const audioOnly = source?.media_kind === "audio" && audioMimeTypes.includes(source.mime_type);
    if (!(audioOnly || source?.media_kind === "video" && source.mime_type === "video/mp4") || source.purged_at_utc
      || source.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket || !Number.isSafeInteger(sourceBytes)
      || sourceBytes < 1 || sourceBytes > maxSourceBytes) throw inputError("Choose an uploaded MP4, MP3, WAV, or M4A stored in R2.");
    const item = this.database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ?").get(contentId);
    if (!this.analysisSourceLinked(contentId, sourceFileId, source, item)) throw inputError("The selected source is no longer attached.", 409);
    const find = () => {
      const rows = this.audioAnalysisRows(sourceFileId);
      const replay = rows.find((row) => data(row).requestId === requestId);
      if (replay) {
        const previous = data(replay).requestedTools ?? analysisTools;
        if (previous.length !== requestedTools.length || !requestedTools.every((tool) => previous.includes(tool))) {
          throw inputError("This request ID was used for a different set of audio analyses.", 409);
        }
        return { existing: replay };
      }
      const saved = rows.flatMap((row) => {
        const report = this.analysisFiles(row);
        return report ? [{ row, ...report }] : [];
      });
      const tools = requestedTools.filter((tool) => !saved.some(({ input }) => input.analysis.artifacts[tool]));
      if (!tools.length) return { existing: saved.find(({ input }) =>
        requestedTools.some((tool) => input.analysis.artifacts[tool])).row };
      const active = rows.find((row) => !terminal.has(row.status));
      if (active) {
        if (tools.every((tool) => (data(active).tools ?? analysisTools).includes(tool))) return { existing: active };
        throw inputError("Wait for the current audio analysis to finish before running another selection.", 409);
      }
      return { tools, saved: saved[0] };
    };
    const { existing, tools, saved } = find();
    if (existing) return publicJob(existing);
    const worker = this.workerForSubmission(false);
    if ((await this.r2.stat(source.storage_path))?.byte_size !== sourceBytes) throw inputError("R2 recording size disagrees with the file record.", 409);
    const extracted = saved && validNormalization(saved.input.audioNormalization)
      ? { fileId: saved.input.audioFileId, file: saved.files.audio, timing: saved.input.timing,
        audioNormalization: saved.input.audioNormalization }
      : audioOnly ? null : this.keyboardSyncAudio(contentId, sourceFileId, undefined);
    const reusableAudio = extracted?.file.mime_type === "audio/wav" && validNormalization(extracted.audioNormalization)
      && Number.isSafeInteger(extracted.timing.audioDurationMs) && Number.isSafeInteger(extracted.timing.sourceDurationMs)
      && /^[a-f0-9]{64}$/u.test(extracted.file.sha256 ?? "") ? extracted : null;
    const prefix = `director/${currentPersonId()}/audio-analysis/${sourceFileId}/${requestId}`;
    const keys = { audio: `${prefix}/normalized.wav`, receipt: `${prefix}/staging/result.json`,
      ...Object.fromEntries(tools.map((tool) => [tool, `${prefix}/staging/${tool}.json`])) };
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, audioUrl, ...uploads] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      reusableAudio ? this.r2.signDownload(reusableAudio.file.storage_path, { expiresInSeconds }) : null,
      ...Object.entries(keys).map(([role, key]) => this.r2.signUpload(key, {
        contentType: role === "audio" ? "audio/wav" : "application/json", expiresInSeconds,
      })),
    ]);
    const audioSource = reusableAudio ? { fileId: reusableAudio.fileId, bytes: Number(reusableAudio.file.byte_size),
      sha256: reusableAudio.file.sha256, timing: reusableAudio.timing, normalization: reusableAudio.audioNormalization } : null;
    const input = { version: 1, requestId, sourceFileId, requestedTools, tools, sourceFilename: source.original_filename || `recording-${sourceFileId}`,
      ...(audioSource && { audioSource }),
      keys, providerEndpointId: worker.endpointId, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    const database = this.database;
    let id;
    database.exec("START TRANSACTION");
    try {
      const item = database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
      const lockedSource = database.prepare("SELECT file_id FROM files WHERE file_id = ? AND purged_at_utc IS NULL FOR UPDATE").get(sourceFileId);
      if (!lockedSource || !this.analysisSourceLinked(contentId, sourceFileId, source, item, true)) {
        throw inputError("The selected source is no longer attached.", 409);
      }
      const rechecked = find();
      if (rechecked.existing) {
        database.exec("COMMIT");
        return publicJob(rechecked.existing);
      }
      if (rechecked.tools.length !== tools.length || rechecked.saved?.id !== saved?.id) {
        throw inputError("Audio results changed while preparing this run. Reload Director and try again.", 409);
      }
      id = Number(database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(analysisTemplate, JSON.stringify(input), now, contentId).video_job_id);
      const event = this.recordEvent(id, "requested", "Recording audio analysis requested", "queued", { sourceFileId, tools }, sourceFileId, analysisTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, { version: 1, task: "session.analyze-audio", requestId, sourceFileId, sourceBytes, sourceUrl, tools,
      ...(audioSource && { audioSource: { ...audioSource, url: audioUrl } }),
      outputUrls: Object.fromEntries(Object.keys(keys).map((role, index) => [role, uploads[index].url])),
    }, analysisTemplate, now, worker);
  }

  screenOcrSources(contentId, screenFileId = null) {
    const item = this.database.prepare("SELECT primary_file_id, director_json FROM content_items WHERE content_id = ?").get(contentId);
    if (!item) return [];
    const recordingId = item.primary_file_id == null ? null : Number(item.primary_file_id);
    const { screenFiles, sourceOffsets } = directorMediaClocks(this.database, contentId, recordingId,
      item.director_json == null ? null : JSON.parse(item.director_json));
    return this.database.prepare(`
      SELECT file.file_id, file.title, file.original_filename, file.storage_path, file.byte_size, file.duration_ms, file.width, file.height
      FROM content_files_join AS link JOIN files AS file USING (file_id)
      WHERE link.content_id = ? AND link.file_role = 'face_crop'
        AND file.storage_provider = 'r2' AND file.storage_bucket = ? AND file.purged_at_utc IS NULL
        AND file.media_kind = 'video' AND file.mime_type = 'video/mp4' AND (? IS NULL OR file.file_id = ?)
      ORDER BY file.file_id DESC
    `).all(contentId, this.r2.bucket, screenFileId, screenFileId).flatMap((row) => {
      const fileId = Number(row.file_id);
      if (!screenFiles.has(fileId)) return [];
      const offset = sourceOffsets.get(fileId);
      const source = { screenFileId: fileId, sourceFileId: offset == null ? fileId : recordingId,
        sourceFilename: row.title || row.original_filename || `Screen video #${fileId}`, storagePath: row.storage_path,
        sourceBytes: Number(row.byte_size), durationMs: Number(row.duration_ms), width: Number(row.width), height: Number(row.height),
        sourceOffsetMs: offset ?? 0 };
      return source.sourceBytes > 0 && source.sourceBytes <= maxSourceBytes && source.durationMs > 0 && source.durationMs <= ttlMs
        && source.width > 0 && source.height > 0 && Math.max(source.width, source.height) <= 8192 ? [source] : [];
    });
  }

  async screenFocusFrames(contentId, clock) {
    const item = this.database.prepare("SELECT primary_file_id, director_json FROM content_items WHERE content_id = ?").get(contentId);
    const alignment = item?.director_json && JSON.parse(item.director_json).studio?.keyboard;
    if (!alignment || alignment.recordingFileId !== clock.sourceFileId || Number(item.primary_file_id) !== clock.sourceFileId) return [];
    let events;
    try {
      const track = this.tracks.read(contentId, alignment.trackId);
      if (track.kind !== "keyboard" || (alignment.trackRevision != null
        && alignment.trackRevision !== (track.timingRevision ?? track.revision))) return [];
      events = filterKeyboardEvents(await this.tracks.keyboardWorkingEvents(track), track.data.privacy);
    } catch (error) {
      if (error.statusCode === 404) return [];
      throw error;
    }
    const { at } = keyboardClock(alignment);
    const frames = [];
    let hasPreviousWindow = false;
    for (const { type, elapsedUs } of events) {
      if (type === "privacy_boundary") hasPreviousWindow = false;
      if (type !== "window_initial" && type !== "window_change" && type !== "window_focus_change") continue;
      if (hasPreviousWindow && type !== "window_initial") {
        // Allow for display and capture latency. The worker takes a sampled frame at or before this point.
        const localMs = Math.floor(at(elapsedUs) / 1000) - clock.sourceOffsetMs - 125;
        if (localMs >= 0 && localMs < clock.durationMs && localMs >= (frames.at(-1) ?? -500) + 500) frames.push(localMs);
      }
      hasPreviousWindow = true;
    }
    return frames.length <= 2000 ? frames : Array.from({ length: 2000 },
      (_, index) => frames[Math.floor(index * (frames.length - 1) / 1999)]);
  }

  async createScreenOcr({ requestId, contentId, screenFileId, refresh = false } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, screenFileId].every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError("Choose a screen video for OCR.");
    }
    const source = this.screenOcrSources(contentId, screenFileId)[0];
    if (!source) throw inputError("Choose an attached screen video with a known duration and frame size.", 409);
    const { storagePath, sourceBytes, ...clock } = source;
    const focusFrames = await this.screenFocusFrames(contentId, clock);
    const focusKey = focusFrames.length ? createHash("sha256").update(JSON.stringify(focusFrames)).digest("hex") : "";
    const find = () => {
      const row = this.database.prepare(`
        SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ? AND content_id = ?
          AND (JSON_VALUE(input_json, '$.requestId') = ? OR (JSON_VALUE(input_json, '$.screenFileId') = ?
            AND status IN ('preparing', 'rendering', 'complete')))
        ORDER BY JSON_VALUE(input_json, '$.requestId') = ? DESC, status IN ('preparing', 'rendering') DESC, video_job_id DESC LIMIT 1
      `).get(screenOcrTemplate, contentId, requestId, screenFileId, requestId);
      if (!row || refresh !== true || row.status !== "complete") return row;
      const previous = data(row);
      return previous.requestId === requestId || (previous.focusKey ?? "") === focusKey ? row : null;
    };
    const replay = (row) => {
      if (data(row).screenFileId !== screenFileId) throw inputError("This OCR request belongs to another screen crop.", 409);
      return publicJob(row);
    };
    const previous = find();
    if (previous) return replay(previous);
    if (!this.runpodGpu) throw inputError("Configure the RunPod GPU endpoint to recognize screen text.", 503);
    const worker = this.runpodGpu;
    const prefix = `director/${currentPersonId()}/screen-ocr/${requestId}`;
    const keys = { ocr: `${prefix}/screen-text.jsonl`, receipt: `${prefix}/result.json` };
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, ocr, receipt] = await Promise.all([
      this.r2.signDownload(storagePath, { expiresInSeconds }),
      this.r2.signUpload(keys.ocr, { contentType: "application/x-ndjson", expiresInSeconds }),
      this.r2.signUpload(keys.receipt, { contentType: "application/json", expiresInSeconds }),
    ]);
    const input = { version: 1, requestId, ...clock, focusKey, keys, providerEndpointId: worker.endpointId, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    const database = this.database;
    let id;
    database.exec("START TRANSACTION");
    try {
      const item = database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
      if (!item || !this.screenOcrSources(contentId, screenFileId).length) {
        throw inputError("The screen video changed.", 409);
      }
      const existing = find();
      if (existing) {
        const job = replay(existing);
        database.exec("COMMIT");
        return job;
      }
      const job = database.prepare(`INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id`)
        .get(screenOcrTemplate, JSON.stringify(input), now, contentId);
      id = Number(job.video_job_id);
      const event = this.recordEvent(id, "requested", "Screen OCR requested", "queued",
        { sourceFileId: clock.sourceFileId, screenFileId }, screenFileId, screenOcrTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, { version: 1, task: "session.screen-ocr", requestId, ...clock, sourceBytes,
      ...(focusFrames.length && { focusFrames }),
      sourceUrl, outputUrls: { ocr: ocr.url, receipt: receipt.url } }, screenOcrTemplate, now, worker);
  }

  savedScreenOcr(id) {
    const row = this.row(id, screenOcrTemplate);
    const input = data(row);
    if (row.status !== "complete" || !input.ocr) throw inputError("Saved screen OCR is unavailable.", 404);
    return input;
  }

  downloadScreenOcr(id) {
    const input = this.savedScreenOcr(id);
    return { filename: screenOcrFilename(input), bytes: input.ocr.bytes,
      chunks: downloadScreenOcr(this.database, id, input.ocr.pages) };
  }

  screenOcrPage(id, page) {
    return screenOcrPage(this.database, id, page, this.savedScreenOcr(id).ocr.pages);
  }

  searchScreenOcrPages(id, query) {
    return searchScreenOcrPages(this.database, id, this.savedScreenOcr(id).ocr.pages, query);
  }

  screenAlignmentEvidence(contentId, files, durationMs) {
    const evidence = [];
    const find = this.database.prepare(`
      SELECT job.input_json, job.video_job_id, track.track_id, track.revision
      FROM video_jobs AS job JOIN content_metadata_tracks AS track
        ON track.analysis_job_id = job.video_job_id AND track.analysis_first_frame = 0 AND track.analysis_tool = 'screen_ocr'
      WHERE job.content_id = ? AND job.template = ? AND job.status = 'complete' AND track.file_id = ?
      ORDER BY job.video_job_id DESC LIMIT 1
    `);
    for (const file of files) {
      if (!file.screenCrop || file.sourceOffsetMs == null) continue;
      const row = find.get(contentId, screenOcrTemplate, file.fileId);
      if (!row) continue;
      const input = data(row);
      const adjustmentMs = file.sourceOffsetMs - input.sourceOffsetMs;
      for (let page = 0; page < input.ocr.pages && evidence.length < 15_000; page += 1) {
        for (const snapshot of screenOcrPage(this.database, Number(row.video_job_id), page, input.ocr.pages).snapshots) {
          const sourceMs = snapshot.sourceMs + adjustmentMs;
          if (sourceMs < 0 || sourceMs > durationMs || !snapshot.lines.length) continue;
          evidence.push({ trackId: Number(row.track_id), trackRevision: Number(row.revision), kind: "screen", screenOffsetMs: file.sourceOffsetMs,
            sourceUs: sourceMs * 1000, text: snapshot.lines.map(({ text }) => text).join(" ").slice(0, 1500) });
          if (evidence.length >= 15_000) break;
        }
      }
    }
    return evidence;
  }

  async createHarmony({ requestId, contentId, sourceFileId, startMs, endMs, tuningCents = null } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId].every((id) => Number.isSafeInteger(id) && id > 0)
      || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs > ttlMs
      || endMs - startMs < 1000 || endMs - startMs > maxHarmonyMs) {
      throw inputError("Choose a music range of 1 second to 8 minutes.");
    }
    if (tuningCents !== null && (!Number.isInteger(tuningCents) || Math.abs(tuningCents) > 100)) {
      throw inputError("Choose automatic tuning or a whole-cent offset from -100 to 100.");
    }
    const tuningSignature = tuningCents === null ? "auto" : String(tuningCents);
    const source = this.ledger.file(sourceFileId);
    const audioOnly = source?.media_kind === "audio" && audioMimeTypes.includes(source.mime_type);
    if (!(audioOnly || source?.media_kind === "video" && source.mime_type === "video/mp4")
      || source.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket || source.purged_at_utc) {
      throw inputError("Choose an uploaded MP4, MP3, WAV, or M4A stored in R2.", 404);
    }
    const item = this.database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ?").get(contentId);
    if (!this.analysisSourceLinked(contentId, sourceFileId, source, item)) throw inputError("The selected source is no longer attached.", 409);
    if (source.duration_ms != null && endMs > Number(source.duration_ms)) {
      throw inputError("Choose a range within the recording.");
    }
    const find = () => this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ? AND content_id = ?
        AND (JSON_VALUE(input_json, '$.requestId') = ? OR (
          JSON_VALUE(input_json, '$.sourceFileId') = ? AND (status IN ('preparing', 'rendering')
            OR (status = 'complete' AND JSON_VALUE(input_json, '$.startMs') = ? AND JSON_VALUE(input_json, '$.endMs') = ?
              AND JSON_VALUE(input_json, '$.tuningSignature') = ? AND JSON_VALUE(input_json, '$.harmony.chordMethod') = ?
              AND JSON_VALUE(input_json, '$.harmony.cqt.binCount') = ?))))
      ORDER BY JSON_VALUE(input_json, '$.requestId') = ? DESC, video_job_id DESC LIMIT 1
    `).get(harmonyTemplate, contentId, requestId, sourceFileId, startMs, endMs, tuningSignature, currentChordMethod, pianoBinCount, requestId);
    const replay = (row) => {
      const saved = data(row);
      if (saved.sourceFileId !== sourceFileId || saved.startMs !== startMs || saved.endMs !== endMs || saved.tuningSignature !== tuningSignature) {
        throw inputError("A harmony analysis is already active or this request ID was used for another range.", 409);
      }
      return publicJob(row);
    };
    const previous = find();
    if (previous) return replay(previous);
    const worker = this.workerForSubmission(false);
    const prefix = `director/${currentPersonId()}/harmony/${requestId}`;
    const keys = { harmony: `${prefix}/harmony.json`, receipt: `${prefix}/result.json` };
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, harmony, receipt] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      this.r2.signUpload(keys.harmony, { contentType: "application/json", expiresInSeconds }),
      this.r2.signUpload(keys.receipt, { contentType: "application/json", expiresInSeconds }),
    ]);
    const input = { version: 1, requestId, sourceFileId, startMs, endMs, tuningCents, tuningSignature, chordMethod: currentChordMethod,
      noteBinCount: pianoBinCount, keys,
      sourceFilename: source.original_filename || `recording-${sourceFileId}`, providerEndpointId: worker.endpointId, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    const database = this.database;
    let id;
    database.exec("START TRANSACTION");
    try {
      const item = database.prepare(`SELECT primary_file_id, parent_content_id, director_json FROM content_items
        WHERE content_id = ? FOR UPDATE`).get(contentId);
      const currentFile = database.prepare("SELECT file_id FROM files WHERE file_id = ? AND purged_at_utc IS NULL FOR UPDATE").get(sourceFileId);
      if (!currentFile || !this.analysisSourceLinked(contentId, sourceFileId, source, item, true)) {
        throw inputError("The selected source is no longer attached.", 409);
      }
      const range = audioOnly || item.parent_content_id == null ? null : JSON.parse(item.director_json ?? "null")?.source;
      if (range && (startMs < range.startMs || endMs > range.endMs)) throw inputError("Choose a range within this clip.");
      const existing = find();
      if (existing) {
        const job = replay(existing);
        database.exec("COMMIT");
        return job;
      }
      const job = database.prepare(`INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id`)
        .get(harmonyTemplate, JSON.stringify(input), now, contentId);
      id = Number(job.video_job_id);
      const event = this.recordEvent(id, "requested", "Music harmony analysis requested", "queued",
        { sourceFileId, startMs, endMs }, sourceFileId, harmonyTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, { version: 1, task: "session.analyze-harmony", requestId, sourceFileId,
      startMs, endMs, tuningCents, sourceUrl, ...(audioOnly && { sourceMimeType: source.mime_type }),
      outputUrls: { harmony: harmony.url, receipt: receipt.url } }, harmonyTemplate, now, worker);
  }

  savedHarmony(id) {
    const row = this.row(id, harmonyTemplate);
    const input = data(row);
    if (row.status !== "complete" || !input.harmony) throw inputError("Saved harmony measurements are unavailable.", 404);
    return input;
  }

  downloadHarmony(id) {
    const input = this.savedHarmony(id);
    return { filename: harmonyFilename(input), bytes: input.harmony.bytes,
      chunks: harmonyDownload(this.database, id, input.harmony.frameCount) };
  }

  compareHarmony(id, sourceMs) {
    return harmonyFrame(this.database, id, this.savedHarmony(id), sourceMs);
  }

  harmonyPlaybackWindow(id, startMs, endMs) {
    validatePlaybackWindow(startMs, endMs);
    const input = this.savedHarmony(id);
    return harmonyRows(this.database, id, input, startMs, endMs);
  }

  captionClipSources(contentId, sourceFileId, outputFileIds, startMs, endMs, plan) {
    if (!outputFileIds.length) return [];
    const linked = new Set(this.database.prepare("SELECT file_id FROM content_files_join WHERE content_id = ?")
      .all(contentId).map(({ file_id }) => Number(file_id)));
    const { sourceOffsets } = directorMediaClocks(this.database, contentId, sourceFileId, plan);
    return outputFileIds.map((fileId) => {
      const file = linked.has(fileId) ? this.ledger.file(fileId) : null;
      if (!file || !Object.hasOwn(clipMime, file.media_kind) || file.purged_at_utc
        || file.storage_provider !== "r2" || file.storage_bucket !== this.r2.bucket) {
        throw inputError("Choose attached video and audio files stored in R2.");
      }
      const sourceFilename = file.original_filename || `${file.media_kind}-${fileId}`;
      const offsetMs = sourceOffsets.get(fileId);
      if (offsetMs == null) throw inputError(`Align ${sourceFilename} to the recording before exporting it.`);
      if (startMs < offsetMs || (file.duration_ms != null && endMs > offsetMs + Number(file.duration_ms) + 34)) {
        throw inputError(`${sourceFilename} does not cover the selected timeline range.`);
      }
      return { sourceFileId: fileId, kind: file.media_kind, sourceFilename, localStartMs: startMs - offsetMs, storagePath: file.storage_path };
    });
  }

  prepareCaptionAnalysis(sourceFileId, analysisJobId, startMs, endMs) {
    const prepared = this.analysisFiles(this.audioAnalysisRows(sourceFileId, analysisJobId)[0]);
    if (!prepared) throw inputError("Complete audio analysis for this recording before rendering a short.", 409);
    const { audioStartMs, audioDurationMs } = prepared.input.timing;
    const { grid, artifacts, storage } = prepared.input.analysis;
    const reports = new Map(Object.keys(artifacts).map((tool) => [tool, prepared]));
    if (reports.size < analysisTools.length && storage === "metadata") {
      for (const row of this.audioAnalysisRows(sourceFileId)) {
        const saved = this.analysisFiles(row);
        if (!saved || saved.input.audioFileId !== prepared.input.audioFileId || saved.input.analysis.storage !== storage
          || saved.input.timing.audioStartMs !== audioStartMs || saved.input.timing.audioDurationMs !== audioDurationMs
          || Object.keys(grid).some((key) => saved.input.analysis.grid[key] !== grid[key])) continue;
        for (const tool of analysisTools) {
          if (!reports.has(tool) && saved.input.analysis.artifacts[tool]) reports.set(tool, saved);
        }
      }
    }
    if (analysisTools.some((tool) => !reports.has(tool))) {
      throw inputError("Save all four audio measurements before rendering a short.", 409);
    }
    if (endMs <= audioStartMs || startMs >= audioStartMs + audioDurationMs) throw inputError("Choose a range with analyzed audio.");
    return { prepared, reports };
  }

  async captionVoice({ prepared, reports }, startMs, endMs, expiresInSeconds) {
    const { audioStartMs } = prepared.input.timing;
    const { grid, artifacts, storage } = prepared.input.analysis;
    const [sourceUrl, ...metrics] = await Promise.all([
      this.r2.signDownload(prepared.files.audio.storage_path, { expiresInSeconds }),
      ...(storage === "metadata" ? []
        : analysisTools.map((tool) => this.r2.signDownload(prepared.files[tool].storage_path, { expiresInSeconds }))),
    ]);
    const first = Math.max(0, Math.floor((startMs - audioStartMs) / grid.hopMs) - 1);
    const stop = Math.min(grid.frameCount, Math.ceil((endMs - audioStartMs) / grid.hopMs) + 1);
    const renderMetrics = storage === "metadata" ? {
      firstFrame: first,
      measurements: Object.fromEntries(analysisTools.map((tool) => {
        const saved = reports.get(tool);
        return [tool, audioMeasurementRows(this.database, saved.id, tool, saved.input.analysis.artifacts[tool], first, stop)];
      })),
    } : {
      artifacts: Object.fromEntries(analysisTools.map((tool, index) => [tool, {
        url: metrics[index], frameDataOffset: artifacts[tool].frameDataOffset,
      }])),
    };
    return { voice: { sourceUrl, offsetMs: audioStartMs }, analysis: { ...grid, audioStartMs, ...renderMetrics } };
  }

  async createAudioMatte({ contentId, sourceFileId, analysisJobId, requestId, matteMetric, matteFormat = "luma", startMs, endMs,
    mattePattern, matteMappings, matteStripes, matteLayers, orientation = "landscape", resolution: requestedResolution } = {}) {
    const resolution = exportResolution(requestedResolution);
    const layers = matteLayers === undefined ? null : this.normalizeMatteLayers(matteLayers);
    const legacy = !layers && mattePattern === undefined && matteMappings === undefined;
    const stripes = !layers && mattePattern === "stripes" ? this.normalizeMatteStripes(matteStripes) : null;
    const selectedMappings = layers ? layers.flatMap((layer) => layer.mappings ?? []) : stripes ? [] : this.normalizeMatteMappings(
      legacy ? [{ metric: matteMetric, analysisJobId, control: "opacity", response: "smooth", amount: 100 }] : matteMappings,
      legacy ? "whole" : mattePattern, legacy,
    );
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId].every((id) => Number.isSafeInteger(id) && id > 0)
      || !["luma", "alpha"].includes(matteFormat) || !["portrait", "landscape"].includes(orientation)
      || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs > ttlMs
      || endMs - startMs < 1000 || endMs - startMs > 480_000) {
      throw inputError("Choose an audio metric and a matte range of 1 second to 8 minutes.");
    }
    const source = this.ledger.file(sourceFileId);
    const database = this.database;
    const item = () => database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ?").get(contentId);
    if (source?.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket
      || !this.analysisSourceLinked(contentId, sourceFileId, source, item())) {
      throw inputError("Choose an attached audio file or the main video.", 404);
    }
    const options = { requestId, sourceFileId, matteFormat, startMs, endMs, orientation, resolution,
      ...(layers ? {} : legacy ? { analysisJobId, matteMetric } : { mattePattern }) };
    const replay = () => {
      const row = this.activeShortJob(contentId, requestId);
      if (!row) return null;
      const previous = data(row);
      if (Object.entries(options).some(([key, value]) => value !== previous[key])
        || (layers ? JSON.stringify(previous.matteLayers) !== JSON.stringify(layers)
          : previous.matteLayers || (!legacy && JSON.stringify(previous.matteMappings) !== JSON.stringify(selectedMappings)))
        || (stripes && JSON.stringify(previous.matteStripes) !== JSON.stringify(stripes))) {
        throw inputError("Another export is active or this request ID was already used.", 409);
      }
      return publicJob(row);
    };
    const existing = replay();
    if (existing) return existing;
    if (matteFormat !== "luma") throw inputError("New audio mattes export as grayscale MP4.");
    const worker = this.workerForSubmission(false);
    const stripeSignal = stripes && this.matteStripeSignal(sourceFileId, source.duration_ms, startMs, endMs, stripes);
    const windows = new Map();
    const signals = new Map(await Promise.all(selectedMappings.map(async (mapping) => {
      const { metric, analysisJobId, control, response, amount } = mapping;
      const tool = matteMetrics[metric].tool;
      const key = `${analysisJobId}:${tool}`;
      if (!windows.has(key)) {
        const window = tool === "harmony" ? selectedMappings.filter((item) =>
          item.analysisJobId === analysisJobId && matteMetrics[item.metric].tool === tool)
          .flatMap((item) => matteMetrics[item.metric].columns) : null;
        windows.set(key, window
          ? this.matteHarmonyWindow(sourceFileId, analysisJobId, [...new Set(window)], source.duration_ms, startMs, endMs)
          : this.matteMeasurementWindow(sourceFileId, analysisJobId, tool, source.duration_ms, startMs, endMs));
      }
      const { columns, rows, ...timing } = await windows.get(key);
      const alpha = matteEnvelope(metric, columns, rows, timing.hopMs, response);
      if (!alpha) throw inputError("The saved analysis does not include this matte metric.", 409);
      return [mapping, { control, amount, ...timing, alpha }];
    })));
    const prefix = `director/${currentPersonId()}/${contentId}/shorts/${requestId}`;
    const keys = { video: `${prefix}/matte.mp4`, receipt: `${prefix}/result.json`,
      ...(!layers && mattePattern === "flame" && { core: `${prefix}/core.mp4` }) };
    const expiresInSeconds = 36 * 60 * 60;
    const mimeType = "video/mp4";
    const layerJobs = layers?.map(({ pattern, mappings, stripes }, index) => {
      const video = index === 0 ? keys.video : `${prefix}/matte-${index + 1}.mp4`;
      const core = pattern === "flame" ? `${prefix}/matte-${index + 1}-core.mp4` : null;
      return { mattePattern: pattern, keys: { video, ...(core && { core }) },
        ...(stripes ? { stripeSignal: this.matteStripeSignal(sourceFileId, source.duration_ms, startMs, endMs, stripes) }
          : { signals: mappings.map((mapping) => signals.get(mapping)) }) };
    });
    const [sourceUrl, video, receipt, core, renderedLayers] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      !layers && this.r2.signUpload(keys.video, { contentType: mimeType, expiresInSeconds }),
      this.r2.signUpload(keys.receipt, { contentType: "application/json", expiresInSeconds }),
      keys.core && this.r2.signUpload(keys.core, { contentType: mimeType, expiresInSeconds }),
      layerJobs && Promise.all(layerJobs.map(async ({ keys, ...job }) => ({
        ...job, outputUrls: Object.fromEntries(await Promise.all(Object.entries(keys).map(async ([name, key]) =>
          [name, (await this.r2.signUpload(key, { contentType: mimeType, expiresInSeconds })).url]))),
      }))),
    ]);
    const layerPayload = renderedLayers ? Buffer.from(JSON.stringify(renderedLayers)) : null;
    // Leave room for request metadata under the RunPod /run payload limit.
    if (layerPayload?.length >= 9_000_000) keys.matteManifest = `${prefix}/matte-input.json`;
    const input = { ...options, ...(layers ? { matteLayers: layers } : !legacy && { matteMappings: selectedMappings }),
      ...(stripes && { matteStripes: stripes }),
      ...(layerJobs && { matteLayerKeys: layerJobs.map((job) => job.keys) }),
      version: 1, keys, outputFormat: "mp4",
      sourceFilename: source.original_filename || `recording-${sourceFileId}`, providerEndpointId: worker.endpointId, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    let id;
    database.exec("START TRANSACTION");
    try {
      const locked = database.prepare("SELECT primary_file_id, parent_content_id, director_json FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
      const file = database.prepare("SELECT file_id FROM files WHERE file_id = ? AND purged_at_utc IS NULL FOR UPDATE").get(sourceFileId);
      if (!file || !this.analysisSourceLinked(contentId, sourceFileId, source, locked, true)) {
        throw inputError("The selected source is no longer attached.", 409);
      }
      const range = source.media_kind !== "video" || locked.parent_content_id == null ? null : JSON.parse(locked.director_json ?? "null")?.source;
      if (range && (startMs < range.startMs || endMs > range.endMs)) throw inputError("Choose a range within this clip.");
      const previous = replay();
      if (previous) {
        database.exec("COMMIT");
        return previous;
      }
      id = Number(database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('remotion', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(shortTemplate, JSON.stringify(input), now, contentId).video_job_id);
      const event = this.recordEvent(id, "requested", "Audio matte export requested", "queued",
        { ...options, ...(layers && { patterns: layers.map((layer) => layer.pattern) }) }, sourceFileId, shortTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    const { control: _control, amount: _amount, ...legacySignal } = signals.get(selectedMappings[0]) ?? {};
    let stagedLayers;
    if (keys.matteManifest) {
      try {
        await this.r2.putBuffer(keys.matteManifest, layerPayload, "application/json");
        stagedLayers = { bytes: layerPayload.length, sha256: createHash("sha256").update(layerPayload).digest("hex"),
          url: await this.r2.signDownload(keys.matteManifest, { expiresInSeconds }) };
      } catch {
        const failed = this.fail(id, "Could not stage the matte measurements.", shortTemplate);
        await this.removeMatteManifest(id, keys.matteManifest);
        return failed;
      }
    }
    const job = await this.submit(id, input, { ...options, version: 1, task: "session.render-audio-matte", sourceUrl,
      ...(stagedLayers ? { stagedMatteLayers: stagedLayers } : layers ? { matteLayers: renderedLayers }
        : stripes ? { stripeSignal } : legacy ? legacySignal : { signals: [...signals.values()] }),
      outputUrls: { receipt: receipt.url, ...(video && { video: video.url }), ...(core && { core: core.url }) } }, shortTemplate, now, worker);
    if (keys.matteManifest && terminal.has(job.status)) await this.removeMatteManifest(id, keys.matteManifest);
    return job;
  }

  async removeMatteManifest(id, key) {
    try {
      await this.r2.remove(key);
      this.database.prepare(`UPDATE video_jobs SET input_json = JSON_REMOVE(input_json, '$.keys.matteManifest')
        WHERE video_job_id = ? AND template = ? AND status IN ('complete', 'error', 'cancelled')`).run(id, shortTemplate);
    } catch {
      // A later status read can retry cleanup.
    }
  }

  normalizeMatteMappings(mappings, pattern, legacy = false) {
    const controls = Object.hasOwn(mattePatterns, pattern) ? mattePatterns[pattern].controls : [];
    if (!Array.isArray(mappings) || mappings.length < 1 || mappings.length > maxMatteMappings
      || !mappings.every((item) => item && Object.hasOwn(matteMetrics, item.metric) && controls.includes(item.control)
        && (!legacy || ["volume", "bass", "midrange", "treble", "onset"].includes(item.metric))
        && Number.isSafeInteger(item.analysisJobId) && item.analysisJobId > 0 && Object.hasOwn(matteResponses, item.response)
        && Number.isInteger(item.amount) && item.amount >= 1 && item.amount <= 100)) {
      throw inputError("Choose a saved metric, control, response, and amount for each matte mapping.");
    }
    return mappings.map(({ metric, analysisJobId, control, response, amount }) => ({ metric, analysisJobId, control, response, amount }));
  }

  normalizeMatteLayers(layers) {
    if (!Array.isArray(layers) || !layers.length || layers.length > maxMatteMappings
      || layers.some((layer) => !layer || !Object.hasOwn(mattePatterns, layer.pattern))) {
      throw inputError("Choose a pattern for each matte mapping.");
    }
    const normalized = layers.map(({ pattern, mappings, stripes }) => pattern === "stripes"
      ? { pattern, stripes: this.normalizeMatteStripes(stripes) }
      : { pattern, mappings: this.normalizeMatteMappings(mappings, pattern) });
    if (normalized.reduce((count, layer) => count + (layer.mappings?.length ?? 1), 0) > maxMatteMappings) {
      throw inputError(`Use up to ${maxMatteMappings} matte mappings.`);
    }
    return normalized;
  }

  normalizeMatteStripes(input) {
    const { source, analysisJobId, response, lowMidi, highMidi, blackDb, whiteDb } = input ?? {};
    if (!["cqt", "pitch-class"].includes(source) || !Number.isSafeInteger(analysisJobId) || analysisJobId < 1
      || !Object.hasOwn(stripeResponses, response)) {
      throw inputError("Choose a saved harmony analysis, stripe source, and response.");
    }
    if (source === "pitch-class") return { source, analysisJobId, response };
    if (![lowMidi, highMidi].every(Number.isInteger) || lowMidi < 21 || highMidi > 108 || lowMidi > highMidi
      || ![blackDb, whiteDb].every(Number.isInteger) || blackDb < -96 || whiteDb > 0 || blackDb >= whiteDb) {
      throw inputError("Choose a piano note range and increasing black and white levels from −96 to 0 dB.");
    }
    return { source, analysisJobId, response, lowMidi, highMidi, blackDb, whiteDb };
  }

  matteStripeSignal(sourceFileId, durationMs, startMs, endMs, stripes) {
    const { analysisJobId, source, lowMidi } = stripes;
    const columns = matteStripeLabels(stripes).map((_, index) => source === "cqt" ? `note-${lowMidi + index}` : `chroma-${index}`);
    const { rows, columns: _columns, ...timing } = this.matteHarmonyWindow(
      sourceFileId, analysisJobId, columns, durationMs, startMs, endMs, 1024,
    );
    if (!harmonyCoversMatte(timing.audioStartMs, timing.audioEndMs, startMs, endMs, Number(durationMs) || endMs)) {
      throw inputError("Choose an export range fully covered by the selected harmony analysis.");
    }
    // The worker holds the last measured stripe values through this brief tail.
    return { ...timing, audioEndMs: Math.max(timing.audioEndMs, endMs),
      stripeCount: columns.length, levels: Buffer.from(matteStripeLevels(rows, timing.hopMs, stripes)).toString("base64") };
  }

  async matteMeasurementWindow(sourceFileId, analysisJobId, tool, durationMs, startMs, endMs) {
    const saved = this.analysisFiles(this.audioAnalysisRows(sourceFileId, analysisJobId)[0]);
    if (!saved?.input.analysis.artifacts[tool]) throw inputError("Run CPU analysis for the selected metric before exporting.", 409);
    const { audioStartMs, audioDurationMs, sourceDurationMs } = saved.input.timing;
    const audioEndMs = audioStartMs + audioDurationMs;
    if (endMs > (Number(durationMs) || sourceDurationMs) || endMs <= audioStartMs || startMs >= audioEndMs) {
      throw inputError("Choose a range within the source that contains analyzed audio.");
    }
    const { hopMs, frameCount } = saved.input.analysis.grid;
    const first = Math.min(frameCount - 1, Math.max(0, Math.floor((startMs - audioStartMs) / hopMs) - 1));
    const stop = Math.min(frameCount, Math.ceil((endMs - audioStartMs) / hopMs) + 1);
    const [window] = await this.audioPlaybackRows(saved, first, Math.max(first + 1, stop), [tool]);
    return { ...window, firstFrameMs: audioStartMs + (first + 1) * hopMs, hopMs, audioStartMs, audioEndMs };
  }

  matteHarmonyWindow(sourceFileId, jobId, columns, durationMs, startMs, endMs, lookbackMs = 24) {
    const input = this.savedHarmony(jobId);
    if (input.sourceFileId !== sourceFileId || (Number(durationMs) > 0 && endMs > Number(durationMs))
      || startMs >= input.endMs || endMs <= input.startMs) {
      throw inputError("Choose a range covered by harmony analysis for this source.");
    }
    const { firstMidi, binCount } = input.harmony.cqt;
    if (binCount !== pianoBinCount && columns.some((column) => column.startsWith("note-"))) {
      throw inputError("Refresh harmony for 88 keys before mapping a piano band.", 409);
    }
    const indexers = columns.map((column) => {
      if (column.startsWith("note-")) {
        const index = Number(column.slice(5)) - firstMidi;
        return (frame) => frame[3][index];
      }
      if (column.startsWith("chroma-")) {
        const index = Number(column.slice(7));
        return (frame) => frame[2][index];
      }
      return (frame) => frame[1];
    });
    const { rows, hopMs } = harmonyRows(this.database, jobId, input, Math.max(0, startMs - lookbackMs), endMs + 24);
    if (!rows.length) throw inputError("The selected range has no saved harmony frames.", 409);
    return { columns, rows: rows.map((frame) => indexers.map((get) => get(frame))),
      firstFrameMs: rows[0][0], hopMs, audioStartMs: input.startMs, audioEndMs: input.endMs };
  }

  activeShortJob(contentId, requestId) {
    return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'remotion' AND template = ? AND content_id = ?
        AND (JSON_VALUE(input_json, '$.requestId') = ? OR status IN ('preparing', 'rendering'))
      ORDER BY JSON_VALUE(input_json, '$.requestId') = ? DESC, video_job_id DESC LIMIT 1
    `).get(shortTemplate, contentId, requestId, requestId);
  }

  async createShort({ requestId, contentId, sourceFileId, trackId, trackRevision, analysisJobId, startMs, endMs, orientation,
    resolution: requestedResolution, captionStyle = "cartoonish", outputFileIds = [], guitarString, highlightColor, creditsText,
    mentions: mentionEdits } = {}, story) {
    const resolution = exportResolution(requestedResolution);
    if (typeof captionStyle !== "string" || !Object.hasOwn(exportCaptionStyles, captionStyle)) throw inputError("Choose a supported caption style.");
    const untimed = isScrollingCreditsCaption(captionStyle);
    const typing = captionStyle === "rgb-typing";
    const characterMentions = captionStyle === mentionCaption;
    const usesAnalysis = !untimed && !typing && !characterMentions;
    const usesNarrationColor = captionStyle === "narration-2" || characterMentions;
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId].every((id) => Number.isSafeInteger(id) && id > 0)
      || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs > ttlMs
      || endMs - startMs < 1000 || endMs - startMs > 480_000 || !["portrait", "landscape"].includes(orientation)) {
      throw inputError("Choose a caption duration from 1 second to 8 minutes.");
    }
    if (untimed) {
      try { creditsText = normalizeCreditsText(creditsText); }
      catch (error) { throw inputError(error.message); }
    } else if (!(usesAnalysis ? [trackId, trackRevision, analysisJobId] : [trackId, trackRevision])
      .every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError(typing ? "Choose an aligned keyboard capture."
        : characterMentions ? "Choose a timed speech track." : "Choose a timed speech track and saved audio analysis.");
    }
    if (mentionEdits !== undefined && !characterMentions) throw inputError("Character links apply to Narration 3.");
    if (highlightColor !== undefined && !usesNarrationColor) throw inputError("The highlight color applies to Narration 2 and 3.");
    let narrationColor;
    if (usesNarrationColor) {
      try { narrationColor = normalizeNarrationHighlight(highlightColor); }
      catch (error) { throw inputError(error.message); }
    }
    let guitarStringSettings;
    if (guitarString !== undefined) {
      if (!supportsGuitarStringSettings(captionStyle)) throw inputError("Guitar string size and spacing apply to v2 and v3.");
      try {
        guitarStringSettings = normalizeGuitarStringSettings(guitarString);
      } catch (error) {
        throw inputError(error.message);
      }
    }
    if (!Array.isArray(outputFileIds) || outputFileIds.length > 200 || new Set(outputFileIds).size !== outputFileIds.length
      || !outputFileIds.every((id) => Number.isSafeInteger(id) && id > 0)) throw inputError("Choose valid audio and video outputs.");
    const options = { requestId, sourceFileId, startMs, endMs, orientation, resolution, captionStyle,
      ...(untimed ? { creditsText } : { trackId, trackRevision, ...(usesAnalysis && { analysisJobId }) }),
      ...(narrationColor && { highlightColor: narrationColor }) };
    const find = () => this.activeShortJob(contentId, requestId);
    const replay = (row) => {
      const previous = { captionStyle: "cartoonish", resolution: 1080, ...data(row) };
      if (previous.matteMetric || previous.mattePattern || previous.matteLayers || Object.entries(options).some(([field, value]) => previous[field] !== value)
        || (characterMentions && JSON.stringify(previous.mentionEdits) !== JSON.stringify(mentionEdits))
        || JSON.stringify(previous.outputFileIds ?? []) !== JSON.stringify(outputFileIds)
        || previous.guitarString?.fontSizePercent !== guitarStringSettings?.fontSizePercent
        || previous.guitarString?.spacing !== guitarStringSettings?.spacing) {
        throw inputError("Another short render is active or this request ID was already used.", 409);
      }
      return publicJob(row);
    };
    const existing = find();
    if (existing) return replay(existing);
    const worker = this.workerForSubmission(false);
    const source = this.ledger.file(sourceFileId);
    if (!source || source.media_kind !== "video" || source.mime_type !== "video/mp4" || source.purged_at_utc
      || source.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket) {
      throw inputError("Choose an uploaded MP4 recording in R2.", 404);
    }
    if ((!untimed || outputFileIds.length) && source.duration_ms != null && endMs > Number(source.duration_ms)) throw inputError("The short must end within the recording.");
    const database = this.database;
    const initial = typing || outputFileIds.length ? database.prepare("SELECT primary_file_id, parent_content_id, director_json FROM content_items WHERE content_id = ?")
      .get(contentId) : null;
    const plan = JSON.parse(initial?.director_json ?? "null");
    const preparedAnalysis = usesAnalysis ? this.prepareCaptionAnalysis(sourceFileId, analysisJobId, startMs, endMs) : null;
    let alignment;
    let typingCues;
    let captions;
    let mentions;
    let cast;
    let mentionVoice;
    if (typing) {
      const track = this.tracks.read(contentId, trackId);
      alignment = matchingStoryKeyboard(track, plan?.studio, sourceFileId);
      if (track.kind !== "keyboard" || track.revision !== trackRevision || !alignment || Number(initial?.primary_file_id) !== sourceFileId) {
        throw inputError("Choose a current keyboard capture aligned to this recording.", 409);
      }
      const entries = await storyKeyboardEntries(this.tracks, track, { includeReplay: true });
      typingCues = keyboardCaptionCues(entries, keyboardClock(alignment), startMs, endMs);
      if (!typingCues.some(({ text, key }) => text.trim() || key)) throw inputError("No typing was found in this range.");
      if (typingCues.length > 8000 || Buffer.byteLength(JSON.stringify(typingCues)) > 1024 ** 2) {
        throw inputError("The selected typing exceeds the render limit. Choose a shorter range.");
      }
    } else if (characterMentions) {
      const track = this.tracks.read(contentId, trackId);
      captions = clipMentionCaptions(track, options);
      const trackAudio = track.fileId && this.ledger.file(track.fileId);
      mentionVoice = trackAudio?.media_kind === "audio" && !trackAudio.purged_at_utc
        && trackAudio.storage_provider === "r2" && trackAudio.storage_bucket === this.r2.bucket
        ? { fileId: track.fileId, path: trackAudio.storage_path, offsetMs: track.data.recording.audioStartMs }
        : { fileId: sourceFileId, path: source.storage_path, offsetMs: 0 };
      const registry = story.entries("characters").filter(({ archived }) => !archived);
      const byId = new Map(registry.map((entry) => [entry.id, entry]));
      const message = clipMentionWords(captions).pieces.join("");
      try {
        mentions = mentionEdits === undefined ? autoClipMentions(message, registry.filter(({ system }) => !system))
          : validateStoryMentions(message, mentionEdits);
      } catch (error) { throw inputError(error.message); }
      cast = [...new Set(mentions.map(({ characterId }) => characterId))].map((characterId) => {
        const entry = byId.get(characterId);
        if (!entry) throw inputError("A linked character was archived or removed. Reload the cast and review the links.", 409);
        const { id, name, iconFileId, quoteIcon, revision } = entry;
        return { id, name, iconFileId: quoteIcon ? null : iconFileId, revision };
      });
    } else if (preparedAnalysis) {
      const track = this.tracks.read(contentId, trackId);
      if (track.kind !== "speech" || track.data.recording?.fileId !== sourceFileId || track.revision !== trackRevision) {
        throw inputError("Choose a current speech transcript aligned to this recording.", 409);
      }
      captions = speechWordsInRange(track.data, startMs, endMs);
      if (!captions.length) throw inputError("No timed speech was found in this range.");
      if (captions.length > 8000 || captions.some(({ text }) => text.length > 200)) throw inputError("The selected captions exceed the short render limit.");
    }
    const prefix = `director/${currentPersonId()}/${contentId}/shorts/${requestId}`;
    const keys = { video: `${prefix}/captions.mov`, receipt: `${prefix}/result.json` };
    const expiresInSeconds = 36 * 60 * 60;
    const clips = this.captionClipSources(contentId, sourceFileId, outputFileIds, startMs, endMs, plan);
    const clipRequests = clips.map(({ storagePath, ...clip }) => ({
      ...clip, key: `${prefix}/clip-${clip.sourceFileId}.${clip.kind === "audio" ? "wav" : "mp4"}`,
    }));
    const icons = new Map((cast ?? []).filter(({ iconFileId }) => iconFileId != null)
      .map(({ iconFileId }) => [iconFileId, story.icon(iconFileId)]));
    if ([...icons.values()].reduce((size, icon) => size + Number(icon.byte_size), 0) > 128 * 1024 ** 2) {
      throw inputError("Clip cast icons exceed 128 MiB. Choose smaller images or a shorter clip.");
    }
    const iconName = (id) => `icon-${id}.${iconSuffixes[icons.get(id).mime_type]}`;
    const [video, receipt, signedClips, audio, assets] = await Promise.all([
      this.r2.signUpload(keys.video, { contentType: captionMime, expiresInSeconds }),
      this.r2.signUpload(keys.receipt, { contentType: "application/json", expiresInSeconds }),
      Promise.all(clipRequests.map(async ({ sourceFileId: fileId, kind, localStartMs, key }, index) => {
        const [sourceUrl, output] = await Promise.all([
          this.r2.signDownload(clips[index].storagePath, { expiresInSeconds }),
          this.r2.signUpload(key, { contentType: clipMime[kind], expiresInSeconds }),
        ]);
        return { sourceFileId: fileId, kind, localStartMs, sourceUrl, outputUrl: output.url };
      })),
      mentionVoice ? this.r2.signDownload(mentionVoice.path, { expiresInSeconds })
        .then((sourceUrl) => ({ voice: { sourceUrl, offsetMs: mentionVoice.offsetMs } }))
        : preparedAnalysis && this.captionVoice(preparedAnalysis, startMs, endMs, expiresInSeconds),
      Promise.all([...icons].map(async ([id, icon]) => ({
        file: iconName(id), bytes: Number(icon.byte_size),
        url: await this.r2.signDownload(icon.storage_path, { expiresInSeconds }),
      }))),
    ]);
    const input = { ...options, version: 1, outputFormat: captionFormat, captionDimensions: sessionDimensions(orientation, resolution),
      ...(guitarStringSettings && { guitarString: guitarStringSettings }),
      ...(preparedAnalysis && { voiceFileId: preparedAnalysis.prepared.input.audioFileId, captions }),
      ...(mentionVoice && { voiceFileId: mentionVoice.fileId, captions, mentions, cast, mentionEdits }),
      outputFileIds, clipRequests,
      sourceFilename: source.original_filename || `recording-${sourceFileId}.mp4`,
      keys, providerEndpointId: worker.endpointId, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    let id;
    database.exec("START TRANSACTION");
    try {
      const locked = database.prepare("SELECT primary_file_id, parent_content_id, director_json FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
      if (Number(locked?.primary_file_id) !== sourceFileId) throw inputError("The current recording changed.", 409);
      if (typing) {
        const track = this.tracks.read(contentId, trackId, { lock: true });
        const lockedAlignment = matchingStoryKeyboard(track, JSON.parse(locked.director_json ?? "null")?.studio, sourceFileId);
        if (track.revision !== trackRevision || JSON.stringify(lockedAlignment) !== JSON.stringify(alignment)) {
          throw inputError("The keyboard capture or its alignment changed. Reload Director and try again.", 409);
        }
      }
      if (characterMentions && this.tracks.read(contentId, trackId, { lock: true }).revision !== trackRevision) {
        throw inputError("The speech transcript changed. Reload Director and review the clip cast.", 409);
      }
      if (clips.length && JSON.stringify(clips) !== JSON.stringify(this.captionClipSources(
        contentId, sourceFileId, outputFileIds, startMs, endMs, JSON.parse(locked.director_json ?? "null"),
      ))) throw inputError("An output source changed. Reload Director and try again.", 409);
      if ((!untimed || clips.length) && locked.parent_content_id != null) {
        const range = JSON.parse(locked.director_json ?? "null")?.source;
        if (range && (startMs < range.startMs || endMs > range.endMs)) throw inputError("Choose a range within this clip.");
      }
      if (preparedAnalysis) {
        const lockedAnalysis = this.row(analysisJobId, analysisTemplate, true);
        if (data(lockedAnalysis).analysis.storage !== preparedAnalysis.prepared.input.analysis.storage) {
          throw inputError("Audio measurements moved to metadata. Try rendering again.", 409);
        }
      }
      const replayed = find();
      if (replayed) {
        const job = replay(replayed);
        database.exec("COMMIT");
        return job;
      }
      const row = database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('remotion', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(shortTemplate, JSON.stringify(input), now, contentId);
      id = Number(row.video_job_id);
      const event = this.recordEvent(id, "requested", "Caption render requested", "queued",
        { sourceFileId, trackId, trackRevision, ...(usesAnalysis && { analysisJobId }), startMs, endMs, orientation, resolution, captionStyle,
          outputFileIds, ...(narrationColor && { highlightColor: narrationColor }) }, sourceFileId, shortTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, { version: 1, task: "session.render-caption-outputs", requestId,
      startMs, endMs, orientation, resolution, captionStyle, ...(untimed ? { creditsText } : typing ? { typingCues } : { captions }),
      outputUrls: { video: video.url, receipt: receipt.url },
      ...(guitarStringSettings && { guitarString: guitarStringSettings }),
      ...(narrationColor && { highlightColor: narrationColor }),
      ...(characterMentions && { mentions, assets, cast: cast.map(({ id, name, iconFileId }) => ({
        id, name, ...(iconFileId != null && { icon: iconName(iconFileId) }),
      })) }),
      ...audio, clips: signedClips,
    }, shortTemplate, now, worker);
  }

  async transcribe({ requestId, contentId, sourceFileId, vocabulary: rawVocabulary = [] } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId].every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError("A Library media item, audio file, and transcription request ID are required.");
    }
    const database = this.database;
    const vocabulary = transcriptionVocabulary(rawVocabulary, this.profileVocabulary());
    const findJob = () => database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ? AND content_id = ?
        AND (JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.requestId')) = ? OR status IN ('preparing', 'rendering'))
      ORDER BY JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.requestId')) = ? DESC, video_job_id DESC LIMIT 1
    `).get(transcriptTemplate, contentId, requestId, requestId);
    const replay = (row) => {
      const previous = data(row);
      if (previous.sourceFileId !== sourceFileId || JSON.stringify(previous.vocabulary ?? []) !== JSON.stringify(vocabulary)) {
        throw inputError("An existing transcription uses different audio or preferred spellings.", 409);
      }
      return publicJob(row);
    };
    const existing = findJob();
    if (existing) return replay(existing);
    const worker = this.workerForSubmission(true);
    const source = this.ledger.file(sourceFileId);
    const sourceBytes = Number(source?.byte_size);
    if (!source || source.media_kind !== "audio" || !audioMimeTypes.includes(source.mime_type)
      || source.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket || source.purged_at_utc
      || !Number.isSafeInteger(sourceBytes) || sourceBytes < 1 || sourceBytes > maxAudioBytes) {
      throw inputError("Choose a WAV, MP3, or M4A audio file stored in R2.", 404);
    }
    const extraction = database.prepare(`
      SELECT input_json FROM video_jobs WHERE renderer = 'other' AND template IN (?, ?) AND status = 'complete'
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.audioFileId')) AS UNSIGNED) = ?
      ORDER BY content_id = ? DESC, video_job_id DESC LIMIT 1
    `).get(template, analysisTemplate, sourceFileId, contentId);
    const extracted = extraction ? data(extraction) : null;
    const recording = Number.isSafeInteger(extracted?.timing?.audioStartMs)
      ? { fileId: extracted.sourceFileId, audioStartMs: extracted.timing.audioStartMs } : null;
    if ((await this.r2.stat(source.storage_path))?.byte_size !== sourceBytes) {
      throw inputError("R2 audio size disagrees with the file record.", 409);
    }
    const prefix = `director/${currentPersonId()}/${contentId}/transcriptions/${requestId}`;
    const keys = { transcript: `${prefix}/transcript.json`, receipt: `${prefix}/result.json` };
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, transcript, receipt] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      this.r2.signUpload(keys.transcript, { contentType: "application/json", expiresInSeconds }),
      this.r2.signUpload(keys.receipt, { contentType: "application/json", expiresInSeconds }),
    ]);
    const input = { version: 1, requestId, sourceFileId, sourceFilename: source.original_filename || "audio", recording,
      keys, vocabulary, providerEndpointId: worker.endpointId, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    let id;
    database.exec("START TRANSACTION");
    try {
      if (!database.prepare(`
        SELECT content_id FROM content_items WHERE content_id = ?
          AND medium IN ('video', 'audio') FOR UPDATE
      `).get(contentId)) throw inputError("Library video or audio item was not found.", 404);
      const concurrent = findJob();
      if (concurrent) {
        const job = replay(concurrent);
        database.exec("COMMIT");
        return job;
      }
      this.tracks.attachAudio(contentId, sourceFileId);
      id = Number(database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(transcriptTemplate, JSON.stringify(input), now, contentId).video_job_id);
      const event = this.recordEvent(id, "requested", "Audio transcription requested", "queued",
        { sourceFileId }, sourceFileId, transcriptTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, {
      version: 1, task: "session.transcribe", requestId, sourceBytes, sourceUrl, sourceFileId, recording, vocabulary,
      outputUrls: { transcript: transcript.url, receipt: receipt.url },
    }, transcriptTemplate, now, worker);
  }

  async syncPatterns(contentId, trackId) {
    const track = this.tracks.read(contentId, trackId);
    if (track.kind !== "keyboard") throw inputError("Choose a keyboard capture.");
    const patterns = await this.tracks.keyboardSyncPatterns(track);
    if (!patterns.first.length || (!patterns.marked && !patterns.last.length)) {
      throw inputError(patterns.marked
        ? "The keyboard capture has no usable marked Space taps."
        : "Could not find repeated tap patterns near both capture ends.");
    }
    return { trackId, trackRevision: track.revision, patterns };
  }

  keyboardSyncAudio(contentId, sourceFileId, audioFileId) {
    if (audioFileId === null) return null;
    if (audioFileId !== undefined && (!Number.isSafeInteger(audioFileId) || audioFileId < 1)) {
      throw inputError("Choose an audio source.");
    }
    const rows = this.database.prepare(`
      SELECT job.input_json FROM video_jobs AS job WHERE job.template IN (?, ?) AND job.status = 'complete'
        AND job.content_id = ? AND JSON_VALUE(job.input_json, '$.sourceFileId') = ?
        AND (? IS NULL OR JSON_VALUE(job.input_json, '$.audioFileId') = ?)
        AND EXISTS (SELECT 1 FROM content_files_join AS link WHERE link.content_id = job.content_id
          AND link.file_id = JSON_VALUE(job.input_json, '$.audioFileId'))
      ORDER BY job.video_job_id DESC
    `).all(template, analysisTemplate, contentId, sourceFileId, audioFileId ?? null, audioFileId ?? null);
    for (const row of rows) {
      const { audioFileId: fileId, timing, audioNormalization } = data(row);
      if (!Number.isSafeInteger(timing?.audioStartMs)) continue;
      const file = this.ledger.file(fileId);
      const bytes = Number(file?.byte_size);
      if (file?.media_kind === "audio" && file.storage_provider === "r2" && file.storage_bucket === this.r2.bucket
        && !file.purged_at_utc && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= maxSourceBytes) {
        return { fileId, file, timing, audioNormalization };
      }
    }
    if (audioFileId !== undefined) throw inputError("Choose audio aligned to the current main source video.", 409);
    return null;
  }

  async sync({ requestId, contentId, sourceFileId, trackId, audioFileId, autoAlignKeyboard = false } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId, trackId].every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError("Choose a recording and keyboard track.");
    }
    const worker = this.workerForSubmission(false);
    const content = this.database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ?").get(contentId);
    if (Number(content?.primary_file_id) !== sourceFileId) throw inputError("Select the current recording.", 409);
    const { patterns, trackRevision } = await this.syncPatterns(contentId, trackId);
    if (autoAlignKeyboard === true && !patterns.marked) throw inputError("Automatic sync needs explicitly marked taps in the capture.");
    const audio = this.keyboardSyncAudio(contentId, sourceFileId, audioFileId);
    const audioOffsetMs = audio?.timing.audioStartMs ?? null;
    const source = audio?.file ?? this.ledger.file(sourceFileId);
    const sourceBytes = Number(source?.byte_size);
    if (source?.storage_provider !== "r2" || source.storage_bucket !== this.r2.bucket || source.purged_at_utc
      || !Number.isSafeInteger(sourceBytes) || sourceBytes < 1 || sourceBytes > maxSourceBytes) {
      throw inputError("The recording or its extracted audio must be available in R2.");
    }
    const key = `director/${currentPersonId()}/${contentId}/keyboard-sync/${requestId}.json`;
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, receipt] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      this.r2.signUpload(key, { contentType: "application/json", expiresInSeconds }),
    ]);
    const input = { version: 1, requestId, sourceFileId, sourceFilename: this.ledger.file(sourceFileId)?.original_filename,
      trackId, trackRevision, patterns, autoAlignKeyboard: autoAlignKeyboard === true, audioFileId: audio?.fileId ?? null, providerEndpointId: worker.endpointId, keys: { receipt: key }, requestedAtMs: this.now() };
    const now = new Date(input.requestedAtMs).toISOString();
    const database = this.database;
    let id;
    database.exec("START TRANSACTION");
    try {
      const locked = database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
      if (Number(locked?.primary_file_id) !== sourceFileId) throw inputError("The current recording changed.", 409);
      const existing = database.prepare(`
        SELECT * FROM video_jobs WHERE content_id = ? AND template = ?
          AND (JSON_VALUE(input_json, '$.requestId') = ? OR status IN ('preparing', 'rendering'))
        ORDER BY video_job_id DESC LIMIT 1
      `).get(contentId, syncTemplate, requestId);
      if (existing) {
        const previous = data(existing);
        if (previous.trackId !== trackId || previous.trackRevision !== trackRevision || previous.sourceFileId !== sourceFileId
          || Boolean(previous.autoAlignKeyboard) !== (autoAlignKeyboard === true)
          || (audioFileId !== undefined && (previous.audioFileId ?? null) !== audioFileId)) {
          throw inputError("A keyboard sync job is already active. Wait for it to finish.", 409);
        }
        database.exec("COMMIT");
        return publicJob(existing);
      }
      id = Number(database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(syncTemplate, JSON.stringify(input), now, contentId).video_job_id);
      const event = this.recordEvent(id, "requested", "Keyboard sync requested", "queued", { sourceFileId, trackId }, sourceFileId, syncTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, { version: 1, task: "session.keyboard-sync", requestId, sourceUrl, sourceBytes,
      audioOffsetMs, sourceDurationMs: audio?.timing.sourceDurationMs ?? null, patterns,
      outputUrls: { receipt: receipt.url } }, syncTemplate, now, worker);
  }

  saveAutomaticKeyboardAlignment(jobId, contentId, sourceFileId, sync, jobTemplate = template) {
    const points = automaticTapAlignment(sync.patterns, sync.matches);
    if (!points) return { syncError: sync.syncError || "Could not confidently match a marked sync tap in the recording audio." };
    const db = this.database;
    const item = db.prepare("SELECT primary_file_id, director_json FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
    if (Number(item?.primary_file_id) !== sourceFileId) return { syncError: "The master clock changed during keyboard sync." };
    const track = db.prepare(`
      SELECT track_id, revision, JSON_VALUE(track_json, '$.timingRevision') AS timing_revision
      FROM content_metadata_tracks AS track WHERE track.track_id = ? AND track.track_kind = 'keyboard' AND (
        track.content_id = ? OR EXISTS (SELECT 1 FROM content_files_join AS link JOIN files USING (file_id)
          WHERE link.content_id = ? AND link.file_id = track.file_id AND files.purged_at_utc IS NULL)
      ) FOR UPDATE
    `).get(sync.trackId, contentId, contentId);
    if (!track || Number(track.revision) !== sync.trackRevision) {
      return { syncError: "The keyboard capture changed during sync." };
    }
    const plan = item.director_json ? JSON.parse(item.director_json) : { version: 1 };
    const studio = plan.studio ?? { orientation: "landscape", trackIds: [], opening: "", credits: "", hook: "" };
    const alignment = { trackId: Number(track.track_id), trackRevision: Number(track.timing_revision ?? track.revision), recordingFileId: sourceFileId, ...points };
    if (studio.keyboard?.trackId === alignment.trackId && studio.keyboard.recordingFileId === sourceFileId
      && studio.keyboard.trackRevision === alignment.trackRevision
      && (studio.keyboard.last || !alignment.last)) return { alignmentSaved: true };
    const now = new Date(this.now()).toISOString();
    db.prepare("UPDATE content_items SET director_json = ?, updated_at_utc = ? WHERE content_id = ?")
      .run(JSON.stringify({ ...plan, studio: validateDirectorStudio({ ...studio, keyboard: alignment }) }), now, contentId);
    this.recordEvent(jobId, "keyboard_aligned", "Keyboard alignment saved", "complete",
      { contentId, trackId: alignment.trackId, sourceFileId, ...points }, sourceFileId, jobTemplate);
    return { alignmentSaved: true };
  }

  finishSync(id, input, report) {
    const now = new Date(this.now()).toISOString();
    const db = this.database;
    db.exec("START TRANSACTION");
    try {
      const row = this.row(id, syncTemplate, true);
      if (terminal.has(row.status)) {
        db.exec("COMMIT");
        return publicJob(row);
      }
      const sync = { ...input, matches: report.matches, sourceDurationMs: report.sourceDurationMs };
      if (sync.autoAlignKeyboard) Object.assign(sync, this.saveAutomaticKeyboardAlignment(id, Number(row.content_id), input.sourceFileId, sync, syncTemplate));
      db.prepare(`
        UPDATE video_jobs SET status = 'complete', input_json = ?, error_text = NULL, completed_at_utc = ?, updated_at_utc = ?
        WHERE video_job_id = ?
      `).run(JSON.stringify(sync), now, now, id);
      this.recordEvent(id, "completed", sync.autoAlignKeyboard ? "Keyboard sync finished" : "Keyboard sync suggestions ready",
        "complete", { trackId: input.trackId }, null, syncTemplate);
      const job = publicJob(this.row(id, syncTemplate));
      db.exec("COMMIT");
      return job;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  async submit(id, input, spec, jobTemplate, now, worker) {
    const database = this.database;
    const label = jobKinds[jobTemplate];
    let accepted;
    try {
      accepted = await worker.submit(spec);
    } catch (error) {
      const message = errorSummary(error, label);
      if (error.rejected) return this.fail(id, message, jobTemplate);
      // A timed-out submit can still be accepted. Do not submit it twice.
      database.prepare("UPDATE video_jobs SET error_text = ?, updated_at_utc = ? WHERE video_job_id = ?")
        .run(message, now, id);
      return publicJob(this.row(id, jobTemplate));
    }
    input.providerJobId = accepted.id;
    if (reportsGpuTiming(jobTemplate)) input.runpod = runpodActivity(accepted);
    const changed = database.prepare(`
      UPDATE video_jobs SET input_json = ?, status = 'rendering', updated_at_utc = ?, error_text = NULL
      WHERE video_job_id = ? AND status = 'preparing'
    `)
      .run(JSON.stringify(input), now, id);
    if (changed.changes === 1) {
      this.recordEvent(id, "submitted", `Director ${label} sent to RunPod`,
        "processing", { providerJobId: accepted.id }, null, jobTemplate);
    }
    return publicJob(this.row(id, jobTemplate));
  }

  async receipt(input, transcription = false) {
    const object = await this.r2.stat(input.keys.receipt);
    if (!object) return null;
    const maxBytes = transcription === "short" && (input.voiceFileId || input.clipRequests?.length) ? 128 * 1024
      : !transcription && input.detectActivity ? (input.perVideoActivity ? 2 * 1024 ** 2 : 512 * 1024) : 16_384;
    if (!Number.isInteger(object.byte_size) || object.byte_size < 1 || object.byte_size > maxBytes) {
      throw new Error("Invalid extraction receipt size.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of await this.r2.open(input.keys.receipt)) {
      size += chunk.length;
      if (size > object.byte_size) throw new Error("Invalid extraction receipt size.");
      chunks.push(chunk);
    }
    if (size !== object.byte_size) throw new Error("Incomplete extraction receipt.");
    const report = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (transcription === "sync") {
      if (report?.version !== 1 || report.requestId !== input.requestId || !Number.isSafeInteger(report.sourceDurationMs)
        || report.sourceDurationMs < 1 || report.sourceDurationMs > ttlMs) {
        throw new Error("The keyboard sync receipt did not match the job.");
      }
      return { ...report, matches: validateSyncMatches(report.matches, input.patterns, report.sourceDurationMs) };
    }
    if (["story", "short", "analysis", "harmony", "ocr", "clock"].includes(transcription)) return report;
    return transcription ? validateTranscriptionReceipt(report, input) : validateReceipt(report, input);
  }

  async status(id, transcription = false) {
    if (transcription === "sync") {
      const row = this.database.prepare(`
        SELECT * FROM video_jobs WHERE video_job_id = ? AND renderer = 'other'
          AND (template = ? OR (template = ? AND JSON_VALUE(input_json, '$.keyboardSync.trackId') IS NOT NULL))
      `).get(id, syncTemplate, template);
      if (!row) throw inputError("Director keyboard sync job was not found.", 404);
      if (row.template === template && !terminal.has(row.status)) {
        await this.status(id);
        return publicSyncJob(this.row(id));
      }
      if (terminal.has(row.status)) return publicSyncJob(row);
    }
    const row = this.row(id, templateFor(transcription));
    if (terminal.has(row.status)) {
      if (transcription === "short" && data(row).keys?.matteManifest) await this.removeMatteManifest(id, data(row).keys.matteManifest);
      if (transcription === "analysis" && data(row).audioStagingPending) await this.removeAudioStaging(id, data(row));
      if (transcription === "harmony" && data(row).harmonyStagingPending) await this.removeHarmonyStaging(id, data(row));
      if (transcription === "ocr" && data(row).ocrStagingPending) await this.removeScreenOcrStaging(id, data(row));
      return publicJob(row);
    }
    const running = this.refreshing.get(id);
    if (running) return running;
    const task = this.refresh(row).finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, task);
    return task;
  }

  async refresh(row) {
    const id = Number(row.video_job_id);
    const input = data(row);
    const transcription = typeFor(row.template);
    const label = jobKinds[row.template];
    const verify = () => this.receipt(input, transcription);
    const finish = async (receipt) => {
      if (transcription === "sync") return this.finishSync(id, input, receipt);
      if (transcription === "clock") return this.finishClockScene(id, input, receipt);
      if (transcription === "story") return this.finishStory(id, input, receipt);
      if (transcription === "short") {
        const job = await this.finishShort(id, input, receipt);
        if (input.keys?.matteManifest && terminal.has(job.status)) await this.removeMatteManifest(id, input.keys.matteManifest);
        return job;
      }
      if (transcription === "analysis") return this.finishAudioAnalysis(id, input, receipt);
      if (transcription === "harmony") return this.finishHarmony(id, input, receipt);
      if (transcription === "ocr") return this.finishScreenOcr(id, input, receipt);
      return transcription ? this.finishTranscription(id, input, receipt) : this.finish(id, input, receipt);
    };
    const fail = async (message) => {
      const job = this.fail(id, message, row.template);
      if (transcription === "clock") await this.removeClockStaging(input);
      if (transcription === "short" && input.keys?.matteManifest) await this.removeMatteManifest(id, input.keys.matteManifest);
      return job;
    };
    const receipt = await verify();
    const gpuTiming = reportsGpuTiming(row.template);
    if (receipt && !gpuTiming) return finish(receipt);
    if (transcription === "clock" && !input.staged) {
      if (this.preparingClockScenes.has(id)) return publicJob(row);
      return fail("Clock Scene preparation was interrupted. Retry the render.");
    }
    if (transcription === "story" && !input.render && !this.preparingStories.has(id)) {
      return fail("Story preparation was interrupted. Start a new render.");
    }
    let result;
    if (input.providerJobId) {
      try { result = await this.workerForStatus(input)?.status(input.providerJobId); }
      catch (error) { if (!receipt && error.statusCode !== 404) throw error; }
    }
    let current = row;
    if (gpuTiming && result) {
      const runpod = runpodActivity(result, input.runpod);
      if (runpod && JSON.stringify(runpod) !== JSON.stringify(input.runpod)) {
        this.database.prepare(`
          UPDATE video_jobs SET input_json = JSON_SET(input_json, '$.runpod', JSON_EXTRACT(?, '$'))
          WHERE video_job_id = ? AND status IN ('preparing', 'rendering')
        `).run(JSON.stringify(runpod), id);
        current = this.row(id, row.template);
      }
    }
    if (receipt) return finish(receipt);
    if (activeRemote.has(result?.status)) return publicJob(current);
    if (result?.status === "COMPLETED") {
      // The upload can finish while the status request is in flight.
      const completedReceipt = await verify();
      if (completedReceipt) return finish(completedReceipt);
      return fail(result.output?.error ? errorSummary({ message: result.output.error }, label)
        : "RunPod completed the job without a result receipt in R2.");
    }
    if (result) {
      const detail = result.output?.error ?? result.error;
      if (["short", "story", "clock"].includes(transcription) && typeof detail === "string" && detail.trim()) {
        return fail(errorSummary({ message: detail }, label));
      }
      return fail(`RunPod ended the ${label} (${result.status || "unknown"}).`);
    }
    if (this.now() > input.requestedAtMs + ttlMs) return fail(`The ${label} expired without a verified result.`);
    return publicJob(current);
  }

  fail(id, message, jobTemplate = template) {
    const now = new Date(this.now()).toISOString();
    const changed = this.database.prepare(`
      UPDATE video_jobs SET status = 'error', error_text = ?, completed_at_utc = ?, updated_at_utc = ?
      WHERE video_job_id = ? AND status IN ('preparing', 'rendering')
    `).run(message, now, now, id);
    if (changed.changes === 1) this.recordEvent(id, "failed",
      `Director ${jobKinds[jobTemplate]} failed`,
      "error", { message }, null, jobTemplate);
    return publicJob(this.row(id, jobTemplate));
  }

  async readTranscript(input, result) {
    if (result.transcript.bytes > 8 * 1024 ** 2) {
      throw inputError("The word-timed transcript exceeds 8 MiB.", 413);
    }
    if ((await this.r2.stat(input.keys.transcript))?.byte_size !== result.transcript.bytes) {
      throw inputError("The transcript could not be verified in R2.", 502);
    }
    const chunks = [];
    let size = 0;
    const hash = createHash("sha256");
    for await (const chunk of await this.r2.open(input.keys.transcript)) {
      size += chunk.length;
      if (size > result.transcript.bytes) throw inputError("The transcript size changed in R2.", 502);
      hash.update(chunk);
      chunks.push(chunk);
    }
    if (size !== result.transcript.bytes || hash.digest("hex") !== result.transcript.sha256) {
      throw inputError("The transcript failed its integrity check.", 502);
    }
    try { return validateTranscription(JSON.parse(Buffer.concat(chunks).toString("utf8")), input, result); }
    catch { throw inputError("The worker returned an invalid word-timed transcript."); }
  }

  async finishTranscription(id, input, result) {
    let transcript;
    try { transcript = await this.readTranscript(input, result); }
    catch (error) {
      if (error.statusCode >= 400 && error.statusCode < 500) return this.fail(id, error.message, transcriptTemplate);
      throw error;
    }
    const database = this.database;
    database.exec("START TRANSACTION");
    let job;
    try {
      const row = this.row(id, transcriptTemplate, true);
      if (terminal.has(row.status)) {
        database.exec("COMMIT");
        return publicJob(row);
      }
      if (row.content_id != null) this.tracks.attachAudio(Number(row.content_id), input.sourceFileId);
      const track = this.tracks.saveTranscription(input.sourceFileId, `${input.sourceFilename.slice(0, 235)} · transcript`, transcript);
      database.prepare("UPDATE files SET duration_ms = ? WHERE file_id = ? AND duration_ms IS NULL")
        .run(result.durationMs, input.sourceFileId);
      const now = new Date(this.now()).toISOString();
      database.prepare(`
        UPDATE video_jobs SET status = 'complete', input_json = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?
      `).run(JSON.stringify({ ...data(row), trackId: track.id, wordCount: result.wordCount }), now, now, id);
      this.recordEvent(id, "completed", "Word-timed transcript saved", "complete",
        { sourceFileId: input.sourceFileId, trackId: track.id, wordCount: result.wordCount },
        input.sourceFileId, transcriptTemplate);
      job = publicJob(this.row(id, transcriptTemplate));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    await Promise.allSettled(Object.values(input.keys).map((key) => this.r2.remove(key)));
    return job;
  }

  async finish(id, input, result) {
    const extractCrop = input.extractCrop !== false;
    const extractAudio = extractsAudio(input);
    if (input.screenCrop && !result.screen) {
      return this.fail(id, "The worker did not return crop 2. Check the RunPod worker version.");
    }
    if (input.normalizeAudio && !validNormalization(result.audioNormalization)) {
      return this.fail(id, "The worker did not return the requested audio normalization. Check the RunPod worker version.");
    }
    const outputs = ["face", "screen", "audio"].filter((role) => input.keys[role]);
    await Promise.all(outputs.map(async (role) => {
      if ((await this.r2.stat(input.keys[role]))?.byte_size !== result[role].bytes) {
        throw inputError("The extraction outputs could not be verified in R2.", 502);
      }
    }));
    let transcript;
    let transcriptionError = null;
    if (input.transcribe) {
      if (result.transcription) {
        validateTranscriptionReceipt(result.transcription, input);
        try { transcript = await this.readTranscript(input, result.transcription); }
        catch (error) {
          if (!(error.statusCode >= 400 && error.statusCode < 500)) throw error;
          transcriptionError = errorSummary(error, "transcription");
        }
      } else {
        transcriptionError = typeof result.transcriptionError === "string"
          ? errorSummary({ message: result.transcriptionError }, "transcription")
          : "The worker did not return a transcript.";
      }
    }
    let keyboardSync;
    if (input.keyboardSync) {
      keyboardSync = { ...input.keyboardSync };
      if (result.syncMatches && keyboardSync.audioFileId != null && result.syncAudioFileId !== keyboardSync.audioFileId) {
        keyboardSync.syncError = "The RunPod worker did not use the selected audio. Update the worker image to match taps against this source.";
      } else if (result.syncMatches) {
        try {
          keyboardSync.matches = validateSyncMatches(result.syncMatches, keyboardSync.patterns, result.sourceDurationMs);
          keyboardSync.sourceDurationMs = result.sourceDurationMs;
        } catch (error) { keyboardSync.syncError = error.message; }
      } else {
        keyboardSync.syncError = keyboardSync.syncError ?? (typeof result.syncError === "string" ? errorSummary({ message: result.syncError }, "keyboard sync")
          : "The worker did not return keyboard sync suggestions.");
      }
    }
    let videoActivity;
    let videoActivities;
    let videoActivityError;
    if (input.detectActivity) {
      if (input.perVideoActivity && result.videoActivities) {
        videoActivities = {};
        const errors = [];
        const videos = [
          ["source", "Recording", result.sourceDurationMs],
          ["face", input.cropTitle ?? "Crop 1", result.faceDurationMs],
          ...(input.screenCrop ? [["screen", input.screenCropTitle ?? "Crop 2", result.screen.durationMs]] : []),
        ];
        for (const [role, label, durationMs] of videos) {
          try {
            if (!result.videoActivities[role]) throw new Error(typeof result.videoActivityErrors?.[role] === "string"
              ? result.videoActivityErrors[role] : "The worker did not return an activity report.");
            videoActivities[role] = validateVideoActivity(result.videoActivities[role], durationMs);
          } catch (error) { errors.push(`${label} · ${errorSummary(error, "video activity detection")}`); }
        }
        if (errors.length) videoActivityError = errors.join(" ");
      } else {
        try {
          if (!result.videoActivity) throw new Error(typeof result.videoActivityError === "string"
            ? result.videoActivityError : "The worker did not return video activity. Check the RunPod worker version.");
          videoActivity = validateVideoActivity(result.videoActivity, result.sourceDurationMs);
          if (input.perVideoActivity) videoActivityError = "Update the RunPod CPU worker to save activity for each video.";
        } catch (error) {
          videoActivityError = errorSummary(error, "video activity detection");
          if (!extractCrop && !extractAudio && !keyboardSync?.matches) return this.fail(id, videoActivityError);
        }
      }
    }
    const filename = input.sourceFilename.replace(/\.mp4$/iu, "").slice(0, 175) || "recording";
    const database = this.database;
    database.exec("START TRANSACTION");
    let job;
    try {
      const row = this.row(id, template, true);
      if (terminal.has(row.status)) { database.exec("COMMIT"); return publicJob(row); }
      const register = (role, details) => this.ledger.r2FileByKey(this.r2.bucket, input.keys[role])
        ?? this.ledger.registerFile({
          storagePath: input.keys[role], storageProvider: "r2", storageBucket: this.r2.bucket,
          mimeType: outputTypes[role], sha256: result[role].sha256, byteSize: result[role].bytes, ...details,
        });
      const faceFile = extractCrop ? register("face", {
        originalFilename: `${filename}-${input.cropTitle ? "crop-1" : input.screenCrop ? "face-crop" : "crop"}.mp4`, mediaKind: "video",
        ...(input.cropTitle && { title: input.cropTitle, titleSource: "user" }),
        durationMs: result.faceDurationMs, width: result.width, height: result.height,
      }) : null;
      const screenFile = input.screenCrop ? register("screen", {
        originalFilename: `${filename}-${input.screenCropTitle ? "crop-2" : "screen-crop"}.mp4`, mediaKind: "video",
        ...(input.screenCropTitle && { title: input.screenCropTitle, titleSource: "user" }),
        durationMs: result.screen.durationMs, width: result.screen.width, height: result.screen.height,
      }) : null;
      const audioFile = extractAudio ? register("audio", {
        originalFilename: `${filename}-${input.normalizeAudio ? "normalized-audio" : "audio"}.wav`, mediaKind: "audio", durationMs: result.audioDurationMs,
      }) : null;
      const track = transcript ? this.tracks.saveTranscription(audioFile.fileId, `${filename} · transcript`, {
        ...transcript, sourceAudioFileId: audioFile.fileId,
        recording: { fileId: input.sourceFileId, audioStartMs: result.audioStartMs },
      }) : null;
      database.prepare("UPDATE files SET duration_ms = ? WHERE file_id = ? AND duration_ms IS NULL")
        .run(result.sourceDurationMs, input.sourceFileId);
      if (row.content_id != null) {
        if (extractCrop || extractAudio) linkContentFile(database, row.content_id, input.sourceFileId, "recording");
        if (faceFile) linkContentFile(database, row.content_id, faceFile.fileId, "face_crop");
        if (screenFile) linkContentFile(database, row.content_id, screenFile.fileId, "face_crop");
        if (audioFile) linkContentFile(database, row.content_id, audioFile.fileId, "extracted_audio");
      }
      const timing = extractCrop || extractAudio ? {
        sourceDurationMs: result.sourceDurationMs, videoStartMs: result.videoStartMs, audioStartMs: result.audioStartMs,
        faceDurationMs: result.faceDurationMs, screenDurationMs: result.screen?.durationMs, audioDurationMs: result.audioDurationMs,
        width: result.width, height: result.height, downloadMs: result.downloadMs, extractMs: result.extractMs,
      } : null;
      if (keyboardSync?.autoAlignKeyboard) Object.assign(keyboardSync,
        this.saveAutomaticKeyboardAlignment(id, Number(row.content_id), input.sourceFileId, keyboardSync));
      const now = new Date(this.now()).toISOString();
      database.prepare(`
        UPDATE video_jobs SET status = 'complete', output_file_id = ?, input_json = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?
      `).run(faceFile?.fileId ?? null, JSON.stringify({
        ...data(row), screenFileId: screenFile?.fileId, audioFileId: audioFile?.fileId, timing, trackId: track?.id, transcriptionError,
        videoActivity, videoActivities, videoActivityError, audioNormalization: result.audioNormalization, ...(keyboardSync && { keyboardSync }),
      }), now, now, id);
      this.recordEvent(id, "completed", outputs.length ? "Extracted media saved" : "Video analysis finished", "complete", {
        sourceFileId: input.sourceFileId, faceFileId: faceFile?.fileId ?? null, screenFileId: screenFile?.fileId ?? null,
        audioFileId: audioFile?.fileId ?? null, timing,
        trackId: track?.id ?? null, transcriptionError, videoActivityError, stillRangeCount: videoActivity?.stillRangesMs.length,
        ...(videoActivities && { activityRangeCounts: Object.fromEntries(Object.entries(videoActivities)
          .map(([role, activity]) => [role, activity.stillRangesMs.length])) }),
        audioNormalization: result.audioNormalization,
      }, faceFile?.fileId ?? audioFile?.fileId ?? input.sourceFileId);
      job = publicJob(this.row(id));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    if (input.keys.transcript) await this.r2.remove(input.keys.transcript).catch(() => {});
    return job;
  }

  preparingStories = new Set();

  createStory({ requestId, contentId, revision, resolution: requestedResolution, allowPlaceholders = false, narration = true,
    range: requestedRange = null } = {}, { story, speech, transcriber }) {
    const resolution = exportResolution(requestedResolution);
    if (!requestIdPattern.test(requestId ?? "") || !Number.isSafeInteger(contentId)
      || !Number.isSafeInteger(revision) || typeof allowPlaceholders !== "boolean" || typeof narration !== "boolean") {
      throw inputError("Choose a saved script revision and a render request ID.");
    }
    const range = requestedRange == null ? null : { startMs: requestedRange.startMs, endMs: requestedRange.endMs };
    if (range && (!Number.isSafeInteger(range.startMs) || !Number.isSafeInteger(range.endMs)
      || range.startMs < 0 || range.endMs - range.startMs < 500)) throw inputError("Choose a preview range of at least half a second.");
    const worker = this.workerForSubmission(false);
    const database = this.database;
    const prepared = story.transaction(() => {
      database.prepare("SELECT content_id FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId);
      const variant = range ? `${range.startMs}:${range.endMs}` : "full";
      const prior = database.prepare(`SELECT * FROM video_jobs WHERE template = ? AND content_id = ?
        AND (JSON_VALUE(input_json, '$.requestId') = ? OR (
          COALESCE(JSON_VALUE(input_json, '$.variant'), 'full') = ? AND status IN ('preparing', 'rendering')))
        ORDER BY JSON_VALUE(input_json, '$.requestId') = ? DESC, video_job_id DESC LIMIT 1`)
        .get(storyTemplate, contentId, requestId, variant, requestId);
      if (prior) {
        const previous = data(prior);
        if (previous.requestId === requestId && previous.revision === revision
          && previous.narration === narration && previous.allowPlaceholders === allowPlaceholders
          && (previous.variant ?? "full") === variant && (previous.resolution ?? 1080) === resolution) return { job: publicJob(prior) };
        throw inputError("This story output already has an active render or that request ID was used.", 409);
      }
      const script = story.latest(contentId);
      if (!script || script.revision !== revision) throw inputError("Save the current script before rendering.", 409);
      const preview = story.preview(contentId, script);
      if (range && range.endMs > preview.durationMs) throw inputError("The preview range must stay within the story runtime.");
      if (preview.durationMs > 480_000) throw inputError("Trim the saved draft to eight minutes before rendering.");
      if (preview.missing.length && !allowPlaceholders) throw inputError("Fill in the missing cast details or explicitly render with placeholders.", 409);
      const music = script.musicFileId ? story.music(contentId, script.musicFileId) : null;
      if (music && (music.storage_provider !== "r2" || music.storage_bucket !== this.r2.bucket
        || Number(music.byte_size) < 1 || Number(music.byte_size) > 256 * 1024 ** 2)) {
        throw inputError("Choose an uploaded R2 music file of up to 256 MiB.");
      }
      const marks = music ? story.marks(contentId, script.musicFileId).marks : [];
      const icons = new Map();
      for (const scene of preview.scenes) {
        const mentioned = scene.recordedNarration?.mentions.map(({ character }) => character) ?? [];
        for (const entry of [scene.sender, scene.receiver, scene.language, scene.channel, ...mentioned]) {
          if (!entry?.iconFileId || entry.quoteIcon || icons.has(entry.iconFileId)) continue;
          const icon = story.icon(entry.iconFileId);
          if (icon.storage_bucket !== this.r2.bucket) throw inputError("Upload the icon to the configured Files bucket.");
          icons.set(entry.iconFileId, icon);
        }
      }
      const narrationLength = preview.scenes.reduce((length, { line, caption }) => {
        if (!["narration-1", "narration-2", "agent-stream"].includes(caption)) return length;
        const { message, highlights } = storyCaptionPresentation(line, caption);
        if (caption !== "agent-stream") return length + message.length;
        return length + storySpokenHighlights(message, highlights).length;
      }, 0);
      if (narration && narrationLength > 16_000) {
        throw inputError("This render supports up to 16,000 characters of narration.");
      }
      const prefix = `director/${currentPersonId()}/${contentId}/stories/${requestId}`;
      const requestedAtMs = this.now();
      const now = new Date(requestedAtMs).toISOString();
      const input = { version: 1, requestId, revision, resolution, narration, allowPlaceholders, variant, range, contentId, title: script.title,
        sourceFileId: script.musicFileId, orientation: script.orientation, musicTrackId: preview.musicTrackId, musicRevision: preview.musicRevision,
        story: script, scenes: preview.scenes, overlays: preview.overlays, marks, musicLoop: preview.musicLoop,
        requestedAtMs, providerEndpointId: worker.endpointId,
        keys: { video: `${prefix}/story.mp4`, cover: `${prefix}/cover.png`, receipt: `${prefix}/result.json` } };
      const row = database.prepare(`INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('remotion', ?, 'preparing', ?, ?, ?) RETURNING video_job_id`)
        .get(storyTemplate, JSON.stringify(input), now, contentId);
      const id = Number(row.video_job_id);
      const event = this.recordEvent(id, "requested", "Story render requested", "queued",
        { contentId, revision, resolution, musicTrackId: preview.musicTrackId, musicRevision: preview.musicRevision, narration, range }, script.musicFileId, storyTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      return { id, input, now, prefix, music, icons, job: publicJob(this.row(id, storyTemplate)) };
    });
    if (prepared.id) {
      this.preparingStories.add(prepared.id);
      void this.prepareStory(prepared, { worker, speech, transcriber }).catch((error) => {
        const message = errorSummary(error, "story render");
        try { this.fail(prepared.id, message, storyTemplate); }
        catch { /* The persisted render attempt remains available to the job monitor. */ }
      }).finally(() => this.preparingStories.delete(prepared.id));
    }
    return prepared.job;
  }

  async prepareStory({ id, input, now, prefix, music, icons }, { worker, speech, transcriber }) {
    const expiresInSeconds = 36 * 60 * 60;
    const download = async (storageKey, file, bytes) => ({
      file, bytes, url: await this.r2.signDownload(storageKey, { expiresInSeconds }),
    });
    const assets = [];
    const files = new Map();
    for (const [fileId, icon] of icons) {
      const file = `icon-${fileId}.${iconSuffixes[icon.mime_type]}`;
      files.set(fileId, file);
      assets.push(await download(icon.storage_path, file, Number(icon.byte_size)));
    }
    const musicAsset = music && await download(music.storage_path, "music.audio", Number(music.byte_size));
    if (musicAsset) assets.push(musicAsset);
    const narrationMs = [];
    const voiceCuts = [];
    const selectiveSpeech = new Map();
    const keyEntries = new Map();
    const evidence = new Map(input.story.evidence.map(({ timestamp, source }) => [timestamp, source]));
    const scenes = [];
    const directory = await mkdtemp(join(tmpdir(), "director-story-"));
    try {
      for (const [index, scene] of input.scenes.entries()) {
        const { line, caption, sender, receiver, channel, language } = scene;
        const visual = (entry) => ({ name: entry.name,
          icon: entry.quoteIcon ? null : files.get(entry.iconFileId) ?? null,
          ...(entry.quoteIcon && { quoteIcon: true }) });
        const source = evidence.get(line.timestamp);
        const track = source?.trackId && (caption === "rgb-typing" || isRecordedSpeechCaption(caption))
          ? this.tracks.read(input.contentId, source.trackId) : null;
        const recordedSpeech = isRecordedSpeechCaption(caption) && track?.kind === "speech" && source.endMs != null;
        const { message: sourceText, highlights: sourceHighlights, audioRanges: requestedAudio } =
          storyMessagePresentation(line, { recordedSpeech: recordedSpeech && isTimedGuitarCaption(caption) });
        const projection = storyCaptionPresentation(line, caption);
        const { message, highlights } = projection;
        const sceneInput = { caption, message, introduction: line.C === "introduction", highlights,
          ...(line.textPace && { textPace: line.textPace }),
          ...(line.senderLabel && { senderLabel: sender.name }),
          sender: visual(sender), receiver: visual(receiver), channel: visual(channel), language: visual(language) };
        if (track && track.revision !== source.trackRevision) throw inputError("A story evidence track changed. Refresh the recording draft.", 409);
        if (caption === "rgb-typing" && track?.kind === "keyboard" && source.entryId != null) {
          if (!keyEntries.has(track.id)) keyEntries.set(track.id, await storyKeyboardEntries(this.tracks, track));
          const keys = storyKeyCues(keyEntries.get(track.id), source.entryId, sourceText, source.textOffset);
          if (!keys) throw inputError("Keep the exact captured text for a scene using recorded key timing.");
          sceneInput.keyCues = captionCueText(keys, "", projection).filter(({ text }) => text);
        }
        const audio = recordedSpeech ? this.ledger.file(source.fileId) : null;
        if (recordedSpeech) {
          if (track.fileId !== source.fileId || !audio || audio.media_kind !== "audio" || audio.storage_provider !== "r2"
            || audio.storage_bucket !== this.r2.bucket || audio.purged_at_utc) throw inputError("The original speech audio is unavailable.");
          sceneInput.voiceGenerated = false;
        }
        if (caption === mentionCaption) {
          if (!recordedSpeech || !scene.recordedNarration) throw inputError("Narration 3 requires a timed transcript range.");
          const { words, mentions, durationMs } = scene.recordedNarration;
          const file = `voice-${index}.wav`;
          const sourceUrl = await this.r2.signDownload(audio.storage_path, { expiresInSeconds });
          sceneInput.voice = file;
          sceneInput.words = words;
          sceneInput.mentions = mentions.map(({ start, end, atMs, character }) => ({ start, end, atMs, ...visual(character) }));
          voiceCuts.push({ file, startMs: source.ms, durationMs: source.endMs - source.ms, sourceUrl });
          narrationMs[index] = durationMs;
        } else if (recordedSpeech) {
          const captions = storySpeechWords(track, source.ms, source.endMs, sourceText);
          if (!captions.length) throw inputError("No timed speech was found for the selected caption.");
          const file = `voice-${index}.wav`;
          const durationMs = source.endMs - source.ms;
          const audioRanges = resolveStoryAudioRanges(sourceText, captions, requestedAudio);
          const sourceUrl = audioRanges?.length === 0 ? null : await this.r2.signDownload(audio.storage_path, { expiresInSeconds });
          if (sourceHighlights.length || audioRanges?.length) {
            const { pieces, pieceIndexes } = alignTimedWordsToDisplay(sourceText,
              captions.map(({ text }) => ({ word: text })));
            let offset = 0;
            const emphasizedPieces = pieces.map((text) => {
              const start = offset;
              offset += text.length;
              return sourceHighlights.some((span) => span.start < offset && span.end > start);
            });
            sceneInput.speech = captions.map((word, i) => ({
              ...word, emphasized: Boolean(emphasizedPieces[pieceIndexes[i]]) || Boolean(audioRanges?.some(
                ({ startMs, endMs }) => startMs < word.endMs && endMs > word.startMs)),
            }));
          } else sceneInput.speech = captions;
          sceneInput.speech = captionCueText(sceneInput.speech).map((cue) => ({ ...cue, text: cue.text.trim() })).filter(({ text }) => text);
          if (audioRanges !== undefined) {
            selectiveSpeech.set(index, { source, sourceUrl, ranges: audioRanges, durationMs });
            narrationMs[index] = audioRanges.reduce((total, range) => total + range.endMs - range.startMs, 0);
          } else {
            voiceCuts.push({ file, startMs: source.ms, durationMs, sourceUrl });
            sceneInput.voice = file;
            narrationMs[index] = durationMs;
          }
        }
        const agent = caption === "agent-stream";
        const spokenMessage = agent ? storySpokenHighlights(message, highlights)
          : ["narration-1", "narration-2"].includes(caption) ? message : "";
        if (input.narration && spokenMessage) {
          this.recordEvent(id, "narration-requested", "Generating story narration", "processing", { line: index + 1 }, null, storyTemplate, "OpenAI speech");
          const voice = await speech.synthesize(spokenMessage, { instructions: "Read the supplied words clearly with natural, conversational pacing." });
          const file = `voice-${index}.wav`;
          const filename = join(directory, file);
          await writeFile(filename, voice.bytes, { mode: 0o600 });
          const timing = agent ? null : await transcriber.transcribe(filename, { wordTimestamps: true });
          if (!agent && !timing?.words?.length) throw inputError(`Line ${index + 1} has no timed narration words.`);
          const key = `${prefix}/${file}`;
          const upload = await this.r2.signUpload(key, { contentType: "audio/wav" });
          const response = await fetch(upload.url, {
            method: "PUT", headers: upload.headers, body: voice.bytes, redirect: "error", signal: AbortSignal.timeout(120_000),
          });
          if (!response.ok) throw inputError("The generated narration could not be staged.");
          assets.push(await download(key, file, voice.bytes.length));
          sceneInput.voice = file;
          if (timing) sceneInput.words = storyCaptionTiming(message, timing.words);
          if (agent) sceneInput.voiceStartMs = storyAgentRevealMs(message) + 100;
          narrationMs[index] = (sceneInput.voiceStartMs ?? 0) + Math.max(1, voice.durationMs, timing?.durationMs ?? 0);
          this.recordEvent(id, "narration-saved", "Timed narration saved", "complete",
            { line: index + 1, model: voice.model, voice: voice.voice, durationMs: voice.durationMs,
              wordCount: timing?.words.length ?? spokenMessage.split(/\s+/u).length },
            null, storyTemplate, "Agent Director");
        }
        if (scene.cardMs) {
          sceneInput.cardMs = scene.cardMs;
          narrationMs[index] = scene.cardMs + Math.max(250, narrationMs[index] ?? 0);
        }
        scenes.push(sceneInput);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    // Give any longer reads enough room before fitting cuts to nearby marks.
    const main = mainStoryTimeline(input.story);
    const minimums = input.scenes.map((scene, index) =>
      Math.max(34, narrationMs[index] ? narrationMs[index] + 100 : 0, scene.minimumMs ?? 0));
    const musicLoop = musicAsset && (input.musicLoop ?? (input.story.musicLoop !== "whole" ? input.story.musicLoop : null));
    const playback = nextStoryBeatCuts(main.lines, input.marks, main.durationMs, { minimums, musicLoop });
    const { cuts } = playback;
    const durationMs = Math.max(playback.durationMs, input.range?.endMs ?? 0);
    if (durationMs > 480_000) throw inputError("The paced story exceeds the eight-minute render limit.");
    for (const [i, scene] of scenes.entries()) {
      scene.startMs = cuts[i];
      scene.endMs = cuts[i + 1] ?? durationMs;
      const selection = selectiveSpeech.get(i);
      if (!selection) continue;
      const displayMs = scene.endMs - scene.startMs - (scene.cardMs ?? 0);
      const clock = storySpeechClock(selection.durationMs, Math.max(1, displayMs - 120), selection.ranges);
      scene.speech = scene.speech.map((word) => {
        const startMs = Math.min(displayMs - 1, clock.at(word.startMs));
        return { ...word, startMs, endMs: Math.max(startMs + 1, clock.at(word.endMs)) };
      });
      scene.voiceClips = clock.clips.map(({ startMs, endMs, atMs }, index) => {
        const file = `voice-${i}-${index}.wav`;
        voiceCuts.push({ file, startMs: selection.source.ms + startMs, durationMs: endMs - startMs, sourceUrl: selection.sourceUrl });
        return { file, atMs, durationMs: endMs - startMs };
      });
    }
    const [video, cover, receipt] = await Promise.all([
      this.r2.signUpload(input.keys.video, { contentType: "video/mp4", expiresInSeconds }),
      this.r2.signUpload(input.keys.cover, { contentType: "image/png", expiresInSeconds }),
      this.r2.signUpload(input.keys.receipt, { contentType: "application/json", expiresInSeconds }),
    ]);
    const coverIndex = Math.max(0, input.scenes.findLastIndex(({ line }) => line.timestamp <= input.story.coverMs));
    const coverOffset = Math.max(0, input.story.coverMs - input.scenes[coverIndex].line.timestamp);
    const coverMs = Math.min(scenes[coverIndex].endMs - 34, scenes[coverIndex].startMs + coverOffset);
    const overlayNames = new Map((input.overlays ?? []).map(({ timestamp, name }) => [timestamp, name]));
    const overlays = storyChatOverlays(input.story, main.indexes, cuts, durationMs)
      .map((overlay) => ({ ...overlay, name: overlayNames.get(overlay.timestamp) ?? overlay.senderLabel ?? overlay.X }));
    const render = { durationMs, coverMs, range: input.range, scenes, overlays, highlightColor: input.story.narrationHighlightColor,
      captionTextPrepared: true,
      ...(input.story.pacing && { pacing: input.story.pacing }),
      music: musicAsset?.file ?? null, ...(musicAsset && input.story.musicLoop && { musicLoop: musicLoop ?? "whole" }),
      orientation: input.orientation, resolution: input.resolution ?? 1080 };
    input.render = render;
    this.database.prepare("UPDATE video_jobs SET input_json = ? WHERE video_job_id = ? AND status = 'preparing'").run(JSON.stringify(input), id);
    await this.submit(id, input, { version: 1, task: "session.render-story", requestId: input.requestId, render, assets, voiceCuts,
      outputUrls: { video: video.url, cover: cover.url, receipt: receipt.url } }, storyTemplate, now, worker);
  }

  createClockScene({ contentId, requestId, revision, source, settings, outputs: requestedOutputs }) {
    if (!requestIdPattern.test(requestId ?? "") || !Number.isSafeInteger(revision)) {
      throw inputError("Choose a saved Clock Scene revision and a render request ID.");
    }
    const outputs = validateClockOutputs(requestedOutputs);
    const outputsKey = outputs.join(",");
    const framing = settings.fullFrame ? "native" : "social";
    const worker = this.workerForSubmission(false);
    const database = this.database;
    const personId = currentPersonId();
    const prefix = `director/${personId}/${contentId}/clock-scenes/${requestId}`;
    const requestedAtMs = this.now();
    const now = new Date(requestedAtMs).toISOString();
    let id;
    let input;
    database.exec("START TRANSACTION");
    try {
      const edit = clockEditRow(database, contentId, true);
      if (edit.revision !== revision || edit.sceneId !== source.sceneId) {
        throw inputError("This sequence changed. Reopen it before rendering.", 409);
      }
      const existing = database.prepare(`
        SELECT * FROM video_jobs WHERE content_id = ? AND template = ? AND
          (status IN ('preparing', 'rendering')
            OR JSON_VALUE(input_json, '$.requestId') = ?
            OR (status = 'complete' AND CAST(JSON_VALUE(input_json, '$.revision') AS UNSIGNED) = ?
                AND COALESCE(JSON_VALUE(input_json, '$.outputsKey'), '') = ?
                AND COALESCE(JSON_VALUE(input_json, '$.framing'), 'portrait') = ?))
        ORDER BY video_job_id DESC LIMIT 1
      `).get(contentId, clockSceneTemplate, requestId, revision, outputsKey, framing);
      if (existing) {
        const previous = data(existing);
        const sameRender = previous.revision === revision && (previous.outputsKey ?? "") === outputsKey
          && (previous.framing ?? "portrait") === framing;
        if (previous.requestId === requestId && !sameRender) {
          throw inputError("This render request ID is already in use.", 409);
        }
        if (!terminal.has(existing.status) && !sameRender) {
          throw inputError("Wait for the active render to finish.", 409);
        }
        database.exec("COMMIT");
        return publicJob(existing);
      }
      const { totalFrames, skyFrames } = clockSceneTiming(source.scene, settings);
      const music = !settings.fullFrame && settings.social?.audioFileId != null
        ? { fileId: settings.social.audioFileId, startMs: settings.social.startMs, durationMs: Math.round(totalFrames * 1000 / clockVideo.fps) }
        : null;
      if (music) clockAudioSource(database, this.r2.bucket, music.fileId, music.startMs, music.durationMs);
      input = { requestId, revision, outputs, outputsKey, framing, sceneId: source.sceneId, title: edit.title, contentId, requestedAtMs,
        providerEndpointId: worker.endpointId, frames: totalFrames, skyFrames, ...(music && { music }),
        keys: { video: `${prefix}/video.mp4`, receipt: `${prefix}/result.json`,
          ...Object.fromEntries(outputs.map((name) => [name, `${prefix}/${clockExtraOutputs[name].filename}`])) } };
      const row = database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('remotion', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(clockSceneTemplate, JSON.stringify(input), now, contentId);
      id = Number(row.video_job_id);
      const event = this.recordEvent(id, "requested", "Clock Scene render requested", "queued",
        { contentId, revision, sceneId: source.sceneId, outputs, framing }, null, clockSceneTemplate);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    this.preparingClockScenes.add(id);
    this.clockStaging = this.clockStaging.then(() => runWithPerson(personId, async () => {
      try { await this.prepareClockScene({ id, input, source, settings, prefix, now, worker }); }
      catch (error) {
        try { this.fail(id, errorSummary(error, "clock scene render"), clockSceneTemplate); }
        catch (failure) { console.error(`[agent-slayer] Could not save Clock Scene render failure #${id} (${failure.name}).`); }
        await this.removeClockStaging(input);
      }
    })).finally(() => this.preparingClockScenes.delete(id));
    return publicJob(this.row(id, clockSceneTemplate));
  }

  async prepareClockScene({ id, input, source, settings, prefix, now, worker }) {
    const expiresInSeconds = 36 * 60 * 60;
    const types = { video: "video/mp4", receipt: "application/json",
      ...Object.fromEntries(input.outputs.map((name) => [name, clockExtraOutputs[name].mimeType])) };
    const outputUrls = Object.fromEntries(await Promise.all(Object.entries(types).map(async ([name, contentType]) => [
      name, (await this.r2.signUpload(input.keys[name], { contentType, expiresInSeconds })).url,
    ])));
    const { assets, photoSize } = await stageClockScene({ r2: this.r2, source, edit: settings, prefix, expiresInSeconds });
    let music;
    if (input.music) {
      const { fileId, startMs, durationMs } = input.music;
      const sourceFile = clockAudioSource(this.database, this.r2.bucket, fileId, startMs, durationMs);
      const url = await this.r2.signDownload(sourceFile.storage_path, { expiresInSeconds });
      music = { url, startMs, durationMs };
    }
    input.size = clockOutputSize(photoSize, settings.fullFrame);
    input.staged = true;
    const updated = this.database.prepare("UPDATE video_jobs SET input_json = ? WHERE video_job_id = ? AND status = 'preparing'")
      .run(JSON.stringify(input), id);
    if (updated.changes !== 1) return;
    const submitted = await this.submit(id, input, { version: 1, task: clockSceneTask, requestId: input.requestId,
      assets, outputUrls, ...(music && { music }) }, clockSceneTemplate, now, worker);
    if (submitted.status === "error") await this.removeClockStaging(input);
  }

  async removeClockStaging(input) {
    const prefix = input.keys.receipt.slice(0, input.keys.receipt.lastIndexOf("/"));
    await Promise.allSettled(["clock.png", "clock.json"].map((name) => this.r2.remove(`${prefix}/${name}`)));
  }

  async finishClockScene(id, input, result) {
    const { width, height, fps, durationMs, video } = result ?? {};
    const expected = input.size ?? clockVideo;
    const maxMp4Bytes = input.framing === "native" ? maxCaptionBytes : 512 * 1024 ** 2 - 1;
    if (result?.version !== 1 || result.requestId !== input.requestId
      || width !== expected.width || height !== expected.height || fps !== clockVideo.fps
      || !Number.isSafeInteger(durationMs) || Math.abs(durationMs - input.frames * 1000 / fps) > 34
      || !Number.isSafeInteger(video?.bytes) || video.bytes < 1 || video.bytes > maxMp4Bytes
      || !/^[a-f0-9]{64}$/u.test(video.sha256 ?? "")) {
      return this.fail(id, "The Clock Scene output did not match the render request.", clockSceneTemplate);
    }
    const outputs = input.outputs ?? [];
    const specs = [
      { name: "video", mimeType: "video/mp4", details: { ...video, width, height, durationMs } },
      ...outputs.map((name) => ({ name, mimeType: clockExtraOutputs[name].mimeType, details: result.outputs?.[name] })),
    ];
    for (const { name, details } of specs.slice(1)) {
      const maxBytes = name === "photo" ? 100_000_000 : name === "overlay" ? maxCaptionBytes : maxMp4Bytes;
      if (!Number.isSafeInteger(details?.bytes) || details.bytes < 1 || details.bytes > maxBytes
        || !/^[a-f0-9]{64}$/u.test(details.sha256 ?? "")
        || !Number.isSafeInteger(details.width) || details.width < 1 || details.width > 50_000
        || !Number.isSafeInteger(details.height) || details.height < 1 || details.height > 50_000
        || (name !== "photo" && (details.width !== width || details.height !== height || details.fps !== fps
          || !Number.isSafeInteger(details.durationMs) || Math.abs(details.durationMs - input.skyFrames * 1000 / fps) > 34))) {
        await this.removeClockStaging(input);
        return this.fail(id, "A requested Clock Scene export did not match the render.", clockSceneTemplate);
      }
    }
    const objects = await Promise.all(specs.map(({ name }) => this.r2.stat(input.keys[name])));
    if (specs.some(({ details, mimeType }, index) => objects[index]?.byte_size !== details.bytes || objects[index].mime_type !== mimeType)) {
      await this.removeClockStaging(input);
      return this.fail(id, "A Clock Scene export could not be verified in Files.", clockSceneTemplate);
    }
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id, clockSceneTemplate, true);
      if (!terminal.has(row.status)) {
        const filename = input.title.replace(/[\\/\p{Cc}]/gu, "-").slice(0, 160);
        const stem = `${filename}-clock-${input.contentId}-r${input.revision}`;
        const registered = Object.fromEntries(specs.map(({ name, mimeType, details }) => {
          const storagePath = input.keys[name];
          const file = this.ledger.r2FileByKey(this.r2.bucket, storagePath) ?? this.ledger.registerFile({
            storagePath, storageProvider: "r2", storageBucket: this.r2.bucket,
            originalFilename: name === "video" ? `${stem}.mp4` : `${stem}-${clockExtraOutputs[name].filename}`,
            mimeType, mediaKind: name === "photo" ? "image" : "video", sha256: details.sha256, byteSize: details.bytes,
            durationMs: details.durationMs, width: details.width, height: details.height,
          });
          if (row.content_id != null) linkContentFile(database, row.content_id, file.fileId, "export");
          return [name, file.fileId];
        }));
        const { video: fileId, ...outputFiles } = registered;
        const now = new Date(this.now()).toISOString();
        if (row.content_id != null) {
          database.prepare(`
            UPDATE content_items SET primary_file_id = ?, updated_at_utc = ? WHERE content_id = ?
             AND CAST(JSON_VALUE(clock_scene_edit_json, '$.revision') AS UNSIGNED) = ?
          `).run(fileId, now, row.content_id, input.revision);
        }
        database.prepare(`
          UPDATE video_jobs SET status = 'complete', output_file_id = ?, input_json = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?
        `).run(fileId, JSON.stringify({ ...input, outputFiles }), now, now, id);
        this.recordEvent(id, "completed", "Clock Scene exports saved", "complete",
          { fileId, outputFiles, revision: input.revision }, fileId, clockSceneTemplate);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    await this.removeClockStaging(input);
    return publicJob(this.row(id, clockSceneTemplate));
  }

  async finishStory(id, input, result) {
    const { width, height, durationMs, video, cover } = result ?? {};
    const expected = sessionDimensions(input.orientation, input.resolution);
    const expectedDuration = input.range ? input.range.endMs - input.range.startMs : input.render?.durationMs;
    if (result?.version !== 1 || result.requestId !== input.requestId || !input.render
      || width !== expected.width || height !== expected.height || !Number.isSafeInteger(durationMs)
      || Math.abs(durationMs - expectedDuration) > 100
      || !Number.isSafeInteger(video?.bytes) || video.bytes < 1 || video.bytes >= 512 * 1024 ** 2
      || !/^[a-f0-9]{64}$/u.test(video.sha256 ?? "")
      || !Number.isSafeInteger(cover?.bytes) || cover.bytes < 1 || cover.bytes > 20 * 1024 ** 2
      || !/^[a-f0-9]{64}$/u.test(cover.sha256 ?? "")) {
      return this.fail(id, "The story output did not match its render manifest.", storyTemplate);
    }
    const [object, coverObject] = await Promise.all([this.r2.stat(input.keys.video), this.r2.stat(input.keys.cover)]);
    if (object?.byte_size !== video.bytes || object.mime_type !== "video/mp4"
      || coverObject?.byte_size !== cover.bytes || coverObject.mime_type !== "image/png") {
      throw inputError("The story MP4 or cover could not be verified in Files.", 502);
    }
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id, storyTemplate, true);
      if (!terminal.has(row.status)) {
        const base = input.title.replace(/[\\/\p{Cc}]/gu, "-").slice(0, 170);
        const size = input.resolution && input.resolution !== 1080 ? `-${input.resolution}p` : "";
        const filename = input.range ? `${base}-preview-${input.range.startMs}-${input.range.endMs}${size}` : `${base}${size}`;
        const file = this.ledger.r2FileByKey(this.r2.bucket, input.keys.video) ?? this.ledger.registerFile({
          storagePath: input.keys.video, storageProvider: "r2", storageBucket: this.r2.bucket,
          originalFilename: `${filename}.mp4`, mimeType: "video/mp4", mediaKind: "video",
          sha256: video.sha256, byteSize: video.bytes, durationMs, width, height,
        });
        const coverFile = this.ledger.r2FileByKey(this.r2.bucket, input.keys.cover) ?? this.ledger.registerFile({
          storagePath: input.keys.cover, storageProvider: "r2", storageBucket: this.r2.bucket,
          originalFilename: `${filename}-cover.png`, mimeType: "image/png", mediaKind: "image",
          sha256: cover.sha256, byteSize: cover.bytes, width, height,
        });
        if (row.content_id != null) {
          linkContentFile(database, row.content_id, file.fileId, "export");
          linkContentFile(database, row.content_id, coverFile.fileId, "cover");
        }
        const now = new Date(this.now()).toISOString();
        database.prepare(`UPDATE video_jobs SET status = 'complete', output_file_id = ?, error_text = NULL,
          input_json = JSON_SET(input_json, '$.coverFileId', ?), completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?`)
          .run(file.fileId, coverFile.fileId, now, now, id);
        this.recordEvent(id, "completed", "Story video saved", "complete",
          { fileId: file.fileId, coverFileId: coverFile.fileId, revision: input.revision }, file.fileId, storyTemplate);
      }
      const job = publicJob(this.row(id, storyTemplate));
      database.exec("COMMIT");
      return job;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  async finishShort(id, input, result) {
    if (input.matteLayers) return this.finishMatteLayers(id, input, result);
    const { width, height, durationMs, video, core } = result ?? {};
    const captionsOnly = input.outputFormat === captionFormat;
    const isMatte = Boolean(input.matteMetric || input.mattePattern);
    const mimeType = captionsOnly ? captionMime : "video/mp4";
    const validVideoBytes = (file) => Number.isSafeInteger(file?.bytes) && file.bytes > 0
      && file.bytes <= (captionsOnly ? maxCaptionBytes : 512 * 1024 ** 2 - 1) && /^[a-f0-9]{64}$/u.test(file.sha256 ?? "");
    const requestedClips = input.clipRequests ?? [];
    const scrollingCredits = isScrollingCreditsCaption(input.captionStyle);
    const silentOverlay = scrollingCredits || input.captionStyle === "rgb-typing";
    const clips = input.voiceFileId || silentOverlay ? result?.clips : [];
    const clipReceiptsMatch = Array.isArray(clips) && clips.length === requestedClips.length
      && requestedClips.every(({ sourceFileId, kind }, index) => {
        const clip = clips[index];
        return clip?.sourceFileId === sourceFileId && Number.isSafeInteger(clip.durationMs)
          && Math.abs(clip.durationMs - (input.endMs - input.startMs)) <= (kind === "audio" ? 34 : 150)
          && Number.isSafeInteger(clip.bytes) && clip.bytes > 0 && clip.bytes <= maxCaptionBytes
          && /^[a-f0-9]{64}$/u.test(clip.sha256 ?? "")
          && (kind === "audio" || [clip.width, clip.height].every((size) => Number.isSafeInteger(size) && size > 0));
      });
    const expected = sessionDimensions(input.orientation, input.resolution);
    const dimensionsMatch = width === expected.width && height === expected.height;
    if (result?.version !== 1 || result.requestId !== input.requestId || result.startMs !== input.startMs || result.endMs !== input.endMs
      || !dimensionsMatch || !Number.isSafeInteger(durationMs)
      || Math.abs(durationMs - (input.endMs - input.startMs)) > (captionsOnly ? 34 : 150)
      || (captionsOnly && result.format !== captionFormat)
      || (input.highlightColor && result.highlightColor !== input.highlightColor)
      || (input.guitarString && (result.guitarString?.fontSizePercent !== input.guitarString.fontSizePercent
        || result.guitarString?.spacing !== input.guitarString.spacing))
      || (input.voiceFileId && result.hasVoice !== true)
      || (isMatte && (result.matteMetric !== input.matteMetric || result.mattePattern !== input.mattePattern
        || result.format !== input.outputFormat || result.hasAudio !== true))
      || (input.matteStripes && result.stripeCount !== matteStripeLabels(input.matteStripes).length)
      || (input.keys.core && (!validVideoBytes(core) || core.width !== width || core.height !== height
        || !Number.isSafeInteger(core.durationMs) || Math.abs(core.durationMs - durationMs) > 34 || core.hasAudio !== true))
      || (silentOverlay && result.hasVoice !== false) || !clipReceiptsMatch
      || !validVideoBytes(video)) {
      return this.fail(id, "The render did not match the requested format or range.", shortTemplate);
    }
    const object = await this.r2.stat(input.keys.video);
    if (object?.byte_size !== video.bytes || (captionsOnly && object.mime_type !== captionMime)
      || (isMatte && !captionsOnly && object.mime_type !== "video/mp4")) {
      throw inputError("The rendered file could not be verified in R2.", 502);
    }
    if (input.keys.core) {
      const coreObject = await this.r2.stat(input.keys.core);
      if (coreObject?.byte_size !== core.bytes || coreObject.mime_type !== mimeType) {
        throw inputError("The flame core matte could not be verified in R2.", 502);
      }
    }
    for (const [index, { key, kind }] of requestedClips.entries()) {
      const object = await this.r2.stat(key);
      if (object?.byte_size !== clips[index].bytes || object.mime_type !== clipMime[kind]) {
        throw inputError("A matching clip could not be verified in R2.", 502);
      }
    }
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id, shortTemplate, true);
      if (!terminal.has(row.status)) {
        const stem = isMatte ? audioAnalysisStem(input.sourceFilename)
          : input.sourceFilename.replace(/\.mp4$/iu, "").slice(0, 175) || "recording";
        const captionPrefix = input.mattePattern ? `matte-${input.mattePattern}${input.keys.core ? "-body" : ""}`
          : input.matteMetric ? `matte-${input.matteMetric}`
          : input.captionStyle && input.captionStyle !== "cartoonish" ? `captions-${input.captionStyle}` : "captions";
        const size = input.resolution && input.resolution !== 1080 ? `-${input.resolution}p` : "";
        const originalFilename = isMatte
          ? `${captionPrefix}-${input.matteFormat}-${stem}-${input.startMs}-${input.endMs}${size}.${captionsOnly ? "mov" : "mp4"}`
          : captionsOnly
          ? `${captionPrefix}-${stem}-${input.startMs}-${input.endMs}${size}.mov`
          : `${stem}-short-${input.startMs}-${input.endMs}.mp4`;
        const register = (storagePath, originalFilename, payload, durationMs) => {
          const file = this.ledger.r2FileByKey(this.r2.bucket, storagePath) ?? this.ledger.registerFile({
            storagePath, storageProvider: "r2", storageBucket: this.r2.bucket,
            originalFilename, mimeType, mediaKind: "video", sha256: payload.sha256, byteSize: payload.bytes, durationMs, width, height,
          });
          if (row.content_id != null) linkContentFile(database, row.content_id, file.fileId, "export");
          return file;
        };
        const file = register(input.keys.video, originalFilename, video, durationMs);
        if (input.keys.core) {
          const coreFile = register(input.keys.core, originalFilename.replace(/^matte-flame-body-/u, "matte-flame-core-"), core, core.durationMs);
          const matteOutputs = [{ layer: "body", fileId: file.fileId }, { layer: "core", fileId: coreFile.fileId }];
          database.prepare("UPDATE video_jobs SET input_json = JSON_SET(input_json, '$.matteOutputs', JSON_EXTRACT(?, '$')) WHERE video_job_id = ?")
            .run(JSON.stringify(matteOutputs), id);
        }
        const clipOutputs = requestedClips.map(({ sourceFileId, kind, sourceFilename, key }, index) => {
          const clip = clips[index];
          const base = sourceFilename.replace(/\.[^.]+$/u, "").slice(0, 170);
          const filename = `${base}-clip-${input.startMs}-${input.endMs}.${kind === "audio" ? "wav" : "mp4"}`;
          const output = this.ledger.r2FileByKey(this.r2.bucket, key) ?? this.ledger.registerFile({
            storagePath: key, storageProvider: "r2", storageBucket: this.r2.bucket,
            originalFilename: filename, mimeType: clipMime[kind], mediaKind: kind,
            sha256: clip.sha256, byteSize: clip.bytes, durationMs: clip.durationMs,
            ...(kind === "video" && { width: clip.width, height: clip.height }),
          });
          if (row.content_id != null) linkContentFile(database, row.content_id, output.fileId, "export");
          return { fileId: output.fileId, sourceFileId, kind, filename };
        });
        if (clipOutputs.length) {
          database.prepare("UPDATE video_jobs SET input_json = JSON_SET(input_json, '$.clipOutputs', JSON_EXTRACT(?, '$')) WHERE video_job_id = ?")
            .run(JSON.stringify(clipOutputs), id);
        }
        const now = new Date(this.now()).toISOString();
        database.prepare(`UPDATE video_jobs SET status = 'complete', output_file_id = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?`).run(file.fileId, now, now, id);
        this.recordEvent(id, "completed", isMatte ? "Audio matte saved" : captionsOnly ? "Caption overlay saved" : "3D speech short saved", "complete",
          { fileId: file.fileId, sourceFileId: input.sourceFileId, startMs: input.startMs, endMs: input.endMs, clipOutputs }, file.fileId, shortTemplate);
      }
      const job = publicJob(this.row(id, shortTemplate));
      database.exec("COMMIT");
      return job;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  async finishMatteLayers(id, input, result) {
    const { startMs, endMs, resolution, orientation, matteLayers, matteLayerKeys, matteFormat, outputFormat } = input;
    const duration = endMs - startMs;
    const { width, height } = sessionDimensions(orientation, resolution);
    const alpha = outputFormat === captionFormat;
    const mimeType = alpha ? captionMime : "video/mp4";
    const validMedia = (item, file) => item?.width === width && item.height === height && item.hasAudio === true
      && Number.isSafeInteger(item.durationMs) && Math.abs(item.durationMs - duration) <= (alpha ? 34 : 150)
      && Number.isSafeInteger(file?.bytes) && file.bytes > 0 && file.bytes <= (alpha ? maxCaptionBytes : 512 * 1024 ** 2 - 1)
      && /^[a-f0-9]{64}$/u.test(file.sha256 ?? "");
    const receipts = result?.layers;
    if (result?.version !== 1 || result.requestId !== input.requestId || result.startMs !== startMs || result.endMs !== endMs
      || !Array.isArray(receipts) || receipts.length !== matteLayers.length || !matteLayers.every(({ pattern, stripes }, index) => {
        const item = receipts[index];
        return item?.mattePattern === pattern && item.format === outputFormat && validMedia(item, item.video)
          && (pattern !== "flame" || validMedia(item.core, item.core) && Math.abs(item.core.durationMs - item.durationMs) <= 34)
          && (!stripes || item.stripeCount === matteStripeLabels(stripes).length);
      })) {
      return this.fail(id, "The mattes did not match the requested patterns, format, or range.", shortTemplate);
    }
    const outputs = matteLayers.flatMap(({ pattern }, index) => {
      const keys = matteLayerKeys[index];
      const item = receipts[index];
      const video = { ...item.video, storagePath: keys.video, pattern, index, durationMs: item.durationMs, layer: keys.core ? "body" : "matte" };
      return keys.core ? [video, { ...item.core, storagePath: keys.core, pattern, index, layer: "core" }] : [video];
    });
    await Promise.all(outputs.map(async ({ storagePath, bytes }) => {
      const object = await this.r2.stat(storagePath);
      if (object?.byte_size !== bytes || object.mime_type !== mimeType) {
        throw inputError("A rendered matte could not be verified in R2.", 502);
      }
    }));
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id, shortTemplate, true);
      if (!terminal.has(row.status)) {
        const stem = audioAnalysisStem(input.sourceFilename);
        const extension = alpha ? "mov" : "mp4";
        const size = resolution && resolution !== 1080 ? `-${resolution}p` : "";
        const files = outputs.map(({ storagePath, pattern, index, durationMs, layer, sha256, bytes }) => {
          const name = `matte-${pattern}-${index + 1}${layer === "matte" ? "" : `-${layer}`}`;
          const originalFilename = `${name}-${matteFormat}-${stem}-${startMs}-${endMs}${size}.${extension}`;
          const file = this.ledger.r2FileByKey(this.r2.bucket, storagePath) ?? this.ledger.registerFile({
            storagePath, storageProvider: "r2", storageBucket: this.r2.bucket, originalFilename,
            mimeType, mediaKind: "video", sha256, byteSize: bytes, durationMs, width, height,
          });
          if (row.content_id != null) linkContentFile(database, row.content_id, file.fileId, "export");
          return { pattern, index, layer, fileId: file.fileId };
        });
        const fileId = files[0].fileId;
        const now = new Date(this.now()).toISOString();
        database.prepare(`UPDATE video_jobs SET status = 'complete', output_file_id = ?, error_text = NULL,
          input_json = JSON_SET(input_json, '$.matteOutputs', JSON_EXTRACT(?, '$')),
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?`).run(fileId, JSON.stringify(files), now, now, id);
        this.recordEvent(id, "completed", "Audio mattes saved", "complete",
          { fileId, sourceFileId: input.sourceFileId, startMs, endMs, matteOutputs: files }, fileId, shortTemplate);
      }
      const job = publicJob(this.row(id, shortTemplate));
      database.exec("COMMIT");
      return job;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  async finishScreenOcr(id, input, receipt) {
    let result;
    try {
      result = await readScreenOcr(this.r2, input, receipt);
    } catch (error) {
      const row = this.row(id, screenOcrTemplate);
      if (terminal.has(row.status)) return publicJob(row);
      if (error.statusCode === 422) return this.fail(id, error.message, screenOcrTemplate);
      throw error;
    }
    const database = this.database;
    let job;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id, screenOcrTemplate, true);
      if (!terminal.has(row.status)) {
        saveScreenOcr(database, id, input, result);
        const now = new Date(this.now()).toISOString();
        database.prepare(`UPDATE video_jobs SET status = 'complete', input_json = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?`).run(
          JSON.stringify({ ...data(row), ocr: result.summary, ocrStagingPending: true }), now, now, id);
        this.recordEvent(id, "completed", "Screen OCR saved", "complete",
          { screenFileId: input.screenFileId, snapshots: result.summary.snapshots }, input.screenFileId, screenOcrTemplate);
      }
      job = publicJob(this.row(id, screenOcrTemplate));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    if (job.status === "complete") await this.removeScreenOcrStaging(id, input);
    return job;
  }

  async removeScreenOcrStaging(id, input) {
    const removed = await Promise.allSettled(Object.values(input.keys).map((key) => this.r2.remove(key)));
    if (removed.every(({ status }) => status === "fulfilled")) {
      this.database.prepare(`UPDATE video_jobs SET input_json = JSON_REMOVE(input_json, '$.ocrStagingPending')
        WHERE video_job_id = ? AND template = ? AND status = 'complete'`).run(id, screenOcrTemplate);
    }
  }

  async finishHarmony(id, input, receipt) {
    let result;
    try {
      result = await readHarmonyResult(this.r2, input, receipt);
    } catch (error) {
      const row = this.row(id, harmonyTemplate);
      if (terminal.has(row.status)) return publicJob(row);
      if (error.statusCode === 422) return this.fail(id, error.message, harmonyTemplate);
      throw error;
    }
    const database = this.database;
    let job;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id, harmonyTemplate, true);
      if (!terminal.has(row.status)) {
        saveHarmonyMetadata(database, id, input, result);
        const now = new Date(this.now()).toISOString();
        database.prepare(`UPDATE video_jobs SET status = 'complete', input_json = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?`).run(
          JSON.stringify({ ...data(row), harmony: result.summary, harmonyStagingPending: true }), now, now, id);
        this.recordEvent(id, "completed", "Music harmony measurements saved", "complete",
          { sourceFileId: input.sourceFileId, startMs: input.startMs, endMs: input.endMs,
            frames: result.summary.frameCount, chordSegments: result.summary.chordSegments.length }, input.sourceFileId, harmonyTemplate);
      }
      job = publicJob(this.row(id, harmonyTemplate));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    if (job.status === "complete") await this.removeHarmonyStaging(id, input);
    return job;
  }

  async removeHarmonyStaging(id, input) {
    const removed = await Promise.allSettled(Object.values(input.keys).map((key) => this.r2.remove(key)));
    if (removed.every(({ status }) => status === "fulfilled")) {
      this.database.prepare(`UPDATE video_jobs SET input_json = JSON_REMOVE(input_json, '$.harmonyStagingPending')
        WHERE video_job_id = ? AND template = ? AND status = 'complete'`).run(id, harmonyTemplate);
    }
  }

  async finishAudioAnalysis(id, input, report) {
    const tools = input.tools ?? analysisTools;
    const { sourceDurationMs, audioStartMs, audioDurationMs, audioNormalization, grid, artifacts, audio, audioSourceFileId } = report ?? {};
    const duration = (value) => Number.isSafeInteger(value) && value > 0 && value <= ttlMs;
    const validFile = (file) => Number.isSafeInteger(file?.bytes) && file.bytes > 0 && file.bytes < 5 * 1024 ** 3
      && /^[a-f0-9]{64}$/u.test(file.sha256 ?? "");
    if (report?.version !== 1 || report.requestId !== input.requestId || report.sourceFileId !== input.sourceFileId
      || !duration(sourceDurationMs) || !duration(audioDurationMs) || !Number.isSafeInteger(audioStartMs)
      || !validNormalization(audioNormalization) || !validFile(audio)
      || grid?.hopMs !== 64 || grid.rowBytes !== 128 || !Number.isSafeInteger(grid.frameCount)
      || grid.frameCount < 1 || grid.frameCount > 1_350_000
      || Math.abs(grid.frameCount - Math.ceil(audioDurationMs / grid.hopMs)) > 1
      || Object.keys(artifacts ?? {}).length !== tools.length || !tools.every((tool) => {
        const file = artifacts?.[tool];
        return validFile(file) && Number.isSafeInteger(file.frameDataOffset) && file.frameDataOffset > 0 && file.frameDataOffset <= 4096
          && file.bytes === file.frameDataOffset + grid.frameCount * grid.rowBytes + 3;
      })) return this.fail(id, "The worker returned an invalid audio analysis receipt.", analysisTemplate);

    const timing = { sourceDurationMs, audioStartMs, audioDurationMs };
    const reused = audioSourceFileId == null ? null : input.audioSource;
    if (audioSourceFileId != null && (!reused || audioSourceFileId !== reused.fileId || audio.bytes !== reused.bytes
      || audio.sha256 !== reused.sha256 || Object.entries(timing).some(([key, value]) => reused.timing[key] !== value))) {
      return this.fail(id, "The worker measured a different WAV than the one selected for analysis.", analysisTemplate);
    }
    if (!reused && (await this.r2.stat(input.keys.audio))?.byte_size !== audio.bytes) {
      throw inputError("The normalized audio could not be verified in R2.", 502);
    }
    const job = await this.storeAudioMeasurements(id, input, grid, artifacts, timing, (row, stem) => {
      if (reused) {
        const file = this.ledger.file(reused.fileId);
        if (!file || file.purged_at_utc || file.storage_bucket !== this.r2.bucket || file.storage_provider !== "r2"
          || file.sha256 !== reused.sha256 || Number(file.byte_size) !== reused.bytes) {
          throw inputError("The analyzed WAV is no longer available.", 409);
        }
        if (row.content_id != null) linkContentFile(this.database, row.content_id, reused.fileId, "extracted_audio");
        return { audioFileId: reused.fileId, audioNormalization, timing };
      }
      const file = this.ledger.r2FileByKey(this.r2.bucket, input.keys.audio) ?? this.ledger.registerFile({
        storagePath: input.keys.audio, storageProvider: "r2", storageBucket: this.r2.bucket,
        originalFilename: `${stem}-normalized-audio.wav`,
        mimeType: "audio/wav", mediaKind: "audio", byteSize: audio.bytes, sha256: audio.sha256, durationMs: audioDurationMs,
      });
      if (row.content_id != null) linkContentFile(this.database, row.content_id, file.fileId, "extracted_audio");
      this.database.prepare("UPDATE files SET duration_ms = ? WHERE file_id = ? AND duration_ms IS NULL")
        .run(sourceDurationMs, input.sourceFileId);
      return { audioFileId: file.fileId, audioNormalization, timing };
    });
    await this.removeAudioStaging(id, input);
    return job;
  }

  async migrateAudioAnalysis(id) {
    const running = this.refreshing.get(id);
    if (running) return running;
    const migration = this.moveAudioAnalysisToMetadata(id).finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, migration);
    return migration;
  }

  async moveAudioAnalysisToMetadata(id) {
    const row = this.row(id, analysisTemplate);
    const saved = this.analysisFiles(row);
    if (!saved) throw inputError("Saved audio measurements are unavailable.", 404);
    const { input, files } = saved;
    if (input.analysis.storage === "metadata") {
      if (input.audioStagingPending) await this.removeAudioStaging(id, input);
      return publicJob(row);
    }
    const { grid, artifacts } = input.analysis;
    const legacy = Object.fromEntries(analysisTools.map((tool) => {
      const file = files[tool];
      const bytes = Number(file.byte_size);
      if (file.storage_path !== input.keys[tool] || file.mime_type !== "application/json"
        || !/^[a-f0-9]{64}$/u.test(file.sha256 ?? "")
        || bytes !== artifacts[tool].frameDataOffset + grid.frameCount * grid.rowBytes + 3) {
        throw inputError("The original analysis files could not be verified.", 409);
      }
      return [tool, { ...artifacts[tool], bytes, sha256: file.sha256 }];
    }));
    const job = await this.storeAudioMeasurements(id, input, grid, legacy, input.timing, () => {
      const active = this.database.prepare(`
        SELECT video_job_id FROM video_jobs WHERE template = ? AND status IN ('preparing', 'rendering')
          AND JSON_VALUE(input_json, '$.analysisJobId') = ? LIMIT 1 FOR UPDATE
      `).get(shortTemplate, id);
      if (active) throw inputError("Wait for the active short render to finish before moving its analysis.", 409);
      const now = new Date(this.now()).toISOString();
      const retire = this.database.prepare(`UPDATE files SET purged_at_utc = ?, updated_at_utc = ? WHERE file_id = ?
        AND storage_provider = 'r2' AND storage_bucket = ? AND storage_path = ? AND purged_at_utc IS NULL`);
      for (const tool of analysisTools) {
        if (retire.run(now, now, artifacts[tool].fileId, this.r2.bucket, input.keys[tool]).changes !== 1) {
          throw inputError("An analysis file changed. Reload Director and try again.", 409);
        }
      }
      return { audioFileId: input.audioFileId };
    }, { legacy: true });
    await this.removeAudioStaging(id, input);
    return job;
  }

  async removeAudioStaging(id, input) {
    const removed = await Promise.allSettled([...analysisTools, "receipt"].filter((key) => input.keys[key])
      .map((key) => this.r2.remove(input.keys[key])));
    if (removed.every(({ status }) => status === "fulfilled")) {
      this.database.prepare(`UPDATE video_jobs SET input_json = JSON_REMOVE(input_json, '$.audioStagingPending')
        WHERE video_job_id = ? AND template = ? AND status = 'complete'`).run(id, analysisTemplate);
    }
  }

  async storeAudioMeasurements(id, input, grid, artifacts, timing, saveAudio, { legacy = false } = {}) {
    const tools = analysisTools.filter((tool) => artifacts[tool]);
    const directory = await mkdtemp(join(tmpdir(), "director-audio-metadata-"));
    const database = this.database;
    try {
      const staged = {};
      for (const tool of tools) {
        staged[tool] = await stageAudioMeasurements(this.r2, input.keys[tool], join(directory, tool),
          artifacts[tool], tool, input, grid, timing.audioStartMs);
      }
      database.exec("START TRANSACTION");
      try {
        const row = this.row(id, analysisTemplate, true);
        const previous = data(row);
        if (legacy ? row.status === "complete" && previous.analysis?.storage !== "metadata" : !terminal.has(row.status)) {
          const stem = audioAnalysisStem(input.sourceFilename);
          const audio = saveAudio(row, stem);
          for (const tool of tools) saveAudioMeasurements(database, id, input.sourceFileId, stem, tool, staged[tool]);
          const analysis = { grid, storage: "metadata", artifacts: Object.fromEntries(tools.map((tool) => {
            const { bytes, columns, frameDataOffset } = staged[tool];
            return [tool, { bytes, columns, frameDataOffset }];
          })) };
          const now = new Date(this.now()).toISOString();
          database.prepare(`UPDATE video_jobs SET status = 'complete', output_file_id = ?, input_json = ?, error_text = NULL,
            completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?`).run(audio.audioFileId,
            JSON.stringify({ ...previous, ...audio, analysis, audioStagingPending: true }), row.completed_at_utc ?? now, now, id);
          this.recordEvent(id, "completed", legacy ? "Audio measurements moved to metadata" : "Audio measurement tracks saved", "complete",
            { sourceFileId: input.sourceFileId, audioFileId: audio.audioFileId, timing, tools }, input.sourceFileId, analysisTemplate);
        }
        const job = publicJob(this.row(id, analysisTemplate));
        database.exec("COMMIT");
        return job;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      const current = this.row(id, analysisTemplate);
      if (data(current).analysis?.storage === "metadata") return publicJob(current);
      throw error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

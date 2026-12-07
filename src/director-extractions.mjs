import { createHash } from "node:crypto";
import { currentPersonId } from "./person-context.mjs";
import { linkContentFile } from "./content-files.mjs";
import { validateTranscription } from "./director-tracks.mjs";

const template = "director-extraction-v1";
const transcriptTemplate = "director-transcription-v1";
const syncTemplate = "director-keyboard-sync-v1";
const jobKinds = { [template]: "extraction", [transcriptTemplate]: "transcription", [syncTemplate]: "keyboard sync" };
const templateFor = (type) => type === "sync" ? syncTemplate : type ? transcriptTemplate : template;

function vocabularyTerms(terms) {
  if (!Array.isArray(terms) || terms.length > 40 || terms.some((term) =>
    typeof term !== "string" || !term.trim() || term.length > 100 || /[\p{Cc}]/u.test(term))
    || terms.join(", ").length > 500) throw inputError("Use up to 40 preferred terms and 500 characters.");
  return [...new Set(terms.map((term) => term.trim()))];
}
const maxAudioBytes = 4 * 1024 ** 3;
const audioMimeTypes = ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a"];
const maxSourceBytes = 32 * 1024 ** 3;
const terminal = new Set(["complete", "error", "cancelled"]);
const activeRemote = new Set(["IN_QUEUE", "IN_PROGRESS"]);
const outputTypes = { face: "video/mp4", audio: "audio/wav", receipt: "application/json", transcript: "application/json" };
const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const runIdPattern = /^[a-z0-9_-]{1,160}$/iu;
const executionTimeoutMs = 60 * 60 * 1000;
const ttlMs = 24 * 60 * 60 * 1000;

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

function publicSyncJob(row) {
  const input = data(row);
  const sync = input.keyboardSync ?? input;
  return {
    id: Number(row.video_job_id), status: row.status, sourceFileId: input.sourceFileId, sourceFilename: input.sourceFilename,
    createdAt: row.created_at_utc, error: row.error_text ?? sync.syncError ?? null, trackId: sync.trackId,
    trackRevision: sync.trackRevision, matches: sync.matches ?? null, sourceDurationMs: sync.sourceDurationMs ?? null,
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

function publicJob(row) {
  const input = data(row);
  const common = {
    id: Number(row.video_job_id), status: row.status, sourceFileId: input.sourceFileId,
    sourceFilename: input.sourceFilename, createdAt: row.created_at_utc, error: row.error_text ?? null,
  };
  const outputId = row.output_file_id == null ? null : Number(row.output_file_id);
  if (row.template === syncTemplate) return publicSyncJob(row);
  if (row.template === transcriptTemplate) {
    return { ...common, transcriptFileId: outputId, trackId: input.trackId ?? null, wordCount: input.wordCount ?? null };
  }
  return {
    ...common, crop: input.crop, faceFileId: outputId,
    audioFileId: input.audioFileId ?? null, timing: input.timing ?? null, trackId: input.trackId ?? null,
    transcriptionError: input.transcriptionError ?? null,
  };
}

function errorSummary(error, label = "extraction") {
  const fallback = `The remote ${label} failed.`;
  return /https?:\/\//iu.test(error?.message ?? "") ? fallback : String(error?.message || fallback).slice(0, 250);
}

function validateReceipt(report, input) {
  const { crop, requestId } = input;
  if (report?.version !== 1 || report.requestId !== requestId || report.width !== crop.width || report.height !== crop.height
    || !["sourceDurationMs", "faceDurationMs", "audioDurationMs"].every((field) =>
      Number.isSafeInteger(report[field]) && report[field] > 0 && report[field] <= ttlMs)
    || !["videoStartMs", "audioStartMs", "downloadMs", "extractMs"].every((field) => Number.isSafeInteger(report[field]))
    || !["face", "audio"].every((field) => Number.isSafeInteger(report[field]?.bytes)
      && report[field].bytes > 0 && report[field].bytes < 5 * 1024 ** 3
      && /^[a-f0-9]{64}$/u.test(report[field].sha256 ?? ""))) {
    throw new Error("The extraction receipt did not match the submitted job.");
  }
  return report;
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
  constructor({ store, ledger, tracks, r2, runpod, runpodGpu, runpodForEndpoint, now = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.tracks = tracks;
    this.r2 = r2;
    this.runpod = runpod;
    this.runpodGpu = runpodGpu;
    this.runpodForEndpoint = runpodForEndpoint;
    this.now = now;
    this.refreshing = new Map();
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
      SELECT * FROM video_jobs WHERE video_job_id = ? AND renderer = 'other' AND template = ?
      ${lock ? "FOR UPDATE" : ""}
    `).get(id, jobTemplate);
    if (!row) throw inputError("Director job was not found.", 404);
    return row;
  }

  list(contentId = null, transcription = false) {
    const id = contentId === null ? null : Number(contentId);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) throw inputError("Invalid content ID.");
    if (transcription === "sync") return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND content_id = ?
        AND (template = ? OR (template = ? AND JSON_VALUE(input_json, '$.keyboardSync.trackId') IS NOT NULL))
      ORDER BY video_job_id DESC LIMIT 30
    `).all(id, syncTemplate, template).map(publicSyncJob);
    return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ?
      ${id === null ? "" : "AND content_id = ?"}
      ORDER BY video_job_id DESC LIMIT 30
    `).all(...(id === null ? [template] : [templateFor(transcription), id])).map(publicJob);
  }

  sources() {
    return this.database.prepare(`
      SELECT file_id, original_filename FROM files
      WHERE media_kind = 'video' AND mime_type = 'video/mp4' AND storage_provider = 'r2'
        AND storage_bucket = ? AND purged_at_utc IS NULL AND byte_size BETWEEN 1 AND ?
      ORDER BY file_id DESC LIMIT 100
    `).all(this.r2.bucket, maxSourceBytes).map((file) => ({
      fileId: Number(file.file_id), originalFilename: file.original_filename,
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
      SELECT video_job_id, template FROM video_jobs WHERE renderer = 'other' AND template IN (?, ?, ?)
        AND status IN ('preparing', 'rendering') ORDER BY video_job_id
    `).all(template, transcriptTemplate, syncTemplate).map((row) => ({
      id: Number(row.video_job_id), transcription: row.template === syncTemplate ? "sync" : row.template === transcriptTemplate,
    }));
  }

  recordEvent(id, type, name, status, payload, primaryFileId = null, jobTemplate = template) {
    return this.ledger.append({
      type: `video.${jobKinds[jobTemplate].replace(" ", "-")}.${type}`, name, status,
      actorType: type === "requested" ? "user" : "service",
      actorName: type === "requested" ? "web" : "RunPod",
      channel: "web", subjectType: "video_job", subjectId: String(id),
      primaryFileId, payload,
    });
  }

  async create({ requestId, sourceFileId, contentId = null, crop: rawCrop, transcribe = false, vocabulary: rawVocabulary = [], keyboardTrackId = null } = {}) {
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
    const crop = validateDirectorCrop(rawCrop);
    const vocabulary = transcribe ? vocabularyTerms(rawVocabulary) : [];
    const find = () => this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.requestId')) = ?
      ORDER BY video_job_id DESC LIMIT 1
    `).get(template, requestId);
    const replay = (existing) => {
      const input = data(existing);
      if (input.sourceFileId !== sourceFileId || (existing.content_id == null ? null : Number(existing.content_id)) !== contentId
        || JSON.stringify(input.crop) !== JSON.stringify(crop) || Boolean(input.transcribe) !== transcribe
        || (input.keyboardSync?.trackId ?? null) !== keyboardTrackId
        || JSON.stringify(input.vocabulary ?? []) !== JSON.stringify(vocabulary)) {
        throw inputError("This extraction request ID belongs to another crop.", 409);
      }
      return publicJob(existing);
    };
    const existing = find();
    if (existing) return replay(existing);
    const worker = this.workerForSubmission(transcribe);
    const keyboardSync = keyboardTrackId == null ? null : await this.syncPatterns(contentId, keyboardTrackId);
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
    const keys = { face: `${prefix}/face.mp4`, audio: `${prefix}/audio.wav`, receipt: `${prefix}/result.json` };
    if (transcribe) keys.transcript = `${prefix}/transcript.json`;
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, ...signed] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      ...Object.entries(keys).map(([name, key]) => this.r2.signUpload(key, { contentType: outputTypes[name], expiresInSeconds })),
    ]);
    const alreadyCreated = find();
    if (alreadyCreated) return replay(alreadyCreated);
    const input = { version: 1, requestId, sourceFileId, sourceFilename: source.original_filename || `recording-${sourceFileId}.mp4`,
      crop, keys, transcribe, vocabulary, providerEndpointId: worker.endpointId, ...(keyboardSync && { keyboardSync }), requestedAtMs: this.now() };
    const database = this.database;
    const now = new Date(this.now()).toISOString();
    let id;
    database.exec("START TRANSACTION");
    try {
      if (contentId !== null && !database.prepare(`
        SELECT content_id FROM content_items WHERE content_id = ? AND primary_file_id = ?
          AND content_type IN ('video_promo', 'video_personal', 'video_tutorial')
      `).get(contentId, sourceFileId)) throw inputError("Attach this recording to the Library video before extracting.", 409);
      const row = database.prepare(`
        INSERT INTO video_jobs (renderer, template, status, input_json, started_at_utc, content_id)
        VALUES ('other', ?, 'preparing', ?, ?, ?) RETURNING video_job_id
      `).get(template, JSON.stringify(input), now, contentId);
      id = Number(row.video_job_id);
      const event = this.recordEvent(id, "requested", "Media extraction requested", "queued", { sourceFileId, crop, transcribe }, sourceFileId);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return this.submit(id, input, {
      version: 1, task: transcribe ? "session.extract-and-transcribe" : "session.extract", requestId, sourceFileId, sourceBytes, sourceUrl, crop, vocabulary,
      ...(keyboardSync && { syncPatterns: keyboardSync.patterns }),
      outputUrls: Object.fromEntries(Object.keys(keys).map((name, index) => [name, signed[index].url])),
    }, template, now, worker);
  }

  async transcribe({ requestId, contentId, sourceFileId, vocabulary: rawVocabulary = [] } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId].every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError("A Library video, audio file, and transcription request ID are required.");
    }
    const database = this.database;
    const vocabulary = vocabularyTerms(rawVocabulary);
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
      SELECT input_json FROM video_jobs WHERE renderer = 'other' AND template = ? AND status = 'complete'
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.audioFileId')) AS UNSIGNED) = ?
      ORDER BY content_id = ? DESC, video_job_id DESC LIMIT 1
    `).get(template, sourceFileId, contentId);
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
          AND content_type IN ('video_promo', 'video_personal', 'video_tutorial') FOR UPDATE
      `).get(contentId)) throw inputError("Library video was not found.", 404);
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
    if (!patterns.first.length || !patterns.last.length) {
      throw inputError(patterns.marked
        ? "Two completed marked sync sequences with at least three usable Space taps each are needed. Enter missing sync points manually."
        : "Could not find repeated tap patterns near both capture ends. Enter sync points manually.");
    }
    return { trackId, trackRevision: track.revision, patterns };
  }

  async sync({ requestId, contentId, sourceFileId, trackId } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || ![contentId, sourceFileId, trackId].every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw inputError("Choose a recording and keyboard track.");
    }
    const worker = this.workerForSubmission(false);
    const content = this.database.prepare("SELECT primary_file_id FROM content_items WHERE content_id = ?").get(contentId);
    if (Number(content?.primary_file_id) !== sourceFileId) throw inputError("Select the current recording.", 409);
    const { patterns, trackRevision } = await this.syncPatterns(contentId, trackId);
    const audioJob = this.database.prepare(`
      SELECT input_json FROM video_jobs WHERE template = ? AND status = 'complete' AND content_id = ?
        AND JSON_VALUE(input_json, '$.sourceFileId') = ? ORDER BY video_job_id DESC LIMIT 1
    `).get(template, contentId, sourceFileId);
    const extracted = audioJob && data(audioJob);
    const audio = extracted?.audioFileId && this.ledger.file(extracted.audioFileId);
    const audioOffsetMs = audio?.storage_provider === "r2" && !audio.purged_at_utc && audio.storage_bucket === this.r2.bucket
      ? extracted.timing?.audioStartMs : null;
    const source = Number.isSafeInteger(audioOffsetMs) ? audio : this.ledger.file(sourceFileId);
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
      trackId, trackRevision, patterns, providerEndpointId: worker.endpointId, keys: { receipt: key }, requestedAtMs: this.now() };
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
        if (previous.trackId !== trackId || previous.trackRevision !== trackRevision || previous.sourceFileId !== sourceFileId) {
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
      audioOffsetMs, sourceDurationMs: extracted?.timing?.sourceDurationMs ?? null, patterns,
      outputUrls: { receipt: receipt.url } }, syncTemplate, now, worker);
  }

  finishSync(id, input, report) {
    const now = new Date(this.now()).toISOString();
    const changed = this.database.prepare(`
      UPDATE video_jobs SET status = 'complete', input_json = ?, error_text = NULL, completed_at_utc = ?, updated_at_utc = ?
      WHERE video_job_id = ? AND status IN ('preparing', 'rendering')
    `).run(JSON.stringify({ ...input, matches: report.matches, sourceDurationMs: report.sourceDurationMs }), now, now, id);
    if (changed.changes === 1) {
      this.recordEvent(id, "completed", "Keyboard sync suggestions ready", "complete", { trackId: input.trackId }, null, syncTemplate);
    }
    return publicJob(this.row(id, syncTemplate));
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
    if (!Number.isInteger(object.byte_size) || object.byte_size < 1 || object.byte_size > 16_384) {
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
    if (terminal.has(row.status)) return publicJob(row);
    const running = this.refreshing.get(id);
    if (running) return running;
    const task = this.refresh(row).finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, task);
    return task;
  }

  async refresh(row) {
    const id = Number(row.video_job_id);
    const input = data(row);
    const transcription = row.template === syncTemplate ? "sync" : row.template === transcriptTemplate;
    const label = jobKinds[row.template];
    const verify = () => this.receipt(input, transcription);
    const finish = (receipt) => {
      if (transcription === "sync") return this.finishSync(id, input, receipt);
      return transcription ? this.finishTranscription(id, input, receipt) : this.finish(id, input, receipt);
    };
    const fail = (message) => this.fail(id, message, row.template);
    const receipt = await verify();
    if (receipt) return finish(receipt);
    let result;
    if (input.providerJobId) {
      try { result = await this.workerForStatus(input)?.status(input.providerJobId); }
      catch (error) { if (error.statusCode !== 404) throw error; }
      if (activeRemote.has(result?.status)) return publicJob(row);
    }
    if (result?.status === "COMPLETED") {
      // The upload can finish while the status request is in flight.
      const completedReceipt = await verify();
      if (completedReceipt) return finish(completedReceipt);
      return fail(result.output?.error ? errorSummary({ message: result.output.error }, label)
        : "RunPod completed the job without a result receipt in R2.");
    }
    if (result) {
      return fail(`RunPod ended the ${label} (${result.status || "unknown"}).`);
    }
    if (this.now() > input.requestedAtMs + ttlMs) return fail(`The ${label} expired without a verified result.`);
    return publicJob(row);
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
    const [face, audio] = await Promise.all(["face", "audio"].map((name) => this.r2.stat(input.keys[name])));
    if (face?.byte_size !== result.face.bytes || audio?.byte_size !== result.audio.bytes) {
      throw inputError("The extraction outputs could not be verified in R2.", 502);
    }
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
      if (result.syncMatches) {
        try {
          keyboardSync.matches = validateSyncMatches(result.syncMatches, keyboardSync.patterns, result.sourceDurationMs);
          keyboardSync.sourceDurationMs = result.sourceDurationMs;
        } catch (error) { keyboardSync.syncError = error.message; }
      } else {
        keyboardSync.syncError = typeof result.syncError === "string" ? errorSummary({ message: result.syncError }, "keyboard sync")
          : "The worker did not return keyboard sync suggestions.";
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
      const faceFile = register("face", {
        originalFilename: `${filename}-face.mp4`, mediaKind: "video",
        durationMs: result.faceDurationMs, width: result.width, height: result.height,
      });
      const audioFile = register("audio", {
        originalFilename: `${filename}-audio.wav`, mediaKind: "audio", durationMs: result.audioDurationMs,
      });
      const track = transcript ? this.tracks.saveTranscription(audioFile.fileId, `${filename} · transcript`, {
        ...transcript, sourceAudioFileId: audioFile.fileId,
        recording: { fileId: input.sourceFileId, audioStartMs: result.audioStartMs },
      }) : null;
      database.prepare("UPDATE files SET duration_ms = ? WHERE file_id = ? AND duration_ms IS NULL")
        .run(result.sourceDurationMs, input.sourceFileId);
      if (row.content_id != null) {
        linkContentFile(database, row.content_id, input.sourceFileId, "recording");
        linkContentFile(database, row.content_id, faceFile.fileId, "face_crop");
        linkContentFile(database, row.content_id, audioFile.fileId, "extracted_audio");
      }
      const timing = Object.fromEntries(["sourceDurationMs", "videoStartMs", "audioStartMs", "faceDurationMs",
        "audioDurationMs", "width", "height", "downloadMs", "extractMs"].map((field) => [field, result[field]]));
      const now = new Date(this.now()).toISOString();
      database.prepare(`
        UPDATE video_jobs SET status = 'complete', output_file_id = ?, input_json = ?, error_text = NULL,
          completed_at_utc = ?, updated_at_utc = ? WHERE video_job_id = ?
      `).run(faceFile.fileId, JSON.stringify({
        ...data(row), audioFileId: audioFile.fileId, timing, trackId: track?.id, transcriptionError, ...(keyboardSync && { keyboardSync }),
      }), now, now, id);
      this.recordEvent(id, "completed", "Face video and audio saved", "complete", {
        sourceFileId: input.sourceFileId, faceFileId: faceFile.fileId, audioFileId: audioFile.fileId, timing,
        trackId: track?.id ?? null, transcriptionError,
      }, faceFile.fileId);
      job = publicJob(this.row(id));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    if (input.keys.transcript) await this.r2.remove(input.keys.transcript).catch(() => {});
    return job;
  }
}

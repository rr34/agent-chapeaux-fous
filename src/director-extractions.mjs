import { currentPersonId } from "./person-context.mjs";
import { linkContentFile } from "./content-files.mjs";

const template = "director-extraction-v1";
const maxSourceBytes = 32 * 1024 ** 3;
const terminal = new Set(["complete", "error", "cancelled"]);
const activeRemote = new Set(["IN_QUEUE", "IN_PROGRESS"]);
const outputTypes = { face: "video/mp4", audio: "audio/wav", receipt: "application/json" };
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

function publicJob(row) {
  const input = data(row);
  return {
    id: Number(row.video_job_id), status: row.status, sourceFileId: input.sourceFileId,
    sourceFilename: input.sourceFilename, crop: input.crop, createdAt: row.created_at_utc,
    error: row.error_text ?? null, faceFileId: row.output_file_id == null ? null : Number(row.output_file_id),
    audioFileId: input.audioFileId ?? null, timing: input.timing ?? null,
  };
}

function errorSummary(error) {
  return /https?:\/\//iu.test(error?.message ?? "") ? "The remote extraction failed." :
    String(error?.message || "The remote extraction failed.").slice(0, 250);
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

export class DirectorExtractions {
  constructor({ store, ledger, r2, runpod, now = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.r2 = r2;
    this.runpod = runpod;
    this.now = now;
    this.refreshing = new Map();
  }

  get database() { return this.store.requireReady(); }

  row(id) {
    const row = this.database.prepare(`
      SELECT * FROM video_jobs WHERE video_job_id = ? AND renderer = 'other' AND template = ?
    `).get(id, template);
    if (!row) throw inputError("Extraction job was not found.", 404);
    return row;
  }

  list(contentId = null) {
    const id = contentId === null ? null : Number(contentId);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) throw inputError("Invalid content ID.");
    return this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ?
      ${id === null ? "" : "AND content_id = ?"}
      ORDER BY video_job_id DESC LIMIT 30
    `).all(...(id === null ? [template] : [template, id])).map(publicJob);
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

  pendingIds() {
    return this.database.prepare(`
      SELECT video_job_id FROM video_jobs WHERE renderer = 'other' AND template = ?
        AND status IN ('preparing', 'rendering') ORDER BY video_job_id
    `).all(template).map((row) => Number(row.video_job_id));
  }

  recordEvent(id, type, name, status, payload, primaryFileId = null) {
    return this.ledger.append({
      type: `video.extraction.${type}`, name, status,
      actorType: type === "requested" ? "user" : "service",
      actorName: type === "requested" ? "web" : "RunPod",
      channel: "web", subjectType: "video_job", subjectId: String(id),
      primaryFileId, payload,
    });
  }

  async create({ requestId, sourceFileId, contentId = null, crop: rawCrop } = {}) {
    if (!requestIdPattern.test(requestId ?? "") || !Number.isSafeInteger(sourceFileId) || sourceFileId < 1
      || (contentId !== null && (!Number.isSafeInteger(contentId) || contentId < 1))) {
      throw inputError("A source file and extraction request ID are required.");
    }
    const crop = validateDirectorCrop(rawCrop);
    const find = () => this.database.prepare(`
      SELECT * FROM video_jobs WHERE renderer = 'other' AND template = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(input_json, '$.requestId')) = ?
      ORDER BY video_job_id DESC LIMIT 1
    `).get(template, requestId);
    const replay = (existing) => {
      const input = data(existing);
      if (input.sourceFileId !== sourceFileId || (existing.content_id == null ? null : Number(existing.content_id)) !== contentId
        || JSON.stringify(input.crop) !== JSON.stringify(crop)) {
        throw inputError("This extraction request ID belongs to another crop.", 409);
      }
      return publicJob(existing);
    };
    const existing = find();
    if (existing) return replay(existing);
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
    const expiresInSeconds = 36 * 60 * 60;
    const [sourceUrl, ...signed] = await Promise.all([
      this.r2.signDownload(source.storage_path, { expiresInSeconds }),
      ...Object.entries(keys).map(([name, key]) => this.r2.signUpload(key, { contentType: outputTypes[name], expiresInSeconds })),
    ]);
    const alreadyCreated = find();
    if (alreadyCreated) return replay(alreadyCreated);
    const input = { version: 1, requestId, sourceFileId, sourceFilename: source.original_filename || `recording-${sourceFileId}.mp4`,
      crop, keys, requestedAtMs: this.now() };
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
      const event = this.recordEvent(id, "requested", "Face and audio extraction requested", "queued", { sourceFileId, crop }, sourceFileId);
      database.prepare("UPDATE video_jobs SET request_event_id = ? WHERE video_job_id = ?").run(event, id);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    let accepted;
    try {
      accepted = await this.runpod.submit({
        version: 1, task: "session.extract", requestId, sourceBytes, sourceUrl, crop,
        outputUrls: Object.fromEntries(Object.keys(keys).map((name, index) => [name, signed[index].url])),
      });
    } catch (error) {
      if (error.rejected) return this.fail(id, errorSummary(error));
      // A timed-out submit can still be accepted. Do not submit it twice.
      database.prepare("UPDATE video_jobs SET error_text = ?, updated_at_utc = ? WHERE video_job_id = ?")
        .run(errorSummary(error), now, id);
      return publicJob(this.row(id));
    }
    input.providerJobId = accepted.id;
    database.prepare("UPDATE video_jobs SET input_json = ?, status = 'rendering', updated_at_utc = ?, error_text = NULL WHERE video_job_id = ?")
      .run(JSON.stringify(input), now, id);
    this.recordEvent(id, "submitted", "Extraction sent to RunPod", "processing", { providerJobId: accepted.id });
    return publicJob(this.row(id));
  }

  async receipt(input) {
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
    return validateReceipt(JSON.parse(Buffer.concat(chunks).toString("utf8")), input);
  }

  async status(id) {
    const row = this.row(id);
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
    const receipt = await this.receipt(input);
    if (receipt) return this.finish(id, input, receipt);
    let result;
    if (input.providerJobId) {
      try { result = await this.runpod.status(input.providerJobId); }
      catch (error) { if (error.statusCode !== 404) throw error; }
      if (activeRemote.has(result?.status)) return publicJob(row);
    }
    if (result?.status === "COMPLETED") {
      // The upload can finish while the status request is in flight.
      const completedReceipt = await this.receipt(input);
      if (completedReceipt) return this.finish(id, input, completedReceipt);
    }
    if (result?.status === "COMPLETED") {
      return this.fail(id, result.output?.error ? errorSummary({ message: result.output.error })
        : "RunPod completed the job without a result receipt in R2.");
    }
    if (result) {
      return this.fail(id, `RunPod ended the extraction (${result.status || "unknown"}).`);
    }
    if (this.now() > input.requestedAtMs + ttlMs) return this.fail(id, "The extraction expired without a verified result.");
    return publicJob(row);
  }

  fail(id, message) {
    const now = new Date(this.now()).toISOString();
    const changed = this.database.prepare(`
      UPDATE video_jobs SET status = 'error', error_text = ?, completed_at_utc = ?, updated_at_utc = ?
      WHERE video_job_id = ? AND status IN ('preparing', 'rendering')
    `).run(message, now, now, id);
    if (changed.changes === 1) this.recordEvent(id, "failed", "Face and audio extraction failed", "error", { message });
    return publicJob(this.row(id));
  }

  async finish(id, input, result) {
    const [face, audio] = await Promise.all(["face", "audio"].map((name) => this.r2.stat(input.keys[name])));
    if (face?.byte_size !== result.face.bytes || audio?.byte_size !== result.audio.bytes) {
      throw inputError("The extraction outputs could not be verified in R2.", 502);
    }
    const filename = input.sourceFilename.replace(/\.mp4$/iu, "").slice(0, 175) || "recording";
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = this.row(id);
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
      `).run(faceFile.fileId, JSON.stringify({ ...data(row), audioFileId: audioFile.fileId, timing }), now, now, id);
      this.recordEvent(id, "completed", "Face video and audio saved", "complete", {
        sourceFileId: input.sourceFileId, faceFileId: faceFile.fileId, audioFileId: audioFile.fileId, timing,
      }, faceFile.fileId);
      database.exec("COMMIT");
      return publicJob(this.row(id));
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}

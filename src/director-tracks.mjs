import { createHash } from "node:crypto";
import { linkContentFile } from "./content-files.mjs";
import { reconstructKeyboardText } from "./director-keyboard-text.mjs";

export const maxDirectorTextBytes = 4 * 1024 ** 2;
const maxTrackBytes = 8 * 1024 ** 2;
const maxStoredKeyboardBytes = 64 * 1024 ** 2;
const textKinds = new Map([
  ["text", "Text source"],
  ["chat", "Chat transcript"],
  ["terminal", "Terminal transcript"],
  ["keyboard", "Keyboard capture"],
]);
const textExtensions = /\.(txt|log|json|jsonl|ndjson)$/iu;
const trackColumns = "track_id, content_id, file_id, track_kind, label, original_filename, revision, updated_at_utc";
const inContent = `(track.content_id = ? OR track.file_id IN (
  SELECT link.file_id FROM content_files_join AS link JOIN files AS file USING (file_id)
  WHERE link.content_id = ? AND file.purged_at_utc IS NULL
))`;

function invalid(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function textValue(text, limit = maxDirectorTextBytes) {
  if (typeof text !== "string" || !text.trim() || text.includes("\0") || !text.isWellFormed()) {
    throw invalid("Provide nonempty UTF-8 text.");
  }
  if (Buffer.byteLength(text) > limit) throw invalid("The text exceeds the supported size.", 413);
  return text;
}

function publicTrack(row) {
  return {
    id: Number(row.track_id), contentId: row.content_id == null ? null : Number(row.content_id),
    fileId: row.file_id == null ? null : Number(row.file_id), kind: row.track_kind,
    label: row.label, originalFilename: row.original_filename, revision: Number(row.revision),
    updatedAt: row.updated_at_utc,
    byteSize: row.source_bytes == null ? null : Number(row.source_bytes),
    durationMs: row.source_duration_ms == null ? null : Number(row.source_duration_ms),
  };
}

function keyboardCapture(events, { derive = false, edited = false } = {}) {
  if (!Array.isArray(events)) throw invalid("The working keyboard capture needs a JSON array of events.");
  let startUs = null;
  let endUs = null;
  let lastUs = 0;
  let eventCount = 0;
  for (const [index, event] of events.entries()) {
    if (!Number.isSafeInteger(event?.elapsedUs) || event.elapsedUs < 0 || typeof event.type !== "string") {
      throw invalid(`Keyboard event ${index + 1} needs a type and elapsedUs.`);
    }
    if (event.type === "session_start") startUs = event.elapsedUs;
    if (event.type === "session_end") endUs = event.elapsedUs;
    lastUs = Math.max(lastUs, event.elapsedUs);
    eventCount += 1;
  }
  if (!eventCount) throw invalid("The keyboard capture contains no events.");
  if (endUs != null && endUs < lastUs) throw invalid("The keyboard capture end precedes its last event.");
  return {
    version: 1, timebase: "keyboard_elapsed_us", startUs, endUs, lastUs, eventCount,
    ...(derive && reconstructKeyboardText(events.map((event, index) => ({ ...event, line: index + 1 })))),
    ...(edited && { events }),
  };
}

function readKeyboardLines(text) {
  const events = [];
  for (const [index, line] of text.replace(/^\uFEFF/u, "").split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { throw invalid(`Invalid keyboard JSON on line ${index + 1}.`); }
  }
  return events;
}

export function summarizeKeyboard(text) {
  return keyboardCapture(readKeyboardLines(text));
}

function textTrack(kind, source, filename) {
  if (kind === "keyboard") return keyboardCapture(readKeyboardLines(source), { derive: true });
  const parse = filename && /\.(json|jsonl|ndjson)$/iu.exec(filename);
  if (parse) {
    try {
      const payload = source.replace(/^\uFEFF/u, "");
      if (parse[1].toLowerCase() === "json") JSON.parse(payload);
      else for (const line of payload.split(/\r?\n/u)) if (line.trim()) JSON.parse(line);
    } catch { throw invalid("The text does not match its JSON or JSON Lines format."); }
  }
  return { version: 1 };
}

function keyboardSearchText(data) {
  return data.textEntries.map((entry) => entry.text).filter(Boolean).join("\n");
}

export function transcriptText(data) {
  return data.segments.map((segment) => (
    segment.words.length ? segment.words.map((word) => word.corrected ?? word.word).join("") : segment.text
  )).join("").trim();
}

export function validateTranscription(data, input, result) {
  if (data?.version !== 1 || data.requestId !== input.requestId || data.sourceAudioFileId !== input.sourceFileId
    || data.timebase !== "audio_elapsed_ms" || data.durationMs !== result.durationMs || typeof data.text !== "string"
    || !Array.isArray(data.segments)) throw invalid("The transcript did not match the submitted audio.");
  const timing = (entry) => Number.isSafeInteger(entry?.startMs) && Number.isSafeInteger(entry?.endMs)
    && entry.startMs >= 0 && entry.endMs >= entry.startMs;
  let count = 0;
  for (const segment of data.segments) {
    if (!timing(segment) || typeof segment.text !== "string" || !Array.isArray(segment.words)) {
      throw invalid("The transcript contains an invalid segment.");
    }
    for (const word of segment.words) {
      if (!timing(word) || typeof word.word !== "string" || !Number.isFinite(word.probability)
        || word.probability < 0 || word.probability > 1 || Object.hasOwn(word, "corrected")) {
        throw invalid("The transcript contains an invalid word.");
      }
      count += 1;
    }
  }
  if (count !== result.wordCount) throw invalid("The transcript word count did not match its receipt.");
  return data;
}

function encodeTrack(data) {
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > maxTrackBytes) throw invalid("The track exceeds the supported size.", 413);
  return json;
}

export class DirectorTracks {
  constructor({ store, ledger }) {
    this.store = store;
    this.ledger = ledger;
    this.keyboardInspections = new Map();
  }

  get database() { return this.store.requireReady(); }

  async describeLinkedFile(file) {
    if (file.role !== "keyboard_capture" || file.durationMs != null) return file;
    const id = file.fileId;
    let inspection = this.keyboardInspections.get(id);
    if (!inspection) {
      inspection = this.measureStoredKeyboard(id).finally(() => this.keyboardInspections.delete(id));
      this.keyboardInspections.set(id, inspection);
    }
    const durationMs = await inspection;
    return durationMs === null ? file : { ...file, durationMs };
  }

  async measureStoredKeyboard(fileId) {
    try {
      const stored = this.ledger.file(fileId);
      if (!stored || stored.purged_at_utc) return null;
      if (stored.duration_ms != null) return Number(stored.duration_ms);
      const bytes = await this.ledger.fileStorage.read(stored, maxStoredKeyboardBytes);
      const { startUs, endUs } = summarizeKeyboard(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (startUs == null || endUs == null) return null;
      const durationMs = Math.floor((endUs - startUs) / 1000);
      if (durationMs < 0) return null;
      this.database.prepare(`
        UPDATE files SET duration_ms = ? WHERE file_id = ? AND storage_path = ?
          AND duration_ms IS NULL AND purged_at_utc IS NULL
      `).run(durationMs, fileId, stored.storage_path);
      return durationMs;
    } catch {
      // A missing or invalid capture leaves its length unknown without blocking the Sources list.
      return null;
    }
  }

  event(track, action, name) {
    return this.ledger.append({
      type: `video.metadata_track.${action}`, name, status: "complete", channel: "web",
      actorType: action === "transcribed" ? "service" : "user",
      actorName: action === "transcribed" ? "RunPod" : "web", subjectType: "content_metadata_track",
      subjectId: String(track.id), payload: { trackId: track.id, kind: track.kind, revision: track.revision,
        contentId: track.contentId, fileId: track.fileId },
    });
  }

  list(contentId, query) {
    const search = String(query ?? "").trim();
    if (search.length > 200) throw invalid("Search text is too long.");
    const rows = this.database.prepare(`
      SELECT ${trackColumns}, OCTET_LENGTH(track.original_text) AS source_bytes,
        CASE WHEN track.track_kind = 'keyboard' THEN
          (CAST(JSON_VALUE(track.track_json, '$.endUs') AS SIGNED)
            - CAST(JSON_VALUE(track.track_json, '$.startUs') AS SIGNED)) DIV 1000
        END AS source_duration_ms
      FROM metadata_tracks AS track WHERE ${inContent}
      ${search ? "AND MATCH(track.original_text, track.search_text) AGAINST (? IN NATURAL LANGUAGE MODE)" : ""}
      ORDER BY track.track_id LIMIT 201
    `).all(contentId, contentId, ...(search ? [search] : []));
    return { tracks: rows.slice(0, 200).map(publicTrack), hasMore: rows.length > 200 };
  }

  read(contentId, trackId) {
    const row = this.database.prepare(`
      SELECT ${trackColumns}, original_text, track_json
      FROM metadata_tracks AS track WHERE track.track_id = ? AND ${inContent}
    `).get(trackId, contentId, contentId);
    if (!row) throw invalid("Metadata track not found.", 404);
    return { ...publicTrack(row), originalText: row.original_text, data: JSON.parse(row.track_json) };
  }

  importText(contentId, { kind, filename = null, label, text }) {
    const defaultLabel = textKinds.get(kind);
    if (!defaultLabel) throw invalid("Choose a supported source type.");
    if (filename != null && (typeof filename !== "string" || filename.length > 255
      || /[\\/\u0000-\u001f\u007f]/u.test(filename) || !textExtensions.test(filename))) {
      throw invalid("Choose a TXT, LOG, JSON, JSONL, or NDJSON file.");
    }
    const original = textValue(text);
    const name = typeof label === "string" && label.trim() ? label.trim() : filename ?? defaultLabel;
    if (name.length > 255) throw invalid("The track label is too long.");
    const data = textTrack(kind, original, filename);
    const key = createHash("sha256").update(JSON.stringify([contentId, kind, filename, name, original])).digest("hex");
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      if (!database.prepare("SELECT content_id FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId)) {
        throw invalid("Library item not found.", 404);
      }
      const existing = database.prepare(`SELECT ${trackColumns} FROM metadata_tracks WHERE import_key = ?`).get(key);
      const track = publicTrack(existing ?? database.prepare(`
        INSERT INTO metadata_tracks (content_id, track_kind, label, original_filename, original_text, track_json, search_text, import_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${trackColumns}
      `).get(contentId, kind, name, filename, original, encodeTrack(data),
        kind === "keyboard" ? keyboardSearchText(data) : "", key));
      if (!existing) this.event(track, "imported", "Source text imported");
      database.exec("COMMIT");
      return track;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  attachAudio(contentId, fileId) {
    const file = Number.isSafeInteger(fileId) && this.ledger.file(fileId);
    if (!file || file.media_kind !== "audio" || file.purged_at_utc) throw invalid("Audio file not found.", 404);
    if (!this.database.prepare(`
      SELECT 1 FROM content_files_join WHERE content_id = ? AND file_id = ? AND file_role IN ('source_audio', 'extracted_audio')
    `).get(contentId, fileId)) linkContentFile(this.database, contentId, fileId, "source_audio");
  }

  async keyboardOriginal(track) {
    if (track.originalText != null) return track.originalText;
    const file = this.ledger.file(track.fileId);
    if (!file || file.purged_at_utc) throw invalid("The original keyboard file is unavailable.", 404);
    const bytes = await this.ledger.fileStorage.read(file, maxStoredKeyboardBytes);
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }

  async extractKeyboardText(contentId, { trackId, fileId } = {}) {
    if (Number.isSafeInteger(trackId) && trackId > 0 && fileId == null) {
      const track = this.read(contentId, trackId);
      if (track.kind !== "keyboard") throw invalid("Choose a keyboard capture.");
      if (Array.isArray(track.data.terminalHistory) && track.data.text == null) return track;
      const original = track.data.events == null ? track.data.text ?? await this.keyboardOriginal(track) : null;
      const events = track.data.events ?? readKeyboardLines(original);
      const data = keyboardCapture(events, { derive: true, edited: track.data.events != null || track.data.text != null });
      return this.saveCorrection(contentId, trackId, track.revision, data, keyboardSearchText(data),
        "text_extracted", "Typed text extracted from keyboard capture");
    }
    if (!Number.isSafeInteger(fileId) || fileId <= 0 || trackId != null) throw invalid("Choose one keyboard capture.");
    const database = this.database;
    const linked = (lock = false) => database.prepare(`
      SELECT link.file_id, file.original_filename FROM content_files_join AS link JOIN files AS file USING (file_id)
      WHERE link.content_id = ? AND link.file_id = ? AND link.file_role = 'keyboard_capture'
        AND file.purged_at_utc IS NULL ${lock ? "FOR UPDATE" : ""}
    `).get(contentId, fileId);
    const file = linked();
    if (!file) throw invalid("Attach the keyboard file to this Library item first.", 404);
    const key = createHash("sha256").update(`director-keyboard-file:${fileId}`).digest("hex");
    const find = () => database.prepare(`SELECT ${trackColumns} FROM metadata_tracks WHERE import_key = ?`).get(key);
    const existing = find();
    if (existing) return publicTrack(existing);
    const original = await this.keyboardOriginal({ fileId });
    const data = keyboardCapture(readKeyboardLines(original), { derive: true });
    database.exec("START TRANSACTION");
    try {
      if (!linked(true)) throw invalid("The attached keyboard file changed.", 409);
      const previous = find();
      const track = publicTrack(previous ?? database.prepare(`
        INSERT INTO metadata_tracks (file_id, track_kind, label, original_filename, track_json, search_text, import_key)
        VALUES (?, 'keyboard', ?, ?, ?, ?, ?) RETURNING ${trackColumns}
      `).get(fileId, file.original_filename ?? "Keyboard capture", file.original_filename,
        encodeTrack(data), keyboardSearchText(data), key));
      if (!previous) this.event(track, "text_extracted", "Typed text extracted from keyboard capture");
      database.exec("COMMIT");
      return track;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  // The caller owns the job transaction so its receipt and track commit together.
  saveTranscription(fileId, label, data) {
    const row = this.database.prepare(`
      INSERT INTO metadata_tracks (file_id, track_kind, label, track_json, search_text)
      VALUES (?, 'speech', ?, ?, ?) RETURNING ${trackColumns}
    `).get(fileId, label, encodeTrack(data), transcriptText(data));
    const track = publicTrack(row);
    this.event(track, "transcribed", "Word-timed metadata track saved");
    return track;
  }

  edit(contentId, trackId, input) {
    const track = this.read(contentId, trackId);
    if (input?.revision !== track.revision) throw invalid("The track changed. Reopen it before saving.", 409);
    let data;
    let search;
    if (track.kind === "speech") {
      const { segment, words } = input;
      const current = track.data.segments[segment];
      if (!Number.isSafeInteger(segment) || !current || !Array.isArray(words) || words.length !== current.words.length
        || !words.every((word) => typeof word === "string" && word.length <= 512 && !word.includes("\0") && word.isWellFormed())) {
        throw invalid("Correct the words in one transcript segment.");
      }
      current.words.forEach((word, index) => {
        const replacement = words[index].trim();
        const corrected = replacement
          ? word.word.match(/^\s*/u)[0] + replacement + word.word.match(/\s*$/u)[0] : "";
        if (corrected === word.word) delete word.corrected;
        else word.corrected = corrected;
      });
      data = track.data;
      search = transcriptText(data);
    } else if (track.kind === "keyboard") {
      const events = input.events ?? readKeyboardLines(textValue(input.text));
      data = keyboardCapture(events, { derive: true, edited: true });
      search = keyboardSearchText(data);
    } else {
      const text = textValue(input.text);
      data = { ...textTrack(track.kind, text, track.originalFilename), ...(text === track.originalText ? {} : { text }) };
      search = text === track.originalText ? "" : text;
    }

    return this.saveCorrection(contentId, trackId, input.revision, data, search, "corrected", "Metadata track corrected");
  }

  saveCorrection(contentId, trackId, revision, data, search, action, name) {
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const changed = database.prepare(`
        UPDATE metadata_tracks AS track SET track_json = ?, search_text = ?, revision = revision + 1, updated_at_utc = ?
        WHERE track_id = ? AND revision = ? AND ${inContent}
      `).run(encodeTrack(data), search, new Date().toISOString(), trackId, revision, contentId, contentId);
      if (changed.changes !== 1) throw invalid("The track changed. Reopen it before saving.", 409);
      const saved = this.read(contentId, trackId);
      this.event(saved, action, name);
      database.exec("COMMIT");
      return saved;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}

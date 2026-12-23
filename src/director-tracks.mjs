import { createHash } from "node:crypto";
import { linkContentFile } from "./content-files.mjs";
import { activityBins } from "./director-cleanup.mjs";
import { filterKeyboardEvents, keyboardWindowOptions, validateKeyboardPrivacy } from "./director-keyboard-privacy.mjs";
import { applyKeyboardTextEdits, keyboardEntryEdit, keyboardWindowEvents, reconstructKeyboardText } from "./director-keyboard-text.mjs";
import { joinSpeechText, speechOriginalWords, speechSegmentText, speechWorkingWord } from "./director-speech.mjs";
import { removeDirectorTrackReferences } from "./director-plan.mjs";
import { readDirectorYouTubeChat } from "./director-youtube-chat.mjs";
import { capturedWindowGroups, matchesTranscriptWindow, transcriptWindowIdentity } from "./director-transcript-focus.mjs";

export const maxDirectorTextBytes = 12 * 1024 ** 2;
const maxTrackBytes = 8 * 1024 ** 2;
// Leave room for prepared-statement parameters below MariaDB's 16 MiB packet limit.
const maxTextWriteBytes = 15 * 1024 ** 2;
const maxStoredKeyboardBytes = 64 * 1024 ** 2;
const textKinds = new Map([
  ["text", "Text source"],
  ["chat", "Chat transcript"],
  ["terminal", "Terminal transcript"],
  ["keyboard", "Keyboard capture"],
]);
const textExtensions = /\.(txt|log|json|jsonl|ndjson)$/iu;
const transcriptKind = (kind) => kind === "chat" || kind === "terminal";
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
    timingRevision: row.timing_revision == null ? null : Number(row.timing_revision),
    byteSize: row.source_bytes == null ? null : Number(row.source_bytes),
    ...(row.analysis_job_id != null && { analysisJobId: Number(row.analysis_job_id), analysisTool: row.analysis_tool }),
    durationMs: row.source_duration_ms == null ? null : Number(row.source_duration_ms),
  };
}

function keyboardCapture(events, { derive = false, edited = false, privacy, timingRevision, keyboardTextEdits } = {}) {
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
  const activityTypes = new Set(["key_down", "key_repeat", "clipboard_change", ...keyboardWindowEvents]);
  const working = derive ? filterKeyboardEvents(events.map((event, index) => ({ ...event, line: index + 1 })), privacy) : [];
  const activityRanges = derive ? activityBins(working.flatMap(({ type, elapsedUs }) =>
    activityTypes.has(type) ? [[elapsedUs, elapsedUs]] : []), lastUs) : [];
  const reconstructed = derive ? reconstructKeyboardText(working) : null;
  return {
    version: 1, timebase: "keyboard_elapsed_us", startUs, endUs, lastUs, eventCount,
    ...(reconstructed && { ...reconstructed, textEntries: applyKeyboardTextEdits(reconstructed.textEntries, keyboardTextEdits),
      activityRanges, windows: keyboardWindowOptions(events), windowGroups: capturedWindowGroups(events) }),
    ...(keyboardTextEdits?.length && { keyboardTextEdits }),
    ...(privacy && { privacy }),
    ...(timingRevision != null && { timingRevision }),
    ...(edited && { events }),
  };
}

function markedKeyboardPatterns(events) {
  const sequences = [];
  let active;
  for (const { type, elapsedUs, data } of events) {
    if (type === "sync_start") {
      active = { sequence: data?.sequence, startUs: elapsedUs, taps: [] };
    } else if (type === "sync_end") {
      if (active && Number.isSafeInteger(active.sequence) && active.sequence > 0
        && active.sequence === data?.sequence && data.tapCount === active.taps.length
        && active.taps[0] === active.startUs && active.taps.at(-1) <= elapsedUs) {
        const offsetsMs = [];
        for (const timestamp of active.taps) {
          const offset = Math.round((timestamp - active.startUs) / 1000);
          const previous = offsetsMs.at(-1);
          if (previous != null && offset - previous < 65) continue;
          if (previous != null && offset - previous > 5000) break;
          offsetsMs.push(offset);
          if (offsetsMs.length === 8) break;
        }
        sequences.push({ keyboardUs: active.startUs, offsetsMs, marked: true });
      }
      active = undefined;
    } else if (type === "privacy_boundary") {
      active = undefined;
    } else if (active && type === "key_down" && data?.vk === 0x20) {
      active.taps.push(elapsedUs);
    }
  }
  const middle = sequences.slice(1, -1);
  return {
    first: sequences.slice(0, 1),
    last: sequences.length > 1 ? sequences.slice(-1) : [],
    checks: middle.length <= 3 ? middle : [middle[0], middle[Math.floor(middle.length / 2)], middle.at(-1)],
    marked: true,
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
  if (kind === "chat") {
    if (readDirectorYouTubeChat(source)) return { version: 1 };
    if (/\.live_chat\.json$/iu.test(filename ?? "")) throw invalid("Choose a valid YouTube live chat replay JSON export.");
  }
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
  return joinSpeechText(data.segments.map(speechSegmentText));
}

function correctSpeech(data, input) {
  let corrections;
  if (Object.hasOwn(input, "corrections")) {
    corrections = input.corrections;
    if (!Array.isArray(corrections) || corrections.length < 1 || corrections.length > 5) {
      throw invalid("Choose up to five words to correct.");
    }
  } else {
    // The segment review editor and earlier clients can still submit the entire segment.
    const { segment, words } = input;
    if (!Number.isSafeInteger(segment) || !Array.isArray(words) || words.length !== data.segments[segment]?.words.length) {
      throw invalid("Correct the words in one transcript segment.");
    }
    corrections = words.map((value, word) => ({ segment, word, value }));
  }

  const positions = new Set();
  const originals = new Map();
  for (const correction of corrections) {
    const { segment, word, value } = correction ?? {};
    const position = `${segment}:${word}`;
    if (!Number.isSafeInteger(segment) || !Number.isSafeInteger(word) || !data.segments[segment]?.words[word]
      || typeof value !== "string" || value.length > 512 || value.includes("\0") || !value.isWellFormed()
      || positions.has(position)) {
      throw invalid("Choose valid transcript words and replacement text.");
    }
    positions.add(position);
    if (!originals.has(segment)) originals.set(segment, speechOriginalWords(data.segments[segment]));
  }

  for (const { segment, word, value } of corrections) {
    const original = originals.get(segment)[word];
    const entry = data.segments[segment].words[word];
    const replacement = value.trim().replace(/\s+/gu, " ");
    if (entry.punctuated != null && replacement === speechWorkingWord(entry, original).trim()) continue;
    delete entry.punctuated;
    if (replacement === original.trim()) {
      delete entry.corrected;
    } else {
      entry.corrected = replacement ? original.match(/^\s*/u)[0] + replacement + original.match(/\s*$/u)[0] : "";
    }
  }
}

export function validateTranscription(data, input, result) {
  if (data?.version !== 1 || data.requestId !== input.requestId || data.sourceAudioFileId !== input.sourceFileId
    || data.timebase !== "audio_elapsed_ms" || data.durationMs !== result.durationMs || typeof data.text !== "string"
    || !Array.isArray(data.segments) || Object.hasOwn(data, "punctuationRevision") || Object.hasOwn(data, "punctuationReport")) {
    throw invalid("The transcript did not match the submitted audio.");
  }
  const timing = (entry) => Number.isSafeInteger(entry?.startMs) && Number.isSafeInteger(entry?.endMs)
    && entry.startMs >= 0 && entry.endMs >= entry.startMs;
  let count = 0;
  for (const segment of data.segments) {
    if (!timing(segment) || typeof segment.text !== "string" || !Array.isArray(segment.words)
      || Object.hasOwn(segment, "punctuatedText")) {
      throw invalid("The transcript contains an invalid segment.");
    }
    for (const word of segment.words) {
      if (!timing(word) || typeof word.word !== "string" || !Number.isFinite(word.probability)
        || word.probability < 0 || word.probability > 1 || Object.hasOwn(word, "corrected") || Object.hasOwn(word, "punctuated")) {
        throw invalid("The transcript contains an invalid word.");
      }
      count += 1;
    }
  }
  if (count !== result.wordCount) throw invalid("The transcript word count did not match its receipt.");
  return data;
}

function musicMarksKey(fileId) {
  return createHash("sha256").update(`director-music-marks:${fileId}`).digest("hex");
}

function encodeTrack(data, limit = maxTrackBytes) {
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > limit) throw invalid("The track exceeds the supported size.", 413);
  return json;
}

function trackTextWrite(data, search) {
  const json = encodeTrack(data, maxTextWriteBytes);
  const bytes = Buffer.byteLength(json) + Buffer.byteLength(search);
  return { json, inlineSearch: bytes <= maxTextWriteBytes ? search : "", bytes };
}

function writeDeferredSearch(database, trackId, search, inlineSearch) {
  if (search !== inlineSearch) {
    database.prepare("UPDATE content_metadata_tracks SET search_text = ? WHERE track_id = ?").run(search, trackId);
  }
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
      SELECT ${trackColumns}, track.analysis_job_id, track.analysis_tool, OCTET_LENGTH(track.original_text) AS source_bytes,
        JSON_VALUE(track.track_json, '$.timingRevision') AS timing_revision,
        CASE WHEN track.track_kind = 'keyboard' THEN
          (CAST(JSON_VALUE(track.track_json, '$.endUs') AS SIGNED)
            - CAST(JSON_VALUE(track.track_json, '$.startUs') AS SIGNED)) DIV 1000
        END AS source_duration_ms
      FROM content_metadata_tracks AS track WHERE ${inContent}
        AND (track.analysis_job_id IS NULL ${search ? "OR track.analysis_first_frame = 0 OR track.track_kind = 'screen_ocr'" : ""})
      ${search ? `AND (INSTR(LOWER(track.label), LOWER(?)) > 0
        OR (track.track_kind = 'keyboard' AND INSTR(LOWER(track.search_text), LOWER(?)) > 0)
        OR (track.track_kind <> 'keyboard' AND MATCH(track.original_text, track.search_text) AGAINST (? IN NATURAL LANGUAGE MODE)))` : ""}
      ORDER BY track.track_id LIMIT 201
    `).all(contentId, contentId, ...(search ? [search, search, search] : []));
    return { tracks: rows.slice(0, 200).map(publicTrack), hasMore: rows.length > 200 };
  }

  *recordingStoryTracks(contentId) {
    const page = this.database.prepare(`
      SELECT ${trackColumns} FROM content_metadata_tracks AS track
      WHERE ${inContent} AND track.analysis_job_id IS NULL
        AND track.track_kind IN ('speech', 'keyboard', 'chat', 'terminal', 'text') AND track.track_id > ?
      ORDER BY track.track_id LIMIT 100
    `);
    let cursor = 0;
    for (;;) {
      const rows = page.all(contentId, contentId, cursor);
      for (const row of rows) yield publicTrack(row);
      if (rows.length < 100) return;
      cursor = Number(rows.at(-1).track_id);
    }
  }

  read(contentId, trackId, { lock = false } = {}) {
    const row = this.database.prepare(`
      SELECT ${trackColumns}, original_text, track_json, JSON_VALUE(track.track_json, '$.timingRevision') AS timing_revision
      FROM content_metadata_tracks AS track WHERE track.track_id = ? AND track.analysis_job_id IS NULL AND ${inContent}${lock ? " FOR UPDATE" : ""}
    `).get(trackId, contentId, contentId);
    if (!row) throw invalid("Metadata track not found.", 404);
    return { ...publicTrack(row), originalText: row.original_text, data: JSON.parse(row.track_json) };
  }

  rename(contentId, trackId, input) {
    const label = typeof input?.label === "string" ? input.label.trim() : "";
    if (!label || label.length > 255 || !label.isWellFormed() || /[\x00-\x1f\x7f]/u.test(label)) {
      throw invalid("Enter a title of 1 to 255 characters on one line.");
    }
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = database.prepare(`
        SELECT ${trackColumns} FROM content_metadata_tracks AS track
        WHERE track.track_id = ? AND track.analysis_job_id IS NULL AND ${inContent} FOR UPDATE
      `).get(trackId, contentId, contentId);
      if (!row) throw invalid("Metadata track not found.", 404);
      if (row.label !== label) {
        if (input.previousLabel !== row.label || input.revision !== Number(row.revision)) {
          throw invalid("The track changed. Reopen the title before saving.", 409);
        }
        database.prepare("UPDATE content_metadata_tracks SET label = ?, updated_at_utc = ? WHERE track_id = ?")
          .run(label, new Date().toISOString(), trackId);
        this.event(publicTrack({ ...row, label }), "renamed", "Metadata track renamed");
      }
      database.exec("COMMIT");
      return { id: Number(row.track_id), label };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  async transcriptWindows(contentId, keyboardTrackId = null, { includeExact = false } = {}) {
    const rows = this.database.prepare(`
      SELECT track_id, label, JSON_EXTRACT(track_json, '$.windows') AS windows_json,
        JSON_EXTRACT(track_json, '$.windowGroups') AS groups_json
      FROM content_metadata_tracks AS track
      WHERE ${inContent} AND track.track_kind = 'keyboard' AND (? IS NULL OR track.track_id = ?)
      ORDER BY track.track_id
    `).all(contentId, contentId, keyboardTrackId, keyboardTrackId);
    const options = [];
    for (const row of rows) {
      // mysql2 can decode JSON expressions before returning the row.
      const windows = typeof row.windows_json === "string" ? JSON.parse(row.windows_json) : row.windows_json;
      let groups = typeof row.groups_json === "string" ? JSON.parse(row.groups_json) : row.groups_json;
      const keyboardTrackId = Number(row.track_id);
      if (groups == null) {
        const track = this.read(contentId, keyboardTrackId);
        groups = capturedWindowGroups(await this.keyboardWorkingEvents(track));
      }
      const available = new Map();
      for (const { window, titles } of [...(includeExact ? (windows ?? []).map((window) => ({ window })) : []), ...groups]) {
        const windowKey = createHash("sha256").update(JSON.stringify(transcriptWindowIdentity(window))).digest("hex");
        available.set(windowKey, { keyboardTrackId, label: row.label, window, windowKey, ...(titles && { titles }) });
      }
      options.push(...available.values());
    }
    return options;
  }

  async transcriptFocus(contentId, kind, option) {
    if (option == null) return null;
    const { keyboardTrackId, windowKey } = option;
    const titleContains = option.titleContains ?? "";
    if (!transcriptKind(kind) || !Number.isSafeInteger(keyboardTrackId) || keyboardTrackId < 1
      || typeof windowKey !== "string" || !/^[0-9a-f]{64}$/u.test(windowKey)
      || typeof titleContains !== "string" || titleContains.length > 1024 || !titleContains.isWellFormed()) {
      throw invalid("Choose a captured window for this transcript.");
    }
    const options = await this.transcriptWindows(contentId, keyboardTrackId, { includeExact: true });
    const match = options.find((entry) => entry.windowKey === windowKey);
    if (!match) throw invalid("This captured window is no longer available.", 409);
    const filter = titleContains.trim();
    const window = { ...match.window, ...(filter && { titleContains: filter }) };
    if (filter && (window.handle == null || !match.titles.some((title) => matchesTranscriptWindow({ ...window, title }, window)))) {
      throw invalid("Enter title text that matches a recorded title in this window group.");
    }
    return { keyboardTrackId, window };
  }

  async importText(contentId, { kind, filename = null, label, text, windowOption = null }) {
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
    const focus = await this.transcriptFocus(contentId, kind, windowOption);
    if (focus) data.focus = focus;
    const key = createHash("sha256").update(JSON.stringify([contentId, kind, filename, name, original])).digest("hex");
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      if (!database.prepare("SELECT content_id FROM content_items WHERE content_id = ? FOR UPDATE").get(contentId)) {
        throw invalid("Library item not found.", 404);
      }
      const existing = database.prepare(`SELECT ${trackColumns} FROM content_metadata_tracks WHERE import_key = ?`).get(key);
      const search = kind === "keyboard" ? keyboardSearchText(data) : "";
      const { json, inlineSearch, bytes } = trackTextWrite(data, search);
      const inlineOriginal = bytes + Buffer.byteLength(original) <= maxTextWriteBytes ? original : null;
      const track = publicTrack(existing ?? database.prepare(`
        INSERT INTO content_metadata_tracks (content_id, track_kind, label, original_filename, original_text, track_json, search_text, import_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${trackColumns}
      `).get(contentId, kind, name, filename, inlineOriginal, json, inlineSearch, key));
      if (!existing) {
        if (inlineOriginal === null) {
          database.prepare("UPDATE content_metadata_tracks SET original_text = ? WHERE track_id = ?").run(original, track.id);
        }
        writeDeferredSearch(database, track.id, search, inlineSearch);
        this.event(track, "imported", "Source text imported");
      }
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

  async keyboardWorkingEvents(track) {
    return track.data.events ?? readKeyboardLines(track.data.text ?? await this.keyboardOriginal(track));
  }

  async keyboardSyncPatterns(track) {
    const captured = await this.keyboardWorkingEvents(track);
    const events = filterKeyboardEvents(captured, track.data.privacy);
    if (captured.some(({ type }) => type === "sync_start" || type === "sync_end")) return markedKeyboardPatterns(events);
    const lastUs = track.data.endUs ?? track.data.lastUs;
    const candidates = { first: [], last: [] };
    const checkTargets = [0.25, 0.5, 0.75].map((fraction) => lastUs * fraction);
    const checks = [null, null, null];
    let repeated = [];
    let burst = [];
    let key = null;
    const sampled = new Set();
    function addSequence(sequence) {
      if (sequence.length < 3 || sequence.length > 8 || sampled.has(sequence[0])) return;
      const first = sequence[0];
      sampled.add(first);
      const offsetsMs = sequence.map((time) => Math.round((time - first) / 1000));
      const candidate = { keyboardUs: first, offsetsMs };
      if (first < 180_000_000) candidates.first.push(candidate);
      if (lastUs - first < 180_000_000) candidates.last.push(candidate);
      if (first > lastUs * 0.1 && first < lastUs * 0.9) {
        for (const [index, target] of checkTargets.entries()) {
          if (!checks[index] || Math.abs(first - target) < Math.abs(checks[index].keyboardUs - target)) checks[index] = candidate;
        }
      }
    }
    const held = new Set();
    for (const event of events) {
      if (event.type === "privacy_boundary") {
        addSequence(repeated);
        addSequence(burst);
        repeated = [];
        burst = [];
        held.clear();
        continue;
      }
      if (event.type === "key_up") held.delete(event.data?.vk);
      if (event.type !== "key_down" || !Number.isSafeInteger(event.data?.vk) || held.has(event.data.vk)) continue;
      const vk = event.data.vk;
      held.add(vk);
      if ([0x10, 0x11, 0x12, 0x5b, 0x5c, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5].includes(vk)) continue;
      const gap = event.elapsedUs - burst.at(-1);
      if (gap < 65_000 || gap > 800_000) {
        addSequence(burst);
        burst = [];
      }
      if (key !== vk || gap < 65_000 || gap > 800_000) {
        addSequence(repeated);
        repeated = [];
      }
      key = vk;
      repeated.push(event.elapsedUs);
      burst.push(event.elapsedUs);
    }
    addSequence(repeated);
    addSequence(burst);
    return {
      first: candidates.first.sort((a, b) => a.keyboardUs - b.keyboardUs).slice(0, 24),
      last: candidates.last.sort((a, b) => a.keyboardUs - b.keyboardUs).slice(-24),
      checks: [...new Set(checks.filter(Boolean))],
    };
  }

  async extractKeyboardText(contentId, { trackId, fileId } = {}) {
    if (Number.isSafeInteger(trackId) && trackId > 0 && fileId == null) {
      const track = this.read(contentId, trackId);
      if (track.kind !== "keyboard") throw invalid("Choose a keyboard capture.");
      if (Array.isArray(track.data.terminalHistory) && track.data.text == null && Array.isArray(track.data.windows)) return track;
      const events = await this.keyboardWorkingEvents(track);
      const data = keyboardCapture(events, { derive: true, edited: track.data.events != null || track.data.text != null,
        privacy: track.data.privacy, timingRevision: track.timingRevision ?? track.revision, keyboardTextEdits: track.data.keyboardTextEdits });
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
    const find = () => database.prepare(`SELECT ${trackColumns} FROM content_metadata_tracks WHERE import_key = ?`).get(key);
    const existing = find();
    if (existing) return publicTrack(existing);
    const original = await this.keyboardOriginal({ fileId });
    const data = keyboardCapture(readKeyboardLines(original), { derive: true });
    database.exec("START TRANSACTION");
    try {
      if (!linked(true)) throw invalid("The attached keyboard file changed.", 409);
      const previous = find();
      const search = keyboardSearchText(data);
      const { json, inlineSearch } = trackTextWrite(data, search);
      const track = publicTrack(previous ?? database.prepare(`
        INSERT INTO content_metadata_tracks (file_id, track_kind, label, original_filename, track_json, search_text, import_key)
        VALUES (?, 'keyboard', ?, ?, ?, ?, ?) RETURNING ${trackColumns}
      `).get(fileId, file.original_filename ?? "Keyboard capture", file.original_filename,
        json, inlineSearch, key));
      if (!previous) {
        writeDeferredSearch(database, track.id, search, inlineSearch);
        this.event(track, "text_extracted", "Typed text extracted from keyboard capture");
      }
      database.exec("COMMIT");
      return track;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  musicMarks(fileId) {
    const row = this.database.prepare(`
      SELECT ${trackColumns}, track_json FROM content_metadata_tracks
      WHERE file_id = ? AND track_kind = 'music_marks' AND import_key = ?
    `).get(fileId, musicMarksKey(fileId));
    return row ? { ...publicTrack(row), data: JSON.parse(row.track_json) } : null;
  }

  // The caller locks the linked audio file and keeps validation and storage in one transaction.
  saveMusicMarks(fileId, current, payload) {
    const data = encodeTrack({ version: 1, timebase: "audio_elapsed_ms", ...payload });
    const search = payload.types.map(({ name }) => name).join("\n");
    let row;
    if (current) {
      const result = this.database.prepare(`
        UPDATE content_metadata_tracks SET track_json = ?, search_text = ?, revision = revision + 1, updated_at_utc = ?
        WHERE track_id = ? AND revision = ?
      `).run(data, search, new Date().toISOString(), current.id, current.revision);
      if (result.changes !== 1) throw invalid("The track changed. Reload it before saving.", 409);
      row = this.database.prepare(`SELECT ${trackColumns} FROM content_metadata_tracks WHERE track_id = ?`).get(current.id);
    } else {
      row = this.database.prepare(`
        INSERT INTO content_metadata_tracks (file_id, track_kind, label, track_json, search_text, import_key)
        VALUES (?, 'music_marks', 'Music marks', ?, ?, ?) RETURNING ${trackColumns}
      `).get(fileId, data, search, musicMarksKey(fileId));
    }
    const track = publicTrack(row);
    this.event(track, "music_marks_saved", "Music marks saved");
    return track;
  }

  // The caller owns the job transaction so its receipt and track commit together.
  saveTranscription(fileId, label, data) {
    const row = this.database.prepare(`
      INSERT INTO content_metadata_tracks (file_id, track_kind, label, track_json, search_text)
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
      correctSpeech(track.data, input);
      data = track.data;
      search = transcriptText(data);
    } else if (track.kind === "keyboard") {
      const events = input.events ?? readKeyboardLines(textValue(input.text));
      data = keyboardCapture(events, { derive: true, edited: true, privacy: track.data.privacy, keyboardTextEdits: track.data.keyboardTextEdits });
      search = keyboardSearchText(data);
    } else {
      const text = textValue(input.text);
      data = { ...textTrack(track.kind, text, track.originalFilename), ...(text === track.originalText ? {} : { text }),
        ...(track.data?.focus && { focus: track.data.focus }) };
      search = text === track.originalText ? "" : text;
    }

    return this.saveCorrection(contentId, trackId, input.revision, data, search, "corrected", "Metadata track corrected");
  }

  async setTranscriptWindow(contentId, trackId, { revision, windowOption }) {
    const track = this.read(contentId, trackId);
    if (!transcriptKind(track.kind)) throw invalid("Choose a chat or terminal transcript.");
    if (track.revision !== revision) throw invalid("The track changed. Reopen it before saving.", 409);
    const focus = await this.transcriptFocus(contentId, track.kind, windowOption);
    const data = { ...track.data };
    if (focus) data.focus = focus;
    else delete data.focus;
    return this.saveCorrection(contentId, trackId, revision, data, data.text ?? "",
      "window_changed", "Transcript captured window updated");
  }

  speechPunctuationStatus(contentId, trackId) {
    const row = this.database.prepare(`
      SELECT revision, JSON_VALUE(track_json, '$.punctuationRevision') AS punctuation_revision,
        JSON_EXTRACT(track_json, '$.punctuationReport') AS punctuation_report
      FROM content_metadata_tracks AS track
      WHERE track.track_id = ? AND track.track_kind = 'speech' AND ${inContent}
    `).get(trackId, contentId, contentId);
    if (!row) throw invalid("Speech transcript not found.", 404);
    const revision = Number(row.revision);
    // mysql2 can decode JSON expressions before returning the row.
    const report = typeof row.punctuation_report === "string" ? JSON.parse(row.punctuation_report) : row.punctuation_report;
    return { revision, punctuated: Number(row.punctuation_revision) === revision,
      report: report?.revision === revision ? report : null };
  }

  saveSpeechPunctuation(contentId, track, { complete, changedWords, report }) {
    const advanceRevision = changedWords > 0;
    const revision = track.revision + Number(advanceRevision);
    if (complete) track.data.punctuationRevision = revision;
    if (report) track.data.punctuationReport = { ...report, revision };
    return this.saveCorrection(contentId, track.id, track.revision, track.data, transcriptText(track.data),
      "punctuated", "Transcript punctuation saved", { advanceRevision, fillContentTranscript: complete && !report?.scoped });
  }

  async setKeyboardPrivacy(contentId, trackId, input) {
    const track = this.read(contentId, trackId);
    if (track.kind !== "keyboard") throw invalid("Choose a keyboard capture.");
    if (input.revision !== track.revision) throw invalid("The track changed. Reopen it before saving.", 409);
    const events = await this.keyboardWorkingEvents(track);
    const { lastUs } = keyboardCapture(events);
    const privacy = validateKeyboardPrivacy(input.privacy, lastUs);
    const data = keyboardCapture(events, { derive: true, edited: track.data.events != null || track.data.text != null,
      privacy, timingRevision: track.timingRevision ?? track.revision, keyboardTextEdits: track.data.keyboardTextEdits });
    return this.saveCorrection(contentId, trackId, track.revision, data, keyboardSearchText(data),
      "privacy_updated", "Keyboard transcript exclusions saved");
  }

  async setKeyboardText(contentId, trackId, input) {
    const track = this.read(contentId, trackId);
    if (track.kind !== "keyboard") throw invalid("Choose a keyboard capture.");
    if (input.revision !== track.revision) throw invalid("The track changed. Reopen it before saving.", 409);
    const { entryId, text } = input.keyboardText ?? {};
    if (!Number.isSafeInteger(entryId) || typeof text !== "string" || !text.isWellFormed() || text.includes("\0")
      || Buffer.byteLength(text) > maxDirectorTextBytes) throw invalid("Enter valid keyboard text.");
    const events = await this.keyboardWorkingEvents(track);
    const data = keyboardCapture(events, { derive: true, edited: track.data.events != null || track.data.text != null,
      privacy: track.data.privacy, timingRevision: track.timingRevision ?? track.revision });
    const entry = data.textEntries.find(({ id }) => id === entryId);
    if (!entry) throw invalid("The keyboard text entry changed. Reopen it before saving.", 409);
    const otherEdits = (track.data.keyboardTextEdits ?? []).filter(({ id, startUs, endUs }) =>
      id !== entryId || startUs !== entry.startUs || endUs !== entry.endUs);
    data.keyboardTextEdits = [...otherEdits, keyboardEntryEdit(entry, text)];
    data.textEntries = applyKeyboardTextEdits(data.textEntries, data.keyboardTextEdits);
    return this.saveCorrection(contentId, trackId, track.revision, data, keyboardSearchText(data),
      "corrected", "Keyboard text corrected");
  }

  remove(contentId, trackId, revision) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw invalid("Reload this track before deleting it.");
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const row = database.prepare(`
        SELECT ${trackColumns} FROM content_metadata_tracks AS track WHERE track.track_id = ? AND track.analysis_job_id IS NULL AND ${inContent}
      `).get(trackId, contentId, contentId);
      if (!row) {
        database.exec("COMMIT");
        return { deleted: false };
      }
      const track = publicTrack(row);
      if (track.revision !== revision) throw invalid("The track changed. Reopen it before deleting.", 409);
      const items = database.prepare(`
        SELECT item.content_id, item.director_json FROM content_items AS item
        WHERE item.content_id = ? OR EXISTS (
          SELECT 1 FROM content_files_join AS link
          WHERE link.content_id = item.content_id AND link.file_id = ?
        )
        ORDER BY item.content_id FOR UPDATE
      `).all(track.contentId ?? contentId, track.fileId);
      const removed = database.prepare("DELETE FROM content_metadata_tracks WHERE track_id = ? AND revision = ?").run(trackId, revision);
      if (removed.changes !== 1) throw invalid("The track changed. Reopen it before deleting.", 409);

      const updatePlan = database.prepare("UPDATE content_items SET director_json = ?, updated_at_utc = ? WHERE content_id = ?");
      const now = new Date().toISOString();
      for (const item of items) {
        if (item.director_json == null) continue;
        const plan = JSON.parse(item.director_json);
        if (removeDirectorTrackReferences(plan, trackId)) updatePlan.run(JSON.stringify(plan), now, item.content_id);
      }
      if (track.kind === "speech") {
        database.prepare(`
          UPDATE video_jobs SET input_json = JSON_REMOVE(input_json, '$.trackId'), updated_at_utc = ?
          WHERE renderer = 'other' AND template IN ('director-transcription-v1', 'director-extraction-v1')
            AND status = 'complete' AND CAST(JSON_VALUE(input_json, '$.trackId') AS UNSIGNED) = ?
        `).run(now, trackId);
      }
      this.event(track, "deleted", "Metadata track deleted");
      database.exec("COMMIT");
      return { deleted: true };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  saveCorrection(contentId, trackId, revision, data, search, action, name, {
    advanceRevision = true, fillContentTranscript = false,
  } = {}) {
    const database = this.database;
    const now = new Date().toISOString();
    const { json, inlineSearch } = trackTextWrite(data, search);
    database.exec("START TRANSACTION");
    try {
      const changed = database.prepare(`
        UPDATE content_metadata_tracks AS track SET track_json = ?, search_text = ?, revision = revision + ?, updated_at_utc = ?
        WHERE track_id = ? AND revision = ? AND ${inContent}
      `).run(json, inlineSearch, Number(advanceRevision), now, trackId, revision, contentId, contentId);
      if (changed.changes !== 1) throw invalid("The track changed. Reopen it before saving.", 409);
      writeDeferredSearch(database, trackId, search, inlineSearch);
      const saved = this.read(contentId, trackId);
      this.event(saved, action, name);
      if (fillContentTranscript && search) {
        const filled = database.prepare(`
          UPDATE content_items SET transcript = ?, updated_at_utc = ?
          WHERE content_id = ? AND transcript IS NULL
        `).run(search, now, contentId);
        if (filled.changes === 1) {
          this.ledger.append({
            type: "content.transcript_filled", name: "Content Library transcript filled from speech track",
            status: "complete", channel: "web", actorType: "user", actorName: "web",
            subjectType: "content_item", subjectId: String(contentId),
            payload: { trackId, trackRevision: saved.revision },
          });
        }
      }
      database.exec("COMMIT");
      return saved;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}

import { createHash } from "node:crypto";
import { directorWordPattern } from "./director-text-search.mjs";

const maxBytes = 48 * 1024 ** 2;
const maxLineBytes = 1024 ** 2;
const chunkBytes = 256 * 1024;
const clockFields = ["sourceFileId", "screenFileId", "sourceOffsetMs", "durationMs", "width", "height"];

export async function readScreenOcr(r2, input, receipt) {
  const invalid = (message = "Screen OCR did not match the selected recording.") =>
    Object.assign(new Error(message), { statusCode: 422 });
  const { bytes, sha256 } = receipt?.ocr ?? {};
  if (receipt?.version !== 1 || receipt.requestId !== input.requestId
    || clockFields.some((field) => receipt[field] !== input[field])
    || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxBytes || !/^[a-f0-9]{64}$/u.test(sha256 ?? "")) {
    throw invalid("Invalid screen OCR receipt.");
  }
  let length = 0;
  let tail = "";
  let lastMs = -Infinity;
  let header;
  let snapshots = 0;
  let text = "";
  let searchable = new Set();
  const chunks = [];
  const hash = createHash("sha256");
  function flush() {
    if (!text) return;
    chunks.push({ text, search: [...searchable].join("\n") });
    text = "";
    searchable = new Set();
  }
  function readLine(line) {
    if (line.length > maxLineBytes) throw invalid("A screen OCR snapshot is too large.");
    const record = JSON.parse(line);
    if (!header) {
      if (record?.version !== 1 || record.timebase !== "recording_elapsed_ms" || record.sampleIntervalMs !== 500
        || record.detectionModel !== "PP-OCRv6_small_det" || record.recognitionModel !== "PP-OCRv6_small_rec"
        || clockFields.some((field) => record[field] !== input[field])) throw invalid();
      header = record;
    } else {
      const validLine = ({ text: value, box, confidence } = {}) => typeof value === "string" && value.trim()
        && Array.from(value).length <= 1000 && !/[\r\n\x00]/u.test(value) && Array.isArray(box) && box.length === 4
        && box.every(Number.isSafeInteger) && box[0] >= 0 && box[1] >= 0 && box[0] < box[2] && box[1] < box[3]
        && box[2] <= input.width && box[3] <= input.height && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1;
      if (!Number.isSafeInteger(record?.sourceMs) || record.sourceMs <= lastMs
        || record.sourceMs < input.sourceOffsetMs || record.sourceMs >= input.sourceOffsetMs + input.durationMs
        || !Array.isArray(record.lines) || !record.lines.every((entry) => entry && validLine(entry))) throw invalid();
      if (text.length + line.length > chunkBytes) flush();
      lastMs = record.sourceMs;
      snapshots += 1;
      for (const entry of record.lines) searchable.add(entry.text);
    }
    text += line;
  }
  try {
    for await (const chunk of await r2.open(input.keys.ocr)) {
      length += chunk.length;
      if (length > bytes || chunk.some((byte) => byte > 127)) throw invalid("Invalid screen OCR text or size.");
      hash.update(chunk);
      const buffer = tail + Buffer.from(chunk).toString("ascii");
      let offset = 0;
      for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n", offset)) {
        readLine(buffer.slice(offset, end + 1));
        offset = end + 1;
      }
      tail = buffer.slice(offset);
      if (tail.length > maxLineBytes) throw invalid("A screen OCR snapshot is too large.");
    }
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid("The screen OCR result is not valid JSON Lines.");
    throw error;
  }
  if (length !== bytes || hash.digest("hex") !== sha256 || !header || tail) {
    throw invalid("Screen OCR did not match the worker receipt.");
  }
  flush();
  return { chunks, summary: { ...header, bytes, snapshots, pages: chunks.length } };
}

export function screenOcrFilename(input) {
  return `${input.sourceFilename.replace(/\.mp4$/iu, "").slice(0, 165)}-text.jsonl`;
}

export function saveScreenOcr(database, id, input, result) {
  const insert = database.prepare(`
    INSERT INTO content_metadata_tracks (file_id, track_kind, label, original_filename, original_text,
      track_json, search_text, analysis_job_id, analysis_tool, analysis_first_frame)
    VALUES (?, 'screen_ocr', 'Screen text', ?, ?, ?, ?, ?, 'screen_ocr', ?)
  `);
  const filename = screenOcrFilename(input);
  result.chunks.forEach((chunk, page) => insert.run(input.screenFileId, filename, chunk.text,
    page === 0 ? JSON.stringify(result.summary) : "{}", chunk.search, id, page));
}

function screenOcrChunk(database, id, page) {
  const row = database.prepare(`SELECT original_text FROM content_metadata_tracks
    WHERE analysis_job_id = ? AND analysis_tool = 'screen_ocr' AND analysis_first_frame = ?`).get(id, page);
  if (!row) throw Object.assign(new Error("Screen OCR results are unavailable."), { statusCode: 404 });
  return row.original_text;
}

export function* downloadScreenOcr(database, id, pages) {
  for (let page = 0; page < pages; page += 1) yield screenOcrChunk(database, id, page);
}

export function screenOcrPage(database, id, page, pages) {
  if (!Number.isSafeInteger(page) || page < 0 || page >= pages) {
    throw Object.assign(new Error("Screen OCR page is out of range."), { statusCode: 400 });
  }
  const lines = screenOcrChunk(database, id, page).trimEnd().split("\n");
  return { page, pages, snapshots: lines.slice(page === 0 ? 1 : 0).map((line) => JSON.parse(line)) };
}

export function searchScreenOcrPages(database, id, pages, query) {
  if (query.length > 200) throw Object.assign(new Error("Search text is too long."), { statusCode: 400 });
  const pattern = directorWordPattern(query);
  if (!pattern) return { pages: [] };
  const read = database.prepare(`SELECT analysis_first_frame AS page, search_text FROM content_metadata_tracks
    WHERE analysis_job_id = ? AND analysis_tool = 'screen_ocr' AND analysis_first_frame >= ? AND analysis_first_frame < ?
    ORDER BY analysis_first_frame`);
  const matching = [];
  const batch = 12;
  for (let start = 0; start < pages; start += batch) {
    for (const { page, search_text: text } of read.all(id, start, Math.min(start + batch, pages))) {
      pattern.lastIndex = 0;
      if (pattern.test(text)) matching.push(Number(page));
    }
  }
  return { pages: matching };
}

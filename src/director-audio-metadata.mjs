import { createHash } from "node:crypto";
import { closeSync, createWriteStream, openSync, readSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const analysisTools = ["ffmpeg", "scipy", "librosa", "analyserNode"];
export const analysisLabels = { ffmpeg: "FFmpeg", scipy: "SciPy", librosa: "librosa", analyserNode: "AnalyserNode" };
const framesPerChunk = 2048;
const frameBytes = 128;
const headerEnding = ',"frames":[\n';
const footer = "]}\n";

function analysisError(message) {
  return Object.assign(new Error(message), { statusCode: 502 });
}

function readText(fd, bytes, position) {
  const buffer = Buffer.allocUnsafe(bytes);
  if (readSync(fd, buffer, 0, bytes, position) !== bytes || buffer.some((byte) => byte > 127)) {
    throw analysisError("The audio analysis contains incomplete or invalid text.");
  }
  return buffer.toString("ascii");
}

export async function stageAudioMeasurements(r2, key, filename, artifact, tool, input, grid, audioStartMs) {
  const hash = createHash("sha256");
  let length = 0;
  await pipeline(Readable.from(await r2.open(key)), new Transform({
    transform(chunk, _encoding, callback) {
      length += chunk.length;
      if (length > artifact.bytes) return callback(analysisError("The audio analysis is bigger than its job receipt."));
      hash.update(chunk);
      callback(null, chunk);
    },
  }), createWriteStream(filename, { flags: "wx" }));
  if (length !== artifact.bytes || hash.digest("hex") !== artifact.sha256) {
    throw analysisError("The audio analysis did not match its job receipt.");
  }

  const fd = openSync(filename, "r");
  try {
    const prefix = readText(fd, artifact.frameDataOffset, 0);
    if (!prefix.endsWith(headerEnding) || readText(fd, footer.length, length - footer.length) !== footer) {
      throw analysisError("The audio analysis has invalid JSON framing.");
    }
    const header = JSON.parse(prefix.slice(0, -headerEnding.length) + "}");
    if (header.version !== 1 || header.analyzer !== tool || header.sourceFileId !== input.sourceFileId
      || header.timebase !== "recording_elapsed_ms" || header.firstFrameMs !== audioStartMs + grid.hopMs
      || header.hopMs !== grid.hopMs || header.frameCount !== grid.frameCount || header.rowBytes !== grid.rowBytes
      || typeof header.toolVersion !== "string" || !Array.isArray(header.columns)
      || header.columns.length < 1 || !header.columns.every((column) => typeof column === "string")) {
      throw analysisError("The audio analysis does not match its recording clock.");
    }
    return { filename, bytes: length, frameDataOffset: artifact.frameDataOffset, columns: header.columns, header };
  } finally {
    closeSync(fd);
  }
}

export function saveAudioMeasurements(database, jobId, sourceFileId, stem, tool, staged) {
  const { header, filename, frameDataOffset, bytes } = staged;
  const label = `${analysisLabels[tool]} audio analysis`;
  const insert = database.prepare(`
    INSERT INTO content_metadata_tracks (file_id, track_kind, label, original_filename, original_text, track_json, search_text,
      analysis_job_id, analysis_tool, analysis_first_frame)
    VALUES (?, 'audio_analysis', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const fd = openSync(filename, "r");
  try {
    for (let first = 0; first < header.frameCount; first += framesPerChunk) {
      const position = first === 0 ? 0 : frameDataOffset + first * frameBytes;
      const stop = first + framesPerChunk >= header.frameCount ? bytes : frameDataOffset + (first + framesPerChunk) * frameBytes;
      const text = readText(fd, stop - position, position);
      insert.run(sourceFileId, label, `${stem}-${tool}-audio-analysis.json`, text,
        first === 0 ? JSON.stringify(header) : "{}", first === 0 ? [label, stem, header.toolVersion, ...header.columns].join(" ") : "",
        jobId, tool, first);
    }
  } finally {
    closeSync(fd);
  }
}

function chunkReader(database, jobId, tool) {
  const query = database.prepare(`
    SELECT original_text FROM content_metadata_tracks
    WHERE analysis_job_id = ? AND analysis_tool = ? AND analysis_first_frame = ?
  `);
  return (first) => {
    const { original_text: text } = query.get(jobId, tool, first) ?? {};
    if (typeof text !== "string") throw analysisError("Saved audio measurements are incomplete.");
    return text;
  };
}

export function audioMeasurementRows(database, jobId, tool, artifact, first, stop) {
  const read = chunkReader(database, jobId, tool);
  const result = [];
  for (let frame = first; frame < stop;) {
    const chunkStart = Math.floor(frame / framesPerChunk) * framesPerChunk;
    const text = read(chunkStart);
    const headerLength = chunkStart === 0 ? artifact.frameDataOffset : 0;
    for (const end = Math.min(stop, chunkStart + framesPerChunk); frame < end; frame += 1) {
      const position = headerLength + (frame - chunkStart) * frameBytes;
      const row = JSON.parse(text.slice(position, position + frameBytes).replace(/^[ ,]+/u, ""));
      if (!Array.isArray(row) || row.length !== artifact.columns.length
        || !row.every((value) => value == null || Number.isFinite(value))) {
        throw analysisError("Saved audio measurements could not be read.");
      }
      result.push(row);
    }
  }
  return result;
}

export function* audioMeasurementDownload(database, jobId, tool, frameCount) {
  const read = chunkReader(database, jobId, tool);
  for (let first = 0; first < frameCount; first += framesPerChunk) yield read(first);
}

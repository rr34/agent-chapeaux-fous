import { createHash } from "node:crypto";

const framesPerChunk = 128;
const sampleRate = 22050;
const hop = 512;
const maxBytes = 48 * 1024 ** 2;
export const maxHarmonyMs = 480_000;
const prefixEnding = ',"frames":[\n';
const suffix = "]}\n";
const labels = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const currentChordMethod = "contrast_continuity_v2";
export const pianoBinCount = 88;
const finiteRange = (value, low, high) => Number.isFinite(value) && low <= value && value <= high;

export function harmonyError(message, statusCode = 422) {
  return Object.assign(new Error(message), { statusCode });
}

export async function readHarmonyResult(r2, input, receipt) {
  const { bytes, sha256 } = receipt?.harmony ?? {};
  if (receipt?.version !== 1 || ["requestId", "sourceFileId", "startMs", "endMs"].some((key) => receipt[key] !== input[key])
    || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maxBytes || !/^[a-f0-9]{64}$/u.test(sha256 ?? "")) {
    throw harmonyError("Invalid harmony analysis receipt.");
  }
  const hash = createHash("sha256");
  const chunks = [];
  const invalid = () => harmonyError("Saved harmony data does not match the selected recording range.");
  const expectedFrames = Math.ceil(Math.round((input.endMs - input.startMs) * sampleRate / 1000) / hop);
  let length = 0;
  let tail = "";
  let header;
  let frame = 0;
  let first = 0;
  let lines = [];
  let ended = false;

  function readLine(line) {
    if (!header) {
      if (!line.endsWith(prefixEnding)) throw invalid();
      header = JSON.parse(line.slice(0, -prefixEnding.length) + "}");
      const { frameCount, cqt, chordSegments } = header;
      if (header.version !== 1 || header.timebase !== "recording_elapsed_ms" || header.peakFftSize !== 4096
        || ["sourceFileId", "startMs", "endMs"].some((key) => header[key] !== input[key])
        || header.sampleRateHz !== sampleRate || header.hopSamples !== hop || frameCount !== expectedFrames
        || !validGrid(cqt, input)
        || !validTuning(cqt, input)
        || !Array.isArray(header.pitchClasses) || header.pitchClasses.join() !== labels.join()
        || (input.chordMethod != null && input.chordMethod !== header.chordMethod)
        || !Array.isArray(chordSegments) || chordSegments.length > Math.ceil(frameCount / 16)
        || !chordSegments.every((chord, index) => chord && typeof chord.symbol === "string"
          && /^(?:[ACDFG]#?|[BE])(?:maj7|m7|m|dim|aug|sus[24]|7)?$/u.test(chord.symbol)
          && Number.isSafeInteger(chord.startMs) && Number.isSafeInteger(chord.endMs)
          && chord.startMs >= (chordSegments[index - 1]?.endMs ?? input.startMs)
          && chord.endMs > chord.startMs && chord.endMs <= input.endMs && finiteRange(chord.score, 0, 1)
          && (header.chordMethod !== currentChordMethod || typeof chord.tentative === "boolean"))) throw invalid();
      lines.push(line);
      return;
    }
    if (frame === expectedFrames) {
      if (ended || line !== suffix) throw invalid();
      lines.push(line);
      chunks.push({ first, text: lines.join("") });
      ended = true;
      return;
    }

    if (line.startsWith(",") !== (frame > 0)) throw invalid();
    const row = JSON.parse(frame === 0 ? line : line.slice(1));
    if (!Array.isArray(row) || row.length !== 5) throw invalid();
    const [ms, level, chroma, cqtValues, peaks] = row;
    if (ms !== input.startMs + Math.round(frame * hop * 1000 / sampleRate) || !finiteRange(level, -120, 0)
      || !Array.isArray(chroma) || chroma.length !== 12 || !chroma.every((value) => finiteRange(value, 0, 1))
      || !Array.isArray(cqtValues) || cqtValues.length !== header.cqt.binCount || !cqtValues.every((value) => finiteRange(value, -96, 0))
      || !Array.isArray(peaks) || peaks.length > 8 || !peaks.every((peak) =>
        Array.isArray(peak) && peak.length === 2 && finiteRange(peak[0], 27, sampleRate / 2)
          && finiteRange(peak[1], -100, 6))) throw invalid();
    lines.push(line);
    frame += 1;
    if (frame < expectedFrames && frame % framesPerChunk === 0) {
      chunks.push({ first, text: lines.join("") });
      first = frame;
      lines = [];
    }
  }

  try {
    for await (const chunk of await r2.open(input.keys.harmony)) {
      length += chunk.length;
      if (length > bytes) throw harmonyError("Harmony analysis exceeds its receipt size.");
      if (chunk.some((byte) => byte > 127)) throw harmonyError("Harmony analysis contains invalid text.");
      hash.update(chunk);
      const text = tail + Buffer.from(chunk).toString("ascii");
      let offset = 0;
      for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", offset)) {
        readLine(text.slice(offset, end + 1));
        offset = end + 1;
      }
      tail = text.slice(offset);
      if (tail.length > (header ? 4096 : 256 * 1024)) throw invalid();
    }
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid();
    throw error;
  }
  if (length !== bytes || hash.digest("hex") !== sha256) throw harmonyError("Harmony analysis did not match its receipt.");
  if (!ended || tail) throw invalid();
  return { summary: { ...header, bytes }, chunks };
}

function validGrid(cqt, input) {
  if (cqt?.referenceHz !== 440 || (input.noteBinCount != null && cqt.binCount !== input.noteBinCount)) return false;
  return (cqt.binCount === pianoBinCount && cqt.firstMidi === 21 && cqt.binsPerOctave === 12)
    || (cqt.binCount === 252 && cqt.firstMidi === 24 && cqt.binsPerOctave === 36);
}

function validTuning(cqt, input) {
  if (input.tuningSignature == null) return true;
  const { tuningMethod, tuningCents, effectiveA4Hz, firstHz, firstMidi, rejectedTuningCents } = cqt;
  if (!finiteRange(tuningCents, -100, 100)
    || Math.abs(effectiveA4Hz - 440 * 2 ** (tuningCents / 1200)) > .01 || !Number.isFinite(effectiveA4Hz)
    || Math.abs(firstHz - effectiveA4Hz * 2 ** ((firstMidi - 69) / 12)) > .01 || !Number.isFinite(firstHz)
    || (rejectedTuningCents != null && (tuningMethod !== "concert_pitch_fallback" || !finiteRange(rejectedTuningCents, -50, 50)))) return false;
  if (input.tuningCents != null) return tuningMethod === "manual" && tuningCents === input.tuningCents;
  return (tuningMethod === "estimated" && Math.abs(tuningCents) <= 50)
    || (tuningMethod === "concert_pitch_fallback" && tuningCents === 0);
}

export function saveHarmonyMetadata(database, id, input, result) {
  const filename = harmonyFilename(input);
  const insert = database.prepare(`
    INSERT INTO content_metadata_tracks (file_id, track_kind, label, original_filename, original_text,
      track_json, search_text, analysis_job_id, analysis_tool, analysis_first_frame)
    VALUES (?, 'audio_analysis', 'Music harmony analysis', ?, ?, ?, ?, ?, 'harmony', ?)
  `);
  for (const { first, text } of result.chunks) {
    insert.run(input.sourceFileId, filename, text, first === 0 ? JSON.stringify(result.summary) : "{}",
      first === 0 ? `music harmony chromagram chroma CQT spectral peaks ${input.sourceFilename} ${result.summary.chordSegments.map(({ symbol }) => symbol).join(" ")}` : "",
      id, first);
  }
}

export function harmonyFilename(input) {
  return `${input.sourceFilename.replace(/\.(?:mp4|mp3|m4a|wav)$/iu, "").slice(0, 155)}-harmony-${input.startMs}-${input.endMs}.json`;
}

function harmonyChunk(database, id, first) {
  const row = database.prepare(`
    SELECT original_text FROM content_metadata_tracks
    WHERE analysis_job_id = ? AND analysis_tool = 'harmony' AND analysis_first_frame = ?
  `).get(id, first);
  if (!row) throw harmonyError("Saved harmony measurements are unavailable.", 404);
  return row.original_text;
}

export function* harmonyDownload(database, id, frameCount) {
  for (let first = 0; first < frameCount; first += framesPerChunk) yield harmonyChunk(database, id, first);
}

function readHarmonyFrames(database, id, first, stop) {
  const rows = [];
  for (let index = first; index < stop;) {
    const chunkStart = Math.floor(index / framesPerChunk) * framesPerChunk;
    let chunk = harmonyChunk(database, id, chunkStart);
    if (chunkStart === 0) chunk = chunk.slice(chunk.indexOf(prefixEnding) + prefixEnding.length);
    const lines = chunk.split("\n");
    for (const end = Math.min(stop, chunkStart + framesPerChunk); index < end; index += 1) {
      rows.push(JSON.parse(lines[index - chunkStart].replace(/^,/u, "")));
    }
  }
  return rows;
}

export function harmonyRows(database, id, input, startMs, endMs) {
  const hopMs = hop * 1000 / sampleRate;
  const first = Math.max(0, Math.floor((startMs - input.startMs) / hopMs));
  const stop = Math.min(input.harmony.frameCount, Math.ceil((endMs - input.startMs) / hopMs) + 1);
  return { hopMs, rows: readHarmonyFrames(database, id, first, stop).filter(([ms]) => ms >= startMs && ms <= endMs) };
}

export function harmonyFrame(database, id, input, sourceMs) {
  if (!Number.isSafeInteger(sourceMs) || sourceMs < input.startMs || sourceMs >= input.endMs) {
    throw harmonyError("Move the playhead inside the analyzed music range.", 400);
  }
  const index = Math.min(input.harmony.frameCount - 1, Math.round((sourceMs - input.startMs) * sampleRate / (hop * 1000)));
  const [[frameMs, rmsDbfs, chroma, cqtDb, spectralPeaksHzDbfs]] = readHarmonyFrames(database, id, index, index + 1);
  return { sourceMs: frameMs, rmsDbfs, chroma, cqtDb, spectralPeaksHzDbfs };
}

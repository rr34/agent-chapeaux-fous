import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DirectorExtractions } from "../src/director-extractions.mjs";
import { currentChordMethod } from "../src/director-harmony.mjs";

test("harmony stages a short range, commits time-indexed metadata, and removes only temporary assets", async () => {
  const input = { requestId: "c9e68d36-77cd-4b70-bd4d-5e8c1205194f",
    contentId: 4, sourceFileId: 42, startMs: 5000, endMs: 9500 };
  const audio = { media_kind: "video", mime_type: "video/mp4", storage_provider: "r2",
    storage_bucket: "test", storage_path: "recording.mp4", original_filename: "recording.mp4", duration_ms: 20_000 };
  const submissions = [];
  const metadata = new Map();
  const removed = [];
  const compiled = [];
  let row;
  let committed = false;
  let resultBytes;

  const director = new DirectorExtractions({
    store: { requireReady: () => ({
      exec(sql) { if (sql === "COMMIT") committed = true; },
      prepare(sql) {
        return {
          get(...args) {
            if (sql.includes("SELECT primary_file_id")) return { primary_file_id: 42 };
            if (sql.includes("SELECT file_id FROM files")) return { file_id: 42 };
            if (sql.includes("SELECT original_text")) return { original_text: metadata.get(args[1]) };
            if (sql.includes("INSERT INTO video_jobs")) {
              row = { video_job_id: 9, content_id: args[3], template: args[0], status: "preparing", input_json: args[1] };
            }
            return row;
          },
          run(...args) {
            if (sql.includes("INSERT INTO content_metadata_tracks")) {
              const [fileId, filename, text, header, search, jobId, first] = args;
              assert.equal(fileId, 42);
              assert.equal(jobId, 9);
              assert.equal(filename, "recording-harmony-5000-9500.json");
              compiled.push({ header, search });
              metadata.set(first, text);
            }
            if (sql.includes("SET input_json = ?, status")) row = { ...row, status: args[1], input_json: args[0] };
            if (sql.includes("SET status = 'complete', input_json")) row = { ...row, status: "complete", input_json: args[0] };
            return { changes: 1 };
          },
        };
      },
    }) },
    ledger: { file: () => audio, registerFile: () => assert.fail("Harmony allocated a numbered file") },
    r2: { bucket: "test", signDownload: async () => "source-url", signUpload: async (key) => ({ url: key }),
      async open() { return [resultBytes.subarray(0, 1000), resultBytes.subarray(1000)]; },
      async remove(key) { assert.ok(committed); removed.push(key); },
    },
    runpod: { endpointId: "cpu", async submit(spec) { submissions.push(spec); return { id: "run-harmony" }; } },
  });
  director.recordEvent = () => 1;
  await assert.rejects(director.createHarmony({ ...input, endMs: 5250 }), /1 second to 8 minutes/u);
  await assert.rejects(director.createHarmony({ ...input, endMs: 485001 }), /1 second to 8 minutes/u);
  await assert.rejects(director.createHarmony({ ...input, tuningCents: 101 }), /whole-cent offset/u);
  const queued = await director.createHarmony(input);
  assert.equal(queued.id, 9);
  assert.equal(submissions[0].task, "session.analyze-harmony");
  assert.equal(submissions[0].startMs, 5000);
  assert.equal(submissions[0].endMs, 9500);
  assert.equal(submissions[0].tuningCents, null);
  assert.equal((await director.createHarmony(input)).id, 9);
  assert.equal(submissions.length, 1);

  const file = JSON.parse(row.input_json);
  const frameCount = Math.ceil(Math.round(4.5 * 22050) / 512);
  const header = { version: 1, sourceFileId: 42, startMs: 5000, endMs: 9500, peakFftSize: 4096,
    timebase: "recording_elapsed_ms", sampleRateHz: 22050, hopSamples: 512, frameCount,
    cqt: { firstMidi: 21, firstHz: 27.5, binCount: 88, binsPerOctave: 12,
      referenceHz: 440, tuningMethod: "estimated", tuningCents: 0, effectiveA4Hz: 440 },
    pitchClasses: ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"],
    chordMethod: currentChordMethod,
    chordSegments: [{ symbol: "C", startMs: 5000, endMs: 9500, score: 0.94, tentative: false }] };
  const frames = Array.from({ length: frameCount }, (_, i) => [5000 + Math.round(i * 512000 / 22050),
    -22, Array.from({ length: 12 }, () => 0.2), Array.from({ length: 88 }, () => -3), [[440, -15]]]);
  resultBytes = Buffer.from(JSON.stringify(header).slice(0, -1) + ',"frames":[\n' + frames.map(JSON.stringify).join("\n,") + "\n]}\n");
  committed = false;
  const result = await director.finishHarmony(9, file, { ...input, version: 1,
    harmony: { bytes: resultBytes.length, sha256: createHash("sha256").update(resultBytes).digest("hex") } });
  assert.equal(result.status, "complete");
  assert.deepEqual(result.measurements.chordSegments, header.chordSegments);
  assert.equal(result.measurements.currentChordEstimates, true);
  assert.equal(result.measurements.cqt.tuningMethod, "estimated");
  assert.deepEqual([...metadata.keys()], [0, 128]);
  assert.match(compiled[0].search, /chromagram/u);
  assert.equal(compiled[1].search, "");
  assert.deepEqual(removed, Object.values(file.keys));
  assert.deepEqual(Buffer.from([...director.downloadHarmony(9).chunks].join("")), resultBytes);
  assert.equal(director.compareHarmony(9, frames[129][0]).sourceMs, frames[129][0]);
  assert.deepEqual(director.compareHarmony(9, frames[129][0]).spectralPeaksHzDbfs, [[440, -15]]);
  assert.throws(() => director.compareHarmony(9, 9500), /inside the analyzed music range/u);
  const matte = director.matteHarmonyWindow(42, 9, ["note-60", "chroma-0", "rmsDbfs"], 20_000, 5000, 6000);
  assert.equal(matte.firstFrameMs, 5000);
  assert.equal(matte.hopMs, 512_000 / 22_050);
  assert.deepEqual(matte.rows[0], [-3, 0.2, -22]);
  assert.throws(() => director.matteHarmonyWindow(43, 9, ["note-60"], 20_000, 5000, 6000), /for this source/u);
  const keys = director.matteStripeSignal(42, 20_000, 5000, 6000, {
    analysisJobId: 9, source: "cqt", lowMidi: 60, highMidi: 62, blackDb: -60, whiteDb: 0, response: "instant",
  });
  assert.equal(keys.stripeCount, 3);
  assert.deepEqual([...Buffer.from(keys.levels, "base64").subarray(0, 3)], [242, 242, 242]);
  const pitchClasses = director.matteStripeSignal(42, 20_000, 5000, 6000, {
    analysisJobId: 9, source: "pitch-class", response: "instant",
  });
  assert.equal(pitchClasses.stripeCount, 12);
  assert.deepEqual([...Buffer.from(pitchClasses.levels, "base64").subarray(0, 12)], Array(12).fill(51));
  await assert.rejects(director.createAudioMatte({ ...input, mattePattern: "stripes", matteStripes: {
    analysisJobId: 9, source: "cqt", lowMidi: 72, highMidi: 60, blackDb: -60, whiteDb: 0, response: "instant",
  } }), /note range/u);
});

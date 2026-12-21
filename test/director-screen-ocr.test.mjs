import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DirectorExtractions } from "../src/director-extractions.mjs";

test("screen OCR focus hints use the saved keyboard alignment and screen clock", async () => {
  const keyboard = { recordingFileId: 42, trackId: 8, trackRevision: 2,
    first: { keyboardUs: 1_000_000, sourceUs: 2_000_000 }, last: { keyboardUs: 9_000_000, sourceUs: 10_000_000 } };
  const database = { prepare: () => ({ get: () => ({ primary_file_id: 42, director_json: JSON.stringify({ studio: { keyboard } }) }) }) };
  const tracks = {
    read: () => ({ kind: "keyboard", timingRevision: 2, data: {} }),
    keyboardWorkingEvents: async () => [
      { type: "window_initial", elapsedUs: 0 },
      { type: "window_title_change", elapsedUs: 2_000_000 },
      { type: "window_focus_change", elapsedUs: 3_000_000 },
      { type: "window_focus_change", elapsedUs: 3_100_000 },
      { type: "privacy_boundary", elapsedUs: 4_000_000 },
      { type: "window_change", elapsedUs: 4_100_000 },
      { type: "window_change", elapsedUs: 5_000_000 },
    ],
  };
  const director = new DirectorExtractions({ store: { requireReady: () => database }, tracks });
  const clock = { sourceFileId: 42, sourceOffsetMs: 1000, durationMs: 10_000 };
  assert.deepEqual(await director.screenFocusFrames(4, clock), [2875, 4875]);
  assert.deepEqual(await director.screenFocusFrames(4, { ...clock, sourceFileId: 51 }), []);
});

test("Director sends a saved screen crop to the GPU and imports timed searchable text before removing staging", async () => {
  const requestId = "4c23a880-0e10-473a-9c99-12b981b01681";
  const clock = { sourceFileId: 42, screenFileId: 51, sourceOffsetMs: 225, durationMs: 5000, width: 160, height: 96 };
  const queued = [];
  const chunks = [];
  const removed = [];
  let committed = false;
  let row;
  let bytes;
  const database = {
    exec(sql) { if (sql === "COMMIT") committed = true; },
    prepare(sql) {
      return {
        all(id, start, end) {
          assert.match(sql, /SELECT analysis_first_frame AS page, search_text/u);
          assert.equal(id, 9);
          return chunks.slice(start, end).map((chunk) => ({ page: chunk[6], search_text: chunk[4] }));
        },
        get(...args) {
          if (sql.includes("SELECT primary_file_id")) return { primary_file_id: 42 };
          if (sql.includes("SELECT original_text")) return { original_text: chunks[args[1]][2] };
          if (sql.includes("AND track.file_id = ?")) return { ...row, track_id: 13, revision: 1 };
          if (sql.includes("INSERT INTO video_jobs")) {
            row = { video_job_id: 9, content_id: args[3], template: args[0], status: "preparing", input_json: args[1] };
          }
          return row;
        },
        run(...args) {
          if (sql.includes("INSERT INTO content_metadata_tracks")) chunks.push(args);
          if (sql.includes("SET input_json = ?, status = 'rendering'")) row = { ...row, status: "rendering", input_json: args[0] };
          if (sql.includes("SET status = 'complete', input_json")) row = { ...row, status: "complete", input_json: args[0] };
          return { changes: 1 };
        },
      };
    },
  };
  const director = new DirectorExtractions({
    store: { requireReady: () => database },
    ledger: { registerFile: () => assert.fail("OCR output was registered as a numbered file") },
    r2: {
      signDownload: async (key) => key,
      signUpload: async (key, { contentType }) => {
        assert.ok(["application/x-ndjson", "application/json"].includes(contentType));
        return { url: key };
      },
      open: async () => [bytes.subarray(0, 13), bytes.subarray(13, 409), bytes.subarray(409)],
      remove: async (key) => {
        assert.ok(committed);
        removed.push(key);
      },
    },
    runpod: { async submit() { assert.fail("OCR was submitted to the CPU"); } },
    runpodGpu: { endpointId: "gpu", async submit(spec) { queued.push(spec); return { id: "run-ocr" }; } },
  });
  director.screenOcrSources = (contentId, screenFileId) => {
    assert.equal(contentId, 4);
    return screenFileId === 51 ? [{ ...clock, sourceFilename: "screen.mp4", storagePath: "source.mp4", sourceBytes: 1000 }] : [];
  };
  director.recordEvent = () => 1;
  await assert.rejects(director.createScreenOcr({ requestId, contentId: 4, screenFileId: 99 }), /attached screen video/u);
  assert.equal((await director.createScreenOcr({ requestId, contentId: 4, screenFileId: 51 })).status, "rendering");
  assert.equal((await director.createScreenOcr({ requestId, contentId: 4, screenFileId: 51 })).id, 9);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].task, "session.screen-ocr");
  assert.equal(queued[0].sourceOffsetMs, 225);
  const header = { version: 1, ...clock, timebase: "recording_elapsed_ms", sampleIntervalMs: 500,
    detectionModel: "PP-OCRv6_small_det", recognitionModel: "PP-OCRv6_small_rec" };
  const events = [{ sourceMs: 225, lines: [{ text: "npm run test", box: [4, 8, 100, 26], confidence: 0.9 }] },
    { sourceMs: 1725, lines: [] }];
  bytes = Buffer.from([header, ...events].map((value) => JSON.stringify(value)).join("\n") + "\n");
  const input = JSON.parse(row.input_json);
  committed = false;
  const completed = await director.finishScreenOcr(9, input, { version: 1, requestId, ...clock,
    ocr: { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } });
  assert.deepEqual(completed.result, { snapshots: 2, pages: 1 });
  assert.equal(chunks[0][0], 51);
  assert.equal(chunks[0][4], "npm run test");
  assert.deepEqual(removed, Object.values(input.keys));
  const download = director.downloadScreenOcr(9);
  assert.equal(Buffer.from([...download.chunks].join("")).compare(bytes), 0);
  assert.deepEqual(director.screenOcrPage(9, 0).snapshots, events);
  assert.deepEqual(director.searchScreenOcrPages(9, "RUN"), { pages: [0] });
  assert.deepEqual(director.searchScreenOcrPages(9, "un"), { pages: [] });
  assert.deepEqual(director.screenAlignmentEvidence(4, [{ fileId: 51, screenCrop: true, sourceOffsetMs: 800 }], 5000), [{
    trackId: 13, trackRevision: 1, kind: "screen", sourceUs: 800_000, screenOffsetMs: 800, text: "npm run test",
  }]);
  assert.deepEqual(director.screenAlignmentEvidence(4, [{ fileId: 51, screenCrop: true, sourceOffsetMs: null }], 5000), []);
  assert.throws(() => director.screenOcrPage(9, 1), /out of range/u);
});

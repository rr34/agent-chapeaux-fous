import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createRunpodExtractionClient, DirectorExtractions, validateDirectorCrop } from "../src/director-extractions.mjs";
import { matteEnvelope } from "../src/director-audio-matte.mjs";

test("a matte opens quickly on an onset and releases gradually", () => {
  const result = matteEnvelope("onset", ["onsetStrength"], [[0], [9], [0], [0]], 64);
  assert.equal(result[0], 0);
  assert.ok(result[1] > 230 && result[2] < result[1] && result[2] > result[3] && result[3] > 0);
  assert.equal(matteEnvelope("bass", ["rmsDbfs"], [[-10]], 64), null);
});

for (const pattern of [null, "flame", "multiple"]) test(`audio-only ${pattern ?? "legacy"} matte uses saved measurements and registers its MP4s`, async () => {
  const sourceFileId = 42;
  const analysisJobId = 7;
  const source = { media_kind: "audio", original_filename: "song.mp3", duration_ms: 3000,
    storage_provider: "r2", storage_bucket: "test", storage_path: "song.mp3" };
  const saved = { id: analysisJobId, input: { timing: { sourceDurationMs: 3000, audioStartMs: 0, audioDurationMs: 3000 },
    analysis: { grid: { hopMs: 64, frameCount: 47 }, artifacts: { scipy: {}, librosa: {} } } } };
  let row;
  const files = [];
  const database = {
    exec() {},
    prepare(sql) {
      if (sql.includes("FROM content_items")) return { get: () => ({ primary_file_id: null }) };
      if (sql.includes("FROM content_files_join") || sql.includes("FROM files")) return { get: () => ({ file_id: sourceFileId }) };
      if (sql.includes("INSERT INTO video_jobs")) return { get: (template, input_json, _, content_id) => {
        row = { video_job_id: 9, content_id, template, input_json, status: "rendering" };
        return row;
      } };
      return { run(outputFileId, outputs) {
        if (sql.includes("SET status = 'complete'")) row = { ...row, status: "complete", output_file_id: outputFileId };
        if (sql.includes("$.matteOutputs")) {
          const matteOutputs = JSON.parse(sql.includes("SET status = 'complete'") ? outputs : outputFileId);
          row.input_json = JSON.stringify({ ...JSON.parse(row.input_json), matteOutputs });
        }
      } };
    },
  };
  const service = new DirectorExtractions({
    store: { requireReady: () => database },
    ledger: { file: () => source, r2FileByKey: () => null, registerFile: (value) => ({ fileId: files.push(value) + 9 }) },
    r2: { bucket: "test", signDownload: async (key) => key,
      signUpload: async (key, { contentType }) => ({ url: `${key}:${contentType}` }),
      stat: async () => ({ byte_size: 500, mime_type: "video/mp4" }) },
  });
  service.audioAnalysisRows = (source, analysis) => {
    assert.deepEqual([source, analysis], [sourceFileId, analysisJobId]);
    return [{}];
  };
  service.analysisFiles = () => saved;
  service.audioPlaybackRows = async (_saved, first, stop, tools) => {
    assert.equal(first, 0);
    if (tools[0] === "librosa") return [{ columns: ["onsetStrength"], rows: Array.from({ length: stop }, (_, i) => [i % 6]) }];
    assert.deepEqual(tools, ["scipy"]);
    return [{ columns: ["0-80HzDb", "80-160HzDb"], rows: Array.from({ length: stop }, (_, i) => i < 5 ? [-60, -60] : [-20, -20]) }];
  };
  service.activeShortJob = () => row;
  service.workerForSubmission = () => ({ endpointId: "cpu" });
  service.recordEvent = () => 1;
  service.submit = async (_id, input, spec) => ({ input, spec });
  service.row = () => row;
  const matteMappings = [
    { metric: "bass", analysisJobId, control: "height", response: "smooth", amount: 100 },
    { metric: "onset", analysisJobId, control: "core", response: "pulse", amount: 75 },
  ];
  const multiple = pattern === "multiple";
  const options = { requestId, contentId: 4, sourceFileId, startMs: 0, endMs: 2000, resolution: 420,
    ...(multiple ? { matteLayers: [{ pattern: "flame", mappings: matteMappings },
      { pattern: "ripple", mappings: [{ ...matteMappings[1], control: "size" }] }] }
      : pattern ? { mattePattern: pattern, matteMappings } : { analysisJobId, matteMetric: "bass" }) };
  await assert.rejects(service.createAudioMatte({ ...options, matteFormat: "alpha" }), /grayscale MP4/u);
  const { input, spec } = await service.createAudioMatte(options);
  assert.equal(spec.task, "session.render-audio-matte");
  assert.equal(spec.matteFormat, "luma");
  assert.equal(spec.sourceUrl, "song.mp3");
  const firstLayer = multiple ? spec.matteLayers[0] : spec;
  const alpha = pattern ? firstLayer.signals[0].alpha : spec.alpha;
  assert.equal(alpha[0], 0);
  assert.ok(alpha.at(-1) > 245);
  if (pattern) {
    assert.deepEqual(firstLayer.signals.map(({ control, amount }) => [control, amount]), [["height", 100], ["core", 75]]);
    assert.match(firstLayer.outputUrls.core, /core\.mp4:video\/mp4$/u);
  }
  assert.match(firstLayer.outputUrls.video, /matte\.mp4:video\/mp4$/u);
  if (multiple) assert.equal(spec.matteLayers[1].signals[0].control, "size");
  assert.equal((await service.createAudioMatte(options)).id, 9);
  await assert.rejects(service.createAudioMatte({ ...options, matteFormat: "alpha" }), { statusCode: 409 });
  const media = { width: 630, height: 420, durationMs: 2000, hasAudio: true };
  const video = { bytes: 500, sha256: "a".repeat(64) };
  const output = { ...media, format: "mp4", video };
  const flame = { ...output, mattePattern: "flame", core: { ...media, ...video } };
  const job = await service.finishShort(9, input, { version: 1, requestId, startMs: 0, endMs: 2000,
    ...(multiple ? { layers: [flame, { ...output, mattePattern: "ripple" }] }
      : pattern ? flame : { ...output, matteMetric: "bass" }) });
  assert.equal(job.outputFileId, 10);
  assert.deepEqual(files.map(({ originalFilename }) => originalFilename), multiple
    ? ["matte-flame-1-body-luma-song-0-2000-420p.mp4", "matte-flame-1-core-luma-song-0-2000-420p.mp4", "matte-ripple-2-luma-song-0-2000-420p.mp4"]
    : pattern
    ? ["matte-flame-body-luma-song-0-2000-420p.mp4", "matte-flame-core-luma-song-0-2000-420p.mp4"]
    : ["matte-bass-luma-song-0-2000-420p.mp4"]);
  if (multiple) assert.deepEqual(job.matteOutputs.map(({ pattern, index, layer }) => [pattern, index, layer]),
    [["flame", 0, "body"], ["flame", 0, "core"], ["ripple", 1, "matte"]]);
  else if (pattern) assert.deepEqual(job.matteOutputs, [{ layer: "body", fileId: 10 }, { layer: "core", fileId: 11 }]);
  if (multiple) {
    row = undefined;
    let staged;
    service.r2.putBuffer = async (key, payload) => { staged = { key, payload }; };
    service.matteStripeSignal = () => ({ stripeCount: 88, levels: "A".repeat(9_000_000) });
    const { spec: stagedSpec } = await service.createAudioMatte({ ...options, matteLayers: [
      ...options.matteLayers, { pattern: "stripes", stripes: {
        analysisJobId, source: "cqt", lowMidi: 21, highMidi: 108, blackDb: -60, whiteDb: 0, response: "instant",
      } },
    ] });
    assert.equal(stagedSpec.matteLayers, undefined);
    assert.equal(stagedSpec.stagedMatteLayers.bytes, staged.payload.length);
    assert.equal(stagedSpec.stagedMatteLayers.url, staged.key);
    assert.equal(stagedSpec.stagedMatteLayers.sha256, createHash("sha256").update(staged.payload).digest("hex"));
  }
});

test("automatic sync saves one marked tap, upgrades to a drift fit, and ignores stale captures", async () => {
  let plan = { version: 1 };
  let revision = 5;
  const database = { prepare(sql) {
    if (sql.includes("FROM content_items")) return { get: () => ({ primary_file_id: 12, director_json: JSON.stringify(plan) }) };
    if (sql.includes("FROM content_metadata_tracks")) return { get: () => ({ track_id: 7, revision, timing_revision: 3 }) };
    return { run: (text) => { plan = JSON.parse(text); } };
  } };
  const patterns = { first: [{ keyboardUs: 2_000_000, offsetsMs: [0], marked: true }], last: [], checks: [], marked: true };
  const extraction = new DirectorExtractions({ store: { requireReady: () => database },
    tracks: { read: () => ({ kind: "keyboard", revision }), keyboardSyncPatterns: async () => patterns } });
  extraction.recordEvent = () => {};
  assert.deepEqual(await extraction.syncPatterns(2, 7), { trackId: 7, trackRevision: 5, patterns });
  const sync = { trackId: 7, trackRevision: 5, patterns: { marked: true }, matches: {
    first: [{ keyboardUs: 2_000_000, sourceUs: 1_000_000, score: 0.91 }],
    last: [{ keyboardUs: 12_000_000, sourceUs: 11_001_000, score: 0.92 }],
  } };
  const single = { ...sync, patterns, matches: { first: sync.matches.first, last: [] } };
  const ambiguous = { ...single, matches: { first: [...single.matches.first, {
    keyboardUs: 2_000_000, sourceUs: 1_500_000, score: 0.86,
  }] } };
  assert.match(extraction.saveAutomaticKeyboardAlignment(1, 2, 12, ambiguous).syncError, /confidently match/u);
  assert.equal(plan.studio, undefined);
  assert.deepEqual(extraction.saveAutomaticKeyboardAlignment(1, 2, 12, single), { alignmentSaved: true });
  assert.deepEqual(plan.studio.keyboard, { trackId: 7, trackRevision: 3, recordingFileId: 12,
    first: { keyboardUs: 2_000_000, sourceUs: 1_000_000 } });
  assert.deepEqual(extraction.saveAutomaticKeyboardAlignment(1, 2, 12, sync), { alignmentSaved: true });
  assert.deepEqual(plan.studio.keyboard, { trackId: 7, trackRevision: 3, recordingFileId: 12,
    first: { keyboardUs: 2_000_000, sourceUs: 1_000_000 }, last: { keyboardUs: 12_000_000, sourceUs: 11_001_000 } });
  revision = 6;
  assert.match(extraction.saveAutomaticKeyboardAlignment(1, 2, 12, sync).syncError, /capture changed/u);
});
const requestId = "c9e68d36-77cd-4b70-bd4d-5e8c1205194f";
const crop = { x: 2400, y: 1070, width: 1440, height: 1080, sourceWidth: 3840, sourceHeight: 2160 };

test("Agent Director accepts arbitrary even crops in source pixels", () => {
  assert.deepEqual(validateDirectorCrop(crop), crop);
  assert.throws(() => validateDirectorCrop({ ...crop, x: 2401 }), { statusCode: 400 });
  assert.throws(() => validateDirectorCrop({ ...crop, height: 1092 }), { statusCode: 400 });
});

test("Agent Director submits directly to the configured RunPod queue", async () => {
  const calls = [];
  const runpod = createRunpodExtractionClient({ apiKey: "example-key", endpointId: "endpoint", fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ id: "run-1", status: "IN_QUEUE" });
  } });
  const input = { version: 1, task: "session.extract", requestId, sourceBytes: 6 * 1024 ** 3, crop };
  await runpod.submit(input);
  await runpod.status("run-1");
  assert.equal(calls[0].url, "https://api.runpod.ai/v2/endpoint/run");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.Authorization, "Bearer example-key");
  assert.equal(calls[0].options.redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    input, policy: { executionTimeout: 3_600_000, ttl: 86_400_000 },
  });
  assert.equal(calls[1].url, "https://api.runpod.ai/v2/endpoint/status/run-1");
  assert.equal(calls[1].options.method, "GET");
});

test("Agent Director recovers a verified receipt without a RunPod job ID", async () => {
  const hash = "a".repeat(64);
  const result = {
    version: 1, requestId, width: crop.width, height: crop.height, sourceDurationMs: 7_200_000,
    faceDurationMs: 7_200_000, audioDurationMs: 7_199_000, videoStartMs: 0, audioStartMs: 1000,
    downloadMs: 9500, extractMs: 12500,
    face: { bytes: 512, sha256: hash }, audio: { bytes: 256, sha256: hash },
  };
  const input = { requestId, crop, keys: { receipt: "job/result.json" }, sourceFileId: 13 };
  const body = Buffer.from(JSON.stringify(result));
  const r2 = {
    async stat(key) {
      assert.equal(key, input.keys.receipt);
      return { byte_size: body.length };
    },
    async open() { return [body.subarray(0, 10), body.subarray(10)]; },
  };
  const service = new DirectorExtractions({ r2 });
  service.finish = async (id, submitted, receipt) => ({ id, submitted, receipt });
  assert.deepEqual(await service.refresh({ video_job_id: "25", input_json: JSON.stringify(input) }),
    { id: 25, submitted: input, receipt: result });
  await assert.rejects(service.receipt({ ...input, requestId: "wrong" }), /did not match the submitted job/u);
  const screenCrop = { ...crop, x: 0, y: 0, width: 2400 };
  const screen = { width: 2400, height: 1080, durationMs: 7_200_000, bytes: 1024, sha256: hash };
  const dualReport = { ...result, screen };
  const dualBody = Buffer.from(JSON.stringify(dualReport));
  const dualService = new DirectorExtractions({ r2: {
    stat: async () => ({ byte_size: dualBody.length }), open: async () => [dualBody],
  } });
  assert.deepEqual(await dualService.receipt({ ...input, screenCrop }), dualReport);
  await assert.rejects(dualService.receipt({ ...input, screenCrop: { ...screenCrop, width: 2398 } }), /did not match/u);
});

test("Director recovers a transcript even when RunPod status is unavailable", async () => {
  const input = { requestId, keys: { receipt: "job/result.json" }, sourceFileId: 24, providerEndpointId: "gpu", providerJobId: "job-1" };
  const receipt = { version: 1, requestId, durationMs: 1400, wordCount: 2,
    transcript: { bytes: 450, sha256: "b".repeat(64) } };
  const body = Buffer.from(JSON.stringify(receipt));
  const service = new DirectorExtractions({
    runpodGpu: { endpointId: "gpu", async status() { throw new Error("RunPod unavailable"); } },
    r2: { async stat() { return { byte_size: body.length }; }, async open() { return [body]; } },
  });
  service.finishTranscription = async (id, submitted, result) => ({ id, submitted, result });
  assert.deepEqual(await service.refresh({
    template: "director-transcription-v1", video_job_id: "26", input_json: JSON.stringify(input),
  }), { id: 26, submitted: input, result: receipt });
  await assert.rejects(service.receipt({ ...input, requestId: "wrong" }, true), /did not match the submitted job/u);
});

test("transcription preserves RunPod timings when it verifies and commits the staged result", async () => {
  const input = { requestId, sourceFileId: 24, sourceFilename: "voice.wav",
    providerEndpointId: "gpu", providerJobId: "job-1",
    keys: { transcript: "job/transcript.json", receipt: "job/result.json" } };
  const payload = { version: 1, requestId, sourceAudioFileId: 24, timebase: "audio_elapsed_ms",
    durationMs: 1200, text: "", segments: [] };
  const bytes = Buffer.from(JSON.stringify(payload));
  const receipt = { durationMs: 1200, wordCount: 0, transcript: {
    bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
  } };
  let row = { video_job_id: 9, content_id: 4, template: "director-transcription-v1",
    status: "rendering", input_json: JSON.stringify(input) };
  let committed = false;
  let receiptReady = false;
  let providerStatus = { status: "IN_QUEUE", delayTime: 100, executionTime: 0 };
  const removed = [];
  const database = {
    exec(sql) { if (sql === "COMMIT") committed = true; },
    prepare(sql) {
      return {
        all: () => [row],
        run(json) {
          if (sql.includes("JSON_SET")) {
            row.input_json = JSON.stringify({ ...JSON.parse(row.input_json), runpod: JSON.parse(json) });
          } else if (sql.includes("UPDATE video_jobs")) row = { ...row, status: "complete", input_json: json };
        },
      };
    },
  };
  const director = new DirectorExtractions({
    store: { requireReady: () => database },
    runpodGpu: { endpointId: "gpu", async status() { return providerStatus; } },
    tracks: {
      attachAudio: (contentId, fileId) => assert.deepEqual([contentId, fileId], [4, 24]),
      saveTranscription: (fileId, _label, data) => {
        assert.equal(fileId, 24);
        assert.deepEqual(data, payload);
        return { id: 19 };
      },
    },
    r2: {
      stat: async () => ({ byte_size: bytes.length }),
      open: async () => [bytes],
      remove: async (key) => { assert.ok(committed); removed.push(key); },
    },
  });
  director.recordEvent = () => {};
  director.row = () => row;
  director.receipt = async () => receiptReady ? receipt : null;
  await assert.rejects(director.finishTranscription(9, input, {
    ...receipt, transcript: { ...receipt.transcript, sha256: "f".repeat(64) },
  }), /integrity/u);
  assert.equal(committed, false);
  assert.deepEqual((await director.status(9, true)).runpod, { status: "IN_QUEUE" });
  providerStatus = { status: "IN_PROGRESS", delayTime: 0, executionTime: "unknown" };
  assert.deepEqual((await director.status(9, true)).runpod, { status: "IN_PROGRESS", delayMs: 0 });
  providerStatus = { status: "COMPLETED", executionTime: 12123, output: { private: "worker output" } };
  receiptReady = true;
  const job = await director.status(9, true);
  assert.equal(job.trackId, 19);
  assert.equal(job.transcriptFileId, null);
  assert.deepEqual(job.runpod, { status: "COMPLETED", delayMs: 0, executionMs: 12123 });
  assert.deepEqual(director.list(4, true)[0].runpod, job.runpod);
  assert.deepEqual(removed, Object.values(input.keys));
});

test("the combined pass saves activity for the recording and both crops on their own clocks", async () => {
  const input = { requestId, sourceFileId: 42, sourceFilename: "source.mp4", transcribe: true, detectActivity: true,
    cropTitle: "Work surface", screenCropTitle: "Reference notes",
    perVideoActivity: true,
    screenCrop: { x: 0, y: 0, width: 8, height: 6, sourceWidth: 12, sourceHeight: 8 },
    keyboardSync: {
      trackId: 78, trackRevision: 2,
      patterns: { first: [{ keyboardUs: 10_000, offsetsMs: [0, 150, 360] }], last: [] },
    },
    keys: { face: "face.mp4", screen: "screen.mp4", audio: "audio.wav", transcript: "transcript.json", receipt: "result.json" } };
  const payload = { version: 1, requestId, sourceAudioFileId: 42, timebase: "audio_elapsed_ms",
    durationMs: 7900, text: "", segments: [] };
  const bytes = Buffer.from(JSON.stringify(payload));
  const result = {
    face: { bytes: 80 }, audio: { bytes: 90 }, sourceDurationMs: 8000, faceDurationMs: 8000,
    screen: { bytes: 110, width: 8, height: 6, durationMs: 7500 },
    audioDurationMs: 7900, audioStartMs: 100, width: 4, height: 4,
    videoActivities: {
      source: { version: 1, coverageMs: [0, 8000], stillRangesMs: [[1000, 8000]] },
      face: { version: 1, coverageMs: [0, 8000], stillRangesMs: [] },
      screen: { version: 1, coverageMs: [0, 7500], stillRangesMs: [[0, 7500]] },
    },
    syncMatches: { first: [{ keyboardUs: 10_000, sourceUs: 190_000, score: 0.8 }], last: [], checks: [] },
    transcription: { version: 1, requestId, durationMs: 7900, wordCount: 0,
      transcript: { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } },
  };
  let row = { video_job_id: 9, content_id: 4, status: "rendering", input_json: JSON.stringify(input) };
  const links = [];
  const registered = [];
  const removed = [];
  const database = {
    exec() {},
    prepare(sql) {
      return { run(...args) {
        if (sql.includes("UPDATE video_jobs")) row = { ...row, status: "complete", output_file_id: args[0], input_json: args[1] };
        if (sql.includes("INSERT INTO content_files_join")) links.push(args);
      } };
    },
  };
  const director = new DirectorExtractions({
    store: { requireReady: () => database },
    ledger: {
      r2FileByKey: () => null,
      registerFile(file) {
        registered.push(file);
        return { fileId: 43 + registered.length };
      },
    },
    tracks: { saveTranscription: (fileId, _label, transcript) => {
      assert.equal(fileId, 46);
      assert.equal(transcript.sourceAudioFileId, 46);
      assert.deepEqual(transcript.recording, { fileId: 42, audioStartMs: 100 });
      return { id: 19 };
    } },
    r2: {
      stat: async (key) => ({ byte_size: { "face.mp4": 80, "screen.mp4": 110, "audio.wav": 90, "transcript.json": bytes.length }[key] }),
      open: async () => [bytes],
      remove: async (key) => { removed.push(key); },
    },
  });
  director.recordEvent = () => {};
  director.row = () => row;
  director.fail = (id, message) => ({ id, message });
  assert.match((await director.finish(9, input, { ...result, screen: undefined })).message, /worker did not return crop 2/u);
  await assert.rejects(director.finish(9, input, { ...result, screen: { ...result.screen, bytes: 1 } }), /verified in R2/u);
  assert.equal(registered.length, 0);
  const job = await director.finish(9, input, result);
  assert.deepEqual([job.faceFileId, job.screenFileId, job.audioFileId], [44, 45, 46]);
  assert.deepEqual([job.cropTitle, job.screenCropTitle], ["Work surface", "Reference notes"]);
  assert.deepEqual(registered.map(({ originalFilename, title, titleSource }) => [originalFilename, title, titleSource]), [
    ["source-crop-1.mp4", "Work surface", "user"],
    ["source-crop-2.mp4", "Reference notes", "user"],
    ["source-audio.wav", undefined, undefined],
  ]);
  assert.equal(job.trackId, 19);
  assert.deepEqual(job.videoActivityFiles, [
    { sourceFileId: 42, crop: null, ...result.videoActivities.source },
    { sourceFileId: 44, crop: null, ...result.videoActivities.face },
    { sourceFileId: 45, crop: null, ...result.videoActivities.screen },
  ]);
  assert.deepEqual(JSON.parse(row.input_json).keyboardSync.matches, result.syncMatches);
  assert.deepEqual(links, [[4, 42, "recording"], [4, 44, "face_crop"], [4, 45, "face_crop"], [4, 46, "extracted_audio"]]);
  assert.deepEqual(removed, ["transcript.json"]);
});

test("crop titles are validated and must match when retrying an extraction request", async () => {
  const input = { requestId, sourceFileId: 42, crop, cropTitle: "Work surface", extractAudio: false };
  const row = { video_job_id: 9, status: "queued", input_json: JSON.stringify(input) };
  const director = new DirectorExtractions({
    store: { requireReady: () => ({ prepare: () => ({ get: () => row }) }) },
  });
  const job = await director.create({ ...input, cropTitle: " Work surface " });
  assert.equal(job.cropTitle, "Work surface");
  await assert.rejects(director.create({ ...input, cropTitle: "Reference notes" }), { statusCode: 409 });
  await assert.rejects(director.create({ ...input, cropTitle: "x".repeat(201) }), { statusCode: 400 });
  await assert.rejects(director.create({ ...input, screenCropTitle: "Reference notes" }), { statusCode: 400 });
});

test("activity-only extraction persists verified ranges without creating media outputs", async () => {
  const input = { requestId, sourceFileId: 42, sourceFilename: "source.mp4", crop: null,
    extractCrop: false, detectActivity: true, keys: { receipt: "result.json" } };
  const activity = { version: 1, coverageMs: [1000, 60_000], stillRangesMs: [[5000, 25_000], [40_000, 60_000]] };
  const report = { version: 1, requestId, sourceDurationMs: 61_000, videoActivity: activity };
  const receipt = Buffer.from(JSON.stringify(report));
  let row = { video_job_id: 9, content_id: 4, status: "rendering", input_json: JSON.stringify(input) };
  const director = new DirectorExtractions({
    r2: {
      stat: async (key) => { assert.equal(key, "result.json"); return { byte_size: receipt.length }; },
      open: async () => [receipt],
    },
    store: { requireReady: () => ({
      exec() {},
      prepare(sql) {
        return {
          all: () => [row],
          run(fileId, json) {
            if (sql.includes("UPDATE video_jobs")) row = { ...row, status: "complete", output_file_id: fileId, input_json: json };
          },
        };
      },
    }) },
  });
  director.row = () => row;
  director.recordEvent = () => {};
  director.fail = (id, message) => ({ id, message });
  assert.deepEqual(await director.finish(9, input, { ...report, videoActivity: {
    ...activity, stillRangesMs: [[0, 25_000]],
  } }), { id: 9, message: "The video activity report did not match the recording." });
  const job = await director.refresh(row);
  assert.equal(job.faceFileId, null);
  assert.equal(job.audioFileId, null);
  assert.deepEqual(job.videoActivity, activity);
  assert.deepEqual(job.videoActivityFiles, [{ sourceFileId: 42, crop: null, ...activity }]);
  assert.deepEqual(director.list(4)[0].videoActivity, { version: 1, coverageMs: [1000, 60_000] });
  assert.deepEqual((await director.status(9)).videoActivity, activity);
});

test("audio analysis verifies, stores searchable chunks, and deletes only staging after commit", async () => {
  const tools = ["ffmpeg", "scipy", "librosa", "analyserNode"];
  const frameCount = 2049;
  const input = { requestId, sourceFileId: 42, sourceFilename: "recording.mp4",
    keys: { audio: "audio.wav", receipt: "result.json", ...Object.fromEntries(tools.map((tool) => [tool, `${tool}.json`])) } };
  const buffers = new Map([[input.keys.audio, Buffer.alloc(160)]]);
  const artifacts = Object.fromEntries(tools.map((tool, index) => {
    const prefix = JSON.stringify({ version: 1, analyzer: tool, sourceFileId: 42, toolVersion: "test", columns: ["value"],
      timebase: "recording_elapsed_ms", firstFrameMs: 364, hopMs: 64, frameCount, rowBytes: 128 }).slice(0, -1) + ',"frames":[\n';
    const rows = Array.from({ length: frameCount }, (_, frame) =>
      `${frame ? "," : " "}[${frame + index}]`.padEnd(127) + "\n");
    const body = Buffer.from(prefix + rows.join("") + "]}\n");
    buffers.set(input.keys[tool], body);
    return [tool, { frameDataOffset: prefix.length, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") }];
  }));
  const files = new Map();
  const tracks = new Map();
  const links = [];
  const removed = [];
  let committed = false;
  let activeShort = false;
  let row = { video_job_id: 9, content_id: 4, template: "director-audio-analysis-v1", status: "rendering", input_json: JSON.stringify(input) };
  const service = new DirectorExtractions({
    ledger: {
      file: (id) => files.get(id), r2FileByKey: () => null,
      registerFile(file) {
        assert.equal(file.mediaKind, "audio");
        const fileId = files.size + 1;
        files.set(fileId, { storage_provider: file.storageProvider, storage_bucket: file.storageBucket, storage_path: file.storagePath });
        return { fileId };
      },
    },
    r2: { bucket: "test", stat: async (key) => ({ byte_size: buffers.get(key).length }),
      async open(key, range) {
        const body = range ? buffers.get(key).subarray(range.start, range.end + 1) : buffers.get(key);
        return [body.subarray(0, 257), body.subarray(257)];
      },
      async remove(key) { assert.ok(committed); removed.push(key); } },
    store: { requireReady: () => ({
      exec(sql) { if (sql === "COMMIT") committed = true; },
      prepare(sql) {
        return {
          get(id, tool, first) {
            if (sql.includes("SELECT video_job_id FROM video_jobs")) return activeShort ? { video_job_id: 22 } : undefined;
            return { original_text: tracks.get(`${id}:${tool}:${first}`) };
          },
          run(...args) {
            if (sql.includes("SET status = 'complete'")) row = { ...row, status: "complete", output_file_id: args[0], input_json: args[1] };
            if (sql.includes("INSERT INTO content_files_join")) links.push(args);
            if (sql.includes("UPDATE files SET purged_at_utc")) files.get(args[2]).purged_at_utc = args[0];
            if (sql.includes("INSERT INTO content_metadata_tracks")) {
              const [fileId, , , text, , searchText, id, tool, first] = args;
              assert.equal(fileId, 42);
              assert.equal(Boolean(searchText), first === 0);
              tracks.set(`${id}:${tool}:${first}`, text);
            }
            return { changes: 1 };
          },
        };
      },
    }) },
  });
  service.row = () => row;
  service.recordEvent = () => {};
  const receipt = { version: 1, requestId, sourceFileId: 42,
    sourceDurationMs: 300 + frameCount * 64, audioStartMs: 300, audioDurationMs: frameCount * 64,
    audioNormalization: { integratedLufs: -20, targetLufs: -16, gainDb: 4 },
    grid: { hopMs: 64, rowBytes: 128, frameCount }, artifacts, audio: { bytes: 160, sha256: "a".repeat(64) } };
  await assert.rejects(service.finishAudioAnalysis(9, input, {
    ...receipt, artifacts: { ...artifacts, scipy: { ...artifacts.scipy, sha256: "b".repeat(64) } },
  }), /did not match its job receipt/u);
  assert.equal(tracks.size, 0);
  assert.deepEqual(removed, []);
  const job = await service.finishAudioAnalysis(9, input, receipt);
  assert.equal(job.audioFileId, 1);
  assert.equal(job.storedAsMetadata, true);
  assert.equal(tracks.size, 8);
  assert.deepEqual(links, [[4, 1, "extracted_audio"]]);
  assert.deepEqual(removed, [...tools.map((tool) => input.keys[tool]), input.keys.receipt]);
  const comparison = await service.compareAudioAnalysis(9, receipt.sourceDurationMs - 1);
  assert.equal(comparison.sourceMs, receipt.sourceDurationMs);
  assert.deepEqual(comparison.measurements.map(({ values }) => values[0]), [2048, 2049, 2050, 2051]);
  const boundary = receipt.sourceDurationMs - 64;
  const window = await service.audioPlaybackWindow(9, boundary - 1, boundary + 64);
  assert.equal(window.firstFrameMs, boundary);
  assert.equal(window.hopMs, 64);
  assert.deepEqual(window.measurements.map(({ rows }) => rows), [[[2047], [2048]], [[2048], [2049]], [[2049], [2050]], [[2050], [2051]]]);
  assert.deepEqual((await service.audioPlaybackWindow(9, 0, 300)).measurements[0], { tool: "ffmpeg", columns: ["value"], rows: [] });
  await assert.rejects(service.audioPlaybackWindow(9, 0, 30_001), { statusCode: 400 });
  const download = service.downloadAudioAnalysis(9, "scipy");
  assert.equal(download.bytes, buffers.get(input.keys.scipy).length);
  assert.equal([...download.chunks].join(""), buffers.get(input.keys.scipy).toString("utf8"));

  const legacyArtifacts = Object.fromEntries(tools.map((tool, index) => {
    const fileId = index + 10;
    const { sha256, bytes, frameDataOffset } = artifacts[tool];
    files.set(fileId, { storage_provider: "r2", storage_bucket: "test", storage_path: input.keys[tool],
      mime_type: "application/json", sha256, byte_size: bytes });
    return [tool, { fileId, frameDataOffset }];
  }));
  const { grid, sourceDurationMs, audioDurationMs, audioStartMs } = receipt;
  row = { ...row, video_job_id: 10, completed_at_utc: "2026-12-02T00:00:00.000Z", input_json: JSON.stringify({
    ...input, audioFileId: 1, analysis: { grid, artifacts: legacyArtifacts }, timing: { sourceDurationMs, audioDurationMs, audioStartMs },
  }) };
  assert.deepEqual(await service.audioPlaybackWindow(10, boundary - 1, boundary + 64), window);
  removed.length = 0;
  committed = false;
  activeShort = true;
  await assert.rejects(service.migrateAudioAnalysis(10), /active short render/u);
  assert.equal(tracks.size, 8);
  assert.deepEqual(removed, []);
  activeShort = false;
  assert.equal((await service.migrateAudioAnalysis(10)).storedAsMetadata, true);
  assert.equal(tracks.size, 16);
  assert.ok(tools.every((tool) => files.get(legacyArtifacts[tool].fileId).purged_at_utc));
  assert.equal(files.get(1).purged_at_utc, undefined);
  assert.equal(removed.length, 5);

  const partial = { ...input, tools: ["scipy"], keys: { audio: "audio.wav", receipt: "result.json", scipy: "scipy.json" } };
  row = { ...row, video_job_id: 11, status: "rendering", input_json: JSON.stringify(partial) };
  const selected = await service.finishAudioAnalysis(11, partial, { ...receipt, artifacts: { scipy: artifacts.scipy } });
  assert.deepEqual(selected.tools, ["scipy"]);
  assert.deepEqual(Object.keys(selected.artifacts), ["scipy"]);
  assert.deepEqual((await service.compareAudioAnalysis(11, 364)).measurements.map(({ tool }) => tool), ["scipy"]);
  assert.throws(() => service.downloadAudioAnalysis(11, "ffmpeg"), /unavailable/u);
});

test("harmony playback reads the saved recording times across metadata chunks", () => {
  const startMs = 2000;
  const hopMs = 512_000 / 22_050;
  const frame = (index) => [startMs + Math.round(index * hopMs), -24, [1], [-10], [[220, -16]]];
  const line = (index) => (index ? "," : "") + JSON.stringify(frame(index)) + "\n";
  const chunks = new Map([
    [0, '{"version":1,"frames":[\n' + Array.from({ length: 128 }, (_, index) => line(index)).join("")],
    [128, line(128) + line(129) + "]}\n"],
  ]);
  const service = new DirectorExtractions({ store: { requireReady: () => ({
    prepare: () => ({ get: (_jobId, first) => ({ original_text: chunks.get(first) }) }),
  }) } });
  service.savedHarmony = () => ({ startMs, endMs: startMs + 3100, harmony: { frameCount: 130 } });
  const endMs = frame(128)[0];
  assert.deepEqual(service.harmonyPlaybackWindow(7, frame(127)[0], endMs), { hopMs, rows: [frame(127), frame(128)] });
  assert.deepEqual(service.harmonyPlaybackWindow(7, 0, startMs - 1).rows, []);
  assert.equal(service.compareHarmony(7, endMs).sourceMs, endMs);
});

test("piano stripes retain the full export duration when a saved harmony endpoint is 35 ms short", () => {
  const service = new DirectorExtractions({});
  const sourceEndMs = 113267;
  const analysisEndMs = 113232;
  const hopMs = 512_000 / 22_050;
  service.matteHarmonyWindow = () => ({
    rows: [[-30], [-20]], columns: ["note-60"], firstFrameMs: analysisEndMs - 40, hopMs,
    audioStartMs: 0, audioEndMs: analysisEndMs,
  });
  const stripes = { analysisJobId: 114, source: "cqt", lowMidi: 60, highMidi: 60, blackDb: -60, whiteDb: 0, response: "instant" };
  const signal = service.matteStripeSignal(42, sourceEndMs, 0, sourceEndMs, stripes);
  assert.equal(signal.audioEndMs, sourceEndMs);
  const covered = service.matteStripeSignal(42, sourceEndMs, 0, analysisEndMs, stripes);
  assert.equal(covered.audioEndMs, analysisEndMs);
  assert.equal(signal.levels, covered.levels);
  assert.throws(() => service.matteStripeSignal(42, sourceEndMs + 100, 0, sourceEndMs + 100, stripes), /fully covered/u);
  assert.throws(() => service.matteStripeSignal(42, sourceEndMs, 0, sourceEndMs - 10, stripes), /fully covered/u);
});

test("audio analysis submits only missing selections and reuses the saved WAV", async () => {
  const audioNormalization = { integratedLufs: null, targetLufs: -16, gainDb: 0 };
  const timing = { sourceDurationMs: 3000, audioDurationMs: 2900, audioStartMs: 100 };
  const row = { video_job_id: 9, template: "director-audio-analysis-v1", status: "complete", input_json: JSON.stringify({
    sourceFileId: 42, audioFileId: 51, timing, audioNormalization, analysis: { storage: "metadata", artifacts: { ffmpeg: {} } },
  }) };
  const database = {
    exec() {},
    prepare(sql) {
      return {
        get: () => sql.includes("INSERT INTO video_jobs") ? { video_job_id: 10 } : { primary_file_id: 42 },
        run() {},
      };
    },
  };
  const service = new DirectorExtractions({
    store: { requireReady: () => database },
    ledger: { file: (id) => ({
      storage_provider: "r2", storage_bucket: "test", storage_path: String(id), byte_size: 1000,
      media_kind: id === 42 ? "video" : "audio", mime_type: id === 42 ? "video/mp4" : "audio/wav",
      sha256: "a".repeat(64),
    }) },
    r2: { bucket: "test", stat: async () => ({ byte_size: 1000 }), signDownload: async (key) => key,
      signUpload: async (key) => ({ url: key }) },
  });
  service.audioAnalysisRows = () => [row];
  service.workerForSubmission = () => ({ endpointId: "cpu" });
  service.recordEvent = () => {};
  const submitted = [];
  service.submit = async (...args) => { submitted.push(args[2]); return { id: args[0] }; };
  const options = { requestId, contentId: 4, sourceFileId: 42 };
  assert.equal((await service.createAudioAnalysis({ ...options, tools: ["ffmpeg"] })).id, 9);
  assert.equal(submitted.length, 0);
  assert.equal((await service.createAudioAnalysis({ ...options, tools: ["ffmpeg", "scipy"] })).id, 10);
  assert.deepEqual(submitted[0].tools, ["scipy"]);
  assert.equal(submitted[0].audioSource.fileId, 51);
  assert.deepEqual(Object.keys(submitted[0].outputUrls), ["audio", "receipt", "scipy"]);
});

test("Director submits both CPU analyses for an attached MP3 without a primary video", async () => {
  let linked = true;
  const sourceFileId = 42;
  const row = { video_job_id: 7, status: "rendering", template: "director-audio-analysis-v1",
    input_json: JSON.stringify({ sourceFileId }) };
  const database = {
    exec() {},
    prepare(sql) {
      if (sql.includes("FROM content_items")) return { get: () => ({ primary_file_id: null }) };
      if (sql.includes("FROM content_files_join")) return { get: (contentId, fileId) => linked && contentId === 4 && fileId === sourceFileId };
      if (sql.includes("FROM files")) return { get: () => ({ file_id: sourceFileId }) };
      if (sql.includes("INSERT INTO video_jobs")) return { get: () => ({ video_job_id: 10 }) };
      if (sql.includes("UPDATE video_jobs")) return { run() {} };
      if (sql.includes("FROM video_jobs")) return { get: () => null, all: () => [] };
      throw new Error(sql);
    },
  };
  const service = new DirectorExtractions({
    store: { requireReady: () => database },
    ledger: { file: () => ({ media_kind: "audio", mime_type: "audio/mpeg", original_filename: "track.mp3",
      byte_size: 1000, duration_ms: 3000, storage_provider: "r2", storage_bucket: "test", storage_path: "track.mp3" }) },
    r2: { bucket: "test", stat: async () => ({ byte_size: 1000 }), signDownload: async (key) => key,
      signUpload: async (key) => ({ url: key }) },
  });
  service.audioAnalysisRows = () => [row];
  service.workerForSubmission = () => ({ endpointId: "cpu" });
  service.recordEvent = () => 1;
  service.submit = async (_id, input, spec) => ({ input, spec });
  const options = { requestId, contentId: 4, sourceFileId };
  assert.equal(service.list(4, "analysis", sourceFileId)[0].id, 7);
  linked = false;
  await assert.rejects(service.createAudioAnalysis(options), { statusCode: 409 });
  await assert.rejects(service.createHarmony({ ...options, startMs: 0, endMs: 3000 }), { statusCode: 409 });
  assert.throws(() => service.list(4, "analysis", sourceFileId), { statusCode: 404 });
  linked = true;
  service.audioAnalysisRows = () => [];
  const analysis = await service.createAudioAnalysis(options);
  assert.equal(analysis.spec.sourceUrl, "track.mp3");
  assert.equal(analysis.input.sourceFilename, "track.mp3");
  assert.equal(analysis.spec.audioSource, undefined);
  assert.match(analysis.spec.outputUrls.audio, /normalized\.wav$/u);
  const harmony = await service.createHarmony({ ...options, startMs: 0, endMs: 3000 });
  assert.equal(harmony.spec.sourceMimeType, "audio/mpeg");
  assert.equal(harmony.spec.sourceUrl, "track.mp3");
});

test("typing exports use the current keyboard alignment without submitting voice or raw capture data", async () => {
  const alignment = { trackId: 9, trackRevision: 2, recordingFileId: 42, first: { keyboardUs: 0, sourceUs: 1_000_000 } };
  const track = { id: 9, kind: "keyboard", revision: 3, timingRevision: 2, data: {} };
  const events = [
    [250_000, 65], [600_000, 66], [900_000, 8], [1_200_000, 13],
  ].map(([elapsedUs, vk]) => ({ type: "key_down", elapsedUs, data: { vk } }));
  const service = new DirectorExtractions({
    runpod: { endpointId: "cpu" },
    tracks: { read: () => track, keyboardWorkingEvents: async () => events },
    ledger: { file: () => ({ storage_provider: "r2", storage_bucket: "test", media_kind: "video", mime_type: "video/mp4", duration_ms: 5000 }) },
    r2: { bucket: "test", signUpload: async (key) => ({ url: key }) },
    store: { requireReady: () => ({
      exec() {},
      prepare(sql) {
        if (sql.includes("FROM content_items")) return { get: () => ({ primary_file_id: 42,
          director_json: JSON.stringify({ studio: { keyboard: alignment } }) }) };
        if (sql.includes("INSERT INTO video_jobs")) return { get: () => ({ video_job_id: 1 }) };
        if (sql.includes("UPDATE video_jobs")) return { run() {} };
        if (sql.includes("FROM video_jobs")) return { get: () => null };
        throw new Error(sql);
      },
    }) },
  });
  service.recordEvent = () => 1;
  service.submit = async (_id, input, spec) => ({ input, spec });
  const request = { requestId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", contentId: 4, sourceFileId: 42, orientation: "landscape",
    captionStyle: "rgb-typing", trackId: 9, trackRevision: 3, startMs: 1500, endMs: 2500 };
  const { input, spec } = await service.createShort(request);
  assert.equal(spec.task, "session.render-caption-outputs");
  assert.equal(spec.voice, undefined);
  assert.equal(spec.analysis, undefined);
  assert.equal(input.typingCues, undefined);
  assert.deepEqual(spec.typingCues, [
    { startMs: 0, text: "a", key: "" },
    { startMs: 100, text: "ab", key: "b" },
    { startMs: 400, text: "a", key: "⌫" },
  ]);
  await assert.rejects(service.createShort({ ...request, startMs: 3000, endMs: 4000 }), /No typing/);
  await assert.rejects(service.createShort({ ...request, trackRevision: 2 }), /current keyboard capture/);
});

test("Narration 3 matches the clip transcript to cast and sends its icon, links and aligned audio to the worker", async () => {
  const track = { kind: "speech", fileId: 51, revision: 3, data: {
    recording: { fileId: 42, audioStartMs: 1000 }, segments: [{
      startMs: 600, endMs: 3400, text: "Robin uses PG twice",
      words: [
        { word: "Robin", startMs: 600, endMs: 800 },
        { word: "uses", startMs: 1100, endMs: 1300 },
        { word: "PG", corrected: "Postgres", startMs: 1500, endMs: 1700 },
        { word: "twice", startMs: 3100, endMs: 3400 },
      ],
    }],
  } };
  const service = new DirectorExtractions({
    runpod: { endpointId: "cpu" },
    tracks: { read: () => track },
    ledger: { file: (id) => ({
      storage_provider: "r2", storage_bucket: "test", duration_ms: 5000,
      ...(id === 42 ? { media_kind: "video", mime_type: "video/mp4", storage_path: "source.mp4" }
        : { media_kind: "audio", mime_type: "audio/wav", storage_path: "aligned.wav" }),
    }) },
    r2: { bucket: "test", signUpload: async (key) => ({ url: key }), signDownload: async (key) => key },
    store: { requireReady: () => ({
      exec() {},
      prepare(sql) {
        if (sql.includes("FROM content_items")) return { get: () => ({ primary_file_id: 42 }) };
        if (sql.includes("INSERT INTO video_jobs")) return { get: () => ({ video_job_id: 1 }) };
        if (sql.includes("UPDATE video_jobs")) return { run() {} };
        if (sql.includes("FROM video_jobs")) return { get: () => null };
        throw new Error(sql);
      },
    }) },
  });
  service.recordEvent = () => 1;
  service.submit = async (_id, input, spec) => ({ input, spec });
  const story = {
    entries: () => [
      { id: "robin", name: "Robin", aliases: [], revision: 1, iconFileId: null },
      { id: "postgresql", name: "PostgreSQL", aliases: ["Postgres"], revision: 6, iconFileId: 72 },
    ],
    icon: () => ({ storage_path: "logo.svg", mime_type: "image/svg+xml", byte_size: 512 }),
  };
  const request = { requestId, contentId: 4, sourceFileId: 42, orientation: "portrait",
    captionStyle: "narration-3", trackId: 9, trackRevision: 3, startMs: 2000, endMs: 4000 };
  const { input, spec } = await service.createShort(request, story);
  assert.equal(input.voiceFileId, 51);
  assert.equal(spec.analysis, undefined);
  assert.deepEqual(spec.voice, { sourceUrl: "aligned.wav", offsetMs: 1000 });
  assert.deepEqual(spec.captions, [
    { startMs: 100, endMs: 300, text: "uses" }, { startMs: 500, endMs: 700, text: "Postgres" },
  ]);
  assert.deepEqual(spec.mentions, [{ start: 5, end: 13, text: "Postgres", characterId: "postgresql" }]);
  assert.deepEqual(spec.cast, [{ id: "postgresql", name: "PostgreSQL", icon: "icon-72.svg" }]);
  assert.deepEqual(spec.assets, [{ file: "icon-72.svg", url: "logo.svg", bytes: 512 }]);
  const quoted = await service.createShort(request, {
    entries: () => story.entries().map((entry) => ({ ...entry, quoteIcon: true })),
    icon: () => assert.fail("Quoted icons should omit the linked image from staging"),
  });
  assert.deepEqual(quoted.spec.cast, [{ id: "postgresql", name: "PostgreSQL" }]);
  assert.deepEqual(quoted.spec.assets, []);
  assert.deepEqual(quoted.spec.mentions, spec.mentions);
  const removed = await service.createShort({ ...request, mentions: [] }, story);
  assert.deepEqual(removed.spec.mentions, []);
  assert.deepEqual(removed.spec.assets, []);
  await assert.rejects(service.createShort({ ...request, trackRevision: 2 }, story), /current speech transcript/);
  await assert.rejects(service.createShort({ ...request, mentions: [{ ...spec.mentions[0], text: "PG" }] }, story), /linked phrase changed/);
});

test("short render uses saved analysis, takes corrected words from the selected range, and saves the export", async () => {
  let job;
  let receipt;
  let metadata = false;
  let legacyExport = false;
  const measurementJobs = new Map();
  const submissions = [];
  const links = [];
  const track = { kind: "speech", revision: 3, data: { recording: { fileId: 42, audioStartMs: 1000 }, segments: [
    { startMs: 6000, endMs: 11_000, text: "First build system", words: [
      { word: "First", startMs: 6000, endMs: 8000 },
      { word: "build", corrected: "set up", startMs: 8000, endMs: 10_000 },
      { word: "system", startMs: 10_000, endMs: 11_000 },
    ] },
  ] } };
  const service = new DirectorExtractions({
    runpod: { endpointId: "cpu", async submit(spec) { submissions.push(spec); return { id: "run-1" }; } },
    tracks: { read: () => track },
    ledger: {
      file: (id) => ({ original_filename: id === 50 ? "voice.wav" : id === 43 ? "face.mp4" : "recording.mp4",
        storage_provider: "r2", storage_bucket: "test", storage_path: `file-${id}`, duration_ms: 800_000,
        media_kind: id === 50 ? "audio" : "video", mime_type: id === 50 ? "audio/wav" : "video/mp4" }),
      r2FileByKey: () => null,
      registerFile: ({ durationMs, width, height, originalFilename, mimeType }) => {
        if (originalFilename.startsWith("voice-clip")) {
          assert.deepEqual([durationMs, mimeType, width, height], [3000, "audio/wav", undefined, undefined]);
          return { fileId: 23 };
        }
        if (originalFilename.startsWith("face-clip")) {
          assert.deepEqual([durationMs, mimeType, width, height], [3000, "video/mp4", 1280, 720]);
          return { fileId: 24 };
        }
        assert.deepEqual([durationMs, width, height], [3000, 1080, 1620]);
        assert.equal(originalFilename, legacyExport ? "recording-short-8500-11500.mp4" : "captions-narration-2-recording-8500-11500.mov");
        assert.equal(mimeType, legacyExport ? "video/mp4" : "video/quicktime");
        return { fileId: 22 };
      },
    },
    r2: {
      bucket: "test", signDownload: async (key) => `signed-${key}`, signUpload: async (key, { contentType }) => {
        if (key.endsWith(".mov")) assert.equal(contentType, "video/quicktime");
        return { url: key };
      },
      stat: async (key) => key.endsWith("result.json") ? { byte_size: receipt.length }
        : { byte_size: 1200, mime_type: key.endsWith(".mov") ? "video/quicktime" : key.endsWith(".wav") ? "audio/wav" : "video/mp4" },
      open: async () => [receipt],
    },
    store: { requireReady: () => ({
      exec() {},
      prepare(sql) {
        return {
          all() {
            if (sql.includes("SELECT file_id FROM content_files_join")) return [{ file_id: 42 }, { file_id: 43 }, { file_id: 50 }];
            if (sql.includes("SELECT template, output_file_id, input_json")) {
              return [{ template: "director-extraction-v1", output_file_id: 43, input_json: JSON.stringify({
                sourceFileId: 42, audioFileId: 50, timing: { videoStartMs: 250, audioStartMs: 1000 },
              }) }];
            }
            throw new Error(sql);
          },
          get(...values) {
            if (sql.includes("FROM content_items")) return { primary_file_id: 42 };
            if (sql.includes("SELECT original_text FROM content_metadata_tracks")) {
              measurementJobs.set(values[1], values[0]);
              const header = values[2] === 0 ? " ".repeat(400) : "";
              return { original_text: header + (" [1]".padEnd(127) + "\n").repeat(2048) };
            }
            if (sql.includes("INSERT INTO video_jobs")) {
              job = { video_job_id: 9, content_id: 4, template: values[0], input_json: values[1], status: "preparing" };
            }
            return job;
          },
          run(...values) {
            if (sql.includes("'$.clipOutputs'")) {
              job.input_json = JSON.stringify({ ...JSON.parse(job.input_json), clipOutputs: JSON.parse(values[0]) });
            } else if (sql.includes("SET input_json")) Object.assign(job, { input_json: values[0], status: "rendering" });
            if (sql.includes("SET status = 'error'")) Object.assign(job, { error_text: values[0], status: "error" });
            if (sql.includes("SET status = 'complete'")) Object.assign(job, { output_file_id: values[0], status: "complete" });
            if (sql.includes("INSERT INTO content_files_join")) links.push(values);
            return { changes: 1 };
          },
        };
      },
    }) },
  });
  service.recordEvent = () => {};
  const artifacts = { ffmpeg: { fileId: 51, frameDataOffset: 400 }, scipy: { fileId: 52, frameDataOffset: 410 },
    librosa: { fileId: 53, frameDataOffset: 420 }, analyserNode: { fileId: 54, frameDataOffset: 430 } };
  service.audioAnalysisRows = (sourceFileId, id) => {
    assert.equal(sourceFileId, 42);
    const report = (jobId, tools) => ({ video_job_id: jobId, status: "complete", input_json: JSON.stringify({ audioFileId: 50,
      timing: { audioStartMs: 1000, audioDurationMs: 799000 }, analysis: {
        grid: { frameCount: 12485, hopMs: 64, rowBytes: 128 },
        ...(metadata ? { storage: "metadata", artifacts: Object.fromEntries(tools.map((tool) =>
          [tool, { columns: ["value"], frameDataOffset: 400 }])) } : { artifacts }),
      } }) });
    const first = report(18, ["ffmpeg", "scipy"]);
    return id ? [first] : [first, report(19, ["librosa", "analyserNode"])];
  };
  const readJob = service.row.bind(service);
  service.row = (id, kind, lock) => id === 18 ? service.audioAnalysisRows(42, id)[0] : readJob(id, kind, lock);
  const input = { requestId, contentId: 4, trackId: 8, trackRevision: 3, sourceFileId: 42, analysisJobId: 18,
    startMs: 8500, endMs: 11_500, orientation: "portrait", captionStyle: "narration-2", outputFileIds: [50, 43] };
  assert.equal((await service.createShort(input)).status, "rendering");
  assert.equal((await service.createShort(input)).id, 9);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].task, "session.render-caption-outputs");
  assert.deepEqual(submissions[0].voice, { sourceUrl: "signed-file-50", offsetMs: 1000 });
  assert.deepEqual(submissions[0].clips.map(({ sourceFileId, kind, localStartMs }) => [sourceFileId, kind, localStartMs]),
    [[50, "audio", 7500], [43, "video", 8250]]);
  assert.equal(submissions[0].captionStyle, "narration-2");
  assert.deepEqual(JSON.parse(job.input_json).captionDimensions, { width: 1080, height: 1620 });
  assert.match(submissions[0].outputUrls.video, /\/captions\.mov$/u);
  assert.equal(submissions[0].sourceUrl, undefined);
  assert.equal(submissions[0].analysis.audioUrl, undefined);
  assert.deepEqual(submissions[0].analysis.artifacts.analyserNode, { url: "signed-file-54", frameDataOffset: 430 });
  assert.deepEqual(submissions[0].captions, [
    { startMs: 0, endMs: 500, text: "First" }, { startMs: 500, endMs: 1500, text: "set" },
    { startMs: 1500, endMs: 2500, text: "up" }, { startMs: 2500, endMs: 3000, text: "system" },
  ]);
  const artifact = { bytes: 1200, sha256: "a".repeat(64) };
  const captionReceipt = { version: 1, requestId, startMs: 8500, endMs: 11_500, format: "prores-4444-alpha", highlightColor: "#ffbf57",
    durationMs: 3000, width: 1080, height: 1620, video: artifact, hasVoice: true, clips: [
      { ...artifact, sourceFileId: 50, durationMs: 3000 }, { ...artifact, sourceFileId: 43, durationMs: 3000, width: 1280, height: 720 },
    ] };
  receipt = Buffer.from(JSON.stringify(captionReceipt));
  assert.equal((await service.status(9, "short")).outputFileId, 22);
  assert.equal((await service.status(9, "short")).status, "complete");
  assert.equal((await service.status(9, "short")).outputFormat, "prores-4444-alpha");
  assert.deepEqual((await service.status(9, "short")).clipOutputs.map(({ fileId, sourceFileId }) => [fileId, sourceFileId]), [[23, 50], [24, 43]]);
  assert.deepEqual(links, [[4, 22, "export"], [4, 23, "export"], [4, 24, "export"]]);

  const legacyInput = JSON.parse(job.input_json);
  delete legacyInput.captionDimensions;
  receipt = Buffer.from(JSON.stringify({ ...captionReceipt, width: 2160, height: 3240 }));
  for (const captionDimensions of [undefined, { width: 2160, height: 3240 }]) {
    job = { ...job, input_json: JSON.stringify({ ...legacyInput, captionDimensions }), status: "rendering", output_file_id: null };
    const rejected = await service.status(9, "short");
    assert.equal(rejected.status, "error");
    assert.equal(rejected.outputFileId, null);
  }

  legacyExport = true;
  delete legacyInput.outputFormat;
  delete legacyInput.voiceFileId;
  delete legacyInput.clipRequests;
  delete legacyInput.clipOutputs;
  legacyInput.keys.video = legacyInput.keys.video.replace(/captions\.mov$/u, "video.mp4");
  job = { ...job, input_json: JSON.stringify(legacyInput), status: "rendering", output_file_id: null };
  const legacyReceipt = { ...captionReceipt };
  delete legacyReceipt.format;
  receipt = Buffer.from(JSON.stringify(legacyReceipt));
  assert.equal((await service.status(9, "short")).outputFormat, "mp4");

  metadata = true;
  job = null;
  assert.equal((await service.createShort(input)).status, "rendering");
  assert.equal(submissions[1].analysis.firstFrame, 116);
  assert.equal(submissions[1].analysis.artifacts, undefined);
  assert.deepEqual(submissions[1].analysis.measurements.ffmpeg, Array.from({ length: 50 }, () => [1]));
  assert.deepEqual(Object.fromEntries(measurementJobs), { ffmpeg: 18, scipy: 18, librosa: 19, analyserNode: 19 });

  job = null;
  const longSelection = { ...input, endMs: input.startMs + 480_000 };
  await assert.rejects(service.createShort({ ...longSelection, endMs: longSelection.endMs + 1 }), /8 minutes/);
  const guitarString = { fontSizePercent: 135, spacing: "fixed" };
  const v2 = { ...longSelection, captionStyle: "guitar-string-v2", guitarString };
  const guitarJob = await service.createShort(v2);
  assert.equal(guitarJob.status, "rendering");
  assert.equal(guitarJob.captionStyle, "guitar-string-v2");
  assert.equal(submissions[2].captionStyle, "guitar-string-v2");
  assert.deepEqual(submissions[2].guitarString, guitarString);
  assert.deepEqual(guitarJob.guitarString, guitarString);
  assert.equal((await service.createShort(v2)).id, guitarJob.id);
  assert.equal(submissions.length, 3);
  await assert.rejects(service.createShort({ ...v2, guitarString: { ...guitarString, spacing: "time" } }), { statusCode: 409 });
  await assert.rejects(service.createShort({ ...v2, guitarString: { fontSizePercent: 151 } }), /word size from 50% to 150%/);
  assert.equal(submissions[2].endMs - submissions[2].startMs, 480_000);
  await assert.rejects(service.createShort(longSelection), { statusCode: 409 });

  job = null;
  const credits = { requestId, contentId: 4, sourceFileId: 42, startMs: 8500, endMs: 11_500,
    orientation: "landscape", resolution: 420, captionStyle: "credits-scrolling", creditsText: "Coder:Nathan Ruffing\r\nAgent:Codex" };
  const creditsJob = await service.createShort(credits);
  assert.equal(creditsJob.creditsText, "Coder:Nathan Ruffing\nAgent:Codex");
  assert.equal((await service.createShort(credits)).id, creditsJob.id);
  const [creditsSpec] = submissions.slice(3);
  assert.equal(submissions.length, 4);
  assert.equal(creditsSpec.creditsText, creditsJob.creditsText);
  assert.equal(creditsSpec.captions, undefined);
  assert.equal(creditsSpec.analysis, undefined);
  assert.equal(creditsSpec.voice, undefined);
  assert.equal(creditsSpec.resolution, 420);
  assert.equal(creditsJob.resolution, 420);
  assert.deepEqual(JSON.parse(job.input_json).captionDimensions, { width: 630, height: 420 });
  await assert.rejects(service.createShort({ ...credits, resolution: 720 }), { statusCode: 409 });
  await assert.rejects(service.createShort({ ...credits, resolution: 421 }), { statusCode: 400 });
  await assert.rejects(service.createShort({ ...credits, creditsText: "Coder:Someone else" }), { statusCode: 409 });

  job = null;
  const portrait = await service.createShort({ ...credits, orientation: "portrait", captionStyle: "credits-scrolling-portrait" });
  assert.equal(portrait.creditsText, creditsJob.creditsText);
  assert.equal(submissions.at(-1).captionStyle, "credits-scrolling-portrait");
  assert.equal(submissions.at(-1).voice, undefined);
  assert.deepEqual(JSON.parse(job.input_json).captionDimensions, { width: 420, height: 630 });
});

test("a failed RunPod caption render reports its provider diagnostic", async () => {
  const service = new DirectorExtractions({ now: () => 1 });
  service.receipt = async () => null;
  service.workerForStatus = () => ({ status: async () => ({
    status: "FAILED", error: "Remotion failed while rendering video frames and encoding (45%). Chromium closed.",
  }) });
  service.fail = (_id, message) => message;
  const row = { video_job_id: 9, template: "director-speech-short-v1",
    input_json: JSON.stringify({ providerJobId: "run-1", requestedAtMs: 0 }) };
  assert.equal(await service.refresh(row),
    "Remotion failed while rendering video frames and encoding (45%). Chromium closed.");
});

test("new jobs route to CPU or GPU and persist the endpoint selected at submission", async () => {
  const submissions = [];
  const rows = new Map();
  const makeWorker = (endpointId) => ({
    endpointId,
    async submit(spec) {
      submissions.push([endpointId, spec.task, spec.vocabulary ?? []]);
      return { id: `run-${submissions.length}` };
    },
  });
  const service = new DirectorExtractions({
    runpod: makeWorker("cpu-endpoint"),
    runpodGpu: makeWorker("gpu-endpoint"),
    profileVocabulary: () => [{ text: "Time v3, JSON\nRunPod" }],
    ledger: {
      file(id) {
        return {
          media_kind: id === 13 ? "video" : "audio", mime_type: id === 13 ? "video/mp4" : "audio/wav",
          storage_provider: "r2", storage_bucket: "test", storage_path: String(id), byte_size: 1000,
        };
      },
    },
    tracks: { attachAudio() {} },
    r2: {
      bucket: "test", stat: async () => ({ byte_size: 1000 }), signDownload: async () => "signed-input",
      signUpload: async (key) => ({ url: key }),
    },
    store: { requireReady: () => ({
      exec() {},
      prepare(sql) {
        return {
          get(...args) {
            if (sql.includes("INSERT INTO video_jobs")) {
              const id = rows.size + 1;
              const [template, input_json] = args;
              const row = { video_job_id: id, template, input_json, status: "preparing" };
              rows.set(id, row);
              return row;
            }
            if (sql.includes("FROM content_items")) return { content_id: 4 };
          },
          run(...args) {
            if (sql.includes("SET input_json = ?")) Object.assign(rows.get(args[2]), { input_json: args[0], status: "rendering" });
            return { changes: 1 };
          },
        };
      },
    }) },
  });
  service.row = (id) => rows.get(id);
  service.recordEvent = () => {};
  const video = { requestId, sourceFileId: 13, contentId: 4, crop };
  await service.create(video);
  await service.create({ ...video, transcribe: true });
  await service.transcribe({ requestId, sourceFileId: 14, contentId: 4, vocabulary: ["JSON", "Director"] });
  assert.deepEqual(submissions, [
    ["cpu-endpoint", "session.extract", []],
    ["gpu-endpoint", "session.extract-and-transcribe", ["Time v3", "JSON", "RunPod"]],
    ["gpu-endpoint", "session.transcribe", ["JSON", "Director", "Time v3", "RunPod"]],
  ]);
  assert.deepEqual([...rows.values()].map((row) => JSON.parse(row.input_json).providerEndpointId),
    ["cpu-endpoint", "gpu-endpoint", "gpu-endpoint"]);
  service.runpodGpu = null;
  await assert.rejects(service.create({ ...video, transcribe: true }), /Configure the RunPod GPU endpoint/u);
  assert.equal(submissions.length, 3);
});

test("status polls the submission endpoint after an endpoint change and keeps legacy CPU routing", async () => {
  const polled = [];
  function makeWorker(endpointId) {
    return {
      endpointId, async status(jobId) {
        polled.push([endpointId, jobId]);
        return { status: "IN_PROGRESS" };
      },
    };
  }
  const director = new DirectorExtractions({
    runpod: makeWorker("cpu-endpoint"), runpodGpu: makeWorker("new-gpu-endpoint"),
    runpodForEndpoint: makeWorker, r2: { stat: async () => null },
  });
  const input = { providerJobId: "run-1", keys: { receipt: "job/result.json" }, runpod: { status: "IN_PROGRESS" } };
  const row = { template: "director-transcription-v1", video_job_id: 99, status: "rendering" };
  await director.refresh({ ...row, input_json: JSON.stringify(input) });
  await director.refresh({ ...row, input_json: JSON.stringify({ ...input, providerEndpointId: "previous-gpu-endpoint" }) });
  await director.refresh({ ...row, input_json: JSON.stringify({ ...input, providerEndpointId: "new-gpu-endpoint" }) });
  assert.deepEqual(polled, [["cpu-endpoint", "run-1"], ["previous-gpu-endpoint", "run-1"], ["new-gpu-endpoint", "run-1"]]);
});

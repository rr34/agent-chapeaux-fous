import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createRunpodExtractionClient, DirectorExtractions, validateDirectorCrop } from "../src/director-extractions.mjs";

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
});

test("Agent Director routes a recovered transcript to transcription finalization", async () => {
  const input = { requestId, keys: { receipt: "job/result.json" }, sourceFileId: 24 };
  const receipt = { version: 1, requestId, durationMs: 1400, wordCount: 2,
    transcript: { bytes: 450, sha256: "b".repeat(64) } };
  const body = Buffer.from(JSON.stringify(receipt));
  const service = new DirectorExtractions({ r2: {
    async stat() { return { byte_size: body.length }; },
    async open() { return [body]; },
  } });
  service.finishTranscription = async (id, submitted, result) => ({ id, submitted, result });
  assert.deepEqual(await service.refresh({
    template: "director-transcription-v1", video_job_id: "26", input_json: JSON.stringify(input),
  }), { id: 26, submitted: input, result: receipt });
  await assert.rejects(service.receipt({ ...input, requestId: "wrong" }, true), /did not match the submitted job/u);
});

test("transcription verifies the staged bytes and commits the track before removing R2 staging", async () => {
  const input = { requestId, sourceFileId: 24, sourceFilename: "voice.wav",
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
  const removed = [];
  const database = {
    exec(sql) { if (sql === "COMMIT") committed = true; },
    prepare() { return { run: (json) => { row = { ...row, status: "complete", input_json: json }; } }; },
  };
  const director = new DirectorExtractions({
    store: { requireReady: () => database },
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
  await assert.rejects(director.finishTranscription(9, input, {
    ...receipt, transcript: { ...receipt.transcript, sha256: "f".repeat(64) },
  }), /integrity/u);
  assert.equal(committed, false);
  const job = await director.finishTranscription(9, input, receipt);
  assert.equal(job.trackId, 19);
  assert.equal(job.transcriptFileId, null);
  assert.deepEqual(removed, Object.values(input.keys));
});

test("the combined pass saves both media outputs, the transcript, and keyboard candidates", async () => {
  const input = { requestId, sourceFileId: 42, sourceFilename: "source.mp4", transcribe: true,
    keyboardSync: {
      trackId: 78, trackRevision: 2,
      patterns: { first: [{ keyboardUs: 10_000, offsetsMs: [0, 150, 360] }], last: [] },
    },
    keys: { face: "face.mp4", audio: "audio.wav", transcript: "transcript.json", receipt: "result.json" } };
  const payload = { version: 1, requestId, sourceAudioFileId: 42, timebase: "audio_elapsed_ms",
    durationMs: 7900, text: "", segments: [] };
  const bytes = Buffer.from(JSON.stringify(payload));
  const result = {
    face: { bytes: 80 }, audio: { bytes: 90 }, sourceDurationMs: 8000, faceDurationMs: 8000,
    audioDurationMs: 7900, audioStartMs: 100, width: 4, height: 4,
    syncMatches: { first: [{ keyboardUs: 10_000, sourceUs: 190_000, score: 0.8 }], last: [], checks: [] },
    transcription: { version: 1, requestId, durationMs: 7900, wordCount: 0,
      transcript: { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } },
  };
  let row = { video_job_id: 9, content_id: 4, status: "rendering", input_json: JSON.stringify(input) };
  const links = [];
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
      registerFile: ({ mediaKind }) => ({ fileId: mediaKind === "audio" ? 45 : 44 }),
    },
    tracks: { saveTranscription: (fileId, _label, transcript) => {
      assert.equal(fileId, 45);
      assert.equal(transcript.sourceAudioFileId, 45);
      assert.deepEqual(transcript.recording, { fileId: 42, audioStartMs: 100 });
      return { id: 19 };
    } },
    r2: {
      stat: async (key) => ({ byte_size: { "face.mp4": 80, "audio.wav": 90, "transcript.json": bytes.length }[key] }),
      open: async () => [bytes],
      remove: async (key) => { removed.push(key); },
    },
  });
  director.recordEvent = () => {};
  director.row = () => row;
  const job = await director.finish(9, input, result);
  assert.equal(job.trackId, 19);
  assert.deepEqual(JSON.parse(row.input_json).keyboardSync.matches, result.syncMatches);
  assert.deepEqual(links, [[4, 42, "recording"], [4, 44, "face_crop"], [4, 45, "extracted_audio"]]);
  assert.deepEqual(removed, ["transcript.json"]);
});

test("new jobs route to CPU or GPU and persist the endpoint selected at submission", async () => {
  const submissions = [];
  const rows = new Map();
  const makeWorker = (endpointId) => ({
    endpointId,
    async submit(spec) {
      submissions.push([endpointId, spec.task]);
      return { id: `run-${submissions.length}` };
    },
  });
  const service = new DirectorExtractions({
    runpod: makeWorker("cpu-endpoint"),
    runpodGpu: makeWorker("gpu-endpoint"),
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
  await service.transcribe({ requestId, sourceFileId: 14, contentId: 4 });
  assert.deepEqual(submissions, [
    ["cpu-endpoint", "session.extract"],
    ["gpu-endpoint", "session.extract-and-transcribe"],
    ["gpu-endpoint", "session.transcribe"],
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
  const input = { providerJobId: "run-1", keys: { receipt: "job/result.json" } };
  const row = { template: "director-transcription-v1", video_job_id: 99, status: "rendering" };
  await director.refresh({ ...row, input_json: JSON.stringify(input) });
  await director.refresh({ ...row, input_json: JSON.stringify({ ...input, providerEndpointId: "previous-gpu-endpoint" }) });
  await director.refresh({ ...row, input_json: JSON.stringify({ ...input, providerEndpointId: "new-gpu-endpoint" }) });
  assert.deepEqual(polled, [["cpu-endpoint", "run-1"], ["previous-gpu-endpoint", "run-1"], ["new-gpu-endpoint", "run-1"]]);
});

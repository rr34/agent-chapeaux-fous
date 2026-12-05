import assert from "node:assert/strict";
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

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { awimRoute, callAwim, reviewAwimImage, transferAwimMedia } from "../src/awim-capture.mjs";

test("the AWIM proxy allows the capture contract and attaches the server identity and credential", async () => {
  assert.equal(awimRoute("/shoots/winter/photos/13", "PATCH"), "write");
  assert.equal(awimRoute("/shoots/winter/photos/13/finalize", "POST"), "finalize");
  assert.equal(awimRoute("/shoots/winter/photos/13/preview-angles", "POST"), "preview-angles");
  assert.equal(awimRoute("/shoots/winter/photos/13/image", "PUT"), "select-image");
  assert.equal(awimRoute("/shoots/winter/photos/13/image", "DELETE"), "clear-image");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-upload", "PUT"), "upload-transparency");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-transfer", "POST"), "transfer-transparency");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-finalize", "POST"), "review-transparency");
  assert.equal(awimRoute("/calibrations/42/image-transfer", "POST"), "transfer-calibration");
  assert.equal(awimRoute("/calibrations/fit-upload", "POST"), "upload-calibration");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-image-upload", "PUT"), "upload-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-image", "PUT"), "select-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-images/3", "GET"), "download-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-images/3", "DELETE"), "clear-image");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-images/3/metadata-scan", "POST"), "scan-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/metadata-scan", "POST"), "metadata-scan");
  assert.equal(awimRoute("/calibrations", "GET"), "read");
  assert.equal(awimRoute("/calibrations/42", "GET"), "read");
  assert.equal(awimRoute("/calibrations/0", "GET"), null);
  assert.equal(awimRoute("/calibrations/fit", "GET"), null);
  assert.equal(awimRoute("/calibrations/fit", "POST"), "calibrate");
  assert.equal(awimRoute("/calibrations/4bf34cbd-5598-4bf9-ae95-f9a095067fb0", "PUT"), "calibrate");
  assert.equal(awimRoute("/calibrations/invalid", "PUT"), null);
  assert.equal(awimRoute("/shoots/../locations", "GET"), null);
  assert.equal(awimRoute("/shoots/winter", "DELETE"), null);
  const result = await callAwim({
    path: "/shoots/winter/photos", method: "POST", owner: 42, token: "test-only",
    body: { requestId: "same-on-retry", lastFrameId: "00385" },
    fetchImpl: async (url, request) => {
      assert.equal(url, "http://127.0.0.1:5011/v1/shoots/winter/photos");
      assert.equal(request.headers["X-AWIM-Owner"], "42");
      assert.equal(request.headers.Authorization, "Bearer test-only");
      assert.equal(request.redirect, "error");
      assert.deepEqual(JSON.parse(request.body), { requestId: "same-on-retry", lastFrameId: "00385" });
      return Response.json({ photoId: 13 });
    },
  });
  assert.deepEqual(result, { photoId: 13 });
});

test("AWIM transfer removes the Agent copy only after verifying the destination", async () => {
  const calls = [];
  const sha256 = "a".repeat(64);
  const file = { file_id: 7, media_kind: "image", storage_provider: "r2", storage_bucket: "agent",
    storage_path: "files/1/legacy.png", byte_size: 120, sha256 };
  const options = {
    action: "transfer-transparency", fileId: 7, ledger: { file: () => file },
    fileStorage: { r2: {
      bucket: "agent",
      remove: async (key) => { assert.equal(key, file.storage_path); calls.push("delete"); },
      stat: async () => { calls.push("verify deletion"); return null; },
    } },
    getReceipt: async () => { calls.push("verify destination"); return { fileId: 7, sha256, byteSize: 120, canRemove: true }; },
    markPurged: () => calls.push("mark purged"),
    acknowledge: async () => { calls.push("acknowledge"); return { photoId: 13 }; },
  };
  await assert.rejects(transferAwimMedia({ ...options, getReceipt: async () => ({ fileId: 8, sha256 }) }), { statusCode: 409 });
  assert.deepEqual(calls, []);
  await assert.rejects(transferAwimMedia({ ...options, getReceipt: async () => { throw new Error("R2 timeout"); } }), /R2 timeout/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await transferAwimMedia(options), { removed: true, photo: { photoId: 13 } });
  assert.deepEqual(calls, ["verify destination", "delete", "verify deletion", "mark purged", "acknowledge"]);
});

test("original JPEG upload streams directly to AWIM with the multipart headers and authenticated owner", async () => {
  const body = Buffer.from("--sample\r\nContent-Disposition: form-data; name=\"image\"; filename=\"original.jpg\"\r\n\r\nabc\r\n--sample--\r\n");
  const uploadRequest = Object.assign(Readable.from([body]), { headers: {
    "content-type": "multipart/form-data; boundary=sample",
    "content-length": String(body.length),
  } });
  const result = await callAwim({
    path: "/shoots/winter/photos/13/original-image", method: "PUT", owner: 42, token: "test-only", uploadRequest,
    fetchImpl: async (url, options) => {
      assert.equal(options.headers["X-AWIM-Owner"], "42");
      assert.equal(options.headers["Content-Length"], String(body.length));
      const forwarded = new Request(url, options);
      const multipart = await forwarded.formData();
      assert.equal(multipart.get("image").name, "original.jpg");
      assert.equal(await multipart.get("image").text(), "abc");
      return Response.json({ photoId: 13 });
    },
  });
  assert.deepEqual(result, { photoId: 13 });
});

test("AWIM review matches the owned stored filename and finalizes with the original bytes", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "agent-awim-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const localFile = path.join(directory, "object-bytes");
  const bytes = Buffer.from([0xff, 0xd8, 0xff]);
  await writeFile(localFile, bytes);
  const stored = { original_filename: "_NL16381-HDR.JPG", byte_size: bytes.length, media_kind: "image" };
  const ledger = { file: (id) => id === 7 ? stored : null };
  const fileStorage = { withFile: (file, use) => {
    assert.equal(file, stored);
    return use(localFile);
  } };
  const dependencies = { ledger, fileStorage };
  await assert.rejects(reviewAwimImage({ ...dependencies, action: "match", input: { fileId: 9 } }), { statusCode: 404 });
  await assert.rejects(reviewAwimImage({ ...dependencies, action: "select-image", input: { fileId: 9 } }), { statusCode: 404 });
  await reviewAwimImage({ ...dependencies, action: "select-image", input: { fileId: 7, filename: "ignored.jpg" }, call: async (body) => {
    assert.equal(body.get("file_id"), "7");
    assert.equal(body.get("image").name, "_NL16381-HDR.JPG");
    assert.deepEqual(Buffer.from(await body.get("image").arrayBuffer()), bytes);
  } });
  await reviewAwimImage({ ...dependencies, action: "match", input: { fileId: 7, filename: "ignored.jpg" }, call: (body) => {
    assert.deepEqual(body, { filename: "_NL16381-HDR.JPG" });
  } });
  await reviewAwimImage({ ...dependencies, action: "metadata-scan", input: { fileId: 7, replaceSourceMetadata: true }, call: (form) => {
    assert.equal(form.get("replace_source_metadata"), "true");
    assert.equal(form.get("file_id"), "7");
  } });
  await assert.rejects(reviewAwimImage({
    ...dependencies, action: "select-original", input: { fileId: 7 },
    ledger: { file: () => ({ ...stored, original_filename: "hdr.png" }) },
  }), { statusCode: 415 });
  const measurements = { version: 1, imageSize: [6000, 4000], targetPixel: [3000, 2000], points: [] };
  await reviewAwimImage({ ...dependencies, action: "calibrate", input: { fileId: 7, measurements }, call: async (form) => {
    assert.equal(form.get("file_id"), "7");
    assert.deepEqual(JSON.parse(form.get("measurements")), measurements);
    assert.deepEqual(Buffer.from(await form.get("image").arrayBuffer()), bytes);
  } });
  await assert.rejects(reviewAwimImage({
    ...dependencies, action: "finalize", input: { fileId: 7, calibrationId: "4bf34cbd-5598-4bf9-ae95-f9a095067fb0" },
  }), { statusCode: 400 });
  const calibrationId = 42;
  await reviewAwimImage({ ...dependencies, action: "preview-angles", input: { fileId: 7, calibrationId }, call: async (form) => {
    assert.equal(form.get("file_id"), "7");
    assert.equal(form.get("calibration_id"), "42");
    assert.deepEqual(Buffer.from(await form.get("image").arrayBuffer()), bytes);
  } });
  await reviewAwimImage({ ...dependencies, action: "finalize", input: {
    fileId: 7, confirmMatch: true, cameraCaptureUtc: "2026-12-18T21:04:12Z", calibrationId,
  }, call: async (form) => {
    const image = form.get("image");
    assert.equal(image.name, "_NL16381-HDR.JPG");
    assert.equal(image.type, "image/jpeg");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
    assert.equal(form.get("confirm_match"), "true");
    assert.equal(form.get("file_id"), "7");
    assert.equal(form.get("calibration_id"), String(calibrationId));
    assert.equal(form.get("camera_capture_utc"), "2026-12-18T21:04:12Z");
  } });
});

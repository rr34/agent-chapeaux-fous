import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createR2Storage, planR2Multipart, r2PartRange } from "../src/r2-storage.mjs";

const missing = () => Object.assign(new Error("Missing"), { $metadata: { httpStatusCode: 404 } });

test("a 6 GB recording gets equal full parts and an exact final slice", () => {
  const size = 6_000_000_000;
  const plan = planR2Multipart(size);
  assert.equal(plan.partSize, 64 * 1024 ** 2);
  assert.equal(plan.partCount, 90);
  assert.equal(r2PartRange(plan, 90).end, size);
  assert.equal(r2PartRange(plan, 89).byteSize, plan.partSize);
  assert.throws(() => r2PartRange(plan, 91), /outside/);
  assert.ok(planR2Multipart(5 * 1024 ** 4).partCount <= 10_000);
  assert.throws(() => planR2Multipart(5 * 1024 ** 4 + 1), /5 TiB/);
});

test("multipart finalization uses R2's paginated part list and can be replayed", async () => {
  const partSize = 64 * 1024 ** 2;
  let actualFinalBytes = 2;
  let token;
  let completed = false;
  const calls = [];
  const storage = createR2Storage({
    bucket: "media-test",
    client: { async send(command) {
      const { input } = command;
      calls.push(command.constructor.name);
      switch (command.constructor.name) {
        case "CreateMultipartUploadCommand":
          token = input.Metadata["upload-token"];
          return { UploadId: "upload" };
        case "HeadObjectCommand":
          if (!completed) throw missing();
          return { ContentLength: partSize + 3, ContentType: "video/mp4", Metadata: { "upload-token": token } };
        case "ListPartsCommand":
          return input.PartNumberMarker === undefined
            ? { IsTruncated: true, NextPartNumberMarker: "1", Parts: [{ PartNumber: 1, Size: partSize, ETag: "first" }] }
            : { Parts: [{ PartNumber: 2, Size: actualFinalBytes, ETag: "second" }] };
        case "CompleteMultipartUploadCommand":
          assert.deepEqual(input.MultipartUpload.Parts, [
            { PartNumber: 1, ETag: "first" }, { PartNumber: 2, ETag: "second" },
          ]);
          completed = true;
          return {};
        default: throw new Error("Unexpected storage request");
      }
    } },
    signUrl: async (_client, command) => {
      assert.equal(command.input.PartNumber, 2);
      assert.equal(command.input.UploadId, "upload");
      return "https://example.test/part";
    },
  });
  const upload = await storage.beginMultipart({ byteSize: partSize + 3, contentType: "video/mp4" });
  assert.deepEqual(await storage.signPart(upload, 2), {
    partNumber: 2, start: partSize, end: partSize + 3, byteSize: 3, url: "https://example.test/part",
  });
  await assert.rejects(storage.finishMultipart(upload), /expected size/);
  assert.ok(!calls.includes("CompleteMultipartUploadCommand"));
  actualFinalBytes = 3;
  const result = await storage.finishMultipart(upload);
  assert.deepEqual(await storage.finishMultipart(upload), result);
  assert.equal(result.storage_path, upload.key);
  assert.equal(result.storage_provider, "r2");
  assert.equal(calls.filter((name) => name === "CompleteMultipartUploadCommand").length, 1);
});

test("the local-file copy returns a digest and the remote bytes can be independently checked", async () => {
  const bytes = Buffer.from("a private recording");
  const directory = await mkdtemp(path.join(os.tmpdir(), "r2-storage-test-"));
  const filePath = path.join(directory, "recording.mp4");
  try {
    await writeFile(filePath, bytes);
    let storedBody;
    let metadata;
    let completed = false;
    const storage = createR2Storage({ bucket: "media-test", client: { async send(command) {
      switch (command.constructor.name) {
        case "CreateMultipartUploadCommand":
          metadata = command.input.Metadata;
          return { UploadId: "upload" };
        case "HeadObjectCommand":
          if (!completed) throw missing();
          return { Metadata: metadata, ContentLength: storedBody.length };
        case "UploadPartCommand":
          storedBody = Buffer.from(command.input.Body);
          return {};
        case "ListPartsCommand":
          return { Parts: [{ PartNumber: 1, Size: storedBody.length, ETag: "part" }] };
        case "CompleteMultipartUploadCommand":
          completed = true;
          return {};
        case "GetObjectCommand": return { Body: [storedBody] };
        default: throw new Error("Unexpected storage request");
      }
    } } });
    const result = await storage.uploadLocalFile({ filePath, contentType: "video/mp4" });
    assert.equal(result.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(await storage.verifySha256(result.storage_path, result.sha256), true);
    assert.equal(await storage.verifySha256(result.storage_path, "0".repeat(64)), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

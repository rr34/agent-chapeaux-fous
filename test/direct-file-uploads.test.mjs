import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { DirectFileUploads } from "../src/direct-file-uploads.mjs";
import { FileStorage, registerStoredFile } from "../src/file-storage.mjs";
import { runWithPerson } from "../src/person-context.mjs";

test("R2 upload sessions are private, owner-bound, expiry-bound and replayable", async () => {
  let now = 100;
  let finalized = 0;
  let published;
  const upload = { bucket: "private", key: "files/2/example", byteSize: 5, partSize: 10, partCount: 1 };
  const service = new DirectFileUploads({
    now: () => now, secret: "test secret", r2: {
      bucket: "private",
      async beginMultipart(args) {
        assert.deepEqual(args, { byteSize: 5, contentType: "video/mp4", prefix: "files/2" });
        return upload;
      },
      async signPart(descriptor, part) { assert.deepEqual(descriptor, upload); return { part }; },
      async finishMultipart() {
        finalized++;
        return { storage_bucket: upload.bucket, storage_path: upload.key, byte_size: 5 };
      },
    },
    ledger: {
      r2FileByKey() { return published; },
      registerDirectR2File(record) {
        assert.equal(record.storagePath, upload.key);
        assert.equal(record.filename, "session.mp4");
        return published = { fileId: 13 };
      },
    },
  });
  const plan = await service.begin({ kind: "recording", filename: "session.mp4", byteSize: 5 }, 2);
  assert.equal(plan.partCount, 1);
  assert.ok(!Buffer.from(plan.session, "base64url").includes("files/2/example"));
  await assert.rejects(service.sign(plan.session, 3, 1), { statusCode: 404 });
  const changed = (plan.session[0] === "A" ? "B" : "A") + plan.session.slice(1);
  await assert.rejects(service.sign(changed, 2, 1), { statusCode: 400 });
  await assert.rejects(service.sign(plan.session, 2, 2), { statusCode: 400 });
  assert.deepEqual(await service.sign(plan.session, 2, 1), { part: 1 });
  assert.deepEqual(await service.finish(plan.session, 2), { fileId: 13 });
  assert.deepEqual(await service.finish(plan.session, 2), { fileId: 13 });
  assert.equal(finalized, 1);
  now = plan.expiresAt;
  await assert.rejects(service.sign(plan.session, 2, 1), { statusCode: 410 });
});

test("remote file readers enforce bucket ownership and remove working copies", async () => {
  const data = Buffer.from("audio");
  const storage = new FileStorage({ mediaRoot: "/unused", r2: {
    bucket: "private",
    async stat() { return { byte_size: data.length }; },
    async open(key, range) {
      assert.equal(key, "files/7/clip");
      return Readable.from([range ? data.subarray(range.start, range.end + 1) : data]);
    },
  } });
  const file = { storage_provider: "r2", storage_bucket: "private", storage_path: "files/7/clip", original_filename: "clip.ogg" };
  assert.deepEqual(await storage.read(file, data.length), data);
  await assert.rejects(storage.read(file, data.length - 1), /limit/);
  await assert.rejects(storage.open({ ...file, storage_bucket: "other" }), { statusCode: 503 });
  await assert.rejects(storage.open({ ...file, purged_at_utc: "2026-12-01" }), { statusCode: 404 });
  let temporary;
  await assert.rejects(storage.withFile(file, async (filename) => {
    temporary = filename;
    assert.deepEqual(await fs.readFile(filename), data);
    throw new Error("consumer failed");
  }), /consumer failed/);
  await assert.rejects(fs.stat(temporary), { code: "ENOENT" });
});

test("new generated files point at R2 and the local working bytes are removed", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "agent-r2-test-"));
  const filename = path.join(directory, "sample");
  const data = Buffer.from("file");
  const sha256 = createHash("sha256").update(data).digest("hex");
  try {
    await fs.writeFile(filename, data);
    const ledger = {
      fileStorage: new FileStorage({ mediaRoot: directory, r2: {
        bucket: "private",
        async uploadLocalFile(input) {
          assert.equal(input.prefix, "files/7");
          assert.deepEqual(await fs.readFile(input.filePath), data);
          return { byte_size: 4, sha256, storage_path: "files/7/saved", storage_bucket: "private" };
        },
      } }),
      registerFile(input) {
        assert.equal(input.storagePath, "files/7/saved");
        assert.equal(input.storageProvider, "r2");
        assert.equal(input.storageBucket, "private");
        return { fileId: 9 };
      },
    };
    const result = await runWithPerson(7, () => registerStoredFile(ledger, filename, {
      storagePath: "media/sample", sha256, byteSize: 4, mimeType: "text/plain",
    }));
    assert.deepEqual(result, { fileId: 9 });
    await assert.rejects(fs.stat(filename), { code: "ENOENT" });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

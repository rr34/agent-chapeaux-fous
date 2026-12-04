import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createR2Storage } from "./r2-storage.mjs";
import { currentPersonId } from "./person-context.mjs";

export function r2FromEnvironment(environment = process.env) {
  const accountId = environment.R2_ACCOUNT_ID?.trim();
  const bucket = environment.R2_BUCKET?.trim();
  const accessKeyId = environment.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = environment.R2_SECRET_ACCESS_KEY?.trim();
  if (!accountId && !accessKeyId && !secretAccessKey) return null;
  return createR2Storage({ accountId, bucket, accessKeyId, secretAccessKey });
}

export function safeMediaPath(mediaRoot, storagePath) {
  const root = path.resolve(mediaRoot);
  const relative = String(storagePath ?? "").replace(/^media\//u, "");
  const filename = path.resolve(root, relative);
  if (!filename.startsWith(root + path.sep)) throw new Error("Stored media path escapes the media directory");
  return filename;
}

function unavailable(message) {
  return Object.assign(new Error(message), { statusCode: 404 });
}

export class FileStorage {
  constructor({ mediaRoot, r2 = null }) {
    this.mediaRoot = mediaRoot;
    this.r2 = r2;
  }

  remote(file) {
    if (!file || file.purged_at_utc) throw unavailable("The stored file is unavailable");
    if (file.storage_provider !== "r2") return null;
    if (!this.r2 || file.storage_bucket !== this.r2.bucket) {
      throw Object.assign(new Error("The file's storage bucket is unavailable"), { statusCode: 503 });
    }
    return this.r2;
  }

  async stat(file) {
    const remote = this.remote(file);
    if (remote) {
      const object = await remote.stat(file.storage_path);
      if (!object || object.byte_size == null) throw unavailable("The stored R2 object is missing");
      return { size: object.byte_size };
    }
    const result = await fs.stat(safeMediaPath(this.mediaRoot, file.storage_path));
    if (!result.isFile()) throw unavailable("The stored file is missing");
    return result;
  }

  async open(file, range = null) {
    const remote = this.remote(file);
    if (remote) return remote.open(file.storage_path, range);
    return createReadStream(safeMediaPath(this.mediaRoot, file.storage_path), range ?? undefined);
  }

  async directDownload(file, options) {
    const remote = this.remote(file);
    return remote ? remote.signDownload(file.storage_path, options) : null;
  }

  async read(file, maximumBytes) {
    const { size } = await this.stat(file);
    if (size > maximumBytes) throw new Error("Stored file exceeds the configured limit");
    const chunks = [];
    let read = 0;
    for await (const chunk of await this.open(file)) {
      read += chunk.length;
      if (read > maximumBytes || read > size) throw new Error("Stored file object size changed during retrieval");
      chunks.push(chunk);
    }
    if (read !== size) throw new Error("Stored file stream did not match the expected size");
    return Buffer.concat(chunks, read);
  }

  async materialize(file) {
    const remote = this.remote(file);
    if (!remote) return { filename: safeMediaPath(this.mediaRoot, file.storage_path), dispose: async () => {} };
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "agent-file-"));
    const extension = path.extname(String(file.original_filename || ""));
    const filename = path.join(directory, `input${/^\.[a-z0-9]{1,12}$/iu.test(extension) ? extension : ""}`);
    const dispose = () => fs.rm(directory, { recursive: true, force: true });
    try {
      await pipeline(await remote.open(file.storage_path), createWriteStream(filename, { flags: "wx", mode: 0o600 }));
      return { filename, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  async withFile(file, operation) {
    const { filename, dispose } = await this.materialize(file);
    try { return await operation(filename); }
    finally { await dispose(); }
  }

  async stage(filename, input) {
    if (!this.r2) return input;
    const remote = await this.r2.uploadLocalFile({
      filePath: filename, contentType: input.mimeType ?? undefined, prefix: `files/${currentPersonId()}`,
    });
    if (remote.byte_size !== input.byteSize || remote.sha256 !== input.sha256) {
      await this.r2.remove(remote.storage_path).catch(() => {});
      throw new Error("Staged file changed before remote registration");
    }
    return { ...input, storagePath: remote.storage_path, storageProvider: "r2", storageBucket: remote.storage_bucket };
  }

  async discard(input) {
    if (input.storageProvider === "r2") await this.r2.remove(input.storagePath);
  }
}

export async function registerStoredFile(ledger, filename, input, { numbered = false } = {}) {
  const method = numbered ? "registerFileWithIdFilename" : "registerFile";
  const storage = ledger.fileStorage;
  if (!storage?.r2) return ledger[method](input);
  try {
    const staged = await storage.stage(filename, input);
    const result = ledger[method](staged);
    if (result.duplicate && result.storagePath !== staged.storagePath) {
      await storage.discard(staged).catch(() => {});
    }
    return result;
  } finally {
    // An uncertain database result may have committed. Do not delete the
    // remote object unless registration confirmed that it was a duplicate.
    await fs.unlink(filename).catch(() => {});
  }
}

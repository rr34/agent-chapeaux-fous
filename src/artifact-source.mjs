import { createHash, randomUUID } from "node:crypto";
import { registerStoredFile } from "./file-storage.mjs";
import fsp from "node:fs/promises";
import path from "node:path";
import { currentPersonId } from "./person-context.mjs";
import { safeMediaPath } from "./request-attachments.mjs";

const verificationBufferBytes = 1024 * 1024;
const temporaryPartLifetimeMs = 24 * 60 * 60 * 1000;
const temporaryPartPattern = "[1-9][0-9]{0,15}-[1-9][0-9]{0,6}-[0-9a-f]{64}-[0-9a-f]{32}";
export const temporaryPartHandleSchema = { type: "string", pattern: `^${temporaryPartPattern}$` };
const temporaryPartHandle = new RegExp(temporaryPartHandleSchema.pattern, "u");
const temporaryPartEntry = new RegExp(`^[1-9][0-9]*-${temporaryPartPattern}\\.jsonl$`, "u");

function temporaryPartsDirectory(mediaRoot) {
  return path.join(mediaRoot, ".temporary-artifact-parts");
}

export async function expireTemporaryArtifactParts(mediaRoot, now = Date.now()) {
  const directory = temporaryPartsDirectory(mediaRoot);
  const entries = await fsp.readdir(directory).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    if (!temporaryPartEntry.test(entry)) continue;
    const filename = path.join(directory, entry);
    try {
      const stat = await fsp.stat(filename);
      if (stat.mtimeMs <= now - temporaryPartLifetimeMs) await fsp.unlink(filename);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

function temporaryPartPath(mediaRoot, partHandle) {
  return path.join(temporaryPartsDirectory(mediaRoot), `${currentPersonId()}-${partHandle}.jsonl`);
}

function unavailablePart() {
  return inputError("Temporary part is unavailable or expired. Run file_jsonl_partition again for that part.", 404);
}

function inputError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

async function verifiedDigest(handle, byteSize) {
  const digest = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(verificationBufferBytes, Math.max(1, byteSize)));
  let offset = 0;
  while (offset < byteSize) {
    const requested = Math.min(buffer.length, byteSize - offset);
    const { bytesRead } = await handle.read(buffer, 0, requested, offset);
    if (bytesRead === 0) throw new Error("Stored artifact ended before its recorded byte size");
    digest.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return digest.digest("hex");
}

function countJsonLine(value, recordCount) {
  const line = value.endsWith("\r") ? value.slice(0, -1) : value;
  if (!line.trim()) return recordCount;
  let parsed;
  try { parsed = JSON.parse(line); }
  catch { throw new Error(`JSON Lines artifact contains invalid JSON on nonblank line ${recordCount + 1}`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`JSON Lines artifact line ${recordCount + 1} is not one JSON object`);
  }
  return recordCount + 1;
}

async function verifiedJsonLines(handle, byteSize) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const buffer = Buffer.allocUnsafe(Math.min(verificationBufferBytes, Math.max(1, byteSize)));
  let pending = "";
  let offset = 0;
  let recordCount = 0;
  try {
    while (offset < byteSize) {
      const requested = Math.min(buffer.length, byteSize - offset);
      const { bytesRead } = await handle.read(buffer, 0, requested, offset);
      if (bytesRead === 0) throw new Error("JSON Lines artifact ended before its recorded byte size");
      pending += decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) recordCount = countJsonLine(line, recordCount);
      offset += bytesRead;
    }
    pending += decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) throw new Error("JSON Lines artifact is not valid UTF-8");
    throw error;
  }
  recordCount = countJsonLine(pending, recordCount);
  if (recordCount === 0) throw new Error("JSON Lines artifact contains no records");
  return recordCount;
}

export function createFileArtifactSource({ ledger, mediaRoot }) {
  return {
    async materializeProviderEvidence({
      bytes, filename, mimeType, sha256, sourceRef, providerSource,
    }) {
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        throw inputError("Provider evidence bytes are missing");
      }
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== sha256) throw new Error("Provider evidence checksum changed before persistence");
      const safeFilename = path.basename(String(filename ?? "provider-evidence.txt"));
      const extension = path.extname(safeFilename).slice(0, 20) || ".txt";
      const now = new Date();
      const relativeDirectory = path.join(
        String(now.getUTCFullYear()),
        String(now.getUTCMonth() + 1).padStart(2, "0"),
      );
      const directory = path.join(mediaRoot, relativeDirectory);
      await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
      const storedName = `${randomUUID()}${extension}`;
      const absoluteFilename = path.join(directory, storedName);
      await fsp.writeFile(absoluteFilename, bytes, { flag: "wx", mode: 0o600 });
      const storagePath = path.posix.join("media", ...relativeDirectory.split(path.sep), storedName);
      let file;
      try {
        file = await registerStoredFile(ledger, absoluteFilename, {
          storagePath,
          originalFilename: safeFilename,
          title: safeFilename,
          description: `Verified provider evidence from ${providerSource}${sourceRef ? ` (${sourceRef})` : ""}.`,
          mediaKind: "document",
          mimeType,
          sha256: digest,
          byteSize: bytes.length,
        });
      } catch (error) {
        await fsp.unlink(absoluteFilename).catch(() => {});
        throw error;
      }
      if (file.duplicate && file.storagePath !== storagePath) {
        await fsp.unlink(absoluteFilename).catch(() => {});
      }
      return file;
    },
    async storeTemporaryPart({ fileId, partNumber, contents }) {
      const bytes = Buffer.from(contents, "utf8");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const partHandle = `${fileId}-${partNumber}-${sha256}-${randomUUID().replaceAll("-", "")}`;
      await fsp.mkdir(temporaryPartsDirectory(mediaRoot), { recursive: true, mode: 0o700 });
      const filename = temporaryPartPath(mediaRoot, partHandle);
      const handle = await fsp.open(filename, "wx", 0o600);
      try {
        try {
          await handle.writeFile(bytes);
        } finally {
          await handle.close();
        }
      } catch (error) {
        await fsp.unlink(filename).catch(() => {});
        throw error;
      }
      return { temporary_part: partHandle, sha256, byte_size: bytes.length };
    },
    async openTemporaryPart(partHandle) {
      if (typeof partHandle !== "string" || !temporaryPartHandle.test(partHandle)) throw unavailablePart();
      const [sourceId, partNumber, sha256] = partHandle.split("-");
      const source = ledger.file(Number(sourceId));
      if (!source) throw unavailablePart();
      const sourceName = path.parse(String(source.original_filename || `file-${sourceId}`)).name;
      const filename = `${sourceName}-part-${partNumber.padStart(4, "0")}.jsonl`;
      return openVerifiedArtifact(temporaryPartPath(mediaRoot, partHandle), {
        temporaryPart: { temporary_part: partHandle },
        sourceFileId: Number(sourceId),
        filename,
        mimeType: "application/x-ndjson",
      }, { sha256, label: "Temporary part", temporary: true });
    },
    async open(fileId) {
      const stored = ledger.file(fileId);
      if (!stored) throw inputError(`File ${fileId} was not found`, 404);
      const materialized = ledger.fileStorage
        ? await ledger.fileStorage.materialize(stored)
        : { filename: safeMediaPath(mediaRoot, stored.storage_path), dispose: async () => {} };
      try {
        const artifact = await openVerifiedArtifact(materialized.filename, {
          file: { file_id: Number(stored.file_id) },
          fileId: Number(stored.file_id),
          filename: path.basename(String(stored.original_filename || `file-${fileId}`)),
          mimeType: String(stored.mime_type || "application/octet-stream").toLowerCase(),
        }, { byteSize: stored.byte_size, sha256: stored.sha256, label: `Stored artifact ${fileId}` });
        return { ...artifact, async close() {
          try { await artifact.close(); } finally { await materialized.dispose(); }
        } };
      } catch (error) {
        await materialized.dispose();
        throw error;
      }
    },
  };
}

async function openVerifiedArtifact(absolutePath, descriptor, expected) {
  const handle = await fsp.open(absolutePath, "r").catch((error) => {
    if (expected.temporary && error.code === "ENOENT") throw unavailablePart();
    throw error;
  });
  const { label } = expected;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`${label} is not a regular file`);
    if (expected.temporary && stat.mtimeMs <= Date.now() - temporaryPartLifetimeMs) throw unavailablePart();
    const byteSize = Number(stat.size);
    if (expected.byteSize != null && Number(expected.byteSize) !== byteSize) {
      throw new Error(`${label} size does not match its file record`);
    }
    const sha256 = await verifiedDigest(handle, byteSize);
    if (expected.sha256 && String(expected.sha256).toLowerCase() !== sha256) {
      const checksumSource = expected.temporary ? "its handle" : "its file record";
      throw new Error(`${label} checksum does not match ${checksumSource}`);
    }
    const jsonLineRecordCount = descriptor.mimeType === "application/x-ndjson"
      ? await verifiedJsonLines(handle, byteSize)
      : null;
    return {
      descriptor: { ...descriptor, byteSize, sha256, jsonLineRecordCount },
      async read(offset, maximumBytes) {
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > byteSize) {
          throw inputError("Artifact read offset is invalid");
        }
        if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
          throw inputError("Artifact read size is invalid");
        }
        const length = Math.min(maximumBytes, byteSize - offset);
        if (length === 0) return Buffer.alloc(0);
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        if (bytesRead !== length) throw new Error(`${label} changed during transfer`);
        return buffer;
      },
      async close() {
        await handle.close();
      },
    };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

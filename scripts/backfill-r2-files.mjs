import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";
import { SlayerDatabase } from "../src/database.mjs";
import { r2FromEnvironment, safeMediaPath } from "../src/file-storage.mjs";
import { runWithPerson } from "../src/person-context.mjs";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const positional = args.filter((arg) => arg !== "--apply");
const manifest = positional.length === 2 && positional[0] === "--cleanup-from" ? positional[1] : null;
if ((positional.length && !manifest) || args.filter((arg) => arg === "--apply").length > 1) {
  throw new Error("Usage: npm run files:backfill-r2 -- [--apply] [--cleanup-from LOG]");
}
const config = loadConfig();
const r2 = apply ? r2FromEnvironment() : null;
if (apply && !r2) throw new Error("R2 credentials are required for --apply.");
const store = new SlayerDatabase(config.databaseTarget);

async function cleanVerifiedCopies(database, canonicalRoot) {
  const input = await fs.readFile(manifest, "utf8");
  const read = database.prepare(`
    SELECT storage_bucket, storage_path, byte_size, sha256 FROM files
    WHERE file_id = ? AND storage_provider = 'r2' AND purged_at_utc IS NULL
  `);
  const localReference = database.prepare(`
    SELECT file_id FROM p_files WHERE storage_provider = 'local' AND purged_at_utc IS NULL
      AND storage_path_hash IN (UNHEX(SHA2(?, 256)), UNHEX(SHA2(?, 256))) LIMIT 1
  `);
  const summary = { mode: apply ? "clean-local" : "clean-local-dry-run", ready: 0, removed: 0, missing: 0, failed: 0 };
  for (const line of input.split(/\r?\n/u)) {
    if (!line.startsWith("{")) continue;
    const record = JSON.parse(line);
    if (record.status !== "verified-copy") continue;
    const { fileId, personId, localPath, r2Key, sha256 } = record;
    try {
      await runWithPerson(personId, async () => {
        const remote = read.get(fileId);
        if (!remote || remote.storage_path !== r2Key || remote.sha256 !== sha256
          || !r2Key.startsWith(`backfill/${personId}/${fileId}/`)) throw new Error("Manifest disagrees with the file catalog.");
        const filename = safeMediaPath(config.mediaRoot, localPath);
        const relative = path.relative(path.resolve(config.mediaRoot), filename).split(path.sep).join("/");
        if (localPath !== relative && localPath !== `media/${relative}`) throw new Error("Local path is not canonical.");
        const resolved = await fs.realpath(filename);
        if (resolved !== path.join(canonicalRoot, relative)) throw new Error("Local path resolves through a link.");
        const before = await fs.lstat(resolved);
        if (!before.isFile() || before.size !== Number(remote.byte_size)) throw new Error("Local copy is missing or changed.");
        const assertNoLocalReference = () => {
          if (localReference.get(relative, `media/${relative}`)) throw new Error("A live file record still uses this local path.");
        };
        assertNoLocalReference();
        summary.ready++;
        if (!r2) return;
        const digest = createHash("sha256");
        for await (const chunk of createReadStream(resolved)) digest.update(chunk);
        if (digest.digest("hex") !== sha256 || remote.storage_bucket !== r2.bucket
          || !await r2.verifySha256(r2Key, sha256)) throw new Error("Local and remote copies did not match the recorded digest.");
        assertNoLocalReference();
        const after = await fs.lstat(resolved);
        if (before.ino !== after.ino || before.dev !== after.dev || before.size !== after.size
          || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error("Local copy changed during verification.");
        await fs.unlink(resolved);
        summary.removed++;
        console.log(JSON.stringify({ fileId, personId, status: "removed-local-copy" }));
      });
    } catch (error) {
      if (error.code === "ENOENT") summary.missing++;
      else {
        summary.failed++;
        console.error(JSON.stringify({ fileId, personId, status: "failed", error: error.code || error.message }));
      }
    }
  }
  console.log(JSON.stringify(summary));
  if (summary.failed) process.exitCode = 1;
}

async function backfill(database, canonicalRoot) {
  const candidates = database.prepare(`
    SELECT file_id, person_id FROM p_files
    WHERE file_id > ? AND storage_provider = 'local' AND purged_at_utc IS NULL
    ORDER BY file_id LIMIT 100
  `);
  const read = database.prepare(`
    SELECT storage_path, mime_type, byte_size, sha256 FROM files
    WHERE file_id = ? AND storage_provider = 'local' AND purged_at_utc IS NULL
  `);
  const update = database.prepare(`
    UPDATE files SET storage_provider = 'r2', storage_bucket = ?, storage_path = ?,
                     byte_size = ?, sha256 = COALESCE(sha256, ?)
    WHERE file_id = ? AND storage_provider = 'local' AND purged_at_utc IS NULL
      AND BINARY storage_path = BINARY ? AND byte_size <=> ? AND sha256 <=> ?
  `);
  const summary = { mode: apply ? "apply" : "dry-run", ready: 0, copied: 0, skipped: 0, failed: 0, bytes: 0 };
  let afterId = 0;
  while (true) {
    const batch = candidates.all(afterId);
    if (!batch.length) break;
    for (const { file_id: fileId, person_id: personId } of batch) {
      afterId = fileId;
      await runWithPerson(personId, async () => {
        try {
          const row = read.get(fileId);
          if (!row) { summary.skipped++; return; }
          const filename = await fs.realpath(safeMediaPath(config.mediaRoot, row.storage_path));
          if (!filename.startsWith(canonicalRoot + path.sep)) throw new Error("File escapes the media directory.");
          const stat = await fs.stat(filename);
          if (!stat.isFile()) throw new Error("Source is not a regular file.");
          if (row.byte_size != null && Number(row.byte_size) !== stat.size) throw new Error("Local size disagrees with the catalog.");
          summary.ready++;
          summary.bytes += stat.size;
          if (!r2) return;
          const object = await r2.uploadLocalFile({
            filePath: filename, contentType: row.mime_type || undefined, prefix: `backfill/${personId}/${fileId}`,
          });
          const digest = row.sha256 || object.sha256;
          if (object.byte_size !== stat.size || object.sha256 !== digest || !await r2.verifySha256(object.storage_path, digest)) {
            await r2.remove(object.storage_path).catch(() => {});
            throw new Error("R2 content did not match the local file and catalog.");
          }
          const changed = update.run(object.storage_bucket, object.storage_path, object.byte_size, digest,
            fileId, row.storage_path, row.byte_size, row.sha256).changes;
          if (changed !== 1) {
            await r2.remove(object.storage_path).catch(() => {});
            throw new Error("Catalog record changed during the copy.");
          }
          summary.copied++;
          console.log(JSON.stringify({ fileId, personId, localPath: row.storage_path,
            r2Key: object.storage_path, sha256: digest, status: "verified-copy" }));
        } catch (error) {
          summary.failed++;
          console.error(JSON.stringify({ fileId, personId, status: "failed", error: error.code || error.message }));
        }
      });
    }
  }
  console.log(JSON.stringify(summary));
  if (summary.failed) process.exitCode = 1;
}

try {
  const database = store.requireReady();
  const canonicalRoot = await fs.realpath(config.mediaRoot);
  if (manifest) await cleanVerifiedCopies(database, canonicalRoot);
  else await backfill(database, canonicalRoot);
} finally {
  store.close();
}

import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListPartsCommand,
  PutObjectCommand, S3Client, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const MiB = 1024 ** 2;
const maximumParts = 10_000;
const maximumObjectBytes = 5 * 1024 ** 4;

function objectKey(key) {
  if (typeof key !== "string" || Buffer.byteLength(key) > 1024
    || /[\\\u0000-\u001f\u007f]/u.test(key)
    || key.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new TypeError("Invalid R2 object key.");
  }
  return key;
}

function mimeType(value = "application/octet-stream") {
  if (typeof value !== "string" || value.length > 255 || !/^[\x20-\x7e]+$/u.test(value)) {
    throw new TypeError("Invalid file MIME type.");
  }
  return value;
}

function expiry(value) {
  if (!Number.isInteger(value) || value < 1 || value > 604_800) {
    throw new RangeError("Signed URL expiry must be between one second and seven days.");
  }
  return value;
}

export function planR2Multipart(byteSize) {
  if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > maximumObjectBytes) {
    throw new RangeError("Multipart file size must be between one byte and 5 TiB.");
  }
  const partSize = Math.max(64, Math.ceil(byteSize / maximumParts / MiB)) * MiB;
  return { byteSize, partSize, partCount: Math.ceil(byteSize / partSize) };
}

export function r2PartRange({ byteSize, partSize, partCount }, partNumber) {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount) {
    throw new RangeError("Part number is outside the upload plan.");
  }
  const start = (partNumber - 1) * partSize;
  const end = Math.min(start + partSize, byteSize);
  return { start, end, byteSize: end - start };
}

function missingObject(error) {
  return error?.$metadata?.httpStatusCode === 404 || ["NotFound", "NoSuchKey"].includes(error?.name);
}

function fileMetadata(bucket, key, response) {
  return {
    storage_provider: "r2", storage_bucket: bucket, storage_path: key,
    byte_size: response.ContentLength ?? null, mime_type: response.ContentType ?? null,
  };
}

export function createR2Storage({
  accountId, accessKeyId, secretAccessKey, bucket,
  client, signUrl = getSignedUrl,
} = {}) {
  if (typeof bucket !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket)) {
    throw new TypeError("A valid R2 bucket name is required.");
  }
  if (!client && (!/^[a-f0-9]{32}$/iu.test(accountId ?? "") || !accessKeyId || !secretAccessKey)) {
    throw new TypeError("R2 account ID and access credentials are required.");
  }
  const s3 = client ?? new S3Client({
    region: "auto", endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  });
  const target = (key) => ({ Bucket: bucket, Key: objectKey(key) });

  // The caller binds uploads to authenticated owners and keeps this descriptor
  // server-side. Never treat a browser-supplied bucket or key as authorization.
  function uploadTarget(upload) {
    if (upload?.bucket !== bucket || typeof upload.uploadId !== "string" || !upload.uploadId
      || typeof upload.token !== "string" || !upload.token) {
      throw new TypeError("An upload descriptor for this R2 bucket is required.");
    }
    return { ...target(upload.key), UploadId: upload.uploadId };
  }

  async function head(key) {
    try {
      return await s3.send(new HeadObjectCommand(target(key)));
    } catch (error) {
      if (missingObject(error)) return null;
      throw error;
    }
  }

  async function beginMultipart({ byteSize, contentType, prefix = "files" }) {
    const plan = planR2Multipart(byteSize);
    const key = objectKey(`${objectKey(prefix)}/${randomUUID()}`);
    const token = randomUUID();
    const response = await s3.send(new CreateMultipartUploadCommand({
      ...target(key), ContentType: mimeType(contentType), Metadata: { "upload-token": token },
    }));
    if (!response.UploadId) throw new Error("R2 did not return a multipart upload ID.");
    return { bucket, key, token, uploadId: response.UploadId, ...plan };
  }

  async function signPart(upload, partNumber, expiresInSeconds = 900) {
    const range = r2PartRange(upload, partNumber);
    const command = new UploadPartCommand({ ...uploadTarget(upload), PartNumber: partNumber });
    return { partNumber, ...range, url: await signUrl(s3, command, { expiresIn: expiry(expiresInSeconds) }) };
  }

  async function listParts(upload) {
    const parts = [];
    const seen = new Set();
    let marker;
    do {
      const page = await s3.send(new ListPartsCommand({
        ...uploadTarget(upload), PartNumberMarker: marker,
      }));
      for (const part of page.Parts ?? []) {
        if (seen.has(part.PartNumber) || parts.length >= upload.partCount) {
          throw new Error("R2 returned unexpected multipart parts.");
        }
        r2PartRange(upload, part.PartNumber);
        seen.add(part.PartNumber);
        parts.push({ partNumber: part.PartNumber, byteSize: part.Size, etag: part.ETag });
      }
      if (!page.IsTruncated) break;
      const next = page.NextPartNumberMarker;
      if (!/^[1-9]\d*$/u.test(next ?? "") || Number(next) <= Number(marker ?? 0)
        || Number(next) > upload.partCount) throw new Error("R2 returned an invalid multipart page marker.");
      marker = next;
    } while (true);
    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async function completedObject(upload) {
    const result = await head(upload.key);
    if (!result) return null;
    if (result.Metadata?.["upload-token"] !== upload.token || result.ContentLength !== upload.byteSize) {
      throw new Error("Stored object does not match this multipart upload.");
    }
    return fileMetadata(bucket, upload.key, result);
  }

  async function finishMultipart(upload) {
    const location = uploadTarget(upload);
    const completed = await completedObject(upload);
    if (completed) return completed;
    try {
      const parts = await listParts(upload);
      if (parts.length !== upload.partCount || parts.some((part) => !part.etag
        || part.byteSize !== r2PartRange(upload, part.partNumber).byteSize)) {
        throw new Error("Every part must be uploaded with the expected size before finalizing.");
      }
      await s3.send(new CompleteMultipartUploadCommand({
        ...location,
        MultipartUpload: { Parts: parts.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag })) },
      }));
    } catch (error) {
      // A retry or concurrent request may have completed the same upload.
      const replay = await completedObject(upload);
      if (replay) return replay;
      throw error;
    }
    const verified = await completedObject(upload);
    if (!verified) throw new Error("R2 completed the upload but could not verify the object.");
    return verified;
  }

  async function abortMultipart(upload) {
    try {
      await s3.send(new AbortMultipartUploadCommand(uploadTarget(upload)));
    } catch (error) {
      if (error?.name !== "NoSuchUpload") throw error;
    }
  }

  async function uploadLocalFile({ filePath, contentType, prefix }) {
    const file = await open(filePath, "r");
    let upload;
    try {
      const before = await file.stat();
      if (!before.isFile()) throw new Error("R2 upload source must be a regular file.");
      if (!before.size) {
        const key = objectKey(`${objectKey(prefix ?? "files")}/${randomUUID()}`);
        await s3.send(new PutObjectCommand({
          ...target(key), Body: Buffer.alloc(0), ContentType: mimeType(contentType),
        }));
        const result = await head(key);
        if (result?.ContentLength !== 0) throw new Error("Could not verify the empty R2 object.");
        return { ...fileMetadata(bucket, key, result), sha256: createHash("sha256").digest("hex") };
      }
      upload = await beginMultipart({ byteSize: before.size, contentType, prefix });
      const location = uploadTarget(upload);
      const digest = createHash("sha256");
      for (let partNumber = 1; partNumber <= upload.partCount; partNumber += 1) {
        const range = r2PartRange(upload, partNumber);
        const body = Buffer.allocUnsafe(range.byteSize);
        let offset = 0;
        while (offset < body.length) {
          const { bytesRead } = await file.read(body, offset, body.length - offset, range.start + offset);
          if (!bytesRead) throw new Error("Local file ended before the expected byte count.");
          offset += bytesRead;
        }
        digest.update(body);
        await s3.send(new UploadPartCommand({ ...location, PartNumber: partNumber, Body: body }));
      }
      const after = await file.stat();
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
        throw new Error("Local file changed while uploading.");
      }
      return { ...await finishMultipart(upload), sha256: digest.digest("hex") };
    } catch (error) {
      if (upload) await abortMultipart(upload).catch(() => {});
      throw error;
    } finally {
      await file.close();
    }
  }

  async function verifySha256(key, expectedSha256) {
    if (!/^[a-f0-9]{64}$/u.test(expectedSha256 ?? "")) throw new TypeError("Expected SHA-256 hex digest.");
    const result = await s3.send(new GetObjectCommand(target(key)));
    const digest = createHash("sha256");
    for await (const chunk of result.Body) digest.update(chunk);
    return digest.digest("hex") === expectedSha256;
  }

  return {
    bucket, beginMultipart, signPart, listParts, finishMultipart, abortMultipart, uploadLocalFile, verifySha256,
    async completedMultipart(upload) {
      uploadTarget(upload);
      return completedObject(upload);
    },
    async open(key, range = null) {
      const result = await s3.send(new GetObjectCommand({
        ...target(key), ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      }));
      return result.Body;
    },
    async putBuffer(key, body, contentType) {
      await s3.send(new PutObjectCommand({ ...target(key), Body: body, ContentType: mimeType(contentType) }));
    },
    async stat(key) {
      const result = await head(key);
      return result ? fileMetadata(bucket, key, result) : null;
    },
    async signDownload(key, { expiresInSeconds = 300, contentType, contentDisposition } = {}) {
      const command = new GetObjectCommand({
        ...target(key),
        ...(contentType ? { ResponseContentType: mimeType(contentType) } : {}),
        ...(contentDisposition ? { ResponseContentDisposition: contentDisposition } : {}),
        ResponseCacheControl: "private, no-store",
      });
      return signUrl(s3, command, { expiresIn: expiry(expiresInSeconds) });
    },
    async signUpload(key, { contentType, expiresInSeconds = 900 } = {}) {
      const type = mimeType(contentType);
      const url = await signUrl(s3, new PutObjectCommand({ ...target(key), ContentType: type }), {
        expiresIn: expiry(expiresInSeconds), signableHeaders: new Set(["content-type"]),
      });
      return { url, headers: { "Content-Type": type } };
    },
    async remove(key) {
      await s3.send(new DeleteObjectCommand(target(key)));
    },
  };
}

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { maximumAwimImageBytes } from "./awim-capture.mjs";

const intentTtlMs = 24 * 60 * 60 * 1000;
const maxRecordingSize = 32 * 1024 ** 3;
const maxKeyboardSize = 64 * 1024 ** 2;
const uploadTypes = {
  "awim-photo": { extension: /\.(png|jpe?g)$/iu, mediaKind: "image", maxBytes: maximumAwimImageBytes },
  recording: { extension: /\.mp4$/iu, mimeType: "video/mp4", mediaKind: "video", maxBytes: maxRecordingSize },
  keyboard: { extension: /\.(jsonl|ndjson)$/iu, mimeType: "application/x-ndjson", mediaKind: "document", maxBytes: maxKeyboardSize },
  icon: { extension: /\.(svg|png|jpe?g|webp)$/iu, mediaKind: "image", maxBytes: 20 * 1024 ** 2 },
  audio: { extension: /\.(wav|mp3|m4a)$/iu, mediaKind: "audio", maxBytes: 4 * 1024 ** 3 },
};
const uploadMimeTypes = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4" };

function inputError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export class DirectFileUploads {
  constructor({ r2, ledger, secret, now = Date.now }) {
    this.r2 = r2;
    this.ledger = ledger;
    this.now = now;
    this.key = createHmac("sha256", secret).update("agent-r2-upload-intent-v1").digest();
  }

  seal(descriptor) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(descriptor)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  descriptor(token, owner) {
    if (typeof token !== "string" || !/^[\w-]{40,4096}$/u.test(token)) {
      throw inputError("Invalid file upload session.");
    }
    let descriptor;
    try {
      const packed = Buffer.from(token, "base64url");
      if (packed.toString("base64url") !== token) throw new Error("Invalid encoding");
      const decipher = createDecipheriv("aes-256-gcm", this.key, packed.subarray(0, 12));
      decipher.setAuthTag(packed.subarray(12, 28));
      descriptor = JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString("utf8"));
      if (descriptor.version !== 1) throw new Error("Unknown upload intent version");
    } catch {
      throw inputError("Invalid file upload session.");
    }
    if (descriptor.owner !== owner || descriptor.upload.bucket !== this.r2.bucket) {
      throw inputError("File upload session was not found.", 404);
    }
    if (descriptor.expiresAt <= this.now()) throw inputError("File upload session expired. Start a new upload.", 410);
    return descriptor;
  }

  async begin(input, owner) {
    const { kind, filename, byteSize } = input ?? {};
    const type = Object.hasOwn(uploadTypes, kind) ? uploadTypes[kind] : null;
    if (!type || typeof filename !== "string" || !type.extension.test(filename)
      || filename.length > 255 || /[\\/\u0000-\u001f\u007f]/u.test(filename)) {
      throw inputError(kind === "awim-photo" ? "Choose a PNG or JPEG AWIM photo."
        : "Choose an MP4 recording, a JSON Lines keyboard log, WAV, MP3, or M4A audio, or an SVG, PNG, JPEG, or WebP icon.");
    }
    if (!Number.isSafeInteger(byteSize) || byteSize <= 0 || byteSize > type.maxBytes) {
      throw inputError("File size is outside the allowed upload range.", 413);
    }
    const contentType = type.mimeType ?? uploadMimeTypes[filename.split(".").at(-1).toLowerCase()];
    const upload = await this.r2.beginMultipart({ byteSize, contentType, prefix: `files/${owner}` });
    const expiresAt = this.now() + intentTtlMs;
    return {
      session: this.seal({ version: 1, owner, filename, kind, upload, expiresAt }), expiresAt,
      byteSize, partSize: upload.partSize, partCount: upload.partCount,
    };
  }

  async parts(token, owner) {
    const { upload } = this.descriptor(token, owner);
    if (await this.r2.completedMultipart(upload)) return { completed: true, parts: [] };
    try {
      const parts = await this.r2.listParts(upload);
      return { completed: false, parts: parts.map(({ partNumber, byteSize }) => ({ partNumber, byteSize })) };
    } catch (error) {
      if (error.name !== "NoSuchUpload") throw error;
      if (await this.r2.completedMultipart(upload)) return { completed: true, parts: [] };
      throw inputError("File upload session expired. Start a new upload.", 410);
    }
  }

  async sign(token, owner, partNumber) {
    const { upload } = this.descriptor(token, owner);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > upload.partCount) {
      throw inputError("Part number is outside the upload plan.");
    }
    return this.r2.signPart(upload, partNumber);
  }

  async finish(token, owner) {
    const { upload, filename, kind } = this.descriptor(token, owner);
    const existing = this.ledger.r2FileByKey(upload.bucket, upload.key);
    if (existing) return existing;
    const object = await this.r2.finishMultipart(upload);
    const type = uploadTypes[kind];
    return this.ledger.registerDirectR2File({
      storagePath: object.storage_path, storageBucket: object.storage_bucket,
      filename, mimeType: type.mimeType ?? uploadMimeTypes[filename.split(".").at(-1).toLowerCase()],
      mediaKind: type.mediaKind, byteSize: object.byte_size,
    });
  }
}

import { api, ApiError } from "./api";

type UploadPlan = { byteSize: number; partSize: number; partCount: number };
type UploadedPart = { partNumber: number; byteSize: number };
type SignedPart = UploadedPart & { start: number; end: number; url: string };
type UploadSession = UploadPlan & { session: string; expiresAt: number };

export async function uploadDirectorSource(file: File, kind: "recording" | "keyboard" | "audio" | "icon", options: {
  onProgress: (uploadedBytes: number, totalBytes: number) => void;
  signal: AbortSignal;
}) {
  return uploadStoredSource(file, kind, options);
}

export async function uploadStoredSource(file: File, kind: "recording" | "keyboard" | "audio" | "icon" | "awim-photo", options: {
  onProgress: (uploadedBytes: number, totalBytes: number) => void;
  signal: AbortSignal;
}) {
  const sampleBytes = 1024 * 1024;
  const sample = new Blob([file.slice(0, sampleBytes), file.slice(Math.max(sampleBytes, file.size - sampleBytes))]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await sample.arrayBuffer()));
  const fingerprint = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const namespace = kind === "awim-photo" ? "awim-r2" : "director-r2";
  const key = `${namespace}:${kind}:${file.name}:${file.size}:${file.lastModified}:${fingerprint}`;
  const request = <T>(action: string, body: object) => api<T>(`/api/files/r2-uploads/${action}`, {
    method: "POST", body: JSON.stringify(body), signal: options.signal,
  });
  let saved: UploadSession | null = null;
  try {
    const previous = sessionStorage.getItem(key);
    if (previous) saved = JSON.parse(previous) as UploadSession;
  } catch { /* Storage may be unavailable in a private browser session. */ }
  const start = async () => {
    const result = await request<UploadSession>("begin", { kind, filename: file.name, byteSize: file.size });
    try { sessionStorage.setItem(key, JSON.stringify(result)); } catch { /* Upload still works without reload recovery. */ }
    return result;
  };
  let session = saved?.expiresAt && saved.expiresAt > Date.now() ? saved : await start();
  const inspect = () => request<{ parts: UploadedPart[]; completed: boolean }>("parts", { session: session.session });
  let status;
  try {
    status = await inspect();
  } catch (error) {
    if (session !== saved || !(error instanceof ApiError) || ![404, 410].includes(error.status)) throw error;
    session = await start();
    status = await inspect();
  }
  const finish = () => request<{ fileId: number; originalFilename: string }>("finish", { session: session.session });
  const result = status.completed ? await finish() : await uploadR2Parts(file, session, {
    listParts: async () => status.parts,
    signPart: (partNumber) => request<SignedPart>("sign", { session: session.session, partNumber }),
    finish,
    ...options,
  });
  try { sessionStorage.removeItem(key); } catch { /* Upload is already finalized. */ }
  return result;
}

// The host app supplies owner-checked endpoints using its own session identity.
export async function uploadR2Parts<Result>(file: File, plan: UploadPlan, transfer: {
  listParts: () => Promise<UploadedPart[]>;
  signPart: (partNumber: number) => Promise<SignedPart>;
  finish: () => Promise<Result>;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<Result> {
  const { byteSize, partSize, partCount } = plan;
  if (file.size !== byteSize || !Number.isSafeInteger(partSize) || partSize <= 0
    || partCount !== Math.ceil(byteSize / partSize) || partCount < 1 || partCount > 10_000) {
    throw new Error("Selected file does not match the upload plan.");
  }
  const controller = new AbortController();
  const signal = transfer.signal
    ? AbortSignal.any([controller.signal, transfer.signal]) : controller.signal;
  const range = (partNumber: number) => {
    const start = (partNumber - 1) * partSize;
    return { start, end: Math.min(start + partSize, byteSize) };
  };
  signal.throwIfAborted();
  let uploadedBytes = 0;
  const completed = new Set<number>();
  for (const part of await transfer.listParts()) {
    if (!Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > partCount
      || completed.has(part.partNumber)) continue;
    const { start, end } = range(part.partNumber);
    if (part.byteSize !== end - start) continue;
    completed.add(part.partNumber);
    uploadedBytes += part.byteSize;
  }
  transfer.onProgress?.(uploadedBytes, byteSize);
  let nextPart = 1;
  async function uploadParts() {
    while (nextPart <= partCount) {
      signal.throwIfAborted();
      const partNumber = nextPart++;
      if (completed.has(partNumber)) continue;
      const { start, end } = range(partNumber);
      // Get a fresh URL per attempt so an expired part can be retried.
      for (let attempt = 0; ; attempt += 1) {
        signal.throwIfAborted();
        const signed = await transfer.signPart(partNumber);
        if (signed.partNumber !== partNumber || signed.start !== start || signed.end !== end
          || signed.byteSize !== end - start) throw new Error("Signed part does not match its upload range.");
        try {
          const response = await fetch(signed.url, { method: "PUT", body: file.slice(start, end), signal });
          if (!response.ok) throw new Error(`R2 rejected part ${partNumber} (${response.status}).`);
          break;
        } catch (error) {
          if (attempt >= 2 || signal.aborted) throw error;
        }
      }
      uploadedBytes += end - start;
      transfer.onProgress?.(uploadedBytes, byteSize);
    }
  }
  const workers = Array.from({ length: Math.min(3, partCount) }, () => uploadParts());
  try {
    await Promise.all(workers);
    signal.throwIfAborted();
    return await transfer.finish();
  } catch (error) {
    controller.abort();
    await Promise.allSettled(workers);
    throw error;
  }
}

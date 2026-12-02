type UploadPlan = { byteSize: number; partSize: number; partCount: number };
type UploadedPart = { partNumber: number; byteSize: number };
type SignedPart = UploadedPart & { start: number; end: number; url: string };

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

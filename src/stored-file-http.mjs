import { pipeline } from "node:stream/promises";

export function byteRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(String(header).trim());
  if (!match || (!match[1] && !match[2])) return false;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return false;
  return { start, end: Math.min(end, size - 1) };
}

export async function writeStoredFile({ request, response, file, fileStorage, publicUrl, sendJson }, {
  missingMessage = "The stored file is missing", disposition = "attachment",
  fallbackType = "application/octet-stream", fallbackName = `file-${file.file_id}`,
  remainingSeconds = Infinity, maxProxyRangeBytes = 0,
} = {}) {
  const requestUrl = new URL(request.url, publicUrl);
  const delivery = requestUrl.searchParams.get("delivery");
  const downloadName = String(file.original_filename || fallbackName)
    .replace(/[^A-Za-z0-9._-]+/g, "-");
  const contentDisposition = `${disposition}; filename="${downloadName}"`;
  const contentType = file.mime_type || fallbackType;
  const stat = await fileStorage.stat(file).catch((error) => {
    if (error.statusCode === 404 || error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) {
    sendJson(response, 404, { error: missingMessage });
    return;
  }
  // Existing device clients may forward bearer headers across redirects.
  // Updated device clients resolve a URL first and omit credentials on R2.
  const range = byteRange(request.headers.range, stat.size);
  if (maxProxyRangeBytes && (!range || range.end - range.start + 1 > maxProxyRangeBytes)) {
    response.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
    response.end();
    return;
  }
  if (!maxProxyRangeBytes && (delivery === "url" || !request.headers.authorization)) {
    const expiresInSeconds = Math.min(remainingSeconds, disposition === "inline" ? 2 * 60 * 60 : 15 * 60);
    const direct = expiresInSeconds >= 1 ? await fileStorage.directDownload(file, {
      expiresInSeconds,
      contentDisposition, contentType,
    }) : null;
    if (delivery === "url") {
      requestUrl.searchParams.delete("delivery");
      sendJson(response, 200, { url: direct ?? `${requestUrl.pathname}${requestUrl.search}`, direct: Boolean(direct) });
      return;
    }
    if (direct) {
      response.writeHead(307, { Location: direct, "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer" });
      response.end();
      return;
    }
  }
  if (range === false) {
    response.writeHead(416, {
      "Content-Range": `bytes */${stat.size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
    });
    response.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? stat.size - 1;
  const stream = stat.size ? await fileStorage.open(file, range) : null;
  response.writeHead(range ? 206 : 200, {
    "Content-Type": contentType,
    "Content-Length": end - start + 1,
    "Content-Disposition": contentDisposition,
    "Accept-Ranges": "bytes",
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${stat.size}` } : {}),
    "Cache-Control": "private, no-store",
  });
  if (!stream) response.end();
  else await pipeline(stream, response).catch((error) => {
    if (!response.destroyed) throw error;
  });
}

import { openAsBlob } from "node:fs";

const baseUrl = "http://127.0.0.1:5001/v1/clock-admin";
const maximumPngBytes = 100_000_000;
const photoPath = /^\/photos\/[1-9][0-9]*$/u;
const publishPath = /^\/groups\/[1-9][0-9]*\/photos\/[1-9][0-9]*$/u;

function clockError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

export function clockAdminAccess(session, environment = process.env) {
  if (!session?.account) return { status: 401, error: "Sign in to Time v3 Agent to manage the clock." };
  const configuredId = environment.CLOCK_ADMIN_ACCOUNT_ID?.trim();
  const accountId = Number(configuredId);
  if (!/^[1-9][0-9]*$/u.test(configuredId ?? "") || !Number.isSafeInteger(accountId)) {
    return { status: 503, error: "Clock management is disabled on Agent." };
  }
  if (session.account.accountId !== accountId) {
    return { status: 403, error: "This account cannot manage the clock." };
  }
  const token = environment.CLOCK_ADMIN_TOKEN;
  if (token?.length !== 64 || !/^[0-9a-f]{64}$/u.test(token)) {
    return { status: 503, error: "Clock management is disabled on Agent." };
  }
  return { status: 200, token };
}

export function clockAdminRoute(path, method) {
  if (method === "GET") {
    if (path === "/groups" || path === "/photos") return "list";
    if (photoPath.test(path)) return "photo";
  }
  if (method === "PUT" && publishPath.test(path)) return "publish";
  return null;
}

export async function callClockAdmin({ path, method, query, token, png, fetchImpl = fetch }) {
  const target = new URL(`${baseUrl}${path}`);
  if (path === "/groups" || path === "/photos") {
    const allowed = path === "/photos" ? ["afterId", "limit", "groupId"] : ["afterId", "limit"];
    for (const key of allowed) {
      for (const value of query.getAll(key)) target.searchParams.append(key, value);
    }
  }
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (png) headers["Content-Type"] = "image/png";
  try {
    const response = await fetchImpl(target, {
      method, headers, body: png, redirect: "error",
      signal: AbortSignal.timeout(png ? 210_000 : 15_000),
    });
    const body = await response.json();
    if (response.status === 401) {
      return { status: 502, body: { error: "Time v3 rejected Agent’s clock management credential." } };
    }
    return { status: response.status, body, retryAfter: response.headers.get("Retry-After") };
  } catch {
    throw clockError("Time v3 could not respond to clock management. Try again.", 502);
  }
}

export async function publishClockImage({ fileId, ledger, fileStorage, call }) {
  if (!Number.isSafeInteger(fileId) || fileId < 1) throw clockError("Choose a stored PNG.", 400);
  // The files view is scoped to the signed-in person's private catalog.
  const file = ledger.file(fileId);
  if (!file || file.purged_at_utc) throw clockError("Stored image was not found.", 404);
  if (file.media_kind !== "image" || !/\.png$/iu.test(file.original_filename ?? "")) {
    throw clockError("Choose a stored PNG.", 415);
  }
  if (Number(file.byte_size) > maximumPngBytes) throw clockError("PNG exceeds 100 MB.", 413);
  const { size } = await fileStorage.stat(file);
  if (size > maximumPngBytes) throw clockError("PNG exceeds 100 MB.", 413);
  return fileStorage.withFile(file, async (filename) => {
    const png = await openAsBlob(filename, { type: "image/png" });
    if (png.size > maximumPngBytes) throw clockError("PNG exceeds 100 MB.", 413);
    if (!png.size) throw clockError("Stored PNG is empty.", 422);
    return call(png);
  });
}

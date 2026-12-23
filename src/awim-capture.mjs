export const maximumAwimImageBytes = 100 * 1024 ** 2;

const calibrationDetailPath = /^\/calibrations\/[1-9][0-9]*$/u;
const calibrationSavePath = /^\/calibrations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const calibrationImagePath = /^\/calibrations\/[1-9][0-9]*\/image$/u;
const shootPath = /^\/shoots(?:\/[a-z0-9][a-z0-9-]{0,99})?$/u;
const photoPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos(?:\/[1-9][0-9]*)?$/u;
const referenceOffsetPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/reference-offset$/u;
const selectImagePath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/image$/u;
const linkedOriginalPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/original-images\/[1-9][0-9]*(\/metadata-scan)?$/u;
const originalUploadPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/original-image-upload$/u;
const transparencyPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/(transparency(?:-upload|-angles|-scan|-finalize)?)$/u;

function inputError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

export function awimAdminAccess(person, service, environment = process.env) {
  if (!person) return { status: 401, error: "Sign in to Time v3 Agent." };
  const configuredId = environment.AWIM_ADMIN_PERSON_ID?.trim();
  const personId = Number(configuredId);
  const token = service === "clock" ? environment.CLOCK_API_ADMIN_TOKEN : environment.AWIM_ADMIN_TOKEN;
  if (!/^[1-9][0-9]*$/u.test(configuredId ?? "") || !Number.isSafeInteger(personId)
    || !/^[A-Za-z0-9]{48,128}$/u.test(token ?? "")) {
    return { status: 503, error: service === "clock" ? "Clock administration is disabled on Agent."
      : "AWIM administration is disabled on Agent." };
  }
  if (person.personId !== personId || person.experience !== "full") {
    return { status: 403, error: "This person does not have AWIM or clock administration access." };
  }
  return { status: 200, token };
}

export function awimRoute(path, method) {
  if ((method === "POST" && path === "/calibrations/fit-upload")
    || (method === "PUT" && path.endsWith("-upload") && calibrationSavePath.test(path.slice(0, -7)))) return "upload-calibration";
  if (method === "GET" && calibrationImagePath.test(path)) return "download-calibration";
  if (method === "GET" && (shootPath.test(path) || path === "/locations" || path === "/calibrations" || calibrationDetailPath.test(path))) return "read";
  if (method === "PUT" && shootPath.test(path) && path !== "/shoots") return "write";
  if (method === "PATCH" && (shootPath.test(path) && path !== "/shoots"
    || photoPath.test(path) && !path.endsWith("/photos") || referenceOffsetPath.test(path))) return "write";
  if (method === "POST" && photoPath.test(path) && path.endsWith("/photos")) return "write";
  if (method === "DELETE" && selectImagePath.test(path)) return "clear-image";
  if (method === "PUT" && originalUploadPath.test(path)) return "upload-original";
  const transparency = transparencyPath.exec(path)?.[1];
  if (method === "PUT" && transparency === "transparency-upload") return "upload-transparency";
  if (method === "GET" && transparency === "transparency") return "download-transparency";
  if (method === "POST" && ["transparency-angles", "transparency-scan", "transparency-finalize"].includes(transparency)) return "review-transparency";
  const original = linkedOriginalPath.exec(path);
  if (original) {
    if (original[1]) return method === "POST" ? "scan-original" : null;
    if (method === "GET") return "download-original";
    if (method === "DELETE") return "clear-image";
  }
  return null;
}

export async function callAwim({ path, method, owner, token, body, uploadRequest, download = false, fetchImpl = fetch }) {
  if (!token) throw inputError("AWIM capture is not configured on Agent.", 503);
  const headers = { Authorization: `Bearer ${token}`, "X-AWIM-Owner": String(owner), Accept: "application/json" };
  let payload = body;
  if (uploadRequest) {
    const contentType = uploadRequest.headers["content-type"];
    const contentLength = Number(uploadRequest.headers["content-length"]);
    if (!/^multipart\/form-data;\s*boundary=/iu.test(contentType ?? "")) {
      throw inputError("Upload an image file.", 415);
    }
    if (!Number.isSafeInteger(contentLength) || contentLength < 1) {
      throw inputError("The image upload must include its length.", 411);
    }
    if (contentLength > maximumAwimImageBytes + 1024 ** 2 + 16 * 1024) throw inputError("Image exceeds 100 MiB.", 413);
    headers["Content-Type"] = contentType;
    headers["Content-Length"] = String(contentLength);
    payload = uploadRequest;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response;
  let result;
  try {
    response = await fetchImpl(`http://127.0.0.1:5011/v1${path}`, {
      method, headers, body: payload, redirect: "error",
      ...(uploadRequest ? { duplex: "half" } : {}),
      signal: AbortSignal.timeout(uploadRequest || download || /\/transparency-(?:angles|scan|finalize)$|\/metadata-scan$/u.test(path) ? 180_000 : 15_000),
    });
    if (download && response.ok) return response;
    result = await response.json();
  } catch {
    throw inputError("AWIM could not respond. Try again.", 502);
  }
  if (!response.ok) {
    const detail = result?.detail;
    const message = typeof detail === "string" ? detail : Array.isArray(detail)
      ? detail.map((entry) => `${entry.loc?.slice(1).join(".") || "Input"}: ${entry.msg}`).join("; ")
      : "AWIM rejected the request.";
    throw inputError(response.status === 401 ? "AWIM service authentication failed." : message,
      response.status === 401 ? 502 : response.status);
  }
  return result;
}

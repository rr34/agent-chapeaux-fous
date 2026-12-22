import { openAsBlob } from "node:fs";
import { createHash } from "node:crypto";

export const maximumAwimImageBytes = 100 * 1024 ** 2;

const calibrationDetailPath = /^\/calibrations\/[1-9][0-9]*$/u;
const calibrationSavePath = /^\/calibrations\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const calibrationMediaPath = /^\/calibrations\/[1-9][0-9]*\/(image|image-transfer)$/u;
const shootPath = /^\/shoots(?:\/[a-z0-9][a-z0-9-]{0,99})?$/u;
const photoPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos(?:\/[1-9][0-9]*)?$/u;
const reviewPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/(match|photos\/[1-9][0-9]*\/(?:finalize|preview-angles))$/u;
const selectImagePath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/image$/u;
const originalImagePath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/original-image$/u;
const linkedOriginalPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/original-images\/[1-9][0-9]*(\/metadata-scan)?$/u;
const metadataScanPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/metadata-scan$/u;
const originalUploadPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/original-image-upload$/u;
const transparencyPath = /^\/shoots\/[a-z0-9][a-z0-9-]{0,99}\/photos\/[1-9][0-9]*\/(transparency(?:-upload|-angles|-scan|-finalize|-transfer)?)$/u;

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
  const calibrationMedia = calibrationMediaPath.exec(path)?.[1];
  if (method === "GET" && calibrationMedia === "image") return "download-calibration";
  if (method === "POST" && calibrationMedia === "image-transfer") return "transfer-calibration";
  if (method === "GET" && (shootPath.test(path) || path === "/locations" || path === "/calibrations" || calibrationDetailPath.test(path))) return "read";
  if ((method === "POST" && path === "/calibrations/fit") || (method === "PUT" && calibrationSavePath.test(path))) return "calibrate";
  if (method === "PUT" && shootPath.test(path) && path !== "/shoots") return "write";
  if (method === "PATCH" && (shootPath.test(path) && path !== "/shoots"
    || photoPath.test(path) && !path.endsWith("/photos"))) return "write";
  if (method === "POST" && photoPath.test(path) && path.endsWith("/photos")) return "write";
  if (method === "POST" && reviewPath.test(path)) return path.slice(path.lastIndexOf("/") + 1);
  if (method === "PUT" && selectImagePath.test(path)) return "select-image";
  if (method === "DELETE" && selectImagePath.test(path)) return "clear-image";
  if (method === "PUT" && originalImagePath.test(path)) return "select-original";
  if (method === "PUT" && originalUploadPath.test(path)) return "upload-original";
  const transparency = transparencyPath.exec(path)?.[1];
  if (method === "PUT" && transparency === "transparency-upload") return "upload-transparency";
  if (method === "PUT" && transparency === "transparency") return "select-transparency";
  if (method === "GET" && transparency === "transparency") return "download-transparency";
  if (method === "POST" && transparency === "transparency-transfer") return "transfer-transparency";
  if (method === "POST" && ["transparency-angles", "transparency-scan", "transparency-finalize"].includes(transparency)) return "review-transparency";
  const original = linkedOriginalPath.exec(path);
  if (original) {
    if (original[1]) return method === "POST" ? "scan-original" : null;
    if (method === "GET") return "download-original";
    if (method === "DELETE") return "clear-image";
  }
  if (method === "POST" && metadataScanPath.test(path)) return "metadata-scan";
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
      throw inputError("The JPEG upload must include its length.", 411);
    }
    if (contentLength > maximumAwimImageBytes + 1024 ** 2 + 16 * 1024) throw inputError("Image exceeds 100 MiB.", 413);
    headers["Content-Type"] = contentType;
    headers["Content-Length"] = String(contentLength);
    payload = uploadRequest;
  } else if (body !== undefined && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let response;
  let result;
  try {
    response = await fetchImpl(`http://127.0.0.1:5011/v1${path}`, {
      method, headers, body: payload, redirect: "error",
      ...(uploadRequest ? { duplex: "half" } : {}),
      signal: AbortSignal.timeout(uploadRequest || download || payload instanceof FormData ? 180_000 : 15_000),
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

export async function reviewAwimImage({ action, input, ledger, fileStorage, call }) {
  if (!Number.isSafeInteger(input?.fileId) || input.fileId < 1) {
    throw inputError("Choose a stored PNG or JPEG.", 400);
  }
  const file = ledger.file(input.fileId);
  if (!file || file.purged_at_utc) throw inputError("Stored image was not found.", 404);
  const filename = file.original_filename;
  const match = /\.(png|jpe?g)$/iu.exec(filename || "");
  if (file.media_kind !== "image" || !match || /[\\/\u0000-\u001f\u007f]/u.test(filename)) {
    throw inputError("Choose a stored PNG or JPEG.", 415);
  }
  if (action === "metadata-scan" && input.replaceSourceMetadata !== undefined && typeof input.replaceSourceMetadata !== "boolean") {
    throw inputError("Choose whether to replace the saved source metadata.", 400);
  }
  if (action === "select-original" && !/\.jpe?g$/iu.test(filename)) {
    throw inputError("Choose a JPEG for the original photo.", 415);
  }
  if (Number(file.byte_size) > maximumAwimImageBytes) throw inputError("Image exceeds 100 MiB.", 413);
  if (action === "match") return call({ filename });
  if (action === "calibrate" && (!/\.jpe?g$/iu.test(filename) || !input.measurements || typeof input.measurements !== "object")) {
    throw inputError("Choose a JPG and mark the calibration grid.", 422);
  }
  if (input.calibrationId != null && (!Number.isSafeInteger(input.calibrationId) || input.calibrationId < 1)) {
    throw inputError("Choose a valid camera calibration.", 400);
  }

  if (input.cameraCaptureUtc != null && (typeof input.cameraCaptureUtc !== "string"
    || !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(input.cameraCaptureUtc)
    || !Number.isFinite(Date.parse(input.cameraCaptureUtc)))) {
    throw inputError("Enter a camera capture time with a UTC offset.", 400);
  }
  return fileStorage.withFile(file, async (localFilename) => {
    const form = new FormData();
    const image = await openAsBlob(localFilename, { type: match[1].toLowerCase() === "png" ? "image/png" : "image/jpeg" });
    if (image.size > maximumAwimImageBytes) throw inputError("Image exceeds 100 MiB.", 413);
    if (!image.size) throw inputError("Stored image is empty.", 422);
    form.set("image", image, filename);
    form.set("file_id", String(input.fileId));
    if (action === "transfer-transparency") form.set("transfer", "true");
    if (action === "calibrate") {
      form.set("measurements", JSON.stringify(input.measurements));
    }
    if (action === "metadata-scan") {
      form.set("replace_source_metadata", String(input.replaceSourceMetadata === true));
    }
    if (input.calibrationId) form.set("calibration_id", String(input.calibrationId));
    if (input.confirmMatch === true) form.set("confirm_match", "true");
    if (input.cameraCaptureUtc) form.set("camera_capture_utc", input.cameraCaptureUtc);
    return call(form);
  });
}

async function sha256FromStream(stream) {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

export async function transferAwimMedia({ action, fileId, ledger, fileStorage, getReceipt, attach, acknowledge, markPurged }) {
  let receipt;
  let sourceDigest;
  try {
    receipt = await getReceipt();
  } catch (error) {
    if (error.statusCode !== 404) throw error;
    await reviewAwimImage({
      action, input: { fileId }, ledger, fileStorage,
      call: async (form) => {
        sourceDigest = await sha256FromStream(form.get("image").stream());
        return attach(form);
      },
    });
    receipt = await getReceipt();
  }
  if (receipt.fileId !== fileId || !/^[0-9a-f]{64}$/u.test(receipt.sha256 ?? "")) {
    throw inputError("AWIM could not verify the transferred file.", 409);
  }
  if (!receipt.canRemove) return { photo: await acknowledge(), removed: false };
  const file = ledger.file(fileId);
  if (!file || file.media_kind !== "image" || file.storage_provider !== "r2" || file.storage_bucket !== fileStorage.r2?.bucket
    || Number(file.byte_size) !== receipt.byteSize) {
    throw inputError("The Agent file could not be verified for removal.", 409);
  }
  sourceDigest ??= file.sha256;
  if (!sourceDigest && await fileStorage.r2.stat(file.storage_path)) {
    sourceDigest = await sha256FromStream(await fileStorage.r2.open(file.storage_path));
  }
  if (sourceDigest && sourceDigest !== receipt.sha256) {
    throw inputError("The Agent file and the verified AWIM image have different contents.", 409);
  }
  await fileStorage.r2.remove(file.storage_path);
  if (await fileStorage.r2.stat(file.storage_path)) throw inputError("The Agent copy could not be confirmed removed.", 503);
  markPurged(file);
  return { photo: await acknowledge(), removed: true };
}

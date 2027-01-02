import { clockMessageGapMs, clockPublishingSettings, clockTextLayoutLimits, defaultClockSocial } from "../video/src/session-remotion/clock-social.mjs";
import { createHash } from "node:crypto";
import { callClockAdmin } from "./clock-admin.mjs";
import { clockExtraOutputs, clockSceneTiming, clockVideo, defaultClockEdit, maxClockDurationSeconds, minimumPartFrames } from "../video/src/session-remotion/clock-scene.mjs";

export const clockGroupName = "Clock Scenes";
export const clockSceneTemplate = "clock-scene-v1";
export const clockSceneTask = "session.render-clock-scene";

const sceneError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

export async function readClockScene(sceneId, token) {
  if (!Number.isSafeInteger(sceneId) || sceneId < 1 || sceneId > 2_147_483_647) throw sceneError("Choose a Clock Scene export.");
  const result = await callClockAdmin({ path: `/scenes/${sceneId}`, method: "GET", token });
  if (result.status !== 200) throw sceneError(result.body.error ?? "Could not open the Clock Scene.", result.status);
  const source = result.body;
  const { composition, photo, sky, clockStrings } = source.scene ?? {};
  if (Number(source.sceneId) !== sceneId || ![1, 2].includes(source.schemaVersion)
    || !Object.entries(clockVideo).every(([key, value]) => composition?.[key] === value)
    || !Number.isFinite(Date.parse(source.industrialMomentUtc ?? source.centerAtUtc))
    || !photo || !Number.isInteger(photo.width) || photo.width < 4 || !Number.isInteger(photo.height) || photo.height < 5
    || typeof photo.imageUrl !== "string" || !/^https:\/\//u.test(photo.imageUrl)
    || !sky || !Number.isFinite(sky.durationSeconds) || sky.durationSeconds <= 0
    || typeof sky.svg !== "string" || (!Array.isArray(sky.moments) || sky.moments.length < 2)
    || typeof clockStrings?.css !== "string" || !Array.isArray(clockStrings.sunEvents)) {
    throw sceneError("Time V3 returned an unsupported Clock Scene export.", 502);
  }
  return { ...source, sceneId, industrialMomentUtc: source.industrialMomentUtc ?? source.centerAtUtc };
}

export function validateClockEdit(source, edit = defaultClockEdit(source.scene)) {
  const { crop, first, cardSeconds, skySpeed, fullFrame = false, social } = edit ?? {};
  if (typeof fullFrame !== "boolean") throw sceneError("Choose cropped or full-frame export.");
  const { photo, clockStrings } = source.scene;
  if (!crop || !["x", "y", "width", "height"].every((key) => Number.isSafeInteger(crop[key]))
    || crop.x < 0 || crop.y < 0 || crop.width < 4 || crop.height < 5
    || crop.width * 5 !== crop.height * 4 || crop.x + crop.width > photo.width || crop.y + crop.height > photo.height) {
    throw sceneError("Choose a 4:5 crop within the original image.");
  }
  if (!["card", "sky"].includes(first) || !Number.isFinite(cardSeconds) || cardSeconds <= 0
    || !Number.isFinite(skySpeed) || skySpeed <= 0) throw sceneError("Choose the first part, card duration, and sky playback speed.");
  const settings = { first, cardSeconds, skySpeed, ...(fullFrame && { fullFrame }), ...(social !== undefined && { social }), crop: { x: crop.x, y: crop.y, width: crop.width, height: crop.height } };
  const { cardFrames, skyFrames, totalFrames } = clockSceneTiming(source.scene, settings);
  if (skyFrames < minimumPartFrames || totalFrames > clockVideo.fps * maxClockDurationSeconds
    || (!fullFrame && !social && (cardFrames < minimumPartFrames || cardFrames > clockVideo.fps * 120))) {
    throw sceneError("Each part needs at least 10 frames. The card can run up to 120 seconds and the video up to eight minutes.");
  }
  if (social != null) {
    // Full-frame renders ignore the saved social edit. Its message timing can be adjusted on return to cropped mode.
    settings.social = validateClockSocial(social, Math.round((fullFrame ? maxClockDurationSeconds : totalFrames / clockVideo.fps) * 1000));
  }
  if (fullFrame || social) return settings;
  const start = Date.parse(source.industrialMomentUtc);
  const end = start + Math.floor((cardFrames - 1) / clockVideo.fps) * 1000;
  if (Date.parse(clockStrings.sunEvents[0]?.atUtc) > start || !(Date.parse(clockStrings.sunEvents.at(-1)?.atUtc) > end)) {
    throw sceneError("The saved Sun events do not cover this card duration.");
  }
  return settings;
}

function validateClockSocial(input, durationMs) {
  const { audioFileId, startMs, messages, pulses, pulse, pulseColor, reveal, musicAnchor, textLayout } = input ?? {};
  const whole = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  if ((audioFileId !== null && !whole(audioFileId, 1, Number.MAX_SAFE_INTEGER)) || !whole(startMs, 0, 86_400_000)
    || !whole(pulse, 0, 100) || !["natural", "violet"].includes(pulseColor)
    || !Array.isArray(pulses)
    || pulses.some((ms, index) => !whole(ms, 0, durationMs - 1) || (index > 0 && ms <= pulses[index - 1]))) {
    throw sceneError("Choose a valid music excerpt and sky pulse.");
  }
  if (!Array.isArray(messages) || messages.length < 2 || messages.length > 4 || messages[0]?.atMs !== 0
    || messages.some((message, index) => typeof message?.text !== "string" || !message.text.trim() || message.text.length > 200
      || !whole(message.atMs, 0, durationMs - clockMessageGapMs)
      || (index > 0 && message.atMs - messages[index - 1].atMs < clockMessageGapMs))) {
    throw sceneError("Use two to four messages of up to 200 characters, at least 150 ms apart.");
  }
  if (reveal !== null && (!whole(reveal?.startMs, 0, durationMs - 1)
    || !whole(reveal.endMs, reveal.startMs + 1, durationMs) || !whole(reveal.amount, 0, 100))) {
    throw sceneError("Set the foreground reveal inside the video.");
  }
  if (musicAnchor !== undefined && (audioFileId == null || typeof musicAnchor?.markId !== "string" || !musicAnchor.markId
    || musicAnchor.markId.length > 100 || (!["start", "end"].includes(musicAnchor.target)
      && !whole(musicAnchor.target, 1, messages.length - 1)))) {
    throw sceneError("Choose a music anchor and where it lands in the cut.");
  }
  const { minFontSize, maxFontSize, minPosition, maxPosition } = clockTextLayoutLimits;
  if (textLayout !== undefined && (!whole(textLayout?.fontSize, minFontSize, maxFontSize)
    || !whole(textLayout.position, minPosition, maxPosition) || !["top", "bottom"].includes(textLayout.align))) {
    throw sceneError("Choose a valid font size, vertical position, and text alignment.");
  }
  return { audioFileId, startMs, messages: messages.map(({ atMs, text }) => ({ atMs, text: text.trim() })),
    ...(musicAnchor && { musicAnchor: { markId: musicAnchor.markId, target: musicAnchor.target } }),
    ...(textLayout && { textLayout: { fontSize: textLayout.fontSize, position: textLayout.position, align: textLayout.align } }),
    pulses: [...pulses], pulse, pulseColor, reveal: reveal && { startMs: reveal.startMs, endMs: reveal.endMs, amount: reveal.amount } };
}

export function listClockAudio(database, bucket) {
  const rows = database.prepare(`
    SELECT content.content_id, content.title, file.file_id, file.duration_ms
    FROM content_items AS content JOIN content_groups AS content_group USING (content_group_id)
    JOIN files AS file ON (file.file_id = content.primary_file_id OR EXISTS (
      SELECT 1 FROM content_files_join AS link WHERE link.content_id = content.content_id
        AND link.file_id = file.file_id AND link.file_role = 'source_audio'
    ))
    WHERE content.medium = 'audio' AND content_group.archived_at_utc IS NULL
      AND file.purged_at_utc IS NULL AND file.media_kind = 'audio'
      AND file.storage_provider = 'r2' AND file.storage_bucket = ?
    ORDER BY content.title, content.content_id LIMIT 1000
  `).all(bucket);
  const sources = new Map();
  for (const row of rows) {
    const fileId = Number(row.file_id);
    if (!sources.has(fileId)) sources.set(fileId, { contentId: Number(row.content_id), title: row.title,
      fileId, durationMs: row.duration_ms == null ? null : Number(row.duration_ms) });
  }
  return [...sources.values()];
}

export function clockAudioSource(database, bucket, fileId, startMs, durationMs) {
  const file = database.prepare(`
    SELECT file.storage_path, file.duration_ms
    FROM files AS file JOIN content_items AS content ON (content.primary_file_id = file.file_id OR EXISTS (
      SELECT 1 FROM content_files_join AS link WHERE link.content_id = content.content_id
        AND link.file_id = file.file_id AND link.file_role = 'source_audio'
    ))
    JOIN content_groups AS content_group USING (content_group_id)
    WHERE file.file_id = ? AND content.medium = 'audio' AND content_group.archived_at_utc IS NULL
      AND file.purged_at_utc IS NULL AND file.media_kind = 'audio'
      AND file.storage_provider = 'r2' AND file.storage_bucket = ? LIMIT 1
  `).get(fileId, bucket);
  if (!file) throw sceneError("Choose an available Library audio recording.", 404);
  if (file.duration_ms != null && startMs + durationMs > Number(file.duration_ms)) throw sceneError("The music excerpt extends past the end of the recording.");
  return file;
}

export function createClockAudio(organizer, ledger, bucket, { fileId, durationMs } = {}) {
  if (!Number.isSafeInteger(fileId) || fileId < 1 || !Number.isSafeInteger(durationMs)
    || durationMs < 1 || durationMs > 86_400_000) throw sceneError("Choose an uploaded audio recording and its duration.");
  const file = ledger.file(fileId);
  if (!file || file.purged_at_utc || file.storage_bucket !== bucket || file.media_kind !== "audio") {
    throw sceneError("Upload a source audio recording first.", 404);
  }
  const group = clockLibraryGroup(organizer, "Source Audio", false);
  const title = file.title || file.original_filename?.replace(/\.[^.]+$/u, "") || "Source audio";
  return organizer.createContent({ groupId: group.id, medium: "audio", title, contentHost: "none" },
    { sourceAudio: { fileId, durationMs, bucket } });
}

export function validateClockPublishingEdit(source, edit) {
  return validateClockEdit(source, clockPublishingSettings(source, edit));
}

export function validateClockOutputs(outputs = []) {
  if (!Array.isArray(outputs) || outputs.length > Object.keys(clockExtraOutputs).length
    || new Set(outputs).size !== outputs.length || outputs.some((name) => typeof name !== "string" || !Object.hasOwn(clockExtraOutputs, name))) {
    throw sceneError("Choose valid Clock Scene export options.");
  }
  return Object.keys(clockExtraOutputs).filter((name) => outputs.includes(name));
}

export function clockEditRow(database, id, lock = false) {
  const row = database.prepare(`
    SELECT content_id, sequence, title, clock_scene_edit_json FROM content_items
    WHERE content_id = ? AND clock_scene_edit_json IS NOT NULL ${lock ? "FOR UPDATE" : ""}
  `).get(id);
  if (!row) throw sceneError("Clock Scene sequence not found.", 404);
  return { id: Number(row.content_id), sequence: Number(row.sequence), title: row.title, ...JSON.parse(row.clock_scene_edit_json) };
}

export async function stageClockScene({ r2, source, edit, prefix, expiresInSeconds }) {
  // Time V3 resolves the content-addressed photo at export time. Never accept a URL from the edit.
  const url = new URL(source.scene.photo.imageUrl);
  const identity = /\/images\/original\/clock\/([1-9][0-9]*)\/([a-f0-9]{64})\.png$/u.exec(url.pathname);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    || !identity || Number(identity[1]) !== Number(source.photoId)) {
    throw sceneError("The Clock Scene photo URL is invalid.", 502);
  }
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  const limit = 100_000_000;
  if (!response.ok || !response.body || response.headers.get("Content-Type")?.split(";")[0] !== "image/png"
    || Number(response.headers.get("Content-Length")) > limit) throw sceneError("Could not read the exported clock photo.", 502);
  const chunks = [];
  let length = 0;
  const hash = createHash("sha256");
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw sceneError("The clock photo exceeds the staging limit.", 502);
    hash.update(chunk);
    chunks.push(chunk);
  }
  if (hash.digest("hex") !== identity[2]) throw sceneError("The exported clock photo did not match its saved content address.", 502);
  const png = Buffer.concat(chunks);
  if (png.length < 24 || png.subarray(0, 16).toString("hex") !== "89504e470d0a1a0a0000000d49484452") {
    throw sceneError("The saved clock photo is not a valid PNG.", 502);
  }
  const photoSize = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  if (!photoSize.width || !photoSize.height) throw sceneError("The saved clock photo has invalid dimensions.", 502);
  const assets = [
    ["clock.png", "image/png", png],
    ["clock.json", "application/json", Buffer.from(JSON.stringify({ source, edit, photoSize }))],
  ];
  const staged = await Promise.allSettled(assets.map(async ([file, contentType, bytes]) => {
    const key = `${prefix}/${file}`;
    const signed = await r2.signUpload(key, { contentType, expiresInSeconds });
    const uploaded = await fetch(signed.url, {
      method: "PUT", headers: signed.headers, body: bytes, redirect: "error", signal: AbortSignal.timeout(120_000),
    });
    if (!uploaded.ok) throw sceneError("Could not stage the Clock Scene for RunPod.", 502);
    return { file, bytes: bytes.length, url: await r2.signDownload(key, { expiresInSeconds }) };
  }));
  const failed = staged.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return { assets: staged.map((result) => result.value), photoSize };
}

function clockLibraryGroup(organizer, name, usesSequence) {
  const find = () => organizer.listContentGroups().find((group) => group.name === name);
  const existing = find();
  if (existing) return existing;
  try { return organizer.createContentGroup({ name, usesSequence }); }
  catch (error) {
    const concurrent = find();
    if (!concurrent) throw error;
    return concurrent;
  }
}

export function createClockEdit(organizer, source) {
  const base = defaultClockEdit(source.scene);
  const social = defaultClockSocial(source, base);
  const settings = validateClockEdit(source, { ...base, social });
  const group = clockLibraryGroup(organizer, clockGroupName, true);
  return organizer.createContent({
    groupId: group.id, medium: "video", title: source.scene.clockStrings.location, contentHost: "none",
  }, { clockEdit: { sceneId: source.sceneId, revision: 1, settings } });
}

export function saveClockEdit(database, id, source, body, bucket) {
  const revision = body?.revision;
  if (!Number.isSafeInteger(revision) || revision < 1 || !body.settings) throw sceneError("Open the saved sequence before editing.");
  const settings = validateClockPublishingEdit(source, body.settings);
  if (!settings.fullFrame && settings.social?.audioFileId != null) {
    const { totalFrames } = clockSceneTiming(source.scene, settings);
    clockAudioSource(database, bucket, settings.social.audioFileId, settings.social.startMs, Math.round(totalFrames * 1000 / clockVideo.fps));
  }
  const next = { sceneId: source.sceneId, revision: revision + 1, settings };
  const update = database.prepare(`
    UPDATE content_items SET clock_scene_edit_json = ?, updated_at_utc = ?
    WHERE content_id = ? AND CAST(JSON_VALUE(clock_scene_edit_json, '$.revision') AS UNSIGNED) = ?
  `).run(JSON.stringify(next), new Date().toISOString(), id, revision);
  if (update.changes !== 1) throw sceneError("This sequence changed. Reopen it before saving.", 409);
  return clockEditRow(database, id);
}

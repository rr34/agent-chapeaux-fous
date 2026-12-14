// Video roles and manually entered clock offsets are local to the Library item.
export function directorVideoSettings(plan) {
  const settings = plan?.videoSources;
  const roles = Object.fromEntries(Object.entries(settings?.roles ?? {}).filter(([file, role]) =>
    Number.isSafeInteger(Number(file)) && Number(file) > 0 && ["recording", "face", "screen"].includes(role)));
  const offsets = Array.isArray(settings?.offsets) ? settings.offsets.filter((entry) =>
    [entry?.fileId, entry?.recordingFileId].every((id) => Number.isSafeInteger(id) && id > 0)
    && Number.isSafeInteger(entry.offsetMs) && Math.abs(entry.offsetMs) <= 86_400_000) : [];
  return { roles, offsets };
}

export function directorMediaClocks(database, contentId, recordingId, plan) {
  const { roles, offsets } = directorVideoSettings(plan);
  const screenFiles = new Set(Object.entries(roles).filter(([, role]) => role === "screen").map(([id]) => Number(id)));
  const audioOrigins = new Map();
  const edges = new Map();
  function link(fileId, clockId, offsetMs) {
    if (!Number.isSafeInteger(offsetMs) || fileId === clockId) return;
    if (!edges.has(clockId)) edges.set(clockId, new Map());
    if (!edges.has(fileId)) edges.set(fileId, new Map());
    edges.get(clockId).set(fileId, offsetMs);
    edges.get(fileId).set(clockId, -offsetMs);
  }
  for (const job of database.prepare(`
    SELECT template, output_file_id, input_json FROM video_jobs WHERE content_id = ? AND status = 'complete'
      AND template IN ('director-extraction-v1', 'director-audio-analysis-v1') ORDER BY video_job_id
  `).all(contentId)) {
    const { sourceFileId, screenFileId, audioFileId, timing } = JSON.parse(job.input_json);
    if (screenFileId != null) screenFiles.add(screenFileId);
    if (job.template === "director-extraction-v1" && job.output_file_id != null) {
      link(Number(job.output_file_id), sourceFileId, timing?.videoStartMs);
    }
    if (screenFileId != null) link(screenFileId, sourceFileId, timing?.videoStartMs);
    if (audioFileId != null) {
      audioOrigins.set(audioFileId, sourceFileId);
      link(audioFileId, sourceFileId, timing?.audioStartMs);
    }
  }
  for (const [fileId, role] of Object.entries(roles)) {
    if (role !== "screen") screenFiles.delete(Number(fileId));
  }
  for (const { fileId, recordingFileId, offsetMs } of offsets) link(fileId, recordingFileId, offsetMs);
  const sourceOffsets = new Map();
  if (recordingId != null) {
    sourceOffsets.set(recordingId, 0);
    for (const [clockId, clockOffsetMs] of sourceOffsets) {
      for (const [fileId, offsetMs] of edges.get(clockId) ?? []) {
        if (!sourceOffsets.has(fileId)) sourceOffsets.set(fileId, clockOffsetMs + offsetMs);
      }
    }
  }
  return { screenFiles, sourceOffsets, audioOrigins,
    uploadedVideos: new Set(Object.entries(roles).filter(([, role]) => role !== "recording").map(([fileId]) => Number(fileId))) };
}

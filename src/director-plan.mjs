const clipIdPattern = /^[a-z0-9_-]{1,80}$/iu;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export function directorSourceMatches(left, right) {
  return left.fileId === right.fileId && left.startMs === right.startMs && left.endMs === right.endMs;
}

export function validateDirectorPlan(plan, { child = false } = {}) {
  function validate(entry, isChild) {
    if (!isObject(entry) || entry.version !== 1) throw invalid("Director plan version must be 1.");
    const source = entry.source;
    if (!isObject(source) || !Number.isSafeInteger(source.fileId) || source.fileId < 1
      || !Number.isSafeInteger(source.startMs) || !Number.isSafeInteger(source.endMs)
      || source.startMs < 0 || source.endMs <= source.startMs) {
      throw invalid("Choose a source file and a valid elapsed playback range.");
    }
    if (isChild && (typeof entry.id !== "string" || !clipIdPattern.test(entry.id)
      || typeof entry.title !== "string" || !entry.title.trim() || entry.title.length > 200)) {
      throw invalid("Each clip needs a stable ID and title.");
    }
    const clips = entry.clips === undefined ? [] : entry.clips;
    if (!Array.isArray(clips) || (isChild && clips.length) || clips.length > 100) {
      throw invalid("Only original videos can hold clip drafts.");
    }
    const ids = new Set();
    for (const clip of clips) {
      validate(clip, true);
      if (ids.has(clip.id)) throw invalid("Clip IDs must be unique within a Director plan.");
      ids.add(clip.id);
      if (clip.source.fileId !== source.fileId || clip.source.startMs < source.startMs || clip.source.endMs > source.endMs) {
        throw invalid("Clip ranges must stay within the original plan’s source range.");
      }
    }
  }

  validate(plan, child);
  const text = JSON.stringify(plan);
  if (Buffer.byteLength(text) > 250_000) throw invalid("Director plan exceeds the saved size limit.");
  return text;
}

const clipIdPattern = /^[a-z0-9_-]{1,80}$/iu;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export function directorSourceMatches(left, right) {
  return left.fileId === right.fileId && left.startMs === right.startMs && left.endMs === right.endMs;
}

export function validateClipOrigin(input) {
  const { fileId, ranges } = input ?? {};
  if (!Number.isSafeInteger(fileId) || fileId < 1 || !Array.isArray(ranges) || ranges.length < 1 || ranges.length > 2) {
    throw invalid("Choose a recording and one or two playback ranges.");
  }
  const validated = ranges.map((range, index) => {
    const { startMs, endMs } = range ?? {};
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs) {
      throw invalid("Each clip range needs a valid In and Out point.");
    }
    if (index > 0 && startMs < ranges[index - 1].endMs) {
      throw invalid("The payoff must start at or after the end of the hook.");
    }
    return { startMs, endMs };
  });
  return { fileId, ranges: validated };
}

export function automaticTapAlignment(patterns, matches) {
  if (!patterns?.marked) return null;
  const reliable = (values = []) => {
    const [best, next] = [...values].sort((left, right) => right.score - left.score);
    return best && best.score >= 0.75 && (!next || best.score - next.score >= 0.12)
      ? { keyboardUs: best.keyboardUs, sourceUs: best.sourceUs } : null;
  };
  const first = reliable(matches?.first);
  const last = reliable(matches?.last);
  if (first && last) return first.keyboardUs < last.keyboardUs && first.sourceUs < last.sourceUs ? { first, last } : null;
  const point = first ?? last;
  return point ? { first: point } : null;
}

export function validateDirectorStudio(input) {
  if (!isObject(input) || !["portrait", "landscape"].includes(input.orientation)) {
    throw invalid("Choose an output orientation.");
  }
  const { orientation, trackIds, outputFileIds, keyboard } = input;
  const validIds = (ids) => Array.isArray(ids) && ids.length <= 200 && new Set(ids).size === ids.length
    && ids.every((id) => Number.isSafeInteger(id) && id > 0);
  if (!validIds(trackIds)) throw invalid("Choose valid metadata tracks.");
  if (outputFileIds !== undefined && !validIds(outputFileIds)) throw invalid("Choose valid audio and video files.");
  const studio = { orientation, trackIds, ...(outputFileIds !== undefined && { outputFileIds }) };
  for (const [key, maximum] of [["opening", 300], ["credits", 1200], ["hook", 200]]) {
    if (typeof input[key] !== "string" || input[key].length > maximum) throw invalid(`Invalid ${key} text.`);
    studio[key] = input[key];
  }
  if (keyboard != null) {
    const { trackId, trackRevision, recordingFileId, first, last, intermediate = [] } = keyboard;
    const ordered = (point, previous) => Number.isSafeInteger(point?.keyboardUs) && Number.isSafeInteger(point?.sourceUs)
      && point.keyboardUs > previous.keyboardUs && point.sourceUs > previous.sourceUs;
    const points = Array.isArray(intermediate) && intermediate.length <= 32 && (last !== undefined || !intermediate.length)
      ? [first, ...intermediate, ...(last === undefined ? [] : [last])] : [];
    if (![trackId, recordingFileId].every((id) => Number.isSafeInteger(id) && id > 0)
      || !points.length || !points.every((point, index) => ordered(point, points[index - 1] ?? { keyboardUs: -1, sourceUs: -1 }))) {
      throw invalid("Enter at least one sync point and keep all points in chronological order for both clocks.");
    }
    if (trackRevision != null && (!Number.isSafeInteger(trackRevision) || trackRevision < 1)) throw invalid("Invalid keyboard revision.");
    const copy = ({ keyboardUs, sourceUs }) => ({ keyboardUs, sourceUs });
    studio.keyboard = { trackId, recordingFileId, ...(trackRevision != null && { trackRevision }), first: copy(first),
      ...(last && { last: copy(last) }), ...(intermediate.length && { intermediate: intermediate.map(copy) }) };
  }
  if (input.cleanup != null) {
    const { recordingFileId, durationUs, transcripts } = input.cleanup;
    if (![recordingFileId, durationUs].every((value) => Number.isSafeInteger(value) && value > 0)
      || durationUs > 86_400_000_000 || !Array.isArray(transcripts) || transcripts.length > 30
      || new Set(transcripts.map((track) => track?.trackId)).size !== transcripts.length) {
      throw invalid("Choose the recording and valid transcript tracks.");
    }
    studio.cleanup = { version: 1, recordingFileId, durationUs, transcripts: transcripts.map((track) => {
      if (![track?.trackId, track?.revision].every((value) => Number.isSafeInteger(value) && value > 0)
        || !Array.isArray(track.placements) || track.placements.length > 300) throw invalid("Invalid transcript placement.");
      let lastLine = 0;
      let lastTime = 0;
      const placements = track.placements.map((entry) => {
        const { line, endLine, sourceUs, reviewed, evidence } = entry ?? {};
        if (!Number.isSafeInteger(line) || !Number.isSafeInteger(endLine) || line <= lastLine || endLine < line
          || (sourceUs !== null && (!Number.isSafeInteger(sourceUs) || sourceUs < lastTime || sourceUs > durationUs))
          || typeof reviewed !== "boolean" || (reviewed && sourceUs === null)) {
          throw invalid("Transcript placements must follow source order and stay within the recording.");
        }
        lastLine = endLine;
        if (sourceUs !== null) lastTime = sourceUs;
        if (evidence != null && (!Number.isSafeInteger(evidence.trackId) || evidence.trackId <= 0
          || (evidence.trackRevision != null && (!Number.isSafeInteger(evidence.trackRevision) || evidence.trackRevision < 1))
          || !Number.isSafeInteger(evidence.sourceUs) || evidence.sourceUs < 0 || evidence.sourceUs > durationUs
          || !["speech", "command", "submit", "typing", "history", "screen"].includes(evidence.kind)
          || (evidence.kind === "screen" && !Number.isSafeInteger(evidence.screenOffsetMs))
          || !["matched", "inferred"].includes(evidence.method) || evidence.sourceUs !== sourceUs)) {
          throw invalid("Invalid transcript placement evidence.");
        }
        return { line, endLine, sourceUs, reviewed, evidence: evidence == null ? null : {
          trackId: evidence.trackId, trackRevision: evidence.trackRevision, sourceUs: evidence.sourceUs, kind: evidence.kind, method: evidence.method,
          ...(evidence.kind === "screen" && { screenOffsetMs: evidence.screenOffsetMs }),
        } };
      });
      return { trackId: track.trackId, revision: track.revision, placements };
    }) };
  }
  return studio;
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
    for (const [label, clips] of [["clips", entry.clips === undefined ? [] : entry.clips], ["short suggestions", entry.suggestions === undefined ? [] : entry.suggestions]]) {
      if (!Array.isArray(clips) || (isChild && clips.length) || clips.length > 100) {
        throw invalid(`Only original videos can hold ${label}.`);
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
    if (entry.markerPhrases != null && (isChild || !isObject(entry.markerPhrases)
      || !["startPhrase", "endPhrase", "hindsightPhrase"].every((name) =>
        typeof entry.markerPhrases[name] === "string" && entry.markerPhrases[name].length <= 120))) {
      throw invalid("Invalid spoken marker phrases.");
    }
  }

  validate(plan, child);
  const text = JSON.stringify(plan);
  if (Buffer.byteLength(text) > 250_000) throw invalid("Director plan exceeds the saved size limit.");
  return text;
}


export function removeDirectorTrackReferences(plan, trackId) {
  const studio = plan?.studio;
  if (!studio) return false;
  let changed = false;
  if (studio.trackIds?.includes(trackId)) {
    studio.trackIds = studio.trackIds.filter((id) => id !== trackId);
    changed = true;
  }
  if (studio.keyboard?.trackId === trackId) {
    delete studio.keyboard;
    changed = true;
  }
  const transcripts = studio.cleanup?.transcripts;
  if (!Array.isArray(transcripts)) return changed;
  if (transcripts.some((track) => track.trackId === trackId)) {
    studio.cleanup.transcripts = transcripts.filter((track) => track.trackId !== trackId);
    changed = true;
  }
  for (const track of studio.cleanup.transcripts) {
    for (const placement of track.placements) {
      if (placement.evidence?.trackId !== trackId) continue;
      placement.evidence = null;
      if (!placement.reviewed) placement.sourceUs = null;
      changed = true;
    }
  }
  return changed;
}

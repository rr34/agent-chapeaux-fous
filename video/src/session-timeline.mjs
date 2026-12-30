export const exportResolutions = [1080, 720, 420];

export function normalizeExportResolution(resolution = 1080) {
  if (!exportResolutions.includes(resolution)) throw new Error("Choose a 1080p, 720p, or 420p render.");
  return resolution;
}

export function sessionDimensions(orientation, resolution = 1080) {
  const longEdge = resolution * 3 / 2;
  return orientation === "landscape" ? { width: longEdge, height: resolution } : { width: resolution, height: longEdge };
}

export function keyboardClockMapping(first, last) {
  const values = [first?.keyboardMs, first?.sourceMs, last?.keyboardMs, last?.sourceMs];
  if (!values.every(Number.isFinite) || last.keyboardMs <= first.keyboardMs
    || first.sourceMs < 0 || last.sourceMs <= first.sourceMs) {
    throw new Error("Provide two chronological keyboard and recording sync anchors.");
  }
  const rate = (last.sourceMs - first.sourceMs) / (last.keyboardMs - first.keyboardMs);
  return (keyboardMs) => first.sourceMs + (keyboardMs - first.keyboardMs) * rate;
}

export function lastCueAt(cues, timeMs) {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cues[middle].startMs <= timeMs) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export function sessionFrames(input, fps = 30) {
  const frame = (ms) => Math.round(ms * fps / 1000);
  const start = Math.floor(input.startMs * fps / 1000);
  return {
    start,
    body: Math.max(1, Math.ceil(input.endMs * fps / 1000) - start),
    opening: frame(input.openingMs),
    credits: frame(input.creditsMs),
  };
}

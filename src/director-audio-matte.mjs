const frequencyBands = ["0-80", "80-160", "160-320", "320-640", "640-1280", "1280-2560", "2560-5120", "5120-8000"];
const pitchNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const harmonyEndToleranceMs = 64;

export function harmonyCoversMatte(analysisStartMs, analysisEndMs, startMs, endMs, sourceEndMs) {
  if (analysisStartMs > startMs || analysisEndMs <= startMs) return false;
  if (analysisEndMs >= endMs) return true;
  // A full-recording analysis may have used a slightly shorter duration probe.
  return analysisStartMs === 0 && endMs === sourceEndMs && endMs - analysisEndMs <= harmonyEndToleranceMs;
}

export const pianoMatteNotes = Array.from({ length: 88 }, (_, index) => {
  const midi = 21 + index;
  return { midi, label: `${pitchNames[midi % 12]}${Math.floor(midi / 12) - 1}` };
});
export const matteMetrics = {
  volume: { label: "Volume", tool: "ffmpeg", columns: ["rmsDbfs"] },
  bass: { label: "Bass · 0–160 Hz", tool: "scipy", columns: ["0-80HzDb", "80-160HzDb"] },
  midrange: { label: "Midrange · 160–1,280 Hz", tool: "scipy", columns: ["160-320HzDb", "320-640HzDb", "640-1280HzDb"] },
  treble: { label: "Treble · 1,280–8,000 Hz", tool: "scipy", columns: ["1280-2560HzDb", "2560-5120HzDb", "5120-8000HzDb"] },
  onset: { label: "Onset strength", tool: "librosa", columns: ["onsetStrength"] },
  peak: { label: "Peak level · FFmpeg", tool: "ffmpeg", columns: ["peakDbfs"] },
  "scipy-rms": { label: "Average level · SciPy", tool: "scipy", columns: ["rmsDbfs"] },
  "scipy-peak": { label: "Peak level · SciPy", tool: "scipy", columns: ["peakDbfs"] },
  pitch: { label: "Estimated pitch", tool: "librosa", columns: ["pitchHz"], range: [60, 520] },
  voicing: { label: "Voicing probability", tool: "librosa", columns: ["voicingProbability"], range: [0, 1] },
  ...Object.fromEntries(["scipy", "analyserNode"].flatMap((tool) => frequencyBands.map((band) => [
    `${tool}-${band}`, { label: `${band.replace("-", "–")} Hz · ${tool === "scipy" ? "SciPy" : "AnalyserNode"}`, tool, columns: [`${band}HzDb`] },
  ]))),
  "harmony-rms": { label: "Average level · Harmony", tool: "harmony", columns: ["rmsDbfs"] },
  ...Object.fromEntries(pitchNames.map((note, index) => {
    const key = `chroma-${index}`;
    return [key, { label: `${note} · Pitch class`, tool: "harmony", columns: [key], range: [0, 1] }];
  })),
  ...Object.fromEntries(pianoMatteNotes.map(({ midi, label }) => {
    const key = `note-${midi}`;
    return [key, { label: `${label} · Piano band`, tool: "harmony", columns: [key] }];
  })),
};

export const mattePatterns = {
  whole: { label: "Whole screen", controls: ["opacity"] },
  gradient: { label: "Vertical gradient", controls: ["height", "softness", "opacity"] },
  ripple: { label: "Radial ripple", controls: ["size", "speed", "opacity"] },
  flame: { label: "Flame · Body and Core", controls: ["height", "width", "speed", "core", "opacity"] },
  stripes: { label: "Piano key stripes", controls: [] },
};
export const matteControls = {
  opacity: "Brightness", height: "Height", softness: "Softness", size: "Size", speed: "Speed", width: "Width", core: "Core width",
};
export const matteResponses = {
  instant: { label: "Instant", attack: 0, release: 0 },
  smooth: { label: "Smoothed", attack: 25, release: 180 },
  pulse: { label: "Fast pulse · Long fade", attack: 0, release: 380 },
  slow: { label: "Slow swell", attack: 220, release: 650 },
};
export const maxMatteMappings = 6;
export const stripeResponses = {
  ...matteResponses,
  average250: { label: "Average · 0.25 s", windowMs: 250 },
  average500: { label: "Average · 0.5 s", windowMs: 500 },
  average1000: { label: "Average · 1 s", windowMs: 1000 },
};

export function matteStripeLabels({ source, lowMidi, highMidi }) {
  return source === "pitch-class" ? pitchNames : pianoMatteNotes.slice(lowMidi - 21, highMidi - 20).map(({ label }) => label);
}

export function matteStripeLevels(rows, hopMs, { source, response, blackDb, whiteDb }) {
  const width = rows[0]?.length ?? 0;
  const levels = new Uint8Array(rows.length * width);
  const { attack, release, windowMs } = stripeResponses[response];
  const window = windowMs ? Math.max(1, Math.round(windowMs / hopMs)) : 0;
  const state = new Float64Array(width);
  const floor = source === "pitch-class" ? 0 : blackDb;
  const span = source === "pitch-class" ? 1 : whiteDb - blackDb;
  const brightness = (value) => Math.max(0, Math.min(1, (value - floor) / span));
  rows.forEach((row, frame) => row.forEach((value, stripe) => {
    if (window) {
      state[stripe] += value - (rows[frame - window]?.[stripe] ?? 0);
      levels[frame * width + stripe] = Math.round(255 * brightness(state[stripe] / Math.min(window, frame + 1)));
    } else {
      const target = brightness(value);
      const duration = target > state[stripe] ? attack : release;
      state[stripe] += (target - state[stripe]) * (duration ? 1 - Math.exp(-hopMs / duration) : 1);
      levels[frame * width + stripe] = Math.round(255 * state[stripe]);
    }
  }));
  return levels;
}

export function matteEnvelope(metric, columns, rows, hopMs, response = "smooth") {
  const settings = matteMetrics[metric];
  const indices = settings.columns.map((column) => columns.indexOf(column));
  if (indices.includes(-1)) return null;
  const onsets = metric === "onset";
  const floor = settings.range?.[0] ?? (onsets ? 0 : -90);
  const values = rows.map((row) => {
    const samples = indices.map((index) => row[index]);
    if (!samples.every(Number.isFinite)) return floor;
    if (samples.length === 1) return samples[0];
    const power = samples.reduce((sum, db) => sum + 10 ** (db / 10), 0) / samples.length;
    return 10 * Math.log10(Math.max(1e-12, power));
  });
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (fraction) => sorted[Math.round((sorted.length - 1) * fraction)] ?? floor;
  const ceiling = settings.range?.[1] ?? Math.max(onsets ? 1 : floor + 12, percentile(onsets ? .98 : .95));
  const baseline = onsets || settings.range ? floor : Math.max(floor, Math.min(percentile(.1), ceiling - 12));
  const { attack, release } = matteResponses[response];
  let alpha = 0;
  return values.map((value) => {
    const target = Math.max(0, Math.min(1, (value - baseline) / (ceiling - baseline)));
    const duration = target > alpha ? attack : release;
    alpha += (target - alpha) * (duration ? 1 - Math.exp(-hopMs / duration) : 1);
    return Math.round(alpha * 255);
  });
}

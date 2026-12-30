export const matteMetrics = {
  volume: { label: "Volume", tool: "ffmpeg", columns: ["rmsDbfs"] },
  bass: { label: "Bass · 0–160 Hz", tool: "scipy", columns: ["0-80HzDb", "80-160HzDb"] },
  midrange: { label: "Midrange · 160–1,280 Hz", tool: "scipy", columns: ["160-320HzDb", "320-640HzDb", "640-1280HzDb"] },
  treble: { label: "Treble · 1,280–8,000 Hz", tool: "scipy", columns: ["1280-2560HzDb", "2560-5120HzDb", "5120-8000HzDb"] },
  onset: { label: "Onset strength", tool: "librosa", columns: ["onsetStrength"] },
};

export function matteEnvelope(metric, columns, rows, hopMs) {
  const indices = matteMetrics[metric].columns.map((column) => columns.indexOf(column));
  if (indices.includes(-1)) return null;
  const onsets = metric === "onset";
  const floor = onsets ? 0 : -90;
  const values = rows.map((row) => {
    const samples = indices.map((index) => row[index]);
    if (!samples.every(Number.isFinite)) return floor;
    if (samples.length === 1) return samples[0];
    const power = samples.reduce((sum, db) => sum + 10 ** (db / 10), 0) / samples.length;
    return 10 * Math.log10(Math.max(1e-12, power));
  });
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (fraction) => sorted[Math.round((sorted.length - 1) * fraction)] ?? floor;
  const ceiling = Math.max(onsets ? 1 : floor + 12, percentile(onsets ? .98 : .95));
  const baseline = onsets ? floor : Math.max(floor, Math.min(percentile(.1), ceiling - 12));
  let alpha = 0;
  return values.map((value) => {
    const target = Math.max(0, Math.min(1, (value - baseline) / (ceiling - baseline)));
    alpha += (target - alpha) * (1 - Math.exp(-hopMs / (target > alpha ? 25 : 180)));
    return Math.round(alpha * 255);
  });
}

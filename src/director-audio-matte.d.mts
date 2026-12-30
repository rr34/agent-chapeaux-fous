type Metric<Tool extends string> = { label: string; tool: Tool; columns: string[] };
export const matteMetrics: {
  volume: Metric<"ffmpeg">;
  bass: Metric<"scipy">;
  midrange: Metric<"scipy">;
  treble: Metric<"scipy">;
  onset: Metric<"librosa">;
};

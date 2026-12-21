export function directorSyncMarker(text: string): string | null;
export function directorTranscriptSync(track: { kind: string }, lines: string[], keyboardMarkers: Map<string, number | null>):
  { timed?: Map<number, { recordingMs: number; body: string; marker: boolean }>; conflict?: boolean } | null;

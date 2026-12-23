import type { NarrationWords } from "./story-mentions.mjs";

type Cue = NarrationWords["timings"][number];
type Phrase = { pieces: { text: string; offset: number; cues: Cue[] }[]; startMs: number | null; endMs: number | null };

export function narrationPhrases(pieces: string[], timings: Cue[]): Phrase[];
export function recordedNarrationPhrases(captions: { text: string; startMs: number; endMs: number }[]): Phrase[];

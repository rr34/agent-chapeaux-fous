export const pianoFirstMidi = 21;
export const pianoKeyCount = 88;
export const noteFloorDb = -96;
export type NoteFrame = (number | null)[];

export function pianoNoteLevels(bands: number[], { firstMidi, binsPerOctave }: { firstMidi: number; binsPerOctave: number }): NoteFrame {
  if (firstMidi === pianoFirstMidi && bands.length === pianoKeyCount && binsPerOctave === 12) return bands;
  const binsPerNote = binsPerOctave / 12;
  return Array.from({ length: pianoKeyCount }, (_, index) => {
    const center = (pianoFirstMidi + index - firstMidi) * binsPerNote;
    if (center < 0 || center >= bands.length) return null;
    const radius = Math.floor(binsPerNote / 2);
    return Math.max(...bands.slice(Math.max(0, center - radius), center + radius + 1));
  });
}

export function averageNoteFrames(frames: NoteFrame[], frameCount: number): NoteFrame[] {
  if (frameCount <= 1) return frames;
  const sums = new Float64Array(pianoKeyCount);
  const counts = new Uint16Array(pianoKeyCount);
  return frames.map((frame, index) => {
    const leaving = frames[index - frameCount];
    return frame.map((level, note) => {
      const previous = leaving?.[note];
      if (previous != null) {
        sums[note] -= previous;
        counts[note] -= 1;
      }
      if (level != null) {
        sums[note] += level;
        counts[note] += 1;
      }
      return counts[note] ? sums[note] / counts[note] : null;
    });
  });
}

export function strongestNoteIndex(frame: NoteFrame): number {
  let best = -1;
  let peak = noteFloorDb;
  frame.forEach((level, index) => {
    if (level != null && level > peak) {
      best = index;
      peak = level;
    }
  });
  return best;
}

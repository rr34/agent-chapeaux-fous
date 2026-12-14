const pauseMs = 650;

export function narrationPhrases(pieces, timings) {
  const byPiece = new Map();
  for (const timing of timings) {
    const matches = byPiece.get(timing.piece) ?? [];
    matches.push(timing);
    byPiece.set(timing.piece, matches);
  }

  const phrases = [];
  let phrase = [];
  let words = 0;
  let startMs = null;
  let endMs = null;
  function close() {
    if (words) phrases.push({ pieces: phrase, startMs, endMs });
    phrase = [];
    words = 0;
    startMs = null;
    endMs = null;
  }

  let offset = 0;
  for (const [index, text] of pieces.entries()) {
    const cues = byPiece.get(index) ?? [];
    if (endMs != null && cues.length && cues[0].startMs - endMs >= pauseMs) close();
    if (words || text.trim()) phrase.push({ text, cues, offset });
    offset += text.length;
    if (!text.trim()) continue;
    words++;
    if (cues.length) {
      startMs ??= cues[0].startMs;
      endMs = cues.reduce((end, cue) => Math.max(end, cue.endMs), endMs ?? startMs);
    }
    if (words === 12 || (words >= 4 && /[.!?;:]["”’)]*$/u.test(text))) close();
  }
  close();
  return phrases;
}

export function recordedNarrationPhrases(captions) {
  return narrationPhrases(captions.flatMap(({ text }, index) => index ? [" ", text] : [text]),
    captions.map(({ startMs, endMs }, index) => ({ piece: index * 2, startMs, endMs })));
}

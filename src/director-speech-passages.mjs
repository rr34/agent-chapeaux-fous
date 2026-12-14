export function groupSpeechPositions(segments, readWord) {
  const passages = [];
  let current;
  for (const [segmentIndex, segment] of segments.entries()) {
    if (!segment.words.length) {
      current = undefined;
      passages.push({ startMs: segment.startMs, positions: [{ segment: segmentIndex, word: null }] });
      continue;
    }
    for (const [word, { startMs }] of segment.words.entries()) {
      if (!current) {
        current = { startMs, positions: [] };
        passages.push(current);
      }
      current.positions.push({ segment: segmentIndex, word });
      const text = readWord(segmentIndex, word).trimEnd();
      if (/[.!?。！？][”’"')\]]*$/u.test(text) || current.positions.length >= 80) current = undefined;
    }
  }
  return passages;
}

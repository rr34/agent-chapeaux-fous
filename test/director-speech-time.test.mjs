import assert from "node:assert/strict";
import test from "node:test";
import { buildSpeechClock, speechCursorAt } from "../web/src/director-speech-time.ts";

test("speech follows the recording clock, keeps gaps unhighlighted, and follows distant seeks", () => {
  const clock = buildSpeechClock([
    { startMs: 250, endMs: 900, words: [{ word: "word", startMs: 300, endMs: 500 }, { word: "word", startMs: 550, endMs: 800 }] },
    { startMs: 950, endMs: 1100, words: [] },
    { startMs: 6_000_000, endMs: 6_002_000, words: [{ word: "word", startMs: 6_000_500, endMs: 6_001_000 }] },
  ]);
  const at = (ms) => speechCursorAt(clock, ms, 350);
  assert.deepEqual(at(649), { segment: 0, word: null, part: null });
  assert.deepEqual(at(650), { segment: 0, word: 0, part: 0 });
  assert.deepEqual(at(850), { segment: 0, word: null, part: null });
  assert.deepEqual(at(900), { segment: 0, word: 1, part: 0 });
  assert.deepEqual(at(1300), { segment: 1, word: null, part: null });
  assert.deepEqual(at(6_000_850), { segment: 2, word: 0, part: 0 });
  assert.deepEqual(at(6_002_350), { segment: 2, word: null, part: null });
  assert.deepEqual(at(650), { segment: 0, word: 0, part: 0 });
});

test("overlapping and out-of-order word times retain their editable source positions", () => {
  const clock = buildSpeechClock([
    { startMs: 100, endMs: 700, words: [{ word: "word", startMs: 300, endMs: 320 }, { word: "word", startMs: 100, endMs: 690 }] },
    { startMs: 250, endMs: 350, words: [{ word: "word", startMs: 260, endMs: 340 }] },
  ]);
  assert.deepEqual(speechCursorAt(clock, 0, -100), { segment: 0, word: 1, part: 0 });
  assert.deepEqual(speechCursorAt(clock, 210, -100), { segment: 0, word: 0, part: 0 });
  assert.deepEqual(speechCursorAt(clock, 225, -100), { segment: 1, word: 0, part: 0 });
  assert.deepEqual(speechCursorAt(clock, 241, -100), { segment: 0, word: 1, part: 0 });
});


test("split words share their original interval and removed words have no playback highlight", () => {
  const clock = buildSpeechClock([{ startMs: 0, endMs: 1000, words: [
    { word: "already", corrected: "all ready,", startMs: 100, endMs: 500 },
    { word: " um", corrected: "", startMs: 600, endMs: 900 },
  ] }]);
  assert.deepEqual(speechCursorAt(clock, 200, 0), { segment: 0, word: 0, part: 0 });
  assert.deepEqual(speechCursorAt(clock, 300, 0), { segment: 0, word: 0, part: 1 });
  assert.deepEqual(speechCursorAt(clock, 750, 0), { segment: 0, word: null, part: null });
});

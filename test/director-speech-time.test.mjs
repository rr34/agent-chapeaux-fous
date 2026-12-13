import assert from "node:assert/strict";
import test from "node:test";
import { buildSpeechClock, findSpeechMatches, speechCursorAt } from "../web/src/director-speech-time.ts";
import { formatDirectorTime, normalizeDirectorTime, parseDirectorTime } from "../web/src/director-time.ts";
import { punctuateSpeech } from "../src/director-punctuation.mjs";
import { reviewSpeechData, speechWordsInRange } from "../src/director-speech.mjs";
import { transcriptText } from "../src/director-tracks.mjs";

test("Director formats elapsed times as total minutes with milliseconds", () => {
  assert.equal(formatDirectorTime(4_200_000), "70:00.000");
  assert.equal(formatDirectorTime(10_202_499), "170:02.499");
  assert.equal(formatDirectorTime(-125), "-0:00.125");
  assert.equal(formatDirectorTime(59_999.8), "1:00.000");
});

test("Director time fields accept plain seconds and minutes with a seconds component", () => {
  assert.equal(normalizeDirectorTime("110.1"), "1:50.100");
  assert.equal(parseDirectorTime("70:00"), 4_200_000);
  assert.equal(parseDirectorTime("-1:02.25"), -62_250);
  assert.equal(parseDirectorTime(".5"), 500);
  assert.equal(Number.isNaN(parseDirectorTime("1:60")), true);
  assert.equal(Number.isNaN(parseDirectorTime("1:10:00")), true);
  assert.equal(Number.isNaN(parseDirectorTime("")), true);
});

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

test("speech search finds corrected and untimed whole words with their source positions", () => {
  const transcript = [{ startMs: 0, words: [
    { word: " Build", startMs: 100, endMs: 200 },
    { word: " rebuild", startMs: 200, endMs: 300 },
    { word: " rebuilt", corrected: "we build.", startMs: 300, endMs: 500 },
    { word: " build", corrected: "", startMs: 500, endMs: 600 },
  ] }, { startMs: 1000, words: [], text: "Build, then BUILD again." }];
  assert.deepEqual(findSpeechMatches(transcript, " BUILD "), [
    { key: "0:0:0", segment: 0, startMs: 100, from: 0, to: 5 },
    { key: "0:2:1", segment: 0, startMs: 400, from: 0, to: 5 },
    { key: "1", segment: 1, startMs: 1000, from: 0, to: 5 },
    { key: "1", segment: 1, startMs: 1000, from: 12, to: 17 },
  ]);
  assert.equal(findSpeechMatches([{ startMs: 0, words: [], text: "Try C++ first." }], "C++").length, 1);
});

test("punctuation crosses Whisper segments and feeds transcript text, search, and captions at the same word times", async () => {
  const word = (text, startMs, corrected) => ({ word: text, startMs, endMs: startMs + 100, probability: 0.9, corrected });
  const data = { recording: { audioStartMs: 500 }, text: "Now. Use C++ today.",
    segments: [
      { startMs: 0, endMs: 500, text: "Now.", words: [word("Now", 0)] },
      { startMs: 500, endMs: 1400, text: " Use C++ today.", words: [
        word(" Use", 500), word(" C++", 700), word(" today.", 1000, " this week."),
        word(" um", 1200, ""),
      ] },
    ] };
  const original = structuredClone(data);
  const beforeCaptions = speechWordsInRange(data, 500, 1900);
  const result = await punctuateSpeech(data, async ({ text }) => {
    assert.equal(text, "Now. Use C++ this week.");
    return "Now, use C++ this week.";
  });
  assert.equal(result.changedWords, 2);
  assert.equal(transcriptText(data), "Now, use C++ this week.");
  const review = reviewSpeechData(data);
  assert.equal(review.text, "Now, use C++ this week.");
  assert.equal(findSpeechMatches(review.segments, "use")[0].startMs, 500);
  assert.deepEqual(speechWordsInRange(data, 500, 1900), beforeCaptions.map((caption, index) => ({
    ...caption, text: ["Now,", "use"][index] ?? caption.text,
  })));
  assert.deepEqual(data.segments.map(({ words }) => words.map(({ punctuated, ...source }) => source)),
    original.segments.map(({ words }) => words));
  assert.equal(data.text, original.text);
});

test("punctuation passes give neighboring context and discard changes to words or token boundaries", async () => {
  const text = `start ${"word ".repeat(425)}Don't split C++ or OR.`;
  const data = { segments: [{ words: [], text }] };
  const batches = [];
  const result = await punctuateSpeech(data, async (batch) => {
    batches.push(batch);
    return batches.length === 1 ? batch.text.replace(/^start/u, "Start,") : batch.text.replace("C++", "C#");
  });
  assert.equal(batches.length, 2);
  assert.ok(batches[0].after.includes("Don't split"));
  assert.ok(batches[1].before.startsWith("word"));
  assert.equal(result.skippedBatches, 1);
  assert.equal(transcriptText(data), text.replace(/^start/u, "Start,"));
  const saved = structuredClone(data);
  await punctuateSpeech(data, async (batch) => batch.text.replace("Don't split", "Do not split"));
  assert.deepEqual(data, saved);
});

import assert from "node:assert/strict";
import test from "node:test";
import { buildSpeechClock, buildSpeechReview, findSpeechMatches, speechCursorAt } from "../web/src/director-speech-time.ts";
import { formatDirectorTime, normalizeDirectorTime, parseDirectorTime } from "../web/src/director-time.ts";
import { punctuateDirectorBatch, punctuateSpeech } from "../src/director-punctuation.mjs";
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
    { key: "0:0:0", segment: 0, word: 0, startMs: 100, from: 0, to: 5 },
    { key: "0:2:1", segment: 0, word: 2, startMs: 400, from: 0, to: 5 },
    { key: "1", segment: 1, word: null, startMs: 1000, from: 0, to: 5 },
    { key: "1", segment: 1, word: null, startMs: 1000, from: 12, to: 17 },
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
  const text = `start ${"word ".repeat(805)}Don't split C++ or OR.`;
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

test("long punctuation passes use 800-word batches with a two-minute deadline", async () => {
  const data = { segments: [{ words: [], text: "word ".repeat(7546).trimEnd() }] };
  const sizes = [];
  const transport = { async runTurn({ input, runTimeoutMs }) {
    const { text } = JSON.parse(input);
    assert.equal(runTimeoutMs, 120_000);
    sizes.push(text.split(" ").length);
    return { text: sizes.length === 1 ? { text } : JSON.stringify({ text }) };
  } };
  const result = await punctuateSpeech(data, (batch) => punctuateDirectorBatch({ transport, batch, ledger: { append() {} } }));
  assert.deepEqual(sizes, [...Array(9).fill(800), 346]);
  assert.equal(result.skippedBatches, 0);
});

test("a range repair rejoins fragmented sentences without editing words outside that range", async () => {
  const fragments = ["Before.", "Little.", "Pieces.", "Are.", "Coming.", "Off.", "After."];
  const data = { recording: { audioStartMs: 0 }, segments: fragments.map((word, index) => ({ text: word,
    startMs: index * 200, endMs: index * 200 + 150,
    words: [{ word, startMs: index * 200, endMs: index * 200 + 150 }],
  })) };
  const report = await punctuateSpeech(data, async (batch) => {
    assert.deepEqual(batch, { before: "Before.", text: "Little. Pieces. Are. Coming. Off.", after: "After." });
    return "Little pieces are coming off.";
  }, undefined, { startMs: 200, endMs: 1200 });
  assert.deepEqual(report, { changedWords: 5, skippedBatches: 0, skippedWords: 0, failedBatches: 0,
    totalWords: 5, modelRequests: 1, issues: [] });
  assert.equal(transcriptText(data), "Before. Little pieces are coming off. After.");
  assert.deepEqual(speechWordsInRange(data, 200, 1200).map(({ startMs }) => startMs), [0, 200, 400, 600, 800]);
  const review = buildSpeechReview(reviewSpeechData(data).segments);
  assert.deepEqual(review.passages.map(({ startMs, positions }) => [startMs, positions.length]), [[0, 1], [200, 5], [1200, 1]]);
  assert.equal(review.passageAt(4, 0), 1);
});

test("a rejected punctuation batch is retried in pieces and a failed request keeps other edits", async () => {
  const original = `FIRST. ${"word ".repeat(418)}LAST.`;
  const data = { segments: [{ words: [], text: original, startMs: 0 }] };
  let calls = 0;
  const result = await punctuateSpeech(data, async ({ text }) => {
    calls++;
    if (calls === 1) return text.replace("word", "different");
    if (calls === 3) throw new Error("Timed out");
    return text.replace("FIRST.", "First,");
  });
  assert.equal(calls, 3);
  assert.deepEqual(result, { changedWords: 1, skippedBatches: 1, skippedWords: 210, failedBatches: 1,
    totalWords: 420, modelRequests: 3, issues: [{ reason: "model_request_failed", modelStatus: undefined, words: 210, startMs: 0 }] });
  assert.equal(transcriptText(data), original.replace("FIRST.", "First,"));
});

test("punctuation accepts typographic apostrophes while preserving the saved spelling", async () => {
  const data = { segments: [{ words: [], text: "Don't. Change. Users’ Names." }] };
  const result = await punctuateSpeech(data, async () => "Don’t change users’ names.");
  assert.equal(result.changedWords, 4);
  assert.equal(transcriptText(data), "Don't change users’ names.");
});

test("punctuation reports model HTTP failures separately from rejected transcript edits", async () => {
  const data = { segments: [{ words: [], text: "Now. Go.", startMs: 500 }] };
  const events = [];
  const transport = { async runTurn() { throw Object.assign(new Error("Provider error"), { statusCode: 429 }); } };
  const failed = await punctuateSpeech(data, (batch) => punctuateDirectorBatch({
    transport, batch, ledger: { append: (event) => events.push(event) },
  }));
  assert.deepEqual(failed.issues, [{ reason: "model_request_failed", modelStatus: 429, words: 2, startMs: 500 }]);
  assert.equal(events.find(({ phase }) => phase === "error").payload.modelStatus, 429);
  const rejected = await punctuateSpeech(data, async () => "Go.");
  assert.equal(rejected.failedBatches, 0);
  assert.equal(rejected.issues[0].reason, "word_count_changed");
  assert.equal(transcriptText(data), "Now. Go.");
});

test("punctuation retries invalid model JSON in smaller passages", async () => {
  const text = `FIRST. ${"word ".repeat(39).trimEnd()}`;
  const data = { segments: [{ words: [], text }] };
  let calls = 0;
  const transport = { async runTurn({ input }) {
    calls++;
    if (calls === 1) return { text: "{broken" };
    return { text: JSON.stringify({ text: JSON.parse(input).text.replace("FIRST.", "First,") }) };
  } };
  const report = await punctuateSpeech(data, (batch) => punctuateDirectorBatch({ transport, batch, ledger: { append() {} } }));
  assert.equal(report.modelRequests, 3);
  assert.equal(report.failedBatches, 1);
  assert.equal(report.skippedBatches, 0);
  assert.equal(transcriptText(data), text.replace("FIRST.", "First,"));
});

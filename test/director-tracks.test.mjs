import assert from "node:assert/strict";
import { test } from "node:test";
import { DirectorTracks, summarizeKeyboard, transcriptText, validateTranscription } from "../src/director-tracks.mjs";
import { validateDirectorStudio } from "../src/director-plan.mjs";
import { keyboardClockMapping } from "../video/src/session-timeline.mjs";

test("terminal tracks preserve pasted text and imported log filenames", () => {
  const inserts = [];
  const database = {
    exec() {},
    prepare(sql) {
      return { get(...values) {
        if (sql.includes("FROM content_items")) return { content_id: 11 };
        if (sql.includes("WHERE import_key")) return undefined;
        inserts.push(values);
        const [content_id, track_kind, label, original_filename] = values;
        return { track_id: inserts.length, content_id, track_kind, label, original_filename, revision: 1 };
      } };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append() {} } });
  const text = "$ pwd\r\n/home/nate\r\n";
  const pasted = tracks.importText(11, { kind: "terminal", text });
  assert.equal(pasted.label, "Terminal transcript");
  assert.equal(pasted.originalFilename, null);
  const uploaded = tracks.importText(11, { kind: "terminal", filename: "terminal.log", text });
  assert.equal(uploaded.kind, "terminal");
  assert.equal(uploaded.originalFilename, "terminal.log");
  assert.deepEqual(inserts.map((values) => values[4]), [text, text]);
});

test("keyboard coverage keeps explicit boundaries and accepts delayed clipboard entries", () => {
  const raw = [
    { type: "session_start", elapsedUs: 0 },
    { type: "key_down", elapsedUs: 412_100 },
    { type: "clipboard_change", elapsedUs: 401_230 },
    { type: "session_end", elapsedUs: 2_000_000 },
  ];
  const jsonl = (events) => "\uFEFF" + events.map(JSON.stringify).join("\r\n") + "\r\n";
  assert.deepEqual(summarizeKeyboard(jsonl(raw)), {
    version: 1, timebase: "keyboard_elapsed_us", startUs: 0, endUs: 2_000_000, lastUs: 2_000_000, eventCount: 4,
  });
  assert.equal(summarizeKeyboard(jsonl(raw.slice(0, -1))).endUs, null);
  assert.throws(() => summarizeKeyboard('{"type":"key_down","elapsedUs":-1}'), /elapsedUs/u);
});

test("transcription checks provenance and retains native word timings after correction", () => {
  const input = { requestId: "request", sourceFileId: 3 };
  const result = { durationMs: 200, wordCount: 1 };
  const word = { word: " Time", startMs: 47, endMs: 100, probability: .41 };
  const data = { version: 1, requestId: input.requestId, sourceAudioFileId: 3, timebase: "audio_elapsed_ms",
    durationMs: 200, text: "Time", segments: [{ text: " Time", startMs: 47, endMs: 100, words: [word] }] };
  assert.equal(validateTranscription(data, input, result), data);
  assert.throws(() => validateTranscription(data, { ...input, sourceFileId: 4 }, result), /submitted audio/u);
  assert.throws(() => validateTranscription(data, input, { ...result, wordCount: 2 }), /word count/u);
  word.corrected = " Time v3";
  assert.equal(transcriptText(data), "Time v3");
  assert.equal(word.startMs, 47);
  assert.equal(word.probability, .41);
});

test("Director saves source sync points in the plan and can map pre-roll to negative time", () => {
  const settings = {
    orientation: "landscape", trackIds: [3, 7], opening: "", credits: "", hook: "",
    keyboard: { trackId: 7, recordingFileId: 11,
      first: { keyboardUs: 8_000_000, sourceUs: 1_000_000 },
      last: { keyboardUs: 14_000_000, sourceUs: 7_000_000 } },
  };
  assert.deepEqual(validateDirectorStudio(settings), settings);
  const { first, last } = settings.keyboard;
  assert.equal(keyboardClockMapping(
    { keyboardMs: first.keyboardUs, sourceMs: first.sourceUs },
    { keyboardMs: last.keyboardUs, sourceMs: last.sourceUs },
  )(0), -7_000_000);
  assert.throws(() => validateDirectorStudio({ ...settings, trackIds: [7, 7] }), /tracks/u);
  assert.throws(() => validateDirectorStudio({ ...settings, keyboard: { ...settings.keyboard, last: settings.keyboard.first } }), /chronological/u);
});

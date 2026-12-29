import assert from "node:assert/strict";
import { test } from "node:test";
import { DirectorTracks, maxDirectorTextBytes, summarizeKeyboard, transcriptText, validateTranscription } from "../src/director-tracks.mjs";
import { validateDirectorStudio } from "../src/director-plan.mjs";
import { keyboardClockMapping } from "../video/src/session-timeline.mjs";
import { downloadableKeyboardTrack } from "../src/director-keyboard-privacy.mjs";
import { reconstructKeyboardText } from "../src/director-keyboard-text.mjs";
import { keyboardCaptionCues, storyKeyboardEntries, storyKeyCues } from "../src/director-recorded-story.mjs";

test("renaming a transcript preserves its content revision and rejects stale titles", () => {
  const row = { track_id: 5, content_id: 11, track_kind: "chat", label: "Codex Chat Markdown",
    original_filename: "chat.txt", revision: 3 };
  const writes = [];
  const events = [];
  const database = {
    exec() {},
    prepare(sql) {
      if (sql.includes("FOR UPDATE")) return { get: () => ({ ...row }) };
      assert.match(sql, /SET label = \?, updated_at_utc = \? WHERE track_id = \?/u);
      return { run(label, _updatedAt, id) { writes.push(id); row.label = label; } };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append: (event) => events.push(event) } });
  const input = { label: "  Planning chat  ", previousLabel: row.label, revision: 3 };
  assert.deepEqual(tracks.rename(11, 5, input), { id: 5, label: "Planning chat" });
  assert.deepEqual(tracks.rename(11, 5, input), { id: 5, label: "Planning chat" });
  assert.throws(() => tracks.rename(11, 5, { ...input, label: "Stale rename" }), { statusCode: 409 });
  assert.equal(row.revision, 3);
  assert.equal(events[0].type, "video.metadata_track.renamed");
  assert.deepEqual(writes, [5]);
});

test("terminal tracks preserve pasted text and imported log filenames", async () => {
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
  const pasted = await tracks.importText(11, { kind: "terminal", text });
  assert.equal(pasted.label, "Terminal transcript");
  assert.equal(pasted.originalFilename, null);
  const uploaded = await tracks.importText(11, { kind: "terminal", filename: "terminal.log", text });
  assert.equal(uploaded.kind, "terminal");
  assert.equal(uploaded.originalFilename, "terminal.log");
  const replay = [0, 1200].map((videoOffsetTimeMsec) => JSON.stringify({
    replayChatItemAction: { videoOffsetTimeMsec: String(videoOffsetTimeMsec), actions: [] },
  })).join("\n");
  const chat = await tracks.importText(11, { kind: "chat", filename: "stream.live_chat.json", text: replay });
  assert.equal(chat.originalFilename, "stream.live_chat.json");
  await assert.rejects(tracks.importText(11, { kind: "chat", filename: "bad.live_chat.json", text: "{}" }), /valid YouTube/u);
  assert.deepEqual(inserts.map((values) => values[4]), [text, text, replay]);
});

test("all Director text source types accept imports above the former 4 MiB limit", async () => {
  const originalBytes = [];
  const database = {
    exec() {},
    prepare(sql) {
      return { get(...values) {
        if (sql.includes("FROM content_items")) return { content_id: 11 };
        if (sql.includes("WHERE import_key")) return undefined;
        const [content_id, track_kind, label, original_filename, original] = values;
        originalBytes.push(Buffer.byteLength(original));
        return { track_id: originalBytes.length, content_id, track_kind, label, original_filename, revision: 1 };
      } };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append() {} } });
  const text = "é".repeat(3 * 1024 ** 2);
  for (const kind of ["text", "chat", "terminal"]) {
    assert.equal((await tracks.importText(11, { kind, text })).kind, kind);
  }
  const capture = JSON.stringify({ type: "session_start", elapsedUs: 0, data: { note: text } });
  assert.equal((await tracks.importText(11, { kind: "keyboard", filename: "capture.jsonl", text: capture })).kind, "keyboard");
  assert.deepEqual(originalBytes, [6 * 1024 ** 2, 6 * 1024 ** 2, 6 * 1024 ** 2, Buffer.byteLength(capture)]);
  await assert.rejects(tracks.importText(11, { kind: "text", text: "é".repeat(maxDirectorTextBytes / 2 + 1) }), { statusCode: 413 });
});

test("transcripts save a window from their keyboard capture and preserve it across text edits", async () => {
  const window = { app: "browser.exe", title: "Project chat", handle: 31, processId: 19 };
  const titleContains = "PROJECT";
  const group = { window, titles: [window.title, "Project settings", "New tab"] };
  let groupsJson = [group];
  let saved;
  const database = {
    exec() {},
    prepare(sql) {
      return {
        all(contentId, linkedContentId, keyboardId) {
          assert.match(sql, /track_kind = 'keyboard'/u);
          assert.equal(linkedContentId, contentId);
          return contentId === 11 && (keyboardId == null || keyboardId === 17)
            ? [{ track_id: 17, label: "Recording capture", groups_json: groupsJson, windows_json: [{ app: window.app, title: window.title }] }] : [];
        },
        get(...values) {
          if (sql.includes("FROM content_items")) return { content_id: 11 };
          if (sql.includes("WHERE import_key")) return undefined;
          const [content_id, track_kind, label, original_filename, originalText, data] = values;
          saved = { id: 1, kind: track_kind, revision: 1, originalText, data: JSON.parse(data) };
          return { track_id: 1, content_id, track_kind, label, original_filename, revision: 1 };
        },
      };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append() {} } });
  const options = await tracks.transcriptWindows(11);
  groupsJson = JSON.stringify([group]);
  assert.deepEqual(await tracks.transcriptWindows(11), options);
  groupsJson = [];
  assert.deepEqual(await tracks.transcriptWindows(11), []);
  groupsJson = null;
  tracks.read = () => ({ originalText: group.titles.map((title, elapsedUs) => JSON.stringify({
    elapsedUs, type: "window_title_change", data: { ...window, title },
  })).join("\n"), data: {} });
  assert.deepEqual(await tracks.transcriptWindows(11), options);
  const [legacy] = (await tracks.transcriptWindows(11, 17, { includeExact: true })).filter(({ window }) => window.handle == null);
  assert.deepEqual(await tracks.transcriptFocus(11, "chat", legacy),
    { keyboardTrackId: 17, window: { app: window.app, title: window.title } });
  groupsJson = [group];
  const [{ keyboardTrackId, windowKey }] = options;
  const windowOption = { keyboardTrackId, windowKey, titleContains };
  const focus = { keyboardTrackId, window: { ...window, titleContains } };
  await assert.rejects(tracks.importText(11, { kind: "chat", text: "Hello",
    windowOption: { ...windowOption, titleContains: "missing" } }), { statusCode: 400 });
  await assert.rejects(tracks.importText(12, { kind: "chat", text: "Hello", windowOption }), { statusCode: 409 });
  await tracks.importText(11, { kind: "chat", text: "Hello", windowOption });
  assert.deepEqual(saved.data.focus, focus);
  tracks.read = () => saved;
  tracks.saveCorrection = (_contentId, _id, revision, data) => {
    saved = { ...saved, revision: revision + 1, data };
    return saved;
  };
  assert.deepEqual(tracks.edit(11, 1, { revision: 1, text: "Hello again" }).data.focus, focus);
  await assert.rejects(tracks.setTranscriptWindow(11, 1, { revision: 1, windowOption: null }), { statusCode: 409 });
  assert.equal((await tracks.setTranscriptWindow(11, 1, { revision: 2, windowOption: null })).data.focus, undefined);
  assert.deepEqual((await tracks.setTranscriptWindow(11, 1, { revision: 3, windowOption })).data,
    { version: 1, text: "Hello again", focus });
});

test("a large text edit saves searchable text in the same transaction within the packet budget", () => {
  const calls = [];
  const database = {
    exec(sql) { calls.push(sql); },
    prepare(sql) {
      return { run(...values) {
        assert.ok(values.reduce((bytes, value) => bytes + Buffer.byteLength(String(value)), 0) < 16 * 1024 ** 2);
        calls.push(sql.includes("revision = revision +") ? "track" : "search");
        return { changes: 1 };
      } };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append() {} } });
  tracks.read = () => ({ id: 3, contentId: 11, kind: "text", revision: 1, originalText: "Original" });
  tracks.edit(11, 3, { revision: 1, text: "a".repeat(9 * 1024 ** 2) });
  assert.deepEqual(calls, ["START TRANSACTION", "track", "search", "COMMIT"]);
});

test("speech punctuation status reads both decoded and serialized reports for the current revision", () => {
  const report = { revision: 2, totalWords: 12, changedWords: 5, skippedBatches: 0 };
  const row = { revision: "2", punctuation_revision: "2", punctuation_report: report };
  const database = { prepare: () => ({ get: () => row }) };
  const tracks = new DirectorTracks({ store: { requireReady: () => database } });
  assert.deepEqual(tracks.speechPunctuationStatus(11, 5), { revision: 2, punctuated: true, report });
  row.punctuation_report = JSON.stringify(report);
  assert.deepEqual(tracks.speechPunctuationStatus(11, 5), { revision: 2, punctuated: true, report });
  row.revision = "3";
  assert.deepEqual(tracks.speechPunctuationStatus(11, 5), { revision: 3, punctuated: false, report: null });
  row.punctuation_report = null;
  assert.deepEqual(tracks.speechPunctuationStatus(11, 5), { revision: 3, punctuated: false, report: null });
});

test("saving speech punctuation updates searchable text and fills only a null Library transcript", () => {
  const transcripts = new Map([[11, null], [12, null], [13, "Manually entered"], [14, ""]]);
  const events = [];
  let storedRevision = 1;
  const database = {
    exec() {},
    prepare(sql) {
      if (sql.includes("UPDATE content_metadata_tracks")) {
        assert.match(sql, /search_text = \?/u);
        return { run(json, search, increment, _now, _trackId, revision) {
          if (storedRevision !== revision) return { changes: 0 };
          assert.equal(search, "Now, go.");
          assert.deepEqual(JSON.parse(json).segments[0].words, [
            { word: "Now.", punctuated: "Now," }, { word: " Go.", punctuated: " go." },
          ]);
          storedRevision += increment;
          return { changes: 1 };
        } };
      }
      assert.match(sql, /WHERE content_id = \? AND transcript IS NULL/u);
      return { run(text, _now, contentId) {
        if (transcripts.get(contentId) !== null) return { changes: 0 };
        transcripts.set(contentId, text);
        return { changes: 1 };
      } };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append: (event) => events.push(event) } });
  const track = { id: 5, kind: "speech", revision: 1, data: { segments: [
    { text: "Now. Go.", words: [{ word: "Now.", punctuated: "Now," }, { word: " Go.", punctuated: " go." }] },
  ] } };
  tracks.read = () => ({ ...track, revision: storedRevision });
  tracks.saveSpeechPunctuation(11, track, { complete: true, changedWords: 2 });
  assert.throws(() => tracks.saveSpeechPunctuation(12, track, { complete: true, changedWords: 2 }), { statusCode: 409 });
  for (const contentId of [13, 14]) {
    tracks.saveSpeechPunctuation(contentId, { ...track, revision: storedRevision }, { complete: true, changedWords: 0 });
  }
  assert.deepEqual([...transcripts.values()], ["Now, go.", null, "Manually entered", ""]);
  assert.deepEqual(events.filter(({ type }) => type === "content.transcript_filled").map(({ subjectId, payload }) =>
    [subjectId, payload]), [["11", { trackId: 5, trackRevision: 2 }]]);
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

test("keyboard text follows source events, edits, and the clipboard at the time of paste", () => {
  let line = 0;
  const event = (elapsedUs, type, data) => ({ elapsedUs, type, data, line: ++line });
  const key = (time, vk, type = "key_down") => event(time, type, { vk });
  const events = [
    event(0, "window_initial", { app: "Code", title: "Chat" }),
    key(10, 0xa0), key(11, 0x48), key(12, 0xa0, "key_up"), key(13, 0x58),
    key(14, 0x08), key(15, 0x49), key(16, 0x20),
    key(18, 0xa2), key(19, 0x56), key(20, 0xa2, "key_up"), key(21, 0x0d),
    event(17, "clipboard_change", { text: "Time v3" }),
    event(22, "window_change", { app: "Terminal", title: "Shell" }),
    key(23, 0xa2), key(24, 0x56), event(24, "clipboard_change", { text: "Ambiguous" }),
  ];
  const { textEntries } = reconstructKeyboardText(events);
  assert.deepEqual(textEntries.map((entry) => [entry.text, entry.startUs, entry.endUs, entry.boundary, entry.issues]), [
    ["Hi Time v3", 11, 21, "enter", []],
    ["", 24, 24, "end_of_capture", ["paste_text_unknown"]],
  ]);
  assert.equal(textEntries[0].window.app, "Code");
  assert.equal(textEntries[0].pasted, true);
});

test("working keyboard corrections save structured JSON and regenerate timed text", () => {
  const originalText = '{"type":"key_down","elapsedUs":42,"data":{"vk":65}}\r\n';
  const track = { id: 8, kind: "keyboard", originalText, revision: 1, data: { version: 1 } };
  let saved;
  const service = new DirectorTracks({});
  service.read = () => track;
  service.saveCorrection = (_item, _id, _revision, data, search) => { saved = { data, search }; return saved; };
  const events = [{ type: "key_down", elapsedUs: 42, data: { vk: 66 } }];
  service.edit(4, 8, { revision: 1, events });
  assert.deepEqual(saved.data.events, events);
  assert.equal(saved.data.text, undefined);
  assert.equal(saved.data.textEntries[0].text, "b");
  assert.equal(saved.data.textEntries[0].startUs, 42);
  assert.equal(saved.search, "b");
  assert.equal(track.originalText, originalText);
});

test("keyboard source text corrections flow through exports and typing cues", async () => {
  const events = [
    { type: "session_start", elapsedUs: 0 },
    ...[65, 88, 66, 13].map((vk, index) => ({ type: "key_down", elapsedUs: (index + 1) * 100_000, data: { vk } })),
    { type: "session_end", elapsedUs: 500_000 },
  ];
  const track = { id: 9, kind: "keyboard", revision: 8, timingRevision: 7, data: { events } };
  const service = new DirectorTracks({});
  service.read = () => track;
  service.keyboardWorkingEvents = async () => track.data.events;
  service.saveCorrection = (_content, _track, _revision, data, search) => ({ data, search });
  const entryId = reconstructKeyboardText(events.map((event, index) => ({ ...event, line: index + 1 }))).textEntries[0].id;
  const saved = await service.setKeyboardText(213, 9, { revision: 8, keyboardText: { entryId, text: "ab" } });
  assert.equal(saved.search, "ab");
  assert.equal(saved.data.timingRevision, 7);
  assert.deepEqual(saved.data.events, events);
  const exported = downloadableKeyboardTrack(saved.data);
  assert.equal(exported.textEntries[0].text, "ab");
  assert.equal(exported.keyboardTextEdits, undefined);
  assert.ok(!JSON.stringify(exported).includes("axb"));
  const entries = await storyKeyboardEntries(service, { ...track, data: saved.data });
  assert.deepEqual(storyKeyCues(entries, entryId, "ab"), [{ text: "a", startMs: 0 }, { text: "b", startMs: 200 }]);
  const replay = await storyKeyboardEntries(service, { ...track, data: saved.data }, { includeReplay: true });
  assert.deepEqual(replay[0].replay, []);
  assert.deepEqual(replay[0].keyTimes, [100_000, 300_000]);
  assert.deepEqual(keyboardCaptionCues(replay, { at: (us) => us }, 0, 1000), [
    { startMs: 100, text: "a", key: "a" }, { startMs: 300, text: "ab", key: "b" },
  ]);
  events[2].data.vk = 90;
  const changed = await storyKeyboardEntries(service, { ...track, data: saved.data });
  assert.equal(changed[0].text, "");
});

test("keyboard replay moves by words and lets recorded window changes handle Alt+Tab", () => {
  const events = [
    ["clipboard_initial", { text: "one two three" }],
    ["key_down", { vk: 0xa2 }], ["key_down", { vk: 0x56 }],
    ["key_down", { vk: 0x25 }], ["key_repeat", { vk: 0x25 }], ["key_up", { vk: 0xa2 }],
    ["key_down", { vk: 0x58 }],
    ["key_down", { vk: 0xa2 }], ["key_down", { vk: 0x27 }], ["key_up", { vk: 0xa2 }],
    ["key_down", { vk: 0xbe }],
    ["key_down", { vk: 0xa4 }], ["key_down", { vk: 0x09 }], ["key_up", { vk: 0xa4 }],
    ["window_change", { title: "Other window" }],
  ].map(([type, data], index) => ({ type, data, elapsedUs: index, line: index + 1 }));
  const { textEntries } = reconstructKeyboardText(events);
  assert.equal(textEntries.length, 1);
  assert.equal(textEntries[0].text, "one xtwo .three");
  assert.equal(textEntries[0].boundary, "window_change");
  assert.deepEqual(textEntries[0].issues, []);
});

test("keyboard playback records backspaces, pastes, and cursor-relative insertion times", () => {
  const events = [
    ["clipboard_initial", { text: "🙂" }], ["key_down", { vk: 65 }], ["key_down", { vk: 88 }],
    ["key_down", { vk: 8 }], ["key_down", { vk: 66 }], ["key_down", { vk: 37 }],
    ["key_down", { vk: 17 }], ["key_down", { vk: 86 }], ["key_up", { vk: 17 }], ["key_down", { vk: 13 }],
  ].map(([type, data], index) => ({ type, data, elapsedUs: index, line: index + 1 }));
  const [entry] = reconstructKeyboardText(events, { includeTiming: true, includeReplay: true }).textEntries;
  assert.equal(entry.text, "a🙂b");
  assert.deepEqual(entry.keyTimes, [1, 7, 4]);
  assert.deepEqual(entry.replay, [[1, 0, 0, "a"], [2, 1, 0, "x"], [3, 1, 1], [4, 1, 0, "b"], [7, 1, 0, "🙂"]]);
  const clock = { at: (us) => 500_000 + us * 100_000 };
  assert.deepEqual(keyboardCaptionCues([entry], clock, 750, 1200), [
    { startMs: 0, text: "ax", key: "" },
    { startMs: 50, text: "a", key: "⌫" },
    { startMs: 150, text: "ab", key: "b" },
  ]);
  assert.deepEqual(keyboardCaptionCues([entry], clock, 750, 2600).slice(-2), [
    { startMs: 450, text: "a🙂b", key: "🙂" },
    { startMs: 1650, text: "", key: "" },
  ]);
});

test("terminal history preserves navigation and Enter times without reconstructing commands", () => {
  const events = [
    ["window_initial", { app: "WindowsTerminal", title: "PowerShell", handle: 123 }],
    ["key_down", { vk: 0x26 }], ["key_repeat", { vk: 0x26 }],
    ["window_change", { app: "WindowsTerminal", title: "Updated terminal title", handle: 123 }],
    ["key_down", { vk: 0x28 }], ["key_down", { vk: 0x58 }], ["key_down", { vk: 0x0d }],
    ["key_down", { vk: 0x26 }],
    ["window_change", { app: "chrome", title: "Chat", handle: 345 }],
    ["key_down", { vk: 0x28 }], ["key_down", { vk: 0x0d }],
  ].map(([type, data], index) => ({ type, data, elapsedUs: index * 100, line: index + 1 }));
  const { textEntries, terminalHistory } = reconstructKeyboardText(events);
  assert.deepEqual(textEntries, []);
  assert.deepEqual(terminalHistory.map(({ navigation, enterUs }) => ({ navigation, enterUs })), [
    { navigation: [{ timeUs: 100, direction: "up" }, { timeUs: 200, direction: "up" },
      { timeUs: 400, direction: "down" }], enterUs: 600 },
    { navigation: [{ timeUs: 700, direction: "up" }], enterUs: null },
  ]);
});

test("Director measures existing keyboard files without creating a new track or file", async () => {
  const source = Buffer.from([
    '{"type":"session_start","elapsedUs":0}',
    '{"type":"key_down","elapsedUs":1100000}',
    '{"type":"session_end","elapsedUs":8200123}',
  ].join("\n"));
  const linked = { fileId: 7, role: "keyboard_capture", durationMs: null };
  const updates = [];
  let reads = 0;
  const tracks = new DirectorTracks({
    ledger: {
      file: (id) => ({ file_id: id, storage_path: "keyboard.jsonl", duration_ms: updates[0]?.[0] ?? null }),
      fileStorage: { async read() { reads += 1; return source; } },
    },
    store: { requireReady: () => ({ prepare(sql) {
      assert.match(sql, /UPDATE files SET duration_ms/u);
      return { run: (...params) => updates.push(params) };
    } }) },
  });
  const measured = { ...linked, durationMs: 8200 };
  assert.deepEqual(await Promise.all([tracks.describeLinkedFile(linked), tracks.describeLinkedFile(linked)]), [measured, measured]);
  assert.deepEqual(await tracks.describeLinkedFile(linked), measured);
  assert.equal(reads, 1);
  assert.deepEqual(updates, [[8200, 7, "keyboard.jsonl"]]);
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


test("saved keyboard exclusions remove private typing, ranges, and clipboard carryover from the transcript", async () => {
  const events = [
    [0, "session_start"],
    [0, "window_initial", { app: "chrome.exe", title: "Work" }],
    [1, "key_down", { vk: 0x41 }], [2, "key_down", { vk: 0x0d }],
    [3, "window_title_change", { app: "chrome.exe", title: "Google Messages" }],
    [4, "key_down", { vk: 0x51 }], [5, "clipboard_change", { text: "PRIVATE MESSAGE" }],
    [6, "window_change", { app: "chrome.exe", title: "Work" }],
    [7, "key_down", { vk: 0x11 }], [8, "key_down", { vk: 0x56 }],
    [9, "key_up", { vk: 0x11 }], [10, "key_down", { vk: 0x0d }],
    [11, "window_focus_change", { app: "private.exe", title: "Personal window" }],
    [12, "key_down", { vk: 0x52 }],
    [13, "window_change", { app: "chrome.exe", title: "Work" }],
    [14, "key_down", { vk: 0x53 }], [15, "key_down", { vk: 0x0d }],
    [16, "key_down", { vk: 0x42 }], [17, "key_down", { vk: 0x0d }],
    [18, "session_end"],
  ].map(([elapsedUs, type, data]) => ({ elapsedUs, type, data }));
  const track = { kind: "keyboard", revision: 4, timingRevision: 2, originalText: events.map(JSON.stringify).join("\n"),
    data: { events } };
  const service = new DirectorTracks({});
  service.read = () => track;
  service.saveCorrection = (_contentId, _trackId, revision, data, search) => ({ revision, data, search });
  const result = await service.setKeyboardPrivacy(1, 9, { revision: 4, privacy: {
    excludeMessaging: true, windows: [{ app: "private.exe", title: "Personal window" }],
    ranges: [{ startUs: 14, endUs: 15 }],
  } });
  assert.equal(result.search, "a\nb");
  assert.equal(result.data.timingRevision, 2);
  assert.equal(result.data.endUs, 18);
  assert.deepEqual(result.data.events, events);
  assert.match(track.originalText, /PRIVATE MESSAGE/u);
  const clean = downloadableKeyboardTrack(result.data);
  assert.equal(clean.events, undefined);
  assert.equal(clean.windows, undefined);
  assert.equal(clean.privacy, undefined);
  assert.doesNotMatch(JSON.stringify(clean), /PRIVATE MESSAGE|Google Messages|Personal window/u);
  assert.deepEqual(clean.textEntries.filter(({ text }) => text).map(({ text }) => text), ["a", "b"]);
  const replay = await storyKeyboardEntries(service, { ...track, data: result.data }, { includeReplay: true });
  assert.deepEqual(replay.flatMap(({ replay }) => replay), [[1, 0, 0, "a"], [16, 0, 0, "b"]]);
  assert.deepEqual(keyboardCaptionCues(replay, { at: (us) => us * 1000 }, 0, 1000).map(({ text }) => text), ["a", "b"]);
  await assert.rejects(service.setKeyboardPrivacy(1, 9, { revision: 3, privacy: {} }), { statusCode: 409 });
});

test("saving raw keyboard corrections retains the exclusions", () => {
  const service = new DirectorTracks({});
  const privacy = { excludeMessaging: true, windows: [], ranges: [] };
  service.read = () => ({ kind: "keyboard", revision: 3, timingRevision: 2, data: { privacy } });
  service.saveCorrection = (_contentId, _trackId, _revision, data, search) => ({ data, search });
  const result = service.edit(1, 9, { revision: 3, events: [
    { elapsedUs: 0, type: "window_initial", data: { app: "WhatsApp.Root.exe", title: "Messages" } },
    { elapsedUs: 1, type: "key_down", data: { vk: 0x41 } },
  ] });
  assert.deepEqual(result.data.privacy, privacy);
  assert.equal(result.data.timingRevision, undefined);
  assert.equal(result.search, "");
});

test("speech corrections preserve recovered punctuation, delete words, and split words in one revision", () => {
  const data = { segments: [
    { text: "Hello, already.", words: [
      { word: "hello", startMs: 30, endMs: 400, probability: 0.9 },
      { word: " already", startMs: 400, endMs: 900, probability: 0.8 },
    ] },
    { text: " Um!", words: [{ word: " Um!", startMs: 950, endMs: 1100, probability: 0.7 }] },
  ] };
  const track = { id: 3, kind: "speech", revision: 2, data };
  const service = new DirectorTracks({});
  service.read = () => track;
  service.saveCorrection = (_content, _id, _rev, working, search) => ({ working, search });
  assert.equal(transcriptText(data), "Hello, already. Um!");
  const copy = structuredClone(data);
  assert.throws(() => service.edit(4, 3, { revision: 2, corrections: [
    { segment: 0, word: 0, value: "Hello!" }, { segment: 2, word: 0, value: "invalid" },
  ] }), /valid transcript words/u);
  assert.deepEqual(data, copy);
  const result = service.edit(4, 3, { revision: 2, corrections: [
    { segment: 0, word: 0, value: "Hello" }, { segment: 0, word: 1, value: "all ready." },
    { segment: 1, word: 0, value: "" },
  ] });
  assert.equal(result.search, "Hello all ready.");
  assert.deepEqual(data.segments[0].words[1], {
    word: " already", startMs: 400, endMs: 900, probability: 0.8, corrected: " all ready.",
  });
  assert.equal(service.edit(4, 3, { revision: 2, corrections: [
    { segment: 0, word: 0, value: "Hello," }, { segment: 1, word: 0, value: "Um!" },
  ] }).search, "Hello, all ready. Um!");
});

test("removing a transcript updates every referencing plan and removes job download links without deleting files", () => {
  const commands = [];
  const track = { track_id: 33, content_id: null, file_id: 19, track_kind: "speech", revision: 2 };
  const plan = {
    version: 1, studio: {
      trackIds: [30, 33],
      cleanup: { transcripts: [{ trackId: 40, placements: [
        { line: 1, sourceUs: 1000, reviewed: true, evidence: { trackId: 33 } },
        { line: 2, sourceUs: 2000, reviewed: false, evidence: { trackId: 33 } },
      ] }] },
    },
  };
  let present = true;
  const database = {
    exec(sql) { commands.push([sql]); },
    prepare(sql) {
      return {
        get(...args) {
          assert.deepEqual(args, [33, 20, 20]);
          return present ? track : undefined;
        },
        all(...args) {
          assert.deepEqual(args, [20, 19]);
          return [20, 21].map((content_id) => ({ content_id, director_json: JSON.stringify(plan) }));
        },
        run(...args) {
          const statement = sql.trim();
          commands.push([statement, ...args]);
          if (statement.startsWith("DELETE FROM content_metadata_tracks")) present = false;
          return { changes: 1 };
        },
      };
    },
  };
  const service = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append() {} } });
  assert.throws(() => service.remove(20, 33, 1), { statusCode: 409 });
  assert.equal(present, true);
  assert.deepEqual(service.remove(20, 33, 2), { deleted: true });
  const updates = commands.filter(([sql]) => sql.startsWith("UPDATE content_items"));
  assert.deepEqual(updates.map((command) => command.at(-1)), [20, 21]);
  for (const [, json] of updates) {
    const { studio } = JSON.parse(json);
    assert.deepEqual(studio.trackIds, [30]);
    assert.deepEqual(studio.cleanup.transcripts[0].placements, [
      { line: 1, sourceUs: 1000, reviewed: true, evidence: null },
      { line: 2, sourceUs: null, reviewed: false, evidence: null },
    ]);
  }
  assert.ok(commands.some(([sql, , id]) => sql.startsWith("UPDATE video_jobs") && id === 33));
  assert.ok(!commands.some(([sql]) => sql.startsWith("DELETE FROM files")));
  assert.deepEqual(service.remove(20, 33, 2), { deleted: false });
});

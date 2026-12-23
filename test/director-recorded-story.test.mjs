import assert from "node:assert/strict";
import test from "node:test";
import { draftRecordedStory, importedStoryBlocks, mergeStoryChats, prepareStoryEdit, recordedStoryPacket, storyEditorPrompt, storyKeyboardEntries, storyKeyCues } from "../src/director-recorded-story.mjs";
import { DirectorStory, validateStory } from "../src/director-story.mjs";
import { transcriptFocusIntervals, focusedSpeechAnchors } from "../src/director-transcript-focus.mjs";
import { hasInteractionCard } from "../video/src/session-remotion/story-caption-spec.mjs";
import { mentionPopupDurationMs, mentionPopupOpacity, suggestStoryMentions } from "../video/src/session-remotion/story-mentions.mjs";

const member = (id, name = id, aliases = []) => ({ id, name, aliases });
const cast = {
  characters: [member("nate", "Nate", ["human"]), member("agent", "Codex"), member("bash", "Terminal")],
  languages: [member("english"), member("typescript"), member("shell")],
  channels: [member("chat"), member("git"), member("terminal"), member("keyboard")],
};

test("mentions suggest whole phrases at each occurrence and keep ambiguous aliases available", () => {
  const message = "Node.js, Node and NODE inside Nodework.";
  const characters = [member("nodejs", "Node.js", ["Node"]), member("graphnode", "Graph node", ["Node"])];
  const suggestions = suggestStoryMentions(message, characters, []);
  assert.deepEqual(suggestions.map(({ text }) => text), ["Node.js", "Node", "NODE"]);
  assert.deepEqual(suggestions.filter(({ start }) => start > 0).map(({ text, characterIds }) => [text, characterIds]),
    [["Node", ["nodejs", "graphnode"]], ["NODE", ["nodejs", "graphnode"]]]);
  const confirmed = [{ ...suggestions[0], characterId: "nodejs" }];
  assert(suggestStoryMentions(message, characters, confirmed).every(({ start }) => start >= suggestions[0].end));
});

test("Narration 3 renders character icons and keeps the full source audio and popup tail", async () => {
  const { DirectorExtractions } = await import("../src/director-extractions.mjs");
  const source = { fileId: 6, ms: 9500, endMs: 10500, trackId: 2, trackRevision: 1 };
  const M = "Try ⟦PostCSS⟧ now.";
  const raw = { durationMs: 1000, alternating: true, lines: [{
    timestamp: 0, X: "nate", Y: "viewer", C: "spoken_audio", L: "english", M, caption: "narration-3",
    mentions: [{ start: 4, end: 11, characterId: "postcss" }],
  }], evidence: [{ timestamp: 0, kind: "observed", source }] };
  const story = validateStory(raw);
  assert.equal(story.lines[0].M, M);
  assert.equal(story.lines[0].mentions[0].text, "PostCSS");
  assert.throws(() => validateStory({ ...raw, evidence: [] }), /timed transcript range/u);
  assert.throws(() => validateStory({ ...raw, lines: [{ ...raw.lines[0], mentions: [
    { start: 4, end: 11, text: "OldName", characterId: "postcss" },
  ] }] }), /linked phrase changed/u);
  const words = ["Try", " PostCSS", " now."].map((word, index) =>
    ({ word, startMs: 9500 + index * 330, endMs: 9800 + index * 330 }));
  const track = { kind: "speech", fileId: 6, revision: 1, data: {
    segments: [{ startMs: 9500, endMs: 10500, text: words.map(({ word }) => word).join(""), words }],
  } };
  const director = new DirectorStory(null, null, null, { read: () => track });
  const postcss = { ...member("postcss", "PostCSS"), iconFileId: 81 };
  director.entries = (kind) => ({
    characters: [{ ...member("nate"), system: true }, { ...member("viewer"), system: true }, postcss],
    languages: [member("english")], channels: [member("spoken_audio")],
  })[kind];
  const { scenes } = director.preview(1, story);
  assert.deepEqual(scenes[0].recordedNarration.mentions, [{
    start: 4, end: 11, text: "PostCSS", characterId: "postcss", atMs: 330, character: postcss,
  }]);
  assert(scenes[0].endMs >= scenes[0].cardMs + 330 + mentionPopupDurationMs);
  const input = { story, scenes, marks: [], contentId: 1, requestId: "test", orientation: story.orientation,
    keys: { video: "video", cover: "cover", receipt: "receipt" } };
  let spec;
  await DirectorExtractions.prototype.prepareStory.call({
    tracks: { read: () => track },
    ledger: { file: () => ({ media_kind: "audio", storage_provider: "r2", storage_bucket: "files", storage_path: "recording" }) },
    r2: { bucket: "files", signDownload: async (key) => key, signUpload: async (key) => ({ url: key }) },
    database: { prepare: () => ({ run() {} }) },
    async submit(_id, _input, manifest) { spec = manifest; },
  }, { id: 1, input, icons: new Map([[81, { mime_type: "image/svg+xml", storage_path: "postcss", byte_size: 200 }]]) }, {});
  assert.deepEqual(spec.voiceCuts, [{ file: "voice-0.wav", startMs: 9500, durationMs: 1000, sourceUrl: "recording" }]);
  assert.deepEqual(spec.assets, [{ file: "icon-81.svg", bytes: 200, url: "postcss" }]);
  assert.deepEqual(spec.render.scenes[0].mentions, [{ start: 4, end: 11, atMs: 330, name: "PostCSS", icon: "icon-81.svg" }]);
  assert.equal(mentionPopupOpacity(-1), 0);
  assert(mentionPopupOpacity(0) >= .75);
  assert.equal(mentionPopupOpacity(2000), 1);
  assert(mentionPopupOpacity(2400) > 0 && mentionPopupOpacity(2400) < 1);
  assert.equal(mentionPopupOpacity(mentionPopupDurationMs), 0);
});

test("a story draft keeps source time separate from interaction and caption cuts", () => {
  const track = { id: 9, revision: 2, kind: "chat", data: {},
    originalText: "You said:\nCheck the output.\n\nCodex said:\nThe build passed.\n\nChatGPT said:\nA separate conversation." };
  const events = importedStoryBlocks(track, 5);
  const packet = { cast, events, notices: [] };
  const { draft } = draftRecordedStory(packet);
  assert.deepEqual(draft.lines.map(({ X, Y, caption }) => [X, Y, caption]),
    [["nate", "agent", "message"], ["agent", "nate", "agent-stream"], ["unidentified", "nate", "agent-stream"]]);
  assert.equal(draft.alternating, true);
  assert.equal(draft.evidence[0].timestamp, 0);
  assert.equal(draft.evidence[0].source.ms, null);
  assert.equal(hasInteractionCard(draft.alternating, draft.lines[0].caption), true);
  assert.equal(hasInteractionCard(draft.alternating, "opening"), false);
});

test("the reusable editing prompt instructs the editor to trim a separate file in place", () => {
  const prompt = storyEditorPrompt();
  assert.match(prompt, /separate Verbose Chronology Script JSON/u);
  assert.match(prompt, /Trim it in place/u);
  assert.match(prompt, /Keep original timestamp values/u);
  assert.match(prompt, /Director sets the playback timing/u);
  assert.match(prompt, /Keep every Code Rain \(code-rain\) and Linux Terminal \(terminal-output\) line in full/u);
  assert.match(prompt, /⟦return total;⟧/u);
  assert.doesNotMatch(prompt, /"lines"|"registry"|"evidence":/u);
});

test("preparing a complete script keeps evidence and rejects a detached list of scenes", () => {
  const script = {
    lines: [{ timestamp: 4000, X: "agent", Y: "nate", L: "english", C: "chat", M: "The build passed." }],
    evidence: [{ timestamp: 4000, kind: "observed", source: { fileId: 602, ms: 6000 } }],
  };
  const draft = prepareStoryEdit(213, {}, { script, musicFileId: 631, musicLoop: "whole", musicDurationMs: 93_544 });
  assert.equal(draft.musicLoop, "whole");
  assert.equal(draft.musicDurationMs, 93_544);
  assert.equal(draft.lines[0].timestamp, 0);
  assert.deepEqual(draft.evidence, [{ ...script.evidence[0], timestamp: 0 }]);
  assert.throws(() => prepareStoryEdit(213, {}, { script: script.lines }), /complete script/u);
  assert.throws(() => prepareStoryEdit(213, {}, { script: { lines: [] } }), /no scenes/u);
});

test("an agent reply stages only marked text for speech and delays it until after the reveal", async () => {
  const { DirectorExtractions } = await import("../src/director-extractions.mjs");
  const line = { timestamp: 0, X: "agent", Y: "nate", L: "english", C: "chat", caption: "agent-stream",
    M: "Here is the context. ⟦**The tests passed.**⟧ Those are the [results](https://example.test)." };
  const script = prepareStoryEdit(213, {}, { script: { lines: [line] } });
  const story = new DirectorStory(null, null, null, null);
  story.entries = (kind) => cast[kind];
  const { scenes } = story.preview(213, script);
  let manifest;
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true });
  try {
    await DirectorExtractions.prototype.prepareStory.call({
      database: { prepare: () => ({ run() {} }) }, recordEvent() {},
      r2: { signUpload: async (key) => ({ url: key }), signDownload: async (key) => key },
      async submit(_id, _input, spec) { manifest = spec; },
    }, { id: 1, input: { story: script, scenes, marks: [], narration: true, requestId: "test", orientation: "landscape",
      keys: { video: "video", cover: "cover", receipt: "receipt" } }, icons: new Map() }, { speech: {
      async synthesize(text) {
        assert.equal(text, "The tests passed.");
        return { bytes: Buffer.alloc(16), durationMs: 2200 };
      },
    } });
  } finally { globalThis.fetch = fetch; }
  const [scene] = manifest.render.scenes;
  assert.equal(scene.message, "Here is the context. The tests passed. Those are the results.");
  assert.ok(scene.voiceStartMs > 350);
  assert.ok(scene.endMs >= scene.voiceStartMs + 2200);
});

test("pacing preserves dense terminal output and reserves time for chat and interaction cards", () => {
  const pacing = { minimumCutMs: 1200, fastCps: 100, slowCps: 20 };
  const output = Array.from({ length: 10 }, () => "x".repeat(50)).join("\n");
  const base = { X: "terminal", Y: "viewer", L: "english", C: "terminal" };
  const script = { lines: [
    { ...base, timestamp: 0, caption: "terminal-output", M: output },
    { ...base, timestamp: 2000, caption: "message", M: "a".repeat(60) },
    { ...base, timestamp: 3500, caption: "code-rain", M: "done" },
  ], coverMs: 2100 };
  const draft = prepareStoryEdit(1, {}, { script, pacing, alternating: true, keepCover: true });
  assert.deepEqual(draft.lines.map(({ timestamp }) => timestamp), [0, 5834, 9634]);
  assert.equal(draft.lines[0].M, output);
  assert.equal(draft.durationMs, 11634);
  assert.equal(draft.coverMs, 5934);
  assert.deepEqual(draft.pacing, pacing);
});

test("Director times and rekeys a trimmed selection using only the highlighted source speech", () => {
  const track = { kind: "speech", fileId: 6, revision: 3, data: { segments: [{
    startMs: 1000, endMs: 9000, text: "First important last", words: [
      { word: "First", startMs: 1000, endMs: 3800 },
      { word: " important", startMs: 4000, endMs: 5100 },
      { word: " last", startMs: 5200, endMs: 9000 },
    ],
  }] } };
  const line = { X: "nate", Y: "viewer", L: "english", C: "spoken_audio" };
  const source = { trackId: 4, trackRevision: 3, fileId: 6, ms: 1000, endMs: 9000 };
  const script = { durationMs: 9_000_000, coverMs: 1_000_000, musicFileId: 10, lines: [
    { ...line, timestamp: 2_100_000, M: "First ⟦important⟧ last", caption: "guitar-string-v2" },
    { ...line, timestamp: 8_755_000, M: "That was the result.", caption: "message", highlight: true },
  ], evidence: [
    { timestamp: 1800, kind: "authored", source: null },
    { timestamp: 2_100_000, kind: "observed", source },
  ] };
  const draft = prepareStoryEdit(213, { read: (contentId, trackId) => {
    assert.deepEqual([contentId, trackId], [213, 4]);
    return track;
  } }, { script, alternating: true, musicFileId: 12, musicLoop: { startMs: 500, endMs: 5500 } });
  assert.deepEqual(draft.lines.map(({ timestamp, M }) => [timestamp, M]),
    [[0, "First ⟦important⟧ last"], [3100, "That was the result."]]);
  assert.deepEqual(draft.evidence, [{ timestamp: 0, kind: "observed", source }]);
  assert.equal(draft.durationMs, 6200);
  assert.equal(draft.coverMs, 0);
  assert.equal(draft.musicFileId, 12);
  assert.deepEqual(draft.musicLoop, { startMs: 500, endMs: 5500 });
  assert.equal(draft.lines[1].highlight, true);
  assert.throws(() => prepareStoryEdit(213, {}, { script: { ...script, evidence: [] } }), /timed speech evidence/);
});

test("Git patch additions are distinct from illustrative code in a reply", () => {
  const patch = ['diff --git a/example.ts b/example.ts', '--- a/example.ts', '+++ b/example.ts',
    '@@ -1 +1 @@', '-let count = 0;', '+let count = 1;'].join("\n");
  const event = importedStoryBlocks({ id: 1, revision: 1, kind: "terminal", data: { text: `$ git log -p\n${patch}` } }, 5).find(({ kind }) => kind === "code");
  assert.equal(event.language, "TypeScript");
  assert.equal(event.text, "let count = 1;");
  assert.equal(event.inferred, true);
  const example = importedStoryBlocks({ id: 2, revision: 1, kind: "chat",
    data: { text: "Codex:\n\x60\x60\x60javascript\nlet code = 1;\n\x60\x60\x60" } }, 5);
  assert.deepEqual(example.map(({ kind }) => kind), ["code-example"]);
});

test("recorded RGB typing matches reconstructed text and skips erased input in the example", async () => {
  const events = [65, 88, 8, 66, 13].map((vk, index) => ({
    type: "key_down", elapsedUs: 1500000 + index * 110000, data: { vk },
  }));
  const entries = await storyKeyboardEntries({ keyboardWorkingEvents: async () => events }, { data: {} });
  assert.deepEqual(storyKeyCues(entries, 1, "ab"), [{ text: "a", startMs: 0 }, { text: "b", startMs: 330 }]);
  assert.equal(storyKeyCues(entries, 1, "ax"), null);
});

test("a named Codex transcript gives an otherwise generic assistant label a stable character", () => {
  const characters = [...cast.characters, member("second", "Codex 2")];
  const track = { id: 9, revision: 2, label: "Codex 2 transcript", kind: "chat", data: {},
    originalText: "Assistant:\nI updated the UI." };
  const events = importedStoryBlocks(track, 5, characters);
  assert.equal(events[0].authorId, "second");
  assert.equal(draftRecordedStory({ cast: { ...cast, characters }, events, notices: [] }).draft.lines[0].X, "second");
});

test("Codex Markdown identifies prompts and replies without reading tool activity as a chat turn", () => {
  const track = { id: 232, revision: 1, label: "Codex Agent", kind: "chat", data: {}, originalText: [
    "# Update Director", "",
    "> Check the output.", "",
    "<details><summary>2 previous messages</summary>", "",
    "> I’ll check.", ">",
    "> <details><summary>Ran a command</summary>", "> - Ran a command", "> </details>",
    "</details>", "",
    "Director now shows time as `m:ss.xxx`.", "",
    "Harmony analysis now runs on demand.", "",
    "The build passed.",
  ].join("\n") };
  const events = importedStoryBlocks(track, 602, cast.characters);
  assert.deepEqual(events.map(({ kind, authorId, source, text }) => [kind, authorId, source.line, text]), [
    ["prompt", "nate", 3, "Check the output."],
    ["reply", "agent", 7, "I’ll check."],
    ["reply", "agent", 14, "Director now shows time as `m:ss.xxx`."],
    ["reply", "agent", 16, "Harmony analysis now runs on demand."],
    ["reply", "agent", 18, "The build passed."],
  ]);
  assert.ok(events.every(({ recordingMs }) => recordingMs == null));
  const { draft } = draftRecordedStory({ cast, events, notices: [] });
  assert.deepEqual(draft.lines.slice(-2).map(({ X, Y, C }) => [X, Y, C]), [["agent", "nate", "chat"], ["agent", "nate", "chat"]]);
});

test("livestream chat recognizes the host and groups other handles under one character", () => {
  const characters = [member("nate", "Nate", ["human", "@timev3tech"]), ...cast.characters.slice(1)];
  const imported = importedStoryBlocks({ id: 7, revision: 1, label: "YouTube Livestream Chat", kind: "chat", data: {},
    originalText: "@viewer_one\n\u200b\n\n#1\n\u200bHi!\n\n@timev3tech\nHello there.\n\n@another_viewer\nGood morning." }, 5, characters);
  const { draft, notices } = draftRecordedStory({ cast: { ...cast, characters }, events: imported, notices: [] });
  assert.deepEqual(draft.lines.map(({ X, M, Y, senderLabel }) => [X, M, Y, senderLabel]),
    [["livestream_chatters", "Hi!", "viewer", "@viewer_one"], ["nate", "Hello there.", "viewer", "@timev3tech"],
      ["livestream_chatters", "Good morning.", "viewer", "@another_viewer"]]);
  assert.doesNotMatch(notices.join("\n"), /character aliases|Unresolved registry/u);
  assert.ok(draft.lines.every(({ C, caption }) => C === "livestream_chat" && caption === "livestream-chat"));
});

test("named terminal transcripts share a character with separate names in preview and render staging", async () => {
  const events = ["Hostwinds Server", "WSL Server"].flatMap((title, index) => importedStoryBlocks({
    id: 230 + index, revision: 1, label: title, kind: "terminal", data: {}, originalText: "$ pwd\n/home/user",
  }, 5, cast.characters));
  const script = draftRecordedStory({ cast, events, notices: [] }).draft;
  assert.deepEqual(script.lines.map(({ X, senderLabel }) => [X, senderLabel]),
    [["terminal", "Hostwinds Server"], ["terminal", "WSL Server"]]);
  const story = new DirectorStory(null, null, null, null);
  story.entries = (kind) => kind === "characters"
    ? [...cast.characters, { ...member("terminal", "Terminal"), system: true }] : cast[kind];
  const { scenes } = story.preview(213, script);
  assert.deepEqual(scenes.map(({ sender }) => [sender.id, sender.name]),
    [["terminal", "Hostwinds Server"], ["terminal", "WSL Server"]]);
  const { DirectorExtractions } = await import("../src/director-extractions.mjs");
  let spec;
  await DirectorExtractions.prototype.prepareStory.call({
    database: { prepare: () => ({ run() {} }) },
    r2: { signUpload: async (key) => ({ url: key }) },
    async submit(_id, _input, manifest) { spec = manifest; },
  }, { id: 1, input: { story: script, scenes, marks: [], requestId: "test", orientation: script.orientation,
    keys: { video: "video", cover: "cover", receipt: "receipt" } }, icons: new Map() }, {});
  assert.deepEqual(spec.render.scenes.map(({ sender, senderLabel }) => [sender.name, senderLabel]),
    [["Hostwinds Server", "Hostwinds Server"], ["WSL Server", "WSL Server"]]);
});

test("keyboard text is grouped by reconstructed entry and uses the active window for the recipient", async () => {
  const characters = [...cast.characters, member("editor", "VS Code")];
  const track = { id: 7, revision: 1, kind: "keyboard", data: { textEntries: [
    { id: 4, text: "Typed text", startUs: 1800000, window: { app: "Code.exe", title: "project - Visual Studio Code" } },
    { id: 5, text: "Other text", startUs: 2700000, window: { app: "Unknown" } },
  ] } };
  const packet = await recordedStoryPacket({ id: 1, primaryFileId: 5 }, {
    organizer: { directorFiles: () => [], getDirectorPlan: () => ({}) },
    tracks: { recordingStoryTracks: () => [track], read: () => track },
    entries: (kind) => ({ ...cast, characters })[kind],
  });
  const { draft } = draftRecordedStory(packet);
  assert.deepEqual(draft.lines.map(({ X, M, Y }) => [X, M, Y]),
    [["nate", "Typed text", "editor"], ["nate", "Other text", "unidentified"]]);
  assert.deepEqual(draft.evidence.map(({ source }) => source.entryId), [4, 5]);
});

test("the backbone merge keeps both chat orders and leaves timeline gaps unclaimed without evidence", () => {
  const first = { text: "Design the dashboard filter layout", kind: "speech" };
  const second = { text: "Verify the calendar projection fixture", kind: "typing" };
  const third = { text: "Record the final animation walkthrough", kind: "speech" };
  const a = [
    { text: "Design the dashboard filter layout", kind: "prompt" },
    { text: "Yes, please proceed.", kind: "reply" },
    { text: "Record the final animation walkthrough", kind: "reply" },
    { text: "The stream is over.", kind: "reply" },
  ];
  const b = [
    { text: "I opened a different discussion.", kind: "prompt" },
    { text: "Verify the calendar projection fixture", kind: "reply" },
  ];
  const c = [{ text: "Greetings from Iceland!", kind: "livestream-chat" }];
  const result = mergeStoryChats([first, second, third], [a, b, c]);
  assert.deepEqual(result.events, [first, a[0], second, ...b, third, ...a.slice(1), ...c]);
  assert.deepEqual([result.matched, result.bySequence, result.withoutMatch], [3, 2, 2]);
});

test("a conflicting chat match cannot reorder messages or the backbone", () => {
  const early = { text: "Check the calendar overlay", kind: "speech" };
  const late = { text: "Inspect the keyboard synchronization settings", kind: "speech" };
  const chat = [late, early].map(({ text }) => ({ text, kind: "reply" }));
  const result = mergeStoryChats([early, late], [chat]);
  assert.deepEqual(result.events.filter((event) => event.kind === "speech"), [early, late]);
  assert.deepEqual(result.events.filter((event) => event.kind === "reply"), chat);
  assert.equal(result.matched, 1);
});

test("the selected range bounds the backbone and imported transcripts ignore legacy placements", async () => {
  const tracks = [
    { id: 8, fileId: 6, revision: 1, kind: "speech", data: { recording: { fileId: 5, audioStartMs: 0 }, segments: [
      { startMs: 100, endMs: 1800, text: "Speech before the selected range.", words: [] },
      { startMs: 2500, endMs: 4100, text: "Inspect the checkout preview layout", words: [] },
    ] } },
    { id: 9, revision: 1, label: "Codex", kind: "chat", data: {},
      originalText: "You:\nInspect the checkout preview layout\nAssistant:\nThe preview layout is ready." },
    { id: 10, revision: 1, label: "Terminal", kind: "terminal", data: {}, originalText: "$ npm test\nTests passed." },
  ];
  const packet = await recordedStoryPacket({ id: 1, primaryFileId: 5 }, {
    organizer: {
      directorFiles: () => [{ fileId: 6 }],
      getDirectorPlan: () => ({ plan: { studio: { cleanup: { recordingFileId: 5, transcripts: [
        { trackId: 9, revision: 1, placements: [{ line: 1, endLine: 2, sourceUs: 300000, reviewed: true }] },
        { trackId: 10, revision: 1, placements: [{ line: 1, endLine: 2, sourceUs: 300000, reviewed: true }] },
      ] } } } }),
    },
    tracks: { recordingStoryTracks: () => tracks, read: (_, id) => tracks.find((track) => track.id === id) },
    entries: (kind) => cast[kind],
  }, { fromMs: 2000, toMs: 4500 });
  const { draft } = draftRecordedStory(packet);
  assert.deepEqual(draft.lines.map(({ M }) => M), [
    "Inspect the checkout preview layout", "Inspect the checkout preview layout", "The preview layout is ready.", "$ npm test\nTests passed.",
  ]);
  assert.deepEqual(draft.evidence.map(({ source }) => [source.trackId, source.ms]), [[8, 2500], [9, null], [9, null], [10, null]]);
  assert.equal(draft.lines[0].C, "spoken_audio");
  assert.equal(draft.lines[0].caption, "guitar-string-v2");
  assert.ok(packet.cast.channels.some(({ id, name }) => id === "spoken_audio" && name === "Spoken audio"));
});

test("submitted andaction markers put shell, chat, and plain text on the recording clock", async () => {
  const keyboard = { id: 1, revision: 1, kind: "keyboard", data: { textEntries: [
    { id: 1, text: "andaction01", startUs: 1_000_000, endUs: 2_000_000, boundary: "enter" },
    { id: 2, text: "andaction02", startUs: 3_000_000, endUs: 4_000_000, boundary: "enter" },
    { id: 3, text: "andaction", startUs: 5_000_000, endUs: 6_000_000, boundary: "enter" },
    { id: 4, text: "andaction duplicate", startUs: 6_000_000, endUs: 7_000_000, boundary: "enter" },
    { id: 5, text: "andaction duplicate", startUs: 7_000_000, endUs: 8_000_000, boundary: "enter" },
  ] } };
  const tracks = [
    { id: 2, revision: 1, kind: "terminal", label: "Bash", data: {}, originalText: [
      "nate@host:~/repo$ andaction01",
      "[2026-12-17T10:03:45.485Z]",
      "andaction: command not found",
      "nate@host:~/repo$ git status",
      "[2026-12-17T10:03:47.225Z]",
      "Changes ready.",
    ].join("\n") },
    { id: 3, revision: 1, kind: "chat", label: "Codex", data: {}, originalText: [
      "[11:59:59 PM] You: andaction02",
      "[12:00:01 AM] Assistant: The change is ready.",
    ].join("\n") },
    { id: 4, revision: 1, kind: "text", data: {}, originalText: "[08:00:00] andaction\n[08:00:01] Demo begins." },
    { id: 5, revision: 1, kind: "chat", data: {}, originalText: "[08:00:00] andaction duplicate\n[08:00:01] Ambiguous." },
    keyboard,
  ];
  const build = (range) => recordedStoryPacket({ id: 1, primaryFileId: 5 }, {
    organizer: { directorFiles: () => [], getDirectorPlan: () => ({ plan: { studio: { keyboard: {
      trackId: 1, recordingFileId: 5, first: { sourceUs: 10_000_000, keyboardUs: 0 },
    } } } }) },
    tracks: { recordingStoryTracks: () => tracks, read: (_, id) => tracks.find((track) => track.id === id) },
    entries: (kind) => cast[kind],
  }, range);
  const packet = await build();
  const { draft } = draftRecordedStory(packet);
  assert.deepEqual(draft.evidence.map(({ source }) => [source.trackId, source.ms, source.line]),
    [[2, 13740, 4], [3, 16000, 2], [4, 17000, 2], [5, null, 1]]);
  assert.match(packet.events[0].text, /git status/u);
  assert.equal(packet.events[1].text, "The change is ready.");
  assert.equal(packet.events[2].text, "Demo begins.");
  assert.ok(packet.notices.includes("Synchronized Bash using andaction01."));
  assert.deepEqual((await build({ fromMs: 14000, toMs: 17000 })).events.map(({ source }) => source.trackId), [3, 5]);
});

test("YouTube replay times stay fixed while markers check the clock and anchor untimed chats", async () => {
  const row = (ms, name, ...runs) => JSON.stringify({
    replayChatItemAction: { videoOffsetTimeMsec: String(ms), actions: [
      { addChatItemAction: { item: { liveChatTextMessageRenderer: {
        authorName: { simpleText: name }, message: { runs },
      } } } },
    ] },
  });
  const tracks = [
    { id: 1, revision: 1, kind: "chat", label: "Replay", data: {}, originalText: [
      row(250, "@viewer", { text: "Hello " }, { emoji: { shortcuts: ["👋"] } }),
      row(2300, "Nate", { text: "andaction02" }),
      row(3500, "Nate", { text: "Welcome!" }),
    ].join("\n") },
    { id: 2, revision: 1, kind: "chat", label: "Codex", data: {},
      originalText: "You: andaction03\nAssistant: Ready when you are." },
    { id: 3, revision: 1, kind: "keyboard", data: { textEntries: [
      { id: 1, boundary: "enter", text: "andaction02", endUs: 2_000_000 },
      { id: 2, boundary: "enter", text: "andaction03", endUs: 3_000_000 },
    ] } },
  ];
  const build = (keyboard) => recordedStoryPacket({ id: 1, primaryFileId: 5 }, {
    organizer: { directorFiles: () => [], getDirectorPlan: () => ({ plan: { studio: { keyboard } } }) },
    tracks: { recordingStoryTracks: () => tracks, read: (_, id) => tracks.find((track) => track.id === id), keyboardWorkingEvents: async () => [] },
    entries: (kind) => cast[kind],
  });
  const packet = await build({ trackId: 3, recordingFileId: 5, first: { sourceUs: 0, keyboardUs: 0 } });
  const { draft } = draftRecordedStory(packet);
  assert.deepEqual(draft.lines.map(({ M, X, senderLabel }) => [M, X, senderLabel]), [
    ["Hello 👋", "livestream_chatters", "@viewer"],
    ["Ready when you are.", "agent", undefined],
    ["Welcome!", "nate", "Nate"],
  ]);
  assert.deepEqual(draft.evidence.map(({ source }) => [source.line, source.ms]), [[1, 250], [2, null], [3, 3500]]);
  assert.ok(packet.notices.includes("YouTube sync check for Replay. andaction02 is 300 ms after keyboard Enter."));
  assert.deepEqual((await build()).events.filter(({ kind }) => kind === "livestream-chat").map(({ recordingMs }) => recordingMs), [250, 3500]);
});

test("untimed chat matches Enter and Whisper in its selected window alongside explicit markers", async () => {
  const typed = "Make the audit list sortable";
  const spoken = "Explain the cache refresh behavior";
  const code = { app: "browser.exe", title: "Project chat" };
  const other = { app: "terminal.exe", title: "Terminal" };
  const tracks = [
    { id: 1, fileId: 6, revision: 1, kind: "speech", data: { recording: { fileId: 5, audioStartMs: 0 }, segments: [
      { startMs: 100, endMs: 900, text: spoken, words: [] },
      { startMs: 4100, endMs: 4300, text: "Still typing.", words: [] },
      { startMs: 5500, endMs: 6300, text: spoken, words: [] },
    ] } },
    { id: 2, revision: 1, kind: "keyboard", data: { textEntries: [
      { id: 1, startUs: 1_000_000, endUs: 1_500_000, boundary: "enter", text: typed, window: other },
      { id: 2, startUs: 3_300_000, endUs: 4_600_000, boundary: "enter", text: typed, window: code },
      { id: 3, startUs: 5_100_000, endUs: 5_200_000, boundary: "enter", text: "andaction01", window: code },
    ] } },
    { id: 3, revision: 1, kind: "chat", label: "Project chat", data: { focus: { keyboardTrackId: 2, window: code } }, originalText: [
      `You: ${typed}`, "Assistant: I changed the sort order.",
      "You: andaction01", `You: ${spoken}`, "Assistant: The refresh runs once a minute.",
    ].join("\n") },
  ];
  const packet = await recordedStoryPacket({ id: 1, primaryFileId: 5 }, {
    organizer: { directorFiles: () => [{ fileId: 6 }], getDirectorPlan: () => ({ plan: { studio: { keyboard: {
      trackId: 2, recordingFileId: 5, first: { sourceUs: 0, keyboardUs: 0 },
    } } } }) },
    tracks: {
      recordingStoryTracks: () => tracks,
      read: (_, id) => tracks.find((track) => track.id === id),
      keyboardWorkingEvents: async () => [
        { type: "window_initial", elapsedUs: 0, data: other },
        { type: "window_focus_change", elapsedUs: 2_000_000, data: code },
        { type: "window_focus_change", elapsedUs: 8_000_000, data: other },
      ],
    },
    entries: (kind) => cast[kind],
  });
  assert.deepEqual(packet.events.map(({ kind, text }) => [kind, text]), [
    ["speech", spoken], ["typing", typed], ["typing", typed], ["speech", "Still typing."],
    ["prompt", typed], ["reply", "I changed the sort order."], ["speech", spoken], ["prompt", spoken],
    ["reply", "The refresh runs once a minute."],
  ]);
  assert.ok(packet.events.filter(({ kind }) => kind === "prompt" || kind === "reply").every(({ source }) => source.ms == null));
});

test("speech anchors exclude words outside the selected window and inside keyboard privacy ranges", () => {
  const target = { app: "browser.exe", title: "Project chat" };
  const events = [
    { type: "window_initial", elapsedUs: 1_000_000, data: target },
    { type: "key_down", elapsedUs: 3_500_000 },
    { type: "window_focus_change", elapsedUs: 5_000_000, data: { app: "Browser.exe" } },
  ];
  const intervals = transcriptFocusIntervals(events, {
    windows: [], ranges: [{ startUs: 2_000_000, endUs: 3_000_000 }], excludeMessaging: false,
  }, { at: (us) => us }, target);
  assert.deepEqual(intervals, [{ startMs: 1000, endMs: 2000 }, { startMs: 3500, endMs: 5000 }]);
  const words = [
    { startMs: 900, endMs: 1100, word: "Outside" },
    { startMs: 1200, endMs: 1400, word: " Check" },
    { startMs: 2100, endMs: 2800, word: " private" },
    { startMs: 3600, endMs: 4100, word: " progress" },
  ];
  assert.deepEqual(focusedSpeechAnchors([{ startMs: 900, endMs: 4100, text: "Outside Check private progress", words }], 0, intervals),
    [{ text: "Check", recordingMs: 1400 }, { text: "progress", recordingMs: 4100 }]);
});

test("a captured window group follows title changes and can filter by a shared title portion", () => {
  const group = { app: "WindowsTerminal", title: "user@local: ~/code/time-v3", handle: 10, processId: 20 };
  const alternate = { ...group, title: "user@local: ~/code/time-v3/awim" };
  const events = [
    { type: "window_initial", elapsedUs: 0, data: group },
    { type: "window_title_change", elapsedUs: 1000, data: alternate },
    { type: "window_title_change", elapsedUs: 2000, data: { ...alternate, title: "user@local: ~" } },
    { type: "window_focus_change", elapsedUs: 3000, data: { ...group, handle: 11 } },
    { type: "window_focus_change", elapsedUs: 4000, data: { ...group, processId: 21 } },
    { type: "window_focus_change", elapsedUs: 5000, data: group },
    { type: "session_end", elapsedUs: 6000 },
  ];
  const clock = { at: (us) => us };
  assert.deepEqual(transcriptFocusIntervals(events, null, clock, group), [{ startMs: 0, endMs: 3 }, { startMs: 5, endMs: 6 }]);
  assert.deepEqual(transcriptFocusIntervals(events, null, clock, { ...group, titleContains: "TIME-V3" }),
    [{ startMs: 0, endMs: 2 }, { startMs: 5, endMs: 6 }]);
});

test("an untimed terminal transcript matches command submissions in its selected window or group", async () => {
  const selected = { app: "terminal.exe", title: "Remote shell" };
  const tracks = [
    { id: 1, revision: 1, kind: "keyboard", data: { textEntries: [
      { id: 1, startUs: 1000, endUs: 5000, boundary: "enter", text: "git status", window: selected },
      { id: 2, startUs: 10000, endUs: 15000, boundary: "enter", text: "git status", window: { ...selected, title: "Local shell" } },
    ] } },
    { id: 2, revision: 1, kind: "terminal", label: "Server log", data: { focus: { keyboardTrackId: 1, window: selected } },
      originalText: "$ git status\nWorking tree clean." },
  ];
  const group = { ...selected, title: "Shell", handle: 10, processId: 100, titleContains: "remote" };
  const keyboardEvents = [
    { type: "window_initial", elapsedUs: 0, data: { ...group, title: selected.title } },
    { type: "window_focus_change", elapsedUs: 9000, data: { ...group, title: selected.title, handle: 11 } },
    { type: "session_end", elapsedUs: 16000 },
  ];
  const services = {
    organizer: { directorFiles: () => [], getDirectorPlan: () => ({ plan: { studio: { keyboard: {
      trackId: 1, recordingFileId: 5, first: { sourceUs: 0, keyboardUs: 0 },
    } } } }) },
    tracks: { recordingStoryTracks: () => tracks, read: (_, id) => tracks.find((track) => track.id === id),
      keyboardWorkingEvents: async () => keyboardEvents },
    entries: (kind) => cast[kind],
  };
  for (const window of [selected, group]) {
    tracks[1].data.focus.window = window;
    const packet = await recordedStoryPacket({ id: 1, primaryFileId: 5 }, services);
    assert.deepEqual(packet.events.map(({ kind, source }) => [kind, source.ms]), [
      ["typing", 1], ["terminal", null], ["typing", 10],
    ]);
  }
});

test("verbose drafts export one script without message, line-count or runtime truncation", () => {
  const longReply = "a".repeat(4100);
  const events = Array.from({ length: 625 }, (_, index) => ({
    kind: "reply", text: index === 18 ? longReply : `Message ${index}`, label: "Codex", recordingMs: (index + 1) * 1000,
    source: { fileId: 6, ms: (index + 1) * 1000, trackId: 2, trackRevision: 1 },
  }));
  events.push({ kind: "unattributed-chat", text: "Unplaced ⟦literal⟧ retained", recordingMs: null,
    source: { fileId: 6, ms: null, trackId: 2, trackRevision: 1, line: 82 } });
  const { draft } = draftRecordedStory({ cast, notices: [], events });
  assert.equal(draft.lines.length, 626);
  assert.ok(draft.durationMs > 480000);
  assert.equal(draft.lines[0].timestamp, 0);
  assert.equal(draft.lines[18].M, longReply);
  assert.equal(draft.lines.at(-2).M, "Message 624");
  assert.equal(draft.lines.at(-1).M, "Unplaced ⟦⟦literal⟧⟧ retained");
  assert.equal(draft.evidence.at(-1).source.ms, null);
});

test("a long typed entry remains intact and can still use an excerpt with exact recorded key timing", () => {
  const text = "a".repeat(320) + "bc";
  const { draft } = draftRecordedStory({ cast, notices: [], events: [{ kind: "typing", text, recordingMs: 8000,
    source: { fileId: 6, ms: 8000, trackId: 2, trackRevision: 1, entryId: 5, textOffset: 2 },
  }] });
  assert.equal(draft.lines.length, 1);
  assert.equal(draft.lines[0].M, text);
  assert.equal(draft.evidence[0].source.textOffset, 2);
  const keyTimes = Array.from(`  ${text}`, (_, index) => index * 100000);
  assert.deepEqual(storyKeyCues([{ id: 5, text: `  ${text}`, keyTimes }], 5, "bc", 322),
    [{ text: "b", startMs: 0 }, { text: "c", startMs: 100 }]);
});

test("an editor's word selection uses transcript timings without copying text or guessing milliseconds", async () => {
  const { resolveStoryAudioRanges } = await import("../src/director-recorded-story.mjs");
  const source = { fileId: 6, ms: 9500, endMs: 12000, trackId: 2, trackRevision: 1 };
  const captions = ["One", "important", "measured", "phrase", "here"].map((text, index) =>
    ({ text, startMs: index * 420, endMs: index * 420 + 300 }));
  const message = "One important measured phrase here";
  const audioRanges = [{ startWord: 2, endWord: 4 }];
  const { validateStory } = await import("../src/director-story.mjs");
  const script = validateStory({ durationMs: 2000, lines: [
    { timestamp: 0, X: "nate", Y: "viewer", C: "narration", L: "english", M: message, caption: "guitar-string-v2", audioRanges },
  ], evidence: [{ timestamp: 0, kind: "observed", source }] });
  assert.equal(script.lines[0].M, message);
  assert.deepEqual(resolveStoryAudioRanges(message, captions, script.lines[0].audioRanges), [{ startMs: 420, endMs: 1560 }]);
  assert.throws(() => resolveStoryAudioRanges(message, captions.slice(0, 2), audioRanges), /no complete time range/u);
});

test("render preparation retains the full marked transcript and cuts only the selected audio", async () => {
  const { DirectorExtractions } = await import("../src/director-extractions.mjs");
  const { validateStory } = await import("../src/director-story.mjs");
  const source = { fileId: 6, ms: 9500, endMs: 12000, trackId: 2, trackRevision: 1 };
  const caption = "guitar-string-v2";
  const story = validateStory({ durationMs: 2000, lines: [
    { timestamp: 0, X: "nate", Y: "viewer", C: "narration", L: "english", M: "One ⟦important measured phrase⟧ here", caption },
  ], evidence: [{ timestamp: 0, kind: "observed", source }] });
  const words = ["One", " important", " measured", " phrase", " here"].map((word, index) =>
    ({ word, startMs: 9500 + index * 420, endMs: 9800 + index * 420 }));
  const track = { kind: "speech", fileId: 6, revision: 1, data: {
    segments: [{ startMs: 9500, endMs: 12000, text: words.map(({ word }) => word).join(""), words }],
  } };
  const scenes = [{ line: story.lines[0], caption, sender: member("nate"), receiver: member("viewer"),
    language: member("english"), channel: member("narration") }];
  const input = { story, scenes, marks: [], contentId: 1, requestId: "test", orientation: story.orientation,
    keys: { video: "video", cover: "cover", receipt: "receipt" } };
  let spec;
  await DirectorExtractions.prototype.prepareStory.call({
    tracks: { read: () => track },
    ledger: { file: () => ({ media_kind: "audio", storage_provider: "r2", storage_bucket: "files", storage_path: "recording" }) },
    r2: { bucket: "files", signDownload: async () => "source", signUpload: async (key) => ({ url: key }) },
    database: { prepare: () => ({ run() {} }) },
    async submit(_id, _input, manifest) { spec = manifest; },
  }, { id: 1, input, icons: new Map() }, {});
  const [scene] = spec.render.scenes;
  assert.equal(scene.message, "One important measured phrase here");
  assert.deepEqual(scene.speech.filter(({ emphasized }) => emphasized).map(({ text }) => text), ["important", "measured", "phrase"]);
  assert.deepEqual(spec.voiceCuts, [{ file: "voice-0-0.wav", startMs: 9920, durationMs: 1140, sourceUrl: "source" }]);
});

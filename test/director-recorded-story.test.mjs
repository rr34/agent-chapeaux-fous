import assert from "node:assert/strict";
import test from "node:test";
import { draftRecordedStory, importedStoryBlocks, storyEditorPrompt, storyKeyboardEntries, storyKeyCues } from "../src/director-recorded-story.mjs";
import { hasInteractionCard } from "../video/src/session-remotion/story-caption-spec.mjs";

const member = (id, name = id, aliases = []) => ({ id, name, aliases });
const cast = {
  characters: [member("nate", "Nate", ["human"]), member("agent", "Codex"), member("bash", "Terminal")],
  languages: [member("english"), member("typescript"), member("shell")],
  channels: [member("chat"), member("git"), member("terminal"), member("keyboard")],
};

test("a story draft keeps source time separate from interaction and caption cuts", () => {
  const track = { id: 9, revision: 2, kind: "chat", data: {},
    originalText: "You said:\nCheck the output.\n\nCodex said:\nThe build passed.\n\nChatGPT said:\nA separate conversation." };
  const placements = [{ line: 1, endLine: 3, sourceUs: 1800000, reviewed: true },
    { line: 4, endLine: 6, sourceUs: 4100000, reviewed: true },
    { line: 7, endLine: 8, sourceUs: 5100000, reviewed: true }];
  const events = importedStoryBlocks(track, placements, 5);
  const packet = { cast, events, notices: [] };
  const { draft } = draftRecordedStory(packet);
  assert.deepEqual(draft.lines.map(({ X, Y, caption }) => [X, Y, caption]),
    [["nate", "agent", "message"], ["agent", "nate", "narration-2"], ["unidentified", "nate", "narration-2"]]);
  assert.equal(draft.alternating, true);
  assert.equal(draft.narrationHighlightColor, "#72ff8f");
  assert.equal(draft.evidence[0].timestamp, 0);
  assert.equal(draft.evidence[0].source.ms, 1800);
  assert.equal(hasInteractionCard(draft.alternating, draft.lines[0].caption), true);
  assert.equal(hasInteractionCard(draft.alternating, "opening"), false);
  const editingPrompt = storyEditorPrompt(packet);
  assert.match(editingPrompt, /already in Director’s script format/u);
  assert.match(editingPrompt, /⟦return total;⟧/u);
  assert.ok(editingPrompt.endsWith(JSON.stringify(draft, null, 2)));
});

test("Git patch additions are distinct from illustrative code in a reply", () => {
  const patch = ['diff --git a/example.ts b/example.ts', '--- a/example.ts', '+++ b/example.ts',
    '@@ -1 +1 @@', '-let count = 0;', '+let count = 1;'].join("\n");
  const event = importedStoryBlocks({ id: 1, revision: 1, kind: "terminal", data: { text: `$ git log -p\n${patch}` } },
    [{ line: 1, endLine: 7, sourceUs: 3000000, reviewed: true }], 5).find(({ kind }) => kind === "code");
  assert.equal(event.language, "TypeScript");
  assert.equal(event.text, "let count = 1;");
  assert.equal(event.inferred, true);
  const example = importedStoryBlocks({ id: 2, revision: 1, kind: "chat",
    data: { text: "Codex:\n\x60\x60\x60javascript\nlet code = 1;\n\x60\x60\x60" } }, [], 5);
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
  const events = importedStoryBlocks(track, [{ line: 1, endLine: 2, sourceUs: 9000, reviewed: true }], 5, characters);
  assert.equal(events[0].authorId, "second");
  assert.equal(draftRecordedStory({ cast: { ...cast, characters }, events, notices: [] }).draft.lines[0].X, "second");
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

import assert from "node:assert/strict";
import test from "node:test";
import { captionFor, defaultMarkTypes, DirectorStory, mainStoryTimeline, nextStoryBeatCuts, storyCaptionTiming, storyChatOverlays, storyInteractionCardMs, validateMusicMarks, validateStory } from "../src/director-story.mjs";
import { storyScrollTiming } from "../video/src/session-remotion/story-caption-spec.mjs";

test("cast drafts use only explicitly chosen active characters in selection order", () => {
  const story = new DirectorStory();
  story.entries = () => [
    { id: "alice", name: "Alice" },
    { id: "bob", name: "Bob" },
    { id: "carol", name: "Carol" },
    { id: "archive", name: "Archived", archived: true },
    { id: "narrator", name: "Narrator", system: true },
  ];
  const draft = (input) => story.castDraft({ title: "Cast introduction" }, input);
  const cast = (input) => draft(input).lines.filter(({ C }) => C === "introduction").map(({ X }) => X);

  assert.deepEqual(cast({ characterIds: ["carol", "alice"] }), ["carol", "alice"]);
  assert.deepEqual(cast({ excluded: ["alice"] }), ["bob", "carol"]);
  assert.throws(() => draft({ characterIds: [] }), /Add at least one character/);
  assert.throws(() => draft({ characterIds: ["alice", "alice"] }), /distinct/);
  for (const id of ["archive", "narrator", "unknown"]) {
    assert.throws(() => draft({ characterIds: ["alice", id] }), /unavailable/);
  }
});

test("paced beat cuts leave enough room under the render limit", () => {
  const lines = [0, 1000, 2050].map((timestamp) => ({ timestamp }));
  const marks = [1150, 2000, 2170].map((ms) => ({ ms, type: "beat" }));
  const minimums = [900, 1050, 1050];
  assert.deepEqual(nextStoryBeatCuts(lines, marks, 479900, { minimums }), { cuts: [0, 1000, 2050], durationMs: 479900 });
});

test("scrolling text uses slow timing for marked rows and supports slowing the whole scene", () => {
  const { message, highlights } = storyMessagePresentation({ M: "1234567890\n⟦abcdefghij⟧\nlast" });
  const pacing = { fastCps: 100, slowCps: 20 };
  const fast = storyScrollTiming(message, highlights, "terminal-output", 1620, pacing);
  assert.equal(fast.minimumMs, 674);
  assert.deepEqual(fast.rows.map(({ startMs }) => startMs), [0, 100, 600]);
  const slow = storyScrollTiming(message, highlights, "terminal-output", 1620, pacing, "slow");
  assert.equal(slow.minimumMs, 1234);
  assert.deepEqual(slow.rows.map(({ startMs }) => startMs), [0, 500, 1000]);
});

test("cuts find the same marks on each pass through a beat-to-beat music loop", () => {
  const lines = [0, 950, 1950, 2950, 3950].map((timestamp) => ({ timestamp }));
  const marks = [{ ms: 430, type: "hard" }, { ms: 500, type: "hard" }, { ms: 1500, type: "beat" },
    { ms: 2500, type: "hard" }, { ms: 2570, type: "beat" }];
  const musicLoop = { startMs: 500, endMs: 2500 };
  const minimums = [500, 500, 500, 500, 500];
  assert.deepEqual(nextStoryBeatCuts(lines, marks, 4950, { musicLoop, minimums }).cuts, [0, 1000, 2000, 3000, 4000]);
  minimums[0] = 1050;
  assert.equal(nextStoryBeatCuts(lines, marks, 4950, { musicLoop, minimums }).cuts[1], 1050);
});
import { escapeStoryMarkup, parseStoryMarkup, storyCaptionPresentation, storyMessagePresentation, timedCodeRows } from "../video/src/session-remotion/story-emphasis.mjs";
import { captionCueText } from "../video/src/session-remotion/caption-markdown.mjs";

const line = (timestamp, C) => ({ timestamp, X: "narrator", M: "Meet the cast", Y: "viewer", L: "english", C });

test("caption Markdown keeps links, highlighted text, and captured key timing aligned", () => {
  const input = { M: "### Build\n\n- Read the ⟦**[release notes](https://example.test)**⟧.\n- Run `make test` &amp; verify." };
  const projected = storyCaptionPresentation(input);
  assert.equal(projected.message, "Build\n\n• Read the release notes.\n• Run make test & verify.");
  assert.deepEqual(projected.highlights.map(({ start, end }) => projected.message.slice(start, end)), ["release notes"]);
  assert.equal(storyMessagePresentation(input).message, input.M.replace(/[⟦⟧]/gu, ""));

  const raw = "**Hi** `there`";
  const keys = Array.from(raw, (text, index) => ({ text, startMs: index * 100 }));
  const visible = captionCueText(keys, "", storyCaptionPresentation({ M: raw }, "rgb-typing")).filter(({ text }) => text);
  assert.equal(visible.map(({ text }) => text).join(""), "Hi there");
  assert.equal(visible[0].startMs, 200);
  assert.equal(visible.find(({ text }) => text === "t").startMs, 800);
});

test("code and terminal captions remove enclosing fences and preserve literal output", () => {
  const code = '  # shell comment\n  echo "**raw**"\n  printf "<tag>"';
  assert.equal(storyCaptionPresentation({ M: `~~~bash\n${code}\n~~~` }, "terminal-output").message, code);
  assert.equal(storyCaptionPresentation({ M: code }, "code-rain").message, code);
  assert.equal(storyCaptionPresentation({ M: "### Opening title" }).message, "Opening title");
});

test("the playback plan waits for the next nearby beat and removes concurrent comments from the main timeline", () => {
  const story = validateStory({ durationMs: 6500, concurrentChannels: ["livestream_chat"], lines: [
    line(0, "title_card"), { ...line(1800, "livestream_chat"), M: "Hello!", senderLabel: "@guest" },
    line(3800, "credits"),
  ] });
  const main = mainStoryTimeline(story);
  assert.deepEqual(main.lines.map(({ timestamp }) => timestamp), [0, 1800]);
  const planned = nextStoryBeatCuts(main.lines, [1740, 1930, 2050, 4800].map((ms) => ({ ms })), main.durationMs,
    { minimums: [1800, 1500] });
  assert.deepEqual(planned, { cuts: [0, 1930], durationMs: 4800 });
  const [comment] = storyChatOverlays(story, main.indexes, planned.cuts, planned.durationMs);
  assert.deepEqual([comment.startMs, comment.endMs, comment.senderLabel], [0, 3600, "@guest"]);
});

test("a shared chat channel scrolls audience comments and keeps agent replies on the main timeline", () => {
  const story = validateStory({ durationMs: 6500, concurrentChannels: ["chat", "livestream_chat", "spoken_audio"], lines: [
    { ...line(0, "chat"), X: "codex", caption: "agent-stream", M: "The build passed." },
    { ...line(1500, "chat"), X: "livestream_chatters", caption: "livestream-chat", senderLabel: "@live", M: "Live message" },
    { ...line(2400, "chat"), X: "livestream_chatters", caption: "message", senderLabel: "@old", M: "Older message" },
    { ...line(4500, "spoken_audio"), caption: "guitar-string-v2", M: "Here are the results." },
  ] });
  const main = mainStoryTimeline(story);
  assert.deepEqual(story.concurrentChannels, ["chat", "livestream_chat"]);
  assert.deepEqual(main.indexes, [0, 3]);
  assert.deepEqual(main.lines.map(({ caption }) => caption), ["agent-stream", "guitar-string-v2"]);
  assert.deepEqual(storyChatOverlays(story, main.indexes, [0, 1500], main.durationMs).map(({ senderLabel }) => senderLabel),
    ["@live", "@old"]);
  assert.deepEqual(mainStoryTimeline({ ...story, concurrentChannels: [] }).indexes, [0, 1, 2, 3]);
});

test("interaction cards follow the configured static reading rate", () => {
  const story = { alternating: true, pacing: { readingWpm: 120 } };
  assert.equal(storyInteractionCardMs(story, "message", "Codex Nate English Spoken audio"), 2500);
  assert.equal(storyInteractionCardMs(story, "livestream-chat", "A livestream viewer"), 0);
});

test("opening and credits are ordinary script lines and can infer or override their caption", () => {
  const story = validateStory({ durationMs: 8000, lines: [line(0, "title_card"), line(4000, "credits")] });
  assert.equal(story.orientation, "landscape");
  assert.deepEqual(story.lines.map(captionFor), ["opening", "credits"]);
  assert.equal(captionFor({ ...story.lines[0], caption: "narration-1" }), "narration-1");
  assert.throws(() => validateStory({ durationMs: 8000, lines: [line(0, "title_card"), line(12, "credits")] }), /at least 34 ms/);
});

test("Narration 2 can override a story caption and saves the chosen highlight", () => {
  const story = validateStory({ durationMs: 3000, narrationHighlightColor: "#F867A1",
    lines: [{ ...line(0, "narration"), caption: "narration-2" }] });
  assert.equal(captionFor(story.lines[0]), "narration-2");
  assert.equal(story.narrationHighlightColor, "#f867a1");
});

test("editorial highlights round-trip as optional script line metadata", () => {
  const highlighted = { ...line(0, "narration"), highlight: true };
  assert.deepEqual(validateStory({ durationMs: 3000, lines: [highlighted] }).lines, [highlighted]);
  assert.throws(() => validateStory({ durationMs: 3000, lines: [{ ...highlighted, highlight: "yes" }] }), /boolean highlight/u);
});

test("one inline marker round-trips in readable JSON and adapts to the caption", () => {
  const M = "Before ⟦this fixed it⟧ after.";
  const speech = { ...line(0, "narration"), M, caption: "guitar-string-v2" };
  const source = { fileId: 2, ms: 60000, endMs: 70000, trackId: 3, trackRevision: 1 };
  const input = { durationMs: 2500, lines: [speech], evidence: [{ timestamp: 0, kind: "observed", source }] };
  assert.deepEqual(validateStory(input).lines, [speech]);
  const visual = storyMessagePresentation(speech);
  assert.equal(visual.message, "Before this fixed it after.");
  assert.equal(visual.message.slice(visual.highlights[0].start, visual.highlights[0].end), "this fixed it");
  assert.equal(visual.audioRanges, undefined);
  assert.deepEqual(storyMessagePresentation(speech, { recordedSpeech: true }).audioRanges, [{ startWord: 2, endWord: 4 }]);
  assert.deepEqual(storyMessagePresentation({ M: "⟦First⟧ ⟦second⟧" }, { recordedSpeech: true }).audioRanges,
    [{ startWord: 1, endWord: 1 }, { startWord: 2, endWord: 2 }]);
  assert.throws(() => validateStory({ ...input, lines: [{ ...speech, audioRanges: null }] }), /Audio ranges/u);

  const code = storyMessagePresentation({ M: "// 🌿\n⟦  return total;\n  // finished⟧\n}" });
  assert.equal(code.message, "// 🌿\n  return total;\n  // finished\n}");
  assert.deepEqual(timedCodeRows(code.message, code.highlights, 80, 4000).filter(({ marked }) => marked).map(({ text }) => text),
    ["  return total;", "  // finished"]);
});

test("literal brackets and regular Markdown survive captured script text", () => {
  const message = "**plain Markdown** and ⟦literal⟧, a stray ⟧, and 🌿";
  assert.deepEqual(parseStoryMarkup(escapeStoryMarkup(message)), { message, spans: [] });
  assert.throws(() => parseStoryMarkup("Before ⟦unfinished"), /Close the inline highlight/u);
  assert.throws(() => parseStoryMarkup("Before ⟦ ⟧ after"), /needs text/u);
});

test("inline highlights and selective speech audio preserve the original message and evidence", async () => {
  const { storyTextSpans, storySpeechClock, timedCodeRows } = await import("../video/src/session-remotion/story-emphasis.mjs");
  const code = Array.from({ length: 500 }, (_, i) => `  line ${i + 1}`).join("\n");
  const highlighted = { ...line(0, "terminal"), M: code, caption: "code-rain", highlights: [{ startLine: 123, endLine: 124 }] };
  const validated = validateStory({ durationMs: 8000, lines: [highlighted] });
  assert.equal(validated.lines[0].M, code);
  assert.deepEqual(validated.lines[0].highlights, highlighted.highlights);
  const spans = storyTextSpans(code, highlighted.highlights);
  assert.equal(code.slice(spans[0].start, spans[0].end), "  line 123\n  line 124\n");
  const rows = timedCodeRows(code, spans, 80, 4000);
  assert.equal(rows.length, 500);
  assert.deepEqual(rows.filter(({ marked }) => marked).map(({ text }) => text), ["  line 123", "  line 124"]);
  assert.ok(rows[123].startMs - rows[122].startMs > rows[122].startMs - rows[121].startMs);

  const source = { fileId: 2, ms: 60000, endMs: 70000, trackId: 3, trackRevision: 1 };
  const speech = { ...line(0, "narration"), caption: "guitar-string-v2", audioRanges: [{ startMs: 4000, endMs: 5000 }] };
  const input = { durationMs: 2500, lines: [speech], evidence: [{ timestamp: 0, kind: "observed", source }] };
  const result = validateStory(input);
  assert.deepEqual(result.lines[0], speech);
  assert.deepEqual(result.evidence[0].source, source);
  const clock = storySpeechClock(10000, 2000, speech.audioRanges);
  assert.deepEqual(clock.clips, [{ startMs: 4000, endMs: 5000, atMs: 444 }]);
  assert.equal(clock.at(5000) - clock.at(4000), 1000);
  assert.equal(clock.at(10000), 2000);
  assert.equal(storySpeechClock(10000, 2000, []).at(10000), 2000);
  assert.throws(() => validateStory({ ...input, lines: [{ ...speech, audioRanges: [{ startMs: 4000, endMs: 11000 }] }] }), /within the source passage/u);
});

test("hundreds of keyboard marks retain their source timestamps and custom shortcuts", () => {
  const types = [...defaultMarkTypes, { id: "rest", name: "Bass rest", key: "g" }];
  const marks = Array.from({ length: 600 }, (_, index) => ({ id: `mark-${index}`, type: "rest", ms: (599 - index) * 160 }));
  const saved = validateMusicMarks({ types, marks }, 97_000);
  assert.equal(saved.marks.length, 600);
  assert.equal(saved.marks[0].ms, 0);
  assert.equal(saved.marks.at(-1).ms, 95_840);
  assert.throws(() => validateMusicMarks({ types: [...types, { id: "duplicate", name: "Other", key: "G" }], marks }), /unique/);
});

test("old and new music sheets expose all three anchors without taking existing shortcuts", () => {
  let existing;
  const story = new DirectorStory({
    prepare: () => ({ get: () => ({ duration_ms: 1000 }) }),
    exec() {},
  }, null, null, {
    musicMarks: () => existing,
    saveMusicMarks: (_fileId, current, data) => (existing = { id: 42, revision: (current?.revision ?? 0) + 1, data }),
  });
  const ids = ({ types }) => types.map(({ id }) => id);
  assert.deepEqual(ids(story.marks(7, 23)).slice(-3), ["start", "middle", "end"]);
  const oldTypes = [...defaultMarkTypes, { id: "break", name: "Break", key: "s" }];
  const marks = [{ id: "break-one", type: "break", ms: 400 }];
  existing = { id: 42, revision: 1, data: { types: oldTypes, marks } };
  const opened = story.marks(7, 23);
  assert.deepEqual(opened.types.slice(-3), [
    { id: "start", name: "Good start point", key: "" },
    { id: "middle", name: "Good middle exclamation", key: "m" },
    { id: "end", name: "Good end point", key: "e" },
  ]);
  assert.deepEqual(opened.marks, marks);
  assert.deepEqual(existing.data.types, oldTypes);
  const saved = story.saveMarks(7, 23, { trackId: 42, revision: 1, types: oldTypes, marks });
  assert.deepEqual(saved.types, opened.types);
  assert.equal(saved.revision, 2);
});

test("music marks attract nearby cuts and leave unrelated marks and speech intact", () => {
  const lines = [0, 2000, 4100, 6000].map((timestamp) => line(timestamp, "narration"));
  const marks = [
    { ms: 200, type: "soft" }, { ms: 1880, type: "soft" }, { ms: 2120, type: "hard" },
    { ms: 2355, type: "soft" }, { ms: 4070, type: "beat" }, { ms: 5550, type: "beat" },
  ];
  assert.deepEqual(nextStoryBeatCuts(lines, marks, 8000, { minimums: [450, 450, 450, 450] }).cuts, [0, 2120, 4220, 6120]);
  assert.deepEqual(nextStoryBeatCuts(lines, marks, 8000, { minimums: [2190, 450, 450, 450] }).cuts, [0, 2355, 4265, 6165]);
});

test("Narration 1 follows measured word timing while retaining the complete phrase", () => {
  const text = "Meet the cast.";
  const words = ["Meet", "the", "cast"].map((word, i) => ({ word, startMs: i * 200, endMs: (i + 1) * 200 }));
  const caption = storyCaptionTiming(text, words);
  assert.equal(caption.pieces.join(""), text);
  assert.deepEqual(caption.timings.map(({ piece, startMs }) => [piece, startMs]), [[0, 0], [2, 200], [4, 400]]);
});

test("spoken cue pairs and hindsight phrases produce reviewable recording ranges", async () => {
  const { directorClipMarkers } = await import("../src/director-clip-markers.mjs");
  const text = "start short try the feature end short mark video the last three seconds";
  const words = text.split(" ").map((word, i) => ({ word, startMs: 5000 + i * 400, endMs: 5250 + i * 400 }));
  const track = { kind: "speech", id: 1, revision: 1, data: {
    recording: { fileId: 7, audioStartMs: 1000 }, segments: [{ text, startMs: 5000, endMs: 11000, words }],
  } };
  const clips = directorClipMarkers(track, 7, 20000, {
    startPhrase: "start short", endPhrase: "end short", hindsightPhrase: "mark video",
  });
  assert.deepEqual(clips.map(({ source }) => source), [
    { fileId: 7, startMs: 6650, endMs: 8000 },
    { fileId: 7, startMs: 5800, endMs: 8800 },
  ]);
});

test("the cast can use a quoted icon and retain its linked image", () => {
  let row = { entry_key: "pg", name: "PostgreSQL", description: null, aliases_json: '["Postgres"]',
    icon_file_id: 72, archived: 0, revision: 3, quote_icon: 0 };
  const database = {
    exec() {},
    prepare(sql) {
      if (sql.startsWith("SELECT entry_key")) return { get: () => ({ entry_key: "narrator" }) };
      if (sql.startsWith("SELECT * FROM show_characters ORDER BY")) return { all: () => [row] };
      if (sql.startsWith("SELECT * FROM show_characters WHERE")) return { get: () => row };
      if (sql.includes("quote_icon = VALUES(quote_icon)")) return {
        run(id, name, description, aliases, iconFileId, archived, revision, quoteIcon) {
          row = { entry_key: id, name, description, aliases_json: aliases,
            icon_file_id: iconFileId, archived, revision, quote_icon: quoteIcon };
        },
      };
      throw new Error(sql);
    },
  };
  const story = new DirectorStory(database, null, { append() {} });
  story.seed = () => {};
  story.icon = (id) => assert.equal(id, 72);
  assert.equal(story.entries("characters")[0].quoteIcon, false);
  const [quoted] = story.updateRegistry("characters", [{ id: "pg", revision: 3, quoteIcon: true }]).entries;
  assert.equal(quoted.quoteIcon, true);
  assert.equal(quoted.iconFileId, 72);
  const [edited] = story.updateRegistry("characters", [{ id: "pg", revision: 4, description: "Database" }]).entries;
  assert.equal(edited.quoteIcon, true);
  const [image] = story.updateRegistry("characters", [{ id: "pg", revision: 5, quoteIcon: false }]).entries;
  assert.equal(image.quoteIcon, false);
  assert.equal(image.iconFileId, 72);
  assert.throws(() => story.updateRegistry("characters", [{ id: "pg", revision: 6, quoteIcon: "yes" }]), /true or false/);
});

test("the Agent exposes the same registry operations as Director", async () => {
  const { ToolRegistry } = await import("../src/tools/registry.mjs");
  const { registerDirectorStoryTools } = await import("../src/tools/director-story-tools.mjs");
  const registry = new ToolRegistry();
  registerDirectorStoryTools(registry, {
    find: () => ({ entries: [], nextOffset: null }),
    updateRegistry: (kind, entries) => {
      assert.equal(kind, "characters");
      assert.deepEqual(entries, [{ id: "codex", name: "Codex", revision: 0, quoteIcon: true }]);
      return { entries: [] };
    },
  });
  assert.deepEqual(await registry.execute("show_registry_find", { kind: "characters" }), { entries: [], nextOffset: null });
  assert.deepEqual(await registry.execute("show_registry_save", {
    kind: "characters", entries: [{ id: "codex", name: "Codex", revision: 0, quoteIcon: true }],
  }), { entries: [] });
});

test("a file-owned metadata track holds all music mark types and advances its revision", async () => {
  const { DirectorTracks } = await import("../src/director-tracks.mjs");
  const marks = { types: defaultMarkTypes, marks: [
    { type: "soft", id: "mark-one", ms: 100 },
    { type: "hard", id: "mark-two", ms: 500 },
  ] };
  let row;
  const events = [];
  const database = {
    prepare(sql) {
      if (sql.includes("INSERT INTO content_metadata_tracks")) return {
        get(fileId, data, search, importKey) {
          assert.match(sql, /'music_marks'/u);
          assert.equal(fileId, 23);
          assert.match(search, /Hard beat/u);
          assert.match(importKey, /^[a-f0-9]{64}$/u);
          row = { track_id: 42, file_id: fileId, track_kind: "music_marks", label: "Music marks", revision: 1, track_json: data };
          return row;
        },
      };
      if (sql.includes("UPDATE content_metadata_tracks")) return {
        run(data, _search, _now, id, revision) {
          assert.equal(id, 42);
          assert.equal(revision, 1);
          row = { ...row, track_json: data, revision: 2 };
          return { changes: 1 };
        },
      };
      assert.match(sql, /FROM content_metadata_tracks/u);
      return { get: () => row };
    },
  };
  const tracks = new DirectorTracks({ store: { requireReady: () => database }, ledger: { append: (event) => events.push(event) } });
  assert.equal(tracks.musicMarks(23), null);
  assert.equal(tracks.saveMusicMarks(23, null, marks).revision, 1);
  const saved = tracks.musicMarks(23);
  assert.deepEqual(saved.data, { version: 1, timebase: "audio_elapsed_ms", ...marks });
  assert.equal(tracks.saveMusicMarks(23, saved, { ...marks, marks: [] }).revision, 2);
  assert.equal(tracks.musicMarks(23).id, 42);
  assert.equal(events.length, 2);
});

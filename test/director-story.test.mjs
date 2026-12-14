import assert from "node:assert/strict";
import test from "node:test";
import { alignStoryCuts, captionFor, defaultMarkTypes, storyCaptionTiming, validateMusicMarks, validateStory } from "../src/director-story.mjs";

const line = (timestamp, C) => ({ timestamp, X: "narrator", M: "Meet the cast", Y: "viewer", L: "english", C });

test("opening and credits are ordinary script lines and can infer or override their caption", () => {
  const story = validateStory({ durationMs: 8000, lines: [line(0, "title_card"), line(4000, "credits")] });
  assert.equal(story.orientation, "landscape");
  assert.deepEqual(story.lines.map(captionFor), ["opening", "credits"]);
  assert.equal(captionFor({ ...story.lines[0], caption: "narration-1" }), "narration-1");
  assert.throws(() => validateStory({ durationMs: 8000, lines: [line(0, "title_card"), line(12, "credits")] }), /at least 34 ms/);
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

test("music marks attract nearby cuts and leave unrelated marks and speech intact", () => {
  const lines = [0, 2000, 4100, 6000].map((timestamp) => line(timestamp, "narration"));
  const marks = [
    { ms: 200, type: "soft" }, { ms: 1880, type: "soft" }, { ms: 2120, type: "hard" },
    { ms: 2355, type: "soft" }, { ms: 4070, type: "beat" }, { ms: 5550, type: "beat" },
  ];
  assert.deepEqual(alignStoryCuts(lines, marks, 8000), [0, 2120, 4070, 6000]);
  assert.deepEqual(alignStoryCuts(lines, marks, 8000, { narrationMs: [2190, 0, 0, 0] }), [0, 2000, 4070, 6000]);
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

test("the Agent exposes the same registry operations as Director", async () => {
  const { ToolRegistry } = await import("../src/tools/registry.mjs");
  const { registerDirectorStoryTools } = await import("../src/tools/director-story-tools.mjs");
  const registry = new ToolRegistry();
  registerDirectorStoryTools(registry, {
    find: () => ({ entries: [], nextOffset: null }),
    updateRegistry: (kind, entries) => {
      assert.equal(kind, "characters");
      assert.deepEqual(entries, [{ id: "codex", name: "Codex", revision: 0 }]);
      return { entries: [] };
    },
  });
  assert.deepEqual(await registry.execute("show_registry_find", { kind: "characters" }), { entries: [], nextOffset: null });
  assert.deepEqual(await registry.execute("show_registry_save", {
    kind: "characters", entries: [{ id: "codex", name: "Codex", revision: 0 }],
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

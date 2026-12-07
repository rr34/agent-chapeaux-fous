import assert from "node:assert/strict";
import { test } from "node:test";
import { splitDirectorTranscript, suggestDirectorPlacements } from "../src/director-cleanup.mjs";
import { keyboardClock } from "../src/director-keyboard-clock.mjs";
import { validateDirectorStudio } from "../src/director-plan.mjs";
import { DirectorTracks } from "../src/director-tracks.mjs";

const studio = {
  orientation: "portrait", opening: "", credits: "", hook: "", trackIds: [],
  keyboard: {
    trackId: 8, trackRevision: 3, recordingFileId: 5,
    first: { keyboardUs: 10_000_000, sourceUs: 2_000_000 },
    last: { keyboardUs: 30_000_000, sourceUs: 22_020_000 },
  },
};
const chat = {
  id: 11, revision: 1, kind: "chat", data: {},
  originalText: "You said:\nPlease inspect the Reactor migration\n\nChatGPT said:\nThe migration has already run.",
};

test("keyboard alignment preserves signed preroll and corrects drift across both anchors", () => {
  const { at } = keyboardClock(studio.keyboard);
  assert.equal(at(0), -8_010_000);
  assert.equal(at(20_000_000), 12_010_000);
  assert.equal(at(30_000_000), 22_020_000);
});

test("intermediate sync points contribute to one clock fit and must be ordered on both clocks", () => {
  const point = { keyboardUs: 20_000_000, sourceUs: 12_310_000 };
  const keyboard = { ...studio.keyboard, intermediate: [point] };
  const saved = validateDirectorStudio({ ...studio, keyboard });
  assert.deepEqual(saved.keyboard, keyboard);
  const { at, rate } = keyboardClock(saved.keyboard);
  assert.equal(rate, 1.001);
  assert.equal(at(0), -7_910_000);
  assert.equal(at(20_000_000), 12_110_000);
  assert.throws(() => validateDirectorStudio({ ...studio, keyboard: { ...keyboard, intermediate: [point, point] } }), /chronological/u);
  assert.throws(() => validateDirectorStudio({ ...studio, keyboard: {
    ...keyboard, intermediate: [{ ...point, sourceUs: 1_900_000 }],
  } }), /chronological/u);
});

test("keyboard sync sends only bounded tap timings, including repeat and mixed-key bursts", async () => {
  const events = [];
  for (const [origin, keys] of [[1_000_000, [32, 32, 32]], [450_000_000, [65, 66, 67]], [895_000_000, [32, 32, 32]]]) {
    keys.forEach((vk, index) => {
      const elapsedUs = origin + index * 210_000;
      events.push({ type: "key_down", elapsedUs, data: { vk } });
      events.push({ type: "key_up", elapsedUs: elapsedUs + 40_000, data: { vk } });
    });
  }
  const tracks = new DirectorTracks({});
  const result = await tracks.keyboardSyncPatterns({ data: { events, endUs: 900_000_000 } });
  assert.deepEqual(result, {
    first: [{ keyboardUs: 1_000_000, offsetsMs: [0, 210, 420] }],
    last: [{ keyboardUs: 895_000_000, offsetsMs: [0, 210, 420] }],
    checks: [{ keyboardUs: 450_000_000, offsetsMs: [0, 210, 420] }],
  });
});

test("marked sync uses matching recorder sequences and ignores regular typing and repeats", async () => {
  const sequences = [1_000_000, 450_000_000, 895_000_000].flatMap((start, index) => {
    const sequence = index + 1;
    return [
      { type: "sync_start", elapsedUs: start, data: { sequence } },
      { type: "key_down", elapsedUs: start, data: { vk: 32 } },
      { type: "key_repeat", elapsedUs: start + 300_000, data: { vk: 32 } },
      { type: "key_down", elapsedUs: start + 1_200_000, data: { vk: 32 } },
      { type: "key_down", elapsedUs: start + 1_400_000, data: { vk: 65 } },
      { type: "key_down", elapsedUs: start + 1_550_000, data: { vk: 32 } },
      { type: "sync_end", elapsedUs: start + 1_650_000, data: { sequence, tapCount: 3, completed: true, reason: "button" } },
      { type: "key_down", elapsedUs: start + 1_650_000, data: { vk: 32 } },
    ];
  });
  const otherTaps = [0, 210_000, 420_000].flatMap((elapsedUs) => [
    { type: "key_down", elapsedUs, data: { vk: 32 } },
    { type: "key_up", elapsedUs: elapsedUs + 50_000, data: { vk: 32 } },
  ]);
  const track = { data: { events: [...otherTaps, ...sequences], endUs: 900_000_000 } };
  const tracks = new DirectorTracks({});
  const marked = (keyboardUs) => ({ keyboardUs, offsetsMs: [0, 1200, 1550], marked: true });
  assert.deepEqual(await tracks.keyboardSyncPatterns(track), {
    first: [marked(1_000_000)], last: [marked(895_000_000)], checks: [marked(450_000_000)], marked: true,
  });
  const incomplete = { data: { ...track.data, events: [...otherTaps, ...sequences.slice(16, 22)] } };
  assert.deepEqual(await tracks.keyboardSyncPatterns(incomplete), { first: [], last: [], checks: [], marked: true });
});

test("placement matches submitted text first and bounds AI choices to evidence after the prompt", async () => {
  assert.deepEqual(splitDirectorTranscript(chat).map(({ line, endLine }) => [line, endLine]), [[1, 3], [4, 5]]);
  const keyboard = {
    id: 8, kind: "keyboard", revision: 3, data: { textEntries: [
      { startUs: 11_000_000, endUs: 15_000_000, text: "Please inspect the Reactor migration", boundary: "enter" },
    ] },
  };
  const speech = {
    id: 9, kind: "speech", revision: 2, data: { recording: { fileId: 5, audioStartMs: 200 },
      segments: [{ text: "That's finished successfully.", words: [], startMs: 10_000, endMs: 11_000 }] },
  };
  const input = { track: chat, sources: [keyboard, speech], recordingId: 5, durationMs: 30_000, studio };
  const placements = await suggestDirectorPlacements({ ...input, infer: async ([item]) => {
    assert.equal(item.line, 4);
    assert.deepEqual(item.candidates.map(({ trackId }) => trackId), [9]);
    return [{ line: 1, candidate: 100 }, { line: 4, candidate: 0 }];
  } });
  assert.deepEqual(placements.map(({ sourceUs, evidence, reviewed }) => [sourceUs, evidence.method, evidence.trackRevision, reviewed]),
    [[7_005_000, "matched", 3, false], [10_200_000, "inferred", 2, false]]);
  const fitted = await suggestDirectorPlacements({ ...input, studio: { ...studio, keyboard: {
    ...studio.keyboard, intermediate: [{ keyboardUs: 20_000_000, sourceUs: 12_310_000 }],
  } } });
  assert.equal(fitted[0].sourceUs, 7_105_000);
  const hallucinated = await suggestDirectorPlacements({ ...input, infer: async () => [{ line: 4, candidate: 200 }] });
  assert.equal(hallucinated[1].sourceUs, null);
  const stale = await suggestDirectorPlacements({ ...input, sources: [{ ...keyboard, revision: 4 }] });
  assert.equal(stale[0].sourceUs, null);
});

test("cleanup saves parallel transcripts independently and rejects reversed placements", () => {
  const placement = { line: 1, endLine: 3, sourceUs: 9_000_000, reviewed: true };
  const cleanup = {
    version: 1, recordingFileId: 5, durationUs: 20_000_000,
    transcripts: [{ trackId: 11, revision: 1, placements: [placement] },
      { trackId: 12, revision: 2, placements: [{ ...placement, sourceUs: 3_000_000 }] }],
  };
  assert.equal(validateDirectorStudio({ ...studio, cleanup }).cleanup.transcripts[1].placements[0].sourceUs, 3_000_000);
  cleanup.transcripts[0].placements.push({ ...placement, line: 4, endLine: 6, sourceUs: 1_000_000 });
  assert.throws(() => validateDirectorStudio({ ...studio, cleanup }), /source order/u);
});

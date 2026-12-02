import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSessionRender } from "../video/src/session-render-worker.mjs";
import { keyboardClockMapping, lastCueAt, sessionFrames } from "../video/src/session-timeline.mjs";

test("two keyboard anchors preserve the offset and apply drift across a long take", () => {
  const anchor = (keyboardMs, sourceMs) => ({ keyboardMs, sourceMs });
  const map = keyboardClockMapping(anchor(10000, 400), anchor(7811000, 7800400));
  assert.equal(map(10000), 400);
  assert.equal(map(3910500), 3900400);
  assert.equal(map(7811000), 7800400);
  assert.throws(() => keyboardClockMapping(anchor(10, 1), anchor(10, 2)), /chronological/);
});

test("render ranges preserve absolute timestamps and snap to frame boundaries", () => {
  const input = normalizeSessionRender({
    source: "original.mp4",
    title: "A coding session",
    startMs: 999,
    endMs: 1000,
    keys: [{ key: "Enter", startMs: 998 }, { key: "K", startMs: 500 }],
    replies: [{ speaker: "Codex", text: "Done", startMs: 400, endMs: 600 }],
  }, 1000);
  assert.deepEqual(sessionFrames(input), { start: 29, body: 1, opening: 75, credits: 75 });
  assert.equal(input.replies[0].startMs, 400);
  assert.equal(lastCueAt(input.keys, 499), -1);
  assert.equal(input.keys[lastCueAt(input.keys, 997)].key, "K");
});

test("normalization aligns keyboard events and leaves input events unchanged", () => {
  const keyboardEvents = [{ key: "Enter", keyboardMs: 1050 }, { key: "K", keyboardMs: 1450 }];
  const input = normalizeSessionRender({
    title: "A coding session",
    keyboardEvents,
    keyboardAnchors: [{ keyboardMs: 1100, sourceMs: 0 }, { keyboardMs: 1900, sourceMs: 800 }],
  }, 1000);
  assert.deepEqual(input.keys, [{ startMs: 350, key: "K" }]);
  assert.equal(keyboardEvents[1].keyboardMs, 1450);
  assert.throws(() => normalizeSessionRender({ title: "Invalid", keyboardEvents }, 1000), /two sync anchors/);
  assert.throws(() => normalizeSessionRender({ title: "Invalid", endMs: 1001 }, 1000), /Range end/);
});

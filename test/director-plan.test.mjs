import assert from "node:assert/strict";
import { test } from "node:test";
import { validateDirectorPlan } from "../src/director-plan.mjs";

const clip = {
  version: 1, id: "keyboard-sync", title: "Keyboard sync",
  source: { fileId: 71, startMs: 4000, endMs: 6500 },
  settings: { hook: "Rolling" },
};
const plan = { version: 1, source: { fileId: 71, startMs: 0, endMs: 10_000 }, clips: [clip] };

test("a clip uses the same portable Director plan format as an original", () => {
  assert.deepEqual(JSON.parse(validateDirectorPlan(plan)), plan);
  assert.deepEqual(JSON.parse(validateDirectorPlan(clip, { child: true })), plan.clips[0]);
  assert.throws(() => validateDirectorPlan({ ...clip, clips: [clip] }, { child: true }), { statusCode: 400 });
});

test("Director keeps clip IDs unique and ranges inside the pinned source recording", () => {
  assert.throws(() => validateDirectorPlan({ ...plan, clips: [clip, clip] }), /Clip IDs must be unique/);
  for (const change of [{ fileId: 72 }, { endMs: 10_001 }]) {
    assert.throws(() => validateDirectorPlan({
      ...plan, clips: [{ ...clip, source: { ...clip.source, ...change } }],
    }), /source range/);
  }
});

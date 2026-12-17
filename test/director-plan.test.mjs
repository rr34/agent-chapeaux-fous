import assert from "node:assert/strict";
import { test } from "node:test";
import { automaticTapAlignment, validateClipOrigin, validateDirectorPlan, validateDirectorStudio } from "../src/director-plan.mjs";

test("automatic keyboard sync accepts distinct marked matches and leaves ambiguous timing unset", () => {
  const first = { keyboardUs: 2_000_000, sourceUs: 1_500_000 };
  const last = { keyboardUs: 20_000_000, sourceUs: 19_501_000 };
  const matches = { first: [{ ...first, score: 0.9 }], last: [{ ...last, score: 0.94 }] };
  assert.deepEqual(automaticTapAlignment({ marked: true }, matches), { first, last });
  assert.equal(automaticTapAlignment({}, matches), null);
  assert.deepEqual(automaticTapAlignment({ marked: true }, { ...matches,
    last: [...matches.last, { ...last, sourceUs: 21_000_000, score: 0.88 }] }), { first });
  assert.deepEqual(automaticTapAlignment({ marked: true }, { ...matches, first: [] }), { first: last });
});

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

test("clip promotion preserves separate hook and payoff ranges on the original clock", () => {
  const hook = { startMs: 1_000, endMs: 4_000 };
  const payoff = { startMs: 980_000, endMs: 986_000 };
  assert.deepEqual(validateClipOrigin({ fileId: 71, ranges: [hook] }), { fileId: 71, ranges: [hook] });
  assert.deepEqual(validateClipOrigin({ fileId: 71, ranges: [hook, payoff] }), { fileId: 71, ranges: [hook, payoff] });
  assert.throws(() => validateClipOrigin({ fileId: 71, ranges: [payoff, hook] }), /payoff must start/);
  assert.throws(() => validateClipOrigin({ fileId: 71, ranges: [hook, { ...payoff, startMs: 3_999 }] }), /payoff must start/);
  assert.throws(() => validateClipOrigin({ fileId: 71, ranges: [hook, payoff, payoff] }), /one or two/);
  assert.throws(() => validateClipOrigin({ fileId: 71, ranges: [{ ...hook, startMs: -1 }] }), /valid In and Out/);
});

test("Director stores media output IDs independently of metadata track IDs", () => {
  const studio = { orientation: "portrait", trackIds: [71], opening: "", credits: "", hook: "" };
  assert.deepEqual(validateDirectorStudio(studio), studio);
  assert.deepEqual(validateDirectorStudio({ ...studio, outputFileIds: [71, 72] }).outputFileIds, [71, 72]);
  assert.deepEqual(validateDirectorStudio({ ...studio, outputFileIds: [] }).outputFileIds, []);
  for (const outputFileIds of [[71, 71], ["71"], [0], null]) {
    assert.throws(() => validateDirectorStudio({ ...studio, outputFileIds }), /Choose valid audio and video files/);
  }
});

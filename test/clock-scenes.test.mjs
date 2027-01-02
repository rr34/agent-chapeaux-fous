import { clockPublishingSettings, clockReadoutText, clockSocialFrame, suggestClockMusicCut } from "../video/src/session-remotion/clock-social.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { callClockAdmin, clockAdminRoute } from "../src/clock-admin.mjs";
import { validateClockEdit, validateClockOutputs, validateClockPublishingEdit } from "../src/clock-scenes.mjs";
import { clockCardLines, clockOutputSize, clockSceneFrame, clockSceneTiming, clockSkyPosition } from "../video/src/session-remotion/clock-scene.mjs";

const source = {
  industrialMomentUtc: "2026-12-31T12:00:00.000Z",
  scene: {
    photo: { width: 3000, height: 2000 },
    sky: {
      durationSeconds: 31 * (2 / 3),
      moments: Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 11, 31, 15, i * 12)).toISOString()),
    },
    clockStrings: {
      location: "Dublin, Ohio", locale: "en-GB", timeZone: "US/Eastern",
      dateFormat: { weekday: "long", year: "numeric", month: "long", day: "numeric" },
      sunEvents: [
        { kind: "sunrise", atUtc: "2026-12-31T11:00:00.000Z" },
        { kind: "high noon", atUtc: "2026-12-31T12:00:01.000Z" },
        { kind: "sunset", atUtc: "2026-12-31T20:00:00.000Z" },
      ],
    },
  },
};

test("Clock Admin proxies scene reads with cursor pagination and the same bearer credential", async () => {
  assert.equal(clockAdminRoute("/scenes", "GET"), "read");
  assert.equal(clockAdminRoute("/scenes/1", "GET"), "read");
  assert.equal(clockAdminRoute("/scenes/1", "POST"), null);
  const query = new URLSearchParams({ afterId: "3", limit: "30", groupId: "9" });
  const result = await callClockAdmin({
    path: "/scenes", method: "GET", query, token: "test-token",
    async fetchImpl(url, { headers }) {
      assert.equal(url.pathname, "/v1/clock-admin/scenes");
      assert.equal(url.search, "?afterId=3&limit=30");
      assert.equal(headers.Authorization, "Bearer test-token");
      return new Response(JSON.stringify({ items: [], nextAfterId: null }));
    },
  });
  assert.deepEqual(result.body, { items: [], nextAfterId: null });
});

test("both part orders overlap by 9 frames and seek the whole saved sky cycle by local frame", () => {
  const edit = validateClockEdit(source);
  assert.deepEqual(edit.crop, { x: 700, y: 0, width: 1600, height: 2000 });
  for (const first of ["card", "sky"]) {
    const settings = { ...edit, first, skySpeed: 2 };
    const { cardFrames, skyFrames, dissolveStart, totalFrames } = clockSceneTiming(source.scene, settings);
    assert.equal(totalFrames, cardFrames + skyFrames - 9);
    assert.equal(skyFrames, 310);
    assert.equal(clockSceneFrame(source.scene, settings, dissolveStart - 1).incomingOpacity, 0);
    assert.equal(clockSceneFrame(source.scene, settings, dissolveStart).incomingOpacity, 0.1);
    assert.equal(clockSceneFrame(source.scene, settings, dissolveStart + 8).incomingOpacity, 0.9);
    assert.equal(clockSceneFrame(source.scene, settings, dissolveStart + 9).incomingOpacity, 1);
    const skyStart = first === "sky" ? 0 : dissolveStart;
    assert.equal(clockSceneFrame(source.scene, settings, skyStart).skyTime, 0);
    const last = clockSceneFrame(source.scene, settings, skyStart + skyFrames - 1).skyTime;
    assert.ok(last < source.scene.sky.durationSeconds && last > source.scene.sky.durationSeconds - 0.001);
    assert.equal(clockSceneFrame(source.scene, settings, first === "sky" ? dissolveStart + 30 : 30).cardFrame, 30);
  }
  assert.throws(() => validateClockEdit(source, { ...edit, crop: { ...edit.crop, height: 1000 } }), /4:5 crop/);
});

test("Sun strings tick at playback seconds independently of the sweep and pick new events at the boundary", () => {
  const initial = clockCardLines(source, 0);
  assert.deepEqual(initial, {
    elapsed: "1:00:00", previous: "sunrise", remaining: "0:00:01", next: "high noon",
    date: "Thursday, 31 December 2026", location: "Dublin, Ohio",
  });
  assert.deepEqual(clockCardLines(source, 29), initial);
  assert.deepEqual(clockCardLines(source, 30), {
    ...initial, elapsed: "0:00:00", previous: "high noon", remaining: "7:59:59", next: "sunset",
  });
});


test("full-frame rendering uses native PNG geometry and the sky timeline while retaining the crop", () => {
  const defaultEdit = validateClockEdit(source);
  const edit = validateClockEdit(source, { ...defaultEdit, fullFrame: true });
  assert.deepEqual(edit.crop, defaultEdit.crop);
  const photoSize = { width: 1501, height: 1001 };
  assert.deepEqual(clockOutputSize(photoSize, edit.fullFrame), { width: 1502, height: 1002 });
  assert.deepEqual(clockOutputSize(photoSize, false), { width: 1080, height: 1350 });
  assert.deepEqual(clockSkyPosition(source.scene.photo, edit.crop, photoSize), {
    scaleX: 1501 / 3000, scaleY: 1001 / 2000, left: 0, top: 0,
  });
  const { cardFrames, skyFrames, totalFrames } = clockSceneTiming(source.scene, edit);
  assert.equal(cardFrames, 0);
  assert.equal(totalFrames, skyFrames);
  assert.equal(clockSceneFrame(source.scene, edit, 0).skyTime, 0);
  assert.ok(clockSceneFrame(source.scene, edit, skyFrames - 1).skyTime > source.scene.sky.durationSeconds - 0.001);
  const noSunEvents = { ...source, scene: { ...source.scene, clockStrings: { sunEvents: [] } } };
  assert.doesNotThrow(() => validateClockEdit(noSunEvents, edit));
  assert.throws(() => validateClockEdit(noSunEvents, defaultEdit), /Sun events/);
  assert.equal(clockSkyPosition(source.scene.photo, { ...edit.crop, x: 400 }).left, -270);
  assert.throws(() => validateClockEdit(source, { ...edit, fullFrame: "true" }), /full-frame/);
});

test("Clock Scene export selections have a canonical order and reject unknown or repeated outputs", () => {
  assert.deepEqual(validateClockOutputs(), []);
  assert.deepEqual(validateClockOutputs(["photo", "overlay", "sky"]), ["sky", "overlay", "photo"]);
  assert.throws(() => validateClockOutputs(["video"]), /export options/);
  assert.throws(() => validateClockOutputs(["sky", "sky"]), /export options/);
});


test("social cuts use captured text, one anchor and nearby chord changes", () => {
  const snapshot = { ...source, scene: { ...source.scene,
    clockStrings: { ...source.scene.clockStrings, text: "Dublin, Ohio\n2 days, 1:04:08 since full moon" } } };
  assert.match(clockReadoutText(snapshot), /since full moon/u);
  const marks = [
    { ms: 8500, type: "beat" }, { ms: 8800, type: "chord" },
    { ms: 11550, type: "chord" }, { ms: 14000, type: "end" },
  ];
  const cut = suggestClockMusicCut({ durationMs: 9000, musicDurationMs: 20000, marks, anchor: marks[3], count: 3 });
  assert.deepEqual(cut, { startMs: 5000, transitions: [0, 3800, 6550], pulses: [3500, 3800, 6550] });
  const settings = validateClockEdit(snapshot, {
    ...validateClockEdit(snapshot), skySpeed: 1,
    social: { audioFileId: 17, startMs: cut.startMs,
      messages: cut.transitions.map((atMs, index) => ({ atMs, text: `Message ${index + 1}` })),
      pulses: cut.pulses, pulse: 50, pulseColor: "natural", reveal: { startMs: 3400, endMs: 4600, amount: 70 } },
  });
  assert.equal(clockSceneTiming(snapshot.scene, settings).totalFrames, 270);
  assert.equal(clockSceneTiming(snapshot.scene, settings).cardFrames, 0);
  assert.equal(clockSocialFrame(settings.social, 114).text, "Message 2");
  assert.equal(clockSocialFrame(settings.social, 114).pulse, 0.5);
  assert.ok(Math.abs(clockSocialFrame(settings.social, 114).photoOpacity - 0.3) < 1e-9);
  assert.ok(clockSceneFrame(snapshot.scene, settings, 269).skyTime < snapshot.scene.sky.durationSeconds);
  assert.throws(() => validateClockEdit(snapshot, { ...settings, social: { ...settings.social, messages: [{ atMs: 0, text: "One" }] } }), /two to four/u);
});


test("older cropped sequences open and render as social cuts while full-frame edits stay sky-only", () => {
  const previous = validateClockEdit(source);
  const opened = clockPublishingSettings(source, previous);
  assert.deepEqual(opened.crop, previous.crop);
  assert.equal(opened.social.messages.length, 2);
  assert.equal(clockSceneTiming(source.scene, opened).cardFrames, 0);
  assert.equal(previous.social, undefined);

  const optedOut = validateClockEdit(source, { ...opened, social: null });
  assert.deepEqual(validateClockPublishingEdit(source, optedOut).social, opened.social);
  const native = { ...previous, fullFrame: true };
  assert.equal(clockPublishingSettings(source, native), native);
});

import {
  clockPublishingSettings, clockPulseMarks, clockReadoutText, clockSocialEndOpacity, clockSocialEndVolume,
  clockSocialFrame, fitClockEditTiming, suggestClockMusicCut,
} from "../video/src/session-remotion/clock-social.mjs";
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
  assert.equal(clockSceneTiming(snapshot.scene, settings).totalFrames, 620);
  assert.equal(clockSceneTiming(snapshot.scene, { ...settings, skySpeed: 2 }).totalFrames, 310);
  assert.equal(clockSceneTiming(snapshot.scene, settings).cardFrames, 0);
  assert.deepEqual([110, 111, 112, 113, 114, 115].map((frame) => {
    const { text, textOpacity } = clockSocialFrame(settings.social, frame);
    return [text, textOpacity];
  }), [["Message 1", 1], ["Message 1", 0.5], ["Message 1", 0], ["Message 2", 0.5], ["Message 2", 1], ["Message 2", 1]]);
  assert.equal(clockSocialFrame(settings.social, 114).pulse, 0.5);
  assert.ok(Math.abs(clockSocialFrame(settings.social, 114).photoOpacity - 0.3) < 1e-9);
  assert.equal(clockSocialFrame({ ...settings.social, reveal: null }, 114).photoOpacity, 1);
  assert.equal(clockSocialFrame({ ...settings.social, reveal: null }, 113).photoOpacity, 1);
  assert.ok(Math.abs(clockSceneFrame(snapshot.scene, settings, 619).skyTime - snapshot.scene.sky.durationSeconds) < 0.001);
  assert.throws(() => validateClockEdit(snapshot, { ...settings, social: { ...settings.social, messages: [{ atMs: 0, text: "One" }] } }), /two to four/u);
});

test("an anchor can land at either video edge or pin a message while other messages snap to marks", () => {
  const anchor = { type: "middle", ms: 8000 };
  const input = { durationMs: 6000, musicDurationMs: 16000, anchor, count: 4, marks: [
    { type: "chord", ms: 6350 }, { type: "chord", ms: 7970 }, { type: "chord", ms: 9650 },
  ] };
  assert.equal(suggestClockMusicCut({ ...input, placement: { atMs: 0 } }).startMs, 8000);
  assert.equal(suggestClockMusicCut({ ...input, placement: { atMs: 6000 } }).startMs, 2000);
  const cut = suggestClockMusicCut({ ...input, placement: { atMs: 3000, messageIndex: 2 } });
  assert.equal(cut.startMs, 5000);
  assert.deepEqual(cut.transitions, [0, 1350, 3000, 4650]);
  const edit = validateClockPublishingEdit(source, validateClockEdit(source));
  const social = { ...edit.social, audioFileId: 7, musicAnchor: { markId: "music-1", target: 1 } };
  assert.deepEqual(validateClockEdit(source, { ...edit, social }).social.musicAnchor, social.musicAnchor);
  assert.throws(() => validateClockEdit(source, { ...edit, social: { ...social,
    musicAnchor: { markId: "music-1", target: 2 } } }), /where it lands/u);
});

test("longer social edits keep all pulse marks and can switch to a shorter sky-only export", () => {
  const settings = validateClockPublishingEdit(source, { ...validateClockEdit(source), skySpeed: 1 });
  const marks = Array.from({ length: 310 }, (_, index) => ({ type: "beat", ms: index * 60 }));
  const pulses = clockPulseMarks(marks, 0, 20_667);
  const social = { ...settings.social, pulses };
  assert.equal(validateClockEdit(source, { ...settings, social }).social.pulses.length, marks.length);
  const fullFrame = validateClockEdit(source, { ...settings, social, fullFrame: true, skySpeed: 10 });
  assert.deepEqual(fullFrame.social, social);
  assert.equal(clockSceneTiming(source.scene, fullFrame).totalFrames, 62);
});

test("music fades before the picture and both reach zero at the end", () => {
  assert.equal(clockSocialEndVolume(900, 2000), 1);
  assert.equal(clockSocialEndVolume(1250, 2000), 0.75);
  assert.equal(clockSocialEndOpacity(38, 60), 1);
  assert.equal(clockSocialEndOpacity(44, 60), 1);
  assert.equal(clockSocialEndOpacity(50, 60), 0.6);
  assert.equal(clockSocialEndOpacity(59, 60), 0);
  assert.equal(clockSocialEndVolume(2000, 2000), 0);
  assert.equal(clockSocialEndOpacity(0, 10), 1);
  assert.equal(clockSocialEndOpacity(9, 10), 0);
  assert.equal(clockSocialEndVolume(200, 400), 0.5);
});

test("speed changes fit all messages and the reveal into the new duration", () => {
  const settings = validateClockPublishingEdit(source, validateClockEdit(source));
  const messages = [0, 3900, 4000, 4100].map((atMs, index) => ({ atMs, text: `Message ${index + 1}` }));
  const social = { ...settings.social, messages, pulses: [0, 250, 600], reveal: { startMs: 3999, endMs: 4000, amount: 65 } };
  const fast = fitClockEditTiming(source.scene, { ...settings, skySpeed: 1000, social }, 6000);
  assert.equal(clockSceneTiming(source.scene, fast).totalFrames, 18);
  assert.deepEqual(fast.social.messages, messages.map((message, index) => ({ ...message, atMs: index * 150 })));
  assert.deepEqual(fast.social.pulses, [0, 250]);
  assert.equal(fast.social.reveal.endMs - fast.social.reveal.startMs, 1);
  assert.deepEqual(validateClockEdit(source, fast).social, fast.social);

  const collapsed = { ...social, messages: messages.map((message) => ({ ...message, atMs: 0 })),
    reveal: { startMs: 0, endMs: 0, amount: 65 } };
  const recovered = fitClockEditTiming(source.scene, { ...settings, skySpeed: 1, social: collapsed });
  const durationMs = Math.round(clockSceneTiming(source.scene, recovered).totalFrames * 1000 / 30);
  assert.deepEqual(recovered.social.messages.map(({ atMs }) => atMs), [0, 1, 2, 3].map((index) => Math.round(index * durationMs / 4)));
  assert.ok(recovered.social.reveal.startMs > 0);
  assert.ok(recovered.social.reveal.endMs > recovered.social.reveal.startMs);
  assert.deepEqual(validateClockEdit(source, recovered).social, recovered.social);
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

test("shared message layout survives saving and rejects out-of-frame settings", () => {
  const previous = validateClockPublishingEdit(source, validateClockEdit(source));
  assert.equal(previous.social.textLayout, undefined);
  const textLayout = { fontSize: 125, position: 42, align: "top" };
  assert.deepEqual(validateClockPublishingEdit(source, {
    ...previous, social: { ...previous.social, textLayout },
  }).social.textLayout, textLayout);
  for (const layout of [{ ...textLayout, fontSize: 201 }, { ...textLayout, position: 100 }, { ...textLayout, align: "center" }]) {
    assert.throws(() => validateClockPublishingEdit(source, {
      ...previous, social: { ...previous.social, textLayout: layout },
    }), /font size, vertical position/u);
  }
});

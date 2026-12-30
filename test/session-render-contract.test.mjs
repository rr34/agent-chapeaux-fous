import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCaptionRender, normalizeSessionRender } from "../video/src/session-render-worker.mjs";
import { creditsRows } from "../video/src/session-remotion/credits-scroll.mjs";
import { storyCaptionPresentation } from "../video/src/session-remotion/story-emphasis.mjs";
import { defaultNarrationHighlight } from "../video/src/session-remotion/narration-settings.mjs";
import { recordedNarrationPhrases } from "../video/src/session-remotion/narration-timing.mjs";
import { keyboardClockMapping, lastCueAt, sessionDimensions, sessionFrames } from "../video/src/session-timeline.mjs";
import {
  captionAudioAt, deformGuitarStringVertex, driftMs, fixedGuitarStringLandings, guitarStringPoint, guitarStringSurfaceBursts,
  guitarStringSurfaceMotion, guitarStringV3Point, guitarStringV3Pop, guitarStringV3Ripple, guitarStringV3SpeechAt, guitarStringV3TrailScale,
  guitarStringWordAt, guitarStringWordsAt, transferMs,
} from "../video/src/session-remotion/guitar-string-motion.mjs";
import { rippleHeight } from "../video/src/session-remotion/guitar-string-ripple.mjs";

test("typing overlays accept clip-relative replay cues without speech and reject cues outside the clip", () => {
  const typingCues = [
    { startMs: 0, text: "Hi", key: "" },
    { startMs: 330.5, text: "H", key: "⌫" },
    { startMs: 980, text: "", key: "" },
  ];
  const manifest = { captionStyle: "rgb-typing", durationMs: 1000, orientation: "landscape", typingCues };
  assert.deepEqual(normalizeCaptionRender(manifest).typingCues, typingCues);
  assert.throws(() => normalizeCaptionRender({ ...manifest, typingCues: [] }), /Invalid typing cues/);
  assert.throws(() => normalizeCaptionRender({ ...manifest, typingCues: typingCues.toReversed() }), /Invalid typing cues/);
  assert.throws(() => normalizeCaptionRender({ ...manifest,
    typingCues: [{ ...typingCues[1], startMs: 1000 }] }), /Invalid typing cues/);
});

test("Narration 3 keeps literal clip offsets and times the icon from the first linked word", () => {
  const manifest = { captionStyle: "narration-3", durationMs: 2000, orientation: "portrait",
    captions: [
      { startMs: 100, endMs: 300, text: "**Use**" },
      { startMs: 1250, endMs: 1500, text: "Postgres" },
      { startMs: 1500, endMs: 1900, text: "today." },
    ],
    cast: [{ id: "pg", name: "PostgreSQL", icon: "icon-72.svg" }],
    mentions: [{ start: 8, end: 16, text: "Postgres", characterId: "pg" }],
  };
  const input = normalizeCaptionRender(manifest);
  assert.equal(input.captions[0].text, "**Use**");
  assert.equal(input.endMs, 2000);
  assert.deepEqual(input.mentions, [{ ...manifest.mentions[0], name: "PostgreSQL", icon: "icon-72.svg", atMs: 1250 }]);
  assert.throws(() => normalizeCaptionRender({ ...manifest, cast: [] }), /missing from the clip cast/);
});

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

test("3D speech render accepts eight minutes and rejects longer segments", () => {
  const manifest = { title: "Speech captions", style: "speech-3d", startMs: 1000, endMs: 481_000 };
  const input = normalizeSessionRender(manifest, 600_000);
  assert.equal(sessionFrames(input).body, 14_400);
  assert.throws(() => normalizeSessionRender({ ...manifest, endMs: 481_001 }, 600_000), /up to 8 minutes/);
});

test("caption overlays start at zero and cover the selection without production frames", () => {
  const manifest = { captionStyle: "cartoonish", durationMs: 480_000, orientation: "landscape",
    captions: [{ startMs: 250, endMs: 950, text: "Test" }] };
  const input = normalizeCaptionRender(manifest);
  assert.deepEqual(sessionFrames(input), { start: 0, body: 14_400, opening: 0, credits: 0 });
  assert.equal(input.captions[0].startMs, 250);
  assert.equal(input.captions[0].endMs, 950);
  assert.equal(normalizeCaptionRender({ ...manifest, captionStyle: "guitar-string" }).captionStyle, "guitar-string");
  assert.equal(normalizeCaptionRender({ ...manifest, captionStyle: "guitar-string-v2" }).captionStyle, "guitar-string-v2");
  assert.equal(normalizeCaptionRender({ ...manifest, captionStyle: "narration-1" }).captionStyle, "narration-1");
  const v2 = { ...manifest, captionStyle: "guitar-string-v2" };
  assert.deepEqual(normalizeCaptionRender(v2).guitarString, { fontSizePercent: 100, spacing: "time" });
  const settings = { fontSizePercent: 145, spacing: "fixed" };
  assert.deepEqual(normalizeCaptionRender({ ...v2, guitarString: settings }).guitarString, settings);
  const v3 = { ...v2, captionStyle: "guitar-string-v3", guitarString: settings };
  assert.equal(normalizeCaptionRender(v3).captionStyle, "guitar-string-v3");
  assert.deepEqual(normalizeCaptionRender(v3).guitarString, settings);
  assert.equal(normalizeCaptionRender({ ...v3, resolution: 420 }).resolution, 420);
  assert.deepEqual(sessionDimensions("landscape", 420), { width: 630, height: 420 });
  assert.deepEqual(sessionDimensions("portrait", 720), { width: 720, height: 1080 });
  assert.throws(() => normalizeCaptionRender({ ...v3, resolution: 421 }), /1080p, 720p, or 420p/);
  assert.throws(() => normalizeCaptionRender({ ...v2, guitarString: { spacing: "unknown" } }), /fixed spacing/);
  assert.throws(() => normalizeCaptionRender({ ...manifest, durationMs: 480_001 }), /480000/);
  assert.throws(() => normalizeCaptionRender({ ...manifest, captionStyle: "future" }), /Unknown caption style/);
});

test("Guitar String v3 drifts in depth and drives surface motion from speech", () => {
  const start = guitarStringV3Point(0, 1200);
  const end = guitarStringV3Point(1, 1200);
  assert.ok(start.depth < end.depth);
  assert.notDeepEqual(start, guitarStringV3Point(0, 3400));
  assert.notDeepEqual(end, guitarStringV3Point(1, 3400));
  assert.equal(guitarStringV3TrailScale, 2.5);
  const middle = guitarStringV3Point(0.5, 1200);
  assert.ok(Math.abs(middle.x - (start.x + end.x) / 2) < 1e-9);
  assert.ok(Math.abs(middle.y - (start.y + end.y) / 2) < 1e-9);
  const quiet = guitarStringV3Ripple(1200, [0, 0, 0, 0]);
  const spoken = guitarStringV3Ripple(1200, [0.9, 0.4, 0, 0.75]);
  assert.deepEqual(quiet.slice(1), [0, 0]);
  assert.deepEqual(guitarStringV3Ripple(1200, [0.12, 0.5, 0, 1]).slice(1), [0, 0]);
  assert.ok(guitarStringV3Ripple(1200, [0.20, 0.5, 0, 0.1])[1] > 0);
  assert.deepEqual(guitarStringV3SpeechAt(() => [0.20, 0.5, 0, 0.1], 1200, 30), [0.20, 0.5, 0, 0.1]);
  assert.deepEqual(guitarStringV3SpeechAt((at) => at === 1200 ? [0.9, 0.5, 0, 1] : [0.03, 0, 0, 0], 1200, 30), [0, 0, 0, 0]);
  assert.deepEqual(guitarStringV3SpeechAt(() => [0.9, 0.5, 0, 1], 1200, 30), [0.9, 0.5, 0, 1]);
  assert.ok(Math.abs(rippleHeight(0.3, 0.15, 0.18, spoken)) > Math.abs(rippleHeight(0.3, 0.15, 0.18, quiet)));
  assert.notEqual(rippleHeight(0.3, 0.15, 0.18, spoken), rippleHeight(0.55, 0.15, 0.18, spoken));
});

test("both Guitar String v3 ends roam the screen at their original depths", () => {
  const times = Array.from({ length: 48 }, (_, index) => index * 250);
  for (const [progress, depth] of [[0, 14], [1, 56]]) {
    const points = times.map((time) => guitarStringV3Point(progress, time));
    const quadrants = new Set(points.map(({ x, y }) => `${Math.sign(x)},${Math.sign(y)}`));
    assert.equal(quadrants.size, 4);
    for (const axis of ["x", "y"]) {
      assert.ok(points.some((point) => point[axis] > 0.65));
      assert.ok(points.some((point) => point[axis] < -0.65));
    }
    assert.ok(points.every((point) => point.depth === depth));
  }
  for (const time of times) {
    const near = guitarStringV3Point(0, time);
    const far = guitarStringV3Point(1, time);
    assert.ok(Math.hypot(near.x - far.x, near.y - far.y) > 1);
  }
});

test("Guitar String v3 holds opacity through the end of the trail, even across a pause", () => {
  const captions = [{ text: "One", startMs: 0, endMs: 240 }];
  const landings = fixedGuitarStringLandings(captions);
  const end = landings[0].startMs + driftMs;
  for (const timing of [null, landings]) {
    const [nearEnd] = guitarStringWordsAt(captions, end - 100, timing, true);
    assert.ok(nearEnd.progress > 0.97);
    assert.equal(nearEnd.opacity, 1);
    assert.deepEqual(guitarStringWordsAt(captions, end, timing, true), []);
  }
});

test("Guitar String v3 snaps past its resting size and emits denser bursts at ripple crests", () => {
  assert.ok(Math.abs(guitarStringV3Pop(0)) < 1e-9);
  assert.ok(guitarStringV3Pop(65) > 1);
  assert.equal(guitarStringV3Pop(110), 1);
  assert.equal(guitarStringV3Pop(200), 1);
  const word = { index: 0, driftAge: 700, landingMs: 1000 };
  const speech = () => [0.9, 0.5, 0.1, 0.8];
  const standard = [...guitarStringSurfaceBursts(word, speech)];
  const intense = [...guitarStringSurfaceBursts(word, speech, false, true)];
  assert.ok(intense[0].born < standard[0].born);
  assert.ok(intense.length > standard.length);
  assert.ok(intense[0].count > standard[0].count);
});

test("RGB Pop uses timed speech and Credits Scrolling accepts multiline text without cues", () => {
  const render = { durationMs: 11_000, orientation: "portrait" };
  const creditsText = "Human Coder:Nathan Ruffing\r\nStorage:Cloudflare R2\r\nLink:https://example.test";
  for (const captionStyle of ["credits-scrolling", "credits-scrolling-portrait"]) {
    const credits = normalizeCaptionRender({ ...render, captionStyle, creditsText });
    assert.equal(credits.creditsText, creditsText.replaceAll("\r", ""));
    assert.deepEqual(credits.captions, []);
    assert.deepEqual(creditsRows(credits.creditsText), [
      { left: "Human Coder", right: "Nathan Ruffing" },
      { left: "Storage", right: "Cloudflare R2" },
      { left: "Link", right: "https://example.test" },
    ]);
    assert.deepEqual(creditsRows(storyCaptionPresentation({ M: creditsText, caption: captionStyle }).message),
      creditsRows(credits.creditsText));
    assert.throws(() => normalizeCaptionRender({ ...render, captionStyle, creditsText: ":" }), /credits text/);
  }
  assert.throws(() => normalizeCaptionRender({ ...render, captionStyle: "rgb-pop" }), /no timed words/);
  assert.equal(normalizeCaptionRender({ ...render, captionStyle: "rgb-pop",
    captions: [{ startMs: 0, endMs: 500, text: "Pop" }] }).captions[0].text, "Pop");
});

test("timed speech and reply captions show Markdown text without changing cue times", () => {
  const input = normalizeSessionRender({
    title: "### Coding session",
    replies: [{ startMs: 700, endMs: 1000, text: "See [the report](https://example.test).", speaker: "**Codex**" }],
    captions: [{ startMs: 0, endMs: 250, text: "**Build" }, { startMs: 250, endMs: 575, text: "passed**" }],
  }, 1200);
  assert.equal(input.title, "Coding session");
  assert.deepEqual(input.captions.map(({ startMs, endMs, text }) => [startMs, endMs, text]),
    [[0, 250, "Build"], [250, 575, "passed"]]);
  assert.equal(input.replies[0].text, "See the report.");
  assert.equal(input.replies[0].speaker, "Codex");
});

test("Narration 2 overlays validate the highlight color", () => {
  const manifest = { captionStyle: "narration-2", durationMs: 1000, orientation: "landscape",
    captions: [{ startMs: 0, endMs: 750, text: "Word" }] };
  assert.equal(normalizeCaptionRender(manifest).highlightColor, defaultNarrationHighlight);
  assert.equal(normalizeCaptionRender({ ...manifest, highlightColor: "#22BBEE" }).highlightColor, "#22bbee");
  assert.throws(() => normalizeCaptionRender({ ...manifest, highlightColor: "gold" }), /highlight color/);
});

test("Narration 1 groups timed words into phrases and breaks at longer pauses", () => {
  const captions = [
    { startMs: 100, endMs: 250, text: "Meet" },
    { startMs: 260, endMs: 390, text: "the" },
    { startMs: 400, endMs: 550, text: "whole" },
    { startMs: 560, endMs: 700, text: "cast." },
    { startMs: 750, endMs: 880, text: "Here" },
    { startMs: 890, endMs: 1000, text: "goes" },
    { startMs: 1800, endMs: 2000, text: "Next." },
  ];
  const phrases = recordedNarrationPhrases(captions);
  assert.deepEqual(phrases.map(({ pieces }) => pieces.map(({ text }) => text).join("").trimEnd()),
    ["Meet the whole cast.", "Here goes", "Next."]);
  assert.deepEqual(phrases.map(({ startMs, endMs }) => [startMs, endMs]), [[100, 700], [750, 1000], [1800, 2000]]);
  assert.deepEqual(phrases[0].pieces.filter(({ cues }) => cues.length).map(({ cues }) => cues[0].startMs), [100, 260, 400, 560]);
});

test("fixed guitar string spacing holds through a pause and advances by a slot on arrival", () => {
  const captions = [
    { startMs: 100, endMs: 300, text: "First" },
    { startMs: 450, endMs: 600, text: "Second" },
    { startMs: 1900, endMs: 2100, text: "Third" },
    { startMs: 8000, endMs: 8200, text: "Later" },
  ];
  const landings = fixedGuitarStringLandings(captions);
  const earlier = guitarStringWordsAt(captions, 1200, landings);
  const paused = guitarStringWordsAt(captions, 1700, landings);
  assert.deepEqual(paused.map(({ progress }) => progress), earlier.map(({ progress }) => progress));
  const speechTimed = guitarStringWordsAt(captions, 2750);
  const fixed = guitarStringWordsAt(captions, 2750, landings);
  assert.equal(fixed.length, 3);
  assert(Math.abs((fixed[0].progress - fixed[1].progress) - (fixed[1].progress - fixed[2].progress)) < 1e-8);
  assert((speechTimed[1].progress - speechTimed[2].progress) > (speechTimed[0].progress - speechTimed[1].progress));
  assert.deepEqual(guitarStringWordAt(captions, 1, 2750, landings), fixed[1]);
  assert.deepEqual(guitarStringWordsAt(captions, 8650, landings).map(({ text }) => text), ["Later"]);
});

test("guitar string captions pop in, travel behind the next words, and fade in the distance", () => {
  const captions = [{ startMs: 200, endMs: 500, text: "First" }, { startMs: 450, endMs: 700, text: "Next" }];
  assert.deepEqual(guitarStringWordsAt(captions, 0), []);
  assert.equal(guitarStringWordsAt(captions, 220)[0].mix, 0);
  const [moving, entering] = guitarStringWordsAt(captions, 450 + transferMs / 2);
  assert.equal(moving.mix, 0.5);
  assert.equal(entering.mix, 0);
  const [leading, trailing] = guitarStringWordsAt(captions, 1250);
  assert.equal(leading.mix, 1);
  assert(leading.progress > trailing.progress);
  const quiet = captionAudioAt([], 1250, 30);
  const loud = captionAudioAt(Array.from({ length: 38 }, () => [0.9, 0.8, 0.2, 0.5]), 1250, 30);
  const near = guitarStringPoint(0, 1250, quiet);
  const far = guitarStringPoint(1, 1250, quiet);
  assert(near.x < 0 && near.y < 0 && far.x > 0 && far.y > 0 && far.depth > near.depth);
  assert.notDeepEqual(guitarStringPoint(0.5, 1250, loud), guitarStringPoint(0.5, 1250, quiet));
  assert(guitarStringWordsAt(captions, 450 + transferMs + driftMs - 200)[0].opacity < 1);
  assert.deepEqual(guitarStringWordsAt(captions, 700 + transferMs + driftMs), []);
});

test("V2 deforms the receding word and sheds particles after it has joined the line", () => {
  const captions = [{ startMs: 200, endMs: 500, text: "First" }];
  const loud = [0.8, 0.5, 0.1, 0.7];
  const quiet = [0, 0, 0, 0];
  const point = [0.6, 0.2, 0.3];
  const [landing] = guitarStringWordsAt(captions, 780);
  assert.equal(landing.driftAge, 0);
  assert.deepEqual(deformGuitarStringVertex(...point, guitarStringSurfaceMotion(landing, 780, loud)), point);
  assert.deepEqual([...guitarStringSurfaceBursts(landing, () => loud)], []);

  const [receding] = guitarStringWordsAt(captions, 3200);
  const loudMotion = guitarStringSurfaceMotion(receding, 3200, loud);
  assert.notDeepEqual(deformGuitarStringVertex(...point, loudMotion), point);
  assert.notDeepEqual(guitarStringSurfaceMotion(receding, 3200, quiet), loudMotion);
  const first = [...guitarStringSurfaceBursts(receding, () => loud)];
  assert(first.length > 1 && first.every(({ offset, count }) => offset > 1500 && count > 1));
  assert.deepEqual([...guitarStringSurfaceBursts(receding, () => loud)], first);
  assert.deepEqual([...guitarStringSurfaceBursts(receding, () => quiet)], []);
});

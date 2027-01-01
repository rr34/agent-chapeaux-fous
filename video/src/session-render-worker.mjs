import { clockExtraOutputs } from "./session-remotion/clock-scene.mjs";
import { captionCueText, captionMarkdown, captionSpans } from "./session-remotion/caption-markdown.mjs";
import { isScrollingCreditsCaption, normalizeCreditsText } from "./session-remotion/credits-scroll.mjs";
import { exportCaptionStyles, guitarStringV3Caption, isScrollingStoryCaption, isTimedGuitarCaption, storyCaptionStyles,
  supportsGuitarStringSettings } from "./session-remotion/story-caption-spec.mjs";
import { normalizeNarrationHighlight } from "./session-remotion/narration-settings.mjs";
import { clipMentionWords, mentionCaption, mentionPopupDurationMs, timeStoryMentions, validateStoryMentions } from "./session-remotion/story-mentions.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { normalizeGuitarStringSettings } from "./session-remotion/guitar-string-motion.mjs";
import { keyboardClockMapping, normalizeExportResolution, sessionDimensions, sessionFrames } from "./session-timeline.mjs";

const run = promisify(execFile);
const entryPoint = fileURLToPath(new URL("./session-remotion/index.jsx", import.meta.url));
const inputName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/u;
const fps = 30;

async function inputFile(root, name, extension) {
  if (typeof name !== "string" || !inputName.test(name) || !extension.test(name)) {
    throw new Error("Invalid staged input filename.");
  }
  const filename = path.join(root, name);
  if (await fs.realpath(filename) !== filename || !(await fs.stat(filename)).isFile()) {
    throw new Error(`Input must be a regular file in the staging directory: ${name}`);
  }
  return filename;
}

function millisecond(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max} milliseconds.`);
  }
  return value;
}

function label(value, name, max, fallback = "") {
  const text = value ?? fallback;
  if (typeof text !== "string" || text.length > max) throw new Error(`Invalid ${name}.`);
  return text.trim();
}

function cues(value, name, limit) {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length > limit) throw new Error(`Invalid ${name} list.`);
  return list;
}

function visibleCaptionCues(cues) {
  const projected = [];
  let first = 0;
  for (let i = 1; i <= cues.length; i++) {
    if (i < cues.length && cues[i].speaker === cues[i - 1].speaker) continue;
    for (const cue of captionCueText(cues.slice(first, i))) {
      if (cue.text.trim()) projected.push({ ...cue, text: cue.text.trim() });
    }
    first = i;
  }
  return projected;
}

export async function inspectSessionMedia(filename, ffprobe = "ffprobe") {
  const { stdout } = await run(ffprobe, [
    "-v", "error", "-show_entries", "format=duration,start_time:stream=codec_type,start_time,width,height",
    "-of", "json", filename,
  ], { timeout: 30_000 });
  const { streams, format } = JSON.parse(stdout);
  const video = streams?.find((stream) => stream.codec_type === "video");
  const audio = streams?.find((stream) => stream.codec_type === "audio");
  const durationMs = Math.round(Number(format?.duration) * 1000);
  if (!video || !audio || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error("The source MP4 needs a video track, an audio track, and a known duration.");
  }
  const start = Number(format.start_time) || 0;
  const offset = (stream) => Math.round((Number(stream.start_time ?? start) - start) * 1000);
  return { durationMs, width: video.width, height: video.height, videoStartMs: offset(video), audioStartMs: offset(audio) };
}

export function normalizeSessionRender(manifest, durationMs, { literalCaptions = false } = {}) {
  const title = captionMarkdown(label(manifest.title, "title", 200)).message;
  if (!title) throw new Error("A title is required.");
  const startMs = millisecond(manifest.startMs ?? 0, "Range start", 0, durationMs - 1);
  const endMs = millisecond(manifest.endMs ?? durationMs, "Range end", startMs + 1, durationMs);
  const orientation = manifest.orientation ?? "landscape";
  if (!["portrait", "landscape"].includes(orientation)) throw new Error("Invalid orientation.");
  for (const name of ["coverOnly", "includeCoverFrame"]) {
    if (manifest[name] != null && typeof manifest[name] !== "boolean") throw new Error(`Invalid ${name}.`);
  }
  const timed = (list, name, limit, fields) => cues(list, name, limit).map((cue) => ({
    startMs: millisecond(cue?.startMs, `${name} start`, 0, durationMs - 1),
    ...fields(cue),
  })).sort((a, b) => a.startMs - b.startMs);
  const captionFields = (cue) => ({
    endMs: millisecond(cue.endMs, "Cue end", cue.startMs + 1, durationMs),
    text: label(cue.text, "cue text", 2000),
    speaker: captionMarkdown(label(cue.speaker, "speaker", 100)).message,
  });
  let keys = manifest.keys;
  if (manifest.keyboardEvents != null) {
    if (keys != null || !Array.isArray(manifest.keyboardAnchors) || manifest.keyboardAnchors.length !== 2) {
      throw new Error("Provide either synchronized keys or keyboard events with two sync anchors.");
    }
    const [first, last] = manifest.keyboardAnchors;
    const sourceTime = keyboardClockMapping(first, last);
    millisecond(first.sourceMs, "First sync anchor", 0, durationMs - 1);
    millisecond(last.sourceMs, "Last sync anchor", first.sourceMs + 1, durationMs);
    keys = cues(manifest.keyboardEvents, "keyboard events", 250_000).map((cue) => {
      if (!Number.isFinite(cue?.keyboardMs)) throw new Error("Keyboard event has no valid clock time.");
      return { startMs: Math.round(sourceTime(cue.keyboardMs)), key: cue.key };
    }).filter((cue) => cue.startMs >= 0 && cue.startMs < durationMs);
  }
  if (manifest.style != null && manifest.style !== "speech-3d") throw new Error("Unknown render style.");
  if (manifest.style === "speech-3d" && endMs - startMs > 480_000) throw new Error("Choose a segment of up to 8 minutes.");
  const audioFeatures = manifest.audioFeatures;
  if (audioFeatures != null && (manifest.style !== "speech-3d" || !Array.isArray(audioFeatures)
      || audioFeatures.length !== Math.ceil(endMs * fps / 1000) - Math.floor(startMs * fps / 1000)
      || !audioFeatures.every((row) => Array.isArray(row) && row.length === 4 && row.every((value, index) =>
        Number.isFinite(value) && value >= (index === 2 ? -1 : 0) && value <= 1)))) {
    throw new Error("Saved audio measurements do not match the clip frames.");
  }
  const captions = timed(manifest.captions, "captions", 30_000, captionFields);
  return {
    source: manifest.source, coverImage: manifest.coverImage ?? null, title, startMs, endMs, orientation, style: manifest.style, audioFeatures,
    hook: captionMarkdown(label(manifest.hook, "thumbnail hook", 200)).message || title,
    opening: captionMarkdown(label(manifest.opening, "opening text", 300)).message || title,
    credits: captionMarkdown(label(manifest.credits, "credits", 1200, "Thanks for watching")).message,
    openingMs: millisecond(manifest.openingMs ?? 2500, "Opening", 0, 60_000),
    creditsMs: millisecond(manifest.creditsMs ?? 2500, "Credits", 0, 60_000),
    coverMs: millisecond(manifest.coverMs ?? startMs, "Cover time", startMs, endMs - 1),
    coverOnly: manifest.coverOnly === true,
    includeCoverFrame: manifest.includeCoverFrame === true,
    captions: literalCaptions ? captions.filter(({ text }) => text) : visibleCaptionCues(captions),
    replies: timed(manifest.replies, "replies", 2000, captionFields).flatMap((cue) => {
      const { message } = captionMarkdown(cue.text);
      return message.trim() ? [{ ...cue, text: message }] : [];
    }),
    keys: timed(keys, "keys", 250_000, (cue) => ({ key: label(cue.key, "key", 40) })),
    voice: timed(manifest.voice, "voice", 2000, (cue) => ({
      endMs: millisecond(cue.endMs, "Voice end", cue.startMs + 1, durationMs),
      file: cue.file,
    })),
  };
}

async function speechLevels(source, input, ffmpeg) {
  const { startMs, endMs } = input;
  const sampleRate = 16000;
  const { stdout } = await run(ffmpeg, ["-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
    "-ss", String(startMs / 1000), "-i", source, "-t", String((endMs - startMs) / 1000),
    "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "pipe:1"],
  { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
  let smoothed = 0;
  return Array.from({ length: sessionFrames(input, fps).body }, (_, frame) => {
    const first = Math.round(frame * sampleRate / fps);
    const last = Math.min(stdout.length / 2, Math.round((frame + 1) * sampleRate / fps));
    let sum = 0;
    for (let at = first; at < last; at++) sum += (stdout.readInt16LE(at * 2) / 32768) ** 2;
    const rms = Math.sqrt(sum / Math.max(1, last - first));
    smoothed = Math.max(rms, smoothed * 0.76);
    return Math.min(1, Math.round(smoothed * 6000) / 1000);
  });
}

export function normalizeCaptionRender(manifest) {
  if (typeof manifest.captionStyle !== "string" || !Object.hasOwn(exportCaptionStyles, manifest.captionStyle)) throw new Error("Unknown caption style.");
  const durationMs = millisecond(manifest.durationMs, "Caption duration", 1000, 480_000);
  const untimed = isScrollingCreditsCaption(manifest.captionStyle);
  const typing = manifest.captionStyle === "rgb-typing";
  const characterMentions = manifest.captionStyle === mentionCaption;
  const typingCues = typing && cues(manifest.typingCues, "typing cues", 8000);
  if (typing && (!typingCues.every((cue, index) => Number.isFinite(cue?.startMs)
      && cue.startMs >= (typingCues[index - 1]?.startMs ?? 0) && cue.startMs < durationMs
      && typeof cue.text === "string" && cue.text.length <= 288 && cue.text.isWellFormed()
      && typeof cue.key === "string" && cue.key.length <= 5 && cue.key.isWellFormed())
    || !typingCues.some(({ text, key }) => text.trim() || key))) {
    throw new Error("Invalid typing cues in the selected range.");
  }
  const input = normalizeSessionRender({
    title: "Captions", style: "speech-3d", orientation: manifest.orientation,
    openingMs: 0, creditsMs: 0, captions: manifest.captions, audioFeatures: manifest.audioFeatures,
  }, durationMs, { literalCaptions: characterMentions });
  if (!untimed && !typing && !input.captions.length) throw new Error("The selected range has no timed words.");
  let mentions;
  if (characterMentions) {
    const cast = new Map(cues(manifest.cast, "clip cast", 100).map((entry) => {
      if (typeof entry?.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/u.test(entry.id)) throw new Error("Invalid clip character key.");
      const name = label(entry.name, "character name", 150);
      if (!name) throw new Error("A clip character needs a name.");
      return [entry.id, { name, icon: entry.icon }];
    }));
    const words = clipMentionWords(input.captions);
    mentions = timeStoryMentions(words, validateStoryMentions(words.pieces.join(""), manifest.mentions)).map((mention) => {
      const entry = cast.get(mention.characterId);
      if (!entry) throw new Error("A character mention is missing from the clip cast.");
      return { ...mention, ...entry };
    });
  }
  return { ...input, captionStyle: manifest.captionStyle, resolution: normalizeExportResolution(manifest.resolution),
    ...(typing && { typingCues }),
    ...(untimed && { creditsText: normalizeCreditsText(manifest.creditsText) }),
    ...(characterMentions && { mentions }),
    ...((manifest.captionStyle === "narration-2" || characterMentions) && { highlightColor: normalizeNarrationHighlight(manifest.highlightColor) }),
    ...(supportsGuitarStringSettings(manifest.captionStyle) && { guitarString: normalizeGuitarStringSettings(manifest.guitarString) }) };
}

async function storyGuitarStringAudio(scenes, root, ffmpeg) {
  for (const scene of scenes) {
    if (scene.caption !== guitarStringV3Caption || !scene.speech?.length) continue;
    const displayMs = scene.endMs - scene.startMs - (scene.cardMs ?? 0);
    const levels = new Float32Array(Math.ceil(displayMs * fps / 1000));
    const voice = scene.voice ? [{ file: scene.voice, atMs: scene.voiceStartMs ?? 0, durationMs: displayMs - (scene.voiceStartMs ?? 0) }] : [];
    for (const { file, atMs, durationMs } of [...voice, ...(scene.voiceClips ?? [])]) {
      const measured = await speechLevels(path.join(root, file), { startMs: 0, endMs: durationMs }, ffmpeg);
      const first = Math.round(atMs * fps / 1000);
      for (let i = 0; i < measured.length && first + i < levels.length; i++) {
        levels[first + i] = Math.max(levels[first + i], measured[i]);
      }
    }
    scene.audioFeatures = Array.from(levels, (energy, i) =>
      [energy, 0, 0, Math.min(1, 3 * Math.max(0, energy - (levels[i - 1] ?? 0)))]);
  }
}

async function storyRenderInput(manifest, root) {
  const { render } = manifest;
  const durationMs = millisecond(render?.durationMs, "Runtime", 500, 480_000);
  if (!["landscape", "portrait"].includes(render.orientation)) throw new Error("Invalid story orientation.");
  const resolution = normalizeExportResolution(render.resolution);
  if (render.pacing != null) {
    const { minimumCutMs, slowCps, fastCps } = render.pacing;
    millisecond(minimumCutMs, "Minimum cut time", 500, 480_000);
    if (!Number.isSafeInteger(slowCps) || !Number.isSafeInteger(fastCps) || slowCps < 1 || fastCps < slowCps || fastCps > 2000) {
      throw new Error("Invalid scrolling text rates.");
    }
    if (render.pacing.readingWpm != null
      && (!Number.isSafeInteger(render.pacing.readingWpm) || render.pacing.readingWpm < 30 || render.pacing.readingWpm > 1200)) {
      throw new Error("Invalid static reading rate.");
    }
  }
  millisecond(render.coverMs ?? 0, "Cover time", 0, durationMs - 34);
  if (render.range != null) {
    millisecond(render.range.startMs, "Preview start", 0, durationMs - 500);
    millisecond(render.range.endMs, "Preview end", render.range.startMs + 500, durationMs);
  }
  const assets = new Set();
  const staged = async (file, extensions) => {
    if (file != null) assets.add(await inputFile(root, file, extensions));
  };
  await staged(render.music, /\.wav$/iu);
  if (!Array.isArray(render.scenes)) throw new Error("Invalid story scene list.");
  const scenes = render.scenes;
  let nextMs = 0;
  for (const scene of scenes) {
    if (scene.startMs !== nextMs || !Object.hasOwn(storyCaptionStyles, scene.caption)) {
      throw new Error("Invalid story scene timeline.");
    }
    nextMs = millisecond(scene.endMs, "Scene end", nextMs + 34, durationMs);
    if (typeof scene.message !== "string" || (!render.captionTextPrepared && !scene.message.trim())) throw new Error("Story message is empty.");
    if (scene.textPace != null && (scene.textPace !== "slow" || !isScrollingStoryCaption(scene.caption))) {
      throw new Error("Invalid scrolling text pace.");
    }
    if (scene.senderLabel != null && !label(scene.senderLabel, "sender label", 150)) throw new Error("Missing sender label.");
    millisecond(scene.cardMs ?? 0, "Interaction card", 0, scene.endMs - scene.startMs - 34);
    await staged(scene.voice, /\.wav$/iu);
    const displayMs = scene.endMs - scene.startMs - (scene.cardMs ?? 0);
    if (scene.voiceStartMs != null) millisecond(scene.voiceStartMs, "Narration start", 0, displayMs - 34);
    for (const clip of scene.voiceClips ?? []) {
      millisecond(clip.atMs, "Speech playback start", 0, displayMs - 34);
      millisecond(clip.durationMs, "Speech playback duration", 34, displayMs - clip.atMs);
      await staged(clip.file, /\.wav$/iu);
    }
    for (const entry of [scene.sender, scene.receiver, scene.language, scene.channel]) {
      if (!label(entry?.name, "registry name", 150)) throw new Error("Missing story registry name.");
      await staged(entry.icon, /\.(svg|png|jpe?g|webp)$/iu);
    }
    if (scene.caption === mentionCaption) {
      if (!render.captionTextPrepared || !scene.voice || !Array.isArray(scene.words?.timings) || !scene.words.timings.length
        || !Array.isArray(scene.mentions) || scene.mentions.length > 100) throw new Error("Invalid Narration 3 caption.");
      let previousEnd = 0;
      for (const mention of scene.mentions) {
        millisecond(mention.start, "Mention start offset", previousEnd, scene.message.length - 1);
        previousEnd = millisecond(mention.end, "Mention end offset", mention.start + 1, scene.message.length);
        millisecond(mention.atMs, "Mention time", 0, displayMs - mentionPopupDurationMs);
        if (!label(mention.name, "mentioned character", 150)) throw new Error("Missing mentioned character name.");
        await staged(mention.icon, /\.(svg|png|jpe?g|webp)$/iu);
      }
    }
  }
  if (render.overlays != null) {
    if (!Array.isArray(render.overlays)) throw new Error("Invalid livestream chat overlays.");
    for (const overlay of render.overlays) {
      millisecond(overlay.startMs, "Chat start", 0, durationMs - 34);
      millisecond(overlay.endMs, "Chat end", overlay.startMs + 34, durationMs);
      if (typeof overlay.message !== "string" || !overlay.message.trim() || !label(overlay.name, "chat sender", 150)) {
        throw new Error("Invalid livestream chat message.");
      }
    }
  }
  if (nextMs !== durationMs) throw new Error("Story scenes must span the runtime.");
  const input = render.captionTextPrepared ? render : {
    ...render,
    scenes: scenes.map((scene) => {
      const projection = captionMarkdown(scene.message, { literal: isScrollingStoryCaption(scene.caption) || isScrollingCreditsCaption(scene.caption) });
      const { message, offsets } = projection;
      return {
        ...scene, message, highlights: captionSpans(offsets, scene.highlights ?? []),
        ...Object.fromEntries(["sender", "receiver", "language", "channel"].map((kind) =>
          [kind, { ...scene[kind], name: captionMarkdown(scene[kind].name).message || scene[kind].name }])),
        ...(scene.senderLabel && { senderLabel: captionMarkdown(scene.senderLabel).message }),
        ...(scene.keyCues && { keyCues: captionCueText(scene.keyCues, "", projection).filter(({ text }) => text) }),
        ...(scene.speech && { speech: visibleCaptionCues(scene.speech) }),
        ...(scene.words && { words: { ...scene.words,
          pieces: captionCueText(scene.words.pieces.map((text) => ({ text })), "", projection).map(({ text }) => text) } }),
      };
    }),
    ...(render.overlays && { overlays: render.overlays.map((overlay) => {
      const { message, offsets } = captionMarkdown(overlay.message);
      return { ...overlay, message, highlights: captionSpans(offsets, overlay.highlights ?? []),
        name: captionMarkdown(overlay.name).message || overlay.name };
    }) }),
  };
  if (scenes.some(({ caption }) => caption === "narration-2" || caption === mentionCaption)) {
    input.highlightColor = normalizeNarrationHighlight(render.highlightColor);
  }
  return { input: { ...input, resolution }, assets };
}

function keyboardClickWav() {
  const samples = 2400;
  const rate = 48000;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  let seed = 741;
  for (let i = 0; i < samples; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const time = i / rate;
    const signal = (seed / 0xffffffff - .5) * .55 + Math.sin(time * Math.PI * 2 * 860) * .22;
    bytes.writeInt16LE(Math.round(18000 * signal * Math.exp(-time * 140)), 44 + i * 2);
  }
  return bytes;
}

export async function runContainerJob({ manifest, inputDirectory, outputDirectory, browserExecutable, ffprobe, ffmpeg = "ffmpeg" }) {
  if (manifest?.version !== 1 || !["session.inspect", "session.render", "session.render-captions", "session.render-story", "session.render-clock-scene"].includes(manifest.task)) {
    throw new Error("Unknown container job version or task.");
  }
  const stage = (name) => console.log(JSON.stringify({ type: "stage", name }));
  stage("preparing media");
  const root = await fs.realpath(inputDirectory);
  const output = await fs.realpath(outputDirectory);
  if (output === root || output.startsWith(root + path.sep) || root.startsWith(output + path.sep)) {
    throw new Error("Mount separate input and output directories.");
  }
  if ((await fs.readdir(output)).length) throw new Error("Use an empty output directory for each job attempt.");
  const captionsOnly = manifest.task === "session.render-captions";
  const story = manifest.task === "session.render-story" ? await storyRenderInput(manifest, root) : null;
  const clock = manifest.task === "session.render-clock-scene"
    ? { input: JSON.parse(await fs.readFile(await inputFile(root, "clock.json", /^clock\.json$/u), "utf8")),
      photo: await inputFile(root, "clock.png", /^clock\.png$/u) } : null;
  if (clock && manifest.outputs !== undefined && (!Array.isArray(manifest.outputs)
    || new Set(manifest.outputs).size !== manifest.outputs.length
    || manifest.outputs.some((name) => !Object.hasOwn(clockExtraOutputs, name)))) throw new Error("Unknown Clock Scene export.");
  if (clock?.input.edit.fullFrame && !clock.input.photoSize) {
    // Queued work from before native framing still has its original 4:5 output contract.
    clock.input.edit = { ...clock.input.edit, fullFrame: false, legacyFullFrame: true };
  }
  const source = captionsOnly || story || clock ? null : await inputFile(root, manifest.source, /\.mp4$/iu);
  const media = source ? await inspectSessionMedia(source, ffprobe) : null;
  if (manifest.task === "session.inspect") {
    await run(ffmpeg, ["-nostdin", "-v", "error", "-i", source, "-map", "0:a:0",
      "-ac", "1", "-ar", "16000", "-n", path.join(output, "source-audio.wav")]);
    return { ...media, audio: "source-audio.wav" };
  }

  const input = clock?.input ?? story?.input ?? (captionsOnly ? normalizeCaptionRender(manifest) : normalizeSessionRender(manifest, media.durationMs));
  const resolution = input.resolution ?? 1080;
  const scale = resolution / 1080;
  if (source && input.style === "speech-3d" && !input.audioFeatures) input.audioLevels = await speechLevels(source, input, ffmpeg);
  if (story) await storyGuitarStringAudio(input.scenes, root, ffmpeg);
  // Stage only referenced assets. The composition can never see sibling job files.
  const working = await fs.mkdtemp(path.join(output, ".session-"));
  try {
    const assets = path.join(working, "assets");
    await fs.mkdir(assets);
    const filenames = new Set(clock ? [clock.photo] : story?.assets ?? (source ? [source] : []));
    for (const { icon } of captionsOnly ? input.mentions ?? [] : []) {
      if (icon != null) filenames.add(await inputFile(root, icon, /^icon-[0-9]+\.(?:svg|png|jpg|webp)$/u));
    }
    if (input.coverImage != null) {
      filenames.add(await inputFile(root, input.coverImage, /\.(png|jpe?g|webp)$/iu));
    }
    for (const cue of input.voice ?? []) {
      filenames.add(await inputFile(root, cue.file, /\.(wav|mp3|m4a)$/iu));
    }
    stage("bundling the composition");
    const serveUrl = await bundle({
      entryPoint,
      publicDir: assets,
      outDir: path.join(working, "bundle"),
      enableCaching: false,
      onProgress: () => {},
      webpackOverride(config) {
        // The worker is JSX-only. Don't let Remotion's loader use the legacy
        // TypeScript API when the application's TypeScript 7 is installed.
        for (const rule of config.module.rules) {
          if (!rule || !Array.isArray(rule.use)) continue;
          for (const loader of rule.use) {
            if (loader?.loader?.endsWith("/esbuild-loader/index.js")) {
              loader.options = { ...loader.options, tsconfigRaw: {} };
            }
          }
        }
        return config;
      },
    });
    const publicDirectory = path.join(serveUrl, "public");
    await fs.mkdir(publicDirectory, { recursive: true });
    for (const filename of filenames) {
      await fs.copyFile(filename, path.join(publicDirectory, path.basename(filename)));
    }
    if (story && input.scenes.some(({ caption }) => caption === "rgb-typing")) {
      input.keyboardClick = "director-keyboard-click.wav";
      await fs.writeFile(path.join(publicDirectory, input.keyboardClick), keyboardClickWav());
    }
    const inputProps = { input: { ...input, renderScale: scale }, fps };
    const selection = { serveUrl, inputProps, browserExecutable, logLevel: "warn" };
    stage("opening the composition in Chromium");
    if (!captionsOnly && !story && !clock) {
      const cover = await selectComposition({ ...selection, id: "session-cover" });
      await renderStill({ ...selection, composition: cover, output: path.join(output, "cover.png") });
      if (input.coverOnly) return { ...media, cover: "cover.png" };
    }

    const usesWebGl = input.style === "speech-3d" && !["narration-1", "narration-2", mentionCaption, "rgb-typing"].includes(input.captionStyle)
      && !isScrollingCreditsCaption(input.captionStyle)
      || story && input.scenes.some(({ caption }) => isTimedGuitarCaption(caption));
    const usesV3 = input.captionStyle === guitarStringV3Caption || story && input.scenes.some(({ caption }) => caption === guitarStringV3Caption);
    const renderOptions = usesWebGl
      ? { ...selection, chromiumOptions: { gl: "swangle" }, concurrency: usesV3 ? 1 : 2 }
      : selection;
    const composition = await selectComposition({ ...renderOptions, id: clock ? "clock-scene" : story ? "director-story" : captionsOnly ? "session-captions" : "session-video" });
    if (story) {
      const frame = Math.min(composition.durationInFrames - 1, Math.round((input.coverMs ?? 0) * fps / 1000));
      stage("rendering the story cover");
      await renderStill({ ...renderOptions, composition, frame, scale, output: path.join(output, "cover.png") });
    }
    const video = captionsOnly ? "captions.mov" : "video.mp4";
    let lastProgress = -1;
    const frameRange = story && input.range ? [
      Math.round(input.range.startMs * fps / 1000), Math.round(input.range.endMs * fps / 1000) - 1,
    ] : undefined;
    let renderStage = "rendering video frames";
    stage(renderStage);
    await renderMedia({ ...renderOptions, composition, frameRange, scale,
      ...(captionsOnly ? { codec: "prores", proResProfile: "4444", pixelFormat: "yuva444p10le", imageFormat: "png", muted: true }
        : { codec: "h264", audioCodec: "aac", ...(clock && { muted: true }) }),
      outputLocation: path.join(output, video),
      onProgress: ({ progress, renderedDoneIn, stitchStage }) => {
        const nextStage = stitchStage === "muxing" ? "muxing the video"
          : renderedDoneIn == null ? "rendering video frames" : "encoding the video";
        if (nextStage !== renderStage) {
          renderStage = nextStage;
          stage(renderStage);
          lastProgress = -1;
        }
        const percent = Math.floor(progress * 20) * 5;
        if (percent > lastProgress) {
          lastProgress = percent;
          console.log(JSON.stringify({ type: "progress", percent }));
        }
      },
    });
    if (clock) {
      const outputs = {};
      for (const name of manifest.outputs ?? []) {
        const { filename } = clockExtraOutputs[name];
        const outputLocation = path.join(output, filename);
        if (name === "photo") await fs.copyFile(clock.photo, outputLocation);
        else {
          const layer = await selectComposition({ ...selection, id: `clock-${name}` });
          stage("rendering video frames");
          await renderMedia({ ...selection, composition: layer, muted: true, outputLocation,
            ...(name === "overlay" ? { codec: "prores", proResProfile: "4444", pixelFormat: "yuva444p10le", imageFormat: "png" }
              : { codec: "h264" }) });
        }
        outputs[name] = filename;
      }
      return { video, width: composition.width, height: composition.height, fps, durationInFrames: composition.durationInFrames, outputs };
    }
    return { ...media, ...(!captionsOnly && { cover: "cover.png" }), video, fps,
      ...sessionDimensions(input.orientation, resolution), durationInFrames: frameRange ? frameRange[1] - frameRange[0] + 1 : composition.durationInFrames,
      ...(!story && { frames: sessionFrames(input, fps) }) };
  } finally {
    await fs.rm(working, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , manifestPath = "/input/job.json", inputDirectory = "/input", outputDirectory = "/output"] = process.argv;
  try {
    if ((await fs.stat(manifestPath)).size > 20 * 1024 * 1024) throw new Error("Job manifest is too large.");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const result = await runContainerJob({ manifest, inputDirectory, outputDirectory,
      browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE });
    await fs.writeFile(path.join(outputDirectory, "result.json"), JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    console.error(JSON.stringify({ type: "error", message: error.message }));
    process.exitCode = 1;
  }
}

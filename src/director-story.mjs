import { captionCueText, captionMarkdown } from "../video/src/session-remotion/caption-markdown.mjs";
import { escapeStoryMarkup, storyCaptionPresentation, storyMessagePresentation, validateStoryAudioRanges } from "../video/src/session-remotion/story-emphasis.mjs";
import { creditsDurationMs, isScrollingCreditsCaption } from "../video/src/session-remotion/credits-scroll.mjs";
import { defaultStoryPacing, isTimedGuitarCaption, hasInteractionCard, isScrollingStoryCaption, storyAgentRevealMs, storyCaptionStyles, storyCardMs, storyOverlayChannel, storyScrollTiming } from "../video/src/session-remotion/story-caption-spec.mjs";
import { normalizeNarrationHighlight } from "../video/src/session-remotion/narration-settings.mjs";
import { mentionCaption, mentionPopupDurationMs, timeStoryMentions, validateStoryMentions } from "../video/src/session-remotion/story-mentions.mjs";
import { alignTimedWordsToDisplay } from "../video/src/word-timing.mjs";
import { speechSegmentText, speechWordsInRange } from "./director-speech.mjs";
import { maxMusicMarkTypes, withClockAnchorTypes } from "../video/src/session-remotion/clock-social.mjs";

export const registryKinds = ["characters", "languages", "channels"];
export const captionTypes = Object.keys(storyCaptionStyles);
export const defaultMarkTypes = [
  { id: "beat", name: "Beat", key: "f" },
  { id: "hard", name: "Hard beat", key: "j" },
  { id: "soft", name: "Soft beat", key: "d" },
  { id: "key", name: "Key change", key: "k" },
  { id: "chord", name: "Chord change", key: "l" },
];
const entryKey = /^[a-z0-9][a-z0-9_-]{0,99}$/u;
const markId = /^[a-z0-9-]{1,60}$/u;
const musicLimit = 86_400_000;
export const spokenAudioChannel = { id: "spoken_audio", name: "Spoken audio" };
export const livestreamChatChannel = { id: "livestream_chat", name: "Livestream chat" };
const builtIn = {
  characters: { narrator: "Narrator", viewer: "Viewer", unidentified: "Unidentified participant", human: "Human",
    terminal: "Terminal", livestream_chatters: "Livestream chatters" },
  languages: { english: "English", unspecified_language: "Unspecified language" },
  channels: { title_card: "Title card", credits: "Credits", narration: "Narration", introduction: "Introduction",
    unspecified_channel: "Unspecified channel", chat: "Chat", keyboard: "Keyboard", terminal: "Terminal",
    [spokenAudioChannel.id]: spokenAudioChannel.name, [livestreamChatChannel.id]: livestreamChatChannel.name },
};

export function storyError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function label(text, name, maximum) {
  if (typeof text !== "string" || !text.trim() || text.length > maximum) throw storyError(`Enter ${name} (up to ${maximum} characters).`);
  return text.trim();
}

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw storyError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function key(value) {
  if (typeof value !== "string" || !entryKey.test(value)) throw storyError("Use a stable registry key with lowercase letters, numbers, underscores or hyphens.");
  return value;
}

const normalized = (value) => value.normalize("NFKC").trim().toLowerCase();

function tableFor(kind) {
  if (!registryKinds.includes(kind)) throw storyError("Choose characters, languages, or channels.");
  return `show_${kind}`;
}

function publicEntry(row, kind) {
  return {
    id: row.entry_key, name: row.name, description: row.description, aliases: JSON.parse(row.aliases_json),
    iconFileId: row.icon_file_id == null ? null : Number(row.icon_file_id),
    ...(kind === "characters" && { quoteIcon: Boolean(row.quote_icon) }),
    archived: Boolean(row.archived), revision: Number(row.revision),
    system: kind === "characters" && Object.hasOwn(builtIn.characters, row.entry_key),
  };
}

export function validateMusicMarks(input, durationMs = musicLimit) {
  if (!Array.isArray(input?.types) || !input.types.length || input.types.length > maxMusicMarkTypes
    || !Array.isArray(input.marks) || input.marks.length > 10_000) {
    throw storyError(`A music track supports 1–${maxMusicMarkTypes} mark types and up to 10,000 marks.`);
  }
  const ids = new Set();
  const keys = new Set();
  const types = input.types.map((type) => {
    const id = type?.id;
    const shortcut = String(type?.key ?? "").toLowerCase();
    if (typeof id !== "string" || !markId.test(id) || ids.has(id)
      || (shortcut && (!/^[a-z0-9]$/u.test(shortcut) || keys.has(shortcut)))) {
      throw storyError("Use unique mark types and single-letter or digit shortcuts.");
    }
    ids.add(id);
    if (shortcut) keys.add(shortcut);
    return { id, name: label(type.name, "a mark name", 60), key: shortcut };
  });
  const seen = new Set();
  const marks = input.marks.map((mark) => {
    if (typeof mark?.id !== "string" || !markId.test(mark.id) || seen.has(mark.id) || !ids.has(mark.type)) {
      throw storyError("Each music mark needs a unique ID and a saved type.");
    }
    seen.add(mark.id);
    return { id: mark.id, type: mark.type, ms: integer(mark.ms, 0, durationMs, "Mark time") };
  }).sort((a, b) => a.ms - b.ms || a.id.localeCompare(b.id));
  return { types, marks };
}

export function captionFor(line) {
  if (line.caption) return line.caption;
  if (line.C === "title_card") return "opening";
  if (line.C === "credits") return "credits";
  if (["narration", "introduction"].includes(line.C) || (line.X === "narrator" && line.Y === "viewer")) return "narration-1";
  return "interaction";
}

export function storyPlaybackCaption(story, line) {
  const caption = captionFor(line);
  return story.alternating && caption === "interaction" ? "message" : caption;
}

export function storyDisplayNames(references) {
  const names = Object.fromEntries(registryKinds.map((kind) => [kind, new Map((references?.[kind] ?? []).map(({ id, name }) => [id, name]))]));
  const resolve = (kind, id) => names[kind].get(id) ?? (Object.hasOwn(builtIn[kind], id) ? builtIn[kind][id] : id.replace(/[_-]+/gu, " "));
  return (line) => [line.senderLabel ?? resolve("characters", line.X), resolve("characters", line.Y),
    resolve("languages", line.L), resolve("channels", line.C)].map((name) => captionMarkdown(name).message).join(" ");
}

function staticReadingMs(text, rate) {
  return Math.ceil((text.match(/\S+/gu)?.length ?? 0) * 60_000 / rate);
}

export function storyInteractionCardMs(story, caption, identityText) {
  if (!hasInteractionCard(story.alternating, caption)) return 0;
  return Math.max(storyCardMs, story.pacing?.readingWpm ? staticReadingMs(identityText, story.pacing.readingWpm) : 0);
}

export function storySceneMinimumMs(story, line, caption = storyPlaybackCaption(story, line), identityText = storyDisplayNames()(line)) {
  const scrollingCredits = isScrollingCreditsCaption(caption);
  if (!story.pacing && !scrollingCredits && !["agent-stream", "livestream-chat"].includes(caption)) return 0;
  const { minimumCutMs, slowCps, readingWpm } = story.pacing ?? defaultStoryPacing;
  const { message, highlights } = storyCaptionPresentation(line, caption);
  const width = story.orientation === "portrait" ? 1080 : 1620;
  const visualMs = isScrollingStoryCaption(caption)
    ? storyScrollTiming(message, highlights, caption, width, story.pacing, line.textPace).minimumMs
    : caption === "agent-stream" ? storyAgentRevealMs(message) + 350
    : caption === "livestream-chat" ? chatTravelMs(message)
    : scrollingCredits ? creditsDurationMs(message, caption)
    : readingWpm && ["interaction", "opening", "credits"].includes(caption)
      ? staticReadingMs(caption === "interaction" ? identityText + " " + message : message, readingWpm)
    : ["message", "interaction", "opening", "credits"].includes(caption)
      ? Math.ceil(Array.from(message).length * 1000 / slowCps) : 0;
  return Math.max(minimumCutMs, visualMs) + storyInteractionCardMs(story, caption, identityText);
}

function chatTravelMs(message) {
  return Math.max(3600, Math.min(12000, message.length * 55));
}

export function extendStoryTimeline(lines, durationMs, minimums) {
  let earliest = 0;
  const natural = lines.map((line, index) => {
    const timestamp = Math.max(line.timestamp, earliest);
    earliest = timestamp + minimums[index];
    return { ...line, timestamp };
  });
  return { lines: natural, durationMs: Math.max(durationMs, earliest) };
}

export function mainStoryTimeline(story) {
  const concurrent = new Set(story.concurrentChannels);
  const lines = [];
  const indexes = [];
  let removedMs = 0;
  for (const [index, line] of story.lines.entries()) {
    if (concurrent.has(storyOverlayChannel(line))) {
      removedMs += (story.lines[index + 1]?.timestamp ?? story.durationMs) - line.timestamp;
    } else {
      indexes.push(index);
      lines.push({ ...line, timestamp: line.timestamp - removedMs });
    }
  }
  // Saved revisions can predate the recognition of legacy livestream scenes.
  if (!lines.length) return { lines: story.lines, indexes: story.lines.map((_line, index) => index), durationMs: story.durationMs };
  return { lines, indexes, durationMs: Math.max(500, story.durationMs - removedMs) };
}

export function nextStoryBeatCuts(lines, marks, durationMs, { minimums, musicLoop } = {}) {
  const natural = extendStoryTimeline(lines, durationMs, minimums);
  const lengths = natural.lines.map(({ timestamp }, index) =>
    (natural.lines[index + 1]?.timestamp ?? natural.durationMs) - timestamp);
  const period = musicLoop ? musicLoop.endMs - musicLoop.startMs : 0;
  const beats = (period ? marks.filter(({ ms }) => ms >= musicLoop.startMs && ms < musicLoop.endMs)
    .map(({ ms }) => ms - musicLoop.startMs) : marks.map(({ ms }) => ms));
  let remaining = lengths.reduce((sum, length) => sum + length, 0);
  let end = 0;
  const cuts = lengths.map((length) => {
    const start = end;
    const earliest = start + length;
    remaining -= length;
    if (beats.length) {
      const cycle = period ? Math.floor(earliest / period) : 0;
      const offset = cycle * period;
      let low = 0;
      let high = beats.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (beats[middle] < earliest - offset) low = middle + 1;
        else high = middle;
      }
      const next = beats[low];
      const beat = next == null && period ? offset + period + beats[0] : offset + (next ?? Infinity);
      end = beat <= Math.min(earliest + 350, 480_000 - remaining) ? beat : earliest;
    } else end = earliest;
    return start;
  });
  return { cuts, durationMs: end };
}

export function storyChatOverlays(story, mainIndexes, cuts, durationMs) {
  const overlays = [];
  const append = (fromIndex, toIndex, start, end) => {
    const count = toIndex - fromIndex;
    for (let index = fromIndex; index < toIndex; index++) {
      const line = story.lines[index];
      const { message, highlights } = storyCaptionPresentation(line, "livestream-chat");
      if (!message.trim()) continue;
      const target = start + (end - start) * ((index - fromIndex) / count);
      const startMs = Math.min(Math.max(0, durationMs - 3600), Math.round(target));
      const length = Math.min(durationMs - startMs, chatTravelMs(message));
      overlays.push({ timestamp: line.timestamp, message, highlights, startMs, endMs: startMs + length, X: line.X, senderLabel: line.senderLabel });
    }
  };
  let fromIndex = 0;
  for (const [slot, index] of mainIndexes.entries()) {
    append(fromIndex, index, cuts[slot - 1] ?? 0, cuts[slot]);
    fromIndex = index + 1;
  }
  append(fromIndex, story.lines.length, overlays.at(-1)?.startMs ?? 0, durationMs);
  const laneEnds = Array(6).fill(0);
  return overlays.sort((a, b) => a.startMs - b.startMs).map((overlay) => {
    const lane = laneEnds.indexOf(Math.min(...laneEnds));
    laneEnds[lane] = overlay.endMs;
    return { ...overlay, lane };
  });
}

export function validateStory(input) {
  if (!Array.isArray(input?.lines)) throw storyError("Expected a “lines” array of scenes in the script JSON.");
  if (!input.lines.length) throw storyError("The script’s “lines” array is empty. Include at least one scene.");
  const durationMs = integer(input.durationMs, 500, Number.MAX_SAFE_INTEGER, "Runtime");
  let prior = -34;
  const lines = input.lines.map((line) => {
    if (!line || Object.keys(line).some((field) => !["timestamp", "X", "M", "Y", "L", "C", "senderLabel", "caption", "highlight", "highlights", "audioRanges", "textPace", "mentions"].includes(field))
      || (line.caption != null && !captionTypes.includes(line.caption))) throw storyError("Use the six script fields and supported caption styles.");
    if (line.textPace != null && (line.textPace !== "slow" || !isScrollingStoryCaption(line.caption))) {
      throw storyError("Slow text pace applies to Code Rain and Linux Terminal.");
    }
    if (line.highlight != null && typeof line.highlight !== "boolean") throw storyError("Use a boolean highlight for a whole beat.");
    const timestamp = integer(line.timestamp, 0, durationMs - 250, "Script timestamp");
    if (timestamp - prior < 34) throw storyError("Script lines must be at least 34 ms apart.");
    prior = timestamp;
    if (typeof line.M !== "string" || !line.M.trim()) throw storyError("Enter a message for each script line.");
    let mentions;
    try {
      if (!storyMessagePresentation(line).message.trim()) throw new Error("Enter a message for each script line.");
      if (line.mentions !== undefined) {
        mentions = validateStoryMentions(storyCaptionPresentation(line, mentionCaption).message, line.mentions);
      }
    } catch (error) { throw storyError(error.message); }
    return { timestamp, X: key(line.X), M: line.M, Y: key(line.Y), L: key(line.L), C: key(line.C),
      ...(line.senderLabel !== undefined && { senderLabel: label(line.senderLabel, "a sender label", 150) }),
      ...(line.caption && { caption: line.caption }), ...(line.highlight && { highlight: true }),
      ...(line.textPace && { textPace: line.textPace }),
      ...(line.highlights?.length && { highlights: line.highlights }),
      ...(line.audioRanges !== undefined && { audioRanges: line.audioRanges }),
      ...(mentions?.length && { mentions }) };
  });
  if (lines[0].timestamp !== 0) throw storyError("Start the first script line at 0 ms.");
  const orientation = input.orientation ?? "landscape";
  if (!["landscape", "portrait"].includes(orientation)) throw storyError("Choose an output orientation.");
  const musicFileId = input.musicFileId == null ? null : integer(input.musicFileId, 1, Number.MAX_SAFE_INTEGER, "Music file ID");
  let musicLoop;
  let musicDurationMs;
  if (input.musicLoop != null) {
    if (!musicFileId) throw storyError("Choose a music track for the loop.");
    if (input.musicLoop === "whole") {
      musicLoop = "whole";
      if (input.musicDurationMs != null) musicDurationMs = integer(input.musicDurationMs, 34, musicLimit, "Music track duration");
    } else {
      const startMs = integer(input.musicLoop.startMs, 0, musicLimit - 34, "Music loop start");
      const endMs = integer(input.musicLoop.endMs, startMs + 34, musicLimit, "Music loop end");
      musicLoop = { startMs, endMs };
    }
  }
  const coverMs = integer(input.coverMs ?? 0, 0, durationMs - 34, "Cover time");
  const evidence = input.evidence ?? [];
  if (!Array.isArray(evidence) || evidence.length > lines.length) throw storyError("Attach at most one evidence entry per script line.");
  const timestamps = new Set(lines.map(({ timestamp }) => timestamp));
  const provenance = evidence.map((entry) => {
    if (!entry || !timestamps.delete(entry.timestamp) || !["authored", "observed", "inferred", "hypothetical"].includes(entry.kind)) {
      throw storyError("Each evidence entry needs a unique script timestamp and a provenance type.");
    }
    const source = entry.source == null ? null : {
      fileId: integer(entry.source.fileId, 1, Number.MAX_SAFE_INTEGER, "Evidence file ID"),
      ms: entry.source.ms === null && entry.source.trackId != null ? null : integer(entry.source.ms, 0, musicLimit, "Evidence time"),
    };
    if (entry.kind === "observed" && source?.ms == null) throw storyError("An observed interaction needs a source time and file.");
    if (source && entry.source.trackId != null) {
      source.trackId = integer(entry.source.trackId, 1, Number.MAX_SAFE_INTEGER, "Evidence track ID");
      source.trackRevision = integer(entry.source.trackRevision, 1, Number.MAX_SAFE_INTEGER, "Evidence track revision");
      if (entry.source.entryId != null) source.entryId = integer(entry.source.entryId, 0, Number.MAX_SAFE_INTEGER, "Keyboard entry ID");
      if (entry.source.line != null) source.line = integer(entry.source.line, 1, Number.MAX_SAFE_INTEGER, "Transcript line");
      if (entry.source.textOffset != null) source.textOffset = integer(entry.source.textOffset, 0, Number.MAX_SAFE_INTEGER, "Keyboard text offset");
      if (entry.source.endMs != null && source.ms == null) throw storyError("A source range needs a start time.");
      if (entry.source.endMs != null) source.endMs = integer(entry.source.endMs, source.ms + 34, musicLimit, "Evidence end time");
    }
    return { timestamp: entry.timestamp, kind: entry.kind, source };
  });
  const sources = new Map(provenance.map(({ timestamp, source }) => [timestamp, source]));
  for (const line of lines) {
    const source = sources.get(line.timestamp);
    if (line.caption === mentionCaption) {
      if (!source?.trackId || source.ms == null || source.endMs == null) {
        throw storyError("Narration 3 needs a timed transcript range. Choose a spoken audio scene from the chronology.");
      }
      if (line.audioRanges !== undefined) throw storyError("Narration 3 plays the whole source range. Remove the explicit audio excerpts first.");
      continue;
    }
    const recordedSpeech = isTimedGuitarCaption(captionFor(line)) && Boolean(source?.trackId)
      && source.ms != null && source.endMs != null;
    if (!recordedSpeech && line.audioRanges === undefined) continue;
    if (!recordedSpeech) throw storyError("Audio ranges apply to a recorded speech line with timed evidence.");
    try {
      const { message, audioRanges } = storyMessagePresentation(line, { recordedSpeech });
      if (audioRanges === undefined) continue;
      const validated = validateStoryAudioRanges(audioRanges, source.endMs - source.ms, message);
      if (line.audioRanges !== undefined) line.audioRanges = validated;
    } catch (error) { throw storyError(error.message); }
  }
  let narrationHighlightColor;
  if (lines.some(({ caption }) => caption === "narration-2" || caption === mentionCaption)) {
    try { narrationHighlightColor = normalizeNarrationHighlight(input.narrationHighlightColor); }
    catch (error) { throw storyError(error.message); }
  }
  if (input.alternating != null && typeof input.alternating !== "boolean") throw storyError("Choose whether to show interaction cards.");
  const pacing = input.pacing == null ? null : {
    minimumCutMs: integer(input.pacing.minimumCutMs, 500, 480_000, "Minimum cut time"),
    slowCps: integer(input.pacing.slowCps, 1, 2000, "Slow visual text characters per second"),
    fastCps: integer(input.pacing.fastCps, 1, 2000, "Fast visual text characters per second"),
    ...(input.pacing.readingWpm != null && {
      readingWpm: integer(input.pacing.readingWpm, 30, 1200, "Static reading words per minute"),
    }),
  };
  if (pacing && pacing.fastCps < pacing.slowCps) throw storyError("Set the fast text rate at least as high as the slow rate.");
  const channels = input.concurrentChannels ?? [];
  if (!Array.isArray(channels) || channels.length > 100) throw storyError("Choose up to 100 concurrent channels.");
  const overlayChannels = lines.map(storyOverlayChannel);
  const eligible = new Set(overlayChannels);
  const concurrent = new Set(channels.map(key).filter((channel) => eligible.has(channel)));
  if (concurrent.size && overlayChannels.every((channel) => concurrent.has(channel))) {
    throw storyError("Leave at least one scene on the main timeline.");
  }
  const concurrentChannels = [...concurrent];
  return { version: 1, durationMs, orientation, musicFileId, coverMs, lines, evidence: provenance,
    ...(pacing && { pacing }),
    ...(concurrentChannels.length && { concurrentChannels }),
    ...(musicLoop && { musicLoop }),
    ...(musicDurationMs != null && { musicDurationMs }),
    ...(input.alternating && { alternating: true }),
    ...(narrationHighlightColor && { narrationHighlightColor }) };
}

export function storyCaptionTiming(text, words) {
  const { pieces, pieceIndexes } = alignTimedWordsToDisplay(text, words);
  return { pieces, timings: words.flatMap(({ startMs, endMs }, index) =>
    pieceIndexes[index] == null ? [] : [{ piece: pieceIndexes[index], startMs, endMs }]) };
}

export function storySpeechWords(track, startMs, endMs, expectedText) {
  const segment = track.data.segments.find((segment) => segment.startMs === startMs && segment.endMs === endMs);
  const captions = speechWordsInRange({ ...track.data, recording: { audioStartMs: 0 } }, startMs, endMs);
  const original = segment && speechSegmentText(segment).trim();
  const compact = (text) => text.replace(/\s+/gu, "");
  if (original !== expectedText && (!original || original.slice(0, 2000).toWellFormed() !== expectedText)
    && compact(captions.map(({ text }) => text).join("")) !== compact(expectedText)) {
    throw storyError("Keep the exact transcript words inside the selected recording range.");
  }
  return captions;
}

export function recordedMentionNarration(track, source, line) {
  if (track?.kind !== "speech" || track.revision !== source?.trackRevision || track.fileId !== source?.fileId) {
    throw storyError("A timed speech source changed. Regenerate the chronology before using Narration 3.", 409);
  }
  const { message: sourceText } = storyMessagePresentation(line);
  const { message } = storyCaptionPresentation(line, mentionCaption);
  const captions = storySpeechWords(track, source.ms, source.endMs, sourceText);
  const words = storyCaptionTiming(message, captionCueText(captions).map(({ text, ...cue }) => ({ ...cue, word: text })));
  if (!words.timings.length) throw storyError("No timed speech was found for the Narration 3 caption.");
  try {
    const mentions = timeStoryMentions(words, line.mentions ?? []);
    const durationMs = mentions.reduce((end, cue) => Math.max(end, cue.atMs + mentionPopupDurationMs), source.endMs - source.ms);
    return { words, mentions, durationMs };
  } catch (error) {
    throw storyError(error.message);
  }
}

export function clipMentionCaptions(track, { sourceFileId, trackRevision, startMs, endMs }) {
  if (track.kind !== "speech" || track.data.recording?.fileId !== sourceFileId || track.revision !== trackRevision) {
    throw storyError("Choose a current speech transcript aligned to this recording.", 409);
  }
  if (![startMs, endMs].every(Number.isSafeInteger) || startMs < 0 || endMs > 86_400_000
    || endMs - startMs < 1000 || endMs - startMs > 480_000) {
    throw storyError("Choose a caption duration from 1 second to 8 minutes.");
  }
  const captions = speechWordsInRange(track.data, startMs, endMs);
  if (!captions.length) throw storyError("No timed speech was found in this range.");
  if (captions.length > 8000 || captions.some(({ text }) => text.length > 200)) {
    throw storyError("The selected captions exceed the short render limit.");
  }
  return captions;
}

export class DirectorStory {
  constructor(database, organizer, ledger, tracks) {
    this.database = database;
    this.organizer = organizer;
    this.ledger = ledger;
    this.tracks = tracks;
  }

  transaction(work) {
    this.database.exec("START TRANSACTION");
    try {
      const result = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  entries(kind) {
    const table = tableFor(kind);
    return this.database.prepare(`SELECT * FROM ${table} ORDER BY name, entry_key`).all().map((row) => publicEntry(row, kind));
  }

  find(kind, { query, offset = 0, limit = 30, includeArchived = false } = {}) {
    const entries = this.entries(kind).filter((entry) =>
      (includeArchived || !entry.archived) && (!query || [entry.id, entry.name, ...entry.aliases].some((name) => normalized(name).includes(normalized(query)))));
    return { entries: entries.slice(offset, offset + limit), nextOffset: offset + limit < entries.length ? offset + limit : null };
  }

  updateRegistry(kind, updates) {
    const table = tableFor(kind);
    const isCharacter = kind === "characters";
    if (!Array.isArray(updates) || !updates.length || updates.length > 100) throw storyError("Submit 1–100 registry entries.");
    return this.transaction(() => {
      // Serialize registry batches per account by locking the same built-in row.
      this.seed(kind);
      this.database.prepare(`SELECT entry_key FROM ${table} WHERE entry_key = ? FOR UPDATE`).get(Object.keys(builtIn[kind])[0]);
      const entries = new Map(this.entries(kind).map((entry) => [entry.id, entry]));
      const seen = new Set();
      const results = updates.map((item) => {
        const id = key(item?.id);
        if (seen.has(id)) throw storyError(`Duplicate registry entry: ${id}.`);
        seen.add(id);
        const old = entries.get(id);
        if ((old?.revision ?? 0) !== item.revision) throw storyError(`Reload ${id} before saving. Its registry entry changed.`, 409);
        const next = { ...old, ...item, id, revision: item.revision + 1 };
        next.name = label(next.name, "a registry name", 150);
        next.description = next.description == null || next.description === "" ? null : label(next.description, "a description", 2000);
        if (!Array.isArray(next.aliases ?? []) || (next.aliases ?? []).length > 30) throw storyError("Use up to 30 aliases.");
        next.aliases = (next.aliases ?? []).map((alias) => label(alias, "an alias", 150));
        if (Object.hasOwn(item, "quoteIcon") && (!isCharacter || typeof item.quoteIcon !== "boolean")) {
          throw storyError("Use a true or false quoted icon setting for characters.");
        }
        if (next.iconFileId != null && (!next.quoteIcon || next.iconFileId !== old?.iconFileId)) this.icon(next.iconFileId);
        if (next.archived && Object.hasOwn(builtIn[kind], id)) throw storyError("Director uses that entry in its generated scripts.");
        entries.set(id, next);
        return next;
      });
      const names = new Map();
      for (const entry of entries.values()) {
        for (const name of new Set([entry.id, entry.name, ...entry.aliases].map(normalized))) {
          if (names.has(name) && names.get(name) !== entry.id) throw storyError(`“${name}” matches both ${names.get(name)} and ${entry.id}. Choose distinct names or aliases.`, 409);
          names.set(name, entry.id);
        }
      }
      const write = this.database.prepare(`INSERT INTO ${table} (
          entry_key, name, description, aliases_json, icon_file_id, archived, revision${isCharacter ? ", quote_icon" : ""})
        VALUES (?, ?, ?, ?, ?, ?, ?${isCharacter ? ", ?" : ""}) ON DUPLICATE KEY UPDATE name = VALUES(name),
        description = VALUES(description), aliases_json = VALUES(aliases_json), icon_file_id = VALUES(icon_file_id),
        archived = VALUES(archived), revision = VALUES(revision)${isCharacter ? ", quote_icon = VALUES(quote_icon)" : ""}`);
      for (const { id, name, description, aliases, iconFileId, archived, revision, quoteIcon } of results) {
        write.run(id, name, description, JSON.stringify(aliases), iconFileId ?? null, archived ? 1 : 0, revision,
          ...(isCharacter ? [quoteIcon ? 1 : 0] : []));
      }
      this.ledger.append({
        type: "video.story.registry.saved", name: "Show registry entries saved", status: "complete",
        actorType: "user", payload: { kind, entries: results.map(({ id, revision }) => ({ id, revision })) },
      });
      return { entries: results.map(({ id }) => publicEntry(this.database.prepare(`SELECT * FROM ${table} WHERE entry_key = ?`).get(id), kind)) };
    });
  }

  seed(kind) {
    const table = tableFor(kind);
    for (const [id, name] of Object.entries(builtIn[kind])) {
      this.database.prepare(`INSERT INTO ${table} (entry_key, name, aliases_json) VALUES (?, ?, '[]')
        ON DUPLICATE KEY UPDATE entry_key = VALUES(entry_key)`).run(id, name);
    }
  }

  icon(fileId) {
    integer(fileId, 1, Number.MAX_SAFE_INTEGER, "Icon file ID");
    const file = this.database.prepare("SELECT * FROM files WHERE file_id = ? AND purged_at_utc IS NULL").get(fileId);
    if (!file || !["image/svg+xml", "image/png", "image/jpeg", "image/webp"].includes(file.mime_type)
      || file.storage_provider !== "r2" || Number(file.byte_size) < 1 || Number(file.byte_size) > 20 * 1024 ** 2) {
      throw storyError("Choose an SVG, PNG, JPEG, or WebP image uploaded to Files (up to 20 MiB).");
    }
    return file;
  }

  music(contentId, fileId, lock = false) {
    const file = this.database.prepare(`
      SELECT file.* FROM files AS file JOIN content_items AS item ON item.content_id = ?
      WHERE file.file_id = ? AND file.media_kind = 'audio' AND file.purged_at_utc IS NULL
        AND (file.file_id = item.primary_file_id OR EXISTS (
          SELECT 1 FROM content_files_join WHERE content_id = item.content_id AND file_id = file.file_id
        )) ${lock ? "FOR UPDATE" : ""}`
    ).get(contentId, fileId);
    if (!file) throw storyError("Choose an audio file attached to this Library item.", 404);
    return file;
  }

  marks(contentId, fileId) {
    const file = this.music(contentId, fileId);
    const track = this.tracks.musicMarks(fileId);
    const durationMs = file.duration_ms == null ? null : Number(file.duration_ms);
    return { durationMs, trackId: track?.id ?? null, revision: track?.revision ?? 0,
      types: withClockAnchorTypes(track?.data.types ?? defaultMarkTypes), marks: track?.data.marks ?? [] };
  }

  saveMarks(contentId, fileId, input) {
    return this.transaction(() => {
      const file = this.music(contentId, fileId, true);
      const current = this.tracks.musicMarks(fileId);
      if (input?.revision !== (current?.revision ?? 0) || input.trackId !== (current?.id ?? null)) {
        throw storyError("Marks changed in another editor. Reload before saving.", 409);
      }
      const payload = validateMusicMarks(input, file.duration_ms == null ? musicLimit : Math.min(musicLimit, Number(file.duration_ms) + 50));
      payload.types = withClockAnchorTypes(payload.types);
      if (payload.types.length > maxMusicMarkTypes) {
        throw storyError(`A music track supports up to ${maxMusicMarkTypes} mark types, including the three music anchors.`);
      }
      const track = this.tracks.saveMusicMarks(fileId, current, payload);
      return { trackId: track.id, revision: track.revision, ...payload };
    });
  }

  latest(contentId) {
    const row = this.database.prepare("SELECT * FROM show_scripts WHERE content_id = ? ORDER BY revision DESC LIMIT 1").get(contentId);
    return row ? { ...JSON.parse(row.script_json), revision: Number(row.revision), title: row.title, createdAt: row.created_at_utc } : null;
  }

  references(lines) {
    const used = { characters: new Set(), languages: new Set(), channels: new Set() };
    for (const { X, Y, L, C, mentions } of lines) {
      used.characters.add(X);
      used.characters.add(Y);
      for (const { characterId } of mentions ?? []) used.characters.add(characterId);
      used.languages.add(L);
      used.channels.add(C);
    }
    return Object.fromEntries(registryKinds.map((kind) => {
      const entries = new Map(this.entries(kind).map((entry) => [entry.id, entry]));
      const resolved = [...used[kind]].map((id) => {
        const entry = entries.get(id);
        if (!entry) throw storyError(`Missing ${kind} registry reference: ${id}.`);
        return entry;
      });
      return [kind, resolved];
    }));
  }

  save(content, input) {
    const story = validateStory(input);
    return this.transaction(() => {
      const { id, title } = content;
      this.database.prepare("SELECT content_id FROM content_items WHERE content_id = ? FOR UPDATE").get(id);
      const revision = this.latest(id)?.revision ?? 0;
      if (input.revision !== revision) throw storyError("The script changed. Reload before saving.", 409);
      for (const kind of registryKinds) this.seed(kind);
      const references = this.references(story.lines);
      if (story.pacing) {
        const names = storyDisplayNames(references);
        const timed = extendStoryTimeline(story.lines, story.durationMs, story.lines.map((line) =>
          story.concurrentChannels?.includes(storyOverlayChannel(line)) ? 34 : storySceneMinimumMs(story, line, undefined, names(line))));
        const timestamps = new Map(story.lines.map((line, index) => [line.timestamp, timed.lines[index].timestamp]));
        const coverLine = story.lines.findLast(({ timestamp }) => timestamp <= story.coverMs);
        story.coverMs += timestamps.get(coverLine.timestamp) - coverLine.timestamp;
        story.evidence = story.evidence.map((entry) => ({ ...entry, timestamp: timestamps.get(entry.timestamp) }));
        Object.assign(story, timed);
      }
      if (story.musicFileId) {
        const music = this.music(id, story.musicFileId);
        if (story.musicLoop && story.musicLoop !== "whole" && music.duration_ms != null && story.musicLoop.endMs > Number(music.duration_ms) + 50) {
          throw storyError("Keep the loop within the music track.");
        }
      }
      const evidenceSources = story.evidence.some(({ source }) => source)
        ? new Map(this.organizer.directorFiles(id).map((file) => [file.fileId, file])) : new Map();
      const evidenceTracks = new Map();
      const mentionScenes = new Map(story.lines.filter(({ caption }) => caption === mentionCaption).map((line) => [line.timestamp, line]));
      for (const { source, timestamp } of story.evidence) {
        if (!source) continue;
        const file = evidenceSources.get(source.fileId);
        if (!file || (file.durationMs != null && (source.endMs ?? source.ms) > file.durationMs)) {
          throw storyError("Evidence must point to a time within an attached source file.");
        }
        if (source.trackId) {
          if (!evidenceTracks.has(source.trackId)) evidenceTracks.set(source.trackId, this.tracks.read(id, source.trackId));
          const track = evidenceTracks.get(source.trackId);
          if (track.revision !== source.trackRevision) throw storyError("An evidence track changed. Refresh the recording draft.", 409);
          if (source.endMs != null && (track.kind !== "speech" || track.fileId !== source.fileId)) {
            throw storyError("Speech ranges must refer to the original audio used by the timed transcript.");
          }
          if (mentionScenes.has(timestamp)) recordedMentionNarration(track, source, mentionScenes.get(timestamp));
        }
      }
      this.database.prepare("INSERT INTO show_scripts (content_id, revision, title, script_json) VALUES (?, ?, ?, ?)")
        .run(id, revision + 1, title, JSON.stringify(story));
      this.ledger.append({
        type: "video.story.script.saved", name: "Story script saved", status: "complete",
        actorType: "user", channel: "web", subjectType: "content_item", subjectId: String(id),
        payload: { revision: revision + 1, lineCount: story.lines.length },
      });
      return this.latest(id);
    });
  }

  castDraft(content, { characterIds, excluded = [], musicFileId = null, orientation } = {}) {
    const available = this.entries("characters").filter(({ archived, system }) => !archived && !system);
    let cast;
    if (characterIds === undefined) {
      if (!Array.isArray(excluded)) throw storyError("Choose the characters to exclude.");
      cast = available.filter(({ id }) => !excluded.includes(id));
    } else {
      if (!Array.isArray(characterIds) || new Set(characterIds).size !== characterIds.length) {
        throw storyError("Choose a list of distinct cast characters.");
      }
      const byId = new Map(available.map((entry) => [entry.id, entry]));
      cast = characterIds.map((id) => {
        const entry = byId.get(id);
        if (!entry) throw storyError("A selected character is unavailable. Refresh the cast and choose again.", 409);
        return entry;
      });
    }
    if (!cast.length) throw storyError("Add at least one character to the cast.");
    const lines = [];
    let timestamp = 0;
    function add(M, C, X = "narrator") {
      lines.push({ timestamp, X, M: escapeStoryMarkup(M), Y: "viewer", L: "english", C });
      timestamp += Math.max(2400, Math.ceil(M.split(/\s+/u).length * 405) + 800);
    }
    add(content.title.slice(0, 255), "title_card");
    for (const character of cast) add(
      `${character.name}${character.description ? `. ${character.description.slice(0, 1800)}` : ""}`, "introduction", character.id,
    );
    add("Thanks for watching", "credits");
    return validateStory({ lines, durationMs: timestamp, orientation, musicFileId });
  }

  preview(contentId, story) {
    const references = this.references(story.lines);
    const names = storyDisplayNames(references);
    const music = story.musicFileId ? this.marks(contentId, story.musicFileId) : null;
    const trackDurationMs = music?.durationMs ?? story.musicDurationMs;
    const musicLoop = story.musicLoop === "whole"
      ? (trackDurationMs >= 34 ? { startMs: 0, endMs: trackDurationMs } : null)
      : story.musicLoop ?? null;
    const main = mainStoryTimeline(story);
    const lines = main.indexes.map((index) => story.lines[index]);
    const evidence = new Map((story.evidence ?? []).map(({ timestamp, source }) => [timestamp, source]));
    const speechTracks = new Map();
    const byCharacter = new Map(references.characters.map((entry) => [entry.id, entry]));
    const narrations = lines.map((line) => {
      if (line.caption !== mentionCaption) return null;
      const source = evidence.get(line.timestamp);
      if (!speechTracks.has(source.trackId)) speechTracks.set(source.trackId, this.tracks.read(contentId, source.trackId));
      const narration = recordedMentionNarration(speechTracks.get(source.trackId), source, line);
      return { ...narration, mentions: narration.mentions.map((mention) => ({
        ...mention, character: byCharacter.get(mention.characterId),
      })) };
    });
    const cards = lines.map((line) => storyInteractionCardMs(story, storyPlaybackCaption(story, line), names(line)));
    const minimums = lines.map((line, index) => Math.max(34, storySceneMinimumMs(story, line, undefined, names(line)),
      narrations[index] ? narrations[index].durationMs + cards[index] + 100 : 0));
    const { cuts, durationMs } = nextStoryBeatCuts(main.lines, music?.marks ?? [], main.durationMs,
      { minimums, musicLoop });
    const overlays = storyChatOverlays(story, main.indexes, cuts, durationMs);
    const used = new Set(lines.flatMap(({ X, Y }) => [X, Y]));
    const missing = references.characters.filter(({ id, system, description, iconFileId, quoteIcon }) =>
      !system && used.has(id) && (!description || (!iconFileId && !quoteIcon)));
    const display = (entry, name = entry.name, literal = false) =>
      ({ ...entry, name: captionMarkdown(name, { literal }).message || entry.id });
    return {
      cuts, durationMs, overlays: overlays.map((overlay) => ({ ...overlay,
        name: display(references.characters.find(({ id }) => id === overlay.X), overlay.senderLabel).name })),
      missing, musicTrackId: music?.trackId ?? null, musicRevision: music?.revision || null, musicLoop,
      repeatWholeMusic: story.musicLoop === "whole",
      scenes: lines.map((line, index) => {
        const resolve = (kind, id) => references[kind].find((entry) => entry.id === id);
        const caption = storyPlaybackCaption(story, line);
        const startMs = cuts[index];
        const endMs = cuts[index + 1] ?? durationMs;
        const sender = resolve("characters", line.X);
        const cardMs = cards[index];
        return { line, caption, startMs, endMs, minimumMs: minimums[index],
          cardMs: Math.max(0, Math.min(cardMs, endMs - startMs - 34)),
          ...(narrations[index] && { recordedNarration: narrations[index] }),
          sender: display(sender, line.senderLabel, caption === "terminal-output" && Boolean(line.senderLabel)),
          receiver: display(resolve("characters", line.Y)), language: display(resolve("languages", line.L)),
          channel: display(resolve("channels", line.C)) };
      }),
    };
  }
}

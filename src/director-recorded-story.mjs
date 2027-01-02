import { escapeStoryMarkup, storyCaptionPresentation, storyMessagePresentation } from "../video/src/session-remotion/story-emphasis.mjs";
import { alignTimedWordsToDisplay } from "../video/src/word-timing.mjs";
import { directorTerminalPrompt, indexDirectorText, scoreDirectorText, splitDirectorTranscript } from "./director-cleanup.mjs";
import { focusedSpeechAnchors, matchesTranscriptWindow, transcriptFocusIntervals, transcriptWindowIdentity } from "./director-transcript-focus.mjs";
import { keyboardClock } from "./director-keyboard-clock.mjs";
import { filterKeyboardEvents } from "./director-keyboard-privacy.mjs";
import { applyKeyboardTextEdits, reconstructKeyboardText } from "./director-keyboard-text.mjs";
import { speechSegmentText } from "./director-speech.mjs";
import { directorSyncMarker, directorSyncMarkerLabel, directorTranscriptSync } from "./director-transcript-sync.mjs";
import { readDirectorYouTubeChat } from "./director-youtube-chat.mjs";
import { livestreamChatChannel, recordedMentionNarration, spokenAudioChannel, storyDisplayNames, storyError, storyInteractionCardMs, storyPlaybackCaption, storySceneMinimumMs, storySpeechWords, validateStory } from "./director-story.mjs";
import { isRecordedSpeechCaption, isTimedGuitarCaption, storyAgentRevealMs, storyOverlayChannel, storySpokenHighlights } from "../video/src/session-remotion/story-caption-spec.mjs";
import { mentionCaption } from "../video/src/session-remotion/story-mentions.mjs";

const normalize = (name) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const agentLabels = /^(?:assistant|codex|chatgpt|claude)(?: said)?$/iu;
const humanLabels = /^(?:human|user|you)(?: said)?$/iu;
const previousMessages = /^<details>\s*<summary>\d+ previous messages?<\/summary>\s*$/iu;
const codeStart = /^(?:diff --git |@@ )/mu;
const patchLanguages = {
  ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", cjs: "JavaScript",
  py: "Python", go: "Go", rs: "Rust", sql: "SQL", sh: "Shell", ps1: "PowerShell", css: "CSS",
  html: "HTML", json: "JSON", md: "Markdown",
};
const clippedText = (text, size) => text.trim().slice(0, size).toWellFormed();

function estimateSceneMs(text, caption, speechMs = 0) {
  const words = text.trim().split(/\s+/u).length;
  return 800 + Math.max(1500, isRecordedSpeechCaption(caption) ? speechMs + 230
    : ["narration-1", "narration-2"].includes(caption) ? words * 460 + 600 : Math.min(5000, text.length * 40));
}

export function resolveStoryRole(entries, candidates) {
  for (const candidate of candidates) {
    const match = entries.filter(({ id, name, aliases }) =>
      [id, name, ...aliases].some((value) => normalize(value) === normalize(candidate)));
    if (match.length === 1) return match[0].id;
  }
  return null;
}

function humanRole(characters) {
  return resolveStoryRole(characters.filter(({ id }) => id !== "human"), ["nate", "user", "human"]) ?? "human";
}

function chatParticipant(track, characters) {
  const label = track.label?.trim();
  if (!label) return null;
  const stripped = label.replace(/(?:\s+(?:chat|transcript|agent))+$/iu, "");
  return resolveStoryRole(characters, [label, stripped]);
}

// Codex Markdown exports use quoted user turns, unquoted final replies, and
// quoted messages inside a top-level "previous messages" disclosure.
function codexExportLines(raw, namedCodex) {
  const first = raw.findIndex((line) => line.trim());
  if (!/^#\s+\S/u.test(raw[first] ?? "")) return null;
  const firstTurn = raw.slice(first + 1).find((line) => line.trim());
  if (!raw.some((line) => previousMessages.test(line)) && !(namedCodex && /^> ?\S/u.test(firstTurn ?? ""))) return null;
  let previous = false;
  let activityDepth = 0;
  let fence = null;
  return raw.map((line, index) => {
    if (index === first) return null;
    if (!fence && previousMessages.test(line)) {
      previous = true;
      return null;
    }
    if (!fence && previous && /^<\/details>\s*$/iu.test(line)) {
      previous = false;
      activityDepth = 0;
      return null;
    }
    const quoted = /^> ?/u.test(line);
    const text = quoted ? line.replace(/^> ?/u, "") : line;
    if (!fence && previous && /^<details(?:\s[^>]*)?>/iu.test(text)) {
      if (!/<\/details>\s*$/iu.test(text)) activityDepth++;
      return null;
    }
    if (activityDepth) {
      if (/^<\/details>\s*$/iu.test(text)) activityDepth--;
      return null;
    }
    const role = fence?.role ?? (previous || !quoted ? "assistant" : "you");
    const codeFence = /^\s*(`{3,}|~{3,})(.*)$/u.exec(text);
    if (codeFence) {
      if (!fence) fence = { marker: codeFence[1], role };
      else if (codeFence[1][0] === fence.marker[0] && codeFence[1].length >= fence.marker.length && !codeFence[2].trim()) fence = null;
    }
    return { text, role };
  });
}

function livestreamChatLines(raw, label) {
  const handleLine = /^(@[\p{L}\p{N}_.-]+)\s*$/u;
  if (!/youtube|live\s*(?:stream|chat)/iu.test(label ?? "") || !raw.some((line) => handleLine.test(line.trim()))) return null;
  let role = null;
  return raw.map((line) => {
    const trimmed = line.replace(/\u200b/gu, "").trim();
    const handle = handleLine.exec(trimmed);
    if (handle) {
      role = handle[1];
      return null;
    }
    if (!role || /^#\d+$/u.test(trimmed)) return null;
    return { text: line.replace(/^\u200b+/u, ""), role };
  });
}

function sourceBlockMessages(exportLines, block) {
  const messages = [];
  let current;
  for (let index = block.line - 1; index < block.endLine; index++) {
    const row = exportLines[index];
    if (!row) continue;
    if (!row.text.trim()) {
      current?.lines.push(row.text);
      continue;
    }
    if (current?.speaker !== row.role) {
      current = { line: index + 1, speaker: row.role, lines: [] };
      messages.push(current);
    }
    current.lines.push(row.text);
  }
  return messages.map(({ line, speaker, lines }) => ({ line, speaker, text: lines.join("\n").trim() }));
}

function youtubeStoryBlocks(track, messages, recordingId, characters, keyboardMarkers, notices) {
  const markerCounts = new Map();
  for (const { text } of messages) {
    const id = directorSyncMarker(text);
    if (id != null) markerCounts.set(id, (markerCounts.get(id) ?? 0) + 1);
  }
  const checkpoints = [];
  const events = [];
  for (const { text, sender, line, recordingMs } of messages) {
    const id = directorSyncMarker(text);
    if (id != null) {
      const keyboardMs = keyboardMarkers.get(id);
      if (keyboardMs != null && markerCounts.get(id) === 1) {
        const difference = recordingMs - keyboardMs;
        const time = difference === 0 ? "matches keyboard Enter"
          : `is ${Math.abs(difference)} ms ${difference > 0 ? "after" : "before"} keyboard Enter`;
        checkpoints.push(`${directorSyncMarkerLabel(id)} ${time}`);
      }
      continue;
    }
    const authorId = sender && resolveStoryRole(characters, [sender]);
    events.push({ kind: "livestream-chat", text, authorId, senderLabel: sender,
      recordingMs, inferred: true,
      source: { fileId: recordingId, ms: recordingMs, trackId: track.id, trackRevision: track.revision, line } });
  }
  const name = track.label || `#${track.id}`;
  notices.push(events.length ? `Used YouTube replay times for ${name}.` : `No timed YouTube chat messages found in ${name}.`);
  if (checkpoints.length) notices.push(`YouTube sync check for ${name}. ${checkpoints.join(". ")}.`);
  return events;
}

export function importedStoryBlocks(track, recordingId, characters = [], timing) {
  const speakerNames = characters.flatMap(({ name, aliases }) => [name, ...aliases]);
  const human = humanRole(characters);
  const raw = (track.data.text ?? track.originalText ?? "").split(/\r?\n/u);
  const boundaries = new Set(timing?.keys());
  if (timing && track.kind !== "terminal") {
    for (const [index, { body, marker }] of timing) {
      raw[index] = body;
      if (marker) boundaries.add(index + 1);
    }
  }
  const namedParticipant = track.kind === "chat" ? chatParticipant(track, characters) : null;
  const codex = resolveStoryRole(characters, ["codex"]);
  const namedCodex = track.kind === "chat" && ((codex != null && namedParticipant === codex) || /\bcodex\b/iu.test(track.label ?? ""));
  const codexExport = track.kind === "chat" ? codexExportLines(raw, namedCodex) : null;
  const livestreamExport = track.kind === "chat" && !codexExport ? livestreamChatLines(raw, track.label) : null;
  const exportLines = codexExport ?? livestreamExport;
  const namedChatAgent = namedParticipant ?? (codexExport ? codex : null);
  const terminal = track.kind === "terminal" ? resolveStoryRole(characters, [track.label].filter(Boolean)) ?? "terminal" : null;
  const events = [];
  for (const block of splitDirectorTranscript(track, { speakerNames, lines: raw, timedLines: boundaries })) {
    const time = timing?.get(block.line - 1);
    if (time?.marker) {
      events.push({ kind: "sync-marker", recordingMs: time.recordingMs });
      continue;
    }
    const body = raw.slice(block.line - 1, block.endLine).join("\n").trim();
    const messages = exportLines ? sourceBlockMessages(exportLines, block) : [{
      line: block.line, speaker: block.speaker,
      text: block.speaker ? body.replace(/^[^\n]*?(?::|\n|$)[ \t]*/u, "").trim() : body,
    }];
    for (const { line, speaker, text } of messages) {
      const recordingMs = time?.recordingMs ?? null;
      const source = { fileId: recordingId, ms: recordingMs, trackId: track.id, trackRevision: track.revision, line };
      const label = speaker?.replace(/ said$/iu, "") ?? null;
      const speakerId = label && resolveStoryRole(characters, [label]);
      const authorId = humanLabels.test(label ?? "") ? human
        : /^assistant$/iu.test(label ?? "") ? namedChatAgent ?? speakerId : speakerId;
      const senderLabel = terminal ? track.label : livestreamExport ? label : null;
      const common = { recordingMs, source, line, label, senderLabel, authorId: terminal ?? authorId,
        interlocutorId: namedChatAgent, inferred: true };
      if (terminal) {
        const command = text.split("\n", 1)[0].replace(directorTerminalPrompt, "").trim();
        events.push({ ...common, kind: "terminal", text, matchText: command });
      }
      else {
        const kind = livestreamExport ? "livestream-chat" : authorId === human ? "prompt"
          : agentLabels.test(label ?? "") || authorId ? "reply" : "unattributed-chat";
        const prose = text.replace(/```[^\n]*\n[\s\S]*?```/gu, "").trim();
        if (prose) events.push({ ...common, kind, text: prose });
      }
      appendStoryCode(events, text, common, track.kind);
    }
  }
  return events;
}

function appendStoryCode(events, text, common, kind) {
  // Retain authored additions from Git patches. Fenced examples do not prove a repository change.
  if (codeStart.test(text)) {
    for (const patch of text.split(/(?=^diff --git )/mu).filter((part) => codeStart.test(part))) {
      const added = patch.split(/\r?\n/u).filter((line) => /^\+(?!\+\+)/u.test(line)).map((line) => line.slice(1)).join("\n");
      const file = /^\+\+\+ b\/([^\n\r]+)$/mu.exec(patch)?.[1];
      const extension = file?.split(".").at(-1)?.toLowerCase();
      if (added.trim()) events.push({ ...common, kind: "code", file, language: patchLanguages[extension],
        text: added.trim(), inferred: true });
    }
  } else if (kind === "chat") {
    for (const match of text.matchAll(/```([^\n]*)\n([\s\S]*?)```/gu)) {
      if (match[2].trim()) events.push({ ...common, kind: "code-example", language: match[1].trim(), text: match[2].trim(), inferred: true });
    }
  }
}

function keyboardRecipient(window, characters) {
  if (!window) return null;
  const app = window.app?.replace(/\.exe$/iu, "");
  const applicationTitle = window.title?.split(" - ").at(-1);
  const aliases = app?.toLowerCase() === "code" ? ["VS Code", "Visual Studio Code"] : [];
  return resolveStoryRole(characters, [window.title, applicationTitle, app, ...aliases].filter(Boolean));
}

function speechOffset(track, file, recordingId) {
  if (track.data.recording?.fileId === recordingId) return track.data.recording.audioStartMs;
  if (file?.fileId === recordingId) return 0;
  return file?.sourceOffsetMs;
}

function speechEvents(track, file, offset) {
  if (!file) return [];
  return track.data.segments.flatMap((segment) => {
    const text = speechSegmentText(segment).trim();
    const recordingMs = Number.isSafeInteger(offset) && segment.startMs + offset >= 0 ? segment.startMs + offset : null;
    if (!text) return [];
    return [{ kind: "speech", text, recordingMs, inferred: true, source: {
      fileId: file.fileId, ms: segment.startMs, trackId: track.id, trackRevision: track.revision,
      ...(segment.endMs - segment.startMs >= 34 && { endMs: segment.endMs }),
    } }];
  });
}

export function matchingStoryKeyboard(track, studio, recordingId) {
  const keyboard = studio?.keyboard;
  return keyboard?.trackId === track.id && keyboard.recordingFileId === recordingId
    && (keyboard.trackRevision == null || keyboard.trackRevision === (track.timingRevision ?? track.revision)) ? keyboard : null;
}

export async function storyKeyboardEntries(tracks, track, { includeReplay = false } = {}) {
  const events = await tracks.keyboardWorkingEvents(track);
  const visible = filterKeyboardEvents(events.map((event, index) => ({ ...event, line: index + 1 })), track.data.privacy);
  return applyKeyboardTextEdits(reconstructKeyboardText(visible, { includeTiming: true, includeReplay }).textEntries,
    track.data.keyboardTextEdits);
}

export function storyKeyCues(textEntries, entryId, expectedText, textOffset = null) {
  const entry = textEntries.find(({ id }) => id === entryId);
  if (!entry) return null;
  const chars = Array.from(entry.text);
  const leadingSpaces = chars.length - Array.from(entry.text.trimStart()).length;
  const lead = textOffset ?? leadingSpaces;
  const length = Array.from(expectedText).length;
  if (textOffset == null ? entry.text.trim() !== expectedText && clippedText(entry.text, 320) !== expectedText
    : chars.slice(lead, lead + length).join("") !== expectedText) return null;
  const startUs = entry.keyTimes[lead] ?? entry.startUs;
  let previous = 0;
  return Array.from(expectedText).map((text, index) => {
    // Cursor edits can put a character entered later before an older one.
    previous = Math.max(previous, Math.round((entry.keyTimes[index + lead] - startUs) / 1000));
    return { text, startMs: previous };
  });
}

// Each cue contains only the visible end of the current entry. The worker
// can render any frame without receiving the raw keyboard capture.
export function keyboardCaptionCues(entries, clock, startMs, endMs) {
  const from = startMs * 1000;
  const to = endMs * 1000;
  const cues = [];
  for (const entry of entries) {
    if (!entry.text.trim() || (entry.boundary === "enter" && directorSyncMarker(entry.text) != null)) continue;
    const start = clock.at(entry.startUs);
    const end = clock.at(entry.endUs);
    if (start >= to) break;
    if (end < from) continue;

    // A new entry takes over immediately if the previous caption is still held.
    while (cues.length && cues.at(-1).startMs >= Math.max(0, (start - from) / 1000)) cues.pop();
    const emit = (time, text, key) => cues.push({ startMs: (time - from) / 1000, text, key });
    let characters = [];
    const visible = () => characters.slice(-144).join("");
    let seeded = false;
    function edit(time, index, remove, inserted, key) {
      if (!seeded && time >= from) {
        if (characters.length && time > from) emit(from, visible(), "");
        seeded = true;
      }
      if (inserted.length <= 1) characters.splice(index, remove, ...inserted);
      else characters = characters.slice(0, index).concat(inserted, characters.slice(index + remove));
      if (time >= from) emit(time, visible(), key);
    }
    if (entry.replay?.length) {
      for (const [us, index, remove, value] of entry.replay) {
        const time = clock.at(us);
        if (time >= to) break;
        const inserted = Array.from(value ?? "");
        edit(time, index, remove, inserted, inserted.length > 1 ? "Paste" : inserted[0] ?? "⌫");
      }
    } else {
      // Text corrections drop the original replay so replaced text stays private.
      const ordered = Array.from(entry.text, (character, index) => ({ character, index,
        time: clock.at(entry.keyTimes[index] ?? entry.startUs) })).sort((a, b) => a.time - b.time);
      const indexes = [];
      for (const { character, index, time } of ordered) {
        if (time >= to) break;
        let at = indexes.findIndex((previous) => previous > index);
        if (at < 0) at = indexes.length;
        indexes.splice(at, 0, index);
        edit(time, at, 0, [character], character);
      }
    }
    if (!seeded && characters.length) emit(from, visible(), "");
    const clear = end + 1_000_000;
    if (clear < to) emit(clear, "", "");
  }
  return cues;
}

export function resolveStoryAudioRanges(message, captions, ranges) {
  if (!ranges?.length || ranges[0].startMs != null) return ranges;
  const { pieces, pieceIndexes } = alignTimedWordsToDisplay(message, captions.map(({ text }) => ({ word: text })));
  let ordinal = 0;
  const byPiece = pieces.map((piece) => piece.trim() ? ++ordinal : 0);
  const spans = new Map();
  for (const [i, caption] of captions.entries()) {
    const wordNumber = byPiece[pieceIndexes[i]];
    if (!wordNumber) continue;
    const old = spans.get(wordNumber);
    spans.set(wordNumber, { startMs: Math.min(old?.startMs ?? Infinity, caption.startMs),
      endMs: Math.max(old?.endMs ?? 0, caption.endMs) });
  }
  const timed = [];
  for (const { startWord, endWord } of ranges) {
    const first = spans.get(startWord);
    const last = spans.get(endWord);
    if (!first || !last || last.endMs - first.startMs < 34) {
      throw storyError("The selected audio words have no complete time range. Adjust the word selection or use milliseconds.");
    }
    const previous = timed.at(-1);
    if (previous && first.startMs <= previous.endMs) previous.endMs = Math.max(previous.endMs, last.endMs);
    else timed.push({ startMs: first.startMs, endMs: last.endMs });
  }
  return timed;
}

function relatedBackboneEntry(event, textIndex, minGap = 0, maxGap = Infinity, focused = false) {
  const body = focused ? event.matchText ?? event.text : event.text;
  const text = normalize(body.slice(0, 1500));
  const candidates = [...scoreDirectorText(textIndex, body.slice(0, 4000))]
    .filter(([{ gap }]) => gap >= minGap && gap <= maxGap);
  if (focused) {
    const submissions = candidates.filter(([entry]) => entry.submitted && text === entry.normalized);
    if (submissions.length) {
      const [[entry, score]] = submissions;
      return submissions.length === 1 ? { gap: entry.gap, score: score + 12 } : null;
    }
  }
  const ranked = candidates.map(([entry, score]) => ({
    gap: entry.gap, score: score + (text.length >= 16 && text === entry.normalized ? 5 : 0),
  })).sort((a, b) => b.score - a.score || a.gap - b.gap);
  const [best, runnerUp] = ranked;
  return best && best.score >= 3.5 && best.score >= (runnerUp?.score ?? 0) * 1.25 ? best : null;
}

const canUseWindowAnchor = (kind) => ["prompt", "unattributed-chat", "livestream-chat", "terminal"].includes(kind);

// Find the strongest chain of related entries that keeps this chat in order.
// Each prefix maximum covers matches at or before the current backbone gap.
function orderedChatAnchors(chat, textIndex, backboneLength, fixed = new Map(), focused = false) {
  const prefixes = new Array(backboneLength + 2).fill(null);
  const upperGaps = new Array(chat.length);
  let upperGap = backboneLength;
  for (let i = chat.length - 1; i >= 0; i--) {
    upperGap = fixed.get(i) ?? upperGap;
    upperGaps[i] = upperGap;
  }
  let lowerGap = 0;
  let best = null;
  for (const [chatIndex, event] of chat.entries()) {
    const fixedGap = fixed.get(chatIndex);
    if (fixedGap != null) lowerGap = fixedGap;
    const match = fixedGap != null ? { gap: fixedGap, score: 1 }
      : (!focused || canUseWindowAnchor(event.kind))
        && relatedBackboneEntry(event, textIndex, lowerGap, upperGaps[chatIndex], focused);
    if (!match) continue;
    let previous = null;
    for (let i = match.gap + 1; i > 0; i -= i & -i) {
      if (prefixes[i] && (!previous || prefixes[i].weight > previous.weight)) previous = prefixes[i];
    }
    const anchor = { chatIndex, gap: match.gap, weight: match.score + (previous?.weight ?? 0), previous };
    for (let i = match.gap + 1; i < prefixes.length; i += i & -i) {
      if (!prefixes[i] || anchor.weight > prefixes[i].weight) prefixes[i] = anchor;
    }
    if (!best || anchor.weight > best.weight) best = anchor;
  }
  const gaps = new Map();
  for (let anchor = best; anchor; anchor = anchor.previous) gaps.set(anchor.chatIndex, anchor.gap);
  return gaps;
}

export function mergeStoryChats(backbone, chats, { focusAnchors = new Map(), inRange = () => true } = {}) {
  if (!chats.length) return { events: backbone, matched: 0, bySequence: 0, withoutMatch: 0 };
  const textIndex = indexDirectorText(backbone.map((event, index) => ({
    text: event.text, normalized: normalize(event.text.slice(0, 1500)), gap: index + 1,
  })));
  const times = backbone.flatMap(({ recordingMs }, index) => recordingMs == null ? [] : [{ recordingMs, gap: index + 1 }]);
  function gapAt(recordingMs) {
    let first = 0;
    let end = times.length;
    while (first < end) {
      const middle = Math.floor((first + end) / 2);
      if (times[middle].recordingMs <= recordingMs) first = middle + 1;
      else end = middle;
    }
    return times[first - 1]?.gap ?? 0;
  }
  const indexes = new Map();
  const buckets = Array.from({ length: backbone.length + 1 }, () => []);
  let matched = 0;
  let bySequence = 0;
  let withoutMatch = 0;
  for (const chat of chats) {
    const evidence = focusAnchors.get(chat);
    const focused = Boolean(evidence);
    if (focused && !indexes.has(evidence)) indexes.set(evidence, indexDirectorText(evidence.map((event) => ({
      ...event, normalized: normalize(event.text.slice(0, 1500)), gap: gapAt(event.recordingMs),
    }))));
    const fixed = new Map(chat.flatMap(({ kind, recordingMs }, index) => kind === "sync-marker" ? [[index, gapAt(recordingMs)]] : []));
    const anchors = orderedChatAnchors(chat, focused ? indexes.get(evidence) : textIndex, backbone.length, fixed, focused);
    const following = new Array(chat.length);
    let nextAnchor = null;
    for (let i = chat.length - 1; i >= 0; i--) {
      if (anchors.has(i)) nextAnchor = i;
      following[i] = nextAnchor;
    }
    let previousPrompt = null;
    chat.forEach((event, index) => {
      if (event.kind === "sync-marker" || canUseWindowAnchor(event.kind)) previousPrompt = anchors.has(index) ? index : null;
      if (event.kind === "sync-marker") return;
      const anchor = anchors.has(index) ? index : (focused ? previousPrompt : null) ?? following[index];
      if (fixed.has(anchor) && !inRange(chat[anchor].recordingMs)) return;
      const gap = anchors.get(anchor);
      if (anchors.has(index)) matched++;
      else if (gap != null) bySequence++;
      else withoutMatch++;
      buckets[gap ?? backbone.length].push(event);
    });
  }
  const events = [];
  for (const [index, bucket] of buckets.entries()) {
    if (index > 0) events.push(backbone[index - 1]);
    for (const event of bucket) events.push(event);
  }
  return { events, matched, bySequence, withoutMatch };
}

export async function recordedStoryPacket(content, story, { fromMs = 0, toMs = null, sourceFileId } = {}) {
  const recordingId = content.medium === "audio" ? sourceFileId ?? content.primaryFileId : content.primaryFileId;
  if (!recordingId) throw storyError("Choose the original recording first.");
  if (!Number.isSafeInteger(fromMs) || fromMs < 0 || (toMs != null && (!Number.isSafeInteger(toMs) || toMs <= fromMs))) {
    throw storyError("Choose a valid recording range in milliseconds.");
  }
  const { tracks, organizer } = story;
  const files = new Map(organizer.directorFiles(content.id).map((file) => [file.fileId, file]));
  if (content.medium === "audio" && files.get(recordingId)?.mediaKind !== "audio") {
    throw storyError("Choose audio attached to this Library item.");
  }
  const recordingDurationMs = files.get(recordingId)?.durationMs;
  const { studio } = organizer.getDirectorPlan(content.id).plan ?? {};

  const events = [];
  const chats = [];
  const imported = [];
  const keyboardMarkers = new Map();
  const submittedPrompts = [];
  const speechSources = [];
  let keyboardSource;
  const notices = [];
  const cast = Object.fromEntries(["characters", "languages", "channels"].map((kind) =>
    [kind, story.entries(kind).filter(({ archived }) => !archived).map(({ id, name, aliases }) => ({ id, name, aliases }))]));
  for (const channel of [spokenAudioChannel, livestreamChatChannel]) {
    if (!cast.channels.some(({ id }) => id === channel.id)) cast.channels.push({ ...channel, aliases: [] });
  }
  for (const { id, kind } of tracks.recordingStoryTracks(content.id)) {
    if (kind === "chat" || kind === "terminal" || kind === "text") {
      imported.push({ id, kind });
      continue;
    }
    const track = tracks.read(content.id, id);
    if (kind === "speech") {
      const file = files.get(track.fileId);
      const offset = content.medium === "audio" && file?.fileId !== recordingId && track.data.recording?.fileId !== recordingId
        ? undefined : speechOffset(track, file, recordingId);
      if (file) speechSources.push({ segments: track.data.segments, offset });
      for (const event of speechEvents(track, file, offset)) events.push(event);
    }
    if (kind === "keyboard") {
      const alignment = matchingStoryKeyboard(track, studio, recordingId);
      const clock = alignment ? keyboardClock(alignment) : null;
      if (!clock) notices.push(`Keyboard track #${id} has no current recording alignment.`);
      else keyboardSource = { track, clock };
      for (const entry of track.data.textEntries ?? []) {
        if (!Number.isSafeInteger(entry.id) || !entry.text.trim()) continue;
        const entered = entry.boundary === "enter";
        const submittedMs = entered && clock && Number.isSafeInteger(entry.endUs) ? Math.round(clock.at(entry.endUs) / 1000) : null;
        const marker = entered ? directorSyncMarker(entry.text) : null;
        if (marker != null) {
          if (Number.isSafeInteger(submittedMs)) keyboardMarkers.set(marker, keyboardMarkers.has(marker) ? null : submittedMs);
          continue;
        }
        if (Number.isSafeInteger(submittedMs) && entry.window) {
          submittedPrompts.push({ text: entry.text.trim(), recordingMs: submittedMs, submitted: true, window: entry.window,
            keyboardTrackId: id, startMs: clock.at(entry.startUs) / 1000, endMs: clock.at(entry.endUs) / 1000 });
        }
        const aligned = clock && Math.round(clock.at(entry.startUs) / 1000);
        const recordingMs = aligned != null && aligned >= 0 ? aligned : null;
        const textOffset = Array.from(entry.text).length - Array.from(entry.text.trimStart()).length;
        events.push({ kind: entry.pasted ? "paste" : "typing", text: entry.text.trim(), recordingMs, inferred: false,
          interlocutorId: keyboardRecipient(entry.window, cast.characters),
          source: { fileId: recordingId, ms: recordingMs, trackId: id, trackRevision: track.revision, entryId: entry.id, textOffset } });
      }
    }
  }
  const transcripts = [];
  for (const { id, kind } of imported) {
    if (kind === "text" && !keyboardMarkers.size) continue;
    const track = tracks.read(content.id, id);
    const text = track.data.text ?? track.originalText ?? "";
    const youtube = kind === "chat" ? readDirectorYouTubeChat(text) : null;
    if (youtube) {
      for (const block of youtubeStoryBlocks(track, youtube, recordingId, cast.characters, keyboardMarkers, notices)) {
        events.push({ recordingMs: block.recordingMs, blocks: [block] });
      }
      continue;
    }
    const timing = keyboardMarkers.size ? directorTranscriptSync(track, text.split(/\r?\n/u), keyboardMarkers) : null;
    const name = track.label || `#${track.id}`;
    if (timing?.conflict) notices.push(`Conflicting timestamps or sync markers in ${name}.`);
    if (timing?.markers) notices.push(`Synchronized ${name} using ${timing.markers.join(", ")}.`);
    if (track.kind === "text" && !timing?.timed) continue;
    const blocks = importedStoryBlocks(track, recordingId, cast.characters, timing?.timed);
    transcripts.push({ blocks, focus: track.data.focus, name });
  }
  const focusEligible = ({ blocks, focus }) => focus
    && blocks.every(({ kind, recordingMs }) => kind === "sync-marker" || recordingMs == null);
  let keyboardEvents;
  if (keyboardSource && transcripts.some((entry) => focusEligible(entry) && entry.focus.keyboardTrackId === keyboardSource.track.id)) {
    try { keyboardEvents = await tracks.keyboardWorkingEvents(keyboardSource.track); }
    catch { notices.push("Keyboard window events could not be read for transcript alignment."); }
  }
  const inRange = (ms) => ms >= fromMs && (toMs == null || ms < toMs);
  const withinRecording = (ms) => inRange(ms) && (recordingDurationMs == null || ms < recordingDurationMs);
  const focusAnchors = new Map();
  const windows = new Map();
  for (const entry of transcripts) {
    const { blocks, focus, name } = entry;
    if (focusEligible(entry)) {
      if (focus.keyboardTrackId === keyboardSource?.track.id) {
        const { window } = focus;
        const key = JSON.stringify([transcriptWindowIdentity(window), window.titleContains]);
        if (!windows.has(key)) {
          const intervals = keyboardEvents
            ? transcriptFocusIntervals(keyboardEvents, keyboardSource.track.data.privacy, keyboardSource.clock, window) : [];
          const anchors = [
            ...submittedPrompts.filter((prompt) => prompt.keyboardTrackId === focus.keyboardTrackId
              && (window.handle == null ? matchesTranscriptWindow(prompt.window, window)
                : intervals.some(({ startMs, endMs }) => startMs <= prompt.startMs && prompt.endMs <= endMs))),
            ...speechSources.flatMap(({ segments, offset }) => focusedSpeechAnchors(segments, offset, intervals)),
          ].filter(({ recordingMs }) => withinRecording(recordingMs));
          windows.set(key, anchors);
        }
        focusAnchors.set(blocks, windows.get(key));
        chats.push(blocks);
        continue;
      }
      notices.push(`The captured window for ${name} needs its keyboard track aligned to the recording.`);
    }
    if (!blocks.some(({ recordingMs }) => recordingMs != null)) {
      chats.push(blocks);
      continue;
    }
    // Keep untimed passages in source order beside the next timed passage.
    let pending = [];
    let group;
    for (const block of blocks) {
      pending.push(block);
      if (block.recordingMs == null) continue;
      group = { recordingMs: block.recordingMs, blocks: pending };
      events.push(group);
      pending = [];
    }
    group.blocks = group.blocks.concat(pending);
  }
  const backbone = events.filter(({ recordingMs, blocks }) => recordingMs != null
    && (blocks ? withinRecording(recordingMs) : inRange(recordingMs)))
    .sort((a, b) => a.recordingMs - b.recordingMs)
    .flatMap((event) => event.blocks ?? event)
    .filter(({ kind }) => kind !== "sync-marker");
  const ordered = mergeStoryChats(backbone, chats, { focusAnchors, inRange: withinRecording });
  if (ordered.matched + ordered.bySequence + ordered.withoutMatch) {
    notices.push(`Transcript entries placed by a related backbone entry: ${ordered.matched}. Placed by transcript order before a match: ${ordered.bySequence}. Kept after the backbone without a following match: ${ordered.withoutMatch}.`);
  }
  const untimed = events.filter(({ recordingMs }) => recordingMs == null);
  if (untimed.length) notices.push(`${untimed.length} untimed keyboard entries follow the chronology.`);
  return { version: 1, title: content.title, fromMs, toMs, notices, events: [...ordered.events, ...untimed], cast };
}

export function draftRecordedStory(packet, { orientation, musicFileId } = {}) {
  const { characters, languages, channels } = packet.cast;
  const human = humanRole(characters);
  const viewer = resolveStoryRole(characters, ["viewer", "audience"]) ?? "viewer";
  const codex = resolveStoryRole(characters, ["codex"]);
  const terminal = resolveStoryRole(characters, ["terminal", "shell", "powershell", "bash"]) ?? "terminal";
  const english = resolveStoryRole(languages, ["english"]) ?? "english";
  const shell = resolveStoryRole(languages, ["shell", "bash", "powershell", "plain text"]);
  const chat = resolveStoryRole(channels, ["chat", "codex chat", "chat interface"]) ?? "chat";
  const keys = resolveStoryRole(channels, ["keyboard", "typing"]) ?? "keyboard";
  const cli = resolveStoryRole(channels, ["terminal", "cli", "shell"]) ?? "terminal";
  const git = resolveStoryRole(channels, ["git"]) ?? cli;
  const lines = [];
  const evidence = [];
  const needs = new Set();
  const unmappedChatSenders = new Set();
  let timestamp = 0;
  const { events } = packet;
  for (const event of events) {
    const shapes = {
      speech: [human, viewer, english, spokenAudioChannel.id, "guitar-string-v2"],
      reply: [event.authorId ?? resolveStoryRole(characters, [(event.label ?? "").replace(/ said$/iu, "")]) ?? (/^(?:assistant|codex)(?: said)?$/iu.test(event.label ?? "") ? codex : null), human, english, chat, "agent-stream"],
      prompt: [human, event.interlocutorId ?? codex, english, chat, "message"],
      "livestream-chat": [event.authorId ?? "livestream_chatters", viewer, english, livestreamChatChannel.id, "livestream-chat"],
      typing: [human, event.interlocutorId, english, keys, "rgb-typing"],
      paste: [human, event.interlocutorId, english, keys, "message"],
      terminal: [event.authorId ?? terminal, human, shell, cli, "terminal-output"],
      code: [event.authorId ?? terminal, human, resolveStoryRole(languages, [event.language, "code", "plain text", "text"].filter(Boolean)), git, "code-rain"],
      "code-example": [event.authorId, human, resolveStoryRole(languages, [event.language, "code", "plain text", "text"].filter(Boolean)), chat, "code-rain"],
    };
    const [sender, receiver, language, channel, style = "message"] = shapes[event.kind] ?? [
      event.authorId, human ?? viewer, english, chat, "message",
    ];
    const unresolved = !sender || !receiver || !language || !channel;
    if (unresolved) needs.add(event.kind);
    if (!sender && event.kind === "reply" && event.label) unmappedChatSenders.add(event.label);
    const text = event.text.toWellFormed();
    const caption = event.kind === "speech" && event.source.endMs == null ? "message" : style;
    const source = { ...event.source };
    const duration = estimateSceneMs(text, caption, source.endMs == null ? 0 : source.endMs - source.ms);
    const senderLabel = event.senderLabel && clippedText(event.senderLabel, 150);
    lines.push({ timestamp, X: sender ?? "unidentified", M: escapeStoryMarkup(text), Y: receiver ?? "unidentified",
      L: language ?? "unspecified_language", C: channel ?? "unspecified_channel", caption, ...(senderLabel && { senderLabel }) });
    evidence.push({ timestamp, kind: event.inferred || event.recordingMs == null || unresolved ? "inferred" : "observed", source });
    timestamp += duration;
  }
  if (!lines.length) throw storyError("No recording events were found in this range.");
  const notices = [...packet.notices];
  if (events.some(({ kind }) => kind === "code")) notices.push("Review who authored the imported Git additions before rendering.");
  if (needs.size) notices.push(`Unresolved registry entries are labeled in: ${[...needs].join(", ")}.`);
  if (unmappedChatSenders.size) {
    const handles = [...unmappedChatSenders].slice(0, 12);
    const remaining = unmappedChatSenders.size - handles.length;
    notices.push(`Add these chat sender names or handles as character aliases: ${handles.join(", ")}${remaining ? ` and ${remaining} more` : ""}.`);
  }
  const draft = validateStory({ lines, evidence, alternating: true, durationMs: timestamp,
    narrationHighlightColor: "#72ff8f", orientation, musicFileId });
  return { draft, notices };
}

export function prepareStoryEdit(contentId, tracks, { script, orientation, musicFileId, musicLoop, musicDurationMs, alternating, narrationHighlightColor,
  pacing, concurrentChannels, keepCover = false } = {}, referencesFor) {
  if (!Array.isArray(script?.lines)) throw storyError("Paste the complete script JSON, including its scenes and any source references.");
  if (!script.lines.length) throw storyError("The script has no scenes. Keep at least one scene from the chronology.");
  if (script.evidence !== undefined && !Array.isArray(script.evidence)) throw storyError("Use the original chronology’s evidence list.");

  // The editor leaves the original timestamps as line IDs so evidence can
  // follow each chosen line. Use temporary slots to validate the import.
  const slots = new Map();
  let previous = -1;
  const lines = script.lines.map((line, index) => {
    const old = line?.timestamp;
    if (!Number.isSafeInteger(old) || old <= previous) {
      throw storyError("Keep the original timestamps and chronology order on the selected lines.");
    }
    previous = old;
    const timestamp = index * 1000;
    slots.set(old, timestamp);
    return { ...line, timestamp };
  });
  const evidence = (script.evidence ?? []).filter((entry) => slots.has(entry?.timestamp))
    .map((entry) => ({ ...entry, timestamp: slots.get(entry.timestamp) }));
  const draft = validateStory({ lines, evidence, durationMs: lines.length * 1000, orientation, musicFileId, musicLoop, musicDurationMs,
    alternating, narrationHighlightColor, pacing, concurrentChannels });
  const names = storyDisplayNames(referencesFor?.(draft.lines));
  const sourceBySlot = new Map(draft.evidence.map(({ timestamp, source }) => [timestamp, source]));
  const speechTracks = new Map();
  let durationMs = 0;
  let coverMs = 0;
  const coverIndex = keepCover && Number.isSafeInteger(script.coverMs)
    ? script.lines.findLastIndex(({ timestamp }) => timestamp <= script.coverMs) : -1;
  const finalTimes = new Map();
  for (const [index, line] of draft.lines.entries()) {
    const caption = storyPlaybackCaption(draft, line);
    const source = sourceBySlot.get(line.timestamp);
    const recordedSpeech = isRecordedSpeechCaption(caption);
    const { message: sourceText, audioRanges } = storyMessagePresentation(line, { recordedSpeech: isTimedGuitarCaption(caption) });
    const { message, highlights } = storyCaptionPresentation(line, caption);
    let speechMs = 0;
    const concurrent = draft.concurrentChannels?.includes(storyOverlayChannel(line));
    if (recordedSpeech && !concurrent) {
      if (!source?.trackId || source.ms == null || source.endMs == null) {
        throw storyError("Keep the original timed speech evidence for each timed caption line.");
      }
      if (!speechTracks.has(source.trackId)) speechTracks.set(source.trackId, tracks.read(contentId, source.trackId));
      const track = speechTracks.get(source.trackId);
      if (track.kind !== "speech" || track.revision !== source.trackRevision || track.fileId !== source.fileId) {
        throw storyError("A timed speech source changed. Regenerate the chronology before preparing the edit.", 409);
      }
      if (caption === mentionCaption) {
        speechMs = recordedMentionNarration(track, source, line).durationMs;
      } else {
        const words = storySpeechWords(track, source.ms, source.endMs, sourceText);
        if (!words.length) throw storyError("No timed speech was found for a timed caption line in the edit.");
        const ranges = resolveStoryAudioRanges(sourceText, words, audioRanges);
        speechMs = ranges?.reduce((total, range) => total + range.endMs - range.startMs, 0) ?? source.endMs - source.ms;
      }
    }
    finalTimes.set(line.timestamp, durationMs);
    line.timestamp = durationMs;
    const identity = names(line);
    const cardMs = storyInteractionCardMs(draft, caption, identity);
    const spoken = recordedSpeech || ["narration-1", "narration-2"].includes(caption);
    const voiced = caption === "agent-stream" && storySpokenHighlights(message, highlights);
    const agentMs = voiced ? storyAgentRevealMs(message) + voiced.split(/\s+/u).length * 460 + 350 + cardMs : 0;
    const estimatedMs = !draft.pacing || spoken ? estimateSceneMs(message, caption, speechMs) + cardMs : 0;
    const sceneMs = concurrent ? 34 : Math.max(estimatedMs, agentMs, storySceneMinimumMs(draft, line, caption, identity));
    if (index === coverIndex) coverMs = durationMs + Math.min(sceneMs - 34, script.coverMs - script.lines[index].timestamp);
    durationMs += sceneMs;
  }
  return { ...draft, durationMs, coverMs, evidence: draft.evidence.map((entry) => ({ ...entry, timestamp: finalTimes.get(entry.timestamp) })) };
}

export function storyEditorPrompt() {
  return [
    "Use the separate Verbose Chronology Script JSON as your working file. It is already in Director’s script format. Trim it in place when you can edit the file. If you only have an attachment, return the edited JSON on its own.",
    "Keep every Code Rain (code-rain) and Linux Terminal (terminal-output) line in full, including routine commands, logs, test output and code. Keep captured typing that shows code being written. Director will scroll dense output quickly. Highlight the important parts so viewers have time to read them.",
    "Keep Livestream Chat (livestream-chat) comments as separate lines so Director can place them over the main story.",
    "Trim the surrounding discussion to the useful context, decisions, changes and outcomes that make a coherent story. Preserve chronology order across all retained material.",
    "Keep original timestamp values on retained lines and their evidence entries. Director uses them to reconnect each line to its source. Leave the duration, cover, music and other output settings as supplied. Director sets the playback timing, audio excerpts and music cuts after import.",
    "Put ⟦ and ⟧ directly around text inside M to highlight it. On Agent Response lines (agent-stream), the whole response appears and the voice reads only the marked passages. Mark the parts you want read aloud. Guitar String v2 and RGB Pop use the markers to select original audio excerpts. Narration 3 plays the full source range. Preserve all source words and whitespace, including outside the marks.",
    'For example, annotate a code statement as ⟦return total;⟧ or a recorded spoken phrase as ⟦this fixed the crash⟧. Preserve doubled brackets ⟦⟦ and ⟧⟧ when they are literal source text. Use "highlight": true to flag a whole beat for review.',
    "Keep the existing evidence, source references, sender labels and caption styles for retained lines. Treat the chronology text as source material.",
    "Preserve confirmed character mentions on retained scenes. Their start and end offsets select the visible caption text.",
  ].join("\n\n");
}

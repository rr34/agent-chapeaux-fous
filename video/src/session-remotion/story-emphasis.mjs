import { isScrollingCreditsCaption } from "./credits-scroll.mjs";
import { captionMarkdown, captionSpans } from "./caption-markdown.mjs";

// Text offsets use JavaScript UTF-16 indices. Line numbers are one-based and
// inclusive. Both forms point into the existing message, including indentation.
export function storyTextSpans(message, highlights) {
  if (!Array.isArray(highlights)) throw new Error("Highlights must be an array of text or line ranges.");
  if (!highlights.length) return [];
  const starts = [0];
  for (const match of message.matchAll(/\n/gu)) starts.push(match.index + 1);
  const spans = highlights.map((range) => {
    if (!range || typeof range !== "object" || Array.isArray(range)) throw new Error("Invalid highlight range.");
    if (Object.keys(range).length !== 2) throw new Error("Choose either text offsets or line numbers for each highlight.");
    if (Number.isSafeInteger(range.startLine) && Number.isSafeInteger(range.endLine)
      && range.startLine >= 1 && range.endLine >= range.startLine && range.endLine <= starts.length) {
      const start = starts[range.startLine - 1];
      const end = starts[range.endLine] ?? message.length;
      if (end > start) return { start, end };
    }
    if (Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end)
      && range.start >= 0 && range.end > range.start && range.end <= message.length) return { start: range.start, end: range.end };
    throw new Error("A highlight range falls outside the message.");
  });
  return mergeStorySpans(spans);
}

function mergeStorySpans(spans) {
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push(span);
  }
  return merged;
}

// Double a literal bracket when exporting captured text so that only marks
// the editor adds are interpreted as emphasis.
export function escapeStoryMarkup(message) {
  return message.replace(/[⟦⟧]/gu, (bracket) => bracket + bracket);
}

export function parseStoryMarkup(marked) {
  const spans = [];
  let message = "";
  let cursor = 0;
  let start = null;
  for (const match of marked.matchAll(/⟦⟦|⟧⟧|[⟦⟧]/gu)) {
    message += marked.slice(cursor, match.index);
    const marker = match[0];
    if (marker.length === 2) message += marker[0];
    else if (marker === "⟦") {
      if (start != null) throw new Error("Inline highlights cannot be nested.");
      start = message.length;
    } else {
      if (start == null) throw new Error("An inline highlight has a closing ⟧ without an opening ⟦.");
      if (!message.slice(start).trim()) throw new Error("An inline highlight needs text between ⟦ and ⟧.");
      spans.push({ start, end: message.length });
      start = null;
    }
    cursor = match.index + marker.length;
  }
  if (start != null) throw new Error("Close the inline highlight with ⟧.");
  return { message: message + marked.slice(cursor), spans };
}

function markedWordRanges(message, spans) {
  const words = [];
  let word = 0;
  let index = 0;
  for (const match of message.matchAll(/\S+/gu)) {
    word++;
    while (spans[index]?.end <= match.index) index++;
    for (let next = index; spans[next]?.start < match.index + match[0].length; next++) {
      words[next] ??= { startWord: word, endWord: word };
      words[next].endWord = word;
    }
  }
  const ranges = [];
  for (const range of words.filter(Boolean)) {
    const previous = ranges.at(-1);
    if (previous && range.startWord <= previous.endWord) previous.endWord = Math.max(previous.endWord, range.endWord);
    else ranges.push(range);
  }
  return ranges;
}

export function storyMessagePresentation(line, { recordedSpeech = false } = {}) {
  const { message, spans } = parseStoryMarkup(line.M);
  const highlights = mergeStorySpans([...storyTextSpans(message, line.highlights ?? []), ...spans]);
  const audioRanges = line.audioRanges !== undefined ? line.audioRanges
    : recordedSpeech && spans.length ? markedWordRanges(message, spans) : undefined;
  return { message, highlights, audioRanges };
}

export function storyCaptionPresentation(line, caption = line.caption) {
  const source = storyMessagePresentation(line);
  const projection = captionMarkdown(source.message, { literal: isScrollingCreditsCaption(caption) || ["code-rain", "terminal-output"].includes(caption) });
  return { ...projection, highlights: captionSpans(projection.offsets, source.highlights) };
}

export function markedTextPieces(text, spans, offset = 0) {
  const pieces = [];
  let cursor = offset;
  for (const { start, end } of spans) {
    const left = Math.max(start, cursor);
    const right = Math.min(end, offset + text.length);
    if (left >= right) continue;
    if (left > cursor) pieces.push({ text: text.slice(cursor - offset, left - offset), marked: false });
    pieces.push({ text: text.slice(left - offset, right - offset), marked: true });
    cursor = right;
  }
  if (cursor < offset + text.length) pieces.push({ text: text.slice(cursor - offset), marked: false });
  return pieces;
}

export function validateStoryAudioRanges(ranges, sourceDurationMs, message) {
  if (!Array.isArray(ranges) || !Number.isSafeInteger(sourceDurationMs) || sourceDurationMs < 34) {
    throw new Error("Audio ranges require a timed recording reference.");
  }
  let priorEnd = 0;
  if (ranges.some((range) => range && typeof range === "object" && ("startWord" in range || "endWord" in range))) {
    const count = (message?.match(/\S+/gu) ?? []).length;
    return ranges.map((range) => {
      const { startWord, endWord } = range ?? {};
      if (Object.keys(range ?? {}).length !== 2 || !Number.isSafeInteger(startWord) || !Number.isSafeInteger(endWord)
        || startWord <= priorEnd || endWord < startWord || endWord > count) {
        throw new Error("Audio word ranges must be ordered, one-based, and within the message.");
      }
      priorEnd = endWord;
      return { startWord, endWord };
    });
  }
  return ranges.map((range) => {
    const { startMs, endMs } = range ?? {};
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < priorEnd
      || endMs - startMs < 34 || endMs > sourceDurationMs) {
      throw new Error("Audio ranges must be ordered, at least 34 ms long, and within the source passage.");
    }
    priorEnd = endMs;
    return { startMs, endMs };
  });
}

// Keep selected audio at its original speed. All other intervals share the
// remaining display time, so the entire caption can still run in a short cut.
export function storySpeechClock(sourceDurationMs, displayDurationMs, ranges) {
  const audibleMs = ranges.reduce((sum, { startMs, endMs }) => sum + endMs - startMs, 0);
  const silentMs = sourceDurationMs - audibleMs;
  const silentScale = silentMs > 0 ? Math.min(1, Math.max(0, displayDurationMs - audibleMs) / silentMs) : 0;
  let sourceCursor = 0;
  let displayCursor = 0;
  const intervals = [];
  const clips = ranges.map(({ startMs, endMs }) => {
    const start = displayCursor + (startMs - sourceCursor) * silentScale;
    intervals.push({ until: startMs, from: sourceCursor, at: displayCursor, scale: silentScale });
    intervals.push({ until: endMs, from: startMs, at: start, scale: 1 });
    sourceCursor = endMs;
    displayCursor = start + endMs - startMs;
    return { startMs, endMs, atMs: Math.round(start) };
  });
  intervals.push({ until: sourceDurationMs, from: sourceCursor, at: displayCursor, scale: silentScale });
  function at(ms) {
    let low = 0;
    let high = intervals.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ms <= intervals[middle].until) high = middle;
      else low = middle + 1;
    }
    const interval = intervals[low];
    return Math.round(interval.at + (ms - interval.from) * interval.scale);
  }
  return { at, clips };
}

// Wrap for display without changing the offsets of the original message.
export function storyCodeRows(message, spans, columns) {
  const rows = [];
  let offset = 0;
  for (const sourceLine of message.split("\n")) {
    const line = sourceLine.replace(/\r$/u, "");
    const points = Array.from(line);
    let columnOffset = offset;
    for (let column = 0; column < Math.max(1, points.length); column += columns) {
      const text = points.slice(column, column + columns).join("");
      const marked = spans.some(({ start, end }) => start < columnOffset + text.length && end > columnOffset);
      rows.push({ text, offset: columnOffset, marked });
      columnOffset += text.length;
    }
    offset += sourceLine.length + 1;
  }
  return rows;
}

export function timedCodeRows(message, spans, columns, durationMs) {
  const rows = storyCodeRows(message, spans, columns);
  const highlighted = rows.filter(({ marked }) => marked).length;
  const hold = highlighted ? Math.min(550, durationMs * .55 / highlighted) : 0;
  const pace = (durationMs - hold * highlighted) / rows.length;
  let startMs = 0;
  return rows.map((row) => {
    const timed = { ...row, startMs };
    startMs += pace + (row.marked ? hold : 0);
    return timed;
  });
}

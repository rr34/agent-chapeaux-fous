import { marked } from "marked";

const entities = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', mdash: "—", ndash: "–", hellip: "…" };

function entityText(entity) {
  if (entity[0] !== "#") return entities[entity];
  const hex = entity[1]?.toLowerCase() === "x";
  const value = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
  if (value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)) return String.fromCodePoint(value);
}

function sourceSlice(source, start, end) {
  return { text: source.text.slice(start, end), offsets: source.offsets.slice(start, end) };
}

// Marked removes prefixes from nested blocks. Follow the remaining characters
// through the original block so highlights still point to the visible text.
function locate(source, text, cursor = 0) {
  const start = source.text.indexOf(text, cursor);
  if (start !== -1) return { source: sourceSlice(source, start, start + text.length), end: start + text.length };
  const offsets = [];
  for (let i = 0; i < text.length; i++) {
    const next = source.text.indexOf(text[i], cursor);
    offsets.push(next < 0 ? -1 : source.offsets[next]);
    if (next >= 0) cursor = next + 1;
  }
  return { source: { text, offsets }, end: cursor };
}

function emit(output, text, offsets) {
  output.parts.push(text);
  for (let i = 0; i < text.length; i++) output.offsets.push(offsets?.[i] ?? -1);
}

function emitText(output, source, decode = false) {
  let cursor = 0;
  if (decode) {
    for (const match of source.text.matchAll(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/giu)) {
      const value = entityText(match[1].toLowerCase());
      if (value == null || typeof value !== "string") continue;
      emit(output, source.text.slice(cursor, match.index), source.offsets.slice(cursor, match.index));
      emit(output, value, Array(value.length).fill(source.offsets[match.index]));
      cursor = match.index + match[0].length;
    }
  }
  emit(output, source.text.slice(cursor), source.offsets.slice(cursor));
}

function tokenText(output, token, source) {
  if (token.type === "space" || token.type === "br") emit(output, token.type === "br" ? "\n" : "\n\n");
  else if (token.type === "hr") emit(output, "—");
  else if (token.type === "def") return;
  else if (token.type === "checkbox") emit(output, token.checked ? "☑ " : "☐ ");
  else if (token.type === "html") {
    if (!token.block) {
      if (/^<br\b/iu.test(token.text)) emit(output, "\n");
      return;
    }
    let cursor = 0;
    for (const tag of source.text.matchAll(/<!--[\s\S]*?-->|<(?:script|style)\b[^>]*>[\s\S]*?<\/\s*(?:script|style)\s*>|<\/?[a-z][^>]*>/giu)) {
      emitText(output, sourceSlice(source, cursor, tag.index), true);
      cursor = tag.index + tag[0].length;
    }
    emitText(output, sourceSlice(source, cursor), true);
  } else if (token.type === "list") {
    let cursor = 0;
    for (const [index, item] of token.items.entries()) {
      const found = locate(source, item.raw, cursor);
      if (index) emit(output, "\n");
      emit(output, token.ordered ? `${Number(token.start) + index}. ` : "• ");
      walkTokens(output, item.tokens, found.source);
      cursor = found.end;
    }
  } else if (token.type === "table") {
    let cursor = 0;
    for (const [index, cells] of [token.header, ...token.rows].entries()) {
      if (index) emit(output, "\n");
      if (index === 1) cursor = source.text.indexOf("\n", source.text.indexOf("\n", cursor) + 1) + 1;
      for (const [column, cell] of cells.entries()) {
        const found = locate(source, cell.text, cursor);
        if (column) emit(output, "  ·  ");
        walkTokens(output, cell.tokens, found.source);
        cursor = found.end;
      }
    }
  } else if (Array.isArray(token.tokens)) {
    const inner = token.text == null ? source : locate(source, token.text).source;
    walkTokens(output, token.tokens, inner);
  } else if (token.text) {
    const code = token.type === "code" || token.type === "codespan";
    const start = token.type === "codespan" ? source.text.match(/^`+/u)?.[0].length ?? 0
      : token.type === "code" && /^ {0,3}(?:`{3,}|~{3,})/u.test(source.text) ? source.text.indexOf("\n") + 1 : 0;
    emitText(output, locate(source, token.text, start).source, !code);
  }
}

function walkTokens(output, tokens, source) {
  let cursor = 0;
  for (const token of tokens) {
    const found = locate(source, token.raw, cursor);
    // Adjacent block tokens can consume the newline themselves.
    if (cursor && source.text.slice(cursor - 1, cursor) === "\n" && token.type !== "space"
      && source.text[cursor] !== "\n" && !output.parts.at(-1)?.endsWith("\n")) emit(output, "\n");
    tokenText(output, token, found.source);
    cursor = found.end;
  }
}

export function captionMarkdown(message, { literal = false } = {}) {
  if (literal && !/^\s*(?:`{3,}|~{3,})/u.test(message)) return { message, offsets: null };
  if (!/[*_~`\\[\]<>&\r\n]|^ {0,3}(?:#{1,6}[ \t]|[-+][ \t]|-{3,}$|\d+[.)][ \t])/u.test(message)) return { message, offsets: null };
  // Map normalized CRLF positions while keeping the input offsets in UTF-16.
  const source = { text: message.replace(/\r\n?/gu, "\n"), offsets: [] };
  for (let i = 0; i < message.length; i++) {
    source.offsets.push(i);
    if (message[i] === "\r" && message[i + 1] === "\n") i++;
  }
  const tokens = marked.lexer(source.text, { gfm: true });
  if (literal && tokens.some(({ type }) => type !== "code" && type !== "space")) return { message, offsets: null };
  const output = { parts: [], offsets: [] };
  if (literal) {
    const first = tokens.findIndex(({ type }) => type === "code");
    const last = tokens.findLastIndex(({ type }) => type === "code");
    walkTokens(output, tokens.slice(first, last + 1), source);
  } else walkTokens(output, tokens, source);
  const text = output.parts.join("");
  if (literal) return { message: text, offsets: output.offsets };
  const leading = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  return { message: text.slice(leading, end), offsets: output.offsets.slice(leading, end) };
}

export function captionSpans(offsets, spans) {
  if (!offsets || !spans.length) return spans;
  const projected = [];
  let span = 0;
  for (const [index, offset] of offsets.entries()) {
    while (spans[span]?.end <= offset) span++;
    if (offset < (spans[span]?.start ?? Infinity)) continue;
    const previous = projected.at(-1);
    if (previous?.end === index) previous.end++;
    else projected.push({ start: index, end: index + 1 });
  }
  return projected;
}

export function captionCueText(cues, separator = " ", projection = captionMarkdown(cues.map(({ text }) => text).join(separator))) {
  const { message, offsets } = projection;
  if (!offsets) return cues;
  const parts = Array(cues.length).fill("");
  const ends = [];
  let end = 0;
  for (const cue of cues) {
    ends.push(end + cue.text.length);
    end += cue.text.length + separator.length;
  }
  let cue = 0;
  for (const [index, offset] of offsets.entries()) {
    while (cue + 1 < cues.length && ends[cue] <= offset) cue++;
    if (cue < parts.length) parts[cue] += message[index];
  }
  return cues.map((entry, index) => ({ ...entry, text: parts[index] }));
}

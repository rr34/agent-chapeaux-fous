import React, { useEffect, useMemo, useState } from "react";
import { AbsoluteFill, useCurrentFrame, useDelayRender, useVideoConfig } from "remotion";
import { lastCueAt } from "../session-timeline.mjs";
import barlowExtraBold from "./fonts/BarlowSemiCondensed-ExtraBold.ttf";
import { markedTextPieces } from "./story-emphasis.mjs";
import { defaultNarrationHighlight } from "./narration-settings.mjs";
import { narrationPhrases, recordedNarrationPhrases } from "./narration-timing.mjs";
import { activeStoryMentions, MentionPopups } from "./MentionPopups.jsx";
import { mentionCaption } from "./story-mentions.mjs";

export function messageStyle(message) {
  return {
    fontSize: message.length > 450 ? 28 : message.length > 220 ? 42 : message.length > 110 ? 54 : 69,
    fontWeight: 680, lineHeight: 1.13, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%",
  };
}

let fontLoad;
function useNarrationFont(enabled) {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => enabled ? delayRender("Load Narration 2 typeface") : null);
  useEffect(() => {
    if (handle == null) return;
    fontLoad ??= new FontFace("Barlow Semi Condensed", `url("${barlowExtraBold}")`, { weight: "800" }).load()
      .then((font) => document.fonts.add(font));
    void fontLoad.then(() => continueRender(handle), cancelRender);
  }, [handle, continueRender, cancelRender]);
}

const extrusion = [
  "0 1px #424a59", "1px 2px #363e50", "1px 3px #2d3546",
  "2px 4px #273043", "2px 5px #222a3d", "3px 6px #192233",
  "3px 7px #161d2b", "4px 8px #121a26", "4px 9px #101723",
  "5px 11px 2px #090e18", "6px 16px 15px #090e18bb",
].join(", ");

function NarrationPhrase({ phrase, elapsedMs, dimensional, highlightColor, highlights = [], mentions = [] }) {
  const { pieces } = phrase;
  const { width } = useVideoConfig();
  const active = pieces.findLastIndex(({ cues }) => cues.some(({ startMs, endMs }) => startMs <= elapsedMs && elapsedMs < endMs));
  const baseStyle = messageStyle(pieces.map(({ text }) => text).join(""));
  const style = dimensional ? {
    ...baseStyle, fontFamily: '"Barlow Semi Condensed", sans-serif',
    fontWeight: 800, fontSize: Math.min(baseStyle.fontSize * 1.44, width / 12),
    lineHeight: 1.04, letterSpacing: "-0.018em",
    WebkitTextStroke: "1.1px #101723", paintOrder: "stroke fill",
    textShadow: extrusion, textWrap: "balance",
  } : baseStyle;
  return <div style={style}>
    {pieces.map(({ text, offset }, index) => {
      let start = offset;
      const color = index === active ? highlightColor : dimensional ? "#fff9ed" : "#ffffff";
      return <span key={index} style={{ color }}>
        {markedTextPieces(text, mentions, offset).map((linked, linkedIndex) => {
          const editorial = markedTextPieces(linked.text, highlights, start);
          start += linked.text.length;
          return <span key={linkedIndex} style={linked.marked ? { textDecoration: "underline", textDecorationColor: highlightColor,
            backgroundColor: "#214a485c", color: highlightColor } : undefined}>
            {editorial.map((piece, pieceIndex) => piece.marked
              ? <span key={pieceIndex} style={{ backgroundColor: "#73511f80", color: index === active ? highlightColor : "#ffe28c" }}>{piece.text}</span>
              : piece.text)}
          </span>;
        })}
      </span>;
    })}
  </div>;
}

export function StoryNarration({ message, words, elapsedMs, dimensional = false, highlightColor, highlights, mentions }) {
  useNarrationFont(dimensional);
  const phrases = useMemo(() => words?.timings.length ? narrationPhrases(words.pieces, words.timings)
    : dimensional || highlights?.length ? narrationPhrases([message], []) : [], [words, message, dimensional, highlights]);
  const timedPhrases = useMemo(() => phrases.filter(({ startMs }) => startMs != null), [phrases]);
  const displayed = timedPhrases[lastCueAt(timedPhrases, elapsedMs)] ?? phrases[0];
  return displayed ? <NarrationPhrase phrase={displayed} elapsedMs={elapsedMs} dimensional={dimensional}
    highlightColor={dimensional ? highlightColor ?? defaultNarrationHighlight : "#7bebc2"} highlights={highlights} mentions={mentions} />
    : <div style={messageStyle(message)}>{message}</div>;
}

export function NarrationCaption({ input }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const dimensional = input.captionStyle === "narration-2" || input.captionStyle === mentionCaption;
  useNarrationFont(dimensional);
  const time = frame * 1000 / fps;
  const phrases = useMemo(() => recordedNarrationPhrases(input.captions), [input.captions]);
  const phrase = phrases[lastCueAt(phrases, time)];
  const activeMentions = activeStoryMentions(input.mentions, time);
  const showPhrase = phrase && time < phrase.endMs + 250;
  if (!showPhrase && !activeMentions.length) return null;
  return <AbsoluteFill style={{ alignItems: "center", justifyContent: "flex-end", padding: "0 8% 9%", textAlign: "center",
    fontFamily: "sans-serif", color: "#fff", gap: 20, textShadow: "0 2px 8px #000, 0 0 2px #000" }}>
    <MentionPopups activeMentions={activeMentions} />
    {showPhrase && <NarrationPhrase phrase={phrase} elapsedMs={time} dimensional={dimensional}
      highlightColor={dimensional ? input.highlightColor : "#7bebc2"} mentions={activeMentions} />}
  </AbsoluteFill>;
}

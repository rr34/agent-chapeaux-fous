import React, { useMemo } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { lastCueAt } from "../session-timeline.mjs";
import { narrationPhrases, recordedNarrationPhrases } from "./narration-timing.mjs";

export function messageStyle(message) {
  return {
    fontSize: message.length > 450 ? 28 : message.length > 220 ? 42 : message.length > 110 ? 54 : 69,
    fontWeight: 680, lineHeight: 1.13, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%",
  };
}

function NarrationPhrase({ phrase, elapsedMs, style }) {
  const { pieces } = phrase;
  const active = pieces.findLastIndex(({ cues }) => cues.some(({ startMs, endMs }) => startMs <= elapsedMs && elapsedMs < endMs));
  return <div style={{ ...messageStyle(pieces.map(({ text }) => text).join("")), ...style }}>
    {pieces.map(({ text }, index) => <span key={index} style={{ color: index === active ? "#7bebc2" : "#ffffff" }}>{text}</span>)}
  </div>;
}

export function StoryNarration({ message, words, elapsedMs }) {
  const phrases = useMemo(() => words?.timings.length ? narrationPhrases(words.pieces, words.timings) : [], [words]);
  const timedPhrases = useMemo(() => phrases.filter(({ startMs }) => startMs != null), [phrases]);
  const displayed = timedPhrases[lastCueAt(timedPhrases, elapsedMs)] ?? phrases[0];
  return displayed ? <NarrationPhrase phrase={displayed} elapsedMs={elapsedMs} />
    : <div style={messageStyle(message)}>{message}</div>;
}

export function NarrationCaption({ input }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const time = frame * 1000 / fps;
  const phrases = useMemo(() => recordedNarrationPhrases(input.captions), [input.captions]);
  const phrase = phrases[lastCueAt(phrases, time)];
  if (!phrase || time >= phrase.endMs + 250) return null;
  return <AbsoluteFill style={{ alignItems: "center", justifyContent: "flex-end", padding: "0 8% 9%", textAlign: "center",
    fontFamily: "sans-serif", textShadow: "0 2px 8px #000, 0 0 2px #000" }}>
    <NarrationPhrase phrase={phrase} elapsedMs={time} />
  </AbsoluteFill>;
}

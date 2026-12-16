import React, { useMemo } from "react";
import { AbsoluteFill, Audio, Sequence, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { markedTextPieces, timedCodeRows } from "./story-emphasis.mjs";
import { storyScrollTiming } from "./story-caption-spec.mjs";
import { lastCueAt } from "../session-timeline.mjs";

const mono = '"Liberation Mono", "Courier New", monospace';
const accents = ["#6df7b4", "#7ddffc", "#b7a1ff", "#f7cc77", "#ff8fc2", "#e0fff1"];

function useClock() {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width } = useVideoConfig();
  return { time: frame * 1000 / fps, duration: durationInFrames * 1000 / fps, frame, fps, width };
}

export function MarkedStoryText({ text, spans, offset = 0, color }) {
  if (!spans?.length) return text;
  return markedTextPieces(text, spans, offset).map((piece, index) =>
    <span key={index} style={piece.marked ? { color: "#ffe28c", background: "#73511f80", fontWeight: 750 } : { color }}>
      {piece.text}
    </span>);
}

export function CodeRain({ message, highlights = [], pacing, textPace }) {
  const { time, duration, width } = useClock();
  const fontSize = width > 1200 ? 27 : 23;
  const columns = Math.floor(width * .8 / (fontSize * .62));
  const lines = useMemo(() => pacing
    ? storyScrollTiming(message, highlights, "code-rain", width, pacing, textPace, duration - 34).rows
    : timedCodeRows(message, highlights, columns, Math.max(1, duration * .9)),
  [message, highlights, width, columns, duration, pacing, textPace]);
  const revealed = lastCueAt(lines, time) + 1;
  return <AbsoluteFill style={{ overflow: "hidden", background: "radial-gradient(at 50% 75%, #142337, #050913 80%)",
    color: "#bbffdf", fontFamily: mono, fontSize }}>
    {lines.slice(revealed, revealed + 6).flatMap(({ text, startMs, marked }, index) => Array.from(text).map((character, col) => {
      const fall = Math.max(0, 1 - (startMs - time) * .003 - (col % 7) * .045);
      if (!fall || !character.trim()) return null;
      const color = marked ? "#ffe28c" : accents[(revealed + index + col * 3) % accents.length];
      return <span key={`${revealed + index}:${col}`} style={{ position: "absolute", left: `calc(10% + ${col * fontSize * .603}px)`,
        top: `${fall * 66}%`, color, opacity: fall * .85, textShadow: `0 -21px 12px ${color}, 0 0 8px ${color}` }}>{character}</span>;
    }))}
    <div style={{ position: "absolute", left: "10%", top: "66%", width: "80%", height: "31%", overflow: "hidden",
      borderTop: "1px solid #73e9c649", paddingTop: 10 }}>
      {lines.slice(Math.max(0, revealed - 8), revealed).map((line, index) =>
        <div key={index} style={{ whiteSpace: "pre", tabSize: 2, opacity: line.marked ? 1 : .45 + index * .065, minHeight: "1.2em" }}>
          {line.marked ? <MarkedStoryText text={line.text} offset={line.offset} spans={highlights} />
            : line.text.split(/(\s+)/u).map((token, at) => <span key={at} style={{ color: accents[(at + index) % accents.length] }}>{token}</span>)}
        </div>)}
    </div>
  </AbsoluteFill>;
}

export function HumanTyping({ message, keyCues, click, highlights }) {
  const { time, duration, width, fps, durationInFrames } = useClock();
  const cues = useMemo(() => {
    if (keyCues?.length) {
      const run = Math.max(1, keyCues.at(-1).startMs);
      const rate = Math.min(1, Math.max(1, duration - 320) / run);
      return keyCues.map((key) => ({ ...key, startMs: key.startMs * rate }));
    }
    const letters = Array.from(message);
    return letters.map((text, index) => ({ text, startMs: index * Math.min(85, Math.max(1, duration - 320) / letters.length) }));
  }, [message, keyCues, duration]);
  const position = lastCueAt(cues, time);
  const key = cues[position];
  const age = key ? time - key.startMs : 1000;
  const hue = (Math.max(0, position) * 37 + 158) % 360;
  const columns = width > 1200 ? 50 : 34;
  const revealed = cues.slice(0, position + 1).map(({ text }) => text).join("");
  const visible = Array.from(revealed).slice(-columns * 3).join("");
  return <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", gap: 46, perspective: 650,
    background: "radial-gradient(at 50% 45%, #202841, #070a13 76%)", padding: "8%" }}>
    <div style={{ boxSizing: "border-box", width: 166, height: 151, borderRadius: 24,
      color: "#f7faff", font: `bold 72px ${mono}`, display: "grid", placeItems: "center", background: `linear-gradient(150deg,hsl(${hue} 52% 31%),#111828 72%)`,
      border: `3px solid hsl(${hue} 95% 66%)`, boxShadow: `0 10px #080b15, 0 16px hsl(${hue} 90% 48%), 0 25px 55px hsl(${hue} 90% 42% / .66)`,
      transform: `rotateX(22deg) translateY(${interpolate(age, [0, 110], [12, 0], { extrapolateRight: "clamp" })}px)` }}>
      {key?.text === " " ? "␣" : key?.text === "\n" ? "↵" : key?.text}
    </div>
    <div style={{ width: "100%", minHeight: "3.5em", font: `42px ${mono}`, color: "#edf5ff", textAlign: "center",
      whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><MarkedStoryText text={visible} offset={revealed.length - visible.length} spans={highlights} /><span style={{ color: `hsl(${hue} 92% 70%)` }}>▏</span></div>
    {click && cues.map((cue, index) => {
      if (!cue.text.trim() || (cues[index + 1] && cues[index + 1].text.trim())) return null;
      const from = Math.round(cue.startMs * fps / 1000);
      if (from >= durationInFrames) return null;
      return <Sequence key={index} from={from} durationInFrames={Math.min(3, durationInFrames - from)}>
        <Audio src={staticFile(click)} volume={.36} />
      </Sequence>;
    })}
  </AbsoluteFill>;
}

export function LinuxTerminal({ message, highlights = [], title = "Terminal", pacing, textPace }) {
  const { time, duration, width } = useClock();
  const columns = width > 1200 ? 70 : 55;
  const lines = useMemo(() => pacing
    ? storyScrollTiming(message, highlights, "terminal-output", width, pacing, textPace, duration - 34).rows
    : timedCodeRows(message, highlights, columns, duration * .82),
  [message, highlights, width, columns, duration, pacing, textPace]);
  const count = lastCueAt(lines, time) + 1;
  return <AbsoluteFill style={{ background: "#080808", justifyContent: "center", alignItems: "center", padding: "8%" }}>
    <div style={{ width: "100%", height: "74%", border: "1px solid #444", display: "flex", flexDirection: "column",
      background: "#000", color: "#fff", fontFamily: mono, overflow: "hidden" }}>
      <div style={{ padding: "10px 18px", background: "#242424", borderBottom: "1px solid #3a3a3a", fontSize: 20 }}>{title}</div>
      <pre style={{ margin: 0, padding: 27, fontSize: width > 1200 ? 31 : 26, lineHeight: 1.45,
        whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{lines.slice(Math.max(0, count - 12), count).map(({ text, offset }) =>
          <React.Fragment key={offset}><MarkedStoryText text={text} offset={offset} spans={highlights} />{"\n"}</React.Fragment>)}
        <span style={{ opacity: Math.floor(time / 450) % 2 ? 0 : 1 }}>▉</span></pre>
    </div>
  </AbsoluteFill>;
}

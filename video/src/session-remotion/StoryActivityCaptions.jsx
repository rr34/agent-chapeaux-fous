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
  return { time: frame * 1000 / fps, duration: durationInFrames * 1000 / fps, frame, fps, width, durationInFrames };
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

function TypingKeycap({ value, age, hue, opacity = 1 }) {
  const travel = interpolate(age, [0, 32, 138], [13, 18, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const color = (lightness) => `hsl(${hue} 92% ${lightness}%)`;
  const legend = value === " " ? "␣" : value === "\n" ? "↵" : value;
  return <div style={{ width: 156, height: 128, perspective: 560, opacity }}>
    <div style={{ position: "relative", width: "100%", height: "100%", transformStyle: "preserve-3d",
      transform: "rotateX(43deg) rotateY(-24deg) rotateZ(7deg)" }}>
      <div style={{ position: "absolute", inset: -6, borderRadius: 23, background: "#10131e",
        boxShadow: `0 0 24px ${color(55)}, 0 14px 30px #060811b0`, transform: "translateZ(-22px)" }} />
      <div style={{ position: "absolute", inset: 0, transformStyle: "preserve-3d", transform: `translateZ(${-travel}px)` }}>
        <div style={{ position: "absolute", left: 0, top: 127, width: 156, height: 36, transformOrigin: "top",
          transform: "translateZ(24px) rotateX(-90deg)", borderRadius: "0 0 11px 11px",
          background: `linear-gradient(#2b354f 10%, #171d30 58%, ${color(60)} 75%, #111625 82%)` }} />
        <div style={{ position: "absolute", left: 155, top: 0, width: 36, height: 128, transformOrigin: "left",
          transform: "translateZ(24px) rotateY(90deg)", borderRadius: "0 10px 10px 0",
          background: `linear-gradient(90deg, #45516a, #20263a 58%, ${color(70)} 75%, #141829 82%)` }} />
        <div style={{ position: "absolute", inset: 0, padding: 10, borderRadius: 16, transform: "translateZ(24px)",
          background: `linear-gradient(135deg, ${color(86)}, #56617d 24%, #252e43 72%, ${color(65)})` }}>
          <div style={{ height: "100%", borderRadius: 11, display: "grid", placeItems: "center", color: "#f9fbff",
            font: `bold ${legend?.length > 2 ? 37 : 67}px ${mono}`, textShadow: `0 2px #111827, 0 0 14px ${color(57)}`,
            background: "linear-gradient(145deg,#172036,#343f57)", boxShadow: "inset 2px 3px 9px #0b101c, inset -1px -1px 2px #aab6cf88" }}>
            {legend}
          </div>
        </div>
      </div>
    </div>
  </div>;
}

export function TypingCaptionOverlay({ input }) {
  const { time, width } = useClock();
  const index = lastCueAt(input.typingCues, time);
  const cue = input.typingCues[index];
  if (!cue || (!cue.text && !cue.key)) return null;
  const age = time - cue.startMs;
  const hue = (index * 37 + 158) % 360;
  const visible = Array.from(cue.text).slice(width > 1200 ? -144 : -102).join("");
  return <AbsoluteFill style={{ alignItems: "center", justifyContent: "flex-end", gap: 24, padding: "0 7% 7%" }}>
    {cue.key && <TypingKeycap value={cue.key} age={age} hue={hue}
      opacity={interpolate(age, [300, 510], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })} />}
    <div style={{ width: "100%", minHeight: "3.6em", textAlign: "center", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
      font: `bold ${width > 1200 ? 42 : 36}px/1.2 ${mono}`, color: "#f7faff", textShadow: "0 2px 4px #111523, 0 0 10px #0a0e18" }}>
      {visible}<span style={{ color: `hsl(${hue} 92% 74%)` }}>▏</span>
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
  return <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", gap: 46,
    background: "radial-gradient(at 50% 45%, #202841, #070a13 76%)", padding: "8%" }}>
    <TypingKeycap value={key?.text} age={age} hue={hue} />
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

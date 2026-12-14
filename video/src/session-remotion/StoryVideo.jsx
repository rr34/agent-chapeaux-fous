import React from "react";
import { AbsoluteFill, Audio, Img, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

const palette = { ink: "#101722", teal: "#7bebc2", paper: "#ffffff" };
export const storyFrame = (ms, fps) => Math.round(ms * fps / 1000);

function Identity({ entry, size = 180 }) {
  return <div style={{ display: "grid", justifyItems: "center", gap: 18, textAlign: "center" }}>
    {entry.icon
      ? <Img src={staticFile(entry.icon)} style={{ width: size, height: size, objectFit: "contain" }} />
      : <div aria-hidden style={{ width: size, height: size, fontSize: size * .38, display: "grid",
        placeItems: "center", borderRadius: size * .22, background: "#21413e", color: palette.teal }}>
        {Array.from(entry.name)[0]?.toUpperCase()}
      </div>}
    <div style={{ fontSize: size * .21, fontWeight: 700 }}>{entry.name}</div>
  </div>;
}

function NarrationOne({ message, words, elapsedMs }) {
  if (!words?.timings.length) return <div style={messageStyle(message)}>{message}</div>;
  const phrases = [];
  let phrase = [];
  let count = 0;
  for (const [index, text] of words.pieces.entries()) {
    phrase.push({ index, text });
    if (text.trim()) count++;
    if (count >= 12 || (count >= 4 && /[.!?;:]$/u.test(text))) {
      phrases.push(phrase);
      phrase = [];
      count = 0;
    }
  }
  if (phrase.some(({ text }) => text.trim())) phrases.push(phrase);
  const active = words.timings.find(({ startMs, endMs }) => startMs <= elapsedMs && elapsedMs < endMs);
  const previous = words.timings.findLast(({ startMs }) => startMs <= elapsedMs);
  const piece = (active ?? previous)?.piece ?? 0;
  const displayed = phrases.find((candidate) => candidate.some(({ index }) => index === piece)) ?? phrases[0];
  return <div style={messageStyle(displayed.map(({ text }) => text).join(""))}>
    {displayed.map(({ index, text }) => <span key={index} style={{
      color: index === active?.piece ? palette.teal : palette.paper,
    }}>{text}</span>)}
  </div>;
}

const messageStyle = (message) => ({
  fontSize: message.length > 450 ? 28 : message.length > 220 ? 42 : message.length > 110 ? 54 : 69,
  fontWeight: 680, lineHeight: 1.13, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%",
});

function StoryScene({ scene, generatedVoice }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { caption, message, sender, receiver, channel, language, introduction, voice, words } = scene;
  return <AbsoluteFill style={{ background: "linear-gradient(145deg, #102b2d, #101722 64%, #201a35)", color: palette.paper,
    fontFamily: "sans-serif", justifyContent: "center", alignItems: "center", padding: "8%", textAlign: "center", gap: 40 }}>
    {voice && <Audio src={staticFile(voice)} />}
    {caption === "interaction" && <>
      <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 46 }}>
        <Identity entry={sender} />
        <span style={{ fontSize: 90, color: palette.teal }}>→</span>
        <Identity entry={receiver} />
      </div>
      <div style={{ display: "flex", justifyContent: "center", gap: 40 }}>
        <Identity entry={channel} size={85} />
        <Identity entry={language} size={85} />
      </div>
    </>}
    {introduction && caption !== "interaction" && <Identity entry={sender} size={235} />}
    {caption === "narration-1" ? <NarrationOne message={message} words={words} elapsedMs={frame * 1000 / fps} />
      : <div style={messageStyle(message)}>{message}</div>}
    {generatedVoice && caption === "credits" && <div style={{ fontSize: 25 }}>Includes AI-generated narration</div>}
    {voice && <div style={{ position: "absolute", right: "5%", bottom: "5%", fontSize: 20 }}>AI-generated narration</div>}
  </AbsoluteFill>;
}

export function StoryVideo({ input, fps }) {
  const generatedVoice = input.scenes.some(({ voice }) => voice);
  return <AbsoluteFill style={{ background: palette.ink }}>
    {input.music && <Audio src={staticFile(input.music)} volume={generatedVoice ? .22 : .85} />}
    {input.scenes.map((scene, index) => {
      const from = storyFrame(scene.startMs, fps);
      const durationInFrames = storyFrame(scene.endMs, fps) - from;
      return <Sequence key={index} from={from} durationInFrames={durationInFrames}>
        <StoryScene scene={scene} generatedVoice={generatedVoice} />
      </Sequence>;
    })}
  </AbsoluteFill>;
}

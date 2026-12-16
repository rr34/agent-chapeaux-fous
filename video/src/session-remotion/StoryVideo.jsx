import React from "react";
import { AbsoluteFill, Audio, Img, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { GuitarStringCaptionV2 } from "./GuitarStringCaption.jsx";
import { CodeRain, HumanTyping, LinuxTerminal, MarkedStoryText } from "./StoryActivityCaptions.jsx";
import { messageStyle, StoryNarration } from "./NarrationCaption.jsx";

const palette = { ink: "#101722", teal: "#7bebc2", paper: "#ffffff" };
export const storyFrame = (ms, fps) => Math.round(ms * fps / 1000);

function Identity({ entry, size = 180 }) {
  return <div style={{ display: "grid", justifyItems: "center", gap: 18, textAlign: "center", minWidth: 0 }}>
    {entry.icon
      ? <Img src={staticFile(entry.icon)} style={{ width: size, height: size, objectFit: "contain" }} />
      : <div aria-hidden style={{ width: size, height: size, fontSize: size * .38, display: "grid",
        placeItems: "center", borderRadius: size * .22, background: "#21413e", color: palette.teal }}>
        {Array.from(entry.name)[0]?.toUpperCase()}
      </div>}
    <div style={{ fontSize: size * .21, fontWeight: 700, overflowWrap: "anywhere" }}>{entry.name}</div>
  </div>;
}

function InteractionCard({ scene }) {
  const { sender, receiver, channel, language } = scene;
  return <AbsoluteFill style={{ background: "linear-gradient(142deg, #102a2c, #141722 65%, #231b36)", color: palette.paper,
    fontFamily: "sans-serif", alignItems: "center", justifyContent: "center", gap: 56, padding: "8%" }}>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 55 }}>
      <Identity entry={sender} size={195} />
      <span style={{ fontSize: 86, color: palette.teal }}>→</span>
      <Identity entry={receiver} size={195} />
    </div>
    <div style={{ display: "flex", justifyContent: "center", gap: 55 }}>
      <Identity entry={language} size={100} />
      <Identity entry={channel} size={100} />
    </div>
  </AbsoluteFill>;
}

function StoryScene({ scene, generatedVoice, highlightColor, keyboardClick, pacing }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { caption, message, sender, receiver, channel, language, introduction, voice, voiceClips, words, highlights, senderLabel } = scene;
  const activity = {
    "code-rain": <CodeRain message={message} highlights={highlights} pacing={pacing} textPace={scene.textPace} />,
    "rgb-typing": <HumanTyping message={message} keyCues={scene.keyCues} click={keyboardClick} highlights={highlights} />,
    "terminal-output": <LinuxTerminal message={message} highlights={highlights} title={senderLabel} pacing={pacing} textPace={scene.textPace} />,
    "guitar-string-v2": scene.speech?.length
      ? <GuitarStringCaptionV2 input={{ captions: scene.speech, guitarString: { fontSizePercent: 100, spacing: voiceClips ? "time" : "fixed" } }} />
      : <div style={messageStyle(message)}><MarkedStoryText text={message} spans={highlights} /></div>,
  };
  return <AbsoluteFill style={{ background: "linear-gradient(145deg, #102b2d, #101722 64%, #201a35)", color: palette.paper,
    fontFamily: "sans-serif", justifyContent: "center", alignItems: "center", padding: "8%", textAlign: "center", gap: 40 }}>
    {voice && <Audio src={staticFile(voice)} />}
    {voiceClips?.map((clip) => <Sequence key={clip.file} from={storyFrame(clip.atMs, fps)}
      durationInFrames={Math.max(1, storyFrame(clip.durationMs, fps))}><Audio src={staticFile(clip.file)} /></Sequence>)}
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
    {["narration-1", "narration-2"].includes(caption) ? <StoryNarration message={message} words={words} elapsedMs={frame * 1000 / fps}
      dimensional={caption === "narration-2"} highlightColor={highlightColor} highlights={highlights} />
      : activity[caption] ?? <div style={messageStyle(message)}><MarkedStoryText text={message} spans={highlights} /></div>}
    {senderLabel && !introduction && caption !== "terminal-output" && caption !== "interaction" &&
      <div style={{ position: "absolute", top: "4%", left: "8%", right: "8%", fontSize: 28, fontWeight: 700,
        color: palette.teal, overflowWrap: "anywhere" }}>{senderLabel}</div>}
    {generatedVoice && caption === "credits" && <div style={{ fontSize: 25 }}>Includes AI-generated narration</div>}
    {voice && scene.voiceGenerated !== false && <div style={{ position: "absolute", right: "5%", bottom: "5%", fontSize: 20 }}>AI-generated narration</div>}
  </AbsoluteFill>;
}

export function StoryVideo({ input, fps }) {
  const generatedVoice = input.scenes.some((scene) => scene.voice && scene.voiceGenerated !== false);
  return <AbsoluteFill style={{ background: palette.ink }}>
    {input.music && <Audio src={staticFile(input.music)} volume={input.scenes.some(({ voice, voiceClips }) => voice || voiceClips?.length) ? .22 : .85} />}
    {input.scenes.map((scene, index) => {
      const from = storyFrame(scene.startMs, fps);
      const durationInFrames = storyFrame(scene.endMs, fps) - from;
      const cardFrames = Math.min(durationInFrames - 1, storyFrame(scene.cardMs ?? 0, fps));
      return <Sequence key={index} from={from} durationInFrames={durationInFrames}>
        {cardFrames > 0 && <Sequence durationInFrames={cardFrames}><InteractionCard scene={scene} /></Sequence>}
        <Sequence from={cardFrames} durationInFrames={durationInFrames - cardFrames}>
          <StoryScene scene={scene} generatedVoice={generatedVoice} highlightColor={input.highlightColor}
            keyboardClick={input.keyboardClick} pacing={input.pacing} />
        </Sequence>
      </Sequence>;
    })}
  </AbsoluteFill>;
}

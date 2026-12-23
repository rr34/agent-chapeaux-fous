import React, { useLayoutEffect, useMemo, useRef } from "react";
import { AbsoluteFill, Audio, Img, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { isScrollingCreditsCaption } from "./credits-scroll.mjs";
import { CreditsScrolling } from "./CreditsScrolling.jsx";
import { GuitarStringCaptionV2 } from "./GuitarStringCaption.jsx";
import { CodeRain, HumanTyping, LinuxTerminal, MarkedStoryText } from "./StoryActivityCaptions.jsx";
import { messageStyle, StoryNarration } from "./NarrationCaption.jsx";
import { isTimedGuitarCaption, storyAgentRevealMs } from "./story-caption-spec.mjs";
import { mentionCaption, mentionPopupOpacity } from "./story-mentions.mjs";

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

function AgentResponse({ message, highlights, elapsedMs, sender }) {
  const tokens = useMemo(() => message.match(/\s*\S+\s*/gu) ?? [], [message]);
  const revealMs = storyAgentRevealMs(message);
  const count = Math.min(tokens.length, Math.floor(tokens.length * elapsedMs / revealMs) + 1);
  const text = tokens.slice(0, count).join("");
  const revealing = elapsedMs < revealMs;
  const viewport = useRef(null);
  const firstHighlight = useRef(null);
  const start = highlights[0]?.start;
  useLayoutEffect(() => {
    const panel = viewport.current;
    if (panel) panel.scrollTop = revealing || !firstHighlight.current ? panel.scrollHeight
      : Math.max(0, firstHighlight.current.offsetTop - 45);
  }, [text, revealing, start]);
  return <div style={{ position: "absolute", inset: "10% 8% auto", maxHeight: "80%", boxSizing: "border-box",
    border: "1px solid #455568", borderRadius: 22,
    background: "#0b1423", textAlign: "left", padding: "28px 38px", display: "flex", flexDirection: "column" }}>
    <strong style={{ fontSize: 25, color: palette.teal, marginBottom: 20 }}>{sender}</strong>
    <div ref={viewport} style={{ ...messageStyle(message), position: "relative", overflow: "hidden", minHeight: 0,
      fontSize: 36, fontWeight: 500, lineHeight: 1.4, color: "#eef4fa" }}>
      {start != null && start < text.length ? <>
        <MarkedStoryText text={text.slice(0, start)} spans={highlights} />
        <span ref={firstHighlight}><MarkedStoryText text={text.slice(start)} offset={start} spans={highlights} /></span>
      </> : <MarkedStoryText text={text} spans={highlights} />}
      {revealing && <span style={{ color: palette.teal }}> ▍</span>}
    </div>
  </div>;
}

function FlyingChat({ message, name, highlights, lane = 2 }) {
  const frame = useCurrentFrame();
  const { durationInFrames, width } = useVideoConfig();
  const fraction = Math.min(1, frame / Math.max(1, durationInFrames - 1));
  return <div style={{ position: "absolute", pointerEvents: "none", left: width, top: `${8 + lane * 9}%`,
    transform: `translateX(calc(${-width * fraction}px - ${100 * fraction}%))`,
    width: "max-content", maxWidth: "82%", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
    fontFamily: "sans-serif", fontSize: width > 1200 ? 33 : 28, fontWeight: 750, lineHeight: 1.2, color: "#fff",
    padding: "9px 16px", borderRadius: 12, background: "#0b1223bb", textShadow: "0 2px 3px #000" }}>
    {name && <span style={{ color: "#82e6ff", marginRight: 14 }}>{name}</span>}
    <MarkedStoryText text={message} spans={highlights} />
  </div>;
}

function StoryScene({ scene, generatedVoice, highlightColor, keyboardClick, pacing }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { caption, message, sender, receiver, channel, language, introduction, voice, voiceClips, words, highlights, senderLabel } = scene;
  const scrollingCredits = isScrollingCreditsCaption(caption);
  const elapsedMs = frame * 1000 / fps;
  const activeMentions = (scene.mentions ?? []).map((mention) => ({
    ...mention, opacity: mentionPopupOpacity(elapsedMs - mention.atMs),
  })).filter(({ opacity }) => opacity > 0);
  const activity = {
    "agent-stream": <AgentResponse message={message} highlights={highlights} elapsedMs={frame * 1000 / fps} sender={sender.name} />,
    "livestream-chat": <FlyingChat message={message} highlights={highlights} name={sender.name} />,
    "code-rain": <CodeRain message={message} highlights={highlights} pacing={pacing} textPace={scene.textPace} />,
    "rgb-typing": <HumanTyping message={message} keyCues={scene.keyCues} click={keyboardClick} highlights={highlights} />,
    "terminal-output": <LinuxTerminal message={message} highlights={highlights} title={senderLabel} pacing={pacing} textPace={scene.textPace} />,
  };
  if (scrollingCredits) activity[caption] = <CreditsScrolling text={message} stacked={caption === "credits-scrolling-portrait"} />;
  if (isTimedGuitarCaption(caption) && scene.speech?.length) {
    activity[caption] = <GuitarStringCaptionV2 rgbPop={caption === "rgb-pop"}
      input={{ captions: scene.speech, guitarString: { fontSizePercent: 100, spacing: voiceClips ? "time" : "fixed" } }} />;
  }
  return <AbsoluteFill style={{ background: scrollingCredits ? "#000" : "linear-gradient(145deg, #102b2d, #101722 64%, #201a35)", color: palette.paper,
    fontFamily: "sans-serif", justifyContent: "center", alignItems: "center", padding: "8%", textAlign: "center", gap: 40 }}>
    {voice && <Sequence from={storyFrame(scene.voiceStartMs ?? 0, fps)}><Audio src={staticFile(voice)} /></Sequence>}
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
    {["narration-1", "narration-2", mentionCaption].includes(caption) ? <StoryNarration message={message} words={words} elapsedMs={elapsedMs}
      dimensional={caption !== "narration-1"} highlightColor={highlightColor} highlights={highlights} mentions={activeMentions} />
      : activity[caption] ?? <div style={messageStyle(message)}><MarkedStoryText text={message} spans={highlights} /></div>}
    {activeMentions.length > 0 && <div style={{ position: "absolute", inset: "auto 8% 6%", display: "flex",
      justifyContent: "center", flexWrap: "wrap", gap: 16, pointerEvents: "none" }}>
      {activeMentions.map((mention) => <div key={mention.start} style={{ opacity: mention.opacity, minWidth: 116, maxWidth: 220,
        boxSizing: "border-box", padding: "14px 18px", borderRadius: 20, border: "1px solid #94e9d554",
        background: "#101f2bf5", boxShadow: "0 8px 26px #060f1799" }}>
        <Identity entry={mention} size={76} />
      </div>)}
    </div>}
    {senderLabel && !introduction && !scrollingCredits && !["terminal-output", "livestream-chat", "agent-stream", "interaction"].includes(caption) &&
      <div style={{ position: "absolute", top: "4%", left: "8%", right: "8%", fontSize: 28, fontWeight: 700,
        color: palette.teal, overflowWrap: "anywhere" }}>{senderLabel}</div>}
    {generatedVoice && (caption === "credits" || scrollingCredits) && <div style={scrollingCredits
      ? { position: "absolute", bottom: "4%", fontSize: 25, background: "#000" } : { fontSize: 25 }}>Includes AI-generated narration</div>}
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
    {input.overlays?.map((entry, index) => {
      const from = storyFrame(entry.startMs, fps);
      return <Sequence key={index} from={from} durationInFrames={Math.max(1, storyFrame(entry.endMs, fps) - from)}>
        <FlyingChat {...entry} lane={entry.lane ?? index % 6} />
      </Sequence>;
    })}
  </AbsoluteFill>;
}

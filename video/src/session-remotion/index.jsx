import { clockSocialFrame } from "./clock-social.mjs";
import { ClockScene, ClockSky } from "./ClockScene.jsx";
import { clockEditSkyTime, clockOutputSize, clockSceneTiming, clockVideo } from "./clock-scene.mjs";
import React, { useMemo } from "react";
import {
  AbsoluteFill, Audio, Composition, Freeze, Img, OffthreadVideo, Sequence, Still,
  interpolate, registerRoot, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from "remotion";
import { lastCueAt, sessionDimensions, sessionFrames } from "../session-timeline.mjs";
import { CreditsScrolling } from "./CreditsScrolling.jsx";
import { NarrationCaption } from "./NarrationCaption.jsx";
import { StoryVideo, storyFrame } from "./StoryVideo.jsx";
import { TypingCaptionOverlay } from "./StoryActivityCaptions.jsx";
import { SpeechWords } from "./SpeechWords.jsx";
import { GuitarStringCaption, GuitarStringCaptionV2, GuitarStringCaptionV3 } from "./GuitarStringCaption.jsx";
import { guitarStringV3Caption } from "./story-caption-spec.mjs";
import { mentionCaption } from "./story-mentions.mjs";

const coverFrames = (input, fps) => input.includeCoverFrame ? Math.round(fps / 2) : 0;
const defaultProps = { fps: 30, input: {
  title: "Coding session", opening: "Coding session", hook: "Coding session",
  credits: "Thanks for watching", startMs: 0, endMs: 1000, openingMs: 0,
  creditsMs: 0, coverMs: 0, captions: [], keys: [], replies: [], voice: [],
} };
const colors = ["#7bebc2", "#65caff", "#c996ff", "#ffc974"];
const type = { fontFamily: "sans-serif", color: "#f5f5f1" };

function Footage({ input, start, muted = false, fit = "contain" }) {
  return <OffthreadVideo src={staticFile(input.source)} trimBefore={start} muted={muted}
    style={{ width: "100%", height: "100%", objectFit: fit }} />;
}

function TitleCard({ label, title, children }) {
  return <AbsoluteFill style={{ ...type, background: "linear-gradient(145deg, #102e2e, #171329)",
    justifyContent: "flex-end", padding: "8%", gap: 28 }}>
    {children}
    <div style={{ position: "relative", color: colors[0], fontSize: 26, fontWeight: 800 }}>{label}</div>
    <div style={{ position: "relative", fontSize: title.length > 300 ? 38 : title.length > 120 ? 55 : 81,
      lineHeight: 1.04, fontWeight: 800,
      overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{title}</div>
  </AbsoluteFill>;
}

function Cover({ input, fps }) {
  return <TitleCard label="Vibe coding" title={input.hook}>
    <AbsoluteFill>
      {input.coverImage ? <Img src={staticFile(input.coverImage)}
        style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <Freeze frame={0}>
        <Footage input={input} start={Math.floor(input.coverMs * fps / 1000)} muted fit="cover" />
      </Freeze>}
    </AbsoluteFill>
    <AbsoluteFill style={{ background: "linear-gradient(transparent 18%, #111521 92%)" }} />
  </TitleCard>;
}

function textAt(cues, time) {
  const cue = cues[lastCueAt(cues, time)];
  return cue?.endMs > time ? cue : null;
}

function SessionBody({ input, frames }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const time = (frames.start + frame) * 1000 / fps;
  const caption = textAt(input.captions, time);
  const replyTracks = useMemo(() => Map.groupBy(input.replies, (cue) => cue.speaker), [input.replies]);
  const replies = Array.from(replyTracks.values(), (track) => textAt(track, time)).filter(Boolean);
  const lastKey = lastCueAt(input.keys, time);
  const keys = input.keys.slice(Math.max(0, lastKey - 9), lastKey + 1)
    .filter((key) => time - key.startMs < 1000);
  const bend = (caption ? 8 : 2) * Math.sin(frame * .56);
  return <AbsoluteFill style={{ ...type, background: "#10121d", padding: "4%", gap: 20,
    display: "grid", gridTemplateRows: "auto minmax(0, 1fr) auto" }}>
    <div style={{ fontSize: 29, fontWeight: 700, overflow: "hidden", whiteSpace: "nowrap",
      textOverflow: "ellipsis" }}>{input.title}</div>
    <div style={{ position: "relative", background: "#080a10", borderRadius: 22, overflow: "hidden" }}>
      <Footage input={input} start={frames.start} />
    </div>
    <div style={{ minHeight: 230, display: "grid", alignContent: "start", gap: 12 }}>
      <svg width="100%" height="38" viewBox="0 0 1000 38" preserveAspectRatio="none">
        <path d={`M 0 19 Q 250 ${19 + bend} 500 19 T 1000 19`} stroke={colors[0]} strokeWidth="3" fill="none" />
        <circle cx={1000 * time / input.endMs} cy="19" r="6" fill={colors[0]} />
      </svg>
      <div style={{ display: "flex", gap: 8, minHeight: 32 }}>
        {keys.map((key, i) => <span key={i} style={{ padding: "5px 11px", fontSize: 18,
          borderRadius: 6, background: colors[i % colors.length], color: "#10121d",
          opacity: interpolate(time - key.startMs, [0, 1000], [1, 0]) }}>{key.key}</span>)}
      </div>
      {caption && <div style={{ fontSize: 32, overflowWrap: "anywhere" }}>{caption.text}</div>}
      {replies.map((reply, i) => <div key={i} style={{ color: colors[(i + 1) % colors.length],
        fontSize: 25, overflowWrap: "anywhere" }}>
        <strong>{reply.speaker || "Codex"}</strong> {reply.text}
      </div>)}
      {input.voice.length > 0 && !frames.credits && <div style={{ fontSize: 18 }}>Includes AI-generated voices</div>}
    </div>
    {input.voice.map((cue, i) => {
      const start = Math.round(cue.startMs * fps / 1000) - frames.start;
      const end = Math.round(cue.endMs * fps / 1000) - frames.start;
      const from = Math.max(0, start);
      const durationInFrames = Math.min(frames.body, end) - from;
      return durationInFrames > 0 && <Sequence key={i} from={from} durationInFrames={durationInFrames}>
        <Audio src={staticFile(cue.file)} trimBefore={Math.max(0, -start)} />
      </Sequence>;
    })}
  </AbsoluteFill>;
}

function AnimatedCaption({ input, start, width, height, decorations }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const time = (start + frame) * 1000 / fps;
  const wordIndex = lastCueAt(input.captions, time + 0.01);
  const cue = input.captions[wordIndex];
  const word = cue && time < cue.endMs + 130 ? cue.text : "";
  const [energy, brightness, pitch, onset] = input.audioFeatures?.[frame] ?? [input.audioLevels?.[frame] ?? 0, 0, 0, 0];
  return <SpeechWords width={width} height={height} renderScale={input.renderScale} decorations={decorations}
    word={word} wordIndex={wordIndex} ageMs={cue ? time - cue.startMs : 0}
    energy={energy} brightness={brightness} pitch={pitch} onset={onset} frame={frame} />;
}

function SpeechShort({ input, frames }) {
  const { width, height } = useVideoConfig();
  const landscape = width > height;
  return <AbsoluteFill style={{ display: "grid", padding: 36, gap: 18,
    background: "radial-gradient(ellipse at 50% 75%, #153747, #100f1b 72%)",
    ...(landscape ? { gridTemplateColumns: "minmax(0, 1fr) minmax(0, .9fr)" }
      : { gridTemplateRows: "minmax(0, 1fr) 470px" }) }}>
    <div style={{ overflow: "hidden", background: "#080a10", borderRadius: 22 }}>
      <Footage input={input} start={frames.start} />
    </div>
    <div style={{ placeSelf: "center stretch", height: landscape ? 470 : "100%" }}>
      <AnimatedCaption input={input} start={frames.start} decorations
        width={landscape ? Math.floor((width - 90) * 0.9 / 1.9) : width - 72} height={470} />
    </div>
  </AbsoluteFill>;
}

function CartoonishCaption({ input }) {
  const { width, height } = useVideoConfig();
  const captionHeight = Math.min(470, Math.floor(height / 3));
  return <AbsoluteFill style={{ justifyContent: "flex-end", padding: 36 }}>
    <div style={{ height: captionHeight }}>
      <AnimatedCaption input={input} start={0} width={width - 72} height={captionHeight} decorations={false} />
    </div>
  </AbsoluteFill>;
}

const captionStyles = {
  cartoonish: CartoonishCaption,
  "guitar-string": GuitarStringCaption,
  "guitar-string-v2": GuitarStringCaptionV2,
  [guitarStringV3Caption]: GuitarStringCaptionV3,
  "rgb-pop": ({ input }) => <GuitarStringCaptionV2 input={input} rgbPop />,
  "rgb-typing": TypingCaptionOverlay,
  "credits-scrolling": ({ input }) => <CreditsScrolling text={input.creditsText} />,
  "credits-scrolling-portrait": ({ input }) => <CreditsScrolling text={input.creditsText} stacked />,
  "narration-1": NarrationCaption,
  "narration-2": NarrationCaption,
  [mentionCaption]: NarrationCaption,
};
function CaptionOverlay({ input }) {
  const Caption = captionStyles[input.captionStyle];
  return <Caption input={input} />;
}

function SessionVideo({ input, fps }) {
  const frames = sessionFrames(input, fps);
  const cover = coverFrames(input, fps);
  return <>
    {cover > 0 && <Sequence durationInFrames={cover}>
      <Cover input={input} fps={fps} />
    </Sequence>}
    {frames.opening > 0 && <Sequence from={cover} durationInFrames={frames.opening}>
      <TitleCard label="Vibe coding" title={input.opening} />
    </Sequence>}
    <Sequence from={cover + frames.opening} durationInFrames={frames.body}>
      {input.style === "speech-3d" ? <SpeechShort input={input} frames={frames} /> : <SessionBody input={input} frames={frames} />}
    </Sequence>
    {frames.credits > 0 && <Sequence from={cover + frames.opening + frames.body} durationInFrames={frames.credits}>
      <TitleCard label="Credits" title={input.voice.length
        ? `${input.credits}\n\nCodex voices are AI-generated` : input.credits} />
    </Sequence>}
  </>;
}

function ClockVideo({ input }) {
  const frame = useCurrentFrame();
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = React.useState(() => input.source && !input.edit.fullFrame ? delayRender("Loading the exported clock font") : null);
  const ready = React.useCallback(() => { if (handle != null) continueRender(handle); }, [handle, continueRender]);
  if (!input.source) return null;
  return <ClockScene source={input.source} edit={input.edit} frame={frame} Image={Img}
    photoUrl={staticFile("clock.png")} photoSize={input.photoSize} onReady={ready} onError={cancelRender} />;
}

function ClockSkyVideo({ input, layer }) {
  const frame = useCurrentFrame();
  if (!input.source) return null;
  const { scene } = input.source;
  const { skyFrames } = clockSceneTiming(scene, input.edit);
  const social = !input.edit.fullFrame && input.edit.social;
  const pulse = social && layer === "sky" ? clockSocialFrame(social, frame).pulse : 0;
  return <ClockSky scene={scene} time={clockEditSkyTime(scene, input.edit, skyFrames, frame)} crop={input.edit.crop}
    pulse={pulse} pulseColor={social?.pulseColor}
    photoSize={input.edit.fullFrame ? input.photoSize : undefined} legacyFullFrame={input.edit.legacyFullFrame} layer={layer} />;
}

function Root() {
  return <>
    <Composition id="clock-scene" component={ClockVideo} width={clockVideo.width} height={clockVideo.height}
      fps={clockVideo.fps} durationInFrames={30} defaultProps={{ input: {} }}
      calculateMetadata={({ props: { input } }) => ({
        ...(input.source && clockOutputSize(input.photoSize, input.edit.fullFrame)),
        durationInFrames: input.source ? clockSceneTiming(input.source.scene, input.edit).totalFrames : 30,
      })} />
    {["sky", "overlay"].map((layer) => <Composition key={layer} id={`clock-${layer}`} component={ClockSkyVideo}
      width={clockVideo.width} height={clockVideo.height} fps={clockVideo.fps} durationInFrames={30}
      defaultProps={{ input: {}, layer }} calculateMetadata={({ props: { input } }) => ({
        ...(input.source && clockOutputSize(input.photoSize, input.edit.fullFrame)),
        durationInFrames: input.source ? clockSceneTiming(input.source.scene, input.edit).skyFrames : 30,
      })} />)}
    <Composition id="director-story" component={StoryVideo} width={1620} height={1080} fps={30} durationInFrames={30}
      defaultProps={{ fps: 30, input: { orientation: "landscape", durationMs: 1000, scenes: [] } }}
      calculateMetadata={({ props: { input, fps } }) => ({
        ...sessionDimensions(input.orientation), fps, durationInFrames: storyFrame(input.durationMs, fps),
      })} />
    <Still id="session-cover" component={Cover} width={1080} height={1620}
      defaultProps={defaultProps} calculateMetadata={({ props }) => sessionDimensions(props.input.orientation)} />
    <Composition id="session-captions" component={CaptionOverlay} width={1080} height={1620}
      fps={30} durationInFrames={30} defaultProps={{ ...defaultProps, input: { ...defaultProps.input, captionStyle: "cartoonish" } }}
      calculateMetadata={({ props: { input, fps } }) => ({
        ...sessionDimensions(input.orientation), fps, durationInFrames: sessionFrames(input, fps).body,
      })} />
    <Composition id="session-video" component={SessionVideo} width={1080} height={1620}
      fps={30} durationInFrames={30} defaultProps={defaultProps} calculateMetadata={({ props }) => {
        const { input, fps } = props;
        const { opening, body, credits } = sessionFrames(input, fps);
        return { ...sessionDimensions(input.orientation), fps, durationInFrames: coverFrames(input, fps) + opening + body + credits };
      }} />
  </>;
}

registerRoot(Root);

import { isScrollingCreditsCaption } from "./credits-scroll.mjs";
import { storyCodeRows } from "./story-emphasis.mjs";
import { mentionCaption } from "./story-mentions.mjs";

export const guitarStringV3Caption = "guitar-string-v3";

export const storyCaptionStyles = {
  interaction: "Interaction",
  message: "Message",
  opening: "Opening",
  credits: "Credits",
  "credits-scrolling": "Credits Scrolling Landscape",
  "credits-scrolling-portrait": "Credits Scrolling Portrait",
  "narration-1": "Narration 1",
  "narration-2": "Narration 2",
  [mentionCaption]: "Narration 3 · Character Mentions",
  "agent-stream": "Agent Response",
  "livestream-chat": "Livestream Chat",
  "guitar-string-v2": "Spinning Guitar String of Communication v2",
  [guitarStringV3Caption]: "Spinning Guitar String of Communication v3",
  "rgb-pop": "RGB Pop",
  "code-rain": "Code Rain",
  "rgb-typing": "Human Typing · RGB",
  "terminal-output": "Linux Terminal",
};
export const exportCaptionStyles = {
  cartoonish: "Cartoonish First Pass",
  "narration-1": storyCaptionStyles["narration-1"],
  "narration-2": storyCaptionStyles["narration-2"],
  [mentionCaption]: storyCaptionStyles[mentionCaption],
  "guitar-string": "Spinning Guitar String of Communication v1",
  "guitar-string-v2": storyCaptionStyles["guitar-string-v2"],
  [guitarStringV3Caption]: storyCaptionStyles[guitarStringV3Caption],
  "rgb-pop": storyCaptionStyles["rgb-pop"],
  "rgb-typing": storyCaptionStyles["rgb-typing"],
  "credits-scrolling": storyCaptionStyles["credits-scrolling"],
  "credits-scrolling-portrait": storyCaptionStyles["credits-scrolling-portrait"],
};

export function isTimedGuitarCaption(caption) {
  return supportsGuitarStringSettings(caption) || caption === "rgb-pop";
}

export function supportsGuitarStringSettings(caption) {
  return caption === "guitar-string-v2" || caption === guitarStringV3Caption;
}

export function isRecordedSpeechCaption(caption) {
  return caption === mentionCaption || isTimedGuitarCaption(caption);
}

export const storyCardMs = 800;
export const defaultStoryPacing = { minimumCutMs: 1000, fastCps: 180, slowCps: 28, readingWpm: 200 };

export function storyOverlayChannel({ C, X, caption, senderLabel }) {
  if (caption === "livestream-chat") return C;
  if (caption && caption !== "message") return null;

  // Older chronology exports used generic Message captions for audience chat.
  if (!caption && C === "livestream_chat") return C;
  if (C !== "livestream_chat" && (X === "livestream_chatters" || (C === "chat" && senderLabel?.startsWith("@")))) {
    return "livestream_chat";
  }
  return null;
}

export function storyAgentRevealMs(message) {
  return Math.max(350, Math.ceil((message.match(/\S+/gu)?.length ?? 0) * 1000 / 32));
}

export function storySpokenHighlights(message, highlights) {
  return highlights.map(({ start, end }) => message.slice(start, end).trim()).filter(Boolean).join(" ");
}

export function isScrollingStoryCaption(caption) {
  return caption === "code-rain" || caption === "terminal-output";
}

export function storyScrollTiming(message, highlights, caption, width, pacing, textPace, durationMs = 0) {
  const wide = width > 1200;
  const columns = caption === "terminal-output" ? (wide ? 70 : 55) : Math.floor(width * .8 / ((wide ? 27 : 23) * .62));
  const rows = storyCodeRows(message, highlights, columns);
  const holds = rows.map(({ text, marked }) => Math.max(1000 / 30,
    Array.from(text).length * 1000 / (marked || textPace === "slow" ? pacing.slowCps : pacing.fastCps)));
  const total = holds.reduce((sum, hold) => sum + hold, 0);
  const scale = Math.max(1, durationMs / total);
  let startMs = 0;
  return {
    minimumMs: Math.ceil(total) + 34,
    rows: rows.map((row, index) => {
      const timed = { ...row, startMs };
      startMs += holds[index] * scale;
      return timed;
    }),
  };
}

export function hasInteractionCard(alternating, caption) {
  return alternating && !isScrollingCreditsCaption(caption) && !["opening", "credits", "interaction", "livestream-chat"].includes(caption);
}

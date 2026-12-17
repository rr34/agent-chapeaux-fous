import { storyCodeRows } from "./story-emphasis.mjs";

export const storyCaptionStyles = {
  interaction: "Interaction",
  message: "Message",
  opening: "Opening",
  credits: "Credits",
  "narration-1": "Narration 1",
  "narration-2": "Narration 2",
  "agent-stream": "Agent Response",
  "livestream-chat": "Livestream Chat",
  "guitar-string-v2": "Spinning Guitar String of Communication v2",
  "code-rain": "Code Rain",
  "rgb-typing": "Human Typing · RGB",
  "terminal-output": "Linux Terminal",
};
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
  return alternating && !["opening", "credits", "interaction", "livestream-chat"].includes(caption);
}

export const storyCaptionStyles = {
  interaction: "Interaction",
  message: "Message",
  opening: "Opening",
  credits: "Credits",
  "narration-1": "Narration 1",
  "narration-2": "Narration 2",
  "guitar-string-v2": "Spinning Guitar String of Communication v2",
  "code-rain": "Code Rain",
  "rgb-typing": "Human Typing · RGB",
  "terminal-output": "Linux Terminal",
};
export const plannedStoryCaption = { id: "livestream-chat", label: "Livestream Chat · Planned" };
export const storyCardMs = 800;

export function hasInteractionCard(alternating, caption) {
  return alternating && !["opening", "credits", "interaction"].includes(caption);
}

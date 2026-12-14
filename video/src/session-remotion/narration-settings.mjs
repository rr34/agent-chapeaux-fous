export const defaultNarrationHighlight = "#ffbf57";

export function normalizeNarrationHighlight(color = defaultNarrationHighlight) {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/iu.test(color)) {
    throw new Error("Choose a highlight color in #RRGGBB format.");
  }
  return color.toLowerCase();
}

export function captionOverlayScale(style) {
  return style === "narration-2" ? 2 : 1;
}

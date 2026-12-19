export function isScrollingCreditsCaption(caption) {
  return caption === "credits-scrolling" || caption === "credits-scrolling-portrait";
}

export function creditsRows(text) {
  return text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf(":");
    if (separator < 0) return { left: "", right: line };
    return { left: line.slice(0, separator).trim(), right: line.slice(separator + 1).trim() };
  }).filter(({ left, right }) => left || right);
}

export function normalizeCreditsText(text) {
  if (typeof text !== "string" || text.length > 6000 || !creditsRows(text).length) {
    throw new Error("Enter credits text up to 6,000 characters.");
  }
  return text.replace(/\r\n/gu, "\n").trim();
}

export function creditsDurationMs(text, caption) {
  const rows = creditsRows(text);
  if (caption === "credits-scrolling-portrait") {
    const lines = rows.reduce((count, { left, right }) =>
      count + Math.ceil(left.length / 34) + Math.ceil(right.length / 28), 0);
    return Math.min(480_000, Math.max(11000, 5500 + 1250 * lines));
  }
  const lines = rows.reduce((count, { left, right }) =>
    count + Math.max(1, Math.ceil(left.length / 19), Math.ceil(right.length / 19)), 0);
  return Math.min(480_000, Math.max(11000, 5500 + 1600 * lines));
}

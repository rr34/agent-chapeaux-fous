import React from "react";
import { Img, staticFile } from "remotion";
import { mentionPopupOpacity } from "./story-mentions.mjs";

export function Identity({ entry, size = 180 }) {
  return <div style={{ display: "grid", justifyItems: "center", gap: 18, textAlign: "center", minWidth: 0 }}>
    {entry.icon
      ? <Img src={staticFile(entry.icon)} style={{ width: size, height: size, objectFit: "contain" }} />
      : <div aria-hidden style={{ width: size, height: size, fontSize: size * .38, display: "grid",
        placeItems: "center", borderRadius: size * .22, background: "#21413e", color: "#7bebc2" }}>
        {Array.from(entry.name)[0]?.toUpperCase()}
      </div>}
    <div style={{ fontSize: size * .21, fontWeight: 700, overflowWrap: "anywhere" }}>{entry.name}</div>
  </div>;
}

export function activeStoryMentions(mentions, elapsedMs) {
  return (mentions ?? []).map((mention) => ({
    ...mention, opacity: mentionPopupOpacity(elapsedMs - mention.atMs),
  })).filter(({ opacity }) => opacity > 0);
}

export function MentionPopups({ activeMentions, style }) {
  if (!activeMentions.length) return null;
  return <div style={{ display: "flex",
    justifyContent: "center", flexWrap: "wrap", gap: 16, pointerEvents: "none", ...style }}>
    {activeMentions.map((mention) => <div key={mention.start} style={{ opacity: mention.opacity, minWidth: 116, maxWidth: 220,
      boxSizing: "border-box", padding: "14px 18px", borderRadius: 20, border: "1px solid #94e9d554",
      background: "#101f2bf5", boxShadow: "0 8px 26px #060f1799" }}>
      <Identity entry={mention} size={76} />
    </div>)}
  </div>;
}

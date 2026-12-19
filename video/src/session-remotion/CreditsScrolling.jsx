import React, { useMemo } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { creditsRows } from "./credits-scroll.mjs";

export function CreditsScrolling({ text, stacked = false }) {
  const frame = useCurrentFrame();
  const { durationInFrames, fps, width, height } = useVideoConfig();
  const wide = width > height;
  const fontSize = wide ? 51 : 47;
  const rowSpacing = stacked ? 36 : wide ? 19 : 22;
  const rows = useMemo(() => creditsRows(text), [text]);
  const openingRows = Math.min(rows.length, stacked ? 3 : 5);
  const rowHeight = fontSize * (stacked ? 2.1 : 1.13) + rowSpacing;
  const openingTop = Math.min(height * .53, height * .92 - openingRows * rowHeight);
  const finish = Math.max(1, durationInFrames - 1);
  const hold = Math.min(Math.round(fps * .65), Math.floor(finish / 6));
  const progress = Math.max(0, (frame - hold) / (finish - hold));
  const top = openingTop * (1 - progress) - fontSize * progress;
  const pairStyle = stacked
    ? { display: "grid", justifyItems: "center", textAlign: "center", gap: 5 }
    : { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", alignItems: "center", columnGap: wide ? 34 : 20 };

  return <AbsoluteFill style={{ background: "#000", color: "#fff", overflow: "hidden" }}>
    <div style={{ position: "absolute", left: stacked ? "10%" : "5%", right: stacked ? "10%" : "5%",
      top: 0, transform: `translateY(calc(${top}px - ${progress * 100}%))`,
      display: "grid", gap: rowSpacing, gridTemplateColumns: "minmax(0, 1fr)",
      fontFamily: "Liberation Sans, Arial, sans-serif", fontSize, lineHeight: 1.13, fontWeight: 700,
      textShadow: "1px 1px #a9a9a9, 2px 2px #767676, 3px 3px #424242",
      textWrap: "balance", overflowWrap: "anywhere" }}>
      {rows.map(({ left, right }, index) => <div key={index} style={pairStyle}>
        {(!stacked || left) && <div style={stacked ? {
          fontSize: ".68em", fontWeight: 600, letterSpacing: ".035em", opacity: .85, textShadow: "1px 1px #575757",
        } : { textAlign: "right" }}>{left}</div>}
        {(!stacked || right) && <div style={stacked ? { fontSize: "1.13em" } : { textAlign: "left" }}>{right}</div>}
      </div>)}
    </div>
  </AbsoluteFill>;
}

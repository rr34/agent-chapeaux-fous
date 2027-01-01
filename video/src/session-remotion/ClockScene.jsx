import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clockCardLines, clockSceneFrame, clockSceneTiming, clockSkyPosition, clockVideo } from "./clock-scene.mjs";

const fill = { position: "absolute", inset: 0, overflow: "hidden" };
const fonts = new Map();

function loadClockFont(css) {
  const url = css.match(/url\(["']?(data:font\/woff2;base64,[A-Za-z0-9+/=]+)["']?\)/u)?.[1];
  if (!url) return Promise.reject(new Error("The Clock Scene font is missing."));
  if (!fonts.has(url)) {
    const font = new FontFace("Barlow Semi Condensed", `url(${url})`, { weight: "600" });
    fonts.set(url, font.load().then((loaded) => { document.fonts.add(loaded); }));
  }
  return fonts.get(url);
}

export function ClockSky({ scene, time, crop, photoSize, legacyFullFrame, layer, Image = "img", photoUrl = scene.photo.imageUrl, onPhotoLoad }) {
  const holder = useRef(null);
  const { width, height, imageOpacity } = scene.photo;
  useLayoutEffect(() => {
    const host = holder.current;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    // Time V3's export API builds this SVG from an allowlisted drawing tree.
    root.innerHTML = scene.sky.svg;
    const svg = root.querySelector("svg");
    if (svg) {
      if (layer) {
        // Time V3 exports the animating sky fill as the first direct child.
        const background = svg.firstElementChild;
        if (background?.localName !== "rect") throw new Error("The saved SVG has no sky background layer.");
        if (layer === "overlay") background.remove();
        else svg.replaceChildren(background);
      }
      svg.style.display = "block";
      svg.pauseAnimations();
    }
  }, [scene.sky.svg, layer]);
  useLayoutEffect(() => {
    holder.current.shadowRoot.querySelector("svg")?.setCurrentTime(time);
  }, [scene.sky.svg, layer, time]);
  const { scaleX, scaleY, left, top } = clockSkyPosition(scene.photo, crop, photoSize, legacyFullFrame);
  return <div style={{ ...fill, backgroundColor: layer === "overlay" ? "transparent" : "#000" }}>
    <div style={{ position: "absolute", left, top,
      width, height, transform: `scale(${scaleX}, ${scaleY})`, transformOrigin: "top left" }}>
      <div ref={holder} style={fill} />
      {!layer && <Image src={photoUrl} alt="" draggable={false} onLoad={onPhotoLoad} style={{ ...fill, width, height, opacity: imageOpacity }} />}
    </div>
  </div>;
}

function CardText({ lines }) {
  return <div className="clock-strings-section--sun">
    <div><span className="clock-strings-value">{lines.elapsed}</span> since {lines.previous}, <span className="clock-strings-value">{lines.remaining}</span> until {lines.next}</div>
    <div>{lines.date}</div>
    <div>{lines.location}</div>
  </div>;
}

const cardRules = `
  .clock-strings { width: 1080px; height: 1350px; min-height: 0; padding: 0; font-size: 80px; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  .clock-scene-text { width: max-content; white-space: nowrap; }
  .clock-scene-measure { position: absolute; inset: 0 auto auto 0; visibility: hidden; pointer-events: none; }
`;

function ClockCard({ source, cardFrame, frames, onReady, onError }) {
  const host = useRef(null);
  const measure = useRef(null);
  const [root, setRoot] = useState(null);
  const [scale, setScale] = useState(0);
  const css = source.scene.clockStrings.css;
  const samples = useMemo(() => Array.from({ length: Math.ceil(frames / clockVideo.fps) },
    (_, i) => clockCardLines(source, i * clockVideo.fps)), [source, frames]);
  const current = samples[Math.floor(cardFrame / clockVideo.fps)];
  useLayoutEffect(() => {
    setRoot(host.current.shadowRoot ?? host.current.attachShadow({ mode: "open" }));
  }, []);
  useLayoutEffect(() => {
    if (!root) return;
    let active = true;
    loadClockFont(css).then(() => {
      if (!active) return;
      setScale(Math.min(1, 960 / measure.current.offsetWidth));
    }).catch((error) => { if (active) onError?.(error); });
    return () => { active = false; };
  }, [root, css, samples, onError]);
  useLayoutEffect(() => {
    if (scale > 0) onReady?.();
  }, [scale, onReady]);

  return <div ref={host} style={fill}>{root && createPortal(<>
    <style>{css + cardRules}</style>
    <div className="clock-strings">
      <div className="clock-scene-text" style={{ transform: `scale(${scale})` }}><CardText lines={current} /></div>
      <div ref={measure} aria-hidden="true" className="clock-scene-measure clock-scene-text">
        {samples.map((lines, i) => <CardText key={i} lines={lines} />)}
      </div>
    </div>
  </>, root)}</div>;
}

export function ClockScene({ source, edit, frame, Image, photoUrl, photoSize, onReady, onError }) {
  const { cardFrames } = clockSceneTiming(source.scene, edit);
  const { cardFrame, skyTime, incomingOpacity } = clockSceneFrame(source.scene, edit, frame);
  const sky = <ClockSky scene={source.scene} crop={edit.crop} photoSize={edit.fullFrame ? photoSize ?? source.scene.photo : undefined}
    legacyFullFrame={edit.legacyFullFrame} time={skyTime} Image={Image} photoUrl={photoUrl} />;
  if (edit.fullFrame) return sky;
  const parts = {
    card: <ClockCard source={source} frames={cardFrames} cardFrame={cardFrame} onReady={onReady} onError={onError} />,
    sky,
  };
  return <div style={{ ...fill, isolation: "isolate" }}>
    {["card", "sky"].map((part) => <div key={part} style={{ ...fill, zIndex: edit.first === part ? 0 : 1,
      opacity: edit.first === part ? 1 : incomingOpacity }}>{parts[part]}</div>)}
  </div>;
}

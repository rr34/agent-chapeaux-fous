export const clockVideo = { width: 1080, height: 1350, fps: 30, dissolveFrames: 9 };
export const clockExtraOutputs = {
  sky: { filename: "sky-background.mp4", mimeType: "video/mp4", label: "Sky background (MP4)" },
  overlay: { filename: "sky-overlay.mov", mimeType: "video/quicktime", label: "SVG overlay with transparency (ProRes 4444)" },
  photo: { filename: "original-photo.png", mimeType: "image/png", label: "Original photo (PNG)" },
};
export const minimumPartFrames = clockVideo.dissolveFrames + 1;

export function defaultClockEdit({ photo, sky }) {
  const unit = Math.floor(Math.min(photo.width / 4, photo.height / 5));
  const width = unit * 4;
  const height = unit * 5;
  return {
    first: "card", cardSeconds: 4, skySpeed: Math.max(sky.durationSeconds / 12, Math.min(1, sky.durationSeconds)),
    crop: { x: Math.floor((photo.width - width) / 2), y: Math.floor((photo.height - height) / 2), width, height },
  };
}

export function clockSceneTiming(scene, edit) {
  const cardFrames = Math.round(edit.cardSeconds * clockVideo.fps);
  const sweepFrames = Math.round(scene.sky.durationSeconds / edit.skySpeed * clockVideo.fps);
  const social = edit.social && !edit.fullFrame;
  const skyFrames = social ? Math.min(sweepFrames, 9 * clockVideo.fps) : sweepFrames;
  if (edit.fullFrame || social) return { cardFrames: 0, skyFrames, dissolveStart: skyFrames, totalFrames: skyFrames };
  const firstFrames = edit.first === "card" ? cardFrames : skyFrames;
  const dissolveStart = firstFrames - clockVideo.dissolveFrames;
  return { cardFrames, skyFrames, dissolveStart, totalFrames: cardFrames + skyFrames - clockVideo.dissolveFrames };
}

export function clockOutputSize(photoSize, fullFrame) {
  // H.264's 4:2:0 pixel format needs even dimensions. Keep every source pixel.
  return fullFrame
    ? { width: photoSize.width + photoSize.width % 2, height: photoSize.height + photoSize.height % 2 }
    : { width: clockVideo.width, height: clockVideo.height };
}

export function clockSkyPosition(photo, crop, photoSize, legacyFullFrame) {
  if (photoSize) return { scaleX: photoSize.width / photo.width, scaleY: photoSize.height / photo.height, left: 0, top: 0 };
  if (legacyFullFrame) {
    const scale = Math.min(clockVideo.width / photo.width, clockVideo.height / photo.height);
    return { scaleX: scale, scaleY: scale, left: (clockVideo.width - photo.width * scale) / 2,
      top: (clockVideo.height - photo.height * scale) / 2 };
  }
  if (!crop) return { scaleX: 1, scaleY: 1, left: 0, top: 0 };
  const scale = clockVideo.width / crop.width;
  return { scaleX: scale, scaleY: scale, left: -crop.x * scale, top: -crop.y * scale };
}

export function clockSkyTime(scene, skyFrames, frame) {
  return Math.min(frame / (skyFrames - 1), 1 - 1e-7) * scene.sky.durationSeconds;
}

export function clockEditSkyTime(scene, edit, skyFrames, frame) {
  const sweepFrames = edit.social && !edit.fullFrame
    ? Math.round(scene.sky.durationSeconds / edit.skySpeed * clockVideo.fps) : skyFrames;
  return clockSkyTime(scene, sweepFrames, frame);
}

export function clockSceneFrame(scene, edit, frame) {
  const { cardFrames, skyFrames, dissolveStart } = clockSceneTiming(scene, edit);
  if (edit.fullFrame || edit.social) {
    return { cardFrame: 0, skyTime: clockEditSkyTime(scene, edit, skyFrames, frame), incomingOpacity: 0 };
  }
  const localFrame = (part, length) => Math.max(0, Math.min(length - 1, frame - (edit.first === part ? 0 : dissolveStart)));
  return {
    cardFrame: localFrame("card", cardFrames),
    skyTime: clockSkyTime(scene, skyFrames, localFrame("sky", skyFrames)),
    incomingOpacity: Math.max(0, Math.min(1, (frame - dissolveStart + 1) / (clockVideo.dissolveFrames + 1))),
  };
}

function clockDifference(ms) {
  const seconds = Math.floor(ms / 1000);
  const two = (value) => String(value).padStart(2, "0");
  return `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

export function clockCardLines(source, cardFrame) {
  const { locale, timeZone, dateFormat, sunEvents, location } = source.scene.clockStrings;
  const time = Date.parse(source.industrialMomentUtc) + Math.floor(cardFrame / clockVideo.fps) * 1000;
  const nextIndex = sunEvents.findIndex(({ atUtc }) => Date.parse(atUtc) > time);
  const previous = sunEvents[nextIndex - 1];
  const next = sunEvents[nextIndex];
  return {
    elapsed: clockDifference(time - Date.parse(previous.atUtc)), previous: previous.kind,
    remaining: clockDifference(Date.parse(next.atUtc) - time), next: next.kind,
    date: new Intl.DateTimeFormat(locale, { ...dateFormat, timeZone }).format(time), location,
  };
}

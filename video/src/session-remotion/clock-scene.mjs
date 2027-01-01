export const clockVideo = { width: 1080, height: 1350, fps: 30, dissolveFrames: 9 };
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
  const skyFrames = Math.round(scene.sky.durationSeconds / edit.skySpeed * clockVideo.fps);
  const firstFrames = edit.first === "card" ? cardFrames : skyFrames;
  const dissolveStart = firstFrames - clockVideo.dissolveFrames;
  return { cardFrames, skyFrames, dissolveStart, totalFrames: cardFrames + skyFrames - clockVideo.dissolveFrames };
}

export function clockSceneFrame(scene, edit, frame) {
  const { cardFrames, skyFrames, dissolveStart } = clockSceneTiming(scene, edit);
  const localFrame = (part, length) => Math.max(0, Math.min(length - 1, frame - (edit.first === part ? 0 : dissolveStart)));
  return {
    cardFrame: localFrame("card", cardFrames),
    skyTime: Math.min(localFrame("sky", skyFrames) / (skyFrames - 1), 1 - 1e-7) * scene.sky.durationSeconds,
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

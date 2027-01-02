import { useEffect, useRef, useState } from "react";
import {
  clockAudioAnchors, clockMessageGapMs, clockPulseMarks, clockReadoutText, clockTextLayoutLimits,
  defaultClockTextLayout, suggestClockMusicCut,
  type ClockAnchorTarget, type ClockMusicMark, type ClockSocial, type ClockTextLayout,
} from "../../../video/src/session-remotion/clock-social.mjs";
import type { ClockSceneSource } from "../../../video/src/session-remotion/clock-scene.mjs";
import { api } from "../api";
import { useApi } from "../hooks";
import { uploadStoredSource } from "../r2-multipart";
import { DirectorMusicMarks } from "./DirectorMusicMarks";

type SourceAudio = { contentId: number; title: string; fileId: number; durationMs: number | null };
const endpoint = "/api/clock-admin/scene-audio";
const noMarks: ClockMusicMark[] = [];

function audioDuration(source: File | string) {
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  const player = new Audio();
  const loaded = new Promise<number>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("The browser could not measure this audio.")), 15_000);
    player.onloadedmetadata = () => {
      window.clearTimeout(timeout);
      const ms = Math.round(player.duration * 1000);
      if (Number.isSafeInteger(ms) && ms > 0) resolve(ms);
      else reject(new Error("The audio duration is unavailable."));
    };
    player.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Choose a readable MP3, WAV, or M4A file."));
    };
    player.preload = "metadata";
    player.src = url;
  });
  return loaded.finally(() => {
    player.removeAttribute("src");
    player.load();
    if (typeof source !== "string") URL.revokeObjectURL(url);
  });
}

export function ClockSocialEditor({ source, social, durationMs, disabled, onChange, onSourceCreated }: {
  source: ClockSceneSource; social: ClockSocial; durationMs: number; disabled: boolean;
  onChange: (social: ClockSocial) => void; onSourceCreated: () => void;
}) {
  const library = useApi<{ sources: SourceAudio[] }>(endpoint);
  const sources = library.data?.sources ?? [];
  const music = sources.find(({ fileId }) => fileId === social.audioFileId);
  const marksFeed = useApi<{ marks: ClockMusicMark[] }>(music ? `/api/content-items/${music.contentId}/story/marks/${music.fileId}` : null);
  const marks = marksFeed.data?.marks ?? noMarks;
  const availablePulses = clockPulseMarks(marks, social.startMs, durationMs);
  const pulseTimingChanged = availablePulses.length !== social.pulses.length
    || availablePulses.some((ms, index) => ms !== social.pulses[index]);
  const textLayout = social.textLayout ?? defaultClockTextLayout;
  const changeTextLayout = (update: Partial<ClockTextLayout>) =>
    onChange({ ...social, textLayout: { ...textLayout, ...update } });
  const readout = useRef<HTMLTextAreaElement>(null);
  const [anchorId, setAnchorId] = useState(social.musicAnchor?.markId ?? "");
  const [anchorTarget, setAnchorTarget] = useState<ClockAnchorTarget | undefined>(social.musicAnchor?.target);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [measured, setMeasured] = useState<{ fileId: number; durationMs: number } | null>(null);
  const measuredDuration = measured?.fileId === music?.fileId ? measured?.durationMs : undefined;
  const musicDurationMs = music?.durationMs ?? measuredDuration ?? null;
  const maxStart = Math.max(0, (musicDurationMs ?? 0) - durationMs);
  useEffect(() => {
    if (!music || musicDurationMs == null || durationMs > musicDurationMs || social.startMs <= maxStart) return;
    const pulses = marksFeed.data ? clockPulseMarks(marks, maxStart, durationMs)
      : social.pulses.map((mark) => mark + social.startMs - maxStart).filter((mark) => mark < durationMs);
    onChange({ ...social, startMs: maxStart, pulses });
  }, [durationMs, marks, marksFeed.data, maxStart, music, musicDurationMs, onChange, social]);
  useEffect(() => {
    if (!music || musicDurationMs != null) return;
    let active = true;
    audioDuration(`/api/files/${music.fileId}/preview`).then((durationMs) => {
      if (active) setMeasured({ fileId: music.fileId, durationMs });
    }).catch((failure) => { if (active) setError(String(failure)); });
    return () => { active = false; };
  }, [music, musicDurationMs]);
  const anchors = marks.filter(({ type }) => Object.hasOwn(clockAudioAnchors, type));
  const anchor = anchors.find(({ id }) => id === anchorId) ?? anchors[0];
  function defaultTarget(mark?: ClockMusicMark): ClockAnchorTarget {
    if (mark?.type === "end") return "end";
    if (mark?.type !== "middle") return "start";
    return social.messages.slice(1).reduce((best, message, index) => (
      Math.abs(message.atMs - durationMs / 2) < Math.abs(social.messages[best].atMs - durationMs / 2) ? index + 1 : best
    ), 1);
  }
  function placementFor(target: ClockAnchorTarget) {
    if (typeof target === "number") return { atMs: social.messages[target].atMs, messageIndex: target };
    return { atMs: target === "end" ? durationMs : 0 };
  }
  const target = anchorTarget ?? defaultTarget(anchor);
  const placement = placementFor(target);
  const alignedStart = anchor ? anchor.ms - placement.atMs : 0;
  const targetFits = !placement.messageIndex || (placement.atMs >= placement.messageIndex * clockMessageGapMs
    && placement.atMs <= durationMs - (social.messages.length - placement.messageIndex) * clockMessageGapMs);
  const anchorFits = targetFits && alignedStart >= 0 && alignedStart <= maxStart;
  const changeMessage = (index: number, update: Partial<ClockSocial["messages"][number]>) =>
    onChange({ ...social, messages: social.messages.map((entry, n) => n === index ? { ...entry, ...update } : entry) });

  function applyTiming(fileId: number, musicDurationMs: number, nextMarks: ClockMusicMark[], mark?: ClockMusicMark, target?: ClockAnchorTarget) {
    const anchor = mark && { ms: mark.ms, type: mark.type as keyof typeof clockAudioAnchors };
    const placement = target === undefined ? undefined : placementFor(target);
    const cut = suggestClockMusicCut({ durationMs, musicDurationMs, marks: nextMarks,
      anchor, placement, count: social.messages.length });
    onChange({ ...social, audioFileId: fileId, startMs: cut.startMs, pulses: cut.pulses,
      musicAnchor: mark && target !== undefined ? { markId: mark.id, target } : undefined,
      messages: social.messages.map((entry, n) => ({ ...entry, atMs: cut.transitions[n] })) });
  }

  async function chooseMusic(next: SourceAudio | undefined) {
    setError("");
    setAnchorId("");
    setAnchorTarget(undefined);
    if (!next) {
      onChange({ ...social, audioFileId: null, startMs: 0, pulses: [], musicAnchor: undefined });
      return;
    }
    setUploading(true);
    try {
      const [{ marks: nextMarks }, duration] = await Promise.all([
        api<{ marks: ClockMusicMark[] }>(`/api/content-items/${next.contentId}/story/marks/${next.fileId}`),
        next.durationMs ?? audioDuration(`/api/files/${next.fileId}/preview`),
      ]);
      setMeasured({ fileId: next.fileId, durationMs: duration });
      const first = nextMarks.find(({ type }) => Object.hasOwn(clockAudioAnchors, type));
      applyTiming(next.fileId, duration, nextMarks, first, first ? defaultTarget(first) : undefined);
    } catch (failure) { setError(String(failure)); }
    finally { setUploading(false); }
  }

  async function upload(file: File) {
    setError("");
    setUploading(true);
    try {
      const durationMs = await audioDuration(file);
      const { fileId } = await uploadStoredSource(file, "audio", {
        onProgress: () => {}, signal: AbortSignal.timeout(20 * 60_000),
      });
      await api(endpoint, { method: "POST", body: JSON.stringify({ fileId, durationMs }) });
      setAnchorId("");
      setAnchorTarget(undefined);
      onChange({ ...social, audioFileId: fileId, startMs: 0, pulses: [], musicAnchor: undefined });
      await library.reload();
      onSourceCreated();
    } catch (failure) { setError(String(failure)); }
    finally { setUploading(false); }
  }

  function removeMessage(index: number) {
    const shiftTarget = (target: ClockAnchorTarget | undefined) => (
      typeof target !== "number" || target < index ? target : target === index || target === 1 ? "start" : target - 1
    );
    setAnchorTarget(shiftTarget);
    const musicAnchor = social.musicAnchor;
    const savedTarget = shiftTarget(musicAnchor?.target);
    onChange({ ...social, musicAnchor: musicAnchor && savedTarget !== undefined ? { ...musicAnchor, target: savedTarget } : undefined,
      messages: social.messages.filter((_, n) => n !== index).map((entry, n) => n ? entry : { ...entry, atMs: 0 }) });
  }

  return <fieldset className="clock-social-options" disabled={disabled || uploading}>
    <legend>Social cut</legend>
    <label>Source audio<select value={social.audioFileId ?? ""}
      onChange={(event) => void chooseMusic(sources.find(({ fileId }) => fileId === Number(event.target.value)))}>
      <option value="">No music</option>
      {social.audioFileId != null && !music && <option value={social.audioFileId}>Saved source audio</option>}
      {sources.map((entry) => <option key={entry.fileId} value={entry.fileId}>{entry.title}</option>)}
    </select></label>
    <label>{uploading ? "Preparing source audio…" : "Upload source audio"}<input type="file" accept=".mp3,.wav,.m4a,audio/*"
      onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void upload(file); }} /></label>
    {(error || library.error != null || marksFeed.error != null) &&
      <p className="inline-error" role="alert">{error || String(library.error ?? marksFeed.error)}</p>}
    {music && <>
      <DirectorMusicMarks key={music.fileId} contentId={music.contentId} fileId={music.fileId} onSaved={marksFeed.reload} allowImport />
      <label>Music cut anchor<select value={anchor?.id ?? ""} onChange={(event) => setAnchorId(event.target.value)}>
        {!anchors.length && <option value="">Start of recording</option>}
        {anchors.map((mark) => <option key={mark.id} value={mark.id}>
          {clockAudioAnchors[mark.type as keyof typeof clockAudioAnchors].label} · {(mark.ms / 1000).toFixed(3)} s
        </option>)}
      </select></label>
      {anchor && <label>Place anchor at<select value={target} onChange={(event) => {
        const value = event.target.value;
        setAnchorTarget(value === "start" || value === "end" ? value : Number(value));
      }}>
        <option value="start">Start of video · Message 1</option>
        {social.messages.slice(1).map(({ atMs }, index) => <option key={index} value={index + 1}>
          Message {index + 2} · {(atMs / 1000).toFixed(3)} s
        </option>)}
        <option value="end">End of video</option>
      </select></label>}
      <button type="button" className="button button--quiet" disabled={!marksFeed.data || marksFeed.loading
        || musicDurationMs == null || musicDurationMs < durationMs || (Boolean(anchor) && !anchorFits)}
        onClick={() => { if (musicDurationMs != null) applyTiming(music.fileId, musicDurationMs, marks, anchor, anchor ? target : undefined); }}>
        Align music and messages
      </button>
      {anchor && musicDurationMs != null && musicDurationMs >= durationMs && !anchorFits && <p className="object-editor-note">
        {targetFits ? "This anchor can’t land there with the current video length. Choose another mark or placement."
          : "Move this message so there is room for the other messages on both sides."}
      </p>}
      <label>Music start (seconds)<input type="number" disabled={musicDurationMs == null} min={0} max={maxStart / 1000} step={0.001} value={social.startMs / 1000}
        onChange={(event) => {
          const startMs = Math.min(maxStart, Math.max(0, Math.round((event.target.valueAsNumber || 0) * 1000)));
          onChange({ ...social, startMs, pulses: clockPulseMarks(marks, startMs, durationMs) });
        }} /></label>
      {musicDurationMs != null && musicDurationMs < durationMs && <p className="inline-error">Increase sky speed or choose a longer recording.</p>}
      {musicDurationMs != null && social.startMs > maxStart && <p className="inline-error">Move the music start earlier so the excerpt fits.</p>}
    </>}
    <details>
      <summary>Clock Strings at capture</summary>
      {!source.scene.clockStrings.text && <p className="object-editor-note">This capture has the Sun timing and location. Export a new scene from Time V3 for the complete readout.</p>}
      <textarea ref={readout} aria-label="Select a passage from Clock Strings" rows={7} readOnly value={clockReadoutText(source)} />
    </details>
    <div className="clock-edit-fields">
      <label>Vertical position ({textLayout.position}% from top)
        <input type="range" min={clockTextLayoutLimits.minPosition} max={clockTextLayoutLimits.maxPosition} value={textLayout.position}
          onChange={(event) => changeTextLayout({ position: event.target.valueAsNumber })} />
      </label>
      <label>Font size ({textLayout.fontSize} px)
        <input type="range" min={clockTextLayoutLimits.minFontSize} max={clockTextLayoutLimits.maxFontSize} value={textLayout.fontSize}
          onChange={(event) => changeTextLayout({ fontSize: event.target.valueAsNumber })} />
      </label>
      <label>Vertical alignment
        <select value={textLayout.align} onChange={(event) => changeTextLayout({ align: event.target.value === "top" ? "top" : "bottom" })}>
          <option value="top">Top</option>
          <option value="bottom">Bottom</option>
        </select>
      </label>
    </div>
    <div className="clock-messages">
      {social.messages.map(({ text, atMs }, index) => <div className="clock-message-edit" key={index}>
        <label>Message {index + 1}<textarea rows={2} maxLength={200} value={text}
          onChange={(event) => changeMessage(index, { text: event.target.value })} /></label>
        <div className="director-actions">
          <button type="button" className="button button--quiet" onClick={() => {
            const field = readout.current;
            const text = field?.value.slice(field.selectionStart, field.selectionEnd).trim();
            if (text && text.length <= 200) { setError(""); changeMessage(index, { text }); }
            else setError("Select a passage of up to 200 characters in Clock Strings.");
          }}>Use selected clock text</button>
          {index > 0 && <label>Change at (seconds)<input type="number" step={0.001}
            min={(social.messages[index - 1].atMs + clockMessageGapMs) / 1000}
            max={((social.messages[index + 1]?.atMs ?? durationMs) - clockMessageGapMs) / 1000}
            value={atMs / 1000} onChange={(event) => changeMessage(index, { atMs: Math.round((event.target.valueAsNumber || 0) * 1000) })} /></label>}
          {social.messages.length > 2 && <button type="button" className="button button--quiet" onClick={() => removeMessage(index)
          }>Remove message {index + 1}</button>}
        </div>
      </div>)}
      {social.messages.length < 4 && <button type="button" className="button button--quiet" onClick={() => {
        const atMs = Math.round((social.messages.at(-1)!.atMs + durationMs) / 2);
        onChange({ ...social, messages: [...social.messages, { text: "", atMs }] });
      }}>Add message</button>}
    </div>
    <label>Sky pulse strength ({social.pulse}%)<input type="range" min={0} max={100} value={social.pulse}
      onChange={(event) => onChange({ ...social, pulse: event.target.valueAsNumber })} /></label>
    {social.pulses.length > 0
      ? <p className="object-editor-note">{social.pulses.length} {social.pulses.length === 1 ? "pulse" : "pulses"} in this cut.
        {social.pulse === 0 ? " Raise the strength to see them in preview." : ""}</p>
      : <p className="object-editor-note">{music
        ? availablePulses.length ? "Apply the saved music marks to see pulses in preview."
          : "No pulses in this cut. Add a beat or chord mark inside the music excerpt."
        : "Choose source audio to pulse the sky on music marks."}</p>}
    {music && marksFeed.data && pulseTimingChanged && <button type="button" className="button button--quiet"
      onClick={() => onChange({ ...social, pulses: availablePulses })}>Update sky pulse timing</button>}
    <label>Sky pulse color<select value={social.pulseColor}
      onChange={(event) => onChange({ ...social, pulseColor: event.target.value as ClockSocial["pulseColor"] })}>
      <option value="natural">Natural</option><option value="violet">Violet shift</option>
    </select></label>
    <label className="object-editor-check"><input type="checkbox" checked={social.reveal !== null}
      onChange={(event) => onChange({ ...social, reveal: event.target.checked
        ? { startMs: Math.floor(durationMs / 3), endMs: Math.ceil(durationMs * 2 / 3), amount: 65 } : null })} />Fade foreground to reveal sky</label>
    {social.reveal && <div className="clock-edit-fields">
      {([["startMs", "Reveal start"], ["endMs", "Reveal end"]] as const).map(([key, label]) =>
        <label key={key}>{label} (seconds)<input type="number" min={0} max={durationMs / 1000} step={0.001}
          value={social.reveal![key] / 1000} onChange={(event) => onChange({ ...social,
            reveal: { ...social.reveal!, [key]: Math.round((event.target.valueAsNumber || 0) * 1000) } })} /></label>)}
      <label>Fade amount ({social.reveal.amount}%)<input type="range" min={0} max={100} value={social.reveal.amount}
        onChange={(event) => onChange({ ...social, reveal: { ...social.reveal!, amount: event.target.valueAsNumber } })} /></label>
    </div>}
  </fieldset>;
}

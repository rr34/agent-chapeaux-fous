import { useRef, useState } from "react";
import { api } from "../api";
import { formatDirectorTime, parseDirectorTime } from "../director-time";
import type { DirectorTrack } from "./DirectorMetadata";

export type ClipDraft = {
  version: 1; id: string; title: string; source: { fileId: number; startMs: number; endMs: number };
};
type MarkerPhrases = { startPhrase: string; endPhrase: string; hindsightPhrase: string };
export type ClipPlan = { version: 1; source: ClipDraft["source"]; clips?: ClipDraft[]; suggestions?: ClipDraft[]; markerPhrases?: MarkerPhrases };

export function DirectorClipMarkers({ contentId, fileId, durationMs, tracks, saved, busy, onSave, onPromote }: {
  contentId: number; fileId: number; durationMs: number | null; tracks: DirectorTrack[]; saved?: ClipPlan | null; busy: boolean;
  onSave: (plan: ClipPlan) => Promise<void>; onPromote: (clipId: string, sequence: number | null) => Promise<number>;
}) {
  const speech = tracks.filter(({ kind }) => kind === "speech");
  const [trackId, setTrackId] = useState<number | null>(null);
  const [startPhrase, setStartPhrase] = useState(saved?.markerPhrases?.startPhrase ?? "let's do a short");
  const [endPhrase, setEndPhrase] = useState(saved?.markerPhrases?.endPhrase ?? "done with the short");
  const [hindsightPhrase, setHindsightPhrase] = useState(saved?.markerPhrases?.hindsightPhrase ?? "mark video");
  const [found, setFound] = useState<ClipDraft[] | null>(saved?.source?.fileId === fileId ? saved.suggestions ?? null : null);
  const [foundDuration, setFoundDuration] = useState(durationMs ?? saved?.source?.endMs ?? 0);
  const [preview, setPreview] = useState<ClipDraft | null>(null);
  const [sequence, setSequence] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [childId, setChildId] = useState<number | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const path = `/api/content-items/${contentId}/director-clip-markers`;

  async function act(work: () => Promise<void>) {
    setFailure("");
    setPending(true);
    try { await work(); }
    catch (caught) { setFailure(String(caught)); }
    finally { setPending(false); }
  }

  return <details className="director-story">
    <summary>Short suggestions from spoken marks</summary>
    <p>Find sections between two spoken phrases, or say “mark video, the last three minutes” after a good section.</p>
    <form className="object-editor-grid" onSubmit={(event) => {
      event.preventDefault();
      if (!trackId) return;
      void act(async () => {
        const result = await api<{ clips: ClipDraft[]; durationMs: number }>(path, {
          method: "POST", body: JSON.stringify({
            trackId, durationMs: durationMs ?? (player.current?.duration && Math.round(player.current.duration * 1000)),
            startPhrase, endPhrase, hindsightPhrase,
          }),
        });
        const plan = saved?.source?.fileId === fileId ? saved
          : { version: 1 as const, source: { fileId, startMs: 0, endMs: result.durationMs } };
        const savedIds = new Set(plan.clips?.map(({ id }) => id));
        const suggestions = result.clips.filter(({ id, source }) =>
          !savedIds.has(id) && source.startMs >= plan.source.startMs && source.endMs <= plan.source.endMs);
        await onSave({ ...plan, suggestions, markerPhrases: { startPhrase, endPhrase, hindsightPhrase } });
        setFound(suggestions);
        setFoundDuration(result.durationMs);
      });
    }}>
      <label>Timed speech transcript <select value={trackId ?? ""} onChange={(event) => setTrackId(Number(event.target.value) || null)}>
        <option value="">Choose a transcript</option>
        {speech.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Start phrase <input value={startPhrase} maxLength={120} onChange={(event) => setStartPhrase(event.target.value)} /></label>
      <label>End phrase <input value={endPhrase} maxLength={120} onChange={(event) => setEndPhrase(event.target.value)} /></label>
      <label>Hindsight phrase <input value={hindsightPhrase} maxLength={120} onChange={(event) => setHindsightPhrase(event.target.value)} /></label>
      <button type="submit" className="button button--quiet" disabled={!trackId || pending || busy}>Find spoken marks</button>
    </form>
    <video ref={player} controls preload="metadata" src={`/api/files/${fileId}/preview`}
      hidden={!preview} onTimeUpdate={(event) => {
        if (!preview) return;
        const media = event.currentTarget;
        if (media.currentTime >= preview.source.endMs / 1000) media.pause();
      }} />
    {found && !found.length && <p>No matching sections found.</p>}
    {found?.map((clip) => {
      const { id, source, title } = clip;
      const alreadySaved = saved?.clips?.some((entry) => entry.id === id);
      return <div key={id} className="director-actions">
        <input aria-label="Clip title" value={title} maxLength={200} onChange={(event) => {
          setFound((current) => current?.map((entry) => entry.id === id ? { ...entry, title: event.target.value } : entry) ?? null);
        }} />
        {(["startMs", "endMs"] as const).map((key) => <input key={`${key}:${source[key]}`}
          aria-label={key === "startMs" ? "Clip start" : "Clip end"} size={10} defaultValue={formatDirectorTime(source[key])}
          onBlur={(event) => {
            const ms = parseDirectorTime(event.target.value);
            if (Number.isSafeInteger(ms) && ms >= 0 && ms <= foundDuration) {
              setFound((current) => current?.map((entry) => entry.id === id ? { ...entry, source: { ...entry.source, [key]: ms } } : entry) ?? null);
            } else event.target.value = formatDirectorTime(source[key]);
          }} />)}
        <button type="button" className="button button--quiet" disabled={source.endMs <= source.startMs} onClick={() => {
          const media = player.current;
          if (!media) return;
          setPreview(clip);
          media.currentTime = source.startMs / 1000;
          void media.play().catch((caught) => setFailure(String(caught)));
        }}>Preview</button>
        <button type="button" className="button button--quiet"
          disabled={pending || busy || alreadySaved || !title.trim() || source.endMs <= source.startMs} onClick={() => void act(async () => {
            const plan = saved?.source?.fileId === fileId ? saved : { version: 1 as const, source: { fileId, startMs: 0, endMs: foundDuration } };
            const remaining = (found ?? []).filter((entry) => entry.id !== id);
            await onSave({ ...plan, suggestions: (plan.suggestions ?? []).filter((entry) => entry.id !== id),
              clips: [...(plan.clips ?? []), clip] });
            setFound(remaining);
          })}>{alreadySaved ? "Saved to plan" : "Save clip draft"}</button>
      </div>;
    })}
    {saved?.clips?.length ? <fieldset>
      <legend>Saved clip drafts</legend>
      <label>New sequence number <input type="number" min={1} value={sequence} placeholder="Next in auto-numbered groups"
        onChange={(event) => setSequence(event.target.value)} /></label>
      {saved.clips.map(({ id, title, source }) => <div key={id} className="director-actions">
        <span>{title} · {formatDirectorTime(source.startMs)}–{formatDirectorTime(source.endMs)}</span>
        <button type="button" className="button button--quiet" disabled={pending || busy}
          onClick={() => void act(async () => { setChildId(await onPromote(id, sequence ? Number(sequence) : null)); setSequence(""); })}>
          Promote to Library
        </button>
      </div>)}
    </fieldset> : null}
    {childId && <p role="status">Short promoted. <a href={`#director/${childId}`}>Open in Director</a></p>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </details>;
}

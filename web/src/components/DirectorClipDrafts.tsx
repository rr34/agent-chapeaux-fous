import { useRef, useState } from "react";
import { sequencedTitle } from "../../../src/sequence-title.mjs";
import { api } from "../api";
import { directorRoute, formatDirectorTime } from "../director-time";

export type ClipRange = { startMs: number; endMs: number };
type PromotedClip = { id: number; sequence: number; title: string };

export function DirectorClipPromotion({ contentId, recordingId, range }: {
  contentId: number; recordingId: number; range: ClipRange | null;
}) {
  const [title, setTitle] = useState("");
  const [sequence, setSequence] = useState("");
  const [split, setSplit] = useState(false);
  const [payoffLink, setPayoffLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [created, setCreated] = useState<PromotedClip | null>(null);
  const request = useRef<{ key: string; id: string } | null>(null);

  async function promote() {
    if (!range || busy) return;
    setFailure("");
    setCreated(null);
    const ranges = [range];
    if (split) {
      const link = payoffLink.trim();
      const payoff = directorRoute(link.slice(link.indexOf("#") + 1));
      if (payoff?.contentId !== String(contentId) || payoff.sourceId !== recordingId
        || payoff.startMs == null || payoff.endMs == null) {
        setFailure("Paste a payoff preview link with In and Out points from this recording.");
        return;
      }
      if (payoff.startMs < range.endMs) {
        setFailure("The payoff must start at or after the end of the hook.");
        return;
      }
      ranges.push({ startMs: payoff.startMs, endMs: payoff.endMs });
    }
    const input = { title: title.trim(), sequence: sequence ? Number(sequence) : null,
      selection: { fileId: recordingId, ranges } };
    const key = JSON.stringify(input);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    try {
      const { content } = await api<{ content: PromotedClip }>(`/api/content-items/${contentId}/director-plan/promote`, {
        method: "POST", body: JSON.stringify({ ...input, clipId: request.current.id }),
      });
      setCreated(content);
      setTitle("");
      setSequence("");
      setSplit(false);
      setPayoffLink("");
      request.current = null;
    } catch (caught) { setFailure(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  }

  return <details className="director-story">
    <summary>Promote clip to Library</summary>
    {range ? <form onSubmit={(event) => { event.preventDefault(); void promote(); }}>
      <p>{split ? "Hook" : "Selected range"} · {formatDirectorTime(range.startMs)}–{formatDirectorTime(range.endMs)}</p>
      <div className="director-actions">
        <label>Clip title<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required disabled={busy} /></label>
        <label>Sequence number<input type="number" min={1} value={sequence} onChange={(event) => setSequence(event.target.value)} disabled={busy} /></label>
      </div>
      <p className="object-editor-note">Leave the sequence blank to use the next number in an auto-numbered group.</p>
      <label><input type="checkbox" checked={split} onChange={(event) => setSplit(event.target.checked)} disabled={busy} /> Include a separate payoff</label>
      {split && <label>Payoff preview link<input value={payoffLink} onChange={(event) => setPayoffLink(event.target.value)}
        required disabled={busy} placeholder="Paste the payoff link from the search result" /></label>}
      <div className="director-actions">
        <button type="submit" className="button button--quiet" disabled={busy || !title.trim()}>{busy ? "Promoting…" : "Create numbered clip"}</button>
      </div>
    </form> : <p>Set In and Out on the timeline to select a clip.</p>}
    {created && <p role="status">Added <a href={`#director/${created.id}`}>{sequencedTitle(created.title, created.sequence)}</a> to the Library.</p>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </details>;
}

export type ClipDraft = {
  id: string; title: string; source: { fileId: number; startMs: number; endMs: number };
};

export function DirectorClipDrafts({ clips, busy, onPromote }: {
  clips: ClipDraft[]; busy: boolean; onPromote: (clipId: string, sequence: number | null) => Promise<number>;
}) {
  const [sequence, setSequence] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [childId, setChildId] = useState<number | null>(null);

  async function promote(clipId: string) {
    setFailure("");
    setPending(true);
    try {
      setChildId(await onPromote(clipId, sequence ? Number(sequence) : null));
      setSequence("");
    } catch (caught) { setFailure(String(caught)); }
    finally { setPending(false); }
  }

  return <details className="director-story">
    <summary>Saved clip drafts</summary>
    {clips.length > 0 && <>
      <label>New sequence number <input type="number" min={1} value={sequence} placeholder="Next in auto-numbered groups"
        onChange={(event) => setSequence(event.target.value)} /></label>
      {clips.map(({ id, title, source }) => <div key={id} className="director-actions">
        <span>{title} · {formatDirectorTime(source.startMs)}–{formatDirectorTime(source.endMs)}</span>
        <button type="button" className="button button--quiet" disabled={pending || busy}
          onClick={() => void promote(id)}>Promote to Library</button>
      </div>)}
    </>}
    {childId && <p role="status">Short promoted. <a href={`#director/${childId}`}>Open in Director</a></p>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </details>;
}

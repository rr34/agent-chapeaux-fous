import { useState } from "react";
import { formatDirectorTime } from "../director-time";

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

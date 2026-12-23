import { useState } from "react";
import { sequencedTitle } from "../../../src/sequence-title.mjs";
import { api } from "../api";
import { directorRangeHref, directorRangeLink } from "../director-time";
import { useApi } from "../hooks";
import type { DirectorContent } from "./CodingSessionEditor";

type Candidate = { id: number; title: string; sequence: number | null; groupName?: string };

export function DirectorParentSource({ content, onSaved, onReload }: {
  content: DirectorContent; onSaved: (content: DirectorContent) => void; onReload: () => void;
}) {
  const path = `/api/content-items/${content.id}/director-plan/parent-source`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<{ parent: string; link: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const { data, loading, error } = useApi<{ candidates: Candidate[] }>(
    open && !content.isParentSource ? `${path}?q=${encodeURIComponent(query)}` : null,
  );
  const original = content.original;
  const range = original?.ranges?.[0];
  const draft = edit ?? { parent: original ? String(original.id) : "",
    link: range && original?.fileId != null
      ? directorRangeHref(original.id, original.fileId, range.startMs, range.endMs) : "" };
  const options = new Map((data?.candidates ?? []).slice(0, 30).map((item) => [Number(item.id), item]));
  if (original && !options.has(original.id)) options.set(original.id, original);

  async function save() {
    if (busy) return;
    setFailure("");
    setNotice("");
    const link = draft.link.trim();
    const range = link && directorRangeLink(link);
    if (link && !range) {
      setFailure("Paste a preview link with In and Out points.");
      return;
    }
    const parentId = Number(draft.parent || (range && range.contentId));
    if (!parentId || (range && range.contentId !== parentId)) {
      setFailure("Choose the parent video that matches the preview link.");
      return;
    }
    setBusy(true);
    try {
      const result = await api<{ content: DirectorContent }>(path, {
        method: "PUT",
        body: JSON.stringify({ parentId, version: content.parentSourceVersion,
          selection: range ? { fileId: range.fileId, ranges: [{ startMs: range.startMs, endMs: range.endMs }] } : null }),
      });
      onSaved(result.content);
      setEdit(null);
      setQuery("");
      setNotice("Parent source saved.");
    } catch (caught) { setFailure(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  }

  if (content.isParentSource) return <section className="director-operation" aria-label="Child clips">
    <h3>Child clips</h3>
    {content.children.length > 0 ? <ul>{content.children.map((child) => {
      const title = sequencedTitle(child.title, child.sequence);
      const label = child.groupName === content.groupName ? title : `${child.groupName} · ${title}`;
      return <li key={child.id}>{child.available ? <a href={`#director/${child.id}`}>{label}</a> : label}</li>;
    })}</ul> : <p className="object-editor-note">No child clips linked.</p>}
  </section>;

  return <details className="director-operation" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{original ? "Edit parent source" : "Identify parent source"}</summary>
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="director-actions">
        <label>Find a Library video<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label>Parent video<select value={draft.parent} disabled={busy} onChange={(event) => setEdit({ parent: event.target.value, link: "" })}>
          <option value="">Choose a video or paste its preview link</option>
          {[...options.values()].map((item) => <option value={item.id} key={item.id}>
            {item.groupName ? `${item.groupName} · ` : ""}{sequencedTitle(item.title, item.sequence)}
          </option>)}
        </select></label>
      </div>
      {loading && <p role="status">Looking up Library videos…</p>}
      {data && data.candidates.length > 30 && <p className="object-editor-note">Refine the search to see more specific matches.</p>}
      {error != null && <p className="inline-error" role="alert">Could not load Library videos.</p>}
      <label>Parent range preview link (optional)<input value={draft.link} disabled={busy}
        onChange={(event) => setEdit({ ...draft, link: event.target.value })} /></label>
      <div className="director-actions">
        <button type="submit" className="button button--quiet" disabled={busy || (!draft.parent && !draft.link.trim())}>Save parent source</button>
        {failure && <button type="button" className="button button--quiet" onClick={onReload}>Reload saved parent</button>}
      </div>
      {failure && <p className="inline-error" role="alert">{failure}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
  </details>;
}

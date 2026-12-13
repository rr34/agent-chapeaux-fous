import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { formatDirectorTime } from "../director-time";

export type LibraryTag = { slug: string; label: string; description: string | null };

type Passage = {
  contentId: number; trackId: number; startMs: number; directorPath: string;
  title: string; groupName: string; excerpt: string; reason?: string;
};
type SearchResult = {
  passages: Passage[];
  matches?: Passage[];
  reviewed: boolean;
  reviewError?: string;
  truncated: boolean;
  unavailableTracks: number;
};

export function LibraryPassageSearch({ tags, groupId, onTagsChanged }: {
  tags: LibraryTag[]; groupId: number | null; onTagsChanged: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [matchTag, setMatchTag] = useState("");
  const [sourceTag, setSourceTag] = useState("");
  const [review, setReview] = useState(true);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [editing, setEditing] = useState<{ tag: LibraryTag; description: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [tagError, setTagError] = useState("");
  const tag = tags.find(({ slug }) => slug === matchTag);
  const passages = result?.reviewed ? result.matches ?? [] : result?.passages ?? [];

  async function saveDescription(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    setSaving(true);
    setTagError("");
    try {
      await api(`/api/content-tags/${encodeURIComponent(editing.tag.slug)}`, {
        method: "PATCH", body: JSON.stringify({
          previousDescription: editing.tag.description, description: editing.description.trim() || null,
        }),
      });
      await onTagsChanged();
      setEditing(null);
    } catch (error) {
      setTagError(error instanceof Error ? error.message : "Could not save the tag description.");
      if (error instanceof ApiError && error.status === 409) await onTagsChanged();
    } finally { setSaving(false); }
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    setSearching(true);
    setResult(null);
    setSearchError("");
    try {
      setResult(await api<SearchResult>("/api/content-transcript-search", {
        method: "POST", body: JSON.stringify({ query, matchTag, sourceTag, groupId, review }),
      }));
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : "Could not search transcript passages.");
    } finally { setSearching(false); }
  }

  return <details className="director-operation">
    <summary>Find transcript passages</summary>
    <form className="director-operation" onSubmit={(event) => void search(event)}>
      <div className="director-actions">
        <label>Match tag<select aria-label="Match tag" value={matchTag} disabled={searching || saving} onChange={(event) => {
          setMatchTag(event.target.value); setEditing(null); setTagError("");
        }}>
          <option value="">Use search words</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>
        <label>Source tag<select aria-label="Source tag" value={sourceTag} disabled={searching} onChange={(event) => setSourceTag(event.target.value)}>
          <option value="">All source tags</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>
        <label>Search words<input value={query} maxLength={500} disabled={searching} onChange={(event) => setQuery(event.target.value)} /></label>
      </div>
      {tag && <div className="director-actions">
        {tag.description && <span>{tag.description}</span>}
        <button type="button" className="button button--quiet" disabled={Boolean(editing) || searching} onClick={() => {
          setTagError(""); setEditing({ tag, description: tag.description ?? "" });
        }}>Edit tag description</button>
      </div>}
      <div className="director-actions">
        <label className="object-editor-check"><input type="checkbox" checked={review} disabled={searching}
          onChange={(event) => setReview(event.target.checked)} />Check matches with AI</label>
        <button className="button" type="submit" disabled={searching || Boolean(editing) || (!tag && !query.trim())}>
          {searching ? "Finding passages…" : "Find passages"}
        </button>
      </div>
    </form>
    {editing && <form className="director-operation" onSubmit={(event) => void saveDescription(event)}>
      <label>Description for {editing.tag.label}<textarea value={editing.description} maxLength={2000} rows={3} disabled={saving}
        onChange={(event) => setEditing({ ...editing, description: event.target.value })} /></label>
      <div className="director-actions">
        <button className="button" type="submit" disabled={saving || tag?.description !== editing.tag.description}>Save description</button>
        <button className="button button--quiet" type="button" disabled={saving} onClick={() => setEditing(null)}>Cancel</button>
        {tag?.description !== editing.tag.description && <button className="button button--quiet" type="button" onClick={() => {
          if (tag) setEditing({ tag, description: editing.description }); setTagError("");
        }}>Use current version</button>}
      </div>
    </form>}
    {tagError && <p className="inline-error" role="alert">{tagError}</p>}
    {searchError && <p className="inline-error" role="alert">{searchError}</p>}
    {result?.reviewError && <p role="status">{result.reviewError}</p>}
    {result?.truncated && <p className="director-status-note">Showing a bounded set of the strongest word matches.</p>}
    {result != null && result.unavailableTracks > 0 && <p className="director-status-note">
      Some matching transcripts still need alignment to their recording.
    </p>}
    {result && passages.length === 0 && <p role="status">{result.reviewed ? "AI found no strong match." : "No timed passages matched."}</p>}
    {passages.length > 0 && <ol>
      {passages.map((passage) => <li key={`${passage.contentId}:${passage.trackId}:${passage.startMs}`}>
        <a href={passage.directorPath}>{passage.title} · {formatDirectorTime(passage.startMs)}</a> <small>{passage.groupName}</small>
        <p>{passage.excerpt}</p>
        {passage.reason && <p>{passage.reason}</p>}
      </li>)}
    </ol>}
    {result?.reviewed && result.passages.length > 0 && <details>
      <summary>Word matches</summary>
      <ul>{result.passages.map((passage) => <li key={`${passage.contentId}:${passage.trackId}:${passage.startMs}`}>
        <a href={passage.directorPath}>{passage.title} · {formatDirectorTime(passage.startMs)}</a>
        <p>{passage.excerpt}</p>
      </li>)}</ul>
    </details>}
  </details>;
}

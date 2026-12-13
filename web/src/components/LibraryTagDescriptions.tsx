import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";

export type LibraryTag = { slug: string; label: string; description: string | null };

export function LibraryTagDescriptions({ tags, onTagsChanged }: {
  tags: LibraryTag[]; onTagsChanged: () => Promise<void>;
}) {
  const [edit, setEdit] = useState<{ tag: LibraryTag; description: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const current = tags.find(({ slug }) => slug === edit?.tag.slug);
  const stale = edit != null && current?.description !== edit.tag.description;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!edit || stale || saving) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { tag } = await api<{ tag: LibraryTag }>(`/api/content-tags/${encodeURIComponent(edit.tag.slug)}`, {
        method: "PATCH",
        body: JSON.stringify({ previousDescription: edit.tag.description, description: edit.description.trim() || null }),
      });
      await onTagsChanged();
      setEdit({ tag, description: tag.description ?? "" });
      setMessage(`Description saved for ${tag.label}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the tag description.");
      if (caught instanceof ApiError && caught.status === 409) await onTagsChanged();
    } finally { setSaving(false); }
  }

  return <details className="director-operation">
    <summary>Edit tag descriptions</summary>
    {tags.length ? <form className="director-operation" onSubmit={(event) => void save(event)}>
      <label>Tag to describe<select aria-label="Tag to describe" value={edit?.tag.slug ?? ""} disabled={saving}
        onChange={(event) => {
          const tag = tags.find(({ slug }) => slug === event.target.value);
          setEdit(tag ? { tag, description: tag.description ?? "" } : null);
          setError("");
          setMessage("");
        }}>
        <option value="">Choose a tag</option>
        {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
      </select></label>
      {edit && <>
        <label>Description for {edit.tag.label}<textarea value={edit.description} maxLength={2000} rows={3} disabled={saving}
          onChange={(event) => setEdit({ ...edit, description: event.target.value })} /></label>
        <div className="director-actions">
          <button className="button" type="submit" disabled={saving || stale || edit.description.trim() === (edit.tag.description ?? "")}>
            Save description
          </button>
          {stale && current && <button className="button button--quiet" type="button" onClick={() => {
            setEdit({ ...edit, tag: current });
            setError("");
          }}>Use current version</button>}
        </div>
      </>}
    </form> : <p>Add a tag to a Library item to write its description.</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </details>;
}

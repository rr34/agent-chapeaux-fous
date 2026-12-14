import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { EditorFrame } from "./EditableItems";

export type LibraryTag = { slug: string; label: string; description: string | null };

export function LibraryTagEditor({ mode, tags, selectedTag, onTagsChanged, onClose }: {
  mode: "add" | "edit"; tags: LibraryTag[]; selectedTag: string;
  onTagsChanged: () => Promise<void>; onClose: () => void;
}) {
  const adding = mode === "add";
  const title = adding ? "Add tag" : "Edit tag descriptions";
  const [tag, setTag] = useState(() => adding ? undefined : tags.find(({ slug }) => slug === selectedTag));
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState(tag?.description ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const current = tags.find(({ slug }) => slug === tag?.slug);
  const stale = tag != null && current?.description !== tag.description;
  const canSave = !saving && (adding ? Boolean(label.trim()) : tag && !stale && description.trim() !== (tag.description ?? ""));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const text = description.trim() || null;
      const { tag: saved } = tag
        ? await api<{ tag: LibraryTag }>(`/api/content-tags/${encodeURIComponent(tag.slug)}`, {
          method: "PATCH", body: JSON.stringify({ previousDescription: tag.description, description: text }),
        })
        : await api<{ tag: LibraryTag }>("/api/content-tags", {
          method: "POST", body: JSON.stringify({ label, description: text }),
        });
      await onTagsChanged();
      if (adding) onClose();
      else {
        setTag(saved);
        setDescription(saved.description ?? "");
        setMessage(`Description saved for ${saved.label}.`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the tag.");
      if (caught instanceof ApiError && caught.status === 409) await onTagsChanged();
    } finally { setSaving(false); }
  }

  return <EditorFrame title={title} onClose={() => { if (!saving) onClose(); }}>
    <form onSubmit={(event) => void save(event)}>
      <header className="object-editor-heading"><h2>{title}</h2></header>
      {adding ? <label>Tag name<input autoFocus required maxLength={100} disabled={saving} value={label}
        onChange={(event) => setLabel(event.target.value)} /></label>
        : <label>Tag to describe<select autoFocus aria-label="Tag to describe" value={tag?.slug ?? ""} disabled={saving}
          onChange={(event) => {
            const next = tags.find(({ slug }) => slug === event.target.value);
            setTag(next);
            setDescription(next?.description ?? "");
            setError("");
            setMessage("");
          }}>
          <option value="">Choose a tag</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>}
      {(adding || tag) && <label>{tag ? `Description for ${tag.label}` : "Description (optional)"}
        <textarea value={description} maxLength={2000} rows={4} disabled={saving}
          onChange={(event) => setDescription(event.target.value)} /></label>}
      {stale && current && <div className="director-actions">
        <span role="status">The saved description changed.</span>
        <button className="button button--quiet" type="button" onClick={() => { setTag(current); setError(""); }}>Use current version</button>
      </div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <footer className="object-editor-actions">
        <button className="button button--quiet" type="button" disabled={saving} onClick={onClose}>Close</button>
        <button className="button" type="submit" disabled={!canSave}>{saving ? "Saving…" : adding ? "Add tag" : "Save description"}</button>
      </footer>
    </form>
  </EditorFrame>;
}

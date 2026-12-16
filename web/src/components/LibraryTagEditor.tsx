import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { EditorFrame } from "./EditableItems";

export type LibraryTagBrief = {
  description?: string;
  audience?: string;
  hooks?: string[];
  payoffs?: string[];
  keywords?: string[];
  search_guidance?: string;
};

export type LibraryTag = { slug: string; label: string; description: LibraryTagBrief | null };

const fields = [
  { key: "description", label: "Description", hint: "Overview and core topics", maxLength: 4000 },
  { key: "audience", label: "Audience", hint: "Who this is for", maxLength: 2000 },
  { key: "hooks", label: "Hooks", hint: "Openings or questions, one per line", maxLength: 10_020 },
  { key: "payoffs", label: "Payoffs", hint: "Answers or takeaways, one per line", maxLength: 10_020 },
  { key: "keywords", label: "Keywords", hint: "Search words or phrases, one per line", maxLength: 3630 },
  { key: "search_guidance", label: "Search guidance", hint: "Related concepts, selection criteria, and what to skip", maxLength: 4000 },
] as const;
type Draft = Record<keyof LibraryTagBrief, string>;

function draftFrom(brief?: LibraryTagBrief | null): Draft {
  return {
    description: brief?.description ?? "",
    audience: brief?.audience ?? "",
    hooks: brief?.hooks?.join("\n") ?? "",
    payoffs: brief?.payoffs?.join("\n") ?? "",
    keywords: brief?.keywords?.join("\n") ?? "",
    search_guidance: brief?.search_guidance ?? "",
  };
}

function briefFrom(draft: Draft): LibraryTagBrief {
  const lines = (text: string) => text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  return {
    description: draft.description.trim(), audience: draft.audience.trim(), hooks: lines(draft.hooks),
    payoffs: lines(draft.payoffs), keywords: lines(draft.keywords), search_guidance: draft.search_guidance.trim(),
  };
}

export function LibraryTagEditor({ mode, tags, selectedTag, onTagsChanged, onClose }: {
  mode: "add" | "edit"; tags: LibraryTag[]; selectedTag: string;
  onTagsChanged: () => Promise<void>; onClose: () => void;
}) {
  const adding = mode === "add";
  const title = adding ? "Add tag" : "Edit tag descriptions";
  const [tag, setTag] = useState(() => adding ? undefined : tags.find(({ slug }) => slug === selectedTag));
  const [label, setLabel] = useState("");
  const [draft, setDraft] = useState(() => draftFrom(tag?.description));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const current = tags.find(({ slug }) => slug === tag?.slug);
  const brief = briefFrom(draft);
  const stale = tag != null && (!current || JSON.stringify(current.description) !== JSON.stringify(tag.description));
  const changed = JSON.stringify(brief) !== JSON.stringify(briefFrom(draftFrom(tag?.description)));
  const canSave = !saving && (adding ? Boolean(label.trim()) : tag && !stale && changed);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { tag: saved } = tag
        ? await api<{ tag: LibraryTag }>(`/api/content-tags/${encodeURIComponent(tag.slug)}`, {
          method: "PATCH", body: JSON.stringify({ previousDescription: tag.description, description: brief }),
        })
        : await api<{ tag: LibraryTag }>("/api/content-tags", {
          method: "POST", body: JSON.stringify({ label, description: brief }),
        });
      await onTagsChanged();
      if (adding) onClose();
      else {
        setTag(saved);
        setDraft(draftFrom(saved.description));
        setMessage(`Description saved for ${saved.label}.`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the tag.");
      if (caught instanceof ApiError && caught.status === 409) await onTagsChanged();
    } finally { setSaving(false); }
  }

  function selectTag(next: LibraryTag | undefined) {
    setTag(next);
    setDraft(draftFrom(next?.description));
    setError("");
    setMessage("");
  }

  return <EditorFrame title={title} onClose={() => { if (!saving) onClose(); }}>
    <form onSubmit={(event) => void save(event)}>
      <header className="object-editor-heading"><h2>{title}</h2></header>
      {adding ? <label>Tag name<input autoFocus required maxLength={100} disabled={saving} value={label}
        onChange={(event) => setLabel(event.target.value)} /></label>
        : <label>Tag to describe<select autoFocus aria-label="Tag to describe" value={tag?.slug ?? ""} disabled={saving}
          onChange={(event) => selectTag(tags.find(({ slug }) => slug === event.target.value))}>
          <option value="">Choose a tag</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>}
      {(adding || tag) && fields.map(({ key, label, hint, maxLength }) => <label key={key}>{label}
        <textarea value={draft[key]} maxLength={maxLength} rows={key === "description" ? 4 : 2}
          disabled={saving} placeholder={hint}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
      {stale && current && <div className="director-actions">
        <span role="status">The saved description changed.</span>
        <button className="button button--quiet" type="button" onClick={() => selectTag(current)}>Use current version</button>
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

import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { EditorFrame } from "./EditableItems";

type HookPayoffPair = { hook: string; payoff: string };

export type LibraryTagBrief = {
  description?: string;
  audience?: string;
  hook_payoff_pairs?: HookPayoffPair[];
  keywords?: string[];
  search_guidance?: string;
};

export type LibraryTag = { tag_id: number; slug: string; label: string; description: LibraryTagBrief | null };

const keywordLimit = 100;

const fields = [
  { key: "description", label: "Description", hint: "Overview and core topics", maxLength: 4000 },
  { key: "audience", label: "Audience", hint: "Who this is for", maxLength: 2000 },
  { key: "keywords", label: "Keywords", hint: `Up to ${keywordLimit} search words or phrases, one per line`, maxLength: undefined },
  { key: "search_guidance", label: "Search guidance", hint: "Related concepts, selection criteria, and what to skip", maxLength: 4000 },
] as const;
type Draft = Record<typeof fields[number]["key"], string> & { hook_payoff_pairs: HookPayoffPair[] };

function draftFrom(brief?: LibraryTagBrief | null): Draft {
  return {
    description: brief?.description ?? "",
    audience: brief?.audience ?? "",
    hook_payoff_pairs: brief?.hook_payoff_pairs ?? [],
    keywords: brief?.keywords?.join("\n") ?? "",
    search_guidance: brief?.search_guidance ?? "",
  };
}

function briefFrom(draft: Draft): LibraryTagBrief {
  const lines = (text: string) => text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  return {
    description: draft.description.trim(), audience: draft.audience.trim(),
    hook_payoff_pairs: draft.hook_payoff_pairs
      .map(({ hook, payoff }) => ({ hook: hook.trim(), payoff: payoff.trim() }))
      .filter(({ hook, payoff }) => hook || payoff),
    keywords: lines(draft.keywords), search_guidance: draft.search_guidance.trim(),
  };
}

export function LibraryTagEditor({ mode, tags, selectedTag, onTagsChanged, onClose }: {
  mode: "add" | "edit"; tags: LibraryTag[]; selectedTag: string;
  onTagsChanged: () => Promise<void>; onClose: () => void;
}) {
  const adding = mode === "add";
  const title = adding ? "Add tag" : "Edit tag";
  const [tag, setTag] = useState(() => adding ? undefined : tags.find(({ slug }) => slug === selectedTag));
  const [label, setLabel] = useState(tag?.label ?? "");
  const [draft, setDraft] = useState(() => draftFrom(tag?.description));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const current = tags.find(({ slug }) => slug === tag?.slug);
  const brief = briefFrom(draft);
  const stale = tag != null && (!current || current.label !== tag.label
    || JSON.stringify(current.description) !== JSON.stringify(tag.description));
  const descriptionChanged = JSON.stringify(brief) !== JSON.stringify(briefFrom(draftFrom(tag?.description)));
  const nameChanged = label.trim() !== tag?.label;
  const canSave = !saving && Boolean(label.trim()) && (adding || (tag && !stale && (nameChanged || descriptionChanged)));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    if (brief.keywords && (brief.keywords.length > keywordLimit || brief.keywords.some((keyword) => keyword.length > 120))) {
      setError(`Enter up to ${keywordLimit} keywords or phrases, each at most 120 characters.`);
      return;
    }
    if (brief.hook_payoff_pairs?.some(({ hook, payoff }) => !hook || !payoff)) {
      setError("Complete both parts of each hook and payoff pair.");
      return;
    }
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { tag: saved } = tag
        ? await api<{ tag: LibraryTag }>(`/api/content-tags/${encodeURIComponent(tag.slug)}`, {
          method: "PATCH", body: JSON.stringify({
            ...(nameChanged && { label, previousLabel: tag.label }),
            ...(descriptionChanged && { previousDescription: tag.description, description: brief }),
          }),
        })
        : await api<{ tag: LibraryTag }>("/api/content-tags", {
          method: "POST", body: JSON.stringify({ label, description: brief }),
        });
      await onTagsChanged();
      if (adding) onClose();
      else {
        selectTag(saved);
        setMessage(`Tag saved: ${saved.label}.`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the tag.");
      if (caught instanceof ApiError && caught.status === 409) await onTagsChanged();
    } finally { setSaving(false); }
  }

  function editPair(index: number, field: keyof HookPayoffPair, value: string) {
    setDraft((current) => ({
      ...current,
      hook_payoff_pairs: current.hook_payoff_pairs.map((pair, position) => position === index ? { ...pair, [field]: value } : pair),
    }));
  }

  function selectTag(next: LibraryTag | undefined) {
    setTag(next);
    setLabel(next?.label ?? "");
    setDraft(draftFrom(next?.description));
    setError("");
    setMessage("");
  }

  return <EditorFrame title={title} onClose={() => { if (!saving) onClose(); }}>
    <form onSubmit={(event) => void save(event)}>
      <header className="object-editor-heading"><h2>{title}</h2></header>
      {!adding && <label>Tag to edit<select autoFocus value={tag?.slug ?? ""} disabled={saving}
          onChange={(event) => selectTag(tags.find(({ slug }) => slug === event.target.value))}>
          <option value="">Choose a tag</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>}
      {(adding || tag) && <label>Tag name<input autoFocus={adding} required maxLength={100} disabled={saving}
        value={label} onChange={(event) => setLabel(event.target.value)} /></label>}
      {tag && <p className="object-editor-note">Tag reference <code>@{tag.tag_id}</code></p>}
      {(adding || tag) && fields.map(({ key, label, hint, maxLength }) => <label key={key}>{label}
        <textarea value={draft[key]} maxLength={maxLength} rows={key === "description" ? 4 : 2}
          disabled={saving} placeholder={hint}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
      {(adding || tag) && <fieldset className="library-tag-pairs" disabled={saving}>
        <legend>Hook and payoff pairs</legend>
        <p className="object-editor-note">A payoff should fulfill its hook when possible.</p>
        {draft.hook_payoff_pairs.map((pair, index) => <div className="library-tag-pair" role="group" aria-label={`Pair ${index + 1}`} key={index}>
          <div className="object-editor-grid">
            <label>Hook<textarea rows={2} maxLength={500} value={pair.hook}
              onChange={(event) => editPair(index, "hook", event.target.value)} /></label>
            <label>Payoff<textarea rows={2} maxLength={500} value={pair.payoff}
              onChange={(event) => editPair(index, "payoff", event.target.value)} /></label>
          </div>
          <button className="button button--quiet" type="button" aria-label={`Remove pair ${index + 1}`}
            onClick={() => setDraft((current) => ({
              ...current, hook_payoff_pairs: current.hook_payoff_pairs.filter((_, position) => position !== index),
            }))}>Remove pair</button>
        </div>)}
        <button className="button button--quiet" type="button" disabled={draft.hook_payoff_pairs.length >= 20}
          onClick={() => setDraft((current) => ({
            ...current, hook_payoff_pairs: [...current.hook_payoff_pairs, { hook: "", payoff: "" }],
          }))}>Add pair</button>
      </fieldset>}
      {stale && current && <div className="director-actions">
        <span role="status">The saved tag changed.</span>
        <button className="button button--quiet" type="button" onClick={() => selectTag(current)}>Use current version</button>
      </div>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <footer className="object-editor-actions">
        <button className="button button--quiet" type="button" disabled={saving} onClick={onClose}>Close</button>
        <button className="button" type="submit" disabled={!canSave}>{saving ? "Saving…" : adding ? "Add tag" : "Save tag"}</button>
      </footer>
    </form>
  </EditorFrame>;
}

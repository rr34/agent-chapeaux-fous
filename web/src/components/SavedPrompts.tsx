import { useState, type FormEvent } from "react";
import { api } from "../api";
import { copyText } from "../clipboard";
import { useApi } from "../hooks";
import type { SelectedObjectCandidate } from "../types";
import { EditorFrame } from "./EditableItems";
import { objectSelectionKey } from "./ObjectSelectionContext";

type SavedReference = Pick<SelectedObjectCandidate, "mention" | "type" | "source" | "id" | "ref" | "display" | "occurrenceStartsAtUtc">;
type PromptContent = { title: string; text: string; selectedObjectCandidates: SavedReference[] };
type PromptSummary = { id: string; title: string; revision: number };
export type SavedPrompt = PromptSummary & PromptContent;
type PromptEditor = PromptContent & { id?: string; revision?: number };

const promptsPath = "/api/saved-prompts";

export function SavedPromptsDialog({ draftText, draftSelections, onInsert, onClose }: {
  draftText: string;
  draftSelections: SelectedObjectCandidate[];
  onInsert: (prompt: SavedPrompt) => void;
  onClose: () => void;
}) {
  const { data, loading, error: loadError, reload } = useApi<{ prompts: PromptSummary[] }>(promptsPath);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<PromptEditor | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const prompts = data?.prompts ?? [];
  const visible = prompts.filter(({ title }) => title.toLowerCase().includes(query.trim().toLowerCase()));

  async function perform(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function openPrompt(id: string, use: "edit" | "insert" | "copy") {
    void perform(async () => {
      const { prompt } = await api<{ prompt: SavedPrompt }>(`${promptsPath}/${id}`);
      if (use === "insert") onInsert(prompt);
      if (use === "edit") setEditing(prompt);
      if (use === "copy") {
        await copyText(prompt.text);
        setStatus("Prompt copied.");
      }
    }, "Could not open the saved prompt.");
  }

  function backToPrompts() {
    setEditing(null);
    setConfirmDelete(false);
    setError("");
    setStatus("");
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const { id, ...content } = editing;
    void perform(async () => {
      const { prompt } = await api<{ prompt: SavedPrompt }>(id ? `${promptsPath}/${id}` : promptsPath, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(content),
      });
      backToPrompts();
      setQuery("");
      setStatus(`Saved “${prompt.title}”.`);
      await reload();
    }, "Could not save the prompt.");
  }

  function remove() {
    if (!editing?.id) return;
    const { id, revision } = editing;
    void perform(async () => {
      await api(`${promptsPath}/${id}`, { method: "DELETE", body: JSON.stringify({ revision }) });
      backToPrompts();
      setStatus("Prompt deleted.");
      await reload();
    }, "Could not delete the prompt.");
  }

  return <EditorFrame title="Saved prompts" onClose={() => { if (!busy) onClose(); }}>
    <div className="saved-prompts">
      <header className="object-editor-heading">
        <h2>{editing ? (editing.id ? "Edit prompt" : "New prompt") : "Saved prompts"}</h2>
        <button type="button" className="button button--quiet" disabled={busy} onClick={onClose}>Close</button>
      </header>
      {editing ? <form onSubmit={save}>
        <label>Title<input autoFocus value={editing.title} maxLength={150} required disabled={busy}
          onChange={(event) => setEditing({ ...editing, title: event.target.value })} /></label>
        <label>Prompt<textarea rows={9} value={editing.text} required disabled={busy}
          onChange={(event) => setEditing({ ...editing, text: event.target.value })} /></label>
        {editing.selectedObjectCandidates.length > 0 && <fieldset className="saved-prompt-references">
          <legend>Saved references</legend>
          <ul>
            {editing.selectedObjectCandidates.map((reference) => <li key={objectSelectionKey(reference)}>
              <span>{reference.mention}</span>
              <button type="button" className="button button--quiet" disabled={busy}
                aria-label={`Remove ${reference.display} from this prompt`}
                onClick={() => setEditing({ ...editing, selectedObjectCandidates: editing.selectedObjectCandidates.filter(
                  (candidate) => objectSelectionKey(candidate) !== objectSelectionKey(reference),
                ) })}>Remove</button>
            </li>)}
          </ul>
        </fieldset>}
        {confirmDelete && <div className="saved-prompt-actions" role="alert">
          <span>Delete “{editing.title}”?</span>
          <button type="button" className="button button--danger" disabled={busy} onClick={remove}>Delete prompt</button>
          <button type="button" className="button button--quiet" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</button>
        </div>}
        <footer className="object-editor-actions">
          {editing.id && !confirmDelete && <button type="button" className="button button--quiet" disabled={busy}
            onClick={() => setConfirmDelete(true)}>Delete…</button>}
          <button type="button" className="button button--quiet" disabled={busy} onClick={backToPrompts}>Back</button>
          <button type="submit" className="button" disabled={busy || confirmDelete || !editing.title.trim() || !editing.text.trim()}>Save prompt</button>
        </footer>
      </form> : <>
        <div className="saved-prompt-actions">
          <input type="search" autoFocus aria-label="Search saved prompts" placeholder="Search saved prompts" value={query}
            onChange={(event) => setQuery(event.target.value)} />
          <button type="button" className="button" disabled={busy} onClick={() => {
            setEditing({ title: "", text: draftText, selectedObjectCandidates: draftSelections });
            setError("");
            setStatus("");
          }}>New prompt</button>
        </div>
        {loading && <p role="status">Loading prompts…</p>}
        {loadError != null && <div className="saved-prompt-actions">
          <p className="inline-error" role="alert">{loadError instanceof Error ? loadError.message : "Could not load prompts."}</p>
          <button type="button" className="button button--quiet" onClick={() => void reload()}>Retry</button>
        </div>}
        {!loading && loadError == null && visible.length === 0 && <p>{prompts.length ? "No matching prompts." : "No saved prompts yet."}</p>}
        {visible.length > 0 && <ul className="saved-prompt-list">
          {visible.map(({ id, title }) => <li key={id}>
            <strong>{title}</strong>
            <div className="saved-prompt-actions">
              <button type="button" className="button button--quiet" aria-label={`Copy ${title}`} disabled={busy} onClick={() => openPrompt(id, "copy")}>Copy</button>
              <button type="button" className="button button--quiet" aria-label={`Edit ${title}`} disabled={busy} onClick={() => openPrompt(id, "edit")}>Edit</button>
              <button type="button" className="button" aria-label={`Insert ${title}`} disabled={busy} onClick={() => openPrompt(id, "insert")}>Insert</button>
            </div>
          </li>)}
        </ul>}
      </>}
      {status && <p role="status">{status}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
  </EditorFrame>;
}

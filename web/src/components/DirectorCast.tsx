import { useEffect, useId, useRef, useState } from "react";
import { quotedCharacterText } from "../../../video/src/session-remotion/story-mentions.mjs";
import { api } from "../api";
import { useApi } from "../hooks";
import { uploadDirectorSource } from "../r2-multipart";

export type Character = {
  id: string; name: string; description: string | null; aliases: string[];
  iconFileId: number | null; revision: number; archived: boolean; system: boolean;
  quoteIcon?: boolean;
};

export function useDirectorCast(contentId: number) {
  return useApi<{ characters: Character[] }>(`/api/content-items/${contentId}/story/registry`);
}

export function matchesCharacter({ id, name, aliases }: Pick<Character, "id" | "name" | "aliases">, query: string) {
  const filter = query.normalize("NFKC").trim().toLowerCase();
  return [name, id, ...aliases].some((value) => value.normalize("NFKC").toLowerCase().includes(filter));
}

export function CharacterIcon({ character, previewUrl }: {
  character: Pick<Character, "name" | "iconFileId" | "quoteIcon">; previewUrl?: string;
}) {
  const url = character.quoteIcon ? undefined
    : previewUrl ?? (character.iconFileId ? `/api/files/${character.iconFileId}/download` : undefined);
  const [failedUrl, setFailedUrl] = useState<string>();
  const showImage = url && url !== failedUrl;
  return <span className={showImage ? "director-character-icon" : "director-character-icon director-character-icon--quote"} aria-hidden="true">
    {showImage ? <img src={url} alt="" loading={previewUrl ? "eager" : "lazy"} onError={() => setFailedUrl(url)} />
      : character.name.trim() ? quotedCharacterText(character.name.trim()) : "?"}
  </span>;
}

export function DirectorCastDialog({ path, characters, onSaved, onClose }: {
  path: string; characters: Character[]; onSaved: (character: Character) => void; onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Character | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedName, setSavedName] = useState("");
  const matches = characters.filter((character) => matchesCharacter(character, query));

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} className="director-cast-dialog" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
    <header className="director-cast-dialog-header">
      <h2 id={titleId}>Cast</h2>
      <button type="button" className="button button--quiet" disabled={busy} onClick={close}>Close</button>
    </header>
    {editing ? <>
      <button type="button" className="button button--quiet" disabled={busy} onClick={() => setEditing(null)}>Back to cast</button>
      <DirectorCharacterEditor path={path} character={editing === "new" ? undefined : editing}
        initialName={editing === "new" ? query.trim().slice(0, 150) : ""} onBusyChange={setBusy} onSaved={(character) => {
          onSaved(character);
          setSavedName(character.name);
          setQuery("");
          setEditing(null);
        }} />
    </> : <>
      <div className="director-actions">
        <label>Search cast<input type="search" value={query} autoFocus onChange={(event) => setQuery(event.target.value)} /></label>
        <button type="button" className="button" onClick={() => { setSavedName(""); setEditing("new"); }}>Add character</button>
      </div>
      {savedName && <p role="status">Saved {savedName}.</p>}
      {matches.length ? <ul className="director-cast-gallery" aria-label="Characters">
        {matches.map((character) => <li key={character.id}>
          <button type="button" className="director-cast-card" onClick={() => { setSavedName(""); setEditing(character); }}>
            <CharacterIcon character={character} />
            <strong>{character.name}</strong>
            {character.quoteIcon && <span>Quoted text</span>}
            {character.archived && <span>Archived</span>}
          </button>
        </li>)}
      </ul> : <p>{query.trim() ? "No characters match your search." : "Your cast is empty."}</p>}
    </>}
  </dialog>;
}

function characterKey(name: string) {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 100);
}

export function mergeCastCharacter(characters: Character[], saved: Character) {
  return [...characters.filter(({ id }) => id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
}

export function DirectorCharacterEditor({ path, character, initialName = "", onSaved, onBusyChange }: {
  path: string; character?: Character; initialName?: string; onSaved: (character: Character) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [name, setName] = useState(character?.name ?? initialName);
  const [key, setKey] = useState<string>();
  const [description, setDescription] = useState(character?.description ?? "");
  const [aliases, setAliases] = useState(character?.aliases.join("\n") ?? "");
  const [archived, setArchived] = useState(character?.archived ?? false);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [iconFileId, setIconFileId] = useState(character?.iconFileId ?? null);
  const [quoteIcon, setQuoteIcon] = useState(character?.quoteIcon ?? false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const iconHintId = useId();
  const iconFormatsId = useId();
  const uploadInput = useRef<HTMLInputElement>(null);
  const id = character?.id ?? key ?? characterKey(name);

  useEffect(() => {
    if (!file) { setPreviewUrl(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function save() {
    setBusy(true);
    onBusyChange?.(true);
    setFailure("");
    try {
      let icon = iconFileId;
      if (file && !quoteIcon) {
        const upload = await uploadDirectorSource(file, "icon", {
          onProgress: () => {}, signal: new AbortController().signal,
        });
        icon = upload.fileId;
        setIconFileId(icon);
        setFile(null);
        if (uploadInput.current) uploadInput.current.value = "";
      }
      const { entries } = await api<{ entries: Character[] }>(`${path}/registry`, {
        method: "PUT", body: JSON.stringify({ kind: "characters", entries: [{
          id, revision: character?.revision ?? 0, name: name.trim(), description: description.trim(),
          aliases: aliases.split(/\r?\n/u).map((alias) => alias.trim()).filter(Boolean), iconFileId: icon, quoteIcon, archived,
        }] }),
      });
      onSaved(entries[0]);
    } catch (caught) { setFailure(String(caught)); }
    finally { setBusy(false); onBusyChange?.(false); }
  }

  return <form className="director-story-character-editor" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="director-character-edit-preview">
      <CharacterIcon character={{ name, iconFileId, quoteIcon }} previewUrl={previewUrl} />
      <label>Name<input type="text" value={name} required maxLength={150} disabled={busy}
        onChange={(event) => setName(event.target.value)} /></label>
    </div>
    {character ? <span className="object-editor-note">Character key · {id}</span>
      : <label>Character key<input type="text" value={id} required maxLength={100} pattern={"[a-z0-9][a-z0-9_\\-]*"}
        disabled={busy} onChange={(event) => setKey(event.target.value)} /></label>}
    <label>Aliases · one per line<textarea rows={3} value={aliases} disabled={busy}
      onChange={(event) => setAliases(event.target.value)} /></label>
    <label>Description<textarea rows={2} maxLength={2000} value={description} disabled={busy}
      onChange={(event) => setDescription(event.target.value)} /></label>
    <label className="object-editor-check">
      <input type="checkbox" checked={quoteIcon} disabled={busy} aria-describedby={iconHintId}
        onChange={(event) => setQuoteIcon(event.target.checked)} /> Use quoted text as the icon
    </label>
    <div className="director-actions">
      <label>Upload icon<input ref={uploadInput} type="file" accept="image/svg+xml,.svg,.png,.jpg,.jpeg,.webp"
        aria-describedby={quoteIcon ? iconHintId : iconFormatsId} disabled={busy || quoteIcon}
        onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      <label>Existing icon file ID<input type="number" min={1} value={iconFileId ?? ""} aria-describedby={quoteIcon ? iconHintId : iconFormatsId}
        disabled={busy || quoteIcon || Boolean(file)}
        onChange={(event) => setIconFileId(event.target.value ? Number(event.target.value) : null)} /></label>
      {(file || iconFileId) && <button type="button" className="button button--quiet" disabled={busy || quoteIcon} onClick={() => {
        setFile(null);
        setIconFileId(null);
        if (uploadInput.current) uploadInput.current.value = "";
      }}>Remove icon</button>}
    </div>
    <span className="object-editor-note" id={iconHintId}>
      Caption popups show the linked phrase in quotes when a character has no image or uses quoted text.
      {quoteIcon && iconFileId && " The linked image is kept for later."}
    </span>
    {!quoteIcon && <span className="object-editor-note" id={iconFormatsId}>
      For best results, use a square SVG or a 512 × 512 px image with a transparent background.
      SVG, PNG, JPEG, and WebP are supported up to 20 MiB.
    </span>}
    {character && !character.system && <label className="object-editor-check">
      <input type="checkbox" checked={archived} disabled={busy} onChange={(event) => setArchived(event.target.checked)} /> Archived
    </label>}
    <div className="director-actions">
      <button type="submit" className="button" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save character"}</button>
    </div>
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </form>;
}

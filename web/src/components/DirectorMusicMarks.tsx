import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { formatDirectorTime, parseDirectorTime } from "../director-time";

type Mark = { id: string; type: string; ms: number };
type MarkType = { id: string; name: string; key: string };
type MarkSheet = { trackId: number | null; revision: number; types: MarkType[]; marks: Mark[] };
const pageSize = 30;

export function DirectorMusicMarks({ contentId, fileId, onSaved }: { contentId: number; fileId: number; onSaved: () => Promise<void> }) {
  const path = `/api/content-items/${contentId}/story/marks/${fileId}`;
  const draftKey = `director-music-marks:${fileId}`;
  const { data, error, reload, setData } = useApi<MarkSheet>(path);
  const [sheet, setSheet] = useState<MarkSheet | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [page, setPage] = useState(0);
  const [focused, setFocused] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const pads = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!data || sheet) return;
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as MarkSheet | null;
      if (draft?.revision === data.revision && draft.trackId === data.trackId) {
        setSheet(draft);
        setDirty(true);
        return;
      }
      if (draft) setFailure("A saved version replaced this tab’s draft.");
    } catch { /* Marks remain editable without session storage. */ }
    setSheet(data);
  }, [data, draftKey, sheet]);

  useEffect(() => {
    if (!dirty || !sheet) return;
    try { sessionStorage.setItem(draftKey, JSON.stringify(sheet)); }
    catch { /* Saving to Director remains available. */ }
  }, [dirty, draftKey, sheet]);

  useEffect(() => {
    function removed(event: Event) {
      if ((event as CustomEvent<number>).detail !== fileId) return;
      setSheet(null);
      setData(null);
      setNotice("");
      setDirty(false);
      try { sessionStorage.removeItem(draftKey); } catch { /* The track was already deleted. */ }
      void reload();
    }
    window.addEventListener("director-marks-deleted", removed);
    return () => window.removeEventListener("director-marks-deleted", removed);
  }, [fileId, draftKey, reload, setData]);

  function drop(type: string) {
    if (!player.current || !sheet || busy) return;
    if (sheet.marks.length >= 10_000) {
      setFailure("This track already has 10,000 marks.");
      return;
    }
    const marker = { id: crypto.randomUUID(), type, ms: Math.round(player.current.currentTime * 1000) };
    setLastId(marker.id);
    setSheet((current) => current && { ...current, marks: [...current.marks, marker] });
    setDirty(true);
    setNotice("");
  }

  async function save() {
    if (!sheet) return;
    setBusy(true);
    setFailure("");
    try {
      const saved = await api<MarkSheet>(path, { method: "PUT", body: JSON.stringify(sheet) });
      setData(saved);
      setSheet(saved);
      setDirty(false);
      try { sessionStorage.removeItem(draftKey); } catch { /* Already saved to Director. */ }
      setNotice(`Saved ${saved.marks.length} marks.`);
      window.dispatchEvent(new CustomEvent("director-marks-saved", { detail: fileId }));
      void onSaved();
    } catch (caught) { setFailure(String(caught)); }
    finally { setBusy(false); }
  }

  const marks = [...(sheet?.marks ?? [])].sort((a, b) => a.ms - b.ms);
  const finalPage = Math.max(0, Math.ceil(marks.length / pageSize) - 1);
  const shownPage = Math.min(page, finalPage);
  const latest = sheet?.marks.find(({ id }) => id === lastId);
  const typeNames = new Map(sheet?.types.map(({ id, name }) => [id, name]));
  return <details className="director-music-marks">
    <summary>Music marks{sheet ? ` · ${marks.length}` : ""}</summary>
    <audio ref={player} controls preload="metadata" src={`/api/files/${fileId}/preview`} />
    {sheet && <div className="director-music-pads" ref={pads} tabIndex={0}
      onFocus={(event) => { if (event.currentTarget === event.target) setFocused(true); }}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.repeat || event.altKey || event.ctrlKey || event.metaKey || busy) return;
        const music = player.current;
        if (event.code === "Space" && music) {
          event.preventDefault();
          if (music.paused) void music.play().catch((caught) => setFailure(String(caught)));
          else music.pause();
          return;
        }
        const type = sheet.types.find(({ key }) => key && key === event.key.toLowerCase());
        if (type) {
          event.preventDefault();
          drop(type.id);
        }
      }}>
      <div className="director-actions">
        <button type="button" className="button button--quiet" onClick={() => pads.current?.focus()}>Focus mark keys</button>
        {sheet.types.map(({ id, name, key }) => <button key={id} type="button" disabled={busy}
          className="button button--quiet" onClick={() => { drop(id); pads.current?.focus(); }}>
          {key && <kbd>{key.toUpperCase()}</kbd>} {name}
        </button>)}
      </div>
      <p>{focused ? "Mark keys active. Space plays or pauses." : "Focus the mark keys to tap along while the music plays."}
        {latest && ` Last mark: ${typeNames.get(latest.type)} at ${formatDirectorTime(latest.ms)}.`}</p>
    </div>}
    {sheet && <details>
      <summary>Edit mark types</summary>
      {sheet.types.map((type) => <div className="director-actions" key={type.id}>
        <label>Name <input value={type.name} maxLength={60} disabled={busy} onChange={(event) => {
          setSheet({ ...sheet, types: sheet.types.map((entry) => entry.id === type.id ? { ...entry, name: event.target.value } : entry) });
          setDirty(true);
        }} /></label>
        <label>Key <input value={type.key} size={2} maxLength={1} disabled={busy} onChange={(event) => {
          const key = event.target.value.toLowerCase().replace(/[^a-z0-9]/g, "");
          setSheet({ ...sheet, types: sheet.types.map((entry) => entry.id === type.id ? { ...entry, key }
            : key && entry.key === key ? { ...entry, key: "" } : entry) });
          setDirty(true);
        }} /></label>
        <button type="button" className="button button--quiet" disabled={busy || sheet.types.length === 1 || marks.some((mark) => mark.type === type.id)}
          onClick={() => {
            setSheet({ ...sheet, types: sheet.types.filter(({ id }) => id !== type.id) });
            setDirty(true);
          }}>Remove type</button>
      </div>)}
      <button type="button" className="button button--quiet" disabled={busy || sheet.types.length >= 36} onClick={() => {
        setSheet({ ...sheet, types: [...sheet.types, { id: crypto.randomUUID(), name: "Custom mark", key: "" }] });
        setDirty(true);
      }}>Add mark type</button>
    </details>}
    {sheet && marks.length > 0 && <details>
      <summary>Review marks</summary>
      <ul className="director-mark-list">
        {marks.slice(shownPage * pageSize, (shownPage + 1) * pageSize).map((mark) => <li key={mark.id}>
          <button type="button" className="button button--quiet" onClick={() => {
            if (player.current) player.current.currentTime = mark.ms / 1000;
          }}>Go to {formatDirectorTime(mark.ms)}</button>
          <select aria-label="Mark type" value={mark.type} disabled={busy} onChange={(event) => {
            setSheet({ ...sheet, marks: sheet.marks.map((entry) => entry.id === mark.id ? { ...entry, type: event.target.value } : entry) });
            setDirty(true);
          }}>{sheet.types.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
          <input aria-label="Mark timestamp" key={mark.ms} defaultValue={formatDirectorTime(mark.ms)} disabled={busy} onBlur={(event) => {
            const ms = parseDirectorTime(event.target.value);
            if (Number.isFinite(ms) && ms >= 0 && ms <= (player.current?.duration || 86400) * 1000) {
              if (ms !== mark.ms) {
                setSheet({ ...sheet, marks: sheet.marks.map((entry) => entry.id === mark.id ? { ...entry, ms } : entry) });
                setDirty(true);
              }
              event.target.value = formatDirectorTime(ms);
            } else event.target.value = formatDirectorTime(mark.ms);
          }} />
          <button type="button" className="button button--quiet" disabled={busy} onClick={() => {
            setSheet({ ...sheet, marks: sheet.marks.filter(({ id }) => id !== mark.id) });
            setDirty(true);
          }}>Remove</button>
        </li>)}
      </ul>
      {finalPage > 0 && <div className="director-actions">
        <button type="button" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)}>Previous</button>
        <span>Page {shownPage + 1} of {finalPage + 1}</span>
        <button type="button" disabled={shownPage === finalPage} onClick={() => setPage(shownPage + 1)}>Next</button>
      </div>}
    </details>}
    <div className="director-actions">
      <button type="button" className="button button--quiet" disabled={!dirty || busy} onClick={() => void save()}>Save music marks</button>
      {dirty && <span>Unsaved marks</span>}
      {notice && <span role="status">{notice}</span>}
    </div>
    {(failure || error != null) && <p className="inline-error" role="alert">{failure || String(error)}
      <button type="button" className="button button--quiet" onClick={() => {
        try { sessionStorage.removeItem(draftKey); } catch { /* Reload from Director. */ }
        setData(null); setSheet(null); setDirty(false); setFailure(""); void reload();
      }}>Reload saved marks</button>
    </p>}
  </details>;
}

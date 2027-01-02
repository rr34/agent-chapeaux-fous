import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { formatDirectorTime, parseDirectorTime } from "../director-time";
import { clockAudioAnchors, maxMusicMarkTypes, withClockAnchorTypes } from "../../../video/src/session-remotion/clock-social.mjs";

type Mark = { id: string; type: string; ms: number };
type MarkType = { id: string; name: string; key: string };
type MarkSheet = { trackId: number | null; revision: number; types: MarkType[]; marks: Mark[] };
const pageSize = 30;

const badgeWidth = 22;
const badgeGap = 4;
const badgeRowHeight = 24;

function badgeLeft(width: number, fraction: number) {
  return Math.max(0, Math.min(width - badgeWidth, fraction * width - badgeWidth / 2));
}

const MusicMarkTimeline = memo(function MusicMarkTimeline({ marks, types, duration, lastId, selectedId, busy, onMove, onSelect }: {
  marks: Mark[]; types: MarkType[]; duration: number; lastId: string | null; selectedId: string | null;
  busy: boolean; onMove: (id: string, ms: number) => void; onSelect: (id: string, ms: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ pointerId: number; x: number; width: number; ms: number; didDrag: boolean } | null>(null);
  const [drag, setDrag] = useState<{ id: string; ms: number } | null>(null);
  useEffect(() => {
    if (!track.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(track.current);
    return () => observer.disconnect();
  }, []);

  const { markers, rows } = useMemo(() => {
    const typeById = new Map(types.map((type, index) => [type.id, { ...type, color: index % 5 }]));
    const rightEdges: number[] = [];
    const markers = width > 0 && duration > 0 ? marks.map((mark) => {
      const fraction = Math.min(1, mark.ms / duration);
      const left = badgeLeft(width, fraction);
      const firstOpenRow = rightEdges.findIndex((right) => left >= right + badgeGap);
      const row = firstOpenRow === -1 ? rightEdges.length : firstOpenRow;
      rightEdges[row] = left + badgeWidth;
      const type = typeById.get(mark.type);
      return { id: mark.id, ms: mark.ms, fraction, left, top: row * badgeRowHeight, color: type?.color,
        letter: (type?.key || Array.from(type?.name.trim() || "•")[0]).toUpperCase(),
        label: `${type?.name || "Mark"} at ${formatDirectorTime(mark.ms)}` };
    }) : [];
    return { markers, rows: rightEdges.length };
  }, [duration, marks, types, width]);

  function dragTime(event: PointerEvent<HTMLButtonElement>) {
    const start = gesture.current;
    if (!start || start.pointerId !== event.pointerId) return null;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) >= 2) start.didDrag = true;
    return Math.abs(dx) < 2 ? start.ms : Math.max(0, Math.min(duration, Math.round(start.ms + dx * duration / start.width)));
  }

  function clearDrag(event: PointerEvent<HTMLButtonElement>) {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
    setDrag(null);
  }

  return <div ref={track} className="director-music-mark-timeline" role="group" aria-label="Music marks timeline">
    <div className="director-music-mark-ticks" aria-hidden="true">
      {markers.map(({ id, fraction, color }) => <span key={id} data-color={color} data-latest={id === lastId}
        className="director-music-mark-tick" style={{ left: `${100 * (drag?.id === id ? drag.ms / duration : fraction)}%` }} />)}
    </div>
    {rows > 0 && <div className="director-music-badge-scroll">
      <div className="director-music-badges" style={{ height: rows * badgeRowHeight }}>
        {markers.map(({ id, ms, left, top, color, letter, label }) => <button
          key={id} type="button" disabled={busy} data-color={color} data-latest={id === lastId} data-dragging={drag?.id === id}
          className="director-music-mark-badge" style={{ left: drag?.id === id ? badgeLeft(width, drag.ms / duration) : left, top }}
          aria-label={label} aria-pressed={selectedId === id} title={drag?.id === id ? formatDirectorTime(drag.ms) : label}
          onClick={(event) => { if (event.detail === 0) onSelect(id, ms); }}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || gesture.current) return;
            const trackWidth = track.current?.getBoundingClientRect().width;
            if (!trackWidth) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            gesture.current = { pointerId: event.pointerId, x: event.clientX, width: trackWidth, ms, didDrag: false };
            setDrag({ id, ms });
          }}
          onPointerMove={(event) => {
            const moved = dragTime(event);
            if (moved !== null) setDrag({ id, ms: moved });
          }}
          onPointerUp={(event) => {
            const moved = dragTime(event);
            if (moved === null) return;
            const didDrag = gesture.current?.didDrag;
            clearDrag(event);
            if (!didDrag) onSelect(id, ms);
            else if (moved !== ms) onMove(id, moved);
          }}
          onPointerCancel={clearDrag} onLostPointerCapture={clearDrag}>{letter}</button>)}
      </div>
    </div>}
  </div>;
});

const noMarks: Mark[] = [];
const noTypes: MarkType[] = [];

export function DirectorMusicMarks({ contentId, fileId, onSaved, allowImport = false }: { contentId: number; fileId: number; onSaved: () => Promise<void>; allowImport?: boolean }) {
  const path = `/api/content-items/${contentId}/story/marks/${fileId}`;
  const draftKey = `director-music-marks:${fileId}`;
  const { data, error, reload, setData } = useApi<MarkSheet>(path);
  const [sheet, setSheet] = useState<MarkSheet | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<{ id: string } | null>(null);
  const [marking, setMarking] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(1);
  const markModeStatus = useId();
  const player = useRef<HTMLAudioElement>(null);
  const pads = useRef<HTMLDivElement>(null);
  const markModeButton = useRef<HTMLButtonElement>(null);
  const review = useRef<HTMLDetailsElement>(null);
  const selectedRow = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!data || sheet) return;
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as MarkSheet | null;
      if (draft?.revision === data.revision && draft.trackId === data.trackId) {
        setSheet({ ...draft, types: withClockAnchorTypes(draft.types) });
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
      setSelection(null);
      try { sessionStorage.removeItem(draftKey); } catch { /* The track was already deleted. */ }
      void reload();
    }
    window.addEventListener("director-marks-deleted", removed);
    return () => window.removeEventListener("director-marks-deleted", removed);
  }, [fileId, draftKey, reload, setData]);

  function drop(type: string) {
    if (!player.current || !duration || !sheet || busy) return;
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

  function togglePlayback() {
    const music = player.current;
    if (!music) return;
    if (music.paused) void music.play().catch((caught) => setFailure(String(caught)));
    else music.pause();
  }

  function setMusicDuration(music: HTMLAudioElement) {
    setDuration(Number.isFinite(music.duration) ? Math.round(music.duration * 1000) : 0);
  }

  const seek = useCallback((ms: number) => {
    if (!player.current) return;
    player.current.currentTime = ms / 1000;
    setPosition(ms);
  }, []);

  const moveMark = useCallback((id: string, ms: number) => {
    setSheet((current) => current && { ...current, marks: current.marks.map((mark) => mark.id === id ? { ...mark, ms } : mark) });
    setDirty(true);
    setNotice("");
  }, []);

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

  async function importMarks(file: File) {
    if (!sheet) return;
    setFailure("");
    try {
      if (file.size > 1024 * 1024) throw new Error("Choose a music mark JSON file up to 1 MiB.");
      const parsed = JSON.parse(await file.text()) as Pick<MarkSheet, "types" | "marks">;
      if (!Array.isArray(parsed.types) || !Array.isArray(parsed.marks)
        || parsed.types.some((type) => !type || typeof type.id !== "string" || typeof type.name !== "string" || typeof type.key !== "string")
        || parsed.marks.some((mark) => !mark || typeof mark.id !== "string" || typeof mark.type !== "string" || !Number.isSafeInteger(mark.ms))) {
        throw new Error("Provide music mark JSON with types and marks arrays.");
      }
      const types = withClockAnchorTypes(parsed.types);
      if (types.length > maxMusicMarkTypes) throw new Error(`Use up to ${maxMusicMarkTypes} mark types, including the three music anchors.`);
      setSheet({ ...sheet, types, marks: parsed.marks });
      setSelection(null);
      setDirty(true);
      setNotice("Imported into the draft. Save music marks to use them.");
    } catch (error) { setFailure(String(error)); }
  }

  const storedMarks = sheet?.marks ?? noMarks;
  const marks = useMemo(() => [...storedMarks].sort((a, b) => a.ms - b.ms), [storedMarks]);
  const selectMark = useCallback((id: string, ms: number) => {
    const index = marks.findIndex((mark) => mark.id === id);
    if (index < 0) return;
    seek(ms);
    setPage(Math.floor(index / pageSize));
    setSelection({ id });
  }, [marks, seek]);
  useLayoutEffect(() => {
    if (!selection || !review.current || !selectedRow.current) return;
    review.current.open = true;
    selectedRow.current.focus({ preventScroll: true });
    selectedRow.current.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selection]);

  const finalPage = Math.max(0, Math.ceil(marks.length / pageSize) - 1);
  const shownPage = Math.min(page, finalPage);
  const latest = sheet?.marks.find(({ id }) => id === lastId);
  const latestType = sheet?.types.find(({ id }) => id === latest?.type);
  const progress = duration ? Math.min(position, duration) / duration * 100 : 0;
  return <details className="director-music-marks" onToggle={(event) => { if (!event.currentTarget.open) setMarking(false); }}>
    <summary>Music marks{sheet ? ` · ${marks.length}` : ""}</summary>
    <audio ref={player} preload="metadata" src={`/api/files/${fileId}/preview`}
      onLoadedMetadata={(event) => setMusicDuration(event.currentTarget)}
      onDurationChange={(event) => setMusicDuration(event.currentTarget)}
      onTimeUpdate={(event) => setPosition(Math.round(event.currentTarget.currentTime * 1000))}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onError={() => setFailure("Could not load the source audio.")} />
    <div className="director-music-pads" data-marking={marking} ref={pads} tabIndex={-1}
      role="group" aria-label="Music playback and marking" aria-describedby={marking ? markModeStatus : undefined}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMarking(false); }}
      onKeyDown={(event) => {
        if (!marking || !sheet || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Escape") {
          event.preventDefault();
          setMarking(false);
          markModeButton.current?.focus();
          return;
        }
        if (event.code === "Space" && (event.target === event.currentTarget || event.target instanceof HTMLInputElement)) {
          event.preventDefault();
          if (!event.repeat) togglePlayback();
          return;
        }
        const type = sheet.types.find(({ key }) => key && key === event.key.toLowerCase());
        if (type) {
          event.preventDefault();
          if (!event.repeat) drop(type.id);
        }
      }}>
      <div className="director-music-transport">
        <button type="button" className="button button--quiet" onClick={() => {
          togglePlayback();
          if (marking) pads.current?.focus();
        }}>{playing ? "Pause" : "Play"}</button>
        <span className="director-music-position">{formatDirectorTime(position)} / {duration ? formatDirectorTime(duration) : "–:––"}</span>
        <label className="director-music-volume">Volume
          <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(event) => {
            const value = event.target.valueAsNumber;
            if (player.current) player.current.volume = value;
            setVolume(value);
          }} />
        </label>
      </div>
      <div className="director-music-playback" style={{ "--music-progress": `${progress}%` } as CSSProperties}>
        <input className="director-music-seek" aria-label="Music playback position"
          aria-valuetext={`${formatDirectorTime(position)} of ${formatDirectorTime(duration)}`}
          type="range" min={0} max={duration || 1} step={1} value={Math.min(position, duration)} disabled={!duration}
          onChange={(event) => seek(event.target.valueAsNumber)} />
        <MusicMarkTimeline marks={marks} types={sheet?.types ?? noTypes} duration={duration} lastId={lastId}
          selectedId={selection?.id ?? null} busy={busy} onMove={moveMark} onSelect={selectMark} />
      </div>
      {sheet && <>
        <div className="director-music-mark-mode">
          <button type="button" ref={markModeButton} className={marking ? "button button--quiet" : "button"}
            disabled={!duration || busy} onClick={() => {
              setMarking(!marking);
              if (!marking) pads.current?.focus();
            }}>{marking ? "Stop marking" : "Start marking"}</button>
          <p id={markModeStatus} role="status">
            {marking ? <><strong>Marking active</strong><span>Use the keys below. Space plays or pauses. Esc stops marking.</span></>
              : <span>{duration ? "Start marking to enable keyboard shortcuts." : "Waiting for the audio duration…"}</span>}
          </p>
        </div>
        <div className="director-actions">
          {sheet.types.map(({ id, name, key }, index) => <button key={id} type="button" disabled={!duration || busy}
            className="button button--quiet" data-color={index % 5} onClick={() => {
              drop(id);
              if (marking) pads.current?.focus();
            }}>
            {key && <kbd>{key.toUpperCase()}</kbd>} {name}
          </button>)}
        </div>
        <p className="director-music-last" role="status">{latest && `Last mark: ${latestType?.name || "Mark"} at ${formatDirectorTime(latest.ms)}.`}</p>
      </>}
    </div>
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
        <button type="button" className="button button--quiet" disabled={busy || Object.hasOwn(clockAudioAnchors, type.id)
          || sheet.types.length === 1 || marks.some((mark) => mark.type === type.id)}
          onClick={() => {
            setSheet({ ...sheet, types: sheet.types.filter(({ id }) => id !== type.id) });
            setDirty(true);
          }}>Remove type</button>
      </div>)}
      <button type="button" className="button button--quiet" disabled={busy || sheet.types.length >= maxMusicMarkTypes} onClick={() => {
        setSheet({ ...sheet, types: [...sheet.types, { id: crypto.randomUUID(), name: "Custom mark", key: "" }] });
        setDirty(true);
      }}>Add mark type</button>
    </details>}
    {sheet && marks.length > 0 && <details ref={review}>
      <summary>Review marks</summary>
      <ul className="director-mark-list">
        {marks.slice(shownPage * pageSize, (shownPage + 1) * pageSize).map((mark) => <li key={mark.id}
          ref={selection?.id === mark.id ? selectedRow : undefined} data-selected={selection?.id === mark.id} tabIndex={-1}>
          <button type="button" className="button button--quiet" onClick={() => seek(mark.ms)}>Go to {formatDirectorTime(mark.ms)}</button>
          <select aria-label="Mark type" value={mark.type} disabled={busy} onChange={(event) => {
            setSheet({ ...sheet, marks: sheet.marks.map((entry) => entry.id === mark.id ? { ...entry, type: event.target.value } : entry) });
            setDirty(true);
          }}>{sheet.types.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
          <input aria-label="Mark timestamp" key={mark.ms} defaultValue={formatDirectorTime(mark.ms)} disabled={busy} onBlur={(event) => {
            const ms = parseDirectorTime(event.target.value);
            if (Number.isFinite(ms) && ms >= 0 && ms <= (player.current?.duration || 86400) * 1000) {
              if (ms !== mark.ms) moveMark(mark.id, ms);
              event.target.value = formatDirectorTime(ms);
            } else event.target.value = formatDirectorTime(mark.ms);
          }} />
          <button type="button" className="button button--quiet" disabled={busy} onClick={() => {
            setSheet({ ...sheet, marks: sheet.marks.filter(({ id }) => id !== mark.id) });
            setDirty(true);
            setNotice("");
            if (selection?.id === mark.id) {
              setSelection(null);
              if (marks.length > 1) review.current?.querySelector("summary")?.focus();
              else pads.current?.focus();
            }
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
      {allowImport && <label>Import music marks (JSON)<input type="file" accept=".json,application/json" disabled={!sheet || busy}
        onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void importMarks(file); }} /></label>}
      <button type="button" className="button button--quiet" disabled={!dirty || busy} onClick={() => void save()}>Save music marks</button>
      {dirty && <span>Unsaved marks</span>}
      {notice && <span role="status">{notice}</span>}
    </div>
    {(failure || error != null) && <p className="inline-error" role="alert">{failure || String(error)}
      <button type="button" className="button button--quiet" onClick={() => {
        try { sessionStorage.removeItem(draftKey); } catch { /* Reload from Director. */ }
        setData(null); setSheet(null); setDirty(false); setSelection(null); setFailure(""); void reload();
      }}>Reload saved marks</button>
    </p>}
  </details>;
}

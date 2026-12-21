import { formatDirectorTime, normalizeDirectorTime, parseDirectorTime } from "../director-time";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { useApi } from "../hooks";
import { speechWordText, type SpeechSegment as TimedSpeechSegment } from "../director-speech-time";

export type DirectorTrack = {
  id: number;
  kind: "keyboard" | "chat" | "terminal" | "text" | "speech" | "audio_analysis" | "screen_ocr" | "music_marks";
  label: string;
  fileId: number | null;
  originalFilename: string | null;
  byteSize: number | null;
  durationMs: number | null;
  revision: number;
  timingRevision?: number | null;
  analysisJobId?: number;
  analysisTool?: string;
};
export type DirectorTrackList = { tracks: DirectorTrack[]; hasMore: boolean };
type KeyboardWindow = { app: string | null; title: string | null };
type TranscriptWindow = KeyboardWindow & { handle?: number; processId?: number; titleContains?: string };
type WindowReference = { keyboardTrackId: number; windowKey: string; titleContains?: string };
type CapturedWindow = WindowReference & { label: string; window: TranscriptWindow; titles?: (string | null)[] };
type TranscriptFocus = { keyboardTrackId: number; window: TranscriptWindow };
type PrivacyRange = { startUs: number; endUs: number };
type KeyboardPrivacy = { excludeMessaging: boolean; windows: KeyboardWindow[]; ranges: PrivacyRange[] };
const emptyPrivacy: KeyboardPrivacy = { excludeMessaging: false, windows: [], ranges: [] };
const windowName = ({ app, title }: KeyboardWindow) => title && app && title !== app ? `${title} · ${app}` : title || app || "Untitled window";
const windowKey = ({ app, title }: KeyboardWindow) => JSON.stringify([app, title]);
const keyboardTime = (us: number) => formatDirectorTime(us / 1000);

export type TrackDetails = DirectorTrack & {
  originalText: string | null;
  data: {
    text?: string; startUs?: number | null; endUs?: number | null; lastUs?: number; eventCount?: number;
    windows?: KeyboardWindow[]; privacy?: KeyboardPrivacy;
    focus?: TranscriptFocus;
    textEntries?: { id: number; startUs: number; endUs: number; text: string; boundary: string;
      issues: string[]; window: KeyboardWindow | null; edited?: boolean; keyTimes?: number[];
      replay?: [time: number, index: number, remove: number, insert?: string][] }[];
    terminalHistory?: { id: number; enterUs: number | null }[];
    segments?: TimedSpeechSegment[];
  };
};

const textSourceKinds = { text: "Plain text", chat: "Chat transcript", terminal: "Terminal transcript", keyboard: "Keyboard capture" };
export type TextSourceKind = keyof typeof textSourceKinds;
export const trackKinds = { ...textSourceKinds, speech: "Audio transcript", audio_analysis: "Audio analysis", screen_ocr: "Screen text", music_marks: "Music marks" };
function errorMessage(error: unknown) { return error instanceof Error ? error.message : "The request failed."; }

export function DirectorRow({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return <section className="director-row">
    <header><h3>{title}</h3>{detail && <span>{detail}</span>}</header>
    <div className="director-row-body">{children}</div>
  </section>;
}

export function DirectorTrackTitle({ endpoint, track, onRenamed, onConflict }: {
  endpoint: string; track: DirectorTrack; onRenamed: (id: number, title: string) => void; onConflict: () => void;
}) {
  const [draft, setDraft] = useState<{ title: string; previousLabel: string; revision: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (draft == null && restoreFocus.current) {
      restoreFocus.current = false;
      button.current?.focus();
    }
  }, [draft]);

  function close() {
    restoreFocus.current = true;
    setDraft(null);
    setError("");
  }

  if (draft == null) return <button ref={button} type="button" className="director-track-title" title="Edit title"
    aria-label={`Edit title for ${track.label || `track #${track.id}`}`}
    onClick={() => setDraft({ title: track.label, previousLabel: track.label, revision: track.revision })}>
    <span>{track.label || "Untitled track"}</span>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="m10.75 2.25 3 3L6 13l-4 1 1-4 7.75-7.75Zm-1.5 1.5 3 3" />
    </svg>
  </button>;

  return <form className="director-track-title-form" onKeyDown={(event) => {
    if (event.key === "Escape" && !busy) {
      event.preventDefault();
      close();
    }
  }} onSubmit={async (event) => {
    event.preventDefault();
    const label = draft.title.trim();
    if (busy || !label) return;
    if (label === draft.previousLabel) { close(); return; }
    setBusy(true);
    setError("");
    try {
      const { track: saved } = await api<{ track: Pick<DirectorTrack, "id" | "label"> }>(
        `${endpoint}/${track.id}`, { method: "PATCH",
          body: JSON.stringify({ label, previousLabel: draft.previousLabel, revision: draft.revision }) },
      );
      onRenamed(saved.id, saved.label);
      close();
    } catch (caught) {
      setError(errorMessage(caught));
      if (caught instanceof ApiError && caught.status === 409) onConflict();
    } finally { setBusy(false); }
  }}>
    <input aria-label="Track title" autoFocus required maxLength={255} readOnly={busy} value={draft.title}
      onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
    <div className="director-actions">
      <button className="button button--quiet" type="submit" disabled={busy || !draft.title.trim()}>
        {busy ? "Saving…" : "Save title"}
      </button>
      <button className="button button--quiet" type="button" disabled={busy} onClick={close}>Cancel</button>
    </div>
    {error && <span className="inline-error" role="alert">{error}</span>}
  </form>;
}

const windowOptionId = ({ keyboardTrackId, windowKey }: WindowReference) => `${keyboardTrackId}:${windowKey}`;
const transcriptWindowKey = ({ app, title, processId, handle }: TranscriptWindow) =>
  handle == null ? windowKey({ app, title }) : JSON.stringify([app, processId, handle]);
const filteredTitles = (option: CapturedWindow | undefined, filter: string) =>
  (option?.titles ?? []).filter((title) => (title ?? "").toLowerCase().includes(filter.trim().toLowerCase()));

function capturedWindowName({ window, titles }: CapturedWindow) {
  const hosts = new Set(titles?.flatMap((title) => title?.match(/^[^@ :]+@([^ :]+):/u)?.slice(1) ?? []));
  if (window.app === "WindowsTerminal" && hosts.size === 1) return `Windows Terminal · ${[...hosts][0]}`;
  const project = window.app === "Code" && window.title?.match(/ - (.+) - Visual Studio Code$/u)?.[1];
  return project ? `Visual Studio Code · ${project}` : windowName(window);
}

function CapturedWindowSelect({ options, value, onChange, filter, onFilter, disabled, unavailable, status }: {
  options: CapturedWindow[]; value: string; onChange: (value: string) => void;
  filter: string; onFilter: (value: string) => void; disabled: boolean; unavailable?: string; status?: string;
}) {
  const titleListId = useId();
  const multipleCaptures = new Set(options.map(({ keyboardTrackId }) => keyboardTrackId)).size > 1;
  const selected = options.find((option) => windowOptionId(option) === value);
  const matching = filteredTitles(selected, filter);
  const changing = options.filter((option) => (option.titles?.length ?? 0) > 1);
  const other = options.filter((option) => (option.titles?.length ?? 0) <= 1);
  const renderOption = (option: CapturedWindow) => <option key={windowOptionId(option)} value={windowOptionId(option)}>
    {capturedWindowName(option)}{option.titles && option.titles.length > 1 ? ` · ${option.titles.length} titles` : ""}
    {multipleCaptures ? ` · ${option.label} (#${option.keyboardTrackId})` : ""}
  </option>;
  const suggestions = new Set(selected?.titles?.flatMap((title) => {
    if (!title) return [];
    const prefix = title.split(" - ", 1)[0];
    const path = title.match(/^[^@ :]+@[^ :]+: ((?:~?\/).*)$/u)?.[1];
    if (path) return [path, title];
    return prefix === title ? [title] : [prefix, title];
  }));
  return <div className="director-captured-window">
    <label>Captured window group (optional)
      <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
        <option value="">No window selected</option>
        {unavailable && <option value="unavailable" disabled>{unavailable}</option>}
        {changing.length > 0 && <optgroup label="Windows with changing titles">{changing.map(renderOption)}</optgroup>}
        {other.length > 0 && <optgroup label="Windows with one title">{other.map(renderOption)}</optgroup>}
      </select>
      {status && <small role="status">{status}</small>}
    </label>
    {selected?.window.handle != null && <>
      <label>Title contains (optional)
        <input value={filter} onChange={(event) => onFilter(event.target.value)} list={titleListId}
          maxLength={1024} disabled={disabled} />
      </label>
      <datalist id={titleListId}>{[...suggestions].map((title) => <option key={title} value={title} />)}</datalist>
      {matching.length > 0 ? <details>
        <summary>{matching.length === 1 ? "1 matching title" : `${matching.length} matching titles`}</summary>
        <ul>{matching.map((title, index) => <li key={index}>{title || "Untitled window"}</li>)}</ul>
      </details> : <small role="status">No recorded titles match.</small>}
    </>}
  </div>;
}

function useCapturedWindows(endpoint: string | null) {
  const { data, error, loading } = useApi<{ windows: CapturedWindow[] }>(endpoint && `${endpoint}?capturedWindows=1`);
  const options = data?.windows ?? [];
  return { options, status: loading ? "Loading captured windows…" : error != null ? errorMessage(error)
    : options.length === 0 ? "Upload a keyboard capture to choose a window." : undefined };
}

export function DirectorTextImport({ endpoint, onSaved, sourceKind: kind }: {
  endpoint: string; onSaved: () => Promise<void>; sourceKind: TextSourceKind;
}) {
  const transcript = kind === "chat" || kind === "terminal";
  const { options, status } = useCapturedWindows(transcript ? endpoint : null);
  const [windowOption, setWindowOption] = useState("");
  const [titleFilter, setTitleFilter] = useState("");
  const [filename, setFilename] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const selected = options.find((option) => windowOptionId(option) === windowOption);
  const invalidWindow = Boolean(windowOption && (!selected || (titleFilter.trim() && !filteredTitles(selected, titleFilter).length)));

  async function save() {
    if (busy || invalidWindow) return;
    if (!filename && !paste.trim()) {
      setFailure("Paste text or choose a text file to save this source.");
      return;
    }
    const params = new URLSearchParams({ kind });
    if (filename) params.set("filename", filename.name);
    if (label.trim()) params.set("label", label.trim());
    if (selected) {
      params.set("windowKey", selected.windowKey);
      params.set("keyboardTrackId", String(selected.keyboardTrackId));
      if (titleFilter.trim()) params.set("titleContains", titleFilter.trim());
    }
    setBusy(true);
    setFailure("");
    setSaved("");
    try {
      const { track } = await api<{ track: DirectorTrack }>(`${endpoint}?${params}`, {
        method: "POST", headers: { "Content-Type": "text/plain; charset=utf-8" }, body: filename ?? paste,
      });
      if (fileInput.current) fileInput.current.value = "";
      setFilename(null);
      setPaste("");
      setLabel("");
      setWindowOption("");
      setTitleFilter("");
      setSaved(`Saved ${trackKinds[track.kind].toLowerCase()} “${track.label}” as track #${track.id}.`);
      void onSaved().catch((error) => setFailure(errorMessage(error)));
    } catch (error) { setFailure(errorMessage(error)); }
    finally { setBusy(false); }
  }

  return <form className="director-text-import" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <header>
        <button type="submit" className="button" disabled={busy || invalidWindow}>
          {busy ? "Saving…" : `Save ${textSourceKinds[kind].toLowerCase()}`}
        </button>
      </header>
      {saved && <p className="object-editor-note" role="status">{saved}</p>}
      {failure && <p className="inline-error" role="alert">{failure}</p>}
      <div className="object-editor-grid">
        <label>Name (optional)<input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={255} disabled={busy} /></label>
        {transcript && <CapturedWindowSelect options={options} value={windowOption}
          onChange={(value) => { setWindowOption(value); setTitleFilter(""); }} filter={titleFilter} onFilter={setTitleFilter}
          disabled={busy || !options.length} status={status} />}
        <label>{kind === "chat" ? "Import text or YouTube live chat (.live_chat.json)" : "Import text file"}
          <input ref={fileInput} type="file" accept=".txt,.log,.json,.jsonl,.ndjson"
          disabled={busy || Boolean(paste)} onChange={(event) => setFilename(event.target.files?.[0] ?? null)} /></label>
        <label className="director-text-paste">Paste text<textarea rows={transcript ? 14 : 4} value={paste} disabled={busy || Boolean(filename)}
          onChange={(event) => setPaste(event.target.value)} /></label>
      </div>
    </form>;
}

export function DirectorTrackDelete({ endpoint, track, onDeleted, disabled, onConfirmingChange }: {
  endpoint: string; track: DirectorTrack; onDeleted: (id: number) => Promise<void>;
  disabled?: boolean; onConfirmingChange?: (confirming: boolean) => void;
}) {
  const [revision, setRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const transcript = track.kind === "speech" || track.kind === "chat" || track.kind === "terminal";
  const action = transcript ? "Delete transcript" : "Delete track";

  function confirm(value: boolean) {
    setFailure("");
    setRevision(value ? track.revision : null);
    onConfirmingChange?.(value);
  }

  async function remove() {
    if (revision == null || busy || disabled) return;
    setBusy(true);
    setFailure("");
    try {
      await api(`${endpoint}/${track.id}`, { method: "DELETE", body: JSON.stringify({ revision }) });
      await onDeleted(track.id);
      confirm(false);
    } catch (error) { setFailure(errorMessage(error)); }
    finally { setBusy(false); }
  }

  if (revision == null) return <button type="button" className="button button--quiet" disabled={disabled}
    aria-label={`${action} ${track.label} · #${track.id}`} onClick={() => confirm(true)}>{action}</button>;
  return <section className="group-delete-confirmation" role="alertdialog" aria-label={`Confirm deletion of ${track.label} · #${track.id}`}>
    <p>Delete {track.label} · #{track.id} and its saved edits?
      {track.fileId != null && " This removes the track from every Library item that uses it. The source file stays available."}</p>
    <div>
      <button type="button" className="button button--quiet" disabled={busy} onClick={() => confirm(false)}>Cancel</button>
      <button type="button" className="button button--danger" disabled={busy || disabled} onClick={() => void remove()}>
        {busy ? "Deleting…" : action}
      </button>
    </div>
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </section>;
}

export function DirectorTrackRow({ endpoint, track, onSaved, onDeleted, keyboardTextEndpoint, embedded = false, extraAction }: {
  endpoint: string; track: DirectorTrack; onSaved: () => Promise<void>; onDeleted: (id: number) => Promise<void>; keyboardTextEndpoint: string; embedded?: boolean; extraAction?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const path = `${endpoint}/${track.id}`;
  const { data, loading, error, setData } = useApi<{ track: TrackDetails }>(open ? `${path}?revision=${track.revision}` : null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const details = data?.track;
  const [deleting, setDeleting] = useState(false);
  const [keyboardQuery, setKeyboardQuery] = useState("");

  async function save(correction: object) {
    if (!details || busy || deleting) return;
    setBusy(true);
    setFailure("");
    try {
      const result = await api<{ track: TrackDetails }>(path, {
        method: "PUT", body: JSON.stringify({ revision: details.revision, ...correction }),
      });
      setData(result);
      await onSaved();
    } catch (caught) { setFailure(errorMessage(caught)); }
    finally { setBusy(false); }
  }

  if (track.kind === "music_marks") return <div className="director-actions">
    <a href={`${path}/data`}>Download music marks JSON</a>
    <DirectorTrackDelete endpoint={endpoint} track={track} onDeleted={onDeleted} />
  </div>;

  const controls = <>
    <div className="director-actions">
      {extraAction}
      <button type="button" className="button button--quiet" aria-expanded={open} onClick={() => { setFailure(""); setOpen(!open); }}>
        {open ? "Close review" : "Review track"}
      </button>
      {track.kind === "speech"
        ? <a href={`${path}/data`}>Download timed transcript</a>
        : <a href={`${path}/original`}>{track.kind === "keyboard" ? "Download raw capture" : "Download original text"}</a>}
      {track.kind === "keyboard" && <a href={`${path}/data`}>Download keyboard transcript JSON</a>}
      <DirectorTrackDelete endpoint={endpoint} track={details ?? track} disabled={busy} onDeleted={onDeleted}
        onConfirmingChange={setDeleting} />
    </div>
    {open && loading && <p role="status">Loading track…</p>}
    {open && error != null && <p className="inline-error" role="alert">{errorMessage(error)}</p>}
    {open && details && (details.kind === "speech"
      ? <SpeechReview track={details} busy={busy || deleting} save={save} />
      : details.kind === "keyboard"
        ? <KeyboardReview key={details.revision} track={details} path={path} busy={busy || deleting} save={save}
          query={keyboardQuery} setQuery={setKeyboardQuery}
          extract={async () => {
            await api(keyboardTextEndpoint, { method: "POST", body: JSON.stringify({ trackId: track.id }) });
            setData(await api<{ track: TrackDetails }>(path));
            await onSaved();
          }} />
        : <>
          {(details.kind === "chat" || details.kind === "terminal") && <CapturedWindowReview key={details.revision}
            endpoint={endpoint} focus={details.data.focus} busy={busy || deleting} save={save} />}
          <TextReview key={details.id} track={details} busy={busy || deleting} save={save} />
        </>)}
    {open && failure && <p className="inline-error" role="alert">{failure}</p>}
  </>;
  return embedded ? <div className="director-operation">{controls}</div>
    : <DirectorRow title={track.label} detail={`${trackKinds[track.kind]} · #${track.id}`}>{controls}</DirectorRow>;
}

function CapturedWindowReview({ endpoint, focus, busy, save }: {
  endpoint: string; focus?: TranscriptFocus; busy: boolean; save: (data: object) => Promise<void>;
}) {
  const { options, status } = useCapturedWindows(endpoint);
  const [choice, setChoice] = useState<string | null>(null);
  const currentFilter = focus?.window.titleContains ?? "";
  const [titleFilter, setTitleFilter] = useState(currentFilter);
  const stored = focus && options.find((option) => option.keyboardTrackId === focus.keyboardTrackId
    && transcriptWindowKey(option.window) === transcriptWindowKey(focus.window));
  const current = stored ? windowOptionId(stored) : focus ? "unavailable" : "";
  const selection = choice ?? current;
  const option = options.find((entry) => windowOptionId(entry) === selection);
  return <div className="director-actions">
    <CapturedWindowSelect options={options} value={selection}
      onChange={(value) => { setChoice(value); setTitleFilter(value === current ? currentFilter : ""); }}
      filter={titleFilter} onFilter={setTitleFilter} disabled={busy || (!options.length && !focus)}
      unavailable={focus && !stored ? `Saved: ${windowName(focus.window)}` : undefined} status={status} />
    <button type="button" className="button button--quiet" disabled={busy || (selection === current && titleFilter.trim() === currentFilter)
      || (selection !== "" && !option) || Boolean(titleFilter.trim() && !filteredTitles(option, titleFilter).length)}
      onClick={() => void save({ windowOption: option
        ? { keyboardTrackId: option.keyboardTrackId, windowKey: option.windowKey, titleContains: titleFilter.trim() } : null })}>
      Save captured window
    </button>
  </div>;
}

function TextReview({ track, busy, save }: { track: TrackDetails; busy: boolean; save: (data: object) => Promise<void> }) {
  const saved = track.data.text ?? track.originalText ?? "";
  const [text, setText] = useState(saved);
  useEffect(() => { setText(saved); }, [saved]);
  return <>
    <label>Working text<textarea rows={7} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} /></label>
    <div><button type="button" className="button button--quiet" disabled={busy || text === saved || !text.trim()}
      onClick={() => void save({ text })}>Save correction</button></div>
  </>;
}

export function DirectorKeyboardFileExtraction({ endpoint, fileId, onSaved }: {
  endpoint: string; fileId: number; onSaved: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function extract() {
    setBusy(true);
    setFailure("");
    try {
      await api(endpoint, { method: "POST", body: JSON.stringify({ fileId }) });
      await onSaved();
    } catch (error) { setFailure(errorMessage(error)); }
    finally { setBusy(false); }
  }
  return <DirectorRow title="Keyboard text">
    <div><button type="button" className="button button--quiet" disabled={busy}
      onClick={() => void extract()}>{busy ? "Extracting…" : "Extract typed text from attached capture"}</button></div>
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </DirectorRow>;
}

function KeyboardReview({ track, path, busy, save, extract, query, setQuery }: {
  track: TrackDetails; path: string; busy: boolean; save: (data: object) => Promise<void>; extract: () => Promise<void>;
  query: string; setQuery: (value: string) => void;
}) {
  const [working, setWorking] = useState<string | null>(null);
  const [starting, setStarting] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const savedPrivacy = track.data.privacy ?? emptyPrivacy;
  const [privacy, setPrivacy] = useState(savedPrivacy);
  const [windowSelection, setWindowSelection] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [page, setPage] = useState(0);
  const [entryEdit, setEntryEdit] = useState<{ id: number; text: string } | null>(null);
  const entries = track.data.textEntries;
  const matches = entries?.filter(({ id, text }) => id === entryEdit?.id || text.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / 25) - 1));
  const windows = new Map((track.data.windows ?? entries?.flatMap(({ window }) => window ? [window] : []) ?? [])
    .filter(({ app, title }) => app || title).map((window) => [windowKey(window), window]));
  const selections = new Set(privacy.windows.map(windowKey));
  const availableWindows = [...windows.entries()].filter(([key]) => !selections.has(key));
  const selectedWindow = windows.get(windowSelection);
  const changed = JSON.stringify(privacy) !== JSON.stringify(savedPrivacy);
  const rangeStart = parseDirectorTime(start) * 1000;
  const rangeEnd = parseDirectorTime(end) * 1000;
  const validRange = start.trim() && end.trim() && Number.isSafeInteger(rangeStart) && Number.isSafeInteger(rangeEnd)
    && rangeStart >= 0 && rangeEnd >= rangeStart && (track.data.lastUs == null || rangeEnd <= track.data.lastUs);
  const terminalSubmissions = track.data.terminalHistory?.filter(({ enterUs }) => enterUs !== null);

  async function openEditor() {
    setPending(true);
    setFailure("");
    try {
      const { events } = await api<{ events: unknown[] }>(`${path}/events`);
      const json = JSON.stringify(events, null, 2);
      setStarting(json);
      setWorking(json);
    } catch (error) { setFailure(errorMessage(error)); }
    finally { setPending(false); }
  }

  async function regenerate() {
    setPending(true);
    setFailure("");
    try { await extract(); }
    catch (error) { setFailure(errorMessage(error)); }
    finally { setPending(false); }
  }

  function saveEvents() {
    setFailure("");
    try {
      const events: unknown = JSON.parse(working ?? "");
      if (!Array.isArray(events)) throw new Error("Enter a JSON array of keyboard events.");
      void save({ events });
    } catch { setFailure("Enter a valid JSON array of keyboard events."); }
  }

  return <>
    <p className="object-editor-note">
      {track.data.eventCount?.toLocaleString()} events · {track.data.endUs == null ? "No capture stop marker" : "Capture stop recorded"}
    </p>
    {track.data.windows === undefined && <div><button type="button" className="button button--quiet" disabled={pending || busy}
      onClick={() => void regenerate()}>{entries === undefined ? "Extract typed text" : "Load captured windows"}</button></div>}
    {entries !== undefined && <>
      <p className="object-editor-note">{entries.length.toLocaleString()} reconstructed text entries · US layout assumed</p>
      <label>Find in keyboard text <input type="search" value={query} onChange={(event) => {
        setPage(0);
        setQuery(event.target.value);
      }} /></label>
      {query.trim() && !matches.length && <p role="status">No matching keyboard entries.</p>}
      {matches.length > 0 && <ol className="director-keyboard-entries">{matches.slice(currentPage * 25, (currentPage + 1) * 25).map((entry) => <li key={entry.id}>
        <small>{keyboardTime(entry.startUs)}–{keyboardTime(entry.endUs)}
          {entry.window?.title && ` · ${entry.window.title}`}{entry.issues.length > 0 && " · Incomplete"}
          {entry.edited && " · Edited"}</small>
        {entryEdit?.id === entry.id ? <>
          <label>Keyboard entry text<textarea rows={5} spellCheck={false} autoFocus value={entryEdit.text} disabled={busy}
            onChange={(event) => setEntryEdit({ id: entry.id, text: event.target.value })} /></label>
          <div className="director-actions">
            <button type="button" className="button" disabled={pending || busy || entryEdit.text === entry.text}
              onClick={() => void save({ keyboardText: { entryId: entry.id, text: entryEdit.text } })}>Save text</button>
            <button type="button" className="button button--quiet" disabled={busy} onClick={() => setEntryEdit(null)}>Cancel</button>
          </div>
        </> : <>
          {entry.text ? <pre>{entry.text}</pre> : entry.edited && <p className="director-status-note">No working text for this entry.</p>}
          <div className="director-actions">
            <button type="button" className="button button--quiet" disabled={pending || busy || entryEdit != null}
              onClick={() => setEntryEdit({ id: entry.id, text: entry.text })}>Edit text</button>
            <button type="button" className="button button--quiet" disabled={pending || busy || privacy.ranges.length >= 200}
              onClick={() => void save({ privacy: { ...privacy, ranges: [...privacy.ranges,
                { startUs: entry.startUs, endUs: entry.endUs }] } })}>Omit this entry</button>
          </div>
        </>}
      </li>)}</ol>}
      {matches.length > 25 && <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={!currentPage || busy || entryEdit != null}
          onClick={() => setPage(currentPage - 1)}>Previous entries</button>
        <span>{currentPage * 25 + 1}–{Math.min(matches.length, (currentPage + 1) * 25)} of {matches.length}</span>
        <button type="button" className="button button--quiet" disabled={(currentPage + 1) * 25 >= matches.length || busy || entryEdit != null}
          onClick={() => setPage(currentPage + 1)}>Next entries</button>
      </div>}
    </>}
    <fieldset disabled={pending || busy}>
      <legend>Keyboard transcript exclusions</legend>
      <label className="object-editor-check">
        <input type="checkbox" checked={privacy.excludeMessaging}
          onChange={(event) => setPrivacy({ ...privacy, excludeMessaging: event.target.checked })} />
        Hide WhatsApp and Google Messages typing
      </label>
      <div className="director-actions">
        <label>Captured window<select value={windowSelection} onChange={(event) => setWindowSelection(event.target.value)}>
          <option value="">Choose a personal window</option>
          {availableWindows.map(([key, window]) => <option key={key} value={key}>{windowName(window)}</option>)}
        </select></label>
        <button className="button button--quiet" type="button" disabled={!selectedWindow || privacy.windows.length >= 200}
          onClick={() => {
            if (!selectedWindow) return;
            setPrivacy({ ...privacy, windows: [...privacy.windows, selectedWindow] });
            setWindowSelection("");
          }}>Mark personal</button>
      </div>
      {privacy.windows.map((window) => <div className="director-actions" key={windowKey(window)}>
        <span>{windowName(window)}</span>
        <button type="button" className="button button--quiet" aria-label={`Include ${windowName(window)} again`} onClick={() =>
          setPrivacy({ ...privacy, windows: privacy.windows.filter((entry) => windowKey(entry) !== windowKey(window)) })}>Include again</button>
      </div>)}
      <div className="director-actions">
        <label>Capture start<input type="text" placeholder="0:00.000" value={start}
          onChange={(event) => setStart(event.target.value)} onBlur={() => setStart(normalizeDirectorTime(start))} /></label>
        <label>Capture end<input type="text" placeholder="0:00.000" value={end}
          onChange={(event) => setEnd(event.target.value)} onBlur={() => setEnd(normalizeDirectorTime(end))} /></label>
        <button type="button" className="button button--quiet" disabled={!validRange || privacy.ranges.length >= 200}
          onClick={() => {
            setPrivacy({ ...privacy, ranges: [...privacy.ranges, { startUs: rangeStart, endUs: rangeEnd }] });
            setStart("");
            setEnd("");
          }}>Add exclusion range</button>
      </div>
      {privacy.ranges.map((range, index) => <div className="director-actions" key={index}>
        <span>{keyboardTime(range.startUs)}–{keyboardTime(range.endUs)}</span>
        <button type="button" className="button button--quiet" onClick={() =>
          setPrivacy({ ...privacy, ranges: privacy.ranges.filter((_, position) => position !== index) })}>Remove range</button>
      </div>)}
      <div><button type="button" className="button" disabled={!changed}
        onClick={() => void save({ privacy })}>Save exclusions</button></div>
      <p className="object-editor-note">Exclusions apply to the keyboard transcript and its use in AI matching. The raw capture still contains the original events.</p>
    </fieldset>
    {terminalSubmissions && terminalSubmissions.length > 0 && <p className="object-editor-note">
      {terminalSubmissions.length.toLocaleString()} terminal history submissions. Enter times are in the keyboard track JSON.
    </p>}
    {working === null ? <div><button type="button" className="button button--quiet"
      disabled={pending || busy} onClick={() => void openEditor()}>Edit raw keyboard events</button></div> : <>
      <label>Raw keyboard events (JSON)<textarea rows={10} value={working} disabled={busy}
        onChange={(event) => setWorking(event.target.value)} /></label>
      <div><button type="button" className="button button--quiet" disabled={busy || starting === working}
        onClick={saveEvents}>Save event JSON</button></div>
    </>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </>;
}

function SpeechReview({ track, busy, save }: { track: TrackDetails; busy: boolean; save: (data: object) => Promise<void> }) {
  const [index, setIndex] = useState(0);
  const segments = track.data.segments ?? [];
  if (!segments.length) return <p>No speech was detected.</p>;
  const needsReview = (segment: typeof segments[number]) => segment.words.some(
    (word) => word.probability < 0.65 && word.corrected == null,
  );
  const nextReview = segments.findIndex((segment, position) => position > index && needsReview(segment));
  const reviewIndex = nextReview >= 0 ? nextReview : segments.findIndex((segment, position) => position !== index && needsReview(segment));
  return <>
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={!index || busy} onClick={() => setIndex(index - 1)}>Previous segment</button>
      <span>Segment {index + 1} of {segments.length}</span>
      <button className="button button--quiet" type="button" disabled={index + 1 === segments.length || busy}
        onClick={() => setIndex(index + 1)}>Next segment</button>
      <button className="button button--quiet" type="button" disabled={busy || reviewIndex < 0}
        onClick={() => setIndex(reviewIndex)}>Next low-confidence passage</button>
    </div>
    <SpeechSegment key={`${index}:${track.revision}`} segment={segments[index]} fileId={track.fileId} busy={busy}
      save={(words) => save({ segment: index, words })} />
  </>;
}

function SpeechSegment({ segment, fileId, busy, save }: {
  segment: NonNullable<TrackDetails["data"]["segments"]>[number]; fileId: number | null;
  busy: boolean; save: (words: string[]) => Promise<void>;
}) {
  const start = segment.startMs / 1000;
  const end = segment.endMs / 1000;
  const player = useRef<HTMLAudioElement>(null);
  const stopAt = useRef<number | null>(null);
  const [failure, setFailure] = useState("");
  const [words, setWords] = useState(() => segment.words.map((_, index) => speechWordText(segment, index)));
  async function play() {
    const audio = player.current;
    if (!audio) return;
    try {
      stopAt.current = end + 2;
      audio.currentTime = Math.max(0, start - 2);
      await audio.play();
    } catch (error) { setFailure(errorMessage(error)); }
  }

  return <>
    <p className="object-editor-note">{formatDirectorTime(segment.startMs)}–{formatDirectorTime(segment.endMs)} · {segment.text}</p>
    {fileId != null && <>
      <audio ref={player} controls preload="metadata" src={`/api/files/${fileId}/preview`} onTimeUpdate={() => {
        const audio = player.current;
        if (audio && stopAt.current != null && audio.currentTime >= stopAt.current) { audio.pause(); stopAt.current = null; }
      }} />
      <div><button type="button" className="button button--quiet" onClick={() => void play()}>Play excerpt</button></div>
    </>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
    <div className="director-words">{segment.words.map((word, index) => <label key={index}>
      <span>{formatDirectorTime(word.startMs)} · {Math.round(word.probability * 100)}%</span>
      <input aria-label={`Word ${index + 1}`} value={words[index]} maxLength={512} disabled={busy}
        onChange={(event) => {
          const value = event.target.value;
          setWords((current) => current.map((text, next) => index === next ? value : text));
        }} />
    </label>)}</div>
    <div><button type="button" className="button button--quiet" onClick={() => void save(words)}
      disabled={busy || !words.some((text, index) => text !== speechWordText(segment, index))}>
      Save word corrections
    </button></div>
  </>;
}

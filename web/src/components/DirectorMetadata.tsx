import { useId, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { useApi } from "../hooks";

export type DirectorTrack = {
  id: number;
  kind: "keyboard" | "chat" | "terminal" | "text" | "speech";
  label: string;
  fileId: number | null;
  originalFilename: string | null;
  byteSize: number | null;
  durationMs: number | null;
  revision: number;
};
export type DirectorTrackList = { tracks: DirectorTrack[]; hasMore: boolean };
type Word = { word: string; corrected?: string; startMs: number; endMs: number; probability: number };
type TrackDetails = DirectorTrack & {
  originalText: string | null;
  data: {
    text?: string; startUs?: number | null; endUs?: number | null; eventCount?: number;
    events?: unknown[];
    textEntries?: { id: number; startUs: number; endUs: number; text: string; boundary: string;
      issues: string[]; window: { app: string | null; title: string | null } | null }[];
    terminalHistory?: { id: number; enterUs: number | null }[];
    segments?: { text: string; startMs: number; endMs: number; words: Word[] }[];
  };
};

const textSourceKinds = { text: "Plain text", chat: "Chat transcript", terminal: "Terminal transcript", keyboard: "Keyboard capture" };
type TextSourceKind = keyof typeof textSourceKinds;
const importKinds = Object.keys(textSourceKinds) as TextSourceKind[];
export const trackKinds = { ...textSourceKinds, speech: "Audio transcript" };
function errorMessage(error: unknown) { return error instanceof Error ? error.message : "The request failed."; }

export function DirectorRow({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return <section className="director-row">
    <header><h3>{title}</h3>{detail && <span>{detail}</span>}</header>
    <div className="director-row-body">{children}</div>
  </section>;
}

export function DirectorTextImport({ endpoint, onSaved, children }: {
  endpoint: string; onSaved: () => Promise<void>; children?: ReactNode;
}) {
  const [kind, setKind] = useState<TextSourceKind>("text");
  const sourceTypeName = useId();
  const [filename, setFilename] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  async function save() {
    if (busy) return;
    if (!filename && !paste.trim()) {
      setFailure("Paste text or choose a text file to save this source.");
      return;
    }
    const params = new URLSearchParams({ kind });
    if (filename) params.set("filename", filename.name);
    if (label.trim()) params.set("label", label.trim());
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
      setSaved(`Saved ${trackKinds[track.kind].toLowerCase()} “${track.label}” as track #${track.id}.`);
      void onSaved().catch((error) => setFailure(errorMessage(error)));
    } catch (error) { setFailure(errorMessage(error)); }
    finally { setBusy(false); }
  }

  return <DirectorRow title="Text sources">
    {children}
    <form className="director-text-import" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <header>
        <h4>New text source</h4>
        <button type="submit" className="button" disabled={busy}>
          {busy ? "Saving…" : `Save ${textSourceKinds[kind].toLowerCase()}`}
        </button>
      </header>
      <fieldset disabled={busy}>
        <legend>Source type</legend>
        <div className="director-source-types">
          {importKinds.map((value) => <label className="object-editor-check" key={value}>
            <input type="radio" name={sourceTypeName} value={value} checked={kind === value}
              onChange={() => { setKind(value); setFailure(""); setSaved(""); }} />
            {textSourceKinds[value]}
          </label>)}
        </div>
      </fieldset>
      {saved && <p className="object-editor-note" role="status">{saved}</p>}
      {failure && <p className="inline-error" role="alert">{failure}</p>}
      <div className="object-editor-grid">
        <label>Name (optional)<input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={255} disabled={busy} /></label>
        <label>Import text file<input ref={fileInput} type="file" accept=".txt,.log,.json,.jsonl,.ndjson"
          disabled={busy || Boolean(paste)} onChange={(event) => setFilename(event.target.files?.[0] ?? null)} /></label>
        <label>Paste text<textarea rows={4} value={paste} disabled={busy || Boolean(filename)}
          onChange={(event) => setPaste(event.target.value)} /></label>
      </div>
    </form>
  </DirectorRow>;
}

export function DirectorTrackRow({ endpoint, track, onSaved, keyboardTextEndpoint }: {
  endpoint: string; track: DirectorTrack; onSaved: () => Promise<void>; keyboardTextEndpoint: string;
}) {
  const [open, setOpen] = useState(false);
  const path = `${endpoint}/${track.id}`;
  const { data, loading, error, setData } = useApi<{ track: TrackDetails }>(open ? path : null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const details = data?.track;

  async function save(correction: object) {
    if (!details || busy) return;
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

  return <DirectorRow title={track.label} detail={`${trackKinds[track.kind]} · #${track.id}`}>
    <div className="director-actions">
      <button type="button" className="button button--quiet" aria-expanded={open} onClick={() => { setFailure(""); setOpen(!open); }}>
        {open ? "Close review" : "Review track"}
      </button>
      {track.kind === "speech"
        ? <a href={`${path}/data`}>Download timed transcript</a>
        : <a href={`${path}/original`}>Download original text</a>}
      {track.kind === "keyboard" && <a href={`${path}/data`}>Download keyboard track JSON</a>}
    </div>
    {open && loading && <p role="status">Loading track…</p>}
    {open && error != null && <p className="inline-error" role="alert">{errorMessage(error)}</p>}
    {open && details && (details.kind === "speech"
      ? <SpeechReview track={details} busy={busy} save={save} />
      : details.kind === "keyboard"
        ? <KeyboardReview key={details.revision} track={details} path={path} busy={busy} save={save}
          extract={async () => {
            await api(keyboardTextEndpoint, { method: "POST", body: JSON.stringify({ trackId: track.id }) });
            setData(await api<{ track: TrackDetails }>(path));
            await onSaved();
          }} />
        : <TextReview key={details.revision} track={details} busy={busy} save={save} />)}
    {open && failure && <p className="inline-error" role="alert">{failure}</p>}
  </DirectorRow>;
}

function TextReview({ track, busy, save }: { track: TrackDetails; busy: boolean; save: (data: object) => Promise<void> }) {
  const saved = track.data.text ?? track.originalText ?? "";
  const [text, setText] = useState(saved);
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

function KeyboardReview({ track, path, busy, save, extract }: {
  track: TrackDetails; path: string; busy: boolean; save: (data: object) => Promise<void>; extract: () => Promise<void>;
}) {
  const [working, setWorking] = useState<string | null>(null);
  const [starting, setStarting] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const entries = track.data.textEntries;
  const terminalSubmissions = track.data.terminalHistory?.filter(({ enterUs }) => enterUs !== null);

  async function openEditor() {
    setPending(true);
    setFailure("");
    try {
      let events = track.data.events;
      if (!events) {
        let source = track.data.text ?? track.originalText;
        if (source === null) {
          const reply = await fetch(`${path}/original`);
          if (!reply.ok) throw new Error("Could not read the original keyboard capture.");
          source = await reply.text();
        }
        events = source.replace(/^\uFEFF/u, "").split(/\r?\n/u).filter((line) => line.trim()).map((line) => JSON.parse(line));
      }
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
    {track.data.terminalHistory === undefined && <div><button type="button" className="button button--quiet" disabled={pending || busy}
      onClick={() => void regenerate()}>{entries === undefined ? "Extract typed text" : "Refresh keyboard extraction"}</button></div>}
    {entries !== undefined && <>
      <p className="object-editor-note">{entries.length.toLocaleString()} reconstructed text entries · US layout assumed</p>
      {entries.length > 0 && <ol className="director-keyboard-entries">{entries.slice(0, 25).map((entry) => <li key={entry.id}>
        <small>{(entry.startUs / 1_000_000).toFixed(3)}–{(entry.endUs / 1_000_000).toFixed(3)} s
          {entry.window?.title && ` · ${entry.window.title}`}{entry.issues.length > 0 && " · Incomplete"}</small>
        {entry.text && <pre>{entry.text}</pre>}
      </li>)}</ol>}
      {entries.length > 25 && <p className="object-editor-note">Download the keyboard track JSON for all entries.</p>}
    </>}
    {terminalSubmissions && terminalSubmissions.length > 0 && <p className="object-editor-note">
      {terminalSubmissions.length.toLocaleString()} terminal history submissions. Enter times are in the keyboard track JSON.
    </p>}
    {working === null ? <div><button type="button" className="button button--quiet"
      disabled={pending || busy} onClick={() => void openEditor()}>Edit keyboard event JSON</button></div> : <>
      <label>Working keyboard events (JSON)<textarea rows={10} value={working} disabled={busy}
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
  return <>
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={!index || busy} onClick={() => setIndex(index - 1)}>Previous segment</button>
      <span>Segment {index + 1} of {segments.length}</span>
      <button className="button button--quiet" type="button" disabled={index + 1 === segments.length || busy}
        onClick={() => setIndex(index + 1)}>Next segment</button>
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
  const [words, setWords] = useState(() => segment.words.map((word) => word.corrected ?? word.word));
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
    <p className="object-editor-note">{start.toFixed(3)}–{end.toFixed(3)} s · {segment.text}</p>
    {fileId != null && <>
      <audio ref={player} controls preload="metadata" src={`/api/files/${fileId}/preview`} onTimeUpdate={() => {
        const audio = player.current;
        if (audio && stopAt.current != null && audio.currentTime >= stopAt.current) { audio.pause(); stopAt.current = null; }
      }} />
      <div><button type="button" className="button button--quiet" onClick={() => void play()}>Play excerpt</button></div>
    </>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
    <div className="director-words">{segment.words.map((word, index) => <label key={index}>
      <span>{(word.startMs / 1000).toFixed(3)}s · {Math.round(word.probability * 100)}%</span>
      <input aria-label={`Word ${index + 1}`} value={words[index]} maxLength={512} disabled={busy}
        onChange={(event) => {
          const value = event.target.value;
          setWords((current) => current.map((text, next) => index === next ? value : text));
        }} />
    </label>)}</div>
    <div><button type="button" className="button button--quiet" onClick={() => void save(words)}
      disabled={busy || !words.some((text, index) => text !== (segment.words[index].corrected ?? segment.words[index].word))}>
      Save word corrections
    </button></div>
  </>;
}

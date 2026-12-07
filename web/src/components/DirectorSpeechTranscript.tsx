import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "../api";
import { buildSpeechClock, speechCursorAt, type SpeechCursor, type SpeechSegment } from "../director-speech-time";
import { useApi } from "../hooks";
import type { DirectorTrack, TrackDetails } from "./DirectorMetadata";

type SpeechSource = { track: DirectorTrack; offsetMs: number };
type Edit = { trackId: number; segment: number; word: number; revision: number; value: string };
const segmentsPerPage = 12;
const emptySegments: SpeechSegment[] = [];

function formatTime(milliseconds: number) {
  const total = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

export function DirectorSpeechTranscript({ contentId, sources, player, seek, onSaved }: {
  contentId: number; sources: SpeechSource[]; player: RefObject<HTMLVideoElement | null>;
  seek: (microseconds: number) => void; onSaved: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState(() => sources.at(-1)!.track.id);
  const source = sources.find(({ track }) => track.id === selectedId) ?? sources.at(-1)!;
  const path = `/api/content-items/${contentId}/metadata-tracks/${source.track.id}`;
  const { data, setData, loading, error, reload } = useApi<{ track: TrackDetails }>(`${path}?revision=${source.track.revision}`);
  const track = data?.track.id === source.track.id ? data.track : null;
  const segments = track?.data.segments ?? emptySegments;
  const clock = useMemo(() => buildSpeechClock(segments), [segments]);
  const [cursor, setCursor] = useState<SpeechCursor>({ segment: 0, word: null });
  const [playing, setPlaying] = useState(false);
  const [browsePage, setBrowsePage] = useState<number | null>(null);
  const [draft, setEdit] = useState<Edit | null>(null);
  const edit = draft?.trackId === source.track.id ? draft : null;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const activeWord = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const wordButton = useRef<HTMLButtonElement | null>(null);
  const lastPage = Math.floor(Math.max(0, segments.length - 1) / segmentsPerPage);
  const currentPage = Math.floor((edit?.segment ?? cursor.segment) / segmentsPerPage);
  const page = Math.min(lastPage, edit ? currentPage : browsePage ?? currentPage);
  const pageStart = page * segmentsPerPage;
  const selectedWord = edit ? segments[edit.segment]?.words[edit.word] : null;

  useEffect(() => {
    const video = player.current;
    if (!video) return;
    let frame = 0;
    let previous: SpeechCursor | undefined;
    const sync = () => {
      const next = speechCursorAt(clock, video.currentTime * 1000, source.offsetMs);
      if (previous?.segment === next.segment && previous.word === next.word) return;
      previous = next;
      setCursor(next);
    };
    const tick = () => {
      sync();
      if (!video.paused && !video.ended) frame = requestAnimationFrame(tick);
    };
    const playbackChanged = () => {
      cancelAnimationFrame(frame);
      setPlaying(!video.paused && !video.ended);
      tick();
    };
    const playbackEvents = ["play", "pause", "ended"];
    const timeEvents = ["loadedmetadata", "seeking", "seeked", "timeupdate"];
    for (const name of playbackEvents) video.addEventListener(name, playbackChanged);
    for (const name of timeEvents) video.addEventListener(name, sync);
    playbackChanged();
    return () => {
      cancelAnimationFrame(frame);
      for (const name of playbackEvents) video.removeEventListener(name, playbackChanged);
      for (const name of timeEvents) video.removeEventListener(name, sync);
    };
  }, [clock, player, source.offsetMs]);

  useLayoutEffect(() => {
    if (browsePage != null || edit || !activeWord.current || !panel.current) return;
    const box = panel.current.getBoundingClientRect();
    const word = activeWord.current.getBoundingClientRect();
    if (word.top < box.top || word.bottom > box.bottom) panel.current.scrollTop += word.top - box.top - box.height * 0.35;
  }, [browsePage, cursor, edit, page]);

  useLayoutEffect(() => {
    if (edit && input.current && document.activeElement !== input.current) {
      input.current.focus();
      input.current.select();
    }
  }, [edit?.segment, edit?.word]);

  useLayoutEffect(() => {
    if (!edit && !busy && wordButton.current) {
      wordButton.current.focus({ preventScroll: true });
      wordButton.current = null;
    }
  }, [edit, busy]);

  function openWord(segment: number, word: number, button: HTMLButtonElement) {
    if (busy || !track) return;
    const entry = segments[segment].words[word];
    wordButton.current = button;
    player.current?.pause();
    seek((entry.startMs + source.offsetMs) * 1000);
    setEdit({ trackId: track.id, segment, word, revision: track.revision, value: (entry.corrected ?? entry.word).trim() });
    setFailure("");
    setMessage("");
  }

  function closeEditor() {
    setEdit(null);
  }

  async function togglePlayback() {
    const video = player.current;
    if (!video) return;
    setFailure("");
    if (!video.paused) {
      video.pause();
      return;
    }
    try { await video.play(); }
    catch { setFailure("The recording could not start playing."); }
  }

  async function saveWord() {
    if (!edit || !track || busy) return;
    if (track.revision !== edit.revision) {
      setFailure("The transcript changed. Reopen the word before saving.");
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      const words = segments[edit.segment].words.map((item, index) =>
        index === edit.word ? edit.value : item.corrected ?? item.word);
      const result = await api<{ track: TrackDetails }>(path, {
        method: "PUT", body: JSON.stringify({ revision: edit.revision, segment: edit.segment, words }),
      });
      setData(result);
      closeEditor();
      setMessage("Transcript correction saved.");
      void onSaved().catch(() => setFailure("The correction was saved. The track list could not refresh."));
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : "Could not save the word correction.");
    } finally { setBusy(false); }
  }

  function browse(nextPage: number) {
    setBrowsePage(nextPage);
    if (panel.current) panel.current.scrollTop = 0;
  }

  return <section className="director-speech-transcript" aria-label="Speech transcript">
    <div className="director-actions">
      <h4>Speech transcript</h4>
      {sources.length > 1 && <select aria-label="Speech track" value={source.track.id} disabled={busy || Boolean(edit)}
        onChange={(event) => {
          setSelectedId(Number(event.target.value));
          setBrowsePage(null);
          setFailure("");
          setMessage("");
        }}>
        {sources.map(({ track }) => <option key={track.id} value={track.id}>{track.label} · #{track.id}</option>)}
      </select>}
    </div>
    {!track && loading && <p role="status">Loading transcript…</p>}
    {error != null && <div className="director-actions">
      <p className="inline-error" role="alert">{error instanceof Error ? error.message : "Could not load the transcript."}</p>
      <button type="button" className="button button--quiet" onClick={() => void reload()}>Reload transcript</button>
    </div>}
    {track && segments.length === 0 && <p>No speech was detected in this track.</p>}
    {segments.length > 0 && <>
      <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={Boolean(edit)} onClick={() => void togglePlayback()}>
          {playing ? "Pause recording" : "Play recording"}
        </button>
        <label className="object-editor-check"><input type="checkbox" checked={browsePage == null} disabled={Boolean(edit)}
          onChange={(event) => setBrowsePage(event.target.checked ? null : page)} />Follow playback</label>
        <div className="director-actions director-speech-pages">
          <button type="button" className="button button--quiet" disabled={page === 0 || Boolean(edit)}
            onClick={() => browse(page - 1)}>Previous passage</button>
          <button type="button" className="button button--quiet" disabled={pageStart + segmentsPerPage >= segments.length || Boolean(edit)}
            onClick={() => browse(page + 1)}>Next passage</button>
        </div>
      </div>
      <div ref={panel} className="director-speech-text" role="region" aria-label="Timed transcript text" tabIndex={0}>
        {segments.slice(pageStart, pageStart + segmentsPerPage).map((segment, index) => {
          const position = pageStart + index;
          return <p key={position}>
            <span className="director-speech-time">{formatTime(segment.startMs + source.offsetMs)}</span>
            {segment.words.length ? segment.words.map((word, index) => {
              const active = cursor.segment === position && cursor.word === index;
              const selected = edit?.segment === position && edit.word === index;
              const text = word.corrected ?? word.word;
              return <Fragment key={index}>
                {text.match(/^\s*/u)?.[0]}
                <button type="button" ref={active ? activeWord : undefined} className="director-speech-word"
                  aria-current={active ? "true" : undefined} aria-pressed={selected}
                  aria-label={text.trim() ? `Edit ${text.trim()}` : `Restore ${word.word.trim()}`}
                  disabled={busy} onClick={(event) => openWord(position, index, event.currentTarget)}>{text.trim() || "…"}
                </button>
                {text.match(/\s*$/u)?.[0]}
              </Fragment>;
            }) : segment.text}
          </p>;
        })}
      </div>
      {!edit && <small>Select a word to pause the recording and edit it.</small>}
    </>}
    {edit && selectedWord && <form className="director-actions director-speech-edit"
      onSubmit={(event) => { event.preventDefault(); void saveWord(); }}
      onKeyDown={(event) => { if (event.key === "Escape" && !busy) { event.preventDefault(); closeEditor(); } }}>
      <label>Correct word<input ref={input} value={edit.value} maxLength={512} disabled={busy}
        onChange={(event) => setEdit({ ...edit, value: event.target.value })} /></label>
      <button type="submit" className="button" disabled={busy || edit.value.trim() === (selectedWord.corrected ?? selectedWord.word).trim()}>
        {busy ? "Saving…" : "Save correction"}
      </button>
      <button type="button" className="button button--quiet" disabled={busy} onClick={closeEditor}>Cancel</button>
    </form>}
    {message && <small role="status">{message}</small>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </section>;
}

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "../api";
import { buildSpeechClock, speechCursorAt, speechWordParts, speechWordText, type SpeechCursor, type SpeechSegment } from "../director-speech-time";
import { useApi } from "../hooks";
import type { DirectorTrack, TrackDetails } from "./DirectorMetadata";

type SpeechSource = { track: DirectorTrack; offsetMs: number };
type EditedWord = { segment: number; word: number; value: string };
type Edit = { trackId: number; revision: number; words: EditedWord[] };
const maxEditedWords = 5;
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
  const [cursor, setCursor] = useState<SpeechCursor>({ segment: 0, word: null, part: null });
  const [playing, setPlaying] = useState(false);
  const [browsePage, setBrowsePage] = useState<number | null>(null);
  const [draft, setEdit] = useState<Edit | null>(null);
  const edit = draft?.trackId === source.track.id ? draft : null;
  const [showRemoved, setShowRemoved] = useState(false);
  const hasRemoved = useMemo(() => segments.some(({ words }) => words.some(({ corrected }) => corrected === "")), [segments]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const activeWord = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const wordButton = useRef<HTMLButtonElement | null>(null);
  const lastPage = Math.floor(Math.max(0, segments.length - 1) / segmentsPerPage);
  const currentPage = Math.floor((edit?.words[0].segment ?? cursor.segment) / segmentsPerPage);
  const page = Math.min(lastPage, edit ? currentPage : browsePage ?? currentPage);
  const pageStart = page * segmentsPerPage;
  const lastSelected = edit?.words.at(-1);
  let nextWord: EditedWord | null = null;
  if (edit && lastSelected && edit.words.length < maxEditedWords) {
    const { segment, word } = lastSelected;
    const nextSegment = segments[segment].words[word + 1] ? segment
      : segments.findIndex((entry, index) => index > segment && entry.words.length > 0);
    if (nextSegment >= 0) {
      const index = nextSegment === segment ? word + 1 : 0;
      nextWord = { segment: nextSegment, word: index, value: speechWordText(segments[nextSegment], index).trim() };
    }
  }
  const hasCorrection = edit?.words.some(({ segment, word, value }) =>
    value.trim() !== speechWordText(segments[segment], word).trim());


  useEffect(() => {
    const video = player.current;
    if (!video) return;
    let frame = 0;
    let previous: SpeechCursor | undefined;
    const sync = () => {
      const next = speechCursorAt(clock, video.currentTime * 1000, source.offsetMs);
      if (previous?.segment === next.segment && previous.word === next.word && previous.part === next.part) return;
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
  }, [edit?.words[0].segment, edit?.words[0].word, edit?.words.length]);

  useLayoutEffect(() => {
    if (!edit && !busy && wordButton.current) {
      wordButton.current.focus({ preventScroll: true });
      wordButton.current = null;
    }
  }, [edit, busy]);

  function openWord(segment: number, word: number, startMs: number, button: HTMLButtonElement) {
    if (busy || !track || hasCorrection) return;
    wordButton.current = button;
    player.current?.pause();
    seek((startMs + source.offsetMs) * 1000);
    const passage = segments[segment];
    const entry = passage.words[word];
    const value = entry.corrected === ""
      ? passage.displayWords?.[word] ?? entry.word : speechWordText(passage, word);
    setEdit({ trackId: track.id, revision: track.revision, words: [{ segment, word, value: value.trim() }] });
    setFailure("");
    setMessage("");
  }

  function changeWord(index: number, value: string) {
    setEdit((current) => current && { ...current,
      words: current.words.map((entry, position) => position === index ? { ...entry, value } : entry),
    });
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

  async function saveWords() {
    if (!edit || !track || busy || !hasCorrection) return;
    if (track.revision !== edit.revision) {
      setFailure("The transcript changed. Reopen your selection before saving.");
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      const corrections = edit.words.filter(({ segment, word, value }) =>
        value.trim() !== speechWordText(segments[segment], word).trim());
      const result = await api<{ track: TrackDetails }>(path, {
        method: "PUT", body: JSON.stringify({ revision: edit.revision, corrections }),
      });
      setData(result);
      closeEditor();
      setMessage("Transcript correction saved.");
      void onSaved().catch(() => setFailure("The correction was saved. The track list could not refresh."));
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : "Could not save the transcript corrections.");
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
        {hasRemoved && <label className="object-editor-check"><input type="checkbox" checked={showRemoved}
          onChange={(event) => setShowRemoved(event.target.checked)} />Show removed words</label>}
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
              const parts = speechWordParts(segment, index);
              const selected = edit?.words.some((entry) => entry.segment === position && entry.word === index) ?? false;
              if (!parts.length) return showRemoved && <Fragment key={index}>{" "}
                <button type="button" className="director-speech-word director-speech-removed"
                  aria-label={`Restore ${word.word.trim()}`} aria-pressed={selected} disabled={busy || hasCorrection}
                  onClick={(event) => openWord(position, index, word.startMs, event.currentTarget)}>{word.word.trim()}</button>
              </Fragment>;
              return <Fragment key={index}>{parts.map(({ text, part, startMs }) => {
                const active = cursor.segment === position && cursor.word === index && cursor.part === part;
                return <Fragment key={part}>
                  {text.match(/^\s*/u)?.[0]}
                  <button type="button" ref={active ? activeWord : undefined} className="director-speech-word"
                    aria-current={active ? "true" : undefined} aria-pressed={selected}
                    aria-label={`Edit ${text.trim()}`} disabled={busy || hasCorrection}
                    onClick={(event) => openWord(position, index, startMs, event.currentTarget)}>{text.trim()}</button>
                </Fragment>;
              })}</Fragment>;
            }) : segment.text}
          </p>;
        })}
      </div>
      {!edit && <small>Select a word to pause the recording and edit it.</small>}
    </>}
    {edit && <form className="director-speech-edit"
      onSubmit={(event) => { event.preventDefault(); void saveWords(); }}
      onKeyDown={(event) => { if (event.key === "Escape" && !busy) { event.preventDefault(); closeEditor(); } }}>
      <div className="director-speech-edit-fields">{edit.words.map(({ segment, word, value }, index) => <label key={`${segment}:${word}`}>
        {edit.words.length === 1 ? "Correct word" : `Word ${index + 1}`}
        <input ref={index === edit.words.length - 1 ? input : undefined} value={value} maxLength={512} disabled={busy}
          placeholder="Removed" onChange={(event) => changeWord(index, event.target.value)} />
      </label>)}</div>
      <small>Clear a field to remove the word. Enter two words to split it.</small>
      <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={busy || !nextWord}
          onClick={() => { if (nextWord) setEdit({ ...edit, words: [...edit.words, nextWord] }); }}>Include next word</button>
        <button type="submit" className="button" disabled={busy || !hasCorrection}>
          {busy ? "Saving…" : "Save corrections"}
        </button>
        <button type="button" className="button button--quiet" disabled={busy} onClick={closeEditor}>Cancel</button>
      </div>
    </form>}
    {message && <small role="status">{message}</small>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </section>;
}

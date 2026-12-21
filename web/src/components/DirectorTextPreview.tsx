import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { directorWordPattern } from "../../../src/director-text-search.mjs";
import { api } from "../api";
import { useApi } from "../hooks";
import { formatDirectorTime } from "../director-time";
import { playbackTextIndex, showInTranscript } from "../director-text-playback";
import { screenTextEntries, trackTextEntries, trackTextUrl, typingTextAt, type ScreenTextSource, type TextEntry, type TextReveal } from "../director-text-sources";
import type { DirectorTrack, TrackDetails } from "./DirectorMetadata";
import { screenSnapshotUrl, type Snapshots } from "./DirectorScreenOcr";

type Playback = { position: number; seek: (time: number) => void; reveal: TextReveal | null;
  query: string; clearReveal: () => void };
const entriesPerPage = 24;

function indexed(entries: TextEntry[]) {
  return entries.flatMap(({ sourceUs }, index) => sourceUs == null ? [] : [{ time: sourceUs, index }])
    .sort((left, right) => left.time - right.time);
}

function TextPane({ entries, active, start, page, follow, showTyping, position, seek, reveal, query }: Omit<Playback, "clearReveal"> & {
  entries: TextEntry[]; active: number; start: number; page: number; follow: boolean; showTyping?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLElement>(null);
  const selected = useRef<HTMLElement>(null);
  const pattern = useMemo(() => directorWordPattern(query), [query]);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [page]);
  useLayoutEffect(() => {
    if (reveal || follow) showInTranscript(panel.current, reveal ? selected.current : current.current);
  }, [active, entries, follow, reveal, page]);

  return <div ref={panel} className="director-speech-text director-preview-text" role="region" aria-label="Source text" tabIndex={0}>
    {entries.map((source, index) => {
      const { text, sourceUs, context } = source;
      const entry = start + index;
      const isActive = entry === active;
      const match = reveal?.entry === entry ? reveal : null;
      const visible = showTyping && follow && source.keyTimes && sourceUs != null
        ? (position < sourceUs ? "" : isActive ? typingTextAt(source, position) : text)
        : text;
      const runs: ReactNode[] = [];
      let end = 0;
      for (const found of pattern ? visible.matchAll(pattern) : []) {
        const chosen = match?.from === found.index;
        runs.push(visible.slice(end, found.index), <mark key={found.index} ref={chosen ? selected : undefined}
          className={chosen ? "director-speech-match is-selected" : "director-speech-match"}>{found[0]}</mark>);
        end = found.index + found[0].length;
      }
      return <article key={entry} ref={isActive ? current : undefined} aria-current={isActive ? "true" : undefined}>
        {(sourceUs != null || context) && <header>
          {sourceUs != null && <button type="button" className="director-preview-time"
            onClick={() => seek(sourceUs)}>{formatDirectorTime(sourceUs / 1000)}</button>}
          {context && <small>{context}</small>}
        </header>}
        <p>{runs}{visible.slice(end)}{!text && !showTyping && "No text detected."}</p>
      </article>;
    })}
  </div>;
}

function PageControls({ page, pages, follow, timed, changePage, setFollow }: {
  page: number; pages: number; follow: boolean; timed: boolean;
  changePage: (page: number) => void; setFollow: (follow: boolean) => void;
}) {
  return <div className="director-actions director-preview-controls">
    {timed && <label className="object-editor-check">
      <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.currentTarget.checked)} />Follow playback
    </label>}
    {pages > 1 && <>
      <button type="button" className="button button--quiet" disabled={page <= 0} onClick={() => changePage(page - 1)}>Previous page</button>
      <button type="button" className="button button--quiet" disabled={page + 1 >= pages} onClick={() => changePage(page + 1)}>Next page</button>
    </>}
  </div>;
}

export function DirectorTrackTextPreview({ contentId, track, keyboardTime, alignedKeyboard,
  player, hasRecording, ...playback }: Playback & {
  contentId: number; track: DirectorTrack; keyboardTime?: (time: number) => number;
  alignedKeyboard?: DirectorTrack; player: RefObject<HTMLVideoElement | null>; hasRecording: boolean;
}) {
  const { reveal, position, seek, clearReveal } = playback;
  const path = trackTextUrl(contentId, track.id, track.revision);
  const typing = track.kind === "keyboard" && Boolean(keyboardTime);
  const { data, loading, error, reload } = useApi<{ track: TrackDetails }>(path);
  const { data: timing, error: typingError } = useApi<{ track: TrackDetails }>(typing ? `${path}&typing=1` : null);
  const { data: keyboard, loading: keyboardLoading } = useApi<{ track: TrackDetails }>(
    alignedKeyboard && keyboardTime ? trackTextUrl(contentId, alignedKeyboard.id, alignedKeyboard.revision) : null);
  const [browse, setBrowse] = useState<number | null>(null);
  const details = data?.track.id === track.id && data.track.revision === track.revision ? data.track : null;
  const timedDetails = timing?.track.id === track.id && timing.track.revision === track.revision ? timing.track : null;
  const markerTrack = keyboard?.track.id === alignedKeyboard?.id && keyboard?.track.revision === alignedKeyboard?.revision
    ? keyboard?.track : null;
  const entries = useMemo(() => {
    const source = timedDetails ?? details;
    return source ? trackTextEntries(source, keyboardTime, markerTrack, hasRecording) : [];
  }, [timedDetails, details, keyboardTime, markerTrack, hasRecording]);
  const clock = useMemo(() => indexed(entries), [entries]);
  const follow = browse == null && !reveal;
  const [typingPosition, setTypingPosition] = useState<number | null>(null);
  useEffect(() => {
    const video = player.current;
    if (!video || !timedDetails || !follow) return;
    let frame = 0;
    const tick = () => {
      setTypingPosition(Math.round(video.currentTime * 1_000_000));
      if (!video.paused && !video.ended) frame = requestAnimationFrame(tick);
    };
    const sync = () => { cancelAnimationFrame(frame); tick(); };
    const events = ["play", "pause", "seeking", "seeked", "ended"];
    for (const event of events) video.addEventListener(event, sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      for (const event of events) video.removeEventListener(event, sync);
    };
  }, [timedDetails, player, follow]);

  const displayPosition = timedDetails && follow ? typingPosition ?? position : position;
  const cursor = playbackTextIndex(clock, displayPosition);
  const active = displayPosition > (entries[cursor]?.endUs ?? Infinity) ? -1 : cursor;
  const pages = Math.max(1, Math.ceil(entries.length / entriesPerPage));
  const page = Math.min(pages - 1, reveal ? Math.floor(reveal.entry / entriesPerPage)
    : browse ?? Math.floor(Math.max(0, cursor) / entriesPerPage));
  const start = page * entriesPerPage;
  const visible = useMemo(() => entries.slice(start, start + entriesPerPage), [entries, start]);
  const seekResult = useEffectEvent((time: number) => seek(time));
  const result = reveal ? entries[reveal.entry] : null;
  const firstKey = reveal && result?.keyTimes?.[Array.from(result.text.slice(0, reveal.from)).length];
  const target = result?.sourceUs == null || (typing && !timedDetails && typingError == null) ? null
    : Math.max(result.sourceUs, firstKey == null ? result.sourceUs : firstKey - 750_000);
  useEffect(() => {
    if (!reveal) return;
    setBrowse(null);
    if (target != null) seekResult(target);
  }, [reveal, target]);

  if (error != null) return <p className="inline-error" role="alert">
    Could not load source text. <button type="button" className="button button--quiet" onClick={() => void reload()}>Retry</button>
  </p>;
  if (!details && !timedDetails) return <p role="status">{loading ? "Loading text…" : "Waiting for the current text revision…"}</p>;
  if (!entries.length) return <p className="director-status-note">
    {track.kind === "keyboard" ? "No reconstructed text in this keyboard capture." : "No text in this source."}
  </p>;

  return <>
    {!clock.length && (track.kind === "keyboard" || track.kind === "speech") && <p className="director-status-note">
      {track.kind === "keyboard" ? "Awaiting keyboard alignment." : "Awaiting audio alignment."}
    </p>}
    {!clock.length && !keyboardLoading && (track.kind === "chat" || track.kind === "terminal" || track.kind === "text") &&
      <p className="director-status-note">Untimed text</p>}
    {keyboardLoading && alignedKeyboard && !markerTrack && <small role="status">Loading keyboard sync markers…</small>}
    {typingError != null && <small role="status">Character timing unavailable. Playback follows whole entries.</small>}
    <PageControls page={page} pages={pages} follow={follow} timed={Boolean(clock.length)}
      changePage={(page) => { clearReveal(); setBrowse(page); }}
      setFollow={(enabled) => { clearReveal(); setBrowse(enabled ? null : page); }} />
    <TextPane {...playback} position={displayPosition} entries={visible} start={start} active={active}
      follow={follow} showTyping={typing} page={page} />
  </>;
}

type ScreenPage = { data: Snapshots; from: number; to: number };

export function DirectorScreenTextPreview({ source, ...playback }: Playback & { source: ScreenTextSource }) {
  const { id, pages, savedOffsetMs, offsetMs } = source;
  const { position, reveal, seek, clearReveal } = playback;
  const [page, setPage] = useState<ScreenPage | null>(null);
  const [browse, setBrowse] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const cache = useRef(new Map<number, Snapshots>());
  const deltaMs = (offsetMs ?? savedOffsetMs) - savedOffsetMs;
  const follow = offsetMs != null && browse == null && !reveal;
  const time = position / 1000 - deltaMs;
  const playhead = useEffectEvent(() => time);
  const requested = reveal?.page ?? (follow ? null : browse ?? 0);
  const needsPage = !page || (requested == null ? time < page.from || time >= page.to : page.data.page !== requested);

  useEffect(() => {
    if (!needsPage || !pages) return;
    const controller = new AbortController();
    const signal = controller.signal;
    async function read(number: number) {
      const cached = cache.current.get(number);
      if (cached) return cached;
      const data = await api<Snapshots>(screenSnapshotUrl(id, number), { signal });
      signal.throwIfAborted();
      if (cache.current.size >= 16) cache.current.delete(cache.current.keys().next().value!);
      cache.current.set(number, data);
      return data;
    }
    async function load() {
      try {
        setFailed(false);
        let number = requested ?? 0;
        if (requested == null) {
          const target = playhead();
          let low = 0;
          let high = pages - 1;
          while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            const candidate = await read(middle);
            if ((candidate.snapshots[0]?.sourceMs ?? Infinity) <= target) low = middle;
            else high = middle - 1;
          }
          number = low;
        }
        const data = await read(number);
        const next = number + 1 < pages ? await read(number + 1) : null;
        if (!signal.aborted) setPage({
          data, from: number ? data.snapshots[0]?.sourceMs ?? -Infinity : -Infinity,
          to: next?.snapshots[0]?.sourceMs ?? Infinity,
        });
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [needsPage, page, id, pages, requested, retry]);

  const entries = useMemo(() => page ? screenTextEntries(page.data, { savedOffsetMs, offsetMs }) : [], [page, savedOffsetMs, offsetMs]);
  const clock = useMemo(() => indexed(entries), [entries]);
  const active = playbackTextIndex(clock, position);
  const seekResult = useEffectEvent((time: number) => seek(time));
  const target = reveal && !needsPage ? entries[reveal.entry]?.sourceUs : null;
  useEffect(() => {
    if (!reveal) return;
    setBrowse(null);
    if (target != null) seekResult(target);
  }, [reveal, target]);

  return <>
    {offsetMs == null && <p className="director-status-note">Awaiting screen video alignment.</p>}
    <PageControls page={requested ?? page?.data.page ?? 0} pages={pages} follow={follow} timed={offsetMs != null && pages > 0}
      changePage={(page) => { clearReveal(); setBrowse(page); }}
      setFollow={(enabled) => { clearReveal(); setBrowse(enabled ? null : page?.data.page ?? 0); }} />
    {failed ? <p className="inline-error" role="alert">Could not load screen text.{" "}
      <button type="button" className="button button--quiet" onClick={() => setRetry((attempt) => attempt + 1)}>Retry</button>
    </p> : needsPage && pages > 0 ? <p role="status">Loading screen text…</p> : !entries.length
      ? <p className="director-status-note">No screen text snapshots.</p>
      : <TextPane {...playback} entries={entries} start={0} active={active} page={page?.data.page ?? 0} follow={follow} />}
  </>;
}

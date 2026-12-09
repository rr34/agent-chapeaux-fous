import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { formatDirectorTime } from "../director-time";
import { playbackTextIndex, showInTranscript } from "../director-text-playback";
import { speechWordText } from "../director-speech-time";
import type { DirectorTrack, TrackDetails } from "./DirectorMetadata";
import { screenSnapshotUrl, type Snapshots } from "./DirectorScreenOcr";

type Entry = { text: string; sourceUs: number | null; context?: string };
type Playback = { position: number; seek: (time: number) => void };
type Placement = { line: number; endLine: number; sourceUs: number | null };
const entriesPerPage = 24;

function transcriptEntries(text: string, placements: readonly Placement[]) {
  if (!placements.length) return text.trim() ? [{ text, sourceUs: null }] : [];
  const lines = text.split(/\r?\n/u);
  const entries: Entry[] = [];
  let cursor = 0;
  function include(start: number, end: number, sourceUs: number | null) {
    const text = lines.slice(start, end).join("\n").trim();
    if (text) entries.push({ text, sourceUs });
  }
  for (const { line, endLine, sourceUs } of placements) {
    include(cursor, line - 1, null);
    include(line - 1, endLine, sourceUs);
    cursor = endLine;
  }
  include(cursor, lines.length, null);
  return entries;
}

function indexed(entries: Entry[]) {
  return entries.flatMap(({ sourceUs }, index) => sourceUs == null ? [] : [{ time: sourceUs, index }])
    .sort((left, right) => left.time - right.time);
}

function TextPane({ entries, active, page, follow, seek }: {
  entries: Entry[]; active: number; page: number; follow: boolean; seek: Playback["seek"];
}) {
  const panel = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [page]);
  useLayoutEffect(() => {
    if (follow) showInTranscript(panel.current, current.current);
  }, [active, entries, follow, page]);

  return <div ref={panel} className="director-speech-text director-preview-text" role="region" aria-label="Source text" tabIndex={0}>
    {entries.map(({ text, sourceUs, context }, index) => <article key={index}
      ref={index === active ? current : undefined} aria-current={index === active ? "true" : undefined}>
      <header>
        {sourceUs == null ? <small>Untimed</small> : <button type="button" className="director-preview-time"
          onClick={() => seek(sourceUs)}>{formatDirectorTime(sourceUs / 1000)}</button>}
        {context && <small>{context}</small>}
      </header>
      <p>{text}</p>
    </article>)}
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

export function DirectorTrackTextPreview({ contentId, track, placements, keyboardTime, position, seek }: Playback & {
  contentId: number; track: DirectorTrack; placements?: Placement[]; keyboardTime?: (time: number) => number;
}) {
  const { data, loading, error, reload } = useApi<{ track: TrackDetails }>(
    `/api/content-items/${contentId}/metadata-tracks/${track.id}?revision=${track.revision}`,
  );
  const [browse, setBrowse] = useState<number | null>(null);
  const details = data?.track.id === track.id && data.track.revision === track.revision ? data.track : null;
  const entries = useMemo<Entry[]>(() => {
    if (!details) return [];
    if (details.kind === "keyboard") return (details.data.textEntries ?? []).map(({ startUs, text, window }) => ({
      sourceUs: keyboardTime?.(startUs) ?? null, text, context: window?.title || window?.app || undefined,
    }));
    if (details.kind === "speech") return (details.data.segments ?? []).map((segment) => ({
      sourceUs: null,
      context: `Audio time ${formatDirectorTime(segment.startMs)}`,
      text: segment.words.length ? segment.words.map((_, index) => speechWordText(segment, index)).join("") : segment.text,
    }));
    return transcriptEntries(details.data.text ?? details.originalText ?? "", placements ?? []);
  }, [details, keyboardTime, placements]);
  const clock = useMemo(() => indexed(entries), [entries]);
  const active = playbackTextIndex(clock, position);
  const pages = Math.max(1, Math.ceil(entries.length / entriesPerPage));
  const page = Math.min(pages - 1, browse ?? Math.floor(Math.max(0, active) / entriesPerPage));
  const start = page * entriesPerPage;
  const visible = useMemo(() => entries.slice(start, start + entriesPerPage), [entries, start]);

  if (error != null) return <p className="inline-error" role="alert">
    Could not load source text. <button type="button" className="button button--quiet" onClick={() => void reload()}>Retry</button>
  </p>;
  if (!details) return <p role="status">{loading ? "Loading text…" : "Waiting for the current text revision…"}</p>;
  if (!entries.length) return <p className="director-status-note">
    {track.kind === "keyboard" ? "No reconstructed text in this keyboard capture." : "No text in this source."}
  </p>;

  return <>
    {!clock.length && track.kind !== "text" && <p className="director-status-note">
      {track.kind === "keyboard" ? "Awaiting keyboard alignment."
        : track.kind === "speech" ? "Awaiting audio alignment." : "Awaiting transcript placement."}
    </p>}
    <PageControls page={page} pages={pages} follow={browse == null} timed={Boolean(clock.length)}
      changePage={setBrowse} setFollow={(follow) => setBrowse(follow ? null : page)} />
    <TextPane entries={visible} active={active >= start ? active - start : -1}
      follow={browse == null} page={page} seek={seek} />
  </>;
}

type ScreenPage = { data: Snapshots; from: number; to: number };

export function DirectorScreenTextPreview({ id, pages, savedOffsetMs, offsetMs, position, seek }: Playback & {
  id: number; pages: number; savedOffsetMs: number; offsetMs: number | null;
}) {
  const [page, setPage] = useState<ScreenPage | null>(null);
  const [browse, setBrowse] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const cache = useRef(new Map<number, Snapshots>());
  const deltaMs = (offsetMs ?? savedOffsetMs) - savedOffsetMs;
  const follow = offsetMs != null && browse == null;
  const time = position / 1000 - deltaMs;
  const playhead = useEffectEvent(() => time);
  const requested = follow ? null : browse ?? 0;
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

  const entries = useMemo<Entry[]>(() => page?.data.snapshots.map(({ sourceMs, lines }) => ({
    sourceUs: offsetMs == null ? null : (sourceMs + deltaMs) * 1000,
    context: offsetMs == null ? `Screen video time ${formatDirectorTime(sourceMs - savedOffsetMs)}` : undefined,
    text: lines.map(({ text }) => text).join("\n") || "No text detected.",
  })) ?? [], [page, offsetMs, deltaMs, savedOffsetMs]);
  const clock = useMemo(() => indexed(entries), [entries]);
  const active = playbackTextIndex(clock, position);

  return <>
    {offsetMs == null && <p className="director-status-note">Awaiting screen video alignment.</p>}
    <PageControls page={requested ?? page?.data.page ?? 0} pages={pages} follow={follow} timed={offsetMs != null && pages > 0}
      changePage={setBrowse} setFollow={(enabled) => setBrowse(enabled ? null : page?.data.page ?? 0)} />
    {failed ? <p className="inline-error" role="alert">Could not load screen text.{" "}
      <button type="button" className="button button--quiet" onClick={() => setRetry((attempt) => attempt + 1)}>Retry</button>
    </p> : needsPage && pages > 0 ? <p role="status">Loading screen text…</p> : !entries.length
      ? <p className="director-status-note">No screen text snapshots.</p>
      : <TextPane entries={entries} active={active} page={page?.data.page ?? 0} follow={follow} seek={seek} />}
  </>;
}

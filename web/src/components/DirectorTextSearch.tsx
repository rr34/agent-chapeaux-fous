import { useEffect, useRef, useState } from "react";
import { directorWordPattern } from "../../../src/director-text-search.mjs";
import { api } from "../api";
import { findSpeechMatches, speechWordText } from "../director-speech-time";
import { screenTextEntries, trackTextEntries, trackTextUrl, type ScreenTextSource, type TextEntry, type TextReveal } from "../director-text-sources";
import type { DirectorTrack, TrackDetails } from "./DirectorMetadata";
import { screenSnapshotUrl, type Snapshots } from "./DirectorScreenOcr";

type Result = TextReveal & { label: string; before: string; word: string; after: string };
const pageSize = 10;

function excerpt(text: string, from: number, length: number) {
  const start = Math.max(0, from - 56);
  const end = Math.min(text.length, from + length + 75);
  return {
    before: (start ? "…" : "") + text.slice(start, from),
    word: text.slice(from, from + length),
    after: text.slice(from + length, end) + (end < text.length ? "…" : ""),
  };
}

function searchEntries(entries: TextEntry[], pattern: RegExp, target: Omit<TextReveal, "entry" | "from">, label: string) {
  const found: Result[] = [];
  for (const [entry, { text }] of entries.entries()) {
    for (const match of text.matchAll(pattern)) {
      found.push({ ...target, label, entry, from: match.index, ...excerpt(text, match.index, match[0].length) });
    }
  }
  return found;
}

export function DirectorTextSearch({ contentId, tracks, screens, onOpen, onClear }: {
  contentId: number; tracks: DirectorTrack[]; screens: ScreenTextSource[]; onOpen: (result: TextReveal) => void; onClear: () => void;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ query: string; results: Result[]; failed: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function find() {
    const word = query.trim();
    const pattern = directorWordPattern(word);
    if (!pattern) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    onClear();
    setSearch(null);
    setPage(0);
    setLoading(true);
    const tasks = [
      ...tracks.map((track) => async () => {
        const { track: details } = await api<{ track: TrackDetails }>(trackTextUrl(contentId, track.id, track.revision), { signal });
        if (details.revision !== track.revision) throw new Error("The track changed.");
        const entries = trackTextEntries(details);
        const target = { source: `track:${track.id}`, query: word, revision: track.revision };
        if (details.kind !== "speech") return searchEntries(entries, pattern, target, track.label);
        const segments = details.data.segments ?? [];
        let previousSegment = -1;
        let offsets: number[] = [];
        return findSpeechMatches(segments, word).map((match, speechMatch) => {
          const segment = segments[match.segment];
          if (match.segment !== previousSegment) {
            previousSegment = match.segment;
            let offset = 0;
            offsets = segment.words.map((_, index) => {
              const start = offset;
              offset += speechWordText(segment, index).length;
              return start;
            });
          }
          let from = match.from;
          if (match.word != null) {
            const part = Number(match.key.split(":").at(-1));
            const words = speechWordText(segment, match.word).matchAll(/\S+/gu);
            from += offsets[match.word] + ([...words][part]?.index ?? 0);
          }
          return { ...target, label: track.label, entry: match.segment, from, speechMatch,
            ...excerpt(entries[match.segment].text, from, match.to - match.from) };
        });
      }),
      ...screens.map((screen) => async () => {
        const { pages } = await api<{ pages: number[] }>(
          `${screenSnapshotUrl(screen.id, 0)}&q=${encodeURIComponent(word)}`, { signal });
        const results: Result[] = [];
        for (const page of pages) {
          const snapshots = await api<Snapshots>(screenSnapshotUrl(screen.id, page), { signal });
          for (const result of searchEntries(screenTextEntries(snapshots, screen), pattern,
            { source: `ocr:${screen.id}`, query: word, page }, screen.label)) results.push(result);
        }
        return results;
      }),
    ];
    const results: Result[] = [];
    let failed = 0;
    for (let start = 0; start < tasks.length && !signal.aborted; start += 4) {
      const batch = await Promise.allSettled(tasks.slice(start, start + 4).map((run) => run()));
      for (const item of batch) {
        if (item.status === "fulfilled") {
          for (const result of item.value) results.push(result);
        } else failed++;
      }
    }
    if (signal.aborted) return;
    setSearch({ query: word, results, failed });
    setLoading(false);
  }

  return <section className="director-text-search" aria-label="Search text sources">
    <form className="director-actions" role="search" onSubmit={(event) => { event.preventDefault(); void find(); }}>
      <label>Search all text sources<input type="search" value={query} maxLength={200} placeholder="Search for a word"
        onChange={(event) => setQuery(event.target.value)} /></label>
      <button type="submit" className="button button--quiet" disabled={!query.trim()}>Search</button>
      {(search || loading) && <button type="button" className="button button--quiet" onClick={() => {
        request.current?.abort(); setQuery(""); setSearch(null); setLoading(false); onClear();
      }}>Clear</button>}
    </form>
    {loading && <small role="status">Searching text sources…</small>}
    {search && <>
      <small role="status">{search.results.length
        ? `${search.results.length} ${search.results.length === 1 ? "match" : "matches"} for “${search.query}”`
        : `No matches for “${search.query}”`}{search.failed > 0 && ` · Could not search ${search.failed} ${search.failed === 1 ? "source" : "sources"}.`}</small>
      {search.results.length > 0 && <ul className="director-text-results">
        {search.results.slice(page * pageSize, (page + 1) * pageSize).map((result, index) => <li key={page * pageSize + index}>
          <button type="button" className="button button--quiet" onClick={() => onOpen(result)}>
            <strong>{result.label}</strong>
            <span>{result.before}<mark className="director-speech-match">{result.word}</mark>{result.after}</span>
          </button>
        </li>)}
      </ul>}
      {search.results.length > pageSize && <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous results</button>
        <button type="button" className="button button--quiet" disabled={(page + 1) * pageSize >= search.results.length}
          onClick={() => setPage(page + 1)}>Next results</button>
      </div>}
    </>}
  </section>;
}

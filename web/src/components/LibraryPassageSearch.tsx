import { useState, type FormEvent } from "react";
import { copyText } from "../clipboard";
import { api } from "../api";
import { formatDirectorTime } from "../director-time";
import type { LibraryTag } from "./LibraryTagEditor";

type Passage = {
  contentId: number; trackId: number; startMs: number; endMs: number | null; directorPath: string; clipPath: string | null;
  title: string; groupName: string; excerpt: string; reason?: string;
};
type SearchResult = {
  passages: Passage[];
  matches?: Passage[];
  reviewed: boolean;
  reviewError?: string;
  truncated: boolean;
  unavailableTracks: number;
};

export function LibraryPassageSearch({ tags, groupId, groupName }: {
  tags: LibraryTag[]; groupId: number | null; groupName?: string;
}) {
  const [query, setQuery] = useState("");
  const [matchTag, setMatchTag] = useState("");
  const [sourceTag, setSourceTag] = useState("");
  const [review, setReview] = useState(true);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [prompt, setPrompt] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const tag = tags.find(({ slug }) => slug === matchTag);
  const missingKeywords = tag != null && !tag.description?.keywords?.length;
  const passages = result?.reviewed ? result.matches ?? [] : result?.passages ?? [];

  function makePrompt() {
    const source = tags.find(({ slug }) => slug === sourceTag);
    const reference = (tag: LibraryTag | undefined, fallback: string) =>
      tag ? `[@${tag.tag_id}] (${tag.label})` : `[${fallback}]`;
    setPrompt([
      `Search recordings with source tag ${reference(source, "any source tag")} for matches to ${reference(tag, "the search words below")} in [${groupName || "all Library groups"}].`,
      `Search words: [${query.trim() || "none specified"}].`,
      "Also consider these match tags: [none specified].",
      "",
      "Use Content Library transcript search. Brackets mark editable values. An @ followed by a tag ID refers to that exact Library tag. Use each match tag’s keywords for retrieval and its brief to judge the evidence. Try related search words when useful.",
      "Look for the strongest available payoff to each hook. If the payoff is partial or missing nearby, look later in the same recording. Explain what the payoff delivered and what remained unresolved. Give separated moments one suggestion with two labeled preview links. A useful hook can stand on its own when no payoff is found.",
      "Recommend up to three suggestions with a short reason to watch. Use the returned preview links with In and Out points, or a jump link when only the start is verified. If one suggestion fits several tag briefs, list it once and briefly explain each fit. Mention any material search limits.",
    ].join("\n"));
    setCopyStatus("");
  }

  async function copyPrompt() {
    if (prompt == null) return;
    try {
      await copyText(prompt);
      setCopyStatus("Prompt copied.");
    } catch {
      setCopyStatus("Could not copy the prompt. Select and copy the text above.");
    }
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    setSearching(true);
    setResult(null);
    setSearchError("");
    try {
      setResult(await api<SearchResult>("/api/content-transcript-search", {
        method: "POST", body: JSON.stringify({ query, matchTag, sourceTag, groupId, review }),
      }));
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : "Could not search transcript passages.");
    } finally { setSearching(false); }
  }

  return <details className="director-operation">
    <summary>Find transcript passages</summary>
    <form className="director-operation" onSubmit={(event) => void search(event)}>
      <div className="director-actions">
        <label>Match tag<select aria-label="Match tag" value={matchTag} disabled={searching} onChange={(event) => setMatchTag(event.target.value)}>
          <option value="">Use search words</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>
        <label>Source tag<select aria-label="Source tag" value={sourceTag} disabled={searching} onChange={(event) => setSourceTag(event.target.value)}>
          <option value="">All source tags</option>
          {tags.map(({ slug, label }) => <option key={slug} value={slug}>{label}</option>)}
        </select></label>
        <label>Search words<input value={query} maxLength={500} disabled={searching} onChange={(event) => setQuery(event.target.value)} /></label>
      </div>
      {tag?.description?.description && <p>{tag.description.description}</p>}
      {missingKeywords && <p className="inline-error">
        Open Edit tag and add searchable keywords for {tag.label}.
      </p>}
      <div className="director-actions">
        <label className="object-editor-check"><input type="checkbox" checked={review} disabled={searching}
          onChange={(event) => setReview(event.target.checked)} />Check matches with AI</label>
        <button className="button" type="submit" disabled={searching || missingKeywords || (!tag && !query.trim())}>
          {searching ? "Finding passages…" : "Find passages"}
        </button>
        {prompt === null && <button className="button button--quiet" type="button" onClick={makePrompt}>AI search prompt</button>}
      </div>
    </form>
    {prompt !== null && <div className="director-operation">
      <label className="director-prompt">Edit AI search prompt
        <textarea rows={7} value={prompt} onChange={(event) => { setPrompt(event.target.value); setCopyStatus(""); }} />
      </label>
      <div className="director-actions">
        <button className="button button--quiet" type="button" disabled={!prompt.trim()} onClick={() => void copyPrompt()}>Copy prompt</button>
        <button className="button button--quiet" type="button" onClick={() => { setPrompt(null); setCopyStatus(""); }}>Close prompt</button>
      </div>
      {copyStatus && <p role="status">{copyStatus}</p>}
    </div>}
    {searchError && <p className="inline-error" role="alert">{searchError}</p>}
    {result?.reviewError && <p role="status">{result.reviewError}</p>}
    {result?.truncated && <p className="director-status-note">Showing a bounded set of the strongest word matches.</p>}
    {result != null && result.unavailableTracks > 0 && <p className="director-status-note">
      Some matching transcripts still need alignment to their recording.
    </p>}
    {result && passages.length === 0 && <p role="status">{result.reviewed ? "AI found no strong match." : "No timed passages matched."}</p>}
    {passages.length > 0 && <ol>
      {passages.map((passage) => <li key={`${passage.contentId}:${passage.trackId}:${passage.startMs}`}>
        <a href={passage.clipPath ?? passage.directorPath}>{passage.title} · {formatDirectorTime(passage.startMs)}
          {passage.endMs != null && `–${formatDirectorTime(passage.endMs)}`}</a> <small>{passage.groupName}</small>
        <p>{passage.excerpt}</p>
        {passage.reason && <p>{passage.reason}</p>}
      </li>)}
    </ol>}
    {result?.reviewed && result.passages.length > 0 && <details>
      <summary>Word matches</summary>
      <ul>{result.passages.map((passage) => <li key={`${passage.contentId}:${passage.trackId}:${passage.startMs}`}>
        <a href={passage.clipPath ?? passage.directorPath}>{passage.title} · {formatDirectorTime(passage.startMs)}
          {passage.endMs != null && `–${formatDirectorTime(passage.endMs)}`}</a>
        <p>{passage.excerpt}</p>
      </li>)}</ul>
    </details>}
  </details>;
}

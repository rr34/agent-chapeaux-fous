import { mariaDbSearchSnippet, mariaDbTextMatch } from "../mariadb-search.mjs";

export class TranscriptSearchProvider {
  constructor(libraryPassageSearch) {
    this.id = "transcripts";
    this.description = "Timed speech passages from Content Library recordings.";
    this.capabilities = { snippets: true };
    this.libraryPassageSearch = libraryPassageSearch;
  }

  search({ query, mode, contextTokens, limit, options }) {
    const result = this.libraryPassageSearch.search({ ...options, query });
    const hits = result.passages.slice(0, limit).map((passage) => {
      const match = mariaDbTextMatch(passage.excerpt, { query: passage.matchedTerms[0] });
      return {
        kind: "transcript_passage",
        id: String(passage.contentId),
        ref: passage.contentRef,
        source: "native:video",
        objectType: "video.content_item",
        title: passage.title,
        snippet: mariaDbSearchSnippet(passage.excerpt, match, contextTokens),
        matchedFields: ["transcript"],
        occurredAtUtc: passage.publishedAtUtc,
        actionRef: {
          content_id: passage.contentId,
          recording_file_id: passage.recordingId,
          track_id: passage.trackId,
          track_revision: passage.trackRevision,
          passage_start_ms: passage.startMs,
          passage_end_ms: passage.endMs,
          director_path: passage.directorPath,
          clip_path: passage.clipPath,
        },
      };
    });
    const hasMore = result.truncated || result.passages.length > limit;
    return {
      hits, hasMore, exhaustive: !hasMore && !result.unavailableTracks, matchMode: "terms",
      warnings: [
        ...(mode === "terms" ? [] : [`Timed transcripts use word matching. Requested ${mode} matching was unavailable.`]),
        ...(hasMore ? ["Timed transcript search returned a bounded set of candidates."] : []),
        ...(result.unavailableTracks ? ["Some matching speech tracks have no recording alignment."] : []),
      ],
    };
  }
}

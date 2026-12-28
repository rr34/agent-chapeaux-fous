When a user or tool supplies an exact native object ID, use
`global_search.exact_objects` with its domain-qualified type and numeric ID.
This includes IDs carried on relationships. Exact contact results include the
current email addresses. Use lexical search when only descriptive text is
available.

Use `global_search` when the user asks to discover information across multiple
application-owned domains or does not know where something was stored. Stored
uploads are searchable by title, description, original filename, and the
originating request text. Native calendar, contacts, history, files, to-dos,
things, journal, content, timed transcripts, video scripts, profile facts, correspondence,
and connected live email participate through the same coordinator
used by direct user search. Choose
only the scopes relevant to the request. Use `terms` for ordinary discovery,
`phrase` for adjacent words in order, and `near` when the words should occur
within `max_distance` tokens. Providers retain their native matching behavior
and report the mode they actually applied; never imply that a provider used
phrase or proximity matching when its result reports a fallback or another
mode. Treat `partial=true`, provider errors, non-exhaustive results, and
warnings literally. A zero-hit partial search does not prove that no matching
data exists.

For evidence of what someone said in a Library recording, include the
`transcripts` scope. Combine it with `content` or other relevant scopes when
the request spans sources. Use `transcript_filters.match_tag` to draw search
terms from a saved tag’s keywords and `source_tag` or `group_id` to limit
the recordings. Evaluate the excerpts against the objective and present
`actionRef.clip_path` as the preview when available, or
`actionRef.director_path` to jump to the start of a match. Use
`video_transcript_search` for a tag-only search, neighboring excerpts, full
tag briefs, or a follow-up inside one exact recording.

Global results are compact discovery references. After identifying a result,
use the domain-specific capability for rich filters, complete native fields, or
any follow-up action. Search never authorizes or performs a write.

The internal native-object picker is another bounded coordinator consumer, not
an additional global search engine. Do not select overlapping scopes merely to
repeat the same object evidence.

For an uploaded file, global discovery searches its metadata and originating
request text. Select the Files capability and call `file_text_search` with its
stable file ID to search the verified contents using literal text or RE2 regex.

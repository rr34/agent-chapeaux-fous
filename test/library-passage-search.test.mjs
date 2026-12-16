import assert from "node:assert/strict";
import test from "node:test";
import { normalizeLibraryTagBrief, readLibraryTagBrief } from "../src/library-tag-brief.mjs";
import { LibraryPassageSearch, matchedSpeechPassages, reviewLibraryPassages } from "../src/library-passage-search.mjs";

const segments = [
  { startMs: 100, endMs: 600, text: "The setup.", words: [{ word: " The setup.", startMs: 100, endMs: 600 }] },
  { startMs: 700, endMs: 1500, text: "Captionz preview.", words: [
    { word: " Captionz", corrected: " Captions", punctuated: " captions,", startMs: 720, endMs: 1100 },
    { word: " preview.", startMs: 1150, endMs: 1500 },
  ] },
  { startMs: 1600, endMs: 1900, text: "This is the result.", words: [] },
];

test("passage matching uses current words and maps their starts to the recording clock", () => {
  const [passage] = matchedSpeechPassages(segments, {
    terms: ["captions", "captionz"], preferredTerms: ["captions"], offsetMs: 5000, durationMs: 20_000,
  });
  assert.deepEqual(passage, {
    startMs: 5720, endMs: 6500, contextStartMs: 5100, contextEndMs: 6900, matchedTerms: ["captions"], score: 3, excerpt: "captions, preview.",
    before: "The setup.", after: "This is the result.",
  });
  assert.deepEqual(matchedSpeechPassages(segments, {
    terms: ["captions"], preferredTerms: [], offsetMs: 5000, durationMs: 5500,
  }), []);
});

test("passage matching searches a repaired sentence across its original timed fragments", () => {
  const fragments = ["Little", "pieces", "are", "coming", "off."];
  const speech = fragments.map((punctuated, index) => ({ startMs: index * 200, endMs: index * 200 + 150,
    text: `${punctuated}.`, words: [{ word: `${punctuated}.`, punctuated, startMs: index * 200, endMs: index * 200 + 150 }],
  }));
  const [match] = matchedSpeechPassages(speech, { terms: ["pieces", "coming"], preferredTerms: [], offsetMs: 700, durationMs: 2000 });
  assert.equal(match.excerpt, "Little pieces are coming off.");
  assert.deepEqual(match.matchedTerms, ["pieces", "coming"]);
  assert.equal(match.startMs, 700);
});

test("Library search returns the chosen tag brief and exact playable ranges with the recording identity", () => {
  const database = { prepare(sql) {
    if (sql.includes("MATCH(track.original_text")) return { all(query, pattern, groupId, slug, limit) {
      assert.match(query, /captions/u);
      assert.match(pattern, /ai/u);
      assert.equal(groupId, 9);
      assert.equal(slug, "livestream");
      assert.equal(limit, 25);
      return [{
        content_id: 75, recording_id: 12, track_id: 52, title: "Caption walkthrough",
        recording_duration_ms: 20000, group_name: "Time v3", sequence: 8, video_duration_ms: 20000,
        published_at_utc: "2026-09-01T00:00:00.000Z",
      }];
    } };
    const brief = { tag_id: 52, slug: "show-the-result", label: "Show the result", description: JSON.stringify({ description: "Find captions on the preview", keywords: ["captions"], search_guidance: "Look for a demo of typography." }) };
    if (sql.includes("WHERE tag_id = ?")) return { get(id) {
      if (id === 52) return brief;
      if (id === 12) return { tag_id: 12, slug: "livestream", label: "Livestream", description: null };
    } };
    if (sql.includes("WHERE slug = ? OR label = ?")) return { get(label) {
      return label === "livestream" ? { tag_id: 12, slug: "livestream", label: "Livestream", description: null } : brief;
    } };
    return { all() { return [brief]; } };
  } };
  const service = new LibraryPassageSearch({
    directorTracks: { database, read: () => ({ revision: 4, data: { recording: { fileId: 12, audioStartMs: 5000 }, segments } }) },
    organizer: {},
  });
  const result = service.search({ matchTag: "show-the-result", sourceTag: "livestream", groupId: 9, query: "AI captions" });
  assert.equal(result.brief.description.description, "Find captions on the preview");
  assert.deepEqual(result.brief.description.keywords, ["captions"]);
  assert.ok(!result.terms.includes("typography"));
  assert.equal(result.passages[0].clipPath, "#director/75?at=5720&out=6500&source=12");
  assert.equal(result.passages[0].contextClipPath, "#director/75?at=5100&out=6900&source=12");
  assert.equal(result.passages[0].directorPath, "#director/75?at=5720&source=12");
  assert.equal(result.passages[0].trackRevision, 4);
  assert.deepEqual(result.passages[0].tags, [result.brief]);
  const exact = service.search({ matchTag: "[@52]", source_tag_id: 12, groupId: 9, query: "AI captions" });
  assert.deepEqual(exact, result);
  assert.deepEqual(service.search({ matchTag: "@52", sourceTag: "[@12]", groupId: 9, query: "AI captions" }), result);
  assert.equal(result.brief.tag_ref, "agent-slayer://content-tags/52");
  assert.throws(() => service.search({ matchTag: "@999", query: "captions" }), { statusCode: 404 });
});

test("a follow-up searches the exact Library recording after the hook before ranking candidates", () => {
  const minute = 60_000;
  const timed = (startMs, text) => ({ startMs, endMs: startMs + 3000, text, words: [] });
  const transcript = [
    ...Array.from({ length: 5 }, (_, index) => [
      timed((1 + 2 * index) * minute, "Caption resize appears again."),
      timed((2 + 2 * index) * minute, "Keep going."),
    ]).flat(),
    timed(12 * minute, "Why does the caption resize?"),
    timed(47 * minute, "The caption now fits both layouts."),
  ];
  const database = { prepare(sql) {
    if (sql.includes("MATCH(track.original_text")) return { all(query, contentId, limit) {
      assert.match(sql, /AND item\.content_id = \?/u);
      assert.equal(query, "caption resize");
      assert.equal(contentId, 75);
      assert.equal(limit, 25);
      return [{
        content_id: 75, recording_id: 12, track_id: 52, title: "Caption walkthrough",
        recording_duration_ms: 60 * minute, group_name: "Time v3",
      }];
    } };
    return { all() { return []; } };
  } };
  const service = new LibraryPassageSearch({
    directorTracks: { database, read: (contentId, trackId) => {
      assert.deepEqual([contentId, trackId], [75, 52]);
      return { revision: 4, data: { recording: { fileId: 12, audioStartMs: 0 }, segments: transcript } };
    } },
    organizer: {},
  });
  const result = service.search({ content_id: 75, after_ms: 12 * minute, query: "caption resize" });
  assert.deepEqual(result.passages.map(({ clipPath }) => clipPath), ["#director/75?at=2820000&out=2823000&source=12"]);
  assert.equal(result.truncated, false);
  assert.throws(() => service.search({ after_ms: 0, query: "caption" }), { statusCode: 400 });
  assert.throws(() => service.search({ content_id: "75", query: "caption" }), { statusCode: 400 });
});

test("AI passage review can select only a supplied recording and timestamp", async () => {
  const passages = [{ startMs: 2000, excerpt: "First", before: "", after: "" },
    { startMs: 8000, excerpt: "Second", before: "", after: "" }];
  const ledger = { append() {} };
  const result = { query: "caption", brief: null, passages };
  const transport = { runTurn: async () => ({ text: JSON.stringify({ matches: [
    { index: 1, reason: "Demonstrates the effect." },
  ] }) }) };
  const reviewed = await reviewLibraryPassages(result, { transport, model: "fixture", ledger });
  assert.deepEqual(reviewed.matches, [{ ...passages[1], reason: "Demonstrates the effect." }]);
  const unavailable = await reviewLibraryPassages(result, {
    transport: { runTurn: async () => ({ text: JSON.stringify({ matches: [{ index: 9, reason: "Invalid" }] }) }) },
    model: "fixture", ledger,
  });
  assert.equal(unavailable.reviewed, false);
  assert.deepEqual(unavailable.passages, passages);
});


test("a selected tag with only an old overview reports missing keywords before retrieval", () => {
  const service = new LibraryPassageSearch({
    directorTracks: { database: { prepare(sql) {
      assert.match(sql, /FROM content_tags/u);
      return { get: () => ({ slug: "captions", label: "Captions", description: "Old overview" }) };
    } } },
    organizer: {},
  });
  assert.throws(() => service.search({ query: "captions", matchTag: "captions" }),
    { message: "Add searchable keywords to the Library tag “Captions”.", statusCode: 400 });
});


test("Library tag briefs require both members of every hook and payoff pair", () => {
  const hook_payoff_pairs = [
    { hook: " Will this caption survive a resize? ", payoff: " Show it on both layouts. " },
    { hook: "Where does the timing come from?", payoff: "Open the aligned transcript." },
  ];
  const brief = normalizeLibraryTagBrief({ hook_payoff_pairs });
  assert.deepEqual(readLibraryTagBrief(JSON.stringify(brief)).hook_payoff_pairs, [
    { hook: "Will this caption survive a resize?", payoff: "Show it on both layouts." },
    hook_payoff_pairs[1],
  ]);
  assert.throws(() => normalizeLibraryTagBrief({ hook_payoff_pairs: [{ hook: "What changed?" }] }), { statusCode: 400 });
  assert.throws(() => normalizeLibraryTagBrief({ hook_payoff_pairs: [{ hook: "What changed?", payoff: " " }] }), { statusCode: 400 });
});


test("Library tag briefs save all 100 keywords and reject a 101st", () => {
  const keywords = Array.from({ length: 100 }, (_, index) => `technical term ${index + 1}`);
  const saved = normalizeLibraryTagBrief({ keywords });
  assert.deepEqual(readLibraryTagBrief(JSON.stringify(saved)).keywords, keywords);
  assert.throws(() => normalizeLibraryTagBrief({ keywords: [...keywords, "one more"] }), { statusCode: 400 });
});

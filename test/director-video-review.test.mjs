import assert from "node:assert/strict";
import test from "node:test";
import { reviewDirectorVideo, videoReviewTranscript } from "../src/director-video-review.mjs";

test("video coaching sources the saved transcript without reading other Director material", () => {
  const content = { id: 4, title: "Existing title", primaryFileId: 10 };
  const organizer = { getContent: () => ({ transcript: "  Here is what I said.  ", description: "Other metadata." }) };
  assert.equal(videoReviewTranscript(content, organizer, {}), "Here is what I said.");
});

test("video coaching can use aligned speech when the video has no saved text transcript", () => {
  const content = { id: 4, primaryFileId: 10 };
  const organizer = { getContent: () => ({ transcript: null }), directorFiles: () => [] };
  const tracks = {
    *recordingStoryTracks() { yield { id: 12, kind: "speech" }; },
    read: () => ({ data: {
      recording: { fileId: 10, audioStartMs: 60_000 },
      segments: [{ startMs: 2000, endMs: 4000, text: "The result.", words: [] }],
    } }),
  };
  assert.equal(videoReviewTranscript(content, organizer, tracks), "[1:02] The result.");
});

test("video review gives the model only the transcript and returns suggestions without any tools", async () => {
  const transcript = "I showed how to save the preview.";
  const suggestions = {
    title: "Save a preview", description: "A walkthrough of saving the preview.",
    tags: ["preview"], hook: null, payoff: "The preview can be saved.", nextTake: ["Explain why saving matters."],
  };
  const events = [];
  const result = await reviewDirectorVideo({
    contentId: 4, transcript, model: "fixture", ledger: { append: (event) => events.push(event) },
    transport: { displayName: "Fixture", runTurn: async ({ input, tools }) => {
      assert.deepEqual(JSON.parse(input), { transcript });
      assert.deepEqual(tools, []);
      return { text: JSON.stringify(suggestions), usage: { inputTokens: 10 } };
    } },
  });
  assert.deepEqual(result, suggestions);
  assert.deepEqual(events.map(({ type }) => type), ["model.request", "model.response", "model.usage"]);
  assert.ok(events.every((event) => !JSON.stringify(event).includes(transcript)));
});

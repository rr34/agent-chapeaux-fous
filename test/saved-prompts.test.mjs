import assert from "node:assert/strict";
import test from "node:test";
import { SavedPrompts } from "../src/saved-prompts.mjs";

const tag = {
  mention: "@Vibe Coding Philosophies — Library tag #32",
  type: "video.content_tag",
  source: "native:video",
  id: 32,
  ref: "agent-slayer://content-tags/32",
  display: "Vibe Coding Philosophies",
};

test("saved prompts store exact draft text and normalize composer references before writing", () => {
  const text = `Search for ${tag.mention}.\n\nReturn two suggestions.\n`;
  let stored;
  const prompts = new SavedPrompts({ prepare(sql) {
    if (sql.includes("INSERT")) return { run(title, promptText, objectsJson) {
      stored = { saved_prompt_id: "7", title, prompt_text: promptText, selected_objects_json: objectsJson, revision: 1 };
      return { lastInsertRowid: "7" };
    } };
    return { get(id) { assert.equal(id, "7"); return stored; } };
  } });
  const created = prompts.create({
    title: " Clip search ",
    text,
    selectedObjectCandidates: [{ ...tag, label: "Library tag", selectionOrigin: "mention" }],
  });
  assert.deepEqual(created, { id: "7", revision: 1, title: "Clip search", text, selectedObjectCandidates: [tag] });
  assert.equal(stored.prompt_text, text);
  assert.deepEqual(prompts.get(7), created);
  assert.throws(() => prompts.create({ title: "Invalid", text, selectedObjectCandidates: [{ ...tag, ref: "wrong" }] }),
    { statusCode: 400 });
});

test("saved prompt updates and deletes require the current revision", () => {
  let revision = 2;
  let deleted = false;
  const prompts = new SavedPrompts({ prepare(sql) {
    if (sql.includes("UPDATE")) return { run(_title, _text, _references, id, expectedRevision) {
      assert.match(sql, /WHERE saved_prompt_id = \? AND revision = \?/u);
      assert.equal(id, "7");
      if (deleted || revision !== expectedRevision) return { changes: 0 };
      revision++;
      return { changes: 1 };
    } };
    if (sql.includes("DELETE")) return { run(id, expectedRevision) {
      assert.match(sql, /WHERE saved_prompt_id = \? AND revision = \?/u);
      assert.equal(id, "7");
      if (deleted || revision !== expectedRevision) return { changes: 0 };
      deleted = true;
      return { changes: 1 };
    } };
    return { get: () => deleted ? null : { revision } };
  } });
  assert.throws(() => prompts.update("7", { title: "Old", text: "Old body", revision: 1 }), { statusCode: 409 });
  assert.deepEqual(prompts.update("7", { title: "Current", text: "New body", revision: 2 }),
    { id: "7", revision: 3, title: "Current", text: "New body", selectedObjectCandidates: [] });
  assert.throws(() => prompts.delete("7", 2), { statusCode: 409 });
  prompts.delete("7", 3);
  assert.throws(() => prompts.delete("7", 3), { statusCode: 404 });
});

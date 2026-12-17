import { normalizeSelectedObjectCandidates } from "./native-object-search.mjs";

function invalid(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function promptIdentity(id) {
  const numeric = Number(id);
  if (!/^[1-9]\d*$/u.test(String(id)) || !Number.isSafeInteger(numeric)) throw invalid("Use a valid saved prompt ID.");
  return String(id);
}

function promptRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw invalid("Use the current saved prompt revision.");
  return revision;
}

function promptContent(input) {
  const title = typeof input?.title === "string" ? input.title.trim() : "";
  const text = typeof input?.text === "string" ? input.text : "";
  if (!title || title.length > 150) throw invalid("Enter a title of up to 150 characters.");
  if (!text.trim()) throw invalid("Enter prompt text.");
  let selectedObjectCandidates;
  try {
    selectedObjectCandidates = normalizeSelectedObjectCandidates(input.selectedObjectCandidates);
  } catch (error) {
    throw invalid(error.message);
  }
  return { title, text, selectedObjectCandidates };
}

function summary(row) {
  return { id: String(row.saved_prompt_id), title: row.title, revision: Number(row.revision) };
}

export class SavedPrompts {
  constructor(database) {
    this.database = database;
  }

  list() {
    return this.database.prepare("SELECT saved_prompt_id, title, revision FROM saved_prompts ORDER BY saved_prompt_id").all().map(summary);
  }

  get(id) {
    const row = this.database.prepare(`
      SELECT saved_prompt_id, title, prompt_text, selected_objects_json, revision
      FROM saved_prompts WHERE saved_prompt_id = ?
    `).get(promptIdentity(id));
    if (!row) throw invalid("Saved prompt not found.", 404);
    return { ...summary(row), text: row.prompt_text, selectedObjectCandidates: JSON.parse(row.selected_objects_json) };
  }

  create(input) {
    const content = promptContent(input);
    try {
      const result = this.database.prepare(`
        INSERT INTO saved_prompts (title, prompt_text, selected_objects_json) VALUES (?, ?, ?)
      `).run(content.title, content.text, JSON.stringify(content.selectedObjectCandidates));
      return { id: String(result.lastInsertRowid), revision: 1, ...content };
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY") throw invalid("A saved prompt already uses that title.", 409);
      throw error;
    }
  }

  update(id, input) {
    const promptId = promptIdentity(id);
    const revision = promptRevision(input?.revision);
    const content = promptContent(input);
    try {
      const result = this.database.prepare(`
        UPDATE saved_prompts
        SET title = ?, prompt_text = ?, selected_objects_json = ?, revision = revision + 1
        WHERE saved_prompt_id = ? AND revision = ?
      `).run(content.title, content.text, JSON.stringify(content.selectedObjectCandidates), promptId, revision);
      if (!result.changes) this.#stale(promptId);
      return { id: promptId, revision: revision + 1, ...content };
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY") throw invalid("A saved prompt already uses that title.", 409);
      throw error;
    }
  }

  delete(id, revision) {
    const promptId = promptIdentity(id);
    const result = this.database.prepare("DELETE FROM saved_prompts WHERE saved_prompt_id = ? AND revision = ?")
      .run(promptId, promptRevision(revision));
    if (!result.changes) this.#stale(promptId);
  }

  #stale(id) {
    const row = this.database.prepare("SELECT revision FROM saved_prompts WHERE saved_prompt_id = ?").get(id);
    if (!row) throw invalid("Saved prompt not found.", 404);
    throw invalid("This prompt changed. Reload it before updating or removing it.", 409);
  }
}

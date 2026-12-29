const name = { type: "string", minLength: 1, maxLength: 150 };
const id = { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,99}$" };
const kind = { type: "string", enum: ["characters", "languages", "channels"] };
const entry = {
  type: "object", additionalProperties: false,
  required: ["id", "revision"],
  properties: {
    id, revision: { type: "integer", minimum: 0, description: "0 to create. Use the read result revision to update." },
    name, description: { type: ["string", "null"], maxLength: 2000 },
    iconFileId: { type: ["integer", "null"], minimum: 1, description: "Existing image in Files. Null clears it." },
    quoteIcon: { type: "boolean", description: "Characters only. True uses quoted text as the icon and keeps any linked image available for later." },
    aliases: { type: "array", maxItems: 30, items: name }, archived: { type: "boolean" },
  },
};

const resultEntries = {
  type: "array",
  items: {
    type: "object", additionalProperties: false,
    properties: {
      ...entry.properties,
      system: { type: "boolean" },
    },
    required: ["id", "name", "description", "iconFileId", "aliases", "archived", "revision", "system"],
  },
};

export function registerDirectorStoryTools(registry, story) {
  const tools = registry.withCapability("video", {
    show_registry_find: { summary: "Find reusable storytelling characters, languages and channels by name, exact key or alias.",
      actionClasses: ["READ"], effectClassifications: ["READ-ONLY"] },
    show_registry_save: { summary: "Add or update reusable storytelling vocabulary in a single atomic batch.",
      actionClasses: ["CREATE", "UPDATE"], effectClassifications: ["MUTATING"] },
  });
  tools.register({
    name: "show_registry_find",
    title: "Find Director storytelling entries",
    description: "Read the reusable show registry before adding a pasted list of characters, languages, or channels. Search by name or alias and reuse matching IDs. Returns descriptions, icon file IDs, aliases, archival status and current revisions.",
    parameters: {
      type: "object", additionalProperties: false, required: ["kind"],
      properties: {
        kind, query: name, offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 100 }, includeArchived: { type: "boolean" },
      },
    },
    outputSchema: { type: "object", additionalProperties: false, required: ["entries", "nextOffset"],
      properties: { entries: resultEntries, nextOffset: { type: ["integer", "null"] } } },
    readResultCollectionPaths: ["/entries"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute({ kind: registryKind, ...query }) { return story.find(registryKind, query); },
  });
  tools.register({
    name: "show_registry_save",
    title: "Save Director storytelling entries",
    description: "Create or update 1–100 exact registry entries atomically. To import a pasted cast, resolve possible matches first, choose stable IDs for new entries and use revision 0. Ask about ambiguous duplicates. Omit unknown descriptions or icons so Director can ask for them later. Use the existing exact ID and current revision for an update. Pass archived true to retire an entry from new scripts.",
    parameters: {
      type: "object", additionalProperties: false, required: ["kind", "entries"],
      properties: { kind, entries: { type: "array", minItems: 1, maxItems: 100, items: entry } },
    },
    outputSchema: { type: "object", additionalProperties: false, required: ["entries"], properties: { entries: resultEntries } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    execute({ kind: registryKind, entries }) { return story.updateRegistry(registryKind, entries); },
  });
}

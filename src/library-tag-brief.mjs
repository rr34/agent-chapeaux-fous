const textField = (description, maxLength) => ({ type: "string", description, maxLength });
const listField = (description, maxLength, maxItems) => ({
  type: "array", description, maxItems, items: { type: "string", maxLength },
});

export const libraryTagBriefFields = {
  description: textField("Overview and core topics.", 4000),
  audience: textField("Intended audience and what they already know.", 2000),
  hooks: listField("Openings, questions, or premises worth looking for.", 500, 20),
  payoffs: listField("Answers, results, demonstrations, or takeaways.", 500, 20),
  keywords: listField("Words and variants to retrieve from speech transcripts.", 120, 30),
  search_guidance: textField("Related concepts, subjective selection criteria, and what to skip.", 4000),
};

export const libraryTagBriefSchema = {
  type: ["object", "null"], additionalProperties: false, properties: libraryTagBriefFields,
};

export function normalizeLibraryTagBrief(input) {
  if (input === null) return null;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw Object.assign(new Error("Provide a tag brief with named fields."), { statusCode: 400 });
  }
  if (Object.keys(input).some((field) => !Object.hasOwn(libraryTagBriefFields, field))) {
    throw Object.assign(new Error("The tag brief contains an unknown field."), { statusCode: 400 });
  }
  const brief = {};
  for (const [field, schema] of Object.entries(libraryTagBriefFields)) {
    if (!Object.hasOwn(input, field)) continue;
    const value = input[field];
    const valid = schema.type === "string"
      ? typeof value === "string" && value.length <= schema.maxLength
      : Array.isArray(value) && value.length <= schema.maxItems
        && value.every((entry) => typeof entry === "string" && entry.length <= schema.items.maxLength);
    if (!valid) throw Object.assign(new Error(`Invalid tag brief field: ${field}.`), { statusCode: 400 });
    brief[field] = typeof value === "string" ? value.trim() : [...new Set(value.map((entry) => entry.trim()).filter(Boolean))];
  }
  return brief;
}

export function readLibraryTagBrief(stored) {
  if (stored == null || stored === "") return null;
  try {
    const parsed = JSON.parse(stored);
    const brief = normalizeLibraryTagBrief(parsed);
    if (brief) return compactLibraryTagBrief(brief);
  } catch {
    // Plain text saved before structured briefs remains editable as the overview.
  }
  return { description: stored };
}

export function compactLibraryTagBrief(brief) {
  if (brief === null) return null;
  const fields = Object.entries(brief).filter(([, value]) => value.length > 0);
  return fields.length ? Object.fromEntries(fields) : null;
}

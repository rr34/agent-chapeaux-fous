const textField = (description, maxLength) => ({ type: "string", description, maxLength });
const listField = (description, maxLength, maxItems) => ({
  type: "array", description, maxItems, items: { type: "string", maxLength },
});

export const libraryTagBriefFields = {
  description: textField("Overview and core topics.", 4000),
  audience: textField("Intended audience and what they already know.", 2000),
  hook_payoff_pairs: {
    type: "array", maxItems: 20,
    description: "Paired examples. A payoff should fulfill its hook when possible. Partial payoffs can be useful for coaching.",
    items: {
      type: "object", additionalProperties: false, required: ["hook", "payoff"],
      properties: {
        hook: { ...textField("The opening promise, question, or premise.", 500), minLength: 1 },
        payoff: { ...textField("An answer, result, or demonstration intended to fulfill this hook.", 500), minLength: 1 },
      },
    },
  },
  keywords: listField("Words and variants to retrieve from speech transcripts.", 120, 100),
  search_guidance: textField("Related concepts, subjective selection criteria, and what to skip.", 4000),
};

export const libraryTagBriefSchema = {
  type: ["object", "null"], additionalProperties: false, properties: libraryTagBriefFields,
};

function normalizeHookPayoffPairs(value, schema) {
  const { required, properties } = schema.items;
  const validPair = (pair) => pair && typeof pair === "object" && !Array.isArray(pair)
    && Object.keys(pair).length === required.length
    && required.every((field) => Object.hasOwn(pair, field) && typeof pair[field] === "string"
      && pair[field].trim().length > 0 && pair[field].length <= properties[field].maxLength);
  if (!Array.isArray(value) || value.length > schema.maxItems || !value.every(validPair)) {
    throw Object.assign(new Error("Each hook and payoff pair needs a hook and a payoff."), { statusCode: 400 });
  }
  return value.map(({ hook, payoff }) => ({ hook: hook.trim(), payoff: payoff.trim() }));
}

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
    if (field === "hook_payoff_pairs") {
      brief[field] = normalizeHookPayoffPairs(value, schema);
      continue;
    }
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

export function libraryTagReference(value) {
  const text = String(value ?? "").trim();
  return /^\[([^\[\]]+)\]$/u.exec(text)?.[1].trim() ?? text;
}

export function libraryTagMentionId(value) {
  const match = /^@([1-9]\d*)$/u.exec(libraryTagReference(value));
  return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : null;
}

export function publicLibraryTag({ tag_id, slug, label, description }) {
  const id = Number(tag_id);
  return { tag_id: id, tag_ref: `agent-slayer://content-tags/${id}`, slug, label,
    description: readLibraryTagBrief(description) };
}

export function compactLibraryTagBrief(brief) {
  if (brief === null) return null;
  const fields = Object.entries(brief).filter(([, value]) => value.length > 0);
  return fields.length ? Object.fromEntries(fields) : null;
}

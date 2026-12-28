import { nativeFirstClassObjectTypes } from "./native-object-types.mjs";
import { matchingObjectTitles, objectTitleSequence, objectTitleTerms } from "./search/object-title-matching.mjs";
import { rankRequestMatch, requestMatchTerms } from "./search/request-matching.mjs";
import { mentionSequence, sequencedTitle } from "./sequence-title.mjs";

// Native object search is a bounded read path across searchable application
// domains. The catalog names selected columns in their authoritative tables;
// no object rows or searchable values are copied into another store.

const ignoredWords = new Set([
  "a", "about", "an", "and", "are", "can", "contact", "contacts", "could",
  "do", "entry", "entries", "for", "from", "group", "groups", "i", "in",
  "is", "item", "items", "journal", "log", "logs", "me", "my", "of",
  "on", "or", "please", "record", "records", "see", "some", "task",
  "tasks", "that", "the", "these", "this", "those", "to", "todo", "todos",
  "tracker", "trackers", "we", "what", "with", "would", "you",
]);

export const maximumSelectedObjects = 500;
const maximumLexicalCandidates = 6;

export const nativeObjectTypes = Object.freeze(nativeFirstClassObjectTypes
  .filter(({ searchType }) => searchType)
  .map((type) => Object.freeze({
    type: type.searchType, domainType: type.id, source: type.source, table: type.table, key: type.key,
    label: type.title, searchFields: type.searchFields, refPrefix: type.refPrefix,
    producerIdentityField: type.identity.field,
    producerReferenceField: type.reference.field,
    producerDisplayField: type.display.field,
  })));

const byType = new Map(nativeObjectTypes.map((definition) => [definition.type, definition]));
const byDomainType = new Map(nativeObjectTypes.map((definition) => [definition.domainType, definition]));

// Exact stable-reference rereads are deliberately broader than lexical search,
// except for domain states that are logically deleted and no longer eligible
// for ordinary agent context.
const exactCandidateReads = Object.freeze({
  contact: {
    display: "display_name", where: "status <> 'inactive'",
    fields: ["contact_kind", "status", "updated_at_utc"],
  },
  contact_method: {
    display: "COALESCE(NULLIF(CONCAT_WS(': ', label, value), ''), CAST(contact_method_id AS CHAR))",
    where: "contact_id IN (SELECT contact_id FROM contacts WHERE status <> 'inactive')",
    fields: ["contact_id", "method_kind", "label", "value"],
  },
  todo_group: { display: "name", where: "1 = 1", fields: ["updated_at_utc"] },
  todo: { display: "text", where: "1 = 1", fields: ["todo_group_id", "sequence", "status", "daily_paper_pinned", "updated_at_utc"] },
  physical_item_group: { display: "name", where: "1 = 1", fields: ["sort_position", "updated_at_utc"] },
  physical_item: { display: "name", where: "1 = 1", fields: ["physical_item_group_id", "status", "item_condition", "location_text", "version"] },
  journal_group: { display: "name", where: "1 = 1", fields: ["updated_at_utc"] },
  tracker: { display: "name", where: "1 = 1", fields: ["journal_group_id", "unit", "updated_at_utc"] },
  journal_entry: { display: "content_text", where: "1 = 1", fields: ["tracker_id", "number_value", "occurred_at_utc", "updated_at_utc"] },
  calendar_event: { display: "title", where: "1 = 1", fields: ["starts_at_utc", "status", "recurrence_rule", "updated_at_utc"] },
  calendar_routine: { display: "title", where: "1 = 1", fields: ["first_starts_at_utc", "recurrence_rule", "disabled_at_utc", "updated_at_utc"] },
  file: { display: "COALESCE(title, original_filename)", where: "1 = 1", fields: ["title", "original_filename", "media_kind", "mime_type", "updated_at_utc"] },
  profile_fact: { display: "fact_text", where: "1 = 1", fields: ["fact_type", "fact_status", "updated_at_utc"] },
  correspondence: { display: "COALESCE(subject, CONCAT(medium, ' ', direction))", where: "1 = 1", fields: ["medium", "direction", "occurred_at_utc"] },
  video_script: { display: "title", where: "1 = 1", fields: ["status", "version", "updated_at_utc"] },
  content_tag: { display: "label", where: "1 = 1", fields: ["slug"] },
  content_group: { display: "name", where: "1 = 1", fields: ["sort_position", "uses_sequence", "updated_at_utc"] },
  content_item: { display: "title", where: "1 = 1", fields: ["content_group_id", "sequence", "content_status", "updated_at_utc", "created_at_utc"] },
});
const missingExactCandidateRead = nativeObjectTypes.find(({ type }) => !exactCandidateReads[type]);
if (missingExactCandidateRead) {
  throw new Error(`Searchable object type ${missingExactCandidateRead.type} has no exact candidate read`);
}
const selectableObjectTypes = Object.freeze(nativeFirstClassObjectTypes
  .filter((type) => exactCandidateReads[type.searchType ?? type.id])
  .map((type) => Object.freeze({
    type: type.searchType ?? type.id, domainType: type.id, source: type.source,
    table: type.table, key: type.key, label: type.title, refPrefix: type.refPrefix,
    producerIdentityField: type.identity.field,
    producerReferenceField: type.reference.field,
    producerDisplayField: type.display.field,
  })));
const selectableByDomainType = new Map(selectableObjectTypes
  .map((definition) => [definition.domainType, definition]));


export const nativeExactObjectTypes = Object.freeze([...selectableByDomainType.keys()]);

function canonicalCandidateId(value, definition) {
  if (definition?.key == null) return null;
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value !== "string" || !/^[1-9]\d*$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function compact(value, maximum) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  return text ? text.slice(0, maximum) : null;
}

function canonicalOccurrenceStartsAtUtc(value, definition, index) {
  if (value == null) return null;
  if (definition?.domainType !== "calendar.event" || typeof value !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) {
    throw new TypeError(`selectedObjectCandidates[${index}].occurrenceStartsAtUtc is not a valid calendar occurrence identity.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new TypeError(`selectedObjectCandidates[${index}].occurrenceStartsAtUtc is not a valid calendar occurrence identity.`);
  }
  return value;
}

function descriptiveObjectMention(display, label, id) {
  const suffix = ` — ${label} #${String(id)}`;
  const maximumDisplayCharacters = Math.max(1, 499 - suffix.length);
  const boundedDisplay = display.length <= maximumDisplayCharacters
    ? display
    : `${display.slice(0, Math.max(1, maximumDisplayCharacters - 1)).trimEnd()}…`;
  return `@${boundedDisplay}${suffix}`;
}

export function normalizeSelectedObjectCandidates(value, { maximum = maximumSelectedObjects } = {}) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new TypeError("selectedObjectCandidates must be an array.");
  if (value.length > maximum) throw new TypeError(`At most ${maximum} selected objects are allowed.`);
  const output = [];
  const seen = new Set();
  for (const [index, candidate] of value.entries()) {
    const definition = selectableByDomainType.get(candidate?.type);
    if (!definition) throw new TypeError(`selectedObjectCandidates[${index}].type is not referenceable.`);
    const id = canonicalCandidateId(candidate?.id, definition);
    const display = compact(candidate?.display, 500);
    const mention = compact(candidate?.mention, 500);
    const occurrenceStartsAtUtc = canonicalOccurrenceStartsAtUtc(
      candidate?.occurrenceStartsAtUtc, definition, index,
    );
    const expectedRef = id == null ? null : `${definition.refPrefix}${encodeURIComponent(String(id))}`;
    const acceptedMentions = display && id != null
      ? new Set([`@${display}`, descriptiveObjectMention(display, definition.label, id)])
      : new Set();
    const sequence = pickerSequences[definition.type] && mention ? mentionSequence(mention) : null;
    if (display && id != null && sequence) {
      const numberedTitle = sequencedTitle(display, sequence);
      acceptedMentions.add(`@${numberedTitle}`);
      acceptedMentions.add(descriptiveObjectMention(numberedTitle, definition.label, id));
    }
    if (id == null || !display || !acceptedMentions.has(mention) || candidate?.source !== definition.source
        || candidate?.ref !== expectedRef) {
      throw new TypeError(`selectedObjectCandidates[${index}] is not a valid ${definition.label} identity.`);
    }
    const selectionKey = `${expectedRef}\n${occurrenceStartsAtUtc ?? "object"}`;
    if (seen.has(selectionKey)) continue;
    seen.add(selectionKey);
    output.push({ mention, type: definition.domainType, source: definition.source,
      id, ref: expectedRef, display,
      ...(occurrenceStartsAtUtc ? { occurrenceStartsAtUtc } : {}),
    });
  }
  return output;
}

export function objectSearchTerms(query) {
  if (typeof query !== "string" || query.length > 400) throw new TypeError("Object search text must be at most 400 characters.");
  const words = query.normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
  return [...new Set(words.flatMap((word) => word.split(/[-']/u))
    .filter((word) => word.length >= 2 && !ignoredWords.has(word)))].slice(0, 8);
}

function matchWhere(tokens, fields, extra = []) {
  const parts = [];
  const values = [];
  for (const token of tokens) {
    const pattern = `%${token}%`;
    for (const field of fields) {
      parts.push(`LOWER(COALESCE(${field}, '')) LIKE ?`);
      values.push(pattern);
    }
    for (const expression of extra) {
      parts.push(expression);
      values.push(pattern);
    }
  }
  return { sql: `(${parts.join(" OR ")})`, values };
}

function selectedSearchTypes(domainTypes) {
  if (domainTypes == null) return null;
  if (!Array.isArray(domainTypes)) throw new TypeError("Object search domainTypes must be an array.");
  const selected = new Set();
  for (const domainType of domainTypes) {
    const definition = byDomainType.get(domainType);
    if (!definition) throw new TypeError(`Object search domain type ${String(domainType)} is not searchable.`);
    selected.add(definition.type);
  }
  return selected;
}

function exactContentTagId(query) {
  const text = String(query ?? "").trim();
  const id = Number(text);
  return /^[1-9]\d*$/u.test(text) && Number.isSafeInteger(id) ? id : null;
}

function mentionedPositiveIntegers(query, maximum = 20) {
  const values = String(query ?? "").match(/\b[1-9]\d*\b/gu) ?? [];
  return [...new Set(values.map(Number).filter(Number.isSafeInteger))].slice(0, maximum);
}

const typoSearchFields = {
  contact: "c.display_name",
  tracker: "tracker.name",
  content_item: "content.title",
  content_group: "content_group.name",
};

function nameFragments(tokens) {
  return [...new Set(tokens.filter((token) => /^\p{L}{4,}$/u.test(token)).flatMap((token) => {
    const length = Math.floor(token.length / 2);
    return [token.slice(0, length), token.slice(-length)];
  }))];
}

function oneTypo(left, right) {
  if (Math.abs(left.length - right.length) > 1 || left === right) return false;
  const sharedLength = Math.min(left.length, right.length);
  let index = 0;
  while (index < sharedLength && left[index] === right[index]) index++;
  if (left.length !== right.length) {
    const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
    return shorter.slice(index) === longer.slice(index + 1);
  }
  return left.slice(index + 1) === right.slice(index + 1)
    || (left[index] === right[index + 1] && left[index + 1] === right[index]
      && left.slice(index + 2) === right.slice(index + 2));
}

const activeTodoSource = "todo_personal AS task JOIN todo_groups AS todo_group USING (todo_group_id)";

function visitCandidateSources(read, readNumberedTodos) {
  read("contact", "c.display_name",
    `c.contact_id AS id, c.display_name AS title, c.given_name, c.family_name,
     c.organization_name, c.contact_kind,
     (SELECT GROUP_CONCAT(tag.label ORDER BY tag.label SEPARATOR ', ')
      FROM contacts_tags_join AS assignment JOIN tags AS tag USING (tag_id)
      WHERE assignment.record_type = 'contact'
        AND assignment.record_id = CAST(c.contact_id AS CHAR)
        AND tag.is_active = 1) AS tag_labels`,
    "contacts AS c", "c.status = 'active'",
    ["c.display_name", "c.given_name", "c.family_name", "c.organization_name"],
    [`EXISTS (SELECT 1 FROM contacts_tags_join AS assignment
      JOIN tags AS tag USING (tag_id)
      WHERE assignment.record_type = 'contact'
        AND assignment.record_id = CAST(c.contact_id AS CHAR)
        AND tag.is_active = 1 AND LOWER(tag.label) LIKE ?)`],
    "c.display_name, c.contact_id");
  const contactMethodTitle = "COALESCE(NULLIF(CONCAT_WS(': ', method.label, method.value), ''), CAST(method.contact_method_id AS CHAR))";
  read("contact_method", contactMethodTitle, `method.contact_method_id AS id, ${contactMethodTitle} AS title,
      method.method_kind, method.label, method.value,
      method.contact_id AS parent_id, contact.display_name AS parent_title`,
    "contact_methods AS method JOIN contacts AS contact USING (contact_id)",
    "contact.status = 'active'",
    ["method.label", "method.value", "method.method_kind", "contact.display_name"], [],
    "contact.display_name, method.contact_method_id");

  read("todo_group", "g.name", "g.todo_group_id AS id, g.name AS title",
    "todo_groups AS g", "g.archived_at_utc IS NULL", ["g.name"], [], "g.name, g.todo_group_id");
  readNumberedTodos?.();
  read("todo", "task.text", `task.personal_task_id AS id, task.text AS title, task.status,
      task.sequence, task.todo_group_id AS parent_id, todo_group.name AS parent_title,
      task.related_contact_id AS contact_id, contact.display_name AS contact_title`,
    `${activeTodoSource}
      LEFT JOIN contacts AS contact ON contact.contact_id = task.related_contact_id
        AND contact.status <> 'inactive'`,
    "task.status IN ('todo', 'ai_suggested') AND todo_group.archived_at_utc IS NULL",
    ["task.text", "todo_group.name", "contact.display_name"], [], "task.personal_task_id DESC");

  read("physical_item_group", "physical_group.name", "physical_group.physical_item_group_id AS id, physical_group.name AS title",
    "physical_item_groups AS physical_group", "physical_group.archived_at_utc IS NULL",
    ["physical_group.name"], [], "physical_group.sort_position, physical_group.physical_item_group_id");
  read("physical_item", "item.name", `item.physical_item_id AS id, item.name AS title, item.status,
      item.item_condition, item.location_text, item.physical_item_group_id AS parent_id,
      physical_group.name AS parent_title`,
    "physical_items AS item JOIN physical_item_groups AS physical_group USING (physical_item_group_id)",
    "item.status NOT IN ('disposed', 'archived') AND physical_group.archived_at_utc IS NULL",
    ["item.name", "item.description", "item.personal_notes", "item.location_text",
      "item.manufacturer", "item.model_number", "item.serial_number", "physical_group.name"], [],
    "item.physical_item_id DESC");

  read("journal_group", "journal_group.name", "journal_group.journal_group_id AS id, journal_group.name AS title",
    "journal1_groups AS journal_group", "journal_group.archived_at_utc IS NULL",
    ["journal_group.name"], [], "journal_group.name, journal_group.journal_group_id");
  read("tracker", "tracker.name", `tracker.tracker_id AS id, tracker.name AS title, tracker.unit,
      tracker.journal_group_id AS parent_id, journal_group.name AS parent_title`,
    "journal2_trackers AS tracker JOIN journal1_groups AS journal_group USING (journal_group_id)",
    "tracker.archived_at_utc IS NULL AND journal_group.archived_at_utc IS NULL",
    ["tracker.name", "tracker.unit", "journal_group.name"], [], "tracker.name, tracker.tracker_id");
  const journalEntryTitle = "COALESCE(entry.content_text, CONCAT(CAST(entry.number_value AS CHAR), ' ', tracker.unit))";
  read("journal_entry", journalEntryTitle, `entry.journal_entry_id AS id, ${journalEntryTitle} AS title,
      entry.occurred_at_utc, entry.tracker_id AS parent_id, tracker.name AS parent_title,
      tracker.journal_group_id AS grandparent_id, journal_group.name AS grandparent_title`,
    `journal3_entries AS entry JOIN journal2_trackers AS tracker USING (tracker_id)
      JOIN journal1_groups AS journal_group USING (journal_group_id)`,
    "tracker.archived_at_utc IS NULL AND journal_group.archived_at_utc IS NULL",
    ["entry.content_text", "CAST(entry.number_value AS CHAR)", "tracker.name", "tracker.unit", "journal_group.name"], [],
    "entry.occurred_at_utc DESC, entry.journal_entry_id DESC");
  read("calendar_event", "event.title", `event.calendar_event_id AS id, event.title,
      event.starts_at_utc, event.location_text, event.status`,
    "calendar_events AS event", "event.status <> 'cancelled' AND COALESCE(event.ends_at_utc, event.starts_at_utc) >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MONTH)",
    ["event.title", "event.description", "event.location_text"], [],
    "event.starts_at_utc DESC, event.calendar_event_id DESC");
  read("calendar_routine", "routine.title", `routine.calendar_routine_id AS id, routine.title,
      routine.first_starts_at_utc, routine.time_zone, routine.recurrence_rule`,
    "calendar_routines AS routine", "routine.disabled_at_utc IS NULL",
    ["routine.title", "routine.description", "routine.location_text"], [],
    "routine.title, routine.calendar_routine_id");
  const fileTitle = "COALESCE(file.title, file.original_filename)";
  read("file", fileTitle, `file.file_id AS id, ${fileTitle} AS title,
      file.original_filename, file.description, file.media_kind, file.mime_type`,
    "files AS file", "1 = 1", ["file.title", "file.original_filename", "file.description"], [],
    "file.created_at_utc DESC, file.file_id DESC");
  read("profile_fact", "fact.fact_text", "fact.profile_fact_id AS id, fact.fact_text AS title, fact.fact_type, fact.fact_status",
    "profile_facts AS fact", "fact.fact_status = 'active'", ["fact.fact_text", "fact.fact_type"], [],
    "fact.profile_fact_id DESC");
  const correspondenceTitle = "COALESCE(item.subject, CONCAT(item.medium, ' ', item.direction))";
  read("correspondence", correspondenceTitle, `item.correspondence_id AS id, ${correspondenceTitle} AS title,
      item.body AS description, item.medium, item.direction, item.occurred_at_utc`,
    "correspondence AS item", "1 = 1", ["item.subject", "item.body", "item.internet_message_id"], [],
    "item.occurred_at_utc DESC, item.correspondence_id DESC");
  read("video_script", "script.title", "script.video_script_id AS id, script.title, script.status",
    "video_scripts AS script", "script.status = 'draft'", ["script.title"], [],
    "script.created_at_utc DESC, script.video_script_id DESC");
  read("content_group", "content_group.name", "content_group.content_group_id AS id, content_group.name AS title",
    "content_groups AS content_group", "content_group.archived_at_utc IS NULL", ["content_group.name"], [],
    "content_group.sort_position, content_group.content_group_id");
  read("content_tag", "tag.label", "tag.tag_id AS id, tag.label AS title, tag.slug",
    "content_tags AS tag", "1 = 1", ["tag.label", "tag.slug"], [], "tag.label, tag.tag_id");
  const contentTagLabels = `(SELECT GROUP_CONCAT(tag.label ORDER BY tag.slug SEPARATOR ', ')
    FROM content_items_tags_join AS link JOIN content_tags AS tag USING (tag_id)
    WHERE link.content_id = content.content_id)`;
  read("content_item", "content.title", `content.content_id AS id, content.title, content.sequence,
      content.content_status, content.medium, content.description, content.content_group_id AS parent_id,
      ${contentTagLabels} AS tag_labels,
      content_group.name AS parent_title,
      COALESCE(content.updated_at_utc, content.created_at_utc) AS version`,
    "content_items AS content JOIN content_groups AS content_group USING (content_group_id)",
    "content.content_status IN ('draft', 'unlisted', 'published') AND content_group.archived_at_utc IS NULL",
    ["content.title", "content.description", "content.personal_notes", "content_group.name", contentTagLabels], [],
    "content.content_id DESC");
}

const titlesPerType = 24;
const pickerSequences = {
  todo: { sequence: "task.sequence", groupName: "todo_group.name" },
  content_item: { sequence: "content.sequence", groupName: "content_group.name" },
};

export async function searchNativeObjectTitles(database, { query = null, limit = 24, domainTypes = null, signal } = {}) {
  const snapshot = query === null;
  const queryWords = snapshot ? [] : objectTitleTerms(query).slice(0, 8);
  const terms = [...new Set(queryWords)];
  if (!snapshot && !terms.length) return { objects: [], complete: true };

  const selectedTypes = selectedSearchTypes(domainTypes);
  const perTypeLimit = snapshot ? titlesPerType : limit;
  const sequenceSearch = snapshot ? null : objectTitleSequence(query);
  const clauses = [];
  const parameters = [];
  visitCandidateSources((type, display, _select, from, baseWhere) => {
    if (selectedTypes && !selectedTypes.has(type)) return;
    const sequenceSource = pickerSequences[type];
    if (sequenceSearch?.sequenceOnly && !sequenceSource) return;
    const { key } = byType.get(type);
    const rawTitle = `LEFT(COALESCE(${display}, ''), 160)`;
    const title = `TRIM(REGEXP_REPLACE(${rawTitle}, '[[:space:]]+', ' '))`;
    const normalized = `TRIM(REGEXP_REPLACE(LOWER(${rawTitle}), '[^[:alnum:]]+', ' '))`;
    const titleMatch = terms.map(() => `LOCATE(?, LOWER(${rawTitle})) > 0`).join(" AND ");
    const wordPrefixes = terms.map(() => `LOCATE(CONCAT(' ', ?), CONCAT(' ', ${normalized})) > 0`).join(" AND ");
    const sequenceParameters = [];
    const matches = [];
    let sequenceRank = "";
    if (sequenceSearch && sequenceSource) {
      const { sequence, groupName } = sequenceSource;
      const qualifier = `LOWER(CONCAT_WS(' ', ${groupName}, ${rawTitle}))`;
      const match = [`${sequence} = ?`, ...sequenceSearch.terms.map(() => `LOCATE(?, ${qualifier}) > 0`)].join(" AND ");
      matches.push(`(${match})`);
      sequenceRank = `WHEN ${match} THEN 0`;
      sequenceParameters.push(sequenceSearch.number, ...sequenceSearch.terms);
    }
    const sortByTitle = !snapshot && !sequenceSearch?.sequenceOnly;
    if (sortByTitle) matches.push(`(${titleMatch})`);
    const rank = `CASE
      ${sequenceRank}
      WHEN ${normalized} = ? THEN 1
      WHEN ${wordPrefixes} THEN 2
      ELSE 3
    END`;
    const groupName = sequenceSource ? `CONVERT(${sequenceSource.groupName} USING utf8mb4) COLLATE utf8mb4_unicode_ci` : "NULL";
    clauses.push(`(SELECT '${type}' AS object_type, ${key} AS id,
      CONVERT(${title} USING utf8mb4) COLLATE utf8mb4_unicode_ci AS title,
      ${sequenceSource?.sequence ?? "NULL"} AS sequence_no, ${groupName} AS group_name
      FROM ${type === "todo" ? activeTodoSource : from}
      WHERE (${baseWhere}) AND ${rawTitle} <> '' ${matches.length ? `AND (${matches.join(" OR ")})` : ""}
      ORDER BY ${sortByTitle ? `${rank}, ` : ""} id DESC LIMIT ?)`);
    parameters.push(...sequenceParameters);
    if (sortByTitle) parameters.push(...terms, ...sequenceParameters, queryWords.join(" "), ...terms);
    parameters.push(perTypeLimit + 1);
  });
  if (!clauses.length) return { objects: [], complete: true };

  const counts = new Map();
  let complete = true;
  const objects = [];
  const rows = await database.all(clauses.join("\nUNION ALL\n"), parameters, signal);
  for (const { object_type: type, id, title, sequence_no: sequence, group_name: groupName } of rows) {
    const definition = byType.get(type);
    const objectId = canonicalCandidateId(id, definition);
    if (objectId == null || !title) continue;
    const count = (counts.get(type) ?? 0) + 1;
    counts.set(type, count);
    if (count > perTypeLimit) {
      complete = false;
      continue;
    }
    const { domainType, source, label, refPrefix } = definition;
    objects.push({
      type, domainType, source, id: objectId, ref: `${refPrefix}${objectId}`, label, title,
      ...(sequence == null ? {} : { sequence: Number(sequence), groupName }),
    });
  }
  return snapshot ? { objects, complete } : {
    objects: matchingObjectTitles(objects, query, limit),
    complete: complete && objects.length <= limit,
  };
}

function readCandidates(database, tokens, selectedTypes = null, query = "", tolerateNameTypos = false) {
  const candidates = [];
  const exactTagId = exactContentTagId(query);
  const fragments = tolerateNameTypos ? nameFragments(tokens) : [];
  const read = (type, _title, select, from, baseWhere, fields, extras = [], order = "id DESC") => {
    if (selectedTypes && !selectedTypes.has(type)) return;
    if (type === "content_tag" && exactTagId != null) {
      const rows = database.prepare("SELECT tag_id AS id, label AS title, slug, 1 AS exact_tag_id FROM content_tags WHERE tag_id = ?")
        .all(exactTagId);
      for (const row of rows) candidates.push({ type, row });
      return;
    }
    if (!tokens.length) return;
    const match = matchWhere(tokens, fields, extras);
    const nameField = typoSearchFields[type];
    const fuzzy = nameField && fragments.length ? matchWhere(fragments, [nameField]) : null;
    const condition = fuzzy ? `(${match.sql} OR ${fuzzy.sql})` : match.sql;
    const ordering = fuzzy ? `${match.sql} DESC, ${order}` : order;
    const parameters = fuzzy ? [...match.values, ...fuzzy.values, ...match.values] : match.values;
    const rows = database.prepare(`SELECT ${select} FROM ${from}
      WHERE ${baseWhere} AND ${condition} ORDER BY ${ordering} LIMIT ?`)
      .all(...parameters, 24);
    for (const row of rows) candidates.push({ type, row });
  };

  const readNumberedTodos = () => {
    const mentionedSequences = mentionedPositiveIntegers(query);
    if (tokens.length && (!selectedTypes || selectedTypes.has("todo")) && mentionedSequences.length) {
      const rows = database.prepare(`SELECT task.personal_task_id AS id, task.text AS title, task.status,
        task.sequence, task.todo_group_id AS parent_id, todo_group.name AS parent_title,
        task.related_contact_id AS contact_id, contact.display_name AS contact_title,
        1 AS exact_group_sequence
        FROM todo_personal AS task JOIN todo_groups AS todo_group USING (todo_group_id)
        LEFT JOIN contacts AS contact ON contact.contact_id = task.related_contact_id
          AND contact.status <> 'inactive'
        WHERE task.status IN ('todo', 'ai_suggested')
          AND todo_group.archived_at_utc IS NULL
          AND task.sequence IN (${mentionedSequences.map(() => "?").join(", ")})
          AND LOCATE(LOWER(todo_group.name), LOWER(?)) > 0
        ORDER BY task.sequence, task.personal_task_id LIMIT ?`)
        .all(...mentionedSequences, String(query), 24);
      for (const row of rows) candidates.push({ type: "todo", row });
    }
  };
  visitCandidateSources(read, readNumberedTodos);
  return candidates;
}

function scoreCandidate({ type, row }, tokens, tolerateNameTypos, requestQuery) {
  const fields = [
    ["title", row.title, 6],
    ["description", row.description, 2],
    ["tags", row.tag_labels, 3],
    ["slug", row.slug, 5],
    ["name", [row.given_name, row.family_name, row.organization_name].filter(Boolean).join(" "), 3],
    ["unit", row.unit, 2],
    ["parent", row.parent_title, 2],
    ["related contact", row.contact_title, 2],
    ["group", row.grandparent_title, 1],
    ["location", row.location_text, 2],
    ["sequence", row.sequence, 8],
  ];
  const requestRank = requestQuery
    ? rankRequestMatch({ query: requestQuery, terms: tokens, fields }) : null;
  let score = requestRank?.score ?? 0;
  const matchedOn = new Set(requestRank?.matchedFields);
  const titleWords = tolerateNameTypos && typoSearchFields[type]
    ? String(row.title ?? "").normalize("NFKC").toLocaleLowerCase().match(/\p{L}+/gu) ?? []
    : [];
  for (const token of tokens) {
    let strongestMatch = 0;
    if (!requestRank) {
      for (const [label, value, weight] of fields) {
        if (String(value ?? "").toLocaleLowerCase().includes(token)) {
          strongestMatch = Math.max(strongestMatch, weight);
          matchedOn.add(label);
        }
      }
    }
    if (!strongestMatch && !titleWords.includes(token) && /^\p{L}{4,}$/u.test(token)
        && titleWords.some((word) => oneTypo(token, word))) {
      strongestMatch = 3;
      matchedOn.add("title (similar spelling)");
    }
    score += strongestMatch;
  }
  if (row.exact_tag_id) {
    score += 50;
    matchedOn.add("tag ID");
  }
  if (!score && !(requestRank && row.exact_group_sequence)) return null;
  const normalizedTitle = String(row.title ?? "").toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (normalizedTitle === tokens.join(" ")) score += 10;
  if (row.exact_group_sequence) score += 20;
  const definition = byType.get(type);
  const id = Number(row.id);
  const title = compact(row.title, 160) ?? "";
  const ref = `${definition.refPrefix}${id}`;
  const detail = type === "contact" ? [row.contact_kind, row.tag_labels].filter(Boolean).join(" · ")
    : type === "contact_method" ? [row.parent_title, row.method_kind].filter(Boolean).join(" · ")
    : type === "todo" ? [row.parent_title, row.sequence == null ? null : `#${row.sequence}`, row.status].filter(Boolean).join(" · ")
      : type === "tracker" ? [row.parent_title, row.unit].filter(Boolean).join(" · ")
        : type === "journal_entry" ? [row.parent_title, row.occurred_at_utc].filter(Boolean).join(" · ")
          : type === "calendar_event" ? [row.starts_at_utc, row.location_text].filter(Boolean).join(" · ")
            : type === "calendar_routine" ? [row.time_zone, row.recurrence_rule].filter(Boolean).join(" · ")
              : type === "file" ? [row.media_kind, row.original_filename].filter(Boolean).join(" · ")
                : type === "profile_fact" ? row.fact_type
                  : type === "correspondence" ? [row.medium, row.direction, row.occurred_at_utc].filter(Boolean).join(" · ")
                    : type === "content_tag" ? `#${id} · ${row.slug}`
                      : type === "content_item" ? [row.parent_title, row.medium, row.content_status, row.tag_labels].filter(Boolean).join(" · ")
                      : type === "physical_item" ? [row.parent_title, row.item_condition, row.status, row.location_text].filter(Boolean).join(" · ")
                      : row.status ?? "";
  const routingFields = {
    contact: { contact_kind: row.contact_kind },
    contact_method: { contact_id: row.parent_id, method_kind: row.method_kind },
    todo: { todo_group_id: row.parent_id, sequence: row.sequence, status: row.status },
    physical_item: {
      physical_item_group_id: row.parent_id, item_condition: row.item_condition,
      status: row.status, location_text: row.location_text,
    },
    tracker: { journal_group_id: row.parent_id, unit: row.unit },
    journal_entry: { tracker_id: row.parent_id, occurred_at_utc: row.occurred_at_utc },
    calendar_event: { starts_at_utc: row.starts_at_utc, status: row.status },
    calendar_routine: { recurrence_rule: row.recurrence_rule },
    file: { original_filename: row.original_filename, media_kind: row.media_kind, mime_type: row.mime_type },
    profile_fact: { fact_type: row.fact_type, fact_status: row.fact_status },
    correspondence: { medium: row.medium, direction: row.direction, occurred_at_utc: row.occurred_at_utc },
    video_script: { status: row.status },
    content_tag: { slug: row.slug },
    content_item: {
      content_group_id: row.parent_id, sequence: row.sequence,
      content_status: row.content_status, groupId: row.parent_id,
      contentStatus: row.content_status, version: row.version,
    },
  }[type] ?? {};
  const exactFields = {
    [definition.producerIdentityField]: id,
    [definition.producerReferenceField]: ref,
    [definition.producerDisplayField]: title,
    ...Object.fromEntries(Object.entries(routingFields).filter(([, value]) => value != null)),
  };
  return {
    type, domainType: definition.domainType, source: definition.source,
    table: definition.table, id, ref,
    label: definition.label, title, detail: String(detail).slice(0, 160),
    ...(pickerSequences[type] && row.sequence != null ? { sequence: Number(row.sequence) } : {}),
    matchedOn: [...matchedOn], score, row, fields: exactFields,
  };
}

function relatedObject(type, id, title) {
  const definition = byType.get(type);
  return { type, id: Number(id), ref: `${definition.refPrefix}${Number(id)}`,
    label: definition.label, title: String(title).trim().slice(0, 100) };
}

function relatedFor(database, item) {
  const { type, id, row } = item;
  if (type === "correspondence") {
    return database.prepare(`SELECT DISTINCT contact.contact_id AS id, contact.display_name AS title
      FROM correspondence_participants_join AS participant JOIN contacts AS contact USING (contact_id)
      WHERE participant.correspondence_id = ? AND contact.status = 'active'
      ORDER BY title, id LIMIT 3`).all(id)
      .map(({ id: contactId, title }) => relatedObject("contact", contactId, title));
  }
  if (type === "journal_group") {
    return database.prepare(`SELECT tracker_id AS id, name AS title FROM journal2_trackers
      WHERE journal_group_id = ? AND archived_at_utc IS NULL ORDER BY name LIMIT 3`)
      .all(id).map(({ id: relatedId, title }) => relatedObject("tracker", relatedId, title));
  }
  if (type === "tracker") {
    const entries = database.prepare(`SELECT journal_entry_id AS id,
        COALESCE(content_text, CAST(number_value AS CHAR)) AS title
      FROM journal3_entries WHERE tracker_id = ?
      ORDER BY occurred_at_utc DESC, journal_entry_id DESC LIMIT 2`).all(id)
      .map(({ id: relatedId, title }) => relatedObject("journal_entry", relatedId, title));
    return [relatedObject("journal_group", row.parent_id, row.parent_title), ...entries];
  }
  if (type === "journal_entry") {
    return [relatedObject("tracker", row.parent_id, row.parent_title),
      relatedObject("journal_group", row.grandparent_id, row.grandparent_title)];
  }
  if (type === "todo_group") {
    return database.prepare(`SELECT personal_task_id AS id, text AS title FROM todo_personal
      WHERE todo_group_id = ? AND status IN ('todo', 'ai_suggested')
      ORDER BY sort_position, personal_task_id LIMIT 3`).all(id)
      .map(({ id: relatedId, title }) => relatedObject("todo", relatedId, title));
  }
  if (type === "physical_item_group") {
    return database.prepare(`SELECT physical_item_id AS id, name AS title FROM physical_items
      WHERE physical_item_group_id = ? AND status NOT IN ('disposed', 'archived')
      ORDER BY sort_position, physical_item_id LIMIT 3`).all(id)
      .map(({ id: relatedId, title }) => relatedObject("physical_item", relatedId, title));
  }
  if (type === "physical_item") {
    return [relatedObject("physical_item_group", row.parent_id, row.parent_title)];
  }
  if (type === "todo") {
    return [relatedObject("todo_group", row.parent_id, row.parent_title),
      ...(row.contact_id && row.contact_title
        ? [relatedObject("contact", row.contact_id, row.contact_title)] : [])];
  }
  if (type === "contact") {
    return database.prepare(`SELECT personal_task_id AS id, text AS title FROM todo_personal
      WHERE related_contact_id = ? AND status IN ('todo', 'ai_suggested')
      ORDER BY personal_task_id DESC LIMIT 2`).all(id)
      .map(({ id: relatedId, title }) => relatedObject("todo", relatedId, title));
  }
  if (type === "contact_method") {
    return [relatedObject("contact", row.parent_id, row.parent_title)];
  }
  return [];
}

export function searchNativeObjects(database, {
  query, limit = 4, domainTypes = null, tolerateNameTypos = false, requestLookup = false,
} = {}) {
  const selectedTypes = selectedSearchTypes(domainTypes);
  const tokens = requestLookup ? requestMatchTerms(query) : objectSearchTerms(query ?? "");
  const hasExactTagId = exactContentTagId(query) != null && (!selectedTypes || selectedTypes.has("content_tag"));
  if (!tokens.length && !hasExactTagId) return { query: String(query ?? ""), source: "native_mariadb_object_tables",
    capturedAtUtc: new Date().toISOString(), objects: [] };
  const boundedLimit = Number(limit);
  if (!Number.isSafeInteger(boundedLimit) || boundedLimit < 1 || boundedLimit > 48) {
    throw new TypeError("Object search limit must be from 1 to 48.");
  }
  const ranked = readCandidates(database, tokens, tokens.length ? selectedTypes : new Set(["content_tag"]), query, tolerateNameTypos)
    .map((candidate) => scoreCandidate(candidate, tokens, tolerateNameTypos, requestLookup ? query : null)).filter(Boolean)
    .sort((left, right) => right.score - left.score
      || (left.row?.exact_group_sequence && right.row?.exact_group_sequence
        ? Number(left.row.sequence) - Number(right.row.sequence) : 0)
      || left.label.localeCompare(right.label) || left.title.localeCompare(right.title));
  const uniqueRanked = [...new Map(ranked.map((item) => [`${item.type}:${item.id}`, item])).values()];
  const objects = uniqueRanked.slice(0, boundedLimit).map((item) => {
    const { row: _row, score: _score, ...publicItem } = item;
    return { ...publicItem, related: relatedFor(database, item) };
  });
  return { query, source: "native_mariadb_object_tables",
    capturedAtUtc: new Date().toISOString(), objects };
}

function readExactNativeObjects(database, normalized) {
  const resolved = [];
  for (const selection of normalized) {
    const definition = selectableByDomainType.get(selection.type);
    const read = exactCandidateReads[definition.type];
    const selectedFields = [...new Set(read.fields ?? [])];
    const row = database.prepare(`SELECT ${definition.key}, ${read.display} AS title${
      selectedFields.length ? `, ${selectedFields.join(", ")}` : ""
    } FROM ${definition.table}
      WHERE ${definition.key} = ? AND ${read.where} LIMIT 1`).get(selection.id);
    const title = compact(row?.title, 160);
    if (!title || (selection.occurrenceStartsAtUtc && !row?.recurrence_rule)) continue;
    const producerFields = {
      [definition.producerIdentityField]: selection.id,
      [definition.producerReferenceField]: selection.ref,
      [definition.producerDisplayField]: title,
      ...Object.fromEntries(selectedFields.flatMap((field) => (
        row[field] === undefined ? [] : [[field, row[field]]]
      ))),
      ...(definition.domainType === "video.content_item"
        ? Object.fromEntries(Object.entries({
            groupId: row.content_group_id,
            sequence: row.sequence,
            contentStatus: row.content_status,
            version: row.updated_at_utc ?? row.created_at_utc,
          }).filter(([, value]) => value !== undefined))
        : {}),
    };
    resolved.push({
      type: definition.type, domainType: definition.domainType, source: definition.source,
      table: definition.table, id: selection.id, ref: selection.ref,
      label: definition.label, title, detail: "", matchedOn: ["selected stable reference"],
      related: [], fields: producerFields,
      ...(selection.occurrenceStartsAtUtc ? {
        occurrenceStartsAtUtc: selection.occurrenceStartsAtUtc,
      } : {}),
    });
  }
  return resolved;
}

export function resolveNativeObjectCandidates(database, selectedCandidates = []) {
  return readExactNativeObjects(database, normalizeSelectedObjectCandidates(selectedCandidates));
}

export function lookupNativeObjects(database, lookups) {
  if (!Array.isArray(lookups) || lookups.length < 1 || lookups.length > 20) {
    throw new TypeError("Exact object search requires 1 through 20 typed IDs.");
  }
  const seen = new Set();
  const selections = lookups.map(({ object_type: type, object_id: id }) => {
    const definition = selectableByDomainType.get(type);
    if (!definition || !Number.isSafeInteger(id) || id < 1) {
      throw new TypeError("Exact object search requires a supported native object type and a positive integer ID.");
    }
    const ref = `${definition.refPrefix}${id}`;
    if (seen.has(ref)) throw new TypeError("Exact object search cannot contain duplicate objects.");
    seen.add(ref);
    return { type, id, ref };
  });
  const resolved = new Map(readExactNativeObjects(database, selections).map((object) => [object.ref, object]));
  return selections.map(({ ref }) => {
    const object = resolved.get(ref);
    return object ? { objectType: object.domainType, source: object.source, ...object.fields } : null;
  });
}

function modelCandidate(object) {
  const definition = selectableByDomainType.get(object.domainType);
  if (!definition) return null;
  const fields = object.fields ?? {
    [definition.producerIdentityField]: object.id,
    [definition.producerReferenceField]: object.ref,
    [definition.producerDisplayField]: object.title,
  };
  return {
    object_type: object.domainType,
    source: object.source,
    ...(object.table ? { source_table: object.table } : {}),
    ...fields,
    ...(object.detail ? { detail: object.detail } : {}),
    matched_on: object.matchedOn ?? [],
    related: (object.related ?? []).flatMap((related) => {
      const projected = modelCandidate({ ...related, domainType: byType.get(related.type)?.domainType,
        source: byType.get(related.type)?.source, table: byType.get(related.type)?.table });
      return projected ? [projected] : [];
    }),
  };
}

export function registerNativeObjectContextView(registry, organizer, searchCoordinator = null) {
  registry.registerContextView("search", {
    id: "search.native_object_candidates",
    title: "Native objects named in this request",
    maximumItems: maximumSelectedObjects + maximumLexicalCandidates,
    description: "Read every explicitly selected object (up to five hundred) plus up to six lexical candidates from bounded fields of searchable native object tables, with stable IDs and bounded relationships. Select when the request names a particular native object. Candidates do not prove intent or authorize an action.",
    async execute({ requestText = "", selectedObjectCandidates = [] } = {}) {
      const searchInput = { query: requestText.slice(-400), limit: maximumLexicalCandidates };
      const result = searchCoordinator
        ? await searchCoordinator.searchNativeObjects(searchInput)
        : organizer.searchNativeObjects(searchInput);
      const selected = typeof organizer.resolveNativeObjectCandidates === "function"
        ? organizer.resolveNativeObjectCandidates(selectedObjectCandidates)
        : [];
      const selectedOccurrences = selected.flatMap((object) => object.occurrenceStartsAtUtc ? [{
        object_type: object.domainType,
        ...object.fields,
        occurrence_starts_at_utc: object.occurrenceStartsAtUtc,
      }] : []);
      const selectedObjects = selected.map(({ occurrenceStartsAtUtc: _occurrence, ...object }) => object);
      const objects = [...selectedObjects, ...result.objects]
        .filter((object, index, values) => values.findIndex(({ ref }) => ref === object.ref) === index);
      const modelObjects = objects.flatMap((object) => {
        const projected = modelCandidate(object);
        return projected ? [projected] : [];
      });
      return {
        source: result.source,
        capturedAtUtc: result.capturedAtUtc,
        data: {
          objects: modelObjects,
          selectedCount: selectedObjectCandidates.length,
          resolvedSelectedCount: selected.length,
          ...(selectedOccurrences.length ? { selectedOccurrences } : {}),
          lexicalCandidateCount: result.objects.length,
        },
        count: objects.length,
        text: JSON.stringify({ objects: modelObjects, ...(selectedOccurrences.length ? { selectedOccurrences } : {}) }),
      };
    },
  });
}

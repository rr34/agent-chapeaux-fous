import { randomUUID } from "node:crypto";
import { openApplicationDatabase, openApplicationReadPool } from "./database-connection.mjs";
import { compactLibraryTagBrief, libraryTagMentionId, libraryTagReference, normalizeLibraryTagBrief, publicLibraryTag, readLibraryTagBrief } from "./library-tag-brief.mjs";
import { linkContentFile } from "./content-files.mjs";
import { directorMediaClocks, directorVideoSettings } from "./director-video-sources.mjs";
import { directorSourceMatches, removeDirectorTrackReferences, validateClipOrigin, validateDirectorPlan, validateDirectorStudio } from "./director-plan.mjs";
import rrulePackage from "rrule";
import { searchCalendarEventRows } from "./calendar-search.mjs";
import { lookupNativeObjects, resolveNativeObjectCandidates, searchNativeObjects, searchNativeObjectTitles } from "./native-object-search.mjs";
import {
  clearDuplicateGroup, findContactDuplicateGroups, findExactContactDuplicateGroups,
  normalizedContactName, selectDuplicateKeeper,
} from "./contact-duplicates.mjs";
import { redactText, safeJson } from "./redaction.mjs";
import {
  archiveEmptyTodoGroup, nextTopTodoSortPosition, renameTodoGroup,
  setTodoGroupSequenceMode,
} from "./todo-group-operations.mjs";
import { renameJournalGroup } from "./journal-group-operations.mjs";
import {
  JournalEntryOperationError, updateJournalEntry,
} from "./journal-entry-operations.mjs";

const { rrulestr } = rrulePackage;
const dayMilliseconds = 86_400_000;
const defaultCalendarTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const calendarStatuses = new Set(["active", "archived"]);
const milestoneModes = new Set(["countdown", "countup", "automatic"]);
const milestoneAnchors = new Set(["start", "end"]);
const visibleCalendarStorageStatuses = ["tentative", "confirmed"];
const todoStatuses = new Set(["todo", "complete", "ignore", "archive", "ai_suggested"]);
const contentTypes = new Set([
  "video_promo", "video_personal", "video_tutorial",
  "audio_promo", "audio_personal", "audio_tutorial", "image", "other", "source_audio",
]);
const contentMedia = new Set(["video", "audio", "image", "text", "unknown"]);
const legacyTypeByMedium = { video: "video_tutorial", audio: "audio_personal", image: "image", text: "other", unknown: "other" };
const mediumFromLegacyType = (type) => type === "image" ? "image"
  : type?.startsWith("video_") ? "video" : type === "source_audio" || type?.startsWith("audio_") ? "audio" : "unknown";
const contentHosts = new Set(["youtube", "vimeo", "spotify", "mytlomdotcom", "none"]);
const contentStatuses = new Set(["draft", "unlisted", "published", "unused", "obsolete"]);
const contactKinds = new Set(["person", "organization", "service"]);
const contactStatuses = new Set(["active", "inactive", "blocked", "deceased"]);
const contactMethodKinds = new Set(["email", "phone", "postal_address", "handle", "url", "timev3_person", "other"]);
const contactAddressActions = new Set(["add", "replace"]);

export class OrganizerInputError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "OrganizerInputError";
    this.statusCode = statusCode;
  }
}

function requiredText(value, label, maximum = 500) {
  if (typeof value !== "string" || !value.trim()) {
    throw new OrganizerInputError(`${label} is required.`);
  }
  return value.trim().slice(0, maximum);
}

function optionalText(value, label, maximum = 10_000) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new OrganizerInputError(`${label} must be text.`);
  return value.trim().slice(0, maximum) || null;
}

function searchPatterns(value, label = "query") {
  const query = optionalText(value, label, 500);
  if (!query) return [];
  return [...new Set(query.match(/[\p{L}\p{N}]+/gu) ?? [])]
    .slice(0, 12)
    .map((term) => `%${term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`);
}

function appendTermSearch(conditions, values, patterns, expressions) {
  for (const pattern of patterns) {
    conditions.push(`(${expressions.map((expression) => `${expression} LIKE ? ESCAPE '\\\\'`).join(" OR ")})`);
    values.push(...expressions.map(() => pattern));
  }
}

function httpUrl(value, label = "url") {
  const result = optionalText(value, label, 2048);
  if (result === null) return null;
  let parsed;
  try {
    parsed = new URL(result);
  } catch {
    throw new OrganizerInputError(`${label} must be a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new OrganizerInputError(`${label} must use http or https.`);
  }
  return result;
}

function enumValue(value, allowed, label, fallback) {
  const result = value == null || value === "" ? fallback : value;
  if (!allowed.has(result)) throw new OrganizerInputError(`${label} is invalid.`);
  return result;
}

function booleanInteger(value, fallback = 0) {
  if (value == null) return fallback;
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  throw new OrganizerInputError("isAllDay must be a boolean.");
}

function contactBirthDate(value) {
  const result = optionalText(value, "birthDate", 10);
  if (result === null) return null;
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(result);
  const partial = /^--(\d{2})-(\d{2})$/.exec(result);
  const comparable = full ? result : partial ? `2000-${partial[1]}-${partial[2]}` : null;
  const date = comparable ? new Date(`${comparable}T00:00:00.000Z`) : null;
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== comparable) {
    throw new OrganizerInputError("birthDate must be YYYY-MM-DD or --MM-DD.");
  }
  return result;
}

function normalizedContactMethod(kind, value) {
  if (kind === "email") return value.toLowerCase();
  if (kind === "timev3_person") {
    const personId = Number(value);
    if (Number.isSafeInteger(personId) && personId > 0) return String(personId);
    const handle = String(value).normalize("NFKC").trim().replace(/^@/u, "").toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9_-]{1,30}[a-z0-9])$/u.test(handle)) {
      throw new OrganizerInputError("A Time v3 contact method must contain a valid @handle.");
    }
    return `@${handle}`;
  }
  if (kind === "phone") {
    const digits = value.replace(/\D/g, "");
    return value.startsWith("+") ? `+${digits}` : digits;
  }
  return value.toLowerCase().replace(/\s+/g, " ");
}

function contactMethodBoolean(value, label, fallback) {
  if (value == null) return fallback;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw new OrganizerInputError(`${label} must be a boolean.`);
}

function contactMethods(value, resolveTimeV3Handle = null) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > 100) {
    throw new OrganizerInputError("methods must be an array of at most 100 contact methods.");
  }
  const seen = new Set();
  const primaryKinds = new Set();
  return value.map((method, index) => {
    if (!method || typeof method !== "object" || Array.isArray(method)) {
      throw new OrganizerInputError(`methods[${index}] must be an object.`);
    }
    const kind = enumValue(method.kind, contactMethodKinds, `methods[${index}].kind`, "other");
    const item = {
      id: optionalPositiveInteger(method.id, `methods[${index}].id`),
      kind,
      label: optionalText(method.label, `methods[${index}].label`, 100),
      value: requiredText(method.value, `methods[${index}].value`, 2000),
      isPrimary: contactMethodBoolean(method.isPrimary, `methods[${index}].isPrimary`, false),
      canReceive: contactMethodBoolean(method.canReceive, `methods[${index}].canReceive`, true),
    };
    if (item.isPrimary) {
      if (primaryKinds.has(item.kind)) {
        throw new OrganizerInputError(`Only one primary ${item.kind} contact method is allowed.`);
      }
      primaryKinds.add(item.kind);
    }
    item.normalizedValue = normalizedContactMethod(item.kind, item.value);
    if (item.kind === "timev3_person" && resolveTimeV3Handle) {
      const enteredIdentity = item.normalizedValue;
      const person = resolveTimeV3Handle(item.value);
      if (!person?.personId || !person?.handle) {
        throw new OrganizerInputError(`No active Time v3 account has ${enteredIdentity}.`, 404);
      }
      item.value = enteredIdentity.startsWith("@") ? enteredIdentity : person.handle;
      item.normalizedValue = String(person.personId);
    }
    const key = `${item.kind}\u0000${item.normalizedValue}`;
    if (seen.has(key)) throw new OrganizerInputError("Duplicate contact methods are not allowed.");
    seen.add(key);
    return item;
  });
}

function tagSlug(label) {
  return label.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
}

function normalizedTags(value) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > 50) {
    throw new OrganizerInputError("tags must be an array of at most 50 labels.");
  }
  const tags = [];
  const seen = new Set();
  for (const [index, valueItem] of value.entries()) {
    const label = requiredText(valueItem, `tags[${index}]`, 100);
    const slug = tagSlug(label);
    if (!slug) throw new OrganizerInputError(`tags[${index}] must contain a letter or number.`);
    if (seen.has(slug)) continue;
    seen.add(slug);
    tags.push({ slug, label });
  }
  return tags;
}

function contentClassification(input, before, defaultType = "other") {
  const legacyType = enumValue(input?.contentType, contentTypes, "contentType", before?.contentType ?? defaultType);
  const legacyMedium = mediumFromLegacyType(legacyType);
  const medium = enumValue(input?.medium, contentMedia, "medium",
    input?.contentType === undefined ? before?.medium ?? legacyMedium : legacyMedium);
  const requestedDuration = input?.videoDurationOverrideMs;
  if (requestedDuration != null && (medium !== "video" || !Number.isSafeInteger(requestedDuration) || requestedDuration <= 0)) {
    throw new OrganizerInputError("Video duration must be a positive number of milliseconds on a video item.");
  }
  return {
    medium,
    contentType: input?.medium !== undefined && medium !== legacyMedium ? legacyTypeByMedium[medium] : legacyType,
    videoDurationOverrideMs: medium !== "video" ? null
      : requestedDuration === undefined ? before?.videoDurationOverrideMs ?? null : requestedDuration,
  };
}

function contentTagNames(rows) {
  const names = new Map(rows.map((tag) => [tagSlug(tag.label), tag]));
  for (const tag of rows) names.set(tag.slug, tag);
  return names;
}

function resolveContentTags(tags, names) {
  if (!tags) return null;
  const resolved = new Map();
  for (const tag of tags) {
    const match = names.get(tag.slug) ?? tag;
    resolved.set(match.slug, match);
  }
  return [...resolved.values()];
}

function contentTagChanges(before, input, changes, names) {
  let tags = resolveContentTags(normalizedTags(input.tags), names);
  const add = resolveContentTags(normalizedTags(input.addTags), names);
  const remove = resolveContentTags(normalizedTags(input.removeTags), names);
  if (!tags && !add && !remove) return null;
  const current = resolveContentTags(normalizedTags(before), names);
  if (add || remove) {
    if (tags) throw new OrganizerInputError("Provide tags or specific tag additions and removals.");
    const bySlug = new Map(current.map((tag) => [tag.slug, tag]));
    const removals = new Set((remove ?? []).map(({ slug }) => slug));
    if (add?.some(({ slug }) => removals.has(slug))) {
      throw new OrganizerInputError("A tag cannot be added and removed in the same update.");
    }
    for (const slug of removals) bySlug.delete(slug);
    for (const tag of add ?? []) if (!bySlug.has(tag.slug)) bySlug.set(tag.slug, tag);
    if (bySlug.size > 50) throw new OrganizerInputError("tags must contain at most 50 labels.");
    tags = [...bySlug.values()];
  }
  if (tags.map(({ slug }) => slug).sort().join(",") !== current.map(({ slug }) => slug).sort().join(",")) {
    changes.tags = { before, after: tags.map(({ label }) => label) };
  }
  return tags;
}

function integer(value, label, { fallback = 0, minimum = -100, maximum = 100 } = {}) {
  const result = value == null || value === "" ? fallback : Number(value);
  if (!Number.isInteger(result) || result < minimum || result > maximum) {
    throw new OrganizerInputError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return result;
}

function optionalPositiveInteger(value, label) {
  if (value == null || value === "") return null;
  return integer(value, label, { minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
}

function optionalFiniteNumber(value, label) {
  if (value == null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new OrganizerInputError(`${label} must be a finite number.`);
  }
  return value;
}

function identifier(value, label) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) {
    throw new OrganizerInputError(`${label} is invalid.`);
  }
  return result;
}

function androidDeviceId(value) {
  const result = requiredText(value, "deviceId", 32).toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(result)) {
    throw new OrganizerInputError("deviceId must be the Android device identifier.");
  }
  return result;
}

function reviewedContactSelections(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10_000) {
    throw new OrganizerInputError("contacts must contain 1 through 10000 reviewed contacts.");
  }
  const seen = new Set();
  return value.map((selection, index) => {
    if (!selection || typeof selection !== "object" || Array.isArray(selection)) {
      throw new OrganizerInputError(`contacts[${index}] must be an object.`);
    }
    const id = identifier(selection.id, `contacts[${index}].id`);
    if (seen.has(id)) throw new OrganizerInputError("contacts cannot contain duplicate ids.");
    seen.add(id);
    if (typeof selection.expectedVersion !== "string" || !selection.expectedVersion) {
      throw new OrganizerInputError(`contacts[${index}].expectedVersion is required.`);
    }
    return { id, expectedVersion: selection.expectedVersion };
  });
}

function contactAddressUpdates(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    throw new OrganizerInputError("updates must contain 1 through 100 contact address updates.");
  }
  const seen = new Set();
  return value.map((update, index) => {
    if (!update || typeof update !== "object" || Array.isArray(update)) {
      throw new OrganizerInputError(`updates[${index}] must be an object.`);
    }
    const contactId = identifier(update.contactId, `updates[${index}].contactId`);
    if (seen.has(contactId)) {
      throw new OrganizerInputError("updates cannot contain the same contact more than once.");
    }
    seen.add(contactId);
    if (typeof update.expectedVersion !== "string" || !update.expectedVersion) {
      throw new OrganizerInputError(`updates[${index}].expectedVersion is required.`);
    }
    const action = enumValue(
      update.action,
      contactAddressActions,
      `updates[${index}].action`,
    );
    const [address] = contactMethods([{
      id: update.addressMethodId,
      kind: "postal_address",
      label: update.label,
      value: update.address,
      isPrimary: update.isPrimary,
      canReceive: update.canReceive,
    }]);
    if (action === "add" && address.id !== null) {
      throw new OrganizerInputError(`updates[${index}].addressMethodId must be null when action is add.`);
    }
    if (action === "replace" && address.id === null) {
      throw new OrganizerInputError(`updates[${index}].addressMethodId is required when action is replace.`);
    }
    return { contactId, expectedVersion: update.expectedVersion, action, address };
  });
}

function contactMethodUpdates(value, resolveTimeV3Handle = null) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    throw new OrganizerInputError("updates must contain 1 through 100 contact method updates.");
  }
  const seen = new Set();
  return value.map((update, index) => {
    if (!update || typeof update !== "object" || Array.isArray(update)) {
      throw new OrganizerInputError(`updates[${index}] must be an object.`);
    }
    const contactId = identifier(update.contactId, `updates[${index}].contactId`);
    if (seen.has(contactId)) {
      throw new OrganizerInputError("updates cannot contain the same contact more than once.");
    }
    seen.add(contactId);
    if (typeof update.expectedVersion !== "string" || !update.expectedVersion) {
      throw new OrganizerInputError(`updates[${index}].expectedVersion is required.`);
    }
    const action = enumValue(update.action, contactAddressActions, `updates[${index}].action`);
    const [method] = contactMethods([{
      id: update.methodId,
      kind: update.kind,
      label: update.label,
      value: update.value,
      isPrimary: update.isPrimary,
      canReceive: update.canReceive,
    }], resolveTimeV3Handle);
    if (action === "add" && method.id !== null) {
      throw new OrganizerInputError(`updates[${index}].methodId must be null when action is add.`);
    }
    if (action === "replace" && method.id === null) {
      throw new OrganizerInputError(`updates[${index}].methodId is required when action is replace.`);
    }
    return { contactId, expectedVersion: update.expectedVersion, action, method };
  });
}

function contactMethodDeletions(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    throw new OrganizerInputError("deletions must contain 1 through 100 contact methods.");
  }
  const seen = new Set();
  return value.map((deletion, index) => {
    if (!deletion || typeof deletion !== "object" || Array.isArray(deletion)) {
      throw new OrganizerInputError(`deletions[${index}] must be an object.`);
    }
    const contactId = identifier(deletion.contactId, `deletions[${index}].contactId`);
    const methodId = identifier(deletion.methodId, `deletions[${index}].methodId`);
    if (seen.has(methodId)) {
      throw new OrganizerInputError("deletions cannot contain duplicate contact method ids.");
    }
    seen.add(methodId);
    if (typeof deletion.expectedVersion !== "string" || !deletion.expectedVersion) {
      throw new OrganizerInputError(`deletions[${index}].expectedVersion is required.`);
    }
    return { contactId, methodId, expectedVersion: deletion.expectedVersion };
  });
}

function contactIdentifiers(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10_000) {
    throw new OrganizerInputError("contactIds must contain 1 through 10000 contact ids.");
  }
  const seen = new Set();
  return value.map((item, index) => {
    const id = identifier(item, `contactIds[${index}]`);
    if (seen.has(id)) throw new OrganizerInputError("contactIds cannot contain duplicates.");
    seen.add(id);
    return id;
  });
}

function isoDateTime(value, label, { required = false } = {}) {
  if (value == null || value === "") {
    if (required) throw new OrganizerInputError(`${label} is required.`);
    return null;
  }
  if (typeof value !== "string") throw new OrganizerInputError(`${label} must be an ISO-8601 date and time.`);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new OrganizerInputError(`${label} must be an ISO-8601 date and time.`);
  return date.toISOString();
}

function timeZone(value) {
  const result = optionalText(value, "timeZone", 100);
  if (!result) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: result }).format(new Date());
  } catch {
    throw new OrganizerInputError("timeZone must be a valid IANA time zone.");
  }
  return result;
}

function calendarDate(value, label = "localDate") {
  const result = optionalText(value, label, 10);
  if (!result || !/^\d{4}-\d{2}-\d{2}$/.test(result)) {
    throw new OrganizerInputError(`${label} must be a valid calendar date in YYYY-MM-DD format.`);
  }
  const date = new Date(`${result}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== result) {
    throw new OrganizerInputError(`${label} must be a valid calendar date in YYYY-MM-DD format.`);
  }
  return result;
}

function dateKeyFromParts({ year, month, day }) {
  return [year, month, day]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0"))
    .join("-");
}

function shiftedDateKey(value, dayOffset) {
  const [year, month, day] = value.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + dayOffset));
  return shifted.toISOString().slice(0, 10);
}

function dailyNumericAverages(rows, { averageTimeZone, asOfDate }) {
  const dailyByTracker = new Map();
  for (const row of rows) {
    const occurredAt = new Date(row.occurred_at_utc);
    if (!Number.isFinite(occurredAt.getTime())) continue;
    const dateKey = dateKeyFromParts(zonedParts(occurredAt, averageTimeZone));
    const trackerDays = dailyByTracker.get(row.tracker_id) ?? new Map();
    const day = trackerDays.get(dateKey) ?? { sum: 0, entryCount: 0 };
    day.sum += Number(row.number_value);
    day.entryCount += 1;
    trackerDays.set(dateKey, day);
    dailyByTracker.set(row.tracker_id, trackerDays);
  }

  const averageForRange = (days, earliestDate = null, latestDate = null) => {
    let sum = 0;
    let dayCount = 0;
    for (const [dateKey, day] of days) {
      if (earliestDate !== null && dateKey < earliestDate) continue;
      if (latestDate !== null && dateKey > latestDate) continue;
      sum += day.sum / day.entryCount;
      dayCount += 1;
    }
    return { value: dayCount === 0 ? null : sum / dayCount, dayCount };
  };

  const sevenDayStart = shiftedDateKey(asOfDate, -6);
  const oneYearStart = shiftedDateKey(asOfDate, -364);
  return new Map([...dailyByTracker].map(([trackerId, days]) => [trackerId, {
    sevenDay: averageForRange(days, sevenDayStart, asOfDate),
    oneYear: averageForRange(days, oneYearStart, asOfDate),
    allTime: averageForRange(days),
  }]));
}

function zonedParts(date, zone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts
    .filter(({ type }) => type !== "literal")
    .map(({ type, value }) => [type, Number(value)]));
}

function zonedPartsToUtc(parts, zone) {
  const desired = Date.UTC(
    parts.year, parts.month - 1, parts.day,
    parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0,
  );
  let candidate = desired;
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const actual = zonedParts(new Date(candidate), zone);
    const represented = Date.UTC(
      actual.year, actual.month - 1, actual.day,
      actual.hour, actual.minute, actual.second,
    );
    const correction = desired - represented;
    candidate += correction;
    if (correction === 0) break;
  }
  return new Date(candidate);
}

function basicDateTime(parts, suffix = "") {
  const values = [parts.year, parts.month, parts.day, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0];
  const [year, month, day, hour, minute, second] = values.map((value, index) => (
    String(value).padStart(index === 0 ? 4 : 2, "0")
  ));
  return `${year}${month}${day}T${hour}${minute}${second}${suffix}`;
}

function utcParts(date) {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

function localizeUtcUntil(rule, zone) {
  if (!zone) return rule;
  return rule.replace(/UNTIL=(\d{8}T\d{6})Z/i, (match, value) => {
    const parsed = new Date(
      `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T`
      + `${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}Z`,
    );
    return Number.isFinite(parsed.getTime())
      ? `UNTIL=${basicDateTime(zonedParts(parsed, zone))}`
      : match;
  });
}

function recurrenceIdentifierDate(value, event) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
  if (!match) return null;
  const parts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4] ?? 0),
    minute: Number(match[5] ?? 0),
    second: Number(match[6] ?? 0),
  };
  if (!match[7] && event.timeZone && !event.isAllDay) return zonedPartsToUtc(parts, event.timeZone);
  return new Date(Date.UTC(
    parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second,
  ));
}

function occurrenceDates(event, fromUtc, toUtc, maximum = null) {
  const start = new Date(event.startsAtUtc);
  const zone = event.timeZone || null;
  const startParts = zone ? zonedParts(start, zone) : utcParts(start);
  const rule = localizeUtcUntil(String(event.recurrenceRule).replace(/^RRULE:/i, ""), zone);
  const parsed = rrulestr(`DTSTART:${basicDateTime(startParts, zone ? "" : "Z")}\nRRULE:${rule}`);
  const duration = event.endsAtUtc
    ? Math.max(0, new Date(event.endsAtUtc).getTime() - start.getTime())
    : 0;
  const margin = Math.max(dayMilliseconds * 2, duration);
  return parsed.between(
    new Date(new Date(fromUtc).getTime() - margin),
    new Date(new Date(toUtc).getTime() + dayMilliseconds * 2),
    true,
    maximum === null ? undefined : (_date, index) => {
      if (index >= maximum) throw new OrganizerInputError("Calendar recurrence exceeds its bounded occurrence scan.");
      return true;
    },
  ).map((date) => (zone ? zonedPartsToUtc(utcParts(date), zone) : date));
}

function hypotheticalOccurrenceDates(event, fromUtc, toUtc, durationMilliseconds = 0) {
  const zone = event.timeZone || null;
  const original = new Date(event.startsAtUtc);
  const boundary = new Date(fromUtc);
  const originalParts = zone ? zonedParts(original, zone) : utcParts(original);
  const boundaryParts = zone ? zonedParts(boundary, zone) : utcParts(boundary);
  const rule = String(event.recurrenceRule).replace(/^RRULE:/i, "")
    .split(";")
    .filter((segment) => !/^(COUNT|UNTIL)=/i.test(segment))
    .join(";");
  const values = Object.fromEntries(rule.split(";").map((segment) => segment.split("=", 2)));
  const frequency = values.FREQ;
  const interval = Math.max(1, Number(values.INTERVAL) || 1);
  let syntheticParts = { ...originalParts };
  if (original >= boundary) {
    if (frequency === "DAILY" || frequency === "WEEKLY") {
      const intervalDays = interval * (frequency === "WEEKLY" ? 7 : 1);
      const originalDay = Date.UTC(originalParts.year, originalParts.month - 1, originalParts.day);
      const boundaryDay = Date.UTC(boundaryParts.year, boundaryParts.month - 1, boundaryParts.day);
      const steps = Math.floor((originalDay - boundaryDay) / (dayMilliseconds * intervalDays)) + 1;
      const synthetic = new Date(originalDay - steps * intervalDays * dayMilliseconds);
      syntheticParts = {
        ...syntheticParts,
        year: synthetic.getUTCFullYear(), month: synthetic.getUTCMonth() + 1, day: synthetic.getUTCDate(),
      };
    } else if (frequency === "MONTHLY") {
      const greatestCommonDivisor = (left, right) => (right === 0 ? left : greatestCommonDivisor(right, left % right));
      const phaseYears = (12 * interval / greatestCommonDivisor(12, interval)) / 12;
      const years = Math.max(
        phaseYears,
        Math.ceil((originalParts.year - boundaryParts.year + 1) / phaseYears) * phaseYears,
      );
      syntheticParts.year -= years;
    } else if (frequency === "YEARLY") {
      const years = Math.max(
        interval,
        Math.ceil((originalParts.year - boundaryParts.year + 1) / interval) * interval,
      );
      syntheticParts.year -= years;
    }
  }
  const syntheticStart = zone
    ? zonedPartsToUtc(syntheticParts, zone)
    : new Date(Date.UTC(
      syntheticParts.year, syntheticParts.month - 1, syntheticParts.day,
      syntheticParts.hour, syntheticParts.minute, syntheticParts.second,
    ));
  return occurrenceDates({
    ...event,
    startsAtUtc: syntheticStart.toISOString(),
    endsAtUtc: durationMilliseconds > 0
      ? new Date(syntheticStart.getTime() + durationMilliseconds).toISOString()
      : null,
    recurrenceRule: rule,
  }, fromUtc, toUtc);
}

function nextOccurrence(event, afterUtc) {
  const start = new Date(event.startsAtUtc);
  const zone = event.timeZone || null;
  const startParts = zone ? zonedParts(start, zone) : utcParts(start);
  const rule = localizeUtcUntil(String(event.recurrenceRule).replace(/^RRULE:/i, ""), zone);
  const parsed = rrulestr(`DTSTART:${basicDateTime(startParts, zone ? "" : "Z")}\nRRULE:${rule}`);
  const after = new Date(afterUtc);
  const afterParts = zone ? zonedParts(after, zone) : null;
  const comparison = afterParts
    ? new Date(Date.UTC(
      afterParts.year, afterParts.month - 1, afterParts.day,
      afterParts.hour, afterParts.minute, afterParts.second,
    ))
    : after;
  const next = parsed.after(comparison, false);
  return next && (zone ? zonedPartsToUtc(utcParts(next), zone) : next);
}

function previousOccurrence(event, beforeUtc) {
  const start = new Date(event.startsAtUtc);
  const zone = event.timeZone || null;
  const startParts = zone ? zonedParts(start, zone) : utcParts(start);
  const rule = localizeUtcUntil(String(event.recurrenceRule).replace(/^RRULE:/i, ""), zone);
  const parsed = rrulestr(`DTSTART:${basicDateTime(startParts, zone ? "" : "Z")}\nRRULE:${rule}`);
  const before = new Date(beforeUtc);
  const beforeParts = zone ? zonedParts(before, zone) : null;
  const comparison = beforeParts
    ? new Date(Date.UTC(
      beforeParts.year, beforeParts.month - 1, beforeParts.day,
      beforeParts.hour, beforeParts.minute, beforeParts.second,
    ))
    : before;
  const previous = parsed.before(comparison, true);
  return previous && (zone ? zonedPartsToUtc(utcParts(previous), zone) : previous);
}

// Logging periods reuse the calendar recurrence implementation and its local-time
// conversion. Periods are [start, next start), including the last finite period.
export function currentLoggingPeriod({ startsAtUtc, timeZone, recurrenceRule }, atUtc) {
  const zone = timeZone || null;
  const start = new Date(startsAtUtc);
  if (start > new Date(atUtc)) return null;
  const parts = zone ? zonedParts(start, zone) : utcParts(start);
  const rule = localizeUtcUntil(recurrenceRule.replace(/^RRULE:/i, ""), zone);
  const parsed = rrulestr(`DTSTART:${basicDateTime(parts, zone ? "" : "Z")}\nRRULE:${rule}`);
  const at = new Date(atUtc);
  const local = zone ? zonedParts(at, zone) : utcParts(at);
  const comparison = new Date(Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second));
  const previous = parsed.before(comparison, true);
  if (!previous) return null;
  const periodStart = zone ? zonedPartsToUtc(utcParts(previous), zone) : previous;
  const unboundedRule = recurrenceRule.split(";").filter(part => !/^(COUNT|UNTIL)=/i.test(part)).join(";");
  const periodEnd = nextOccurrence({ startsAtUtc, timeZone, recurrenceRule: unboundedRule }, periodStart.toISOString());
  return { startsAtUtc: periodStart.toISOString(), endsAtUtc: periodEnd.toISOString() };
}

export function previewRoutineOccurrenceStarts({
  startsAtUtc, timeZone: recurrenceTimeZone, recurrenceRule, limit = 3,
}) {
  const maximum = Math.min(10, Math.max(1, Number(limit) || 3));
  const starts = [];
  let after = new Date(new Date(startsAtUtc).getTime() - 1000).toISOString();
  while (starts.length < maximum) {
    const occurrence = nextOccurrence({
      startsAtUtc,
      timeZone: recurrenceTimeZone,
      recurrenceRule,
    }, after);
    if (!occurrence) break;
    starts.push(occurrence.toISOString());
    after = occurrence.toISOString();
  }
  return starts;
}

function ordinal(value) {
  const remainder100 = value % 100;
  if (remainder100 >= 11 && remainder100 <= 13) return `${value}th`;
  return `${value}${value % 10 === 1 ? "st" : value % 10 === 2 ? "nd" : value % 10 === 3 ? "rd" : "th"}`;
}

function publicCalendarEvent(row) {
  if (!row) return null;
  return {
    id: row.calendar_event_id,
    calendarRoutineId: row.calendar_routine_id == null ? null : Number(row.calendar_routine_id),
    routineOccurrenceKey: row.routine_occurrence_key ?? null,
    icalUid: row.ical_uid,
    icalRecurrenceId: row.ical_recurrence_id,
    title: row.title,
    description: row.description,
    location: row.location_text,
    startsAtUtc: row.starts_at_utc,
    endsAtUtc: row.ends_at_utc,
    timeZone: row.time_zone,
    isAllDay: Boolean(row.is_all_day),
    status: visibleCalendarStorageStatuses.includes(row.status) ? "active" : "archived",
    recurrenceRule: row.recurrence_rule,
    milestoneMode: row.milestone_mode ?? null,
    milestoneAnchor: row.milestone_anchor ?? null,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    version: row.updated_at_utc ?? row.created_at_utc,
  };
}

function validatedMilestone(modeValue, anchorValue, endsAtUtc) {
  const mode = modeValue == null || modeValue === "" ? null : enumValue(modeValue, milestoneModes, "milestoneMode");
  const anchor = anchorValue == null || anchorValue === "" ? null : enumValue(anchorValue, milestoneAnchors, "milestoneAnchor");
  if ((mode === null) !== (anchor === null)) {
    throw new OrganizerInputError("milestoneMode and milestoneAnchor must both be set or both be null.");
  }
  if (anchor === "end" && !endsAtUtc) {
    throw new OrganizerInputError("An end-anchored milestone requires an event end.");
  }
  return { milestoneMode: mode, milestoneAnchor: anchor };
}

export function loggingStreaks(dateKeys, asOfDate) {
  const dates = [...new Set(dateKeys)].filter((date) => date <= asOfDate).sort();
  if (!dates.length) return { currentStreak: 0, longestStreak: 0 };
  let longestStreak = 1;
  let run = 1;
  for (let index = 1; index < dates.length; index += 1) {
    run = dates[index] === shiftedDateKey(dates[index - 1], 1) ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
  }
  const latest = dates.at(-1);
  const active = latest === asOfDate || latest === shiftedDateKey(asOfDate, -1);
  if (!active) return { currentStreak: 0, longestStreak };
  let currentStreak = 1;
  for (let index = dates.length - 1; index > 0; index -= 1) {
    if (dates[index - 1] !== shiftedDateKey(dates[index], -1)) break;
    currentStreak += 1;
  }
  return { currentStreak, longestStreak };
}

function publicContactMethod(row) {
  return {
    id: row.contact_method_id,
    kind: row.method_kind,
    label: row.label,
    value: row.value,
    normalizedValue: row.normalized_value,
    isPrimary: Boolean(row.is_primary),
    canReceive: Boolean(row.can_receive),
  };
}

function publicContact(row, methods = [], tags = []) {
  if (!row) return null;
  return {
    id: row.contact_id,
    kind: row.contact_kind,
    displayName: row.display_name,
    givenName: row.given_name,
    familyName: row.family_name,
    organizationName: row.organization_name,
    isSelf: Boolean(row.is_self),
    status: row.status,
    birthDate: row.birth_date,
    notes: row.notes,
    source: row.source,
    externalId: row.external_id,
    methods,
    tags,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    version: row.updated_at_utc ?? row.created_at_utc,
  };
}

function recurringOccurrence(event, startsAt, duration) {
  const startMs = startsAt.getTime();
  return {
    ...event,
    id: `recurrence:${event.id}:${startsAt.toISOString()}`,
    seriesId: event.id,
    seriesStartsAtUtc: event.startsAtUtc,
    seriesEndsAtUtc: event.endsAtUtc,
    startsAtUtc: startsAt.toISOString(),
    endsAtUtc: duration > 0 ? new Date(startMs + duration).toISOString() : null,
    isGeneratedOccurrence: true,
    readOnly: true,
  };
}

function birthdayParts(value) {
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  if (full) return { year: Number(full[1]), month: Number(full[2]), day: Number(full[3]) };
  const partial = /^--(\d{2})-(\d{2})$/.exec(value ?? "");
  return partial ? { year: null, month: Number(partial[1]), day: Number(partial[2]) } : null;
}

function birthdayOccurrence(contact, year, fromUtc, toUtc) {
  const birth = birthdayParts(contact.birth_date);
  if (!birth) return null;
  const localStart = { year, month: birth.month, day: birth.day, hour: 0, minute: 0, second: 0 };
  const start = zonedPartsToUtc(localStart, defaultCalendarTimeZone);
  const represented = zonedParts(start, defaultCalendarTimeZone);
  if (represented.year !== year || represented.month !== birth.month || represented.day !== birth.day) {
    return null;
  }
  const nextDate = new Date(Date.UTC(year, birth.month - 1, birth.day + 1));
  const end = zonedPartsToUtc({
    year: nextDate.getUTCFullYear(),
    month: nextDate.getUTCMonth() + 1,
    day: nextDate.getUTCDate(),
    hour: 0,
    minute: 0,
    second: 0,
  }, defaultCalendarTimeZone);
  if (start >= new Date(toUtc) || end <= new Date(fromUtc)) return null;
  const age = birth.year == null ? null : year - birth.year;
  const possessive = contact.display_name.endsWith("s") ? `${contact.display_name}’` : `${contact.display_name}’s`;
  return {
    id: `birthday:${contact.contact_id}:${year}`,
    contactId: contact.contact_id,
    title: `${possessive} ${age == null ? "birthday" : `${ordinal(age)} birthday`}`,
    description: null,
    location: null,
    startsAtUtc: start.toISOString(),
    endsAtUtc: end.toISOString(),
    timeZone: defaultCalendarTimeZone,
    isAllDay: true,
    status: "active",
    recurrenceRule: null,
    sourceKind: "contact_birthday",
    age,
    isGeneratedOccurrence: true,
    readOnly: true,
    version: null,
  };
}

function publicTodo(row) {
  if (!row) return null;
  return {
    id: row.personal_task_id,
    groupId: row.todo_group_id,
    groupName: row.group_name,
    groupArchivedAtUtc: row.group_archived_at_utc ?? null,
    sequence: row.sequence,
    relatedContactId: row.related_contact_id,
    relatedContactName: row.related_contact_name ?? null,
    relatedContactStatus: row.related_contact_status ?? null,
    text: row.text,
    status: row.status,
    dailyPaperPinned: Boolean(row.daily_paper_pinned),
    sortPosition: row.sort_position,
    completedAtUtc: row.completed_at_utc,
    source: row.source,
    externalId: row.external_id,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    version: row.updated_at_utc ?? row.created_at_utc,
  };
}

function attachCalendarEventContacts(database, events) {
  const eventId = (event) => Number(event.seriesId ?? event.id);
  const ids = [...new Set(events.map(eventId).filter((id) => Number.isSafeInteger(id) && id > 0))];
  const contactsByEvent = new Map(ids.map((id) => [id, []]));
  if (ids.length) {
    const contacts = database.prepare(`
      SELECT relation.calendar_event_id, relation.contact_id, relation.participant_role,
             relation.response_status, contact.display_name, contact.status AS contact_status
      FROM calendar_event_contacts_join AS relation
      JOIN contacts AS contact USING (contact_id)
      WHERE relation.calendar_event_id IN (${ids.map(() => "?").join(", ")})
      ORDER BY relation.calendar_event_id, contact.display_name, relation.participant_role
    `).all(...ids);
    for (const row of contacts) contactsByEvent.get(Number(row.calendar_event_id)).push({
      contactId: Number(row.contact_id),
      displayName: row.display_name,
      contactStatus: row.contact_status,
      participantRole: row.participant_role,
      responseStatus: row.response_status,
    });
  }
  return events.map((event) => ({
    ...event,
    linkedContacts: contactsByEvent.get(eventId(event)) ?? [],
  }));
}

function publicRoutine(row) {
  if (!row) return null;
  return {
    id: Number(row.calendar_routine_id),
    title: row.title,
    description: row.description ?? null,
    location: row.location_text ?? null,
    startsAtUtc: row.first_starts_at_utc,
    endsAtUtc: row.first_ends_at_utc,
    timeZone: row.time_zone,
    recurrenceRule: row.recurrence_rule,
    isAllDay: Boolean(row.is_all_day),
    disabledAtUtc: row.disabled_at_utc ?? null,
    sourceEventId: row.source_event_id ?? null,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    version: row.updated_at_utc ?? row.created_at_utc,
  };
}

const routineContextSelect = `
  SELECT routine.*
  FROM calendar_routines AS routine
`;

function publicTodoGroup(row) {
  if (!row) return null;
  return {
    id: row.todo_group_id,
    name: row.name,
    sortPosition: row.sort_position,
    usesSequence: Boolean(row.uses_sequence),
    archivedAtUtc: row.archived_at_utc,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

function publicContentGroup(row) {
  if (!row) return null;
  return {
    id: row.content_group_id,
    name: row.name,
    sortPosition: row.sort_position,
    usesSequence: Boolean(row.uses_sequence),
    archivedAtUtc: row.archived_at_utc,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

const libraryVideoDuration = `CASE WHEN content.medium = 'video' THEN COALESCE(content.video_duration_ms, (
  SELECT file.duration_ms FROM files AS file
  WHERE file.file_id = content.primary_file_id AND file.media_kind = 'video'
    AND file.purged_at_utc IS NULL AND file.duration_ms > 0
)) END`;
const libraryClassificationColumns = `content.medium, content.video_duration_ms,
  ${libraryVideoDuration} AS effective_video_duration_ms,
  (SELECT JSON_ARRAYAGG(tag.label ORDER BY tag.slug)
   FROM content_items_tags_join AS link JOIN content_tags AS tag USING (tag_id)
   WHERE link.content_id = content.content_id) AS library_tags`;
function publicContentClassification(row) {
  return {
    medium: row.medium ?? mediumFromLegacyType(row.content_type),
    videoDurationMs: row.effective_video_duration_ms == null ? null : Number(row.effective_video_duration_ms),
    videoDurationOverrideMs: row.video_duration_ms == null ? null : Number(row.video_duration_ms),
    tags: row.library_tags == null ? [] : Array.isArray(row.library_tags) ? row.library_tags : JSON.parse(row.library_tags),
  };
}

const publicContentColumns = `content.content_id, content.content_group_id, content.sequence, content.content_type,
  content.title, content.transcript, content.description, content.published_at_utc, content.content_host,
  content.content_status, content.content_url, content.primary_file_id, content.parent_content_id,
  parent.title AS parent_title, parent.sequence AS parent_sequence,
  content.created_at_utc, content.updated_at_utc, ${libraryClassificationColumns},
  JSON_VALUE(content.clock_scene_edit_json, '$.sceneId') AS clock_scene_id,
  JSON_VALUE(content.clock_scene_edit_json, '$.revision') AS clock_scene_revision`;

function publicContent(row) {
  if (!row) return null;
  return {
    id: row.content_id,
    groupId: row.content_group_id,
    groupName: row.group_name,
    groupArchivedAtUtc: row.group_archived_at_utc ?? null,
    sequence: row.sequence,
    contentType: row.content_type,
    ...publicContentClassification(row),
    title: row.title,
    transcript: row.transcript,
    description: row.description,
    publishedAtUtc: row.published_at_utc,
    contentHost: row.content_host,
    contentStatus: row.content_status,
    contentUrl: row.content_url,
    primaryFileId: row.primary_file_id == null ? null : Number(row.primary_file_id),
    parentContentId: row.parent_content_id == null ? null : Number(row.parent_content_id),
    ...(row.parent_title != null && { parentContentTitle: row.parent_title, parentContentSequence: row.parent_sequence }),
    ...(row.clock_scene_id != null && { clockSceneId: Number(row.clock_scene_id), clockSceneRevision: Number(row.clock_scene_revision) }),
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    version: row.updated_at_utc ?? row.created_at_utc,
  };
}

function publicJournalTracker(row) {
  if (!row) return null;
  return {
    id: row.tracker_id,
    groupId: row.journal_group_id,
    groupName: row.group_name,
    groupArchivedAtUtc: row.group_archived_at_utc ?? null,
    name: row.name,
    unit: row.unit,
    archivedAtUtc: row.archived_at_utc,
    askingStartsAtUtc: row.asking_starts_at_utc ?? null,
    askingRecurrenceRule: row.asking_recurrence_rule ?? null,
    askingTimeZone: row.asking_time_zone ?? null,
    entryCount: Number(row.entry_count ?? 0),
    lastRecordedAtUtc: row.last_recorded_at_utc ?? null,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

function publicJournalGroup(row) {
  if (!row) return null;
  return {
    id: row.journal_group_id,
    name: row.name,
    trackerCount: Number(row.tracker_count ?? 0),
    entryCount: Number(row.entry_count ?? 0),
    archivedAtUtc: row.archived_at_utc,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

function publicJournalEntry(row) {
  if (!row) return null;
  return {
    id: row.journal_entry_id,
    trackerId: row.tracker_id,
    trackerName: row.tracker_name,
    groupId: row.journal_group_id,
    groupName: row.group_name,
    occurredAtUtc: row.occurred_at_utc,
    contentText: row.content_text,
    numberValue: row.number_value,
    trackerUnit: row.tracker_unit,
    source: row.source,
    externalId: row.external_id,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    version: row.updated_at_utc ?? row.created_at_utc,
  };
}

function changedFields(before, after, fields) {
  return Object.fromEntries(fields
    .filter((field) => before[field] !== after[field])
    .map((field) => [field, { before: before[field], after: after[field] }]));
}

export class OrganizerStore {
  #objectTitleReads = null;

  constructor(databaseTarget, { resolveTimeV3Handle = null } = {}) {
    this.databaseTarget = databaseTarget;
    this.database = openApplicationDatabase(databaseTarget);
    this.resolveTimeV3Handle = resolveTimeV3Handle;
  }

  close() {
    this.database.close();
    return this.#objectTitleReads?.close();
  }

  searchNativeObjects({ query = "", limit = 4, domainTypes = null, tolerateNameTypos = false, requestLookup = false } = {}) {
    if (typeof query !== "string" || query.length > 400) {
      throw new OrganizerInputError("Object search text must be at most 400 characters.");
    }
    const boundedLimit = integer(limit, "limit", { fallback: 4, minimum: 1, maximum: 48 });
    return searchNativeObjects(this.database, { query, limit: boundedLimit, domainTypes, tolerateNameTypos, requestLookup });
  }

  searchNativeObjectTitles({ query = null, limit = 24, domainTypes = null, signal } = {}) {
    if (query !== null && (typeof query !== "string" || query.length > 400)) {
      throw new OrganizerInputError("Object search text must be at most 400 characters.");
    }
    const boundedLimit = integer(limit, "limit", { fallback: 24, minimum: 1, maximum: 48 });
    this.#objectTitleReads ??= openApplicationReadPool(this.databaseTarget);
    return searchNativeObjectTitles(this.#objectTitleReads, { query, limit: boundedLimit, domainTypes, signal });
  }

  lookupNativeObjects(lookups) {
    return lookupNativeObjects(this.database, lookups).map((object) => {
      if (object?.objectType !== "contacts.contact") return object;
      const contact = this.getContact(object.contact_id);
      if (!contact || contact.status === "inactive") return null;
      return {
        ...object,
        display_name: contact.displayName,
        status: contact.status,
        expected_version: contact.version,
        email_addresses: contact.methods.filter(({ kind }) => kind === "email")
          .map(({ value, label, isPrimary, canReceive }) => ({
            email_address: value, label, is_primary: isPrimary, can_receive: canReceive,
          })),
      };
    });
  }

  resolveNativeObjectCandidates(selectedCandidates = []) {
    const resolved = resolveNativeObjectCandidates(this.database, selectedCandidates);
    const occurrences = resolved
      .filter(({ occurrenceStartsAtUtc }) => occurrenceStartsAtUtc)
      .sort((left, right) => left.occurrenceStartsAtUtc.localeCompare(right.occurrenceStartsAtUtc));
    if (!occurrences.length) return resolved;

    const verified = new Set();
    for (let start = 0; start < occurrences.length;) {
      let end = start + 1;
      const fromMs = Date.parse(occurrences[start].occurrenceStartsAtUtc);
      while (end < occurrences.length
          && Date.parse(occurrences[end].occurrenceStartsAtUtc) - fromMs < 369 * dayMilliseconds) {
        end += 1;
      }
      const toMs = Date.parse(occurrences[end - 1].occurrenceStartsAtUtc) + 1;
      for (const occurrence of this.listCalendar({
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        strictBounds: true,
        includeBirthdays: false,
      })) {
        if (!occurrence.isGeneratedOccurrence || occurrence.seriesId == null) continue;
        verified.add(`${occurrence.seriesId}\n${occurrence.startsAtUtc}`);
      }
      start = end;
    }

    return resolved.filter(({ id, occurrenceStartsAtUtc }) => (
      !occurrenceStartsAtUtc || verified.has(`${id}\n${occurrenceStartsAtUtc}`)
    ));
  }

  filterModelVisibleObjectReferences(groups = []) {
    const contactIds = new Set();
    const methodIds = new Set();
    for (const group of groups) {
      if (group?.source !== "native:contacts") continue;
      const target = group.type === "contacts.contact" ? contactIds
        : group.type === "contacts.method" ? methodIds
          : null;
      if (!target) continue;
      for (const object of group.objects ?? []) {
        const id = Number(object.id);
        if (Number.isSafeInteger(id) && id > 0) target.add(id);
      }
    }
    const visibleContactIds = contactIds.size ? new Set(this.database.prepare(`
      SELECT contact_id FROM contacts
      WHERE contact_id IN (${[...contactIds].map(() => "?").join(", ")})
        AND status <> 'inactive'
    `).all(...contactIds).map(({ contact_id: id }) => Number(id))) : new Set();
    const visibleMethodIds = methodIds.size ? new Set(this.database.prepare(`
      SELECT method.contact_method_id
      FROM contact_methods AS method
      JOIN contacts AS contact USING (contact_id)
      WHERE method.contact_method_id IN (${[...methodIds].map(() => "?").join(", ")})
        AND contact.status <> 'inactive'
    `).all(...methodIds).map(({ contact_method_id: id }) => Number(id))) : new Set();
    return groups.map((group) => {
      if (group?.source !== "native:contacts") return group;
      const visibleIds = group.type === "contacts.contact" ? visibleContactIds
        : group.type === "contacts.method" ? visibleMethodIds
          : null;
      if (!visibleIds) return group;
      return { ...group, objects: (group.objects ?? []).filter(({ id }) => visibleIds.has(Number(id))) };
    }).filter(({ objects }) => objects?.length);
  }

  #activity({
    eventType, status, name, subjectType, subjectId, contentText, payload,
    actorType = "user", actorName = "Nate", source = "tailnet_web",
    channel = "tailnet_web", turnId = null, operationId = null,
  }) {
    const eventId = randomUUID();
    this.database.prepare(`
      INSERT INTO activity_events (
        event_id, event_type, event_phase, status, actor_type, actor_name,
        source, channel, turn_id, operation_id, name, content_text, payload_json,
        subject_type, subject_id
      ) VALUES (?, ?, 'point', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      eventId,
      eventType,
      status,
      actorType,
      actorName,
      source,
      channel,
      turnId,
      operationId,
      name,
      redactText(contentText),
      safeJson(payload),
      subjectType,
      String(subjectId),
    );
    return eventId;
  }

  #contact(id) {
    const row = this.database.prepare("SELECT * FROM contacts WHERE contact_id = ?").get(id);
    if (!row) return null;
    const methods = this.database.prepare(`
      SELECT * FROM contact_methods
      WHERE contact_id = ?
      ORDER BY is_primary DESC, CAST(method_kind AS CHAR), contact_method_id
    `).all(id).map(publicContactMethod);
    const tags = this.database.prepare(`
      SELECT tag.label
      FROM contacts_tags_join AS assignment
      JOIN tags AS tag USING (tag_id)
      WHERE assignment.record_type = 'contact'
        AND assignment.record_id = ?
        AND tag.is_active = 1
      ORDER BY tag.label, tag.tag_id
    `).all(String(id)).map(({ label }) => label);
    return publicContact(row, methods, tags);
  }

  #replaceContactMethods(contactId, methods) {
    if (methods === null) return;
    const existingIds = new Set(this.database.prepare(
      "SELECT contact_method_id FROM contact_methods WHERE contact_id = ?",
    ).all(contactId).map(({ contact_method_id: id }) => Number(id)));
    for (const method of methods) {
      if (method.id !== null && !existingIds.has(method.id)) {
        throw new OrganizerInputError("A contact method does not belong to this contact.", 409);
      }
    }
    this.database.prepare("DELETE FROM contact_methods WHERE contact_id = ?").run(contactId);
    const insert = this.database.prepare(`
      INSERT INTO contact_methods (
        contact_method_id, contact_id, method_kind, label, value,
        normalized_value, is_primary, can_receive
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const method of methods) {
      insert.run(
        method.id, contactId, method.kind, method.label, method.value,
        method.normalizedValue, method.isPrimary ? 1 : 0, method.canReceive ? 1 : 0,
      );
    }
  }

  #replaceContactTags(contactId, tags) {
    if (tags === null) return;
    const recordId = String(contactId);
    this.database.prepare(
      "DELETE FROM contacts_tags_join WHERE record_type = 'contact' AND record_id = ?",
    ).run(recordId);
    const assign = this.database.prepare(`
      INSERT INTO contacts_tags_join (tag_id, record_type, record_id)
      VALUES (?, 'contact', ?)
    `);
    for (const tag of tags) {
      const row = this.#ensureContactTag(tag);
      assign.run(row.tag_id, recordId);
    }
  }

  #ensureContactTag(tag) {
    let row = this.database.prepare("SELECT tag_id FROM tags WHERE slug = ?").get(tag.slug);
    if (!row) {
      const result = this.database.prepare("INSERT INTO tags (slug, label) VALUES (?, ?)").run(tag.slug, tag.label);
      row = { tag_id: Number(result.lastInsertRowid) };
    } else {
      this.database.prepare("UPDATE tags SET label = ?, is_active = 1 WHERE tag_id = ?").run(tag.label, row.tag_id);
    }
    return row;
  }

  listContacts({ scope = "active", limit = 500, query = null } = {}) {
    if (!new Set(["active", "all"]).has(scope)) {
      throw new OrganizerInputError("scope must be active or all.");
    }
    const boundedLimit = integer(limit, "limit", { fallback: 500, minimum: 1, maximum: 10_000 });
    const conditions = scope === "active" ? ["contact.status = 'active'"] : [];
    const values = [];
    const patterns = searchPatterns(query);
    for (const pattern of patterns) {
      conditions.push(`(
        contact.display_name LIKE ? ESCAPE '\\\\'
        OR contact.given_name LIKE ? ESCAPE '\\\\'
        OR contact.family_name LIKE ? ESCAPE '\\\\'
        OR contact.organization_name LIKE ? ESCAPE '\\\\'
        OR contact.notes LIKE ? ESCAPE '\\\\'
        OR contact.contact_kind LIKE ? ESCAPE '\\\\'
        OR contact.status LIKE ? ESCAPE '\\\\'
        OR CAST(contact.birth_date AS CHAR) LIKE ? ESCAPE '\\\\'
        OR EXISTS (
          SELECT 1 FROM contact_methods AS method
          WHERE method.contact_id = contact.contact_id
            AND (method.label LIKE ? ESCAPE '\\\\' OR method.value LIKE ? ESCAPE '\\\\')
        )
        OR EXISTS (
          SELECT 1 FROM contacts_tags_join AS assignment
          JOIN tags AS tag USING (tag_id)
          WHERE assignment.record_type = 'contact'
            AND assignment.record_id = CAST(contact.contact_id AS CHAR)
            AND tag.label LIKE ? ESCAPE '\\\\'
        )
      )`);
      values.push(
        pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern,
        pattern, pattern, pattern,
      );
    }
    const rows = this.database.prepare(`
      SELECT contact.* FROM contacts AS contact
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      ORDER BY contact.status <> 'active', contact.display_name, contact.contact_id
      LIMIT ?
    `).all(...values, boundedLimit);
    if (rows.length === 0) return [];
    const methodsByContact = new Map();
    const tagsByContact = new Map();
    const placeholders = rows.map(() => "?").join(", ");
    const methods = this.database.prepare(`
      SELECT * FROM contact_methods
      WHERE contact_id IN (${placeholders})
      ORDER BY is_primary DESC, CAST(method_kind AS CHAR), contact_method_id
    `).all(...rows.map(({ contact_id: id }) => id));
    for (const method of methods) {
      const values = methodsByContact.get(method.contact_id) ?? [];
      values.push(publicContactMethod(method));
      methodsByContact.set(method.contact_id, values);
    }
    const assignments = this.database.prepare(`
      SELECT assignment.record_id, tag.label
      FROM contacts_tags_join AS assignment
      JOIN tags AS tag USING (tag_id)
      WHERE assignment.record_type = 'contact'
        AND assignment.record_id IN (${placeholders})
        AND tag.is_active = 1
      ORDER BY tag.label, tag.tag_id
    `).all(...rows.map(({ contact_id: id }) => String(id)));
    for (const assignment of assignments) {
      const values = tagsByContact.get(assignment.record_id) ?? [];
      values.push(assignment.label);
      tagsByContact.set(assignment.record_id, values);
    }
    return rows.map((row) => publicContact(
      row,
      methodsByContact.get(row.contact_id) ?? [],
      tagsByContact.get(String(row.contact_id)) ?? [],
    ));
  }

  listMobileContacts({ deviceId, limit = 500, query = null } = {}) {
    const source = `android:${androidDeviceId(deviceId)}`;
    const contacts = this.listContacts({ scope: "active", limit, query });
    if (contacts.length === 0) return [];
    const placeholders = contacts.map(() => "?").join(", ");
    const aliases = this.database.prepare(`
      SELECT contact_id, external_id
      FROM contact_source_aliases
      WHERE source = ? AND contact_id IN (${placeholders})
      ORDER BY provider_updated_at_utc DESC, contact_source_alias_id DESC
    `).all(source, ...contacts.map(({ id }) => id));
    const externalIdByContact = new Map();
    for (const alias of aliases) {
      if (!externalIdByContact.has(alias.contact_id)) {
        externalIdByContact.set(alias.contact_id, alias.external_id);
      }
    }
    return contacts.map((contact) => ({
      ...contact,
      androidContactExternalId: externalIdByContact.get(contact.id) ?? null,
    }));
  }

  searchContacts({ queries, includeInactive = false, limit = 50 } = {}) {
    if (!Array.isArray(queries) || queries.length < 1 || queries.length > 20) {
      throw new OrganizerInputError("queries must contain 1 through 20 search terms.");
    }
    if (typeof includeInactive !== "boolean") {
      throw new OrganizerInputError("includeInactive must be a boolean.");
    }
    const selectedQueries = [];
    const seenQueries = new Set();
    for (const [index, value] of queries.entries()) {
      const query = requiredText(value, `queries[${index}]`, 200);
      const normalized = query.toLocaleLowerCase();
      if (seenQueries.has(normalized)) continue;
      seenQueries.add(normalized);
      selectedQueries.push({ query, normalized });
    }
    const boundedLimit = integer(limit, "limit", { fallback: 50, minimum: 1, maximum: 200 });
    const scope = includeInactive ? "all" : "active";
    const totalContactCount = Number(this.database.prepare(`
      SELECT COUNT(*) AS count FROM contacts
      ${includeInactive ? "" : "WHERE status = 'active'"}
    `).get().count);
    const contacts = this.listContacts({ scope, limit: 10_000 });
    const matches = [];
    for (const contact of contacts) {
      const searchableValues = [
        contact.displayName, contact.givenName, contact.familyName,
        contact.organizationName, contact.notes, ...contact.tags,
        ...contact.methods.flatMap((method) => [method.kind, method.label, method.value]),
      ].filter((value) => value != null).map((value) => String(value).toLocaleLowerCase());
      const matchedQueries = selectedQueries
        .filter(({ normalized }) => searchableValues.some((value) => value.includes(normalized)))
        .map(({ query }) => query);
      if (matchedQueries.length > 0) matches.push({ contact, matchedQueries });
    }
    return {
      queries: selectedQueries.map(({ query }) => query),
      scannedContactCount: contacts.length,
      scanTruncated: totalContactCount > contacts.length,
      totalContactCount,
      totalMatchCount: matches.length,
      hasMore: matches.length > boundedLimit,
      matches: matches.slice(0, boundedLimit),
    };
  }

  listContactDuplicates({ limit = 100, offset = 0, contactLimit = 10_000 } = {}) {
    const boundedLimit = integer(limit, "limit", { fallback: 100, minimum: 1, maximum: 500 });
    const boundedOffset = integer(offset, "offset", { fallback: 0, minimum: 0, maximum: 10_000 });
    const boundedContactLimit = integer(contactLimit, "contactLimit", {
      fallback: 10_000, minimum: 1, maximum: 10_000,
    });
    const activeContactCount = Number(this.database.prepare(
      "SELECT COUNT(*) AS count FROM contacts WHERE status = 'active'",
    ).get().count);
    const contacts = this.listContacts({ scope: "active", limit: boundedContactLimit });
    const allGroups = findContactDuplicateGroups(contacts);
    return {
      groups: allGroups.slice(boundedOffset, boundedOffset + boundedLimit),
      offset: boundedOffset,
      activeContactCount,
      scannedContactCount: contacts.length,
      scanTruncated: activeContactCount > contacts.length,
      totalDuplicateGroups: allGroups.length,
      hasMore: allGroups.length > boundedOffset + boundedLimit,
    };
  }

  lookupContactsByNames({ names, includeInactive = false, maxMatchesPerName = 20 } = {}) {
    if (!Array.isArray(names) || names.length < 1 || names.length > 500) {
      throw new OrganizerInputError("names must contain 1 through 500 contact names.");
    }
    const selectedNames = names.map((name, index) => {
      const query = requiredText(name, `names[${index}]`, 500);
      const normalizedName = normalizedContactName(query);
      if (normalizedName.length < 2) {
        throw new OrganizerInputError(`names[${index}] must contain at least two letters or numbers.`);
      }
      return { query, normalizedName };
    });
    const boundedMatches = integer(maxMatchesPerName, "maxMatchesPerName", {
      fallback: 20, minimum: 1, maximum: 100,
    });
    const scope = includeInactive ? "all" : "active";
    const contacts = this.listContacts({ scope, limit: 10_000 });
    const byName = new Map();
    for (const contact of contacts) {
      const name = normalizedContactName(contact.displayName);
      const matches = byName.get(name) ?? [];
      matches.push(contact);
      byName.set(name, matches);
    }
    return {
      scannedContactCount: contacts.length,
      results: selectedNames.map(({ query, normalizedName }) => {
        const matches = byName.get(normalizedName) ?? [];
        return {
          query,
          normalizedName,
          matchCount: matches.length,
          matchesTruncated: matches.length > boundedMatches,
          matches: matches.slice(0, boundedMatches),
        };
      }),
    };
  }

  getContact(idValue) {
    return this.#contact(identifier(idValue, "contact id"));
  }

  createContact(input) {
    const contact = {
      kind: enumValue(input?.kind, contactKinds, "kind", "person"),
      displayName: requiredText(input?.displayName, "displayName", 500),
      givenName: optionalText(input?.givenName, "givenName", 500),
      familyName: optionalText(input?.familyName, "familyName", 500),
      organizationName: optionalText(input?.organizationName, "organizationName", 500),
      status: enumValue(input?.status, contactStatuses, "status", "active"),
      birthDate: contactBirthDate(input?.birthDate),
      notes: optionalText(input?.notes, "notes", 10_000),
      methods: contactMethods(input?.methods, this.resolveTimeV3Handle) ?? [],
      tags: normalizedTags(input?.tags) ?? [],
    };
    const now = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const result = this.database.prepare(`
        INSERT INTO contacts (
          contact_kind, display_name, given_name, family_name,
          organization_name, status, birth_date, notes, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        contact.kind, contact.displayName, contact.givenName, contact.familyName,
        contact.organizationName, contact.status, contact.birthDate, contact.notes, now,
      );
      const id = Number(result.lastInsertRowid);
      this.#replaceContactMethods(id, contact.methods);
      this.#replaceContactTags(id, contact.tags);
      const created = this.#contact(id);
      this.#activity({
        eventType: "contact.created",
        status: "complete",
        name: "Contact created",
        subjectType: "contact",
        subjectId: id,
        contentText: created.displayName,
        payload: { contact: created },
      });
      this.database.exec("COMMIT");
      return created;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("Duplicate contact methods are not allowed.", 409);
      }
      throw error;
    }
  }

  updateContact(idValue, input) {
    const id = identifier(idValue, "contact id");
    const before = this.#contact(id);
    if (!before) throw new OrganizerInputError("Contact not found.", 404);
    if (typeof input?.version !== "string" || input.version !== before.version) {
      throw new OrganizerInputError("This contact changed after it was opened. Refresh and try again.", 409);
    }
    const contact = {
      kind: enumValue(input?.kind, contactKinds, "kind", before.kind),
      displayName: input?.displayName == null
        ? before.displayName
        : requiredText(input.displayName, "displayName", 500),
      givenName: input?.givenName === undefined ? before.givenName : optionalText(input.givenName, "givenName", 500),
      familyName: input?.familyName === undefined ? before.familyName : optionalText(input.familyName, "familyName", 500),
      organizationName: input?.organizationName === undefined
        ? before.organizationName
        : optionalText(input.organizationName, "organizationName", 500),
      status: enumValue(input?.status, contactStatuses, "status", before.status),
      birthDate: input?.birthDate === undefined ? before.birthDate : contactBirthDate(input.birthDate),
      notes: input?.notes === undefined ? before.notes : optionalText(input.notes, "notes", 10_000),
      methods: contactMethods(input?.methods, this.resolveTimeV3Handle),
      tags: normalizedTags(input?.tags),
    };
    const candidate = new Date().toISOString();
    const now = candidate > before.version
      ? candidate
      : new Date(new Date(before.version).getTime() + 1).toISOString();
    this.database.exec("START TRANSACTION");
    try {
      this.database.prepare(`
        UPDATE contacts
        SET contact_kind = ?, display_name = ?, given_name = ?, family_name = ?,
            organization_name = ?, status = ?, birth_date = ?, notes = ?, updated_at_utc = ?
        WHERE contact_id = ?
      `).run(
        contact.kind, contact.displayName, contact.givenName, contact.familyName,
        contact.organizationName, contact.status, contact.birthDate, contact.notes, now, id,
      );
      this.#replaceContactMethods(id, contact.methods);
      this.#replaceContactTags(id, contact.tags);
      const updated = this.#contact(id);
      this.#activity({
        eventType: "contact.updated",
        status: "complete",
        name: "Contact updated",
        subjectType: "contact",
        subjectId: id,
        contentText: updated.displayName,
        payload: {
          contact: updated,
          changedFields: changedFields(before, updated, [
            "kind", "displayName", "givenName", "familyName", "organizationName",
            "status", "birthDate", "notes", "methods", "tags",
          ]),
        },
      });
      this.database.exec("COMMIT");
      return updated;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("Duplicate contact methods are not allowed.", 409);
      }
      throw error;
    }
  }

  updateContactAddresses(input, activity = {}) {
    const updates = contactAddressUpdates(input?.updates);
    this.database.exec("START TRANSACTION");
    try {
      const plans = updates.map((update) => {
        const contact = this.#contact(update.contactId);
        if (!contact || contact.status === "inactive") {
          throw new OrganizerInputError(`Contact ${update.contactId} was not found.`, 404);
        }
        const addresses = contact.methods.filter(({ kind }) => kind === "postal_address");
        const exactAddress = addresses.find(({ value }) => (
          normalizedContactMethod("postal_address", value) === update.address.normalizedValue
        ));
        let target = null;
        let status = "updated";

        if (update.action === "replace") {
          target = contact.methods.find(({ id }) => Number(id) === update.address.id) ?? null;
          if (!target) {
            throw new OrganizerInputError(
              `Address method ${update.address.id} does not belong to contact ${update.contactId}.`,
              409,
            );
          }
          if (target.kind !== "postal_address") {
            throw new OrganizerInputError(
              `Contact method ${update.address.id} is not a postal address.`,
              409,
            );
          }
          const unchanged = target.label === update.address.label
            && normalizedContactMethod("postal_address", target.value) === update.address.normalizedValue
            && target.isPrimary === update.address.isPrimary
            && target.canReceive === update.address.canReceive;
          if (unchanged) status = "unchanged";
          else if (exactAddress && exactAddress.id !== target.id) {
            throw new OrganizerInputError(
              `Contact ${update.contactId} already has that postal address.`,
              409,
            );
          }
        } else if (exactAddress) {
          const unchanged = exactAddress.label === update.address.label
            && exactAddress.isPrimary === update.address.isPrimary
            && exactAddress.canReceive === update.address.canReceive;
          if (!unchanged) {
            throw new OrganizerInputError(
              `Contact ${update.contactId} already has that address; use action=replace and supply its addressMethodId to change its label or delivery settings.`,
              409,
            );
          }
          target = exactAddress;
          status = "unchanged";
        }

        if (status !== "unchanged" && update.expectedVersion !== contact.version) {
          throw new OrganizerInputError(
            `Contact ${update.contactId} changed after it was selected. Search again and retry with its current version.`,
            409,
          );
        }
        return { ...update, contact, target, status };
      });

      const insert = this.database.prepare(`
        INSERT INTO contact_methods (
          contact_id, method_kind, label, value, normalized_value, is_primary, can_receive
        ) VALUES (?, 'postal_address', ?, ?, ?, ?, ?)
      `);
      const replace = this.database.prepare(`
        UPDATE contact_methods
        SET label = ?, value = ?, normalized_value = ?, is_primary = ?, can_receive = ?
        WHERE contact_method_id = ? AND contact_id = ? AND method_kind = 'postal_address'
      `);
      const clearOtherPrimary = this.database.prepare(`
        UPDATE contact_methods SET is_primary = 0
        WHERE contact_id = ? AND method_kind = 'postal_address' AND contact_method_id <> ?
      `);
      const touchContact = this.database.prepare(
        "UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?",
      );
      const candidateVersion = new Date().toISOString();
      const results = [];
      for (const plan of plans) {
        let addressMethodId = plan.target?.id ?? null;
        if (plan.status === "updated") {
          if (plan.target) {
            replace.run(
              plan.address.label,
              plan.address.value,
              plan.address.normalizedValue,
              plan.address.isPrimary ? 1 : 0,
              plan.address.canReceive ? 1 : 0,
              plan.target.id,
              plan.contactId,
            );
          } else {
            addressMethodId = Number(insert.run(
              plan.contactId,
              plan.address.label,
              plan.address.value,
              plan.address.normalizedValue,
              plan.address.isPrimary ? 1 : 0,
              plan.address.canReceive ? 1 : 0,
            ).lastInsertRowid);
          }
          if (plan.address.isPrimary) clearOtherPrimary.run(plan.contactId, addressMethodId);
          const nextVersion = candidateVersion > plan.contact.version
            ? candidateVersion
            : new Date(new Date(plan.contact.version).getTime() + 1).toISOString();
          touchContact.run(nextVersion, plan.contactId);
        }
        const contact = this.#contact(plan.contactId);
        results.push({
          status: plan.status,
          contact,
          address: contact.methods.find(({ id }) => Number(id) === addressMethodId),
        });
      }

      const updatedCount = results.filter(({ status }) => status === "updated").length;
      this.#activity({
        eventType: "contacts.addresses_updated",
        status: "complete",
        name: "Contact addresses updated",
        subjectType: "contact_batch",
        subjectId: plans.length,
        contentText: `${updatedCount} updated, ${plans.length - updatedCount} unchanged`,
        payload: {
          selectedContactCount: plans.length,
          updatedContactCount: updatedCount,
          unchangedContactCount: plans.length - updatedCount,
          contactIds: plans.map(({ contactId }) => contactId),
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return {
        selectedContactCount: plans.length,
        updatedContactCount: updatedCount,
        unchangedContactCount: plans.length - updatedCount,
        results,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("A contact already has that postal address.", 409);
      }
      throw error;
    }
  }

  updateContactMethods(input, activity = {}) {
    const updates = contactMethodUpdates(input?.updates, this.resolveTimeV3Handle);
    this.database.exec("START TRANSACTION");
    try {
      const plans = updates.map((update) => {
        const contact = this.#contact(update.contactId);
        if (!contact || contact.status === "inactive") {
          throw new OrganizerInputError(`Contact ${update.contactId} was not found.`, 404);
        }
        const exactMethod = contact.methods.find((method) => (
          method.kind === update.method.kind
          && (method.normalizedValue ?? normalizedContactMethod(method.kind, method.value)) === update.method.normalizedValue
        ));
        let target = null;
        let status = "updated";
        if (update.action === "replace") {
          target = contact.methods.find(({ id }) => Number(id) === update.method.id) ?? null;
          if (!target) {
            throw new OrganizerInputError(
              `Contact method ${update.method.id} does not belong to contact ${update.contactId}.`,
              409,
            );
          }
          const unchanged = target.kind === update.method.kind
            && target.label === update.method.label
            && (target.normalizedValue ?? normalizedContactMethod(target.kind, target.value)) === update.method.normalizedValue
            && target.isPrimary === update.method.isPrimary
            && target.canReceive === update.method.canReceive;
          if (unchanged) status = "unchanged";
          else if (exactMethod && exactMethod.id !== target.id) {
            throw new OrganizerInputError(
              `Contact ${update.contactId} already has that ${update.method.kind} method.`,
              409,
            );
          }
        } else if (exactMethod) {
          const unchanged = exactMethod.label === update.method.label
            && exactMethod.isPrimary === update.method.isPrimary
            && exactMethod.canReceive === update.method.canReceive;
          if (!unchanged) {
            throw new OrganizerInputError(
              `Contact ${update.contactId} already has that method; use action=replace and supply its methodId to change its label or delivery settings.`,
              409,
            );
          }
          target = exactMethod;
          status = "unchanged";
        }
        if (status !== "unchanged" && update.expectedVersion !== contact.version) {
          throw new OrganizerInputError(
            `Contact ${update.contactId} changed after it was selected. Search again and retry with its current version.`,
            409,
          );
        }
        return { ...update, contact, target, status };
      });
      const insert = this.database.prepare(`
        INSERT INTO contact_methods (
          contact_id, method_kind, label, value, normalized_value, is_primary, can_receive
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const replace = this.database.prepare(`
        UPDATE contact_methods
        SET method_kind = ?, label = ?, value = ?, normalized_value = ?, is_primary = ?, can_receive = ?
        WHERE contact_method_id = ? AND contact_id = ?
      `);
      const clearOtherPrimary = this.database.prepare(`
        UPDATE contact_methods SET is_primary = 0
        WHERE contact_id = ? AND method_kind = ? AND contact_method_id <> ?
      `);
      const touchContact = this.database.prepare(
        "UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?",
      );
      const candidateVersion = new Date().toISOString();
      const results = [];
      for (const plan of plans) {
        let methodId = plan.target?.id ?? null;
        if (plan.status === "updated") {
          if (plan.target) {
            replace.run(
              plan.method.kind, plan.method.label, plan.method.value, plan.method.normalizedValue,
              plan.method.isPrimary ? 1 : 0, plan.method.canReceive ? 1 : 0,
              plan.target.id, plan.contactId,
            );
          } else {
            methodId = Number(insert.run(
              plan.contactId, plan.method.kind, plan.method.label, plan.method.value,
              plan.method.normalizedValue, plan.method.isPrimary ? 1 : 0,
              plan.method.canReceive ? 1 : 0,
            ).lastInsertRowid);
          }
          if (plan.method.isPrimary) {
            clearOtherPrimary.run(plan.contactId, plan.method.kind, methodId);
          }
          const nextVersion = candidateVersion > plan.contact.version
            ? candidateVersion
            : new Date(new Date(plan.contact.version).getTime() + 1).toISOString();
          touchContact.run(nextVersion, plan.contactId);
        }
        const contact = this.#contact(plan.contactId);
        results.push({
          status: plan.status,
          contact,
          method: contact.methods.find(({ id }) => Number(id) === methodId),
        });
      }
      const updatedCount = results.filter(({ status }) => status === "updated").length;
      this.#activity({
        eventType: "contacts.methods_updated",
        status: "complete",
        name: "Contact methods updated",
        subjectType: "contact_batch",
        subjectId: plans.length,
        contentText: `${updatedCount} updated, ${plans.length - updatedCount} unchanged`,
        payload: {
          selectedContactCount: plans.length,
          updatedContactCount: updatedCount,
          unchangedContactCount: plans.length - updatedCount,
          contactIds: plans.map(({ contactId }) => contactId),
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return {
        selectedContactCount: plans.length,
        updatedContactCount: updatedCount,
        unchangedContactCount: plans.length - updatedCount,
        results,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("A contact already has that method.", 409);
      }
      throw error;
    }
  }

  deleteContactMethods(input, activity = {}) {
    const deletions = contactMethodDeletions(input?.deletions);
    this.database.exec("START TRANSACTION");
    try {
      const contacts = new Map();
      const plans = deletions.map((deletion) => {
        let contact = contacts.get(deletion.contactId);
        if (!contact) {
          contact = this.#contact(deletion.contactId);
          if (!contact || contact.status === "inactive") {
            throw new OrganizerInputError(`Contact ${deletion.contactId} was not found.`, 404);
          }
          contacts.set(deletion.contactId, contact);
        }
        const method = contact.methods.find(({ id }) => Number(id) === deletion.methodId) ?? null;
        if (method && deletion.expectedVersion !== contact.version) {
          throw new OrganizerInputError(
            `Contact ${deletion.contactId} changed after it was selected. Search again and retry with its current version.`,
            409,
          );
        }
        return { ...deletion, contact, method };
      });
      const remove = this.database.prepare(`
        DELETE FROM contact_methods WHERE contact_method_id = ? AND contact_id = ?
      `);
      const changedContactIds = new Set();
      const results = plans.map((plan) => {
        const deleted = plan.method
          ? remove.run(plan.methodId, plan.contactId).changes === 1
          : false;
        if (deleted) changedContactIds.add(plan.contactId);
        return {
          status: deleted ? "deleted" : "unchanged",
          contactId: plan.contactId,
          methodId: plan.methodId,
          method: plan.method,
        };
      });
      const touch = this.database.prepare("UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?");
      const candidateVersion = new Date().toISOString();
      for (const contactId of changedContactIds) {
        const contact = contacts.get(contactId);
        const nextVersion = candidateVersion > contact.version
          ? candidateVersion
          : new Date(new Date(contact.version).getTime() + 1).toISOString();
        touch.run(nextVersion, contactId);
      }
      const hydrated = results.map((result) => ({
        ...result,
        contact: this.#contact(result.contactId),
      }));
      const deletedCount = results.filter(({ status }) => status === "deleted").length;
      this.#activity({
        eventType: "contacts.methods_deleted",
        status: "complete",
        name: "Contact methods deleted",
        subjectType: "contact_method_batch",
        subjectId: plans.length,
        contentText: `${deletedCount} deleted, ${plans.length - deletedCount} unchanged`,
        payload: {
          selectedMethodCount: plans.length,
          deletedMethodCount: deletedCount,
          unchangedMethodCount: plans.length - deletedCount,
          contactMethodIds: plans.map(({ methodId }) => methodId),
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return {
        selectedMethodCount: plans.length,
        deletedMethodCount: deletedCount,
        unchangedMethodCount: plans.length - deletedCount,
        results: hydrated,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  bulkContacts(input, activity = {}) {
    const action = enumValue(input?.action, new Set(["add_tag", "delete"]), "action");
    const selections = reviewedContactSelections(input?.contacts);
    const tag = action === "add_tag" ? normalizedTags([input?.tag])?.[0] : null;
    this.database.exec("START TRANSACTION");
    try {
      const find = this.database.prepare(`
        SELECT contact_id, display_name, created_at_utc, updated_at_utc
        FROM contacts WHERE contact_id = ?
      `);
      const records = selections.map((selection) => {
        const row = find.get(selection.id);
        if (!row) throw new OrganizerInputError("A selected contact was not found. Refresh and try again.", 404);
        const version = row.updated_at_utc ?? row.created_at_utc;
        if (selection.expectedVersion !== version) {
          throw new OrganizerInputError("A selected contact changed after selection. Refresh and try again.", 409);
        }
        return { ...row, version };
      });

      if (action === "add_tag") {
        const storedTag = this.#ensureContactTag(tag);
        const assign = this.database.prepare(`
          INSERT IGNORE INTO contacts_tags_join (tag_id, record_type, record_id)
          VALUES (?, 'contact', ?)
        `);
        const update = this.database.prepare("UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?");
        const candidateVersion = new Date().toISOString();
        for (const record of records) {
          assign.run(storedTag.tag_id, String(record.contact_id));
          const nextVersion = candidateVersion > record.version
            ? candidateVersion
            : new Date(new Date(record.version).getTime() + 1).toISOString();
          update.run(nextVersion, record.contact_id);
        }
      } else {
        const removeTags = this.database.prepare(
          "DELETE FROM contacts_tags_join WHERE record_type = 'contact' AND record_id = ?",
        );
        const removeContact = this.database.prepare("DELETE FROM contacts WHERE contact_id = ?");
        for (const record of records) {
          removeTags.run(String(record.contact_id));
          removeContact.run(record.contact_id);
        }
      }

      this.#activity({
        eventType: action === "add_tag" ? "contacts.tag_added" : "contacts.deleted",
        status: "complete",
        name: action === "add_tag" ? "Tag added to contacts" : "Contacts deleted",
        subjectType: "contact_batch",
        subjectId: records.length,
        contentText: action === "add_tag"
          ? `${tag.label} → ${records.length} contacts`
          : `${records.length} contacts permanently deleted`,
        payload: {
          action,
          affectedCount: records.length,
          contactIds: records.map(({ contact_id: id }) => Number(id)),
          ...(tag ? { tag: tag.label } : {}),
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return { action, affectedCount: records.length, ...(tag ? { tag: tag.label } : {}) };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  addTagToContacts(input, activity = {}) {
    const contactIds = contactIdentifiers(input?.contactIds);
    const tag = normalizedTags([input?.tag])?.[0];
    this.database.exec("START TRANSACTION");
    try {
      const find = this.database.prepare(`
        SELECT contact_id, display_name, status, created_at_utc, updated_at_utc
        FROM contacts WHERE contact_id = ? AND status <> 'inactive'
      `);
      const contacts = contactIds.map((contactId) => {
        const contact = find.get(contactId);
        if (!contact) throw new OrganizerInputError(`Contact ${contactId} was not found.`, 404);
        return contact;
      });
      const storedTag = this.#ensureContactTag(tag);
      const assign = this.database.prepare(`
        INSERT IGNORE INTO contacts_tags_join (tag_id, record_type, record_id)
        VALUES (?, 'contact', ?)
      `);
      const update = this.database.prepare("UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?");
      const candidateVersion = new Date().toISOString();
      let taggedContactCount = 0;
      const results = [];
      for (const contact of contacts) {
        const result = assign.run(storedTag.tag_id, String(contact.contact_id));
        let nextVersion = contact.updated_at_utc ?? contact.created_at_utc;
        let assignmentStatus = "already_tagged";
        if (result.changes === 1) {
          taggedContactCount += 1;
          assignmentStatus = "tagged";
          nextVersion = candidateVersion > nextVersion
            ? candidateVersion
            : new Date(new Date(nextVersion).getTime() + 1).toISOString();
          update.run(nextVersion, contact.contact_id);
        }
        results.push({
          status: assignmentStatus,
          contact: {
            contact_id: Number(contact.contact_id),
            display_name: contact.display_name,
            status: contact.status,
            updated_at_utc: nextVersion,
          },
        });
      }
      this.#activity({
        eventType: "contacts.tag_added_batch",
        status: "complete",
        name: "Tag added to contact batch",
        subjectType: "contact_batch",
        subjectId: contacts.length,
        contentText: `${tag.label} → ${contacts.length} contacts`,
        payload: {
          tag: tag.label,
          selectedContactCount: contacts.length,
          taggedContactCount,
          alreadyTaggedContactCount: contacts.length - taggedContactCount,
          contactIds,
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return {
        tag: tag.label,
        selectedContactCount: contacts.length,
        taggedContactCount,
        alreadyTaggedContactCount: contacts.length - taggedContactCount,
        results,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  removeTagFromContacts(input, activity = {}) {
    const contactIds = contactIdentifiers(input?.contactIds);
    const requestedTag = normalizedTags([input?.tag])?.[0];
    this.database.exec("START TRANSACTION");
    try {
      const find = this.database.prepare(`
        SELECT contact_id, display_name, status, created_at_utc, updated_at_utc
        FROM contacts WHERE contact_id = ? AND status <> 'inactive'
      `);
      const contacts = contactIds.map((contactId) => {
        const contact = find.get(contactId);
        if (!contact) throw new OrganizerInputError(`Contact ${contactId} was not found.`, 404);
        return contact;
      });
      const storedTag = this.database.prepare("SELECT * FROM tags WHERE slug = ?")
        .get(requestedTag.slug);
      const remove = this.database.prepare(`
        DELETE FROM contacts_tags_join
        WHERE tag_id = ? AND record_type = 'contact' AND record_id = ?
      `);
      const update = this.database.prepare("UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?");
      const candidateVersion = new Date().toISOString();
      let unlinkedContactCount = 0;
      const results = [];
      for (const contact of contacts) {
        const result = storedTag
          ? remove.run(storedTag.tag_id, String(contact.contact_id))
          : { changes: 0 };
        let nextVersion = contact.updated_at_utc ?? contact.created_at_utc;
        let assignmentStatus = "already_unlinked";
        if (result.changes === 1) {
          unlinkedContactCount += 1;
          assignmentStatus = "unlinked";
          nextVersion = candidateVersion > nextVersion
            ? candidateVersion
            : new Date(new Date(nextVersion).getTime() + 1).toISOString();
          update.run(nextVersion, contact.contact_id);
        }
        results.push({
          status: assignmentStatus,
          contact: {
            contact_id: Number(contact.contact_id),
            display_name: contact.display_name,
            status: contact.status,
            updated_at_utc: nextVersion,
          },
        });
      }
      if (storedTag) {
        const remainingAssignments = Number(this.database.prepare(
          "SELECT COUNT(*) AS count FROM contacts_tags_join WHERE tag_id = ?",
        ).get(storedTag.tag_id).count);
        if (remainingAssignments === 0) {
          this.database.prepare("DELETE FROM tags WHERE tag_id = ?").run(storedTag.tag_id);
        }
      }
      this.#activity({
        eventType: "contacts.tag_removed_batch",
        status: "complete",
        name: "Tag removed from contact batch",
        subjectType: "contact_batch",
        subjectId: contacts.length,
        contentText: `${requestedTag.label} ← ${contacts.length} contacts`,
        payload: {
          tag: storedTag?.label ?? requestedTag.label,
          selectedContactCount: contacts.length,
          unlinkedContactCount,
          alreadyUnlinkedContactCount: contacts.length - unlinkedContactCount,
          contactIds,
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return {
        tag: storedTag?.label ?? requestedTag.label,
        selectedContactCount: contacts.length,
        unlinkedContactCount,
        alreadyUnlinkedContactCount: contacts.length - unlinkedContactCount,
        results,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  renameContactTag(input, activity = {}) {
    const previousInput = normalizedTags([input?.currentTag])?.[0];
    const renamedInput = normalizedTags([input?.newTag])?.[0];
    this.database.exec("START TRANSACTION");
    try {
      const previous = this.database.prepare("SELECT * FROM tags WHERE slug = ?").get(previousInput.slug);
      if (!previous) throw new OrganizerInputError("The contact tag to rename was not found.", 404);
      const contacts = this.database.prepare(`
        SELECT contact.contact_id, contact.created_at_utc, contact.updated_at_utc
        FROM contacts AS contact
        JOIN contacts_tags_join AS assignment
          ON assignment.record_type = 'contact'
          AND assignment.record_id = CAST(contact.contact_id AS TEXT)
        WHERE assignment.tag_id = ?
        ORDER BY contact.contact_id
      `).all(previous.tag_id);
      if (contacts.length === 0) throw new OrganizerInputError("The tag is not assigned to any contacts.", 404);

      const existingTarget = this.database.prepare("SELECT * FROM tags WHERE slug = ?").get(renamedInput.slug);
      const mergedWithExistingTag = Boolean(existingTarget && existingTarget.tag_id !== previous.tag_id);
      let targetId;
      if (previous.slug === renamedInput.slug) {
        this.database.prepare("UPDATE tags SET label = ?, is_active = 1 WHERE tag_id = ?")
          .run(renamedInput.label, previous.tag_id);
        targetId = previous.tag_id;
      } else {
        const target = this.#ensureContactTag(renamedInput);
        targetId = target.tag_id;
        this.database.prepare(`
          INSERT IGNORE INTO contacts_tags_join (tag_id, record_type, record_id)
          SELECT ?, record_type, record_id
          FROM contacts_tags_join
          WHERE tag_id = ? AND record_type = 'contact'
        `).run(targetId, previous.tag_id);
        this.database.prepare(
          "DELETE FROM contacts_tags_join WHERE tag_id = ? AND record_type = 'contact'",
        ).run(previous.tag_id);
        const remainingAssignments = Number(this.database.prepare(
          "SELECT COUNT(*) AS count FROM contacts_tags_join WHERE tag_id = ?",
        ).get(previous.tag_id).count);
        if (remainingAssignments === 0) {
          this.database.prepare("DELETE FROM tags WHERE tag_id = ?").run(previous.tag_id);
        }
      }

      const update = this.database.prepare("UPDATE contacts SET updated_at_utc = ? WHERE contact_id = ?");
      const candidateVersion = new Date().toISOString();
      for (const contact of contacts) {
        const version = contact.updated_at_utc ?? contact.created_at_utc;
        const nextVersion = candidateVersion > version
          ? candidateVersion
          : new Date(new Date(version).getTime() + 1).toISOString();
        update.run(nextVersion, contact.contact_id);
      }
      this.#activity({
        eventType: "contacts.tag_renamed",
        status: "complete",
        name: "Contact tag renamed",
        subjectType: "contact_tag",
        subjectId: targetId,
        contentText: `${previous.label} → ${renamedInput.label}`,
        payload: {
          previousTag: previous.label,
          tag: renamedInput.label,
          affectedContactCount: contacts.length,
          mergedWithExistingTag,
          contactIds: contacts.map(({ contact_id: id }) => Number(id)),
        },
        ...activity,
      });
      this.database.exec("COMMIT");
      return {
        previousTag: previous.label,
        tag: renamedInput.label,
        affectedContactCount: contacts.length,
        mergedWithExistingTag,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  #contactMergePlan(input) {
    const keepId = identifier(input?.keepContactId, "kept contact id");
    if (!Array.isArray(input?.mergeContactIds) || input.mergeContactIds.length === 0 || input.mergeContactIds.length > 20) {
      throw new OrganizerInputError("mergeContactIds must contain 1 through 20 contact ids.");
    }
    const mergeIds = input.mergeContactIds.map((value) => identifier(value, "merged contact id"));
    if (mergeIds.includes(keepId) || new Set(mergeIds).size !== mergeIds.length) {
      throw new OrganizerInputError("Merged contact ids must be unique and cannot include the kept contact.");
    }
    const allIds = [keepId, ...mergeIds];
    const records = allIds.map((id) => this.#contact(id));
    if (records.some((contact) => !contact)) throw new OrganizerInputError("A contact to merge was not found.", 404);
    if (records.some(({ status }) => status !== "active")) {
      throw new OrganizerInputError("Only active contacts can be merged.", 409);
    }
    for (const contact of records) {
      if (input?.versions?.[String(contact.id)] !== contact.version) {
        throw new OrganizerInputError("A contact changed while the merge was being reviewed. Refresh and try again.", 409);
      }
    }

    return { keepId, mergeIds, records };
  }

  #applyContactMerge({ keepId, mergeIds, records }, activity) {
    const kept = records[0];
    const firstValue = (field) => records.map((contact) => contact[field]).find((value) => value != null && value !== "") ?? null;
    const combinedMethods = [];
    const methodByKey = new Map();
    for (const [contactIndex, contact] of records.entries()) {
      for (const method of contact.methods) {
        const key = `${method.kind}\u0000${method.normalizedValue ?? normalizedContactMethod(method.kind, method.value)}`;
        const existing = methodByKey.get(key);
        if (existing) {
          if (!existing.label && method.label) existing.label = method.label;
          if (method.isPrimary) existing.isPrimary = true;
          if (method.canReceive) existing.canReceive = true;
          continue;
        }
        const combined = { ...method, id: contactIndex === 0 ? method.id : null };
        combinedMethods.push(combined);
        methodByKey.set(key, combined);
      }
    }
    const primaryKinds = new Set();
    for (const method of combinedMethods) {
      if (!method.isPrimary) continue;
      if (primaryKinds.has(method.kind)) method.isPrimary = false;
      else primaryKinds.add(method.kind);
    }
    const tagValues = normalizedTags(records.flatMap((contact) => contact.tags));
    const notes = [];
    if (kept.notes) notes.push(kept.notes);
    for (const contact of records.slice(1)) {
      if (contact.notes && !notes.includes(contact.notes)) notes.push(`From ${contact.displayName}:\n${contact.notes}`);
    }
    const candidate = new Date().toISOString();
    const latestVersion = records.map(({ version }) => version).sort().at(-1);
    const now = candidate > latestVersion
      ? candidate
      : new Date(new Date(latestVersion).getTime() + 1).toISOString();
    const mergedOn = now.slice(0, 10);

    const deactivate = this.database.prepare(`
      UPDATE contacts
      SET status = 'inactive', notes = ?, updated_at_utc = ?
      WHERE contact_id = ?
    `);
    for (const contact of records.slice(1)) {
      const mergeNote = `Merged into ${kept.displayName} (#${keepId}) on ${mergedOn}.`;
      deactivate.run(contact.notes ? `${mergeNote}\n\n${contact.notes}` : mergeNote, now, contact.id);
    }
    this.database.prepare(`
      UPDATE contacts
      SET contact_kind = ?, display_name = ?, given_name = ?, family_name = ?,
          organization_name = ?, is_self = ?, status = 'active', birth_date = ?,
          notes = ?, updated_at_utc = ?
      WHERE contact_id = ?
    `).run(
      kept.kind,
      kept.displayName,
      firstValue("givenName"),
      firstValue("familyName"),
      firstValue("organizationName"),
      records.some(({ isSelf }) => isSelf) ? 1 : 0,
      firstValue("birthDate"),
      notes.join("\n\n") || null,
      now,
      keepId,
    );
    this.#replaceContactMethods(keepId, contactMethods(combinedMethods, this.resolveTimeV3Handle));
    this.#replaceContactTags(keepId, tagValues);
    const result = this.#contact(keepId);
    this.#activity({
      eventType: "contacts.merged",
      status: "complete",
      name: "Contacts merged",
      subjectType: "contact",
      subjectId: keepId,
      contentText: `${records.slice(1).map(({ displayName }) => displayName).join(", ")} → ${result.displayName}`,
      payload: { keptContact: result, mergedContactIds: mergeIds },
      ...activity,
    });
    return { contact: result, mergedContactIds: mergeIds };
  }

  mergeContactBatch(inputs, activity = {}) {
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 500) {
      throw new OrganizerInputError("Contact merge batch must contain 1 through 500 merge groups.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const plans = inputs.map((input) => this.#contactMergePlan(input));
      const seenContactIds = new Set();
      for (const plan of plans) {
        for (const contactId of [plan.keepId, ...plan.mergeIds]) {
          if (seenContactIds.has(contactId)) {
            throw new OrganizerInputError("A contact cannot appear in more than one merge group.");
          }
          seenContactIds.add(contactId);
        }
      }
      const results = plans.map((plan) => this.#applyContactMerge(plan, activity));
      this.database.exec("COMMIT");
      return {
        results,
        mergedGroupCount: results.length,
        mergedContactCount: results.reduce((count, result) => count + result.mergedContactIds.length, 0),
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  mergeContacts(input, activity = {}) {
    const batch = this.mergeContactBatch([input], activity);
    return batch.results[0];
  }

  dedupeClearContacts({ maxGroups = 500, preferredSource = null } = {}, activity = {}) {
    const boundedMaxGroups = integer(maxGroups, "maxGroups", { fallback: 500, minimum: 1, maximum: 500 });
    const selectedPreferredSource = optionalText(preferredSource, "preferredSource", 200);
    const activeContactCount = Number(this.database.prepare(
      "SELECT COUNT(*) AS count FROM contacts WHERE status = 'active'",
    ).get().count);
    const contacts = this.listContacts({ scope: "active", limit: 10_000 });
    const contactsById = new Map(contacts.map((contact) => [contact.id, contact]));
    const groups = findExactContactDuplicateGroups(contacts);
    const eligible = [];
    const skippedByReason = new Map();
    for (const group of groups) {
      const candidates = group.contactIds.map((id) => contactsById.get(id));
      const classification = clearDuplicateGroup(candidates);
      if (!classification.eligible) {
        skippedByReason.set(classification.reason, (skippedByReason.get(classification.reason) ?? 0) + 1);
        continue;
      }
      const kept = selectDuplicateKeeper(candidates, selectedPreferredSource);
      eligible.push({
        keepContactId: kept.id,
        mergeContactIds: candidates.filter(({ id }) => id !== kept.id).map(({ id }) => id),
        versions: Object.fromEntries(candidates.map(({ id, version }) => [id, version])),
      });
    }
    const selected = eligible.slice(0, boundedMaxGroups);
    const batch = selected.length
      ? this.mergeContactBatch(selected, activity)
      : { results: [], mergedGroupCount: 0, mergedContactCount: 0 };
    return {
      ...batch,
      activeContactCount,
      scannedContactCount: contacts.length,
      scanTruncated: activeContactCount > contacts.length,
      candidateGroupCount: groups.length,
      eligibleGroupCount: eligible.length,
      eligibleGroupCountRemaining: Math.max(0, eligible.length - selected.length),
      ambiguousGroupCount: groups.length - eligible.length,
      skippedByReason: Object.fromEntries(skippedByReason),
    };
  }

  listCalendar({ from, to, strictBounds = false, includeBirthdays = true }) {
    const fromUtc = isoDateTime(from, "from", { required: true });
    const toUtc = isoDateTime(to, "to", { required: true });
    if (fromUtc >= toUtc) throw new OrganizerInputError("to must be later than from.");
    const rangeMs = new Date(toUtc).getTime() - new Date(fromUtc).getTime();
    if (rangeMs > 370 * 86_400_000) throw new OrganizerInputError("Calendar ranges are limited to 370 days.");
    if (strictBounds) {
      const counts = [
        this.database.prepare(`SELECT COUNT(*) AS count FROM calendar_events
          WHERE status IN ('tentative', 'confirmed') AND recurrence_rule IS NULL
          AND starts_at_utc < ? AND COALESCE(ends_at_utc, starts_at_utc) >= ?`).get(toUtc, fromUtc),
        this.database.prepare(`SELECT COUNT(*) AS count FROM calendar_events
          WHERE status IN ('tentative', 'confirmed') AND recurrence_rule IS NOT NULL AND starts_at_utc < ?`).get(toUtc),
      ];
      if (counts.some(row => Number(row.count) > 2000)) {
        throw new OrganizerInputError("Calendar source exceeds 2000 records; narrow the date range or review old active series.");
      }
    }
    const ordinary = this.database.prepare(`
      SELECT *
      FROM calendar_events
      WHERE status IN ('tentative', 'confirmed')
        AND recurrence_rule IS NULL
        AND starts_at_utc < ?
        AND COALESCE(ends_at_utc, starts_at_utc) >= ?
      ORDER BY starts_at_utc, calendar_event_id
      LIMIT 2000
    `).all(toUtc, fromUtc).map(publicCalendarEvent);

    const masters = this.database.prepare(`
      SELECT *
      FROM calendar_events
      WHERE status IN ('tentative', 'confirmed')
        AND recurrence_rule IS NOT NULL AND starts_at_utc < ?
      ORDER BY calendar_event_id
    `).all(toUtc).map(publicCalendarEvent);
    const exclusions = this.database.prepare(`
      SELECT calendar_event_id, excluded_starts_at_utc
      FROM calendar_event_exclusions
    `).all();
    const exclusionsByMaster = new Map();
    for (const exclusion of exclusions) {
      const values = exclusionsByMaster.get(exclusion.calendar_event_id) ?? new Set();
      const date = new Date(exclusion.excluded_starts_at_utc);
      if (Number.isFinite(date.getTime())) values.add(date.getTime());
      exclusionsByMaster.set(exclusion.calendar_event_id, values);
    }

    const exceptionRows = this.database.prepare(`
      SELECT *
      FROM calendar_events
      WHERE ical_uid IS NOT NULL
        AND ical_recurrence_id IS NOT NULL
    `).all().map(publicCalendarEvent);
    const exceptionsByUid = new Map();
    for (const exception of exceptionRows) {
      const values = exceptionsByUid.get(exception.icalUid) ?? [];
      values.push(exception);
      exceptionsByUid.set(exception.icalUid, values);
    }

    const recurring = [];
    for (const master of masters) {
      const duration = master.endsAtUtc
        ? Math.max(0, new Date(master.endsAtUtc).getTime() - new Date(master.startsAtUtc).getTime())
        : 0;
      const omitted = new Set(exclusionsByMaster.get(master.id) ?? []);
      for (const exception of exceptionsByUid.get(master.icalUid) ?? []) {
        const original = recurrenceIdentifierDate(exception.icalRecurrenceId, master);
        if (original) omitted.add(original.getTime());
      }
      try {
        for (const start of occurrenceDates(master, fromUtc, toUtc, strictBounds ? 2200 : null)) {
          const endMs = start.getTime() + duration;
          if (omitted.has(start.getTime())) continue;
          if (start.getTime() >= new Date(toUtc).getTime()) continue;
          if (endMs < new Date(fromUtc).getTime()) continue;
          recurring.push(recurringOccurrence(master, start, duration));
        }
      } catch (error) {
        if (strictBounds) throw error;
        const start = new Date(master.startsAtUtc);
        const end = master.endsAtUtc ? new Date(master.endsAtUtc) : start;
        if (start < new Date(toUtc) && end >= new Date(fromUtc)) ordinary.push(master);
      }
    }

    const contacts = includeBirthdays ? this.database.prepare(`
      SELECT contact_id, display_name, birth_date
      FROM contacts
      WHERE contact_kind = 'person'
        AND status = 'active'
        AND birth_date IS NOT NULL
    `).all() : [];
    const birthdays = [];
    const firstYear = new Date(fromUtc).getUTCFullYear() - 1;
    const lastYear = new Date(toUtc).getUTCFullYear() + 1;
    for (const contact of contacts) {
      for (let year = firstYear; year <= lastYear; year += 1) {
        const birthday = birthdayOccurrence(contact, year, fromUtc, toUtc);
        if (birthday) birthdays.push(birthday);
      }
    }

    if (strictBounds && ordinary.length + recurring.length > 2000) {
      throw new OrganizerInputError("Calendar exceeded 2000 occurrences; narrow the date range.");
    }
    return attachCalendarEventContacts(this.database, [...ordinary, ...recurring, ...birthdays]
      .sort((left, right) => left.startsAtUtc.localeCompare(right.startsAtUtc) || String(left.id).localeCompare(String(right.id)))
      .slice(0, 2000));
  }

  listCalendarMilestones({ at = new Date().toISOString() } = {}) {
    const atUtc = isoDateTime(at, "at", { required: true });
    const atMs = Date.parse(atUtc);
    const rows = this.database.prepare(`
      SELECT * FROM calendar_events
      WHERE status IN ('tentative', 'confirmed')
        AND milestone_mode IS NOT NULL
        AND milestone_anchor IS NOT NULL
      ORDER BY calendar_event_id
      LIMIT 500
    `).all().map(publicCalendarEvent);
    const masterUids = new Set(rows.filter((event) => event.recurrenceRule && event.icalUid).map((event) => event.icalUid));
    const exceptionsByUid = new Map();
    if (masterUids.size) {
      const exceptions = this.database.prepare(`
        SELECT * FROM calendar_events
        WHERE status IN ('tentative', 'confirmed')
          AND ical_uid IS NOT NULL AND ical_recurrence_id IS NOT NULL
        LIMIT 2000
      `).all().map(publicCalendarEvent);
      for (const exception of exceptions) {
        if (!masterUids.has(exception.icalUid)) continue;
        const values = exceptionsByUid.get(exception.icalUid) ?? [];
        values.push(exception);
        exceptionsByUid.set(exception.icalUid, values);
      }
    }
    const exclusions = this.database.prepare(`
      SELECT calendar_event_id, excluded_starts_at_utc FROM calendar_event_exclusions
    `).all();
    const omittedByMaster = new Map();
    for (const exclusion of exclusions) {
      const omitted = omittedByMaster.get(Number(exclusion.calendar_event_id)) ?? new Set();
      omitted.add(Date.parse(exclusion.excluded_starts_at_utc));
      omittedByMaster.set(Number(exclusion.calendar_event_id), omitted);
    }
    const selected = [];
    for (const event of rows) {
      if (event.icalRecurrenceId && masterUids.has(event.icalUid)) continue;
      const duration = event.endsAtUtc ? Math.max(0, Date.parse(event.endsAtUtc) - Date.parse(event.startsAtUtc)) : 0;
      let candidates = [event];
      if (event.recurrenceRule) {
        const omitted = omittedByMaster.get(Number(event.id)) ?? new Set();
        const starts = [];
        let before = atUtc;
        let after = new Date(atMs - 1).toISOString();
        for (let attempts = 0; attempts < 200 && starts.length < 2; attempts += 1) {
          const previous = previousOccurrence(event, before);
          if (!previous) break;
          before = new Date(previous.getTime() - 1).toISOString();
          if (!omitted.has(previous.getTime())) starts.push(previous);
        }
        for (let attempts = 0; attempts < 200 && starts.length < 4; attempts += 1) {
          const next = nextOccurrence(event, after);
          if (!next) break;
          after = next.toISOString();
          if (!omitted.has(next.getTime())) starts.push(next);
        }
        candidates = [
          ...starts.map((start) => recurringOccurrence(event, start, duration)),
          ...(exceptionsByUid.get(event.icalUid) ?? []).map((exception) => ({
            ...exception,
            milestoneMode: event.milestoneMode,
            milestoneAnchor: event.milestoneAnchor,
          })),
        ];
      }
      const withAnchors = candidates.map((candidate) => {
        const effectiveAnchorUtc = event.milestoneAnchor === "end" ? candidate.endsAtUtc : candidate.startsAtUtc;
        return { candidate, effectiveAnchorUtc, anchorMs: Date.parse(effectiveAnchorUtc || "") };
      }).filter(({ anchorMs }) => Number.isFinite(anchorMs));
      const future = withAnchors.filter(({ anchorMs }) => anchorMs >= atMs).sort((left, right) => left.anchorMs - right.anchorMs);
      const past = withAnchors.filter(({ anchorMs }) => anchorMs < atMs).sort((left, right) => right.anchorMs - left.anchorMs);
      const chosen = event.milestoneMode === "countup" ? (past[0] ?? future[0]) : (future[0] ?? past[0]);
      if (chosen) selected.push({ ...chosen.candidate, effectiveAnchorUtc: chosen.effectiveAnchorUtc });
    }
    return selected.sort((left, right) => {
      const leftTime = Date.parse(left.effectiveAnchorUtc);
      const rightTime = Date.parse(right.effectiveAnchorUtc);
      const leftFuture = leftTime >= atMs ? 0 : 1;
      const rightFuture = rightTime >= atMs ? 0 : 1;
      return leftFuture - rightFuture || (leftFuture === 0 ? leftTime - rightTime : rightTime - leftTime);
    });
  }

  searchCalendar({ query, includeArchived = false, limit = 100 } = {}) {
    const result = searchCalendarEventRows(this.database, { query, includeArchived, limit });
    return {
      query: result.query,
      includeArchived: result.includeArchived,
      events: attachCalendarEventContacts(this.database, result.rows.map(publicCalendarEvent)),
    };
  }

  listTodos({ scope = "active", limit = 500, query = null } = {}) {
    const boundedLimit = integer(limit, "limit", { fallback: 500, minimum: 1, maximum: 10_000 });
    if (!new Set(["active", "all", "completed"]).has(scope)) {
      throw new OrganizerInputError("scope must be active, completed, or all.");
    }
    const conditions = scope === "active"
      ? ["task.status IN ('todo', 'ai_suggested')"]
      : scope === "completed"
        ? ["task.status = 'complete'"]
        : [];
    const values = [];
    appendTermSearch(conditions, values, searchPatterns(query), [
      "task.text", "task.status", "CAST(task.sequence AS CHAR)",
      "todo_group.name", "related_contact.display_name",
    ]);
    return this.database.prepare(`
      SELECT task.*, todo_group.name AS group_name,
             todo_group.archived_at_utc AS group_archived_at_utc,
             related_contact.display_name AS related_contact_name,
             related_contact.status AS related_contact_status
      FROM todo_personal AS task
      JOIN todo_groups AS todo_group USING (todo_group_id)
      LEFT JOIN contacts AS related_contact ON related_contact.contact_id = task.related_contact_id
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      ORDER BY
        todo_group.sort_position,
        todo_group.todo_group_id,
        task.sort_position,
        task.personal_task_id
      LIMIT ?
    `).all(...values, boundedLimit).map(publicTodo);
  }

  listTodoGroups({ includeArchived = false } = {}) {
    return this.database.prepare(`
      SELECT *
      FROM todo_groups
      ${includeArchived ? "" : "WHERE archived_at_utc IS NULL"}
      ORDER BY sort_position, todo_group_id
    `).all().map(publicTodoGroup);
  }

  listDailyPaperTodoGroups() {
    const rows = this.database.prepare(`
      SELECT task.*, todo_group.name AS group_name,
             todo_group.sort_position AS group_sort_position,
             related_contact.display_name AS related_contact_name,
             related_contact.status AS related_contact_status
      FROM todo_personal AS task
      JOIN todo_groups AS todo_group USING (todo_group_id)
      LEFT JOIN contacts AS related_contact ON related_contact.contact_id = task.related_contact_id
      WHERE task.daily_paper_pinned = 1
        AND task.status IN ('todo', 'ai_suggested')
        AND todo_group.archived_at_utc IS NULL
      ORDER BY todo_group.sort_position, todo_group.todo_group_id,
               task.sort_position, task.personal_task_id
    `).all();
    const groups = new Map();
    for (const row of rows) {
      const id = Number(row.todo_group_id);
      if (!groups.has(id)) {
        groups.set(id, {
          id, name: row.group_name, sortPosition: Number(row.group_sort_position), todos: [],
        });
      }
      groups.get(id).todos.push(publicTodo(row));
    }
    return [...groups.values()];
  }

  getCalendarRoutine(idValue) {
    const id = identifier(idValue, "calendar routine id");
    return publicRoutine(this.database.prepare(`
      ${routineContextSelect}
      WHERE routine.calendar_routine_id = ?
    `).get(id));
  }

  listCalendarRoutines({ includeDisabled = false } = {}) {
    return this.database.prepare(`
      ${routineContextSelect}
      ${includeDisabled ? "" : "WHERE routine.disabled_at_utc IS NULL"}
      ORDER BY routine.calendar_routine_id
    `).all().map(publicRoutine);
  }

  createCalendarRoutine(input, context = {}) {
    const routine = {
      title: requiredText(input?.title, "title", 500),
      description: optionalText(input?.description, "description", 10_000),
      location: optionalText(input?.location, "location", 1000),
      startsAtUtc: isoDateTime(input?.startsAtUtc, "startsAtUtc", { required: true }),
      endsAtUtc: isoDateTime(input?.endsAtUtc, "endsAtUtc"),
      timeZone: timeZone(input?.timeZone) ?? defaultCalendarTimeZone,
      isAllDay: Boolean(booleanInteger(input?.isAllDay)),
      recurrenceRule: optionalText(input?.recurrenceRule, "recurrenceRule", 2000),
    };
    if (!routine.recurrenceRule) throw new OrganizerInputError("A calendar routine requires a recurrence rule.");
    if (routine.endsAtUtc && routine.endsAtUtc < routine.startsAtUtc) {
      throw new OrganizerInputError("endsAtUtc cannot be earlier than startsAtUtc.");
    }
    try {
      previewRoutineOccurrenceStarts(routine);
    } catch {
      throw new OrganizerInputError("recurrenceRule must be a valid RRULE.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const inserted = this.database.prepare(`
        INSERT INTO calendar_routines (
          title, description, location_text, first_starts_at_utc, first_ends_at_utc,
          time_zone, is_all_day, recurrence_rule
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        routine.title, routine.description, routine.location, routine.startsAtUtc,
        routine.endsAtUtc, routine.timeZone, routine.isAllDay ? 1 : 0,
        routine.recurrenceRule,
      );
      const id = Number(inserted.lastInsertRowid);
      const sourceEventId = this.#activity({
        eventType: "calendar.routine.created", status: "complete",
        name: "Calendar routine created", subjectType: "calendar_routine", subjectId: id,
        contentText: routine.title, payload: { calendarRoutineId: id },
        actorType: context.actorType ?? "tool", actorName: context.actorName ?? "calendar_routine_add",
        source: context.source ?? "agent-slayer", channel: context.channel ?? "model_tool",
        turnId: context.requestId ?? null, operationId: context.callId ?? null,
      });
      this.database.prepare("UPDATE calendar_routines SET source_event_id = ? WHERE calendar_routine_id = ?")
        .run(sourceEventId, id);
      this.database.exec("COMMIT");
      return { routine: this.getCalendarRoutine(id), nextOccurrences: previewRoutineOccurrenceStarts(routine) };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  updateCalendarRoutine(idValue, input, context = {}) {
    const id = identifier(idValue, "calendar routine id");
    const before = this.getCalendarRoutine(id);
    if (!before) throw new OrganizerInputError("Calendar routine not found.", 404);
    if (input?.version !== before.version) {
      throw new OrganizerInputError("This calendar routine changed after you opened it. Refresh and try again.", 409);
    }
    const after = {
      ...before,
      title: input.title === undefined ? before.title : requiredText(input.title, "title", 500),
      description: input.description === undefined ? before.description : optionalText(input.description, "description", 10_000),
      location: input.location === undefined ? before.location : optionalText(input.location, "location", 1000),
      startsAtUtc: input.startsAtUtc === undefined ? before.startsAtUtc : isoDateTime(input.startsAtUtc, "startsAtUtc", { required: true }),
      endsAtUtc: input.endsAtUtc === undefined ? before.endsAtUtc : isoDateTime(input.endsAtUtc, "endsAtUtc"),
      timeZone: input.timeZone === undefined ? before.timeZone : (timeZone(input.timeZone) ?? defaultCalendarTimeZone),
      isAllDay: input.isAllDay === undefined ? before.isAllDay : Boolean(booleanInteger(input.isAllDay)),
      recurrenceRule: input.recurrenceRule === undefined ? before.recurrenceRule : optionalText(input.recurrenceRule, "recurrenceRule", 2000),
      disabledAtUtc: input.disabled === undefined ? before.disabledAtUtc : (input.disabled ? new Date().toISOString() : null),
    };
    if (!after.recurrenceRule) throw new OrganizerInputError("A calendar routine requires a recurrence rule.");
    if (after.endsAtUtc && after.endsAtUtc < after.startsAtUtc) {
      throw new OrganizerInputError("endsAtUtc cannot be earlier than startsAtUtc.");
    }
    try { previewRoutineOccurrenceStarts(after); } catch {
      throw new OrganizerInputError("recurrenceRule must be a valid RRULE.");
    }
    const fields = ["title", "description", "location", "startsAtUtc", "endsAtUtc", "timeZone", "isAllDay", "recurrenceRule", "disabledAtUtc"];
    const changes = changedFields(before, after, fields);
    if (Object.keys(changes).length === 0) return before;
    const updatedAt = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const result = this.database.prepare(`
        UPDATE calendar_routines
        SET title = ?, description = ?, location_text = ?, first_starts_at_utc = ?,
            first_ends_at_utc = ?, time_zone = ?, is_all_day = ?, recurrence_rule = ?,
            disabled_at_utc = ?, updated_at_utc = ?
        WHERE calendar_routine_id = ? AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(after.title, after.description, after.location, after.startsAtUtc, after.endsAtUtc,
        after.timeZone, after.isAllDay ? 1 : 0, after.recurrenceRule, after.disabledAtUtc,
        updatedAt, id, before.version);
      if (result.changes !== 1) throw new OrganizerInputError("This calendar routine changed while you were saving it. Refresh and try again.", 409);
      this.#activity({ eventType: "calendar.routine.updated", status: "complete",
        name: "Calendar routine updated", subjectType: "calendar_routine", subjectId: id,
        contentText: after.title, payload: { changes },
        actorType: context.actorType ?? "user", actorName: context.actorName ?? "Nate",
        source: context.source ?? "tailnet_web", channel: context.channel ?? "tailnet_web",
        turnId: context.requestId ?? null, operationId: context.callId ?? null });
      this.database.exec("COMMIT");
      return this.getCalendarRoutine(id);
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  previewCalendarRoutines({ from, to } = {}) {
    const fromUtc = isoDateTime(from, "from");
    const toUtc = isoDateTime(to, "to");
    if (!fromUtc || !toUtc || fromUtc >= toUtc) {
      throw new OrganizerInputError("Routine preview requires a valid from/to range.");
    }
    const rangeStartMilliseconds = new Date(fromUtc).getTime();
    const rangeEndMilliseconds = new Date(toUtc).getTime();
    const routines = this.listCalendarRoutines();
    const occurrences = [];
    for (const routine of routines) {
      const durationMilliseconds = routine.endsAtUtc
        ? Math.max(0, new Date(routine.endsAtUtc) - new Date(routine.startsAtUtc))
        : 0;
      let dates = [];
      try {
        dates = hypotheticalOccurrenceDates({
          startsAtUtc: routine.startsAtUtc,
          timeZone: routine.timeZone,
          recurrenceRule: routine.recurrenceRule,
        }, fromUtc, toUtc, durationMilliseconds);
      } catch {
        continue;
      }
      for (const scheduled of dates) {
        const scheduledMilliseconds = scheduled.getTime();
        const endsAtMilliseconds = scheduledMilliseconds + durationMilliseconds;
        if (scheduledMilliseconds >= rangeEndMilliseconds
          || (durationMilliseconds > 0
            ? endsAtMilliseconds <= rangeStartMilliseconds
            : scheduledMilliseconds < rangeStartMilliseconds)) continue;
        occurrences.push({
          routineId: routine.id,
          title: routine.title,
          startsAtUtc: scheduled.toISOString(),
          endsAtUtc: durationMilliseconds ? new Date(endsAtMilliseconds).toISOString() : null,
          isAllDay: routine.isAllDay,
          recurrenceRule: routine.recurrenceRule,
          timeZone: routine.timeZone,
        });
      }
    }
    occurrences.sort((left, right) => left.startsAtUtc.localeCompare(right.startsAtUtc)
      || left.routineId - right.routineId);
    return { routines, occurrences };
  }

  generateCalendarRoutines({ from, to } = {}, context = {}) {
    const fromUtc = isoDateTime(from, "from");
    const toUtc = isoDateTime(to, "to");
    const rangeMilliseconds = fromUtc && toUtc
      ? new Date(toUtc).getTime() - new Date(fromUtc).getTime()
      : 0;
    if (!fromUtc || !toUtc || rangeMilliseconds <= 0 || rangeMilliseconds > dayMilliseconds * 62) {
      throw new OrganizerInputError("Calendar routine generation requires a positive range of at most 62 days.");
    }
    const routines = this.database.prepare(`
      SELECT routine.* FROM calendar_routines AS routine
      WHERE routine.disabled_at_utc IS NULL
      ORDER BY routine.calendar_routine_id
    `).all();
    const createdIds = [];
    let existingCount = 0;
    this.database.exec("START TRANSACTION");
    try {
      for (const routine of routines) {
        let occurrences;
        try {
          occurrences = occurrenceDates({
            startsAtUtc: routine.first_starts_at_utc,
            timeZone: routine.time_zone,
            recurrenceRule: routine.recurrence_rule,
          }, fromUtc, toUtc);
        } catch {
          continue;
        }
        const duration = routine.first_ends_at_utc
          ? Math.max(0, new Date(routine.first_ends_at_utc) - new Date(routine.first_starts_at_utc))
          : null;
        for (const scheduled of occurrences) {
          if (scheduled < new Date(fromUtc) || scheduled >= new Date(toUtc)) continue;
          const occurrenceKey = scheduled.toISOString();
          if (this.database.prepare(`
            SELECT 1 FROM calendar_events
            WHERE calendar_routine_id = ? AND routine_occurrence_key = ?
          `).get(routine.calendar_routine_id, occurrenceKey)) {
            existingCount += 1;
            continue;
          }
          const inserted = this.database.prepare(`
            INSERT INTO calendar_events (
              calendar_routine_id, routine_occurrence_key, title, description, location_text,
              starts_at_utc, ends_at_utc, time_zone, is_all_day, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')
          `).run(
            routine.calendar_routine_id, occurrenceKey, routine.title, routine.description,
            routine.location_text, occurrenceKey,
            duration == null ? null : new Date(scheduled.getTime() + duration).toISOString(),
            routine.time_zone, routine.is_all_day,
          );
          createdIds.push(Number(inserted.lastInsertRowid));
        }
      }
      if (createdIds.length > 0) {
        const sourceEventId = this.#activity({
          eventType: "calendar.routine.generated",
          status: "complete",
          name: "Calendar routine events generated",
          subjectType: "calendar_event_batch",
          subjectId: `${fromUtc}/${toUtc}`,
          contentText: `Generated ${createdIds.length} routine ${createdIds.length === 1 ? "event" : "events"}`,
          payload: { from: fromUtc, to: toUtc, createdCalendarEventIds: createdIds },
          actorType: context.actorType ?? "user", actorName: context.actorName ?? "Nate",
          source: context.source ?? "tailnet_web", channel: context.channel ?? "tailnet_web",
          turnId: context.requestId ?? null, operationId: context.callId ?? null,
        });
        const linkReceipt = this.database.prepare(`
          UPDATE calendar_events SET source_event_id = ? WHERE calendar_event_id = ?
        `);
        for (const id of createdIds) linkReceipt.run(sourceEventId, id);
      }
      this.database.exec("COMMIT");
      return {
        createdCount: createdIds.length,
        existingCount,
        events: createdIds.map((id) => this.getCalendar(id)),
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  createTodoGroup(input) {
    const name = requiredText(input?.name, "name", 10_000);
    const now = new Date().toISOString();
    try {
      const result = this.database.prepare(`
        INSERT INTO todo_groups (name, sort_position, created_at_utc)
        SELECT ?, COALESCE(MAX(sort_position), 0) + 10, ?
        FROM todo_groups
      `).run(name, now);
      return publicTodoGroup(this.database.prepare(
        "SELECT * FROM todo_groups WHERE todo_group_id = ?",
      ).get(Number(result.lastInsertRowid)));
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("A to-do group with that name already exists.", 409);
      }
      throw error;
    }
  }

  renameTodoGroup(idValue, input) {
    const id = identifier(idValue, "to-do group id");
    this.database.exec("START TRANSACTION");
    try {
      const result = renameTodoGroup(this.database, { groupId: id, newName: input?.name });
      this.#activity({
        eventType: "personal_todo_group.renamed",
        status: "complete",
        name: "Personal to-do group renamed",
        subjectType: "todo_group",
        subjectId: id,
        contentText: `${result.group.previousName} → ${result.group.name}`,
        payload: result,
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  archiveTodoGroup(idValue) {
    const id = identifier(idValue, "to-do group id");
    this.database.exec("START TRANSACTION");
    try {
      const result = archiveEmptyTodoGroup(this.database, { groupId: id });
      this.#activity({
        eventType: "personal_todo_group.archived",
        status: "complete",
        name: "Personal to-do group archived",
        subjectType: "todo_group",
        subjectId: id,
        contentText: result.group.name,
        payload: result,
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  setTodoGroupSequenceMode(idValue, input) {
    const id = identifier(idValue, "to-do group id");
    this.database.exec("START TRANSACTION");
    try {
      const result = setTodoGroupSequenceMode(this.database, {
        groupId: id,
        usesSequence: input?.usesSequence,
      });
      this.#activity({
        eventType: "personal_todo_group.sequence_mode_set",
        status: "complete",
        name: "Personal to-do group sequence mode set",
        subjectType: "todo_group",
        subjectId: id,
        contentText: `${result.group.name}: ${result.group.usesSequence ? "automatic sequence on" : "automatic sequence off"}`,
        payload: result,
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  reorderTodoGroups(input) {
    if (!Array.isArray(input?.orderedGroupIds) || input.orderedGroupIds.length === 0) {
      throw new OrganizerInputError("orderedGroupIds must contain at least one to-do group id.");
    }
    const orderedGroupIds = input.orderedGroupIds.map((value) => identifier(value, "to-do group id"));
    if (new Set(orderedGroupIds).size !== orderedGroupIds.length) {
      throw new OrganizerInputError("orderedGroupIds cannot contain duplicates.");
    }

    this.database.exec("START TRANSACTION");
    try {
      const rows = this.database.prepare(`
        SELECT todo_group_id
        FROM todo_groups
        WHERE archived_at_utc IS NULL
        ORDER BY sort_position, todo_group_id
      `).all();
      if (rows.length === 0) throw new OrganizerInputError("There are no active to-do groups.", 404);
      const activeGroupIds = new Set(rows.map((row) => Number(row.todo_group_id)));
      if (orderedGroupIds.some((id) => !activeGroupIds.has(id))) {
        throw new OrganizerInputError("Every reordered group must be active.", 409);
      }

      const reorderedSet = new Set(orderedGroupIds);
      let reorderedIndex = 0;
      const completeOrder = rows.map((row) => {
        const id = Number(row.todo_group_id);
        return reorderedSet.has(id) ? orderedGroupIds[reorderedIndex++] : id;
      });
      const updatedAt = new Date().toISOString();
      const update = this.database.prepare(`
        UPDATE todo_groups
        SET sort_position = ?, updated_at_utc = ?
        WHERE todo_group_id = ? AND archived_at_utc IS NULL
      `);
      completeOrder.forEach((id, index) => update.run((index + 1) * 10, updatedAt, id));
      this.#activity({
        eventType: "personal_todo_group.reordered",
        status: "complete",
        name: "Personal to-do groups reordered",
        subjectType: "todo_group_order",
        subjectId: "active",
        contentText: `Reordered ${completeOrder.length} groups`,
        payload: { orderedGroupIds: completeOrder },
      });
      this.database.exec("COMMIT");
      return this.listTodoGroups();
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  listContentGroups({ includeArchived = false } = {}) {
    return this.database.prepare(`
      SELECT content_group.*
      FROM content_groups AS content_group
      ${includeArchived ? "" : "WHERE content_group.archived_at_utc IS NULL"}
      ORDER BY content_group.sort_position, content_group.content_group_id
    `).all().map(publicContentGroup);
  }

  createContentGroup(input) {
    const name = requiredText(input?.name, "name", 200);
    const usesSequence = input?.usesSequence ?? false;
    if (typeof usesSequence !== "boolean") {
      throw new OrganizerInputError("usesSequence must be true or false.");
    }
    const now = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const result = this.database.prepare(`
        INSERT INTO content_groups (name, sort_position, uses_sequence, created_at_utc)
        SELECT ?, COALESCE(MAX(sort_position), 0) + 10, ?, ? FROM content_groups
      `).run(name, usesSequence ? 1 : 0, now);
      const group = publicContentGroup(this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ?",
      ).get(Number(result.lastInsertRowid)));
      this.#activity({
        eventType: "content_group.created", status: "complete", name: "Content group created",
        subjectType: "content_group", subjectId: group.id, contentText: group.name, payload: { group },
      });
      this.database.exec("COMMIT");
      return group;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_groups.name")) {
        throw new OrganizerInputError("A content group with that name already exists.", 409);
      }
      throw error;
    }
  }

  setContentGroupSequenceMode(idValue, input, context = {}) {
    const id = identifier(idValue, "content group id");
    if (typeof input?.usesSequence !== "boolean") {
      throw new OrganizerInputError("usesSequence must be true or false.");
    }
    const usesSequence = input.usesSequence;
    this.database.exec("START TRANSACTION");
    try {
      const row = this.database.prepare(`
        SELECT * FROM content_groups
        WHERE content_group_id = ? AND archived_at_utc IS NULL
        FOR UPDATE
      `).get(id);
      if (!row) throw new OrganizerInputError("Content group not found.", 404);
      const updatedAtUtc = new Date().toISOString();
      let assignedItemCount = 0;
      if (usesSequence) {
        const nextSequence = Number(this.database.prepare(`
          SELECT COALESCE(MAX(sequence), 0) + 1 AS value
          FROM content_items WHERE content_group_id = ?
        `).get(id).value);
        const unnumbered = this.database.prepare(`
          SELECT content_id FROM content_items
          WHERE content_group_id = ? AND sequence IS NULL
          ORDER BY content_id
        `).all(id);
        const assign = this.database.prepare(`
          UPDATE content_items SET sequence = ?, updated_at_utc = ?
          WHERE content_id = ? AND sequence IS NULL
        `);
        unnumbered.forEach((content, index) => {
          assignedItemCount += assign.run(
            nextSequence + index, updatedAtUtc, content.content_id,
          ).changes;
        });
      }
      this.database.prepare(`
        UPDATE content_groups SET uses_sequence = ?, updated_at_utc = ?
        WHERE content_group_id = ? AND archived_at_utc IS NULL
      `).run(usesSequence ? 1 : 0, updatedAtUtc, id);
      const group = publicContentGroup(this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ?",
      ).get(id));
      const result = {
        changed: Boolean(row.uses_sequence) !== usesSequence,
        assignedItemCount,
        group,
      };
      this.#activity({
        eventType: "content_group.sequence_mode_set", status: "complete",
        name: "Content group sequence mode set",
        subjectType: "content_group", subjectId: id,
        contentText: `${group.name}: ${usesSequence ? "automatic sequence on" : "automatic sequence off"}`,
        payload: result,
        actorType: context.actorType ?? "user",
        actorName: context.actorName ?? "Nate",
        source: context.source ?? "tailnet_web",
        channel: context.channel ?? "tailnet_web",
        turnId: context.requestId ?? null,
        operationId: context.callId ?? null,
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  renameContentGroup(idValue, input, context = {}) {
    const id = identifier(idValue, "content group id");
    const name = requiredText(input?.name, "name", 200);
    const now = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const before = this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL",
      ).get(id);
      if (!before) throw new OrganizerInputError("Content group not found.", 404);
      if (id === 1) throw new OrganizerInputError("General is the permanent catchall and cannot be renamed.", 409);
      this.database.prepare(
        "UPDATE content_groups SET name = ?, updated_at_utc = ? WHERE content_group_id = ?",
      ).run(name, now, id);
      const group = publicContentGroup(this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ?",
      ).get(id));
      const result = { group: { ...group, previousName: before.name } };
      this.#activity({
        eventType: "content_group.renamed", status: "complete", name: "Content group renamed",
        subjectType: "content_group", subjectId: id, contentText: `${before.name} → ${group.name}`, payload: result,
        actorType: context.actorType ?? "user",
        actorName: context.actorName ?? "Nate",
        source: context.source ?? "tailnet_web",
        channel: context.channel ?? "tailnet_web",
        turnId: context.requestId ?? null,
        operationId: context.callId ?? null,
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_groups.name")) {
        throw new OrganizerInputError("A content group with that name already exists.", 409);
      }
      throw error;
    }
  }

  archiveContentGroup(idValue, context = {}) {
    const id = identifier(idValue, "content group id");
    const now = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const group = this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL",
      ).get(id);
      if (!group) throw new OrganizerInputError("Content group not found.", 404);
      if (id === 1) throw new OrganizerInputError("General is the permanent catchall and cannot be archived.", 409);
      const count = Number(this.database.prepare(
        "SELECT COUNT(*) AS count FROM content_items WHERE content_group_id = ?",
      ).get(id).count);
      if (count > 0) throw new OrganizerInputError("Move or delete every content item before archiving this group.", 409);
      this.database.prepare(`
        UPDATE content_groups SET archived_at_utc = ?, updated_at_utc = ? WHERE content_group_id = ?
      `).run(now, now, id);
      const archived = publicContentGroup(this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ?",
      ).get(id));
      this.#activity({
        eventType: "content_group.archived", status: "complete", name: "Content group archived",
        subjectType: "content_group", subjectId: id, contentText: archived.name, payload: { group: archived },
        actorType: context.actorType ?? "user",
        actorName: context.actorName ?? "Nate",
        source: context.source ?? "tailnet_web",
        channel: context.channel ?? "tailnet_web",
        turnId: context.requestId ?? null,
        operationId: context.callId ?? null,
      });
      this.database.exec("COMMIT");
      return { group: archived };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  reorderContentGroups(input) {
    if (!Array.isArray(input?.orderedGroupIds) || input.orderedGroupIds.length === 0) {
      throw new OrganizerInputError("orderedGroupIds must contain at least one content group id.");
    }
    const orderedGroupIds = input.orderedGroupIds.map((value) => identifier(value, "content group id"));
    if (new Set(orderedGroupIds).size !== orderedGroupIds.length) {
      throw new OrganizerInputError("orderedGroupIds cannot contain duplicates.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const rows = this.database.prepare(`
        SELECT content_group_id FROM content_groups
        WHERE archived_at_utc IS NULL ORDER BY sort_position, content_group_id
      `).all();
      const activeIds = new Set(rows.map(({ content_group_id: id }) => Number(id)));
      if (orderedGroupIds.some((id) => !activeIds.has(id))) {
        throw new OrganizerInputError("Every reordered content group must be active.", 409);
      }
      const requested = new Set(orderedGroupIds);
      let requestedIndex = 0;
      const completeOrder = rows.map(({ content_group_id: idValue }) => {
        const id = Number(idValue);
        return requested.has(id) ? orderedGroupIds[requestedIndex++] : id;
      });
      const now = new Date().toISOString();
      const update = this.database.prepare(`
        UPDATE content_groups SET sort_position = ?, updated_at_utc = ?
        WHERE content_group_id = ? AND archived_at_utc IS NULL
      `);
      completeOrder.forEach((id, index) => update.run((index + 1) * 10, now, id));
      this.#activity({
        eventType: "content_group.reordered", status: "complete", name: "Content groups reordered",
        subjectType: "content_group_order", subjectId: "active",
        contentText: `Reordered ${completeOrder.length} content groups`, payload: { orderedGroupIds: completeOrder },
      });
      this.database.exec("COMMIT");
      return this.listContentGroups();
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  #contentTagNames(lock = false) {
    const rows = this.database.prepare(`SELECT slug, label FROM content_tags ORDER BY slug ${lock ? "FOR UPDATE" : ""}`).all();
    return contentTagNames(rows);
  }

  listContentTags(labels, tagIds) {
    const names = labels?.length ? this.#contentTagNames() : null;
    const values = [];
    const conditions = [];
    const slugs = new Set();
    const ids = new Set(tagIds ?? []);
    for (const label of labels ?? []) {
      const reference = libraryTagReference(label);
      const id = libraryTagMentionId(reference);
      if (id != null) ids.add(id);
      else {
        const exactSlug = reference.startsWith("@") ? reference.slice(1) : null;
        const slug = names.get(exactSlug ?? tagSlug(reference))?.slug;
        if (slug && (exactSlug == null || (slug === exactSlug && !/^\d+$/u.test(exactSlug)))) slugs.add(slug);
      }
    }
    for (const [field, matches] of [["slug", slugs], ["tag_id", ids]]) {
      if (!matches.size) continue;
      conditions.push(`${field} IN (${Array(matches.size).fill("?").join(", ")})`);
      values.push(...matches);
    }
    if (!conditions.length && (labels || tagIds)) return [];
    const filter = conditions.length ? `WHERE ${conditions.join(" OR ")}` : "";
    return this.database.prepare(`SELECT tag_id, slug, label, description FROM content_tags ${filter} ORDER BY slug`)
      .all(...values).map(publicLibraryTag);
  }

  createContentTag(input) {
    return this.saveContentTags([{ label: input?.label, description: input?.description ?? null }])[0];
  }

  updateContentTag(slug, input) {
    const { label, previousLabel, description, previousDescription } = input ?? {};
    return this.saveContentTags([{ slug, label, previousLabel, description, previousDescription, replace: true }])[0];
  }

  saveContentTags(entries) {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 50) {
      throw new OrganizerInputError("Provide between 1 and 50 Library tags.");
    }
    const edits = entries.map((entry) => {
      const updating = Object.hasOwn(entry, "slug");
      const label = updating && entry.label === undefined ? undefined : requiredText(entry.label, "Tag name", 100);
      const name = label === undefined ? undefined : tagSlug(label);
      const slug = updating ? entry.slug : name;
      if (typeof slug !== "string" || !slug || [...slug].length > 255 || tagSlug(slug) !== slug || name === "") {
        throw new OrganizerInputError("Choose a valid Library tag name.");
      }
      const editsDescription = entry.description !== undefined;
      if (updating && label === undefined && !editsDescription) {
        throw new OrganizerInputError("Provide a tag name or description to update.");
      }
      if (updating && label !== undefined && typeof entry.previousLabel !== "string") {
        throw new OrganizerInputError("Provide the current tag name when renaming.");
      }
      const previousDescription = updating && editsDescription
        ? compactLibraryTagBrief(normalizeLibraryTagBrief(entry.previousDescription)) : undefined;
      const description = editsDescription ? normalizeLibraryTagBrief(entry.description) : undefined;
      return { updating, slug, label, name, previousLabel: entry.previousLabel, previousDescription, description, replace: entry.replace === true };
    });
    if (new Set(edits.map(({ slug }) => slug)).size !== edits.length) {
      throw new OrganizerInputError("Each Library tag can appear only once in a batch.");
    }
    const database = this.database;
    database.exec("START TRANSACTION");
    try {
      const names = edits.some(({ label }) => label !== undefined) ? this.#contentTagNames(true) : null;
      const lock = database.prepare("SELECT tag_id, slug, label, description FROM content_tags WHERE slug = ? FOR UPDATE");
      const insert = database.prepare("INSERT INTO content_tags (slug, label, description) VALUES (?, ?, ?)");
      const update = database.prepare("UPDATE content_tags SET label = ?, description = ? WHERE tag_id = ?");
      const results = new Map();
      for (const edit of edits.toSorted((left, right) => left.slug.localeCompare(right.slug))) {
        const { slug, label, name, updating } = edit;
        const occupied = names?.get(name);
        if (occupied && (!updating || occupied.slug !== slug)) {
          throw new OrganizerInputError("A Library tag with that name already exists.", 409);
        }
        if (!updating) {
          const description = compactLibraryTagBrief(edit.description ?? null);
          const serialized = description === null ? null : JSON.stringify(description);
          const { lastInsertRowid } = insert.run(slug, label, serialized);
          this.#activity({ eventType: "content.tag_created", status: "complete", name: "Library tag created",
            subjectType: "content_tag", subjectId: lastInsertRowid, contentText: label, payload: { slug } });
          results.set(slug, publicLibraryTag({ tag_id: lastInsertRowid, slug, label, description: serialized }));
          names.set(slug, { slug, label });
          continue;
        }
        const tag = lock.get(slug);
        if (!tag) throw new OrganizerInputError(`Library tag ${slug} was not found.`, 404);
        if (label !== undefined && edit.previousLabel !== tag.label) {
          throw new OrganizerInputError(`The name for ${tag.label} changed. Reload it before saving.`, 409);
        }
        let description = readLibraryTagBrief(tag.description);
        let serialized = tag.description;
        if (edit.description !== undefined) {
          const current = compactLibraryTagBrief(normalizeLibraryTagBrief(description));
          if (JSON.stringify(edit.previousDescription) !== JSON.stringify(current)) {
            throw new OrganizerInputError(`The description for ${tag.label} changed. Reload it before saving.`, 409);
          }
          const next = edit.replace || edit.description === null
            ? edit.description
            : normalizeLibraryTagBrief({ ...current, ...edit.description });
          description = compactLibraryTagBrief(next);
          serialized = description === null ? null : JSON.stringify(description);
        }
        const nextLabel = label ?? tag.label;
        const renamed = nextLabel !== tag.label;
        if (renamed || serialized !== tag.description) {
          update.run(nextLabel, serialized, tag.tag_id);
          this.#activity({
            eventType: renamed ? "content.tag_renamed" : "content.tag_description_updated",
            status: "complete", name: renamed ? "Library tag renamed" : "Library tag description saved",
            subjectType: "content_tag", subjectId: tag.tag_id, contentText: nextLabel,
            payload: renamed ? { slug, previousLabel: tag.label, label: nextLabel } : { slug },
          });
        }
        const saved = publicLibraryTag({ tag_id: tag.tag_id, slug, label: nextLabel, description: serialized });
        if (renamed) {
          const previousName = tagSlug(tag.label);
          if (previousName !== slug) names.delete(previousName);
          names.set(slug, saved);
          names.set(name, saved);
        }
        results.set(slug, saved);
      }
      database.exec("COMMIT");
      return edits.map(({ slug }) => results.get(slug));
    } catch (error) {
      database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") throw new OrganizerInputError("A Library tag with that name already exists.", 409);
      throw error;
    }
  }

  #saveContentTags(contentId, tags) {
    if (!tags) return;
    const existing = this.database.prepare(`
      SELECT tag.tag_id, tag.slug FROM content_items_tags_join AS link JOIN content_tags AS tag USING (tag_id)
      WHERE link.content_id = ?
    `).all(contentId);
    tags = tags.length ? resolveContentTags(tags, this.#contentTagNames(true)) : tags;
    const requested = new Set(tags.map(({ slug }) => slug));
    const linked = new Set(existing.map(({ slug }) => slug));
    const remove = this.database.prepare("DELETE FROM content_items_tags_join WHERE content_id = ? AND tag_id = ?");
    for (const tag of existing) if (!requested.has(tag.slug)) remove.run(contentId, tag.tag_id);
    const ensure = this.database.prepare("INSERT IGNORE INTO content_tags (slug, label) VALUES (?, ?)");
    const assign = this.database.prepare(`
      INSERT INTO content_items_tags_join (content_id, tag_id)
      SELECT ?, tag_id FROM content_tags WHERE slug = ?
    `);
    for (const tag of tags) {
      if (linked.has(tag.slug)) continue;
      ensure.run(tag.slug, tag.label);
      assign.run(contentId, tag.slug);
    }
  }

  listContent({ groupId = null, status = null, medium = null, query = null, tag = null, minVideoMs = null, maxVideoMs = null,
    unknownVideoLength = false, limit = 1000 } = {}) {
    const conditions = ["content_group.archived_at_utc IS NULL"];
    const values = [];
    if (groupId != null && groupId !== "") {
      conditions.push("content.content_group_id = ?");
      values.push(identifier(groupId, "content group id"));
    }
    if (status != null && status !== "") {
      conditions.push("content.content_status = ?");
      values.push(enumValue(status, contentStatuses, "status", "draft"));
    }
    if (medium != null && medium !== "") {
      conditions.push("content.medium = ?");
      values.push(enumValue(medium, contentMedia, "medium", "unknown"));
    }
    if (tag) {
      conditions.push(`EXISTS (SELECT 1 FROM content_items_tags_join AS link JOIN content_tags AS tag USING (tag_id)
        WHERE link.content_id = content.content_id AND tag.slug = ?)`);
      values.push(tag);
    }
    if (unknownVideoLength) conditions.push(`content.medium = 'video' AND ${libraryVideoDuration} IS NULL`);
    if (minVideoMs != null) {
      conditions.push(`${libraryVideoDuration} >= ?`);
      values.push(integer(minVideoMs, "minVideoMs", { minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
    }
    if (maxVideoMs != null) {
      conditions.push(`${libraryVideoDuration} < ?`);
      values.push(integer(maxVideoMs, "maxVideoMs", { minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
    }
    appendTermSearch(conditions, values, searchPatterns(query), [
      "content.title", "content.description", "content.transcript", "content.content_status",
      "content.medium", "content_group.name",
      "(SELECT GROUP_CONCAT(tag.label SEPARATOR ' ') FROM content_items_tags_join AS link JOIN content_tags AS tag USING (tag_id) WHERE link.content_id = content.content_id)",
    ]);
    const boundedLimit = integer(limit, "limit", { fallback: 1000, minimum: 1, maximum: 5000 });
    return this.database.prepare(`
      SELECT ${publicContentColumns}, content_group.name AS group_name,
             content_group.archived_at_utc AS group_archived_at_utc
      FROM content_items AS content
      JOIN content_groups AS content_group USING (content_group_id)
      LEFT JOIN content_items AS parent ON parent.content_id = content.parent_content_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY content_group.sort_position, content_group.content_group_id,
               content.sequence IS NULL, content.sequence DESC, content.content_id DESC
      LIMIT ?
    `).all(...values, boundedLimit).map(publicContent);
  }

  listSequencedContent({
    groupId, groupName, sequences, afterSequence, limit, textCharactersPerField = 1500,
    textFields = sequences === undefined ? ["description", "transcript"] : [],
  } = {}) {
    if ((groupId === undefined) === (groupName === undefined)) {
      throw new OrganizerInputError("Supply either groupId or the exact active groupName.");
    }
    const groupByName = groupName !== undefined;
    const groupKey = groupByName
      ? requiredText(groupName, "groupName", 200) : identifier(groupId, "content group id");
    const exact = sequences !== undefined;
    if (exact && (
      !Array.isArray(sequences) || sequences.length < 1 || sequences.length > 50
      || new Set(sequences).size !== sequences.length
      || sequences.some((sequence) => !Number.isSafeInteger(sequence) || sequence < 1)
    )) {
      throw new OrganizerInputError("sequences must contain 1 through 50 distinct positive sequence numbers.");
    }
    if (exact && (afterSequence !== undefined || limit !== undefined)) {
      throw new OrganizerInputError("Use sequences without afterSequence or limit.");
    }
    const selectedAfterSequence = integer(afterSequence, "afterSequence", {
      fallback: 0, minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
    });
    const selectedLimit = integer(limit, "limit", { fallback: 20, minimum: 1, maximum: 20 });
    const selectedTextCharacters = integer(textCharactersPerField, "textCharactersPerField", {
      fallback: 1500, minimum: 250, maximum: 1500,
    });
    if (!Array.isArray(textFields) || textFields.length > 2) {
      throw new OrganizerInputError("textFields must contain up to two source-text fields.");
    }
    const selectedTextFields = new Set(textFields);
    if (
      selectedTextFields.size !== textFields.length
      || [...selectedTextFields].some((field) => !["description", "transcript"].includes(field))
    ) {
      throw new OrganizerInputError("textFields must select description, transcript, or both without duplicates.");
    }
    const includeDescription = selectedTextFields.has("description");
    const includeTranscript = selectedTextFields.has("transcript");
    const group = this.database.prepare(`
      SELECT * FROM content_groups
      WHERE ${groupByName ? "name" : "content_group_id"} = ? AND archived_at_utc IS NULL
    `).get(groupKey);
    if (!group) throw new OrganizerInputError("Content group not found.", 404);

    const descriptionProjection = includeDescription
      ? "LEFT(description, ?) AS description_excerpt, CHAR_LENGTH(description) AS description_characters"
      : "NULL AS description_excerpt, 0 AS description_characters";
    const transcriptProjection = includeTranscript
      ? "LEFT(transcript, ?) AS transcript_excerpt, CHAR_LENGTH(transcript) AS transcript_characters"
      : "NULL AS transcript_excerpt, 0 AS transcript_characters";
    const textArguments = [
      ...(includeDescription ? [selectedTextCharacters] : []),
      ...(includeTranscript ? [selectedTextCharacters] : []),
    ];
    const sequencePredicate = exact ? `sequence IN (${sequences.map(() => "?").join(", ")})` : "sequence > ?";
    const sequenceArguments = exact ? [...sequences, sequences.length] : [selectedAfterSequence, selectedLimit + 1];
    const rows = this.database.prepare(`
      SELECT content_id, content_group_id, sequence, content_type, ${libraryClassificationColumns},
             LEFT(title, 500) AS title_excerpt,
             CHAR_LENGTH(title) AS title_characters,
             ${descriptionProjection},
             ${transcriptProjection},
             published_at_utc, content_host, content_status, content_url,
             COALESCE(updated_at_utc, created_at_utc) AS version
      FROM content_items AS content
      WHERE content_group_id = ? AND sequence IS NOT NULL AND ${sequencePredicate}
      ORDER BY sequence, content_id
      LIMIT ?
    `).all(
      ...textArguments, group.content_group_id, ...sequenceArguments,
    );
    const hasMore = !exact && rows.length > selectedLimit;
    const selectedRows = exact ? rows : rows.slice(0, selectedLimit);
    const items = selectedRows.map((row) => {
      const descriptionCharacters = row.description_characters == null
        ? 0 : Number(row.description_characters);
      const transcriptCharacters = row.transcript_characters == null
        ? 0 : Number(row.transcript_characters);
      const titleCharacters = Number(row.title_characters);
      return {
        id: Number(row.content_id),
        groupId: Number(row.content_group_id),
        sequence: Number(row.sequence),
        contentType: row.content_type,
        ...publicContentClassification(row),
        title: row.title_excerpt,
        titleCharacters,
        titleTruncated: titleCharacters > 500,
        descriptionExcerpt: row.description_excerpt ?? null,
        descriptionCharacters,
        descriptionTruncated: descriptionCharacters > selectedTextCharacters,
        transcriptExcerpt: row.transcript_excerpt ?? null,
        transcriptCharacters,
        transcriptTruncated: transcriptCharacters > selectedTextCharacters,
        publishedAtUtc: row.published_at_utc,
        contentHost: row.content_host,
        contentStatus: row.content_status,
        contentUrl: row.content_url,
        version: row.version,
      };
    });
    const foundSequences = new Set(items.map(({ sequence }) => sequence));
    return {
      group: publicContentGroup(group),
      textFields: [...selectedTextFields],
      items,
      count: items.length,
      hasMore,
      nextAfterSequence: hasMore ? items.at(-1).sequence : null,
      ...(exact ? { missingSequences: sequences.filter((sequence) => !foundSequences.has(sequence)) } : {}),
    };
  }

  getContent(idValue) {
    const id = identifier(idValue, "content id");
    return publicContent(this.database.prepare(`
      SELECT ${publicContentColumns}, content_group.name AS group_name,
             content_group.archived_at_utc AS group_archived_at_utc
      FROM content_items AS content
      JOIN content_groups AS content_group USING (content_group_id)
      LEFT JOIN content_items AS parent ON parent.content_id = content.parent_content_id
      WHERE content.content_id = ?
    `).get(id));
  }

  createContent(input, { clockEdit = null, sourceAudio = null } = {}) {
    const item = {
      groupId: identifier(input?.groupId, "content group id"),
      sequence: optionalPositiveInteger(input?.sequence, "sequence"),
      ...contentClassification(input, null, "video_tutorial"),
      tags: normalizedTags(input?.tags),
      title: requiredText(input?.title, "title", 10_000),
      transcript: optionalText(input?.transcript, "transcript", 1_000_000),
      description: optionalText(input?.description, "description", 1_000_000),
      publishedAtUtc: isoDateTime(input?.publishedAtUtc ?? new Date().toISOString(), "publishedAtUtc", { required: true }),
      contentHost: enumValue(input?.contentHost, contentHosts, "contentHost", "youtube"),
      contentStatus: enumValue(input?.contentStatus, contentStatuses, "contentStatus", "draft"),
      contentUrl: httpUrl(input?.contentUrl, "contentUrl"),
    };
    const now = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const group = this.database.prepare(
        "SELECT uses_sequence FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL FOR UPDATE",
      ).get(item.groupId);
      if (!group) throw new OrganizerInputError("Content group not found.", 404);
      if (sourceAudio) {
        const file = this.database.prepare(`
          SELECT file_id FROM files WHERE file_id = ? AND media_kind = 'audio' AND purged_at_utc IS NULL
            AND storage_provider = 'r2' AND storage_bucket = ? FOR UPDATE
        `).get(sourceAudio.fileId, sourceAudio.bucket);
        if (!file) throw new OrganizerInputError("Upload a source audio recording first.", 404);
        const previous = this.database.prepare(`
          SELECT content.content_id FROM content_items AS content JOIN content_groups AS content_group USING (content_group_id)
          WHERE content.content_type = 'source_audio' AND content.primary_file_id = ? AND content_group.archived_at_utc IS NULL
          LIMIT 1
        `).get(sourceAudio.fileId);
        if (previous) {
          this.database.exec("COMMIT");
          return this.getContent(previous.content_id);
        }
        this.database.prepare("UPDATE files SET duration_ms = ? WHERE file_id = ? AND duration_ms IS NULL")
          .run(sourceAudio.durationMs, sourceAudio.fileId);
      }
      if (item.sequence === null && (group.uses_sequence || clockEdit)) {
        const maximumSequence = this.database.prepare(`
          SELECT MAX(sequence) AS value
          FROM content_items
          WHERE content_group_id = ?
        `).get(item.groupId).value;
        item.sequence = optionalPositiveInteger(Number(maximumSequence ?? 0) + 1, "sequence");
      }
      const result = this.database.prepare(`
        INSERT INTO content_items (
          content_group_id, sequence, content_type, title, transcript, description,
          published_at_utc, content_host, content_status, content_url, created_at_utc, medium, video_duration_ms, clock_scene_edit_json, primary_file_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.groupId, item.sequence, item.contentType, item.title, item.transcript,
        item.description, item.publishedAtUtc, item.contentHost, item.contentStatus,
        item.contentUrl, now, item.medium, item.videoDurationOverrideMs, clockEdit ? JSON.stringify(clockEdit) : null, sourceAudio?.fileId ?? null,
      );
      const id = Number(result.lastInsertRowid);
      if (sourceAudio) linkContentFile(this.database, id, sourceAudio.fileId, "source_audio");
      this.#saveContentTags(id, item.tags);
      const created = this.getContent(id);
      const eventId = this.#activity({
        eventType: "content.created", status: "complete", name: "Content created",
        subjectType: "content_item", subjectId: id, contentText: created.title, payload: { content: created },
      });
      this.database.prepare("UPDATE content_items SET source_event_id = ? WHERE content_id = ?")
        .run(eventId, id);
      this.database.exec("COMMIT");
      return this.getContent(id);
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_items.content_group_id, content_items.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this content group.", 409);
      }
      throw error;
    }
  }

  createContentItems(input, context = {}) {
    const groupId = identifier(input?.groupId, "content group id");
    if (!Array.isArray(input?.items) || input.items.length < 1 || input.items.length > 50) {
      throw new OrganizerInputError("items must contain 1 through 50 content items.");
    }
    const defaultPublishedAtUtc = new Date().toISOString();
    const items = input.items.map((entry, index) => {
      const contentUrl = httpUrl(entry?.contentUrl, `items[${index}].contentUrl`);
      return {
        sequence: optionalPositiveInteger(entry?.sequence, `items[${index}].sequence`),
        ...contentClassification(entry),
        tags: normalizedTags(entry?.tags),
        title: requiredText(entry?.title, `items[${index}].title`, 10_000),
        transcript: optionalText(entry?.transcript, `items[${index}].transcript`, 50_000),
        description: optionalText(entry?.description, `items[${index}].description`, 10_000),
        publishedAtUtc: isoDateTime(
          entry?.publishedAtUtc ?? defaultPublishedAtUtc,
          `items[${index}].publishedAtUtc`,
          { required: true },
        ),
        contentHost: enumValue(
          entry?.contentHost, contentHosts, `items[${index}].contentHost`, "none",
        ),
        contentStatus: enumValue(
          entry?.contentStatus, contentStatuses, `items[${index}].contentStatus`, "draft",
        ),
        contentUrl,
      };
    });
    const numberedSequences = items
      .map(({ sequence }) => sequence)
      .filter((sequence) => sequence !== null);
    if (new Set(numberedSequences).size !== numberedSequences.length) {
      throw new OrganizerInputError("items cannot contain duplicate non-null sequence values.");
    }
    const suppliedTextCharacters = items.reduce((total, item) => (
      total + item.title.length + (item.description?.length ?? 0) + (item.transcript?.length ?? 0)
    ), 0);
    if (suppliedTextCharacters > 200_000) {
      throw new OrganizerInputError("The batch cannot contain more than 200000 text characters.");
    }

    this.database.exec("START TRANSACTION");
    try {
      const group = this.database.prepare(`
        SELECT * FROM content_groups
        WHERE content_group_id = ? AND archived_at_utc IS NULL
        FOR UPDATE
      `).get(groupId);
      if (!group) throw new OrganizerInputError("Content group not found.", 404);

      const insert = this.database.prepare(`
        INSERT INTO content_items (
          content_group_id, sequence, content_type, title, transcript, description,
          published_at_utc, content_host, content_status, content_url, created_at_utc, medium, video_duration_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const created = [];
      const createdIds = [];
      const now = new Date().toISOString();
      for (const item of items) {
        const inserted = insert.run(
          groupId, item.sequence, item.contentType, item.title, item.transcript,
          item.description, item.publishedAtUtc, item.contentHost, item.contentStatus,
          item.contentUrl, now, item.medium, item.videoDurationOverrideMs,
        );
        this.#saveContentTags(Number(inserted.lastInsertRowid), item.tags);
        const content = this.getContent(Number(inserted.lastInsertRowid));
        createdIds.push(content.id);
        created.push(content);
      }

      if (createdIds.length) {
        const eventId = this.#activity({
          eventType: "content.batch_created", status: "complete",
          actorType: context.actorName ? "tool" : "user",
          actorName: context.actorName ?? "Nate",
          source: context.actorName ? "agent-slayer" : "tailnet_web",
          channel: context.channel ?? "tailnet_web",
          turnId: context.requestId ?? null,
          operationId: context.callId ?? null,
          name: "Content items created",
          subjectType: "content_group", subjectId: groupId,
          contentText: `${group.name}: ${createdIds.length} content items created`,
          payload: { groupId, createdCount: createdIds.length, contentIds: createdIds },
        });
        this.database.prepare(`
          UPDATE content_items SET source_event_id = ?
          WHERE content_id IN (${createdIds.map(() => "?").join(", ")})
        `).run(eventId, ...createdIds);
      }
      this.database.exec("COMMIT");
      return {
        group: publicContentGroup(group),
        createdCount: created.length,
        items: created.map((content) => this.getContent(content.id)),
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_items.content_group_id, content_items.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this content group.", 409);
      }
      throw error;
    }
  }

  updateContentItems(input, context = {}) {
    if (!Array.isArray(input?.updates) || input.updates.length < 1 || input.updates.length > 50) {
      throw new OrganizerInputError("updates must contain 1 through 50 content-item updates.");
    }
    const editableFields = [
      "groupId", "sequence", "contentType", "title", "transcript", "description",
      "publishedAtUtc", "contentHost", "contentStatus", "contentUrl", "medium", "videoDurationOverrideMs",
    ];
    const updates = input.updates.map((entry, index) => {
      const contentId = identifier(entry?.content_id, `updates[${index}].content_id`);
      if (typeof entry?.version !== "string" || !entry.version) {
        throw new OrganizerInputError(`updates[${index}].version is required.`);
      }
      if (![...editableFields, "tags", "addTags", "removeTags"].some((field) => Object.hasOwn(entry, field))) {
        throw new OrganizerInputError(`updates[${index}] must supply at least one field to update.`);
      }
      return { ...entry, contentId };
    });
    const contentIds = updates.map(({ contentId }) => contentId);
    if (new Set(contentIds).size !== contentIds.length) {
      throw new OrganizerInputError("updates cannot contain the same content item more than once.");
    }
    const suppliedTextCharacters = updates.reduce((total, update) => total + [
      update.title, update.description, update.transcript,
    ].reduce((subtotal, value) => subtotal + (typeof value === "string" ? value.length : 0), 0), 0);
    if (suppliedTextCharacters > 200_000) {
      throw new OrganizerInputError("The batch cannot contain more than 200000 text characters.");
    }

    this.database.exec("START TRANSACTION");
    try {
      const tagNames = updates.some((update) => ["tags", "addTags", "removeTags"].some((field) => Object.hasOwn(update, field)))
        ? this.#contentTagNames() : null;
      const records = updates.map((update, index) => {
        const before = this.getContent(update.contentId);
        if (!before) throw new OrganizerInputError(`Content item ${update.contentId} was not found.`, 404);
        if (before.version !== update.version) {
          throw new OrganizerInputError(
            `Content item ${update.contentId} changed while you were preparing the update. Read it again and retry.`,
            409,
          );
        }
        const after = {
          ...before,
          groupId: update.groupId === undefined
            ? before.groupId : identifier(update.groupId, `updates[${index}].groupId`),
          sequence: update.sequence === undefined
            ? before.sequence : optionalPositiveInteger(update.sequence, `updates[${index}].sequence`),
          ...contentClassification(update, before),
          title: update.title === undefined
            ? before.title : requiredText(update.title, `updates[${index}].title`, 10_000),
          transcript: update.transcript === undefined
            ? before.transcript : optionalText(update.transcript, `updates[${index}].transcript`, 50_000),
          description: update.description === undefined
            ? before.description : optionalText(update.description, `updates[${index}].description`, 10_000),
          publishedAtUtc: update.publishedAtUtc === undefined
            ? before.publishedAtUtc
            : isoDateTime(update.publishedAtUtc, `updates[${index}].publishedAtUtc`, { required: true }),
          contentHost: update.contentHost === undefined
            ? before.contentHost
            : enumValue(update.contentHost, contentHosts, `updates[${index}].contentHost`, before.contentHost),
          contentStatus: update.contentStatus === undefined
            ? before.contentStatus
            : enumValue(update.contentStatus, contentStatuses, `updates[${index}].contentStatus`, before.contentStatus),
          contentUrl: update.contentUrl === undefined
            ? before.contentUrl : httpUrl(update.contentUrl, `updates[${index}].contentUrl`),
        };
        const changes = changedFields(before, after, editableFields);
        const tags = contentTagChanges(before.tags, update, changes, tagNames);
        return { before, after, changes, tags };
      });

      const groupIds = [...new Set(records.map(({ after }) => after.groupId))];
      for (const groupId of groupIds) {
        if (!this.database.prepare(
          "SELECT 1 FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL",
        ).get(groupId)) throw new OrganizerInputError(`Content group ${groupId} was not found.`, 404);
      }

      const finalSequences = new Set();
      for (const { after } of records) {
        if (after.sequence === null) continue;
        const key = `${after.groupId}:${after.sequence}`;
        if (finalSequences.has(key)) {
          throw new OrganizerInputError("updates cannot assign duplicate non-null sequences in one content group.");
        }
        finalSequences.add(key);
      }
      const otherContentPlaceholders = contentIds.map(() => "?").join(", ");
      for (const { after } of records) {
        if (after.sequence === null) continue;
        const conflict = this.database.prepare(`
          SELECT content_id FROM content_items
          WHERE content_group_id = ? AND sequence = ?
            AND content_id NOT IN (${otherContentPlaceholders})
          LIMIT 1
        `).get(after.groupId, after.sequence, ...contentIds);
        if (conflict) {
          throw new OrganizerInputError(
            `Sequence ${after.sequence} is already used in content group ${after.groupId}.`,
            409,
          );
        }
      }

      const changed = records.filter(({ changes }) => Object.keys(changes).length > 0);
      if (changed.length) {
        const changedIds = changed.map(({ before }) => before.id);
        this.database.prepare(`
          UPDATE content_items SET sequence = NULL
          WHERE content_id IN (${changedIds.map(() => "?").join(", ")})
        `).run(...changedIds);
        const now = new Date().toISOString();
        const update = this.database.prepare(`
          UPDATE content_items
          SET content_group_id = ?, sequence = ?, content_type = ?, title = ?,
              transcript = ?, description = ?, published_at_utc = ?, content_host = ?,
              content_status = ?, content_url = ?, updated_at_utc = ?, medium = ?, video_duration_ms = ?
          WHERE content_id = ? AND COALESCE(updated_at_utc, created_at_utc) = ?
        `);
        for (const { before, after, changes, tags } of changed) {
          const result = update.run(
            after.groupId, after.sequence, after.contentType, after.title, after.transcript,
            after.description, after.publishedAtUtc, after.contentHost, after.contentStatus,
            after.contentUrl, now, after.medium, after.videoDurationOverrideMs, before.id, before.version,
          );
          if (result.changes !== 1) {
            throw new OrganizerInputError(
              `Content item ${before.id} changed while the batch was being saved. Read it again and retry.`,
              409,
            );
          }
          if (changes.tags) this.#saveContentTags(before.id, tags);
        }
        this.#activity({
          eventType: "content.batch_updated", status: "complete",
          actorType: context.actorName ? "tool" : "user",
          actorName: context.actorName ?? "Nate",
          source: context.actorName ? "agent-slayer" : "tailnet_web",
          channel: context.channel ?? "tailnet_web",
          turnId: context.requestId ?? null,
          operationId: context.callId ?? null,
          name: "Content items updated",
          subjectType: changed.length === 1 ? "content_item" : "content_item_batch",
          subjectId: changed.length === 1 ? String(changed[0].before.id) : String(changed.length),
          contentText: changed.length === 1
            ? changed[0].after.title : `${changed.length} content items updated`,
          payload: {
            updates: changed.map(({ before, changes }) => ({
              contentId: before.id,
              fields: Object.keys(changes),
            })),
          },
        });
      }
      const items = records.map(({ before }) => this.getContent(before.id));
      this.database.exec("COMMIT");
      return {
        updatedCount: changed.length,
        unchangedCount: records.length - changed.length,
        items,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_items.content_group_id, content_items.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this content group.", 409);
      }
      throw error;
    }
  }

  reconcileContentItems(input, context = {}) {
    const groupId = identifier(input?.groupId, "content group id");
    const updates = Array.isArray(input?.updates) ? input.updates : [];
    const creates = Array.isArray(input?.creates) ? input.creates : [];
    if (updates.length + creates.length < 1 || updates.length + creates.length > 500) {
      throw new OrganizerInputError("reconciliation must contain 1 through 500 updates and creates.");
    }
    const normalizedUpdates = updates.map((entry, index) => ({
      contentId: identifier(entry?.content_id, `updates[${index}].content_id`),
      version: requiredText(entry?.version, `updates[${index}].version`, 64),
      sequence: optionalPositiveInteger(entry?.sequence, `updates[${index}].sequence`),
      title: requiredText(entry?.title, `updates[${index}].title`, 10_000),
      publishedAtUtc: isoDateTime(entry?.publishedAtUtc, `updates[${index}].publishedAtUtc`, { required: true }),
      contentHost: enumValue(entry?.contentHost, contentHosts, `updates[${index}].contentHost`, "none"),
      contentUrl: httpUrl(entry?.contentUrl, `updates[${index}].contentUrl`),
    }));
    const normalizedCreates = creates.map((entry, index) => ({
      sourceIdentity: requiredText(entry?.sourceIdentity, `creates[${index}].sourceIdentity`, 500),
      sequence: optionalPositiveInteger(entry?.sequence, `creates[${index}].sequence`),
      title: requiredText(entry?.title, `creates[${index}].title`, 10_000),
      publishedAtUtc: isoDateTime(entry?.publishedAtUtc, `creates[${index}].publishedAtUtc`, { required: true }),
      contentHost: enumValue(entry?.contentHost, contentHosts, `creates[${index}].contentHost`, "none"),
      contentUrl: httpUrl(entry?.contentUrl, `creates[${index}].contentUrl`),
    }));
    const updateIds = normalizedUpdates.map(({ contentId }) => contentId);
    if (new Set(updateIds).size !== updateIds.length) {
      throw new OrganizerInputError("reconciliation cannot update the same content item more than once.");
    }
    const finalSequences = [...normalizedUpdates, ...normalizedCreates].map(({ sequence }) => sequence);
    if (finalSequences.some((sequence) => sequence === null)) {
      throw new OrganizerInputError("source reconciliation requires a positive sequence for every record.");
    }
    if (new Set(finalSequences).size !== finalSequences.length) {
      throw new OrganizerInputError("source reconciliation cannot assign duplicate sequence values.");
    }

    this.database.exec("START TRANSACTION");
    try {
      const group = this.database.prepare(`
        SELECT * FROM content_groups
        WHERE content_group_id = ? AND archived_at_utc IS NULL
        FOR UPDATE
      `).get(groupId);
      if (!group) throw new OrganizerInputError("Content group not found.", 404);
      const current = normalizedUpdates.map((update) => {
        const item = this.getContent(update.contentId);
        if (!item || Number(item.groupId) !== groupId) {
          throw new OrganizerInputError(`Content item ${update.contentId} is not in content group ${groupId}.`, 404);
        }
        if (item.version !== update.version) {
          throw new OrganizerInputError(
            `Content item ${update.contentId} changed after preview. Preview the reconciliation again.`,
            409,
          );
        }
        return { update, item };
      });
      for (const sequence of finalSequences) {
        const sql = updateIds.length
          ? `SELECT content_id FROM content_items
             WHERE content_group_id = ? AND sequence = ?
               AND content_id NOT IN (${updateIds.map(() => "?").join(", ")}) LIMIT 1`
          : `SELECT content_id FROM content_items
             WHERE content_group_id = ? AND sequence = ? LIMIT 1`;
        const conflict = this.database.prepare(sql).get(groupId, sequence, ...updateIds);
        if (conflict) {
          throw new OrganizerInputError(
            `Sequence ${sequence} became occupied by content item ${conflict.content_id}. Preview again.`,
            409,
          );
        }
      }

      const now = new Date().toISOString();
      if (updateIds.length) {
        this.database.prepare(`
          UPDATE content_items SET sequence = NULL
          WHERE content_id IN (${updateIds.map(() => "?").join(", ")})
        `).run(...updateIds);
      }
      const updateStatement = this.database.prepare(`
        UPDATE content_items
        SET sequence = ?, title = ?, published_at_utc = ?, content_host = ?,
            content_url = ?, updated_at_utc = ?
        WHERE content_id = ? AND COALESCE(updated_at_utc, created_at_utc) = ?
      `);
      for (const { update } of current) {
        const result = updateStatement.run(
          update.sequence, update.title, update.publishedAtUtc, update.contentHost,
          update.contentUrl, now, update.contentId, update.version,
        );
        if (result.changes !== 1) {
          throw new OrganizerInputError(
            `Content item ${update.contentId} changed while reconciliation was being saved. Preview again.`,
            409,
          );
        }
      }

      const insert = this.database.prepare(`
        INSERT INTO content_items (
          content_group_id, sequence, content_type, title, transcript, description,
          published_at_utc, content_host, content_status, content_url, created_at_utc
        ) VALUES (?, ?, 'unknown', ?, NULL, NULL, ?, ?, 'active', ?, ?)
      `);
      const createdIds = [];
      for (const item of normalizedCreates) {
        const result = insert.run(
          groupId, item.sequence, item.title, item.publishedAtUtc,
          item.contentHost, item.contentUrl, now,
        );
        createdIds.push(Number(result.lastInsertRowid));
      }
      const eventId = this.#activity({
        eventType: "content.file_reconciled",
        status: "complete",
        actorType: context.actorName ? "tool" : "user",
        actorName: context.actorName ?? "Nate",
        source: context.actorName ? "agent-slayer" : "tailnet_web",
        channel: context.channel ?? "tailnet_web",
        turnId: context.requestId ?? null,
        operationId: context.callId ?? null,
        name: "Content source reconciled",
        subjectType: "content_group",
        subjectId: groupId,
        contentText: `${group.name}: ${normalizedUpdates.length} updated, ${createdIds.length} created`,
        payload: {
          groupId,
          sourceFileId: input.sourceFileId,
          sourceSha256: input.sourceSha256,
          previewDigest: input.previewDigest,
          updatedContentIds: updateIds,
          createdContentIds: createdIds,
        },
      });
      if (createdIds.length) {
        this.database.prepare(`
          UPDATE content_items SET source_event_id = ?
          WHERE content_id IN (${createdIds.map(() => "?").join(", ")})
        `).run(eventId, ...createdIds);
      }
      const result = {
        updatedCount: normalizedUpdates.length,
        createdCount: createdIds.length,
        updatedItems: updateIds.map((contentId) => this.getContent(contentId)),
        createdItems: createdIds.map((contentId) => this.getContent(contentId)),
      };
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_items.content_group_id, content_items.sequence")) {
        throw new OrganizerInputError("A source sequence became occupied. Preview the reconciliation again.", 409);
      }
      throw error;
    }
  }

  addRenderedVideoToContentSequence(input) {
    const item = {
      groupId: identifier(input?.groupId, "content group id"),
      primaryFileId: identifier(input?.primaryFileId, "video file id"),
      title: requiredText(input?.title, "title", 10_000),
      transcript: optionalText(input?.transcript, "transcript", 1_000_000),
      description: optionalText(input?.description, "description", 1_000_000),
      publishedAtUtc: isoDateTime(input?.publishedAtUtc ?? new Date().toISOString(), "publishedAtUtc", { required: true }),
    };
    const now = new Date().toISOString();
    this.database.exec("START TRANSACTION");
    try {
      const group = this.database.prepare(
        "SELECT * FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL",
      ).get(item.groupId);
      if (!group) throw new OrganizerInputError("Content group not found.", 404);
      const file = this.database.prepare(
        "SELECT file_id, media_kind FROM files WHERE file_id = ?",
      ).get(item.primaryFileId);
      if (!file || file.media_kind !== "video") {
        throw new OrganizerInputError("The completed video file was not found.", 404);
      }
      const existing = this.database.prepare(`
        SELECT content_id, content_group_id, sequence FROM content_items
        WHERE primary_file_id = ?
        ORDER BY content_id LIMIT 1
      `).get(item.primaryFileId);
      if (existing) {
        const content = this.getContent(existing.content_id);
        if (Number(existing.content_group_id) !== item.groupId || existing.sequence == null) {
          throw new OrganizerInputError(
            `This video is already stored as content in ${content.groupName}. Move that existing content item instead.`,
            409,
          );
        }
        this.database.exec("COMMIT");
        return { created: false, unchanged: true, content };
      }
      const sequence = Number(this.database.prepare(`
        SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence
        FROM content_items WHERE content_group_id = ?
      `).get(item.groupId).sequence);
      const result = this.database.prepare(`
        INSERT INTO content_items (
          content_group_id, sequence, content_type, title, transcript, description,
          published_at_utc, content_host, content_status, content_url,
          primary_file_id, created_at_utc, medium
        ) VALUES (?, ?, 'video_promo', ?, ?, ?, ?, 'none', 'published', NULL, ?, ?, 'video')
      `).run(
        item.groupId, sequence, item.title, item.transcript, item.description,
        item.publishedAtUtc, item.primaryFileId, now,
      );
      const id = Number(result.lastInsertRowid);
      const created = this.getContent(id);
      const eventId = this.#activity({
        eventType: "content.video_added", status: "complete",
        name: "Rendered video added to content sequence",
        subjectType: "content_item", subjectId: id,
        contentText: `${group.name} #${sequence}: ${created.title}`,
        payload: {
          contentId: id, groupId: item.groupId, sequence,
          primaryFileId: item.primaryFileId,
        },
      });
      this.database.prepare("UPDATE content_items SET source_event_id = ? WHERE content_id = ?")
        .run(eventId, id);
      this.database.exec("COMMIT");
      return { created: true, unchanged: false, content: this.getContent(id) };
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_items.content_group_id, content_items.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this content group.", 409);
      }
      throw error;
    }
  }

  directorContent(idValue, { includeOriginal = false, includeSourceAudio = false } = {}) {
    const id = identifier(idValue, "content id");
    const item = this.getContent(id);
    if (!item || item.groupArchivedAtUtc || (item.medium !== "video" && !(includeSourceAudio && item.contentType === "source_audio"))) {
      throw new OrganizerInputError("Library video not found.", 404);
    }
    const { title, primaryFileId, groupName, parentContentId } = item;
    const source = includeOriginal ? this.database.prepare(`
      SELECT parent.title, parent.sequence, parent.medium, parent.primary_file_id, library_group.archived_at_utc, child.director_json
      FROM content_items AS child LEFT JOIN content_items AS parent ON parent.content_id = child.parent_content_id
      LEFT JOIN content_groups AS library_group ON library_group.content_group_id = parent.content_group_id
      WHERE child.content_id = ?
    `).get(id) : null;
    const plan = source && JSON.parse(source.director_json ?? "null");
    const clipOrigin = plan?.clipOrigin ?? null;
    const children = includeOriginal ? this.database.prepare(`
      SELECT child.content_id, child.title, child.sequence, child.medium, library_group.name AS group_name,
             library_group.archived_at_utc
      FROM content_items AS child JOIN content_groups AS library_group USING (content_group_id)
      WHERE child.parent_content_id = ?
      ORDER BY library_group.name, child.sequence IS NULL, child.sequence, child.content_id
    `).all(id).map((child) => ({
      id: Number(child.content_id), title: child.title, groupName: child.group_name,
      sequence: child.sequence == null ? null : Number(child.sequence),
      available: child.medium === "video" && !child.archived_at_utc,
    })) : [];
    return { id: Number(id), title, primaryFileId, groupName, sequence: item.sequence,
      hasTranscript: Boolean(item.transcript?.trim()),
      ...(includeOriginal && { description: item.description, compactClip: Boolean(plan?.id && clipOrigin),
        parentSourceVersion: JSON.stringify([parentContentId, clipOrigin]),
        isParentSource: plan?.isParentSource === true || children.length > 0, children }),
      ...(source?.title != null && { original: { id: parentContentId, title: source.title,
        sequence: source.sequence == null ? null : Number(source.sequence),
        available: source.medium === "video" && !source.archived_at_utc,
        ...(clipOrigin && { ...clipOrigin, canPreview: Number(source.primary_file_id) === clipOrigin.fileId }) } }),
    };
  }

  directorParentCandidates(idValue, query) {
    const id = identifier(idValue, "content id");
    const conditions = ["item.content_id <> ?", "item.parent_content_id IS NULL", "item.medium = 'video'", "library_group.archived_at_utc IS NULL"];
    const values = [id];
    appendTermSearch(conditions, values, searchPatterns(query), ["item.title", "library_group.name", "CAST(item.sequence AS CHAR)"]);
    return this.database.prepare(`
      SELECT item.content_id AS id, item.title, item.sequence, library_group.name AS groupName
      FROM content_items AS item JOIN content_groups AS library_group USING (content_group_id)
      WHERE ${conditions.join(" AND ")} ORDER BY item.content_id DESC LIMIT 31
    `).all(...values);
  }

  setDirectorParentSource(idValue, input) {
    const id = identifier(idValue, "content id");
    if (!input || !Object.hasOwn(input, "parentId")) throw new OrganizerInputError("Choose a parent source.");
    const parentId = input.parentId === null ? null : identifier(input.parentId, "parent content id");
    if (parentId === id) throw new OrganizerInputError("Choose a different Library video as the parent source.");
    const clipOrigin = input.selection == null ? null : validateClipOrigin(input.selection);
    if (clipOrigin && (parentId === null || clipOrigin.ranges.length !== 1)) {
      throw new OrganizerInputError("Choose one range from the parent source.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const prior = this.#directorPlanRow(id);
      const previousParentId = prior.parent_content_id == null ? null : Number(prior.parent_content_id);
      const ids = [...new Set([id, parentId, previousParentId].filter((itemId) => itemId !== null))].sort((left, right) => left - right);
      const rows = new Map(ids.map((itemId) => [itemId, itemId === id || itemId === parentId
        ? this.#directorPlanRow(itemId, true) : this.#lockContentRow(itemId)]));
      const child = rows.get(id);
      const parent = rows.get(parentId);
      const storedParentId = child.parent_content_id == null ? null : Number(child.parent_content_id);
      if (storedParentId !== previousParentId) throw new OrganizerInputError("The parent source changed. Reload it before saving.", 409);
      const plan = JSON.parse(child.director_json ?? "null") ?? { version: 1 };
      const current = JSON.stringify([storedParentId, plan.clipOrigin ?? null]);
      const next = JSON.stringify([parentId, clipOrigin]);
      const preservesLegacyRanges = storedParentId === parentId && plan.clipOrigin?.ranges.length > 1
        && next === JSON.stringify([parentId, { ...plan.clipOrigin, ranges: plan.clipOrigin.ranges.slice(0, 1) }]);
      if (current !== next && !preservesLegacyRanges) {
        if (current !== input.version) throw new OrganizerInputError("The parent source changed. Reload it before saving.", 409);
        if (storedParentId !== null && parentId === null) {
          throw new OrganizerInputError("This clip must stay linked to a parent source.", 409);
        }
        if (parent?.parent_content_id != null) {
          throw new OrganizerInputError("Choose an independent video or a parent source.", 409);
        }
        if (parent && (plan.isParentSource === true || this.database.prepare(
          "SELECT content_id FROM content_items WHERE parent_content_id = ? LIMIT 1 FOR UPDATE",
        ).get(id))) {
          throw new OrganizerInputError("This video is already a parent source. See its child clips under Gather sources.", 409);
        }
        if (clipOrigin) {
          if (Number(parent.primary_file_id) !== clipOrigin.fileId) {
            throw new OrganizerInputError("The preview link does not use the parent’s current recording.", 409);
          }
          this.#checkClipOrigin(clipOrigin);
        }
        if (clipOrigin) plan.clipOrigin = clipOrigin;
        else delete plan.clipOrigin;
        const text = JSON.stringify(plan);
        if (Buffer.byteLength(text) > 250_000) throw new OrganizerInputError("Director plan exceeds the saved size limit.");
        const now = new Date().toISOString();
        if (previousParentId !== null && previousParentId !== parentId) this.#retainDirectorParentRole(rows.get(previousParentId), now);
        this.database.prepare("UPDATE content_items SET parent_content_id = ?, director_json = ?, updated_at_utc = ? WHERE content_id = ?")
          .run(parentId, text, now, id);
        this.#activity({
          eventType: "content.director.parent_source_saved", status: "complete",
          name: "Parent source saved",
          subjectType: "content_item", subjectId: id, contentText: null,
          payload: { previousParentId: storedParentId, parentContentId: parentId, clipOrigin },
        });
      }
      const result = this.directorContent(id, { includeOriginal: true });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  directorFiles(idValue) {
    const id = identifier(idValue, "content id");
    const content = this.getContent(id);
    if (!content || content.groupArchivedAtUtc || content.medium !== "video") {
      throw new OrganizerInputError("Library video not found.", 404);
    }
    const { plan } = this.getDirectorPlan(id);
    const { screenFiles, sourceOffsets, audioOrigins, uploadedVideos } = directorMediaClocks(this.database, id, content.primaryFileId, plan);
    return this.database.prepare(`
      SELECT link.file_id, link.file_role, file.title, file.original_filename, file.media_kind, file.byte_size, file.duration_ms
      FROM content_files_join AS link JOIN files AS file USING (file_id)
      WHERE link.content_id = ? AND file.purged_at_utc IS NULL
      ORDER BY link.created_at_utc DESC, link.file_id DESC
    `).all(id).map((row) => ({
      fileId: Number(row.file_id), role: row.file_role, title: row.title, filename: row.original_filename,
      mediaKind: row.media_kind, byteSize: row.byte_size == null ? null : Number(row.byte_size),
      durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
      ...(screenFiles.has(Number(row.file_id)) && { screenCrop: true }),
      ...(uploadedVideos.has(Number(row.file_id)) && { uploadedVideo: true }),
      ...(audioOrigins.has(Number(row.file_id)) && { sourceVideoFileId: audioOrigins.get(Number(row.file_id)) }),
      sourceOffsetMs: sourceOffsets.get(Number(row.file_id)) ?? null,
    }));
  }

  #directorPlanRow(id, lock = false) {
    const row = this.database.prepare(`
      SELECT item.content_id, item.content_group_id, item.content_type, item.parent_content_id,
             item.primary_file_id, item.director_json, COALESCE(item.updated_at_utc, item.created_at_utc) AS version
      FROM content_items AS item
      WHERE item.content_id = ? AND item.medium = 'video'
        AND EXISTS (SELECT 1 FROM content_groups WHERE content_group_id = item.content_group_id AND archived_at_utc IS NULL)
      ${lock ? "FOR UPDATE" : ""}
    `).get(id);
    if (!row) throw new OrganizerInputError("Library video not found.", 404);
    return row;
  }

  #lockContentRow(id) {
    return this.database.prepare(`
      SELECT content_id, parent_content_id, director_json FROM content_items WHERE content_id = ? FOR UPDATE
    `).get(id);
  }

  #retainDirectorParentRole(row, now) {
    const plan = JSON.parse(row.director_json ?? "null") ?? { version: 1 };
    if (plan.isParentSource === true) return;
    this.database.prepare("UPDATE content_items SET director_json = ?, updated_at_utc = ? WHERE content_id = ?")
      .run(JSON.stringify({ ...plan, isParentSource: true }), now, row.content_id);
  }

  getDirectorPlan(idValue) {
    const row = this.#directorPlanRow(identifier(idValue, "content id"));
    return { plan: row.director_json === null ? null : JSON.parse(row.director_json), version: row.version,
      promotedClip: row.parent_content_id != null };
  }

  saveDirectorStudio(idValue, input) {
    const id = identifier(idValue, "content id");
    this.database.exec("START TRANSACTION");
    try {
      const row = this.#directorPlanRow(id, true);
      if (row.version !== input?.version) throw new OrganizerInputError("The Director plan changed. Reload it before saving.", 409);
      const previous = row.director_json === null ? { version: 1 } : JSON.parse(row.director_json);
      const priorStudio = previous.studio ?? { orientation: "landscape", opening: "", credits: "", hook: "", trackIds: [] };
      const scope = input?.scope;
      if (scope != null && scope !== "keyboard") throw new OrganizerInputError("Invalid Director settings scope.");
      const replacesMedia = scope !== "keyboard" && Object.hasOwn(input?.studio ?? {}, "outputFileIds");
      const studio = validateDirectorStudio(scope === "keyboard" ? { ...priorStudio, keyboard: input.studio?.keyboard }
          : { ...input?.studio, outputFileIds: replacesMedia ? input.studio.outputFileIds : priorStudio.outputFileIds,
            keyboard: input?.studio?.keyboard ?? priorStudio.keyboard, cleanup: priorStudio.cleanup });
      if (studio.outputFileIds?.length) {
        const candidates = new Set(this.database.prepare(`
          SELECT file.file_id FROM files AS file JOIN content_files_join AS link USING (file_id)
          WHERE link.content_id = ? AND file.purged_at_utc IS NULL AND file.media_kind IN ('audio', 'video')
        `).all(id).map(({ file_id }) => Number(file_id)));
        const linked = studio.outputFileIds.filter((fileId) => candidates.has(fileId));
        if (replacesMedia && linked.length !== studio.outputFileIds.length) {
          throw new OrganizerInputError("Choose audio and video files attached to this Library item.");
        }
        studio.outputFileIds = linked;
      }
      const available = this.database.prepare(`
        SELECT track_id, track_kind, content_id, file_id, revision,
          COALESCE(JSON_VALUE(track_json, '$.timingRevision'), revision) AS timing_revision
        FROM content_metadata_tracks AS track
        WHERE track.content_id = ? OR track.file_id IN (
          SELECT link.file_id FROM content_files_join AS link JOIN files AS file USING (file_id)
          WHERE link.content_id = ? AND file.purged_at_utc IS NULL
        )
      `).all(id, id);
      const tracks = new Map(available.map((track) => [Number(track.track_id), track]));
      studio.trackIds = studio.trackIds.filter((trackId) => tracks.get(trackId)?.track_kind !== "screen_ocr");
      if (studio.trackIds.some((trackId) => !tracks.has(trackId))) {
        throw new OrganizerInputError("Choose tracks attached to this Library item.");
      }
      if (studio.keyboard) {
        const { trackId, recordingFileId } = studio.keyboard;
        if (tracks.get(trackId)?.track_kind !== "keyboard"
          || (scope === "keyboard" && (recordingFileId !== Number(row.primary_file_id)
            || (studio.keyboard.trackRevision != null && Number(tracks.get(trackId)?.timing_revision) !== studio.keyboard.trackRevision)))
          || !this.database.prepare(`
          SELECT file.file_id FROM files AS file
          JOIN content_files_join AS link USING (file_id)
          WHERE link.content_id = ? AND file.file_id = ? AND link.file_role IN ('primary', 'recording')
            AND file.mime_type = 'video/mp4' AND file.purged_at_utc IS NULL
        `).get(id, recordingFileId)) {
          throw new OrganizerInputError("Choose a keyboard track and an attached recording to align.");
        }
      }
      const text = JSON.stringify({ ...previous, studio });
      if (Buffer.byteLength(text) > 250_000) throw new OrganizerInputError("Director plan exceeds the saved size limit.");
      if (row.director_json !== text) {
        this.database.prepare("UPDATE content_items SET director_json = ?, updated_at_utc = ? WHERE content_id = ?")
          .run(text, new Date().toISOString(), id);
        this.#activity({
          eventType: "content.director.saved", status: "complete", name: scope === "keyboard" ? "Keyboard alignment saved" : "Director setup saved",
          subjectType: "content_item", subjectId: id, contentText: null,
          payload: { trackIds: studio.trackIds, outputFileIds: studio.outputFileIds },
        });
      }
      const result = this.getDirectorPlan(id);
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  saveDirectorPlan(idValue, input) {
    const id = identifier(idValue, "content id");
    this.database.exec("START TRANSACTION");
    try {
      const row = this.#directorPlanRow(id, true);
      if (row.version !== input?.version) throw new OrganizerInputError("The Library video changed. Reload the Director plan.", 409);
      const saved = row.director_json == null ? null : JSON.parse(row.director_json);
      const child = row.parent_content_id !== null && Boolean(saved?.id && !saved.clipOrigin && saved.source);
      const text = validateDirectorPlan({ ...input.plan, ...(saved?.clipOrigin && saved.id && { id: saved.id }),
        ...(saved?.studio && { studio: saved.studio }), videoSources: saved?.videoSources,
        clipOrigin: saved?.clipOrigin, isParentSource: saved?.isParentSource === true ? true : undefined }, { child });
      const source = input.plan.source;
      if (child && saved) {
        if (saved.id !== input.plan.id || (saved.source && !directorSourceMatches(saved.source, source))) {
          throw new OrganizerInputError("Keep the promoted clip’s original source and range.");
        }
      }
      if (input.plan.clips?.length) {
        if (row.parent_content_id != null) throw new OrganizerInputError("Save clip drafts on the original Library video.");
        const promotedIds = new Set(this.database.prepare(`
          SELECT JSON_UNQUOTE(JSON_EXTRACT(director_json, '$.id')) AS clip_id
          FROM content_items WHERE parent_content_id = ?
        `).all(id).map(({ clip_id }) => clip_id));
        if (input.plan.clips.some((clip) => promotedIds.has(clip.id))) {
          throw new OrganizerInputError("Reload the Director plan. A clip in this draft has already been promoted.", 409);
        }
      }
      const file = this.database.prepare(`
        SELECT file_id, duration_ms FROM files WHERE file_id = ? AND media_kind = 'video'
          AND mime_type = 'video/mp4' AND purged_at_utc IS NULL AND (file_id = ? OR EXISTS (
            SELECT 1 FROM content_files_join WHERE content_id = ? AND file_id = files.file_id
              AND file_role IN ('primary', 'recording')
          ))
      `).get(source.fileId, row.primary_file_id, id);
      if (!file || (file.duration_ms != null && Number(file.duration_ms) < source.endMs)) {
        throw new OrganizerInputError("The plan range must use an attached recording and end within its playback duration.");
      }
      if (row.director_json !== text) {
        this.database.prepare("UPDATE content_items SET director_json = ?, updated_at_utc = ? WHERE content_id = ?")
          .run(text, new Date().toISOString(), id);
        this.#activity({
          eventType: "content.director.saved", status: "complete", name: "Director plan saved",
          subjectType: "content_item", subjectId: id, contentText: null, payload: { sourceFileId: source.fileId },
        });
      }
      const result = this.getDirectorPlan(id);
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  #checkClipOrigin({ fileId, ranges }) {
    const file = this.database.prepare(`
      SELECT duration_ms FROM files WHERE file_id = ? AND media_kind = 'video' AND purged_at_utc IS NULL FOR UPDATE
    `).get(fileId);
    if (!file) throw new OrganizerInputError("The clip’s source recording is no longer available.", 409);
    if (file.duration_ms != null && ranges.some(({ endMs }) => endMs > Number(file.duration_ms))) {
      throw new OrganizerInputError("The clip ranges must fit within the original recording.");
    }
  }

  promoteDirectorClip(idValue, input) {
    const id = identifier(idValue, "content id");
    const clipId = requiredText(input?.clipId, "clip ID", 80);
    const selection = input?.selection == null ? null : validateClipOrigin(input.selection);
    if (selection && !/^[a-f0-9-]{36}$/u.test(clipId)) throw new OrganizerInputError("Invalid clip request ID.");
    this.database.exec("START TRANSACTION");
    try {
      const parent = this.#directorPlanRow(id, true);
      if (parent.parent_content_id !== null) throw new OrganizerInputError("Promote clips from the original Library video.", 409);
      const existing = this.database.prepare(`
        SELECT content_id FROM content_items WHERE parent_content_id = ?
          AND JSON_UNQUOTE(JSON_EXTRACT(director_json, '$.id')) = ? LIMIT 1
      `).get(id, clipId);
      if (existing) {
        const result = this.getContent(existing.content_id);
        this.database.exec("COMMIT");
        return result;
      }
      if (!selection && parent.version !== input?.version) throw new OrganizerInputError("The Library video changed. Reload the Director plan.", 409);
      const plan = parent.director_json == null ? null : JSON.parse(parent.director_json);
      const draft = selection ? null : plan?.clips?.find(({ id: draftId }) => draftId === clipId);
      if (!selection && !draft) throw new OrganizerInputError("Clip draft not found.", 404);
      if (selection && selection.fileId !== Number(parent.primary_file_id)) {
        throw new OrganizerInputError("The original recording changed. Reopen the clip preview.", 409);
      }
      const selected = selection ?? validateClipOrigin({ fileId: draft.source.fileId, ranges: [draft.source] });
      const [range, ...additionalRanges] = selected.ranges;
      const clipOrigin = { fileId: selected.fileId, ranges: [range] };
      const description = additionalRanges.map(({ startMs, endMs }) =>
        `#director/${id}?at=${startMs}&out=${endMs}&source=${selected.fileId}`).join("\n") || null;
      const title = requiredText(selection ? input.title : draft.title, "Clip title", 200);
      const clipText = JSON.stringify({ version: 1, id: clipId, clipOrigin });
      const group = this.database.prepare(`
        SELECT uses_sequence FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL FOR UPDATE
      `).get(parent.content_group_id);
      if (!group) throw new OrganizerInputError("Content group not found.", 404);
      let sequence = optionalPositiveInteger(input?.sequence, "sequence");
      if (sequence === null && group.uses_sequence) {
        const { current } = this.database.prepare("SELECT MAX(sequence) AS current FROM content_items WHERE content_group_id = ?")
          .get(parent.content_group_id);
        sequence = optionalPositiveInteger(Number(current ?? 0) + 1, "sequence");
      }
      if (sequence === null) throw new OrganizerInputError("Choose a sequence number for this Library group.");
      this.#checkClipOrigin(selected);
      const durationMs = range.endMs - range.startMs;
      const now = new Date().toISOString();
      const result = this.database.prepare(`
        INSERT INTO content_items (content_group_id, sequence, content_type, title, content_host, parent_content_id,
          director_json, created_at_utc, medium, video_duration_ms, description)
        VALUES (?, ?, ?, ?, 'none', ?, ?, ?, 'video', ?, ?)
      `).run(parent.content_group_id, sequence, parent.content_type, title, id, clipText, now, durationMs, description);
      const childId = Number(result.lastInsertRowid);
      if (draft) {
        const remaining = { ...plan, clips: plan.clips.filter(({ id: draftId }) => draftId !== clipId) };
        this.database.prepare("UPDATE content_items SET director_json = ?, updated_at_utc = ? WHERE content_id = ?")
          .run(validateDirectorPlan(remaining), now, id);
      }
      const eventId = this.#activity({
        eventType: "content.director.clip_promoted", status: "complete", name: "Clip promoted to Library",
        subjectType: "content_item", subjectId: childId, contentText: title,
        payload: { parentContentId: id, clipId, clipOrigin, sequence, description },
      });
      this.database.prepare("UPDATE content_items SET source_event_id = ? WHERE content_id = ?").run(eventId, childId);
      const child = this.getContent(childId);
      this.database.exec("COMMIT");
      return child;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error.code === "ER_DUP_ENTRY" || String(error.message).includes("content_items_group_sequence")) {
        throw new OrganizerInputError("That sequence is already used in this content group.", 409);
      }
      throw error;
    }
  }

  attachVideoSource(idValue, input, bucket, role) {
    const id = identifier(idValue, "content id");
    const fileId = identifier(input?.fileId, "file id");
    const recording = role === "recording";
    const durationMs = input?.durationMs;
    if (recording && durationMs != null && (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > dayMilliseconds)) {
      throw new OrganizerInputError("Recording duration must be between one millisecond and 24 hours.");
    }
    if (!recording && role !== "keyboard_capture") throw new OrganizerInputError("Invalid source role.");
    const expected = input?.previousFileId === null ? null : identifier(input?.previousFileId, "previous file id");
    this.database.exec("START TRANSACTION");
    try {
      this.database.prepare("SELECT content_id FROM content_items WHERE content_id = ? FOR UPDATE").get(id);
      const content = this.getContent(id);
      if (!content || content.groupArchivedAtUtc || content.medium !== "video") {
        throw new OrganizerInputError("Library video not found.", 404);
      }
      const file = this.database.prepare(`
        SELECT file_id FROM files WHERE file_id = ? AND media_kind = ? AND mime_type = ?
          AND storage_provider = 'r2' AND storage_bucket = ? AND purged_at_utc IS NULL
      `).get(fileId, recording ? "video" : "document", recording ? "video/mp4" : "application/x-ndjson", bucket);
      if (!file) throw new OrganizerInputError(recording ? "Uploaded MP4 not found." : "Uploaded keyboard log not found.", 404);
      const linked = this.database.prepare(`
        SELECT file_id FROM content_files_join WHERE content_id = ? AND file_role = ? AND file_id = ?
      `).get(id, role, fileId);
      const previous = recording ? content.primaryFileId : this.database.prepare(`
        SELECT file_id FROM content_files_join WHERE content_id = ? AND file_role = 'keyboard_capture'
      `).get(id)?.file_id ?? null;
      const previousId = previous == null ? null : Number(previous);
      if (previousId !== fileId && previousId !== expected) {
        throw new OrganizerInputError("The attached file changed. Reopen Upload content and try again.", 409);
      }
      if (previousId !== fileId && recording) {
        this.database.prepare("UPDATE content_items SET primary_file_id = ?, updated_at_utc = ? WHERE content_id = ?")
          .run(fileId, new Date().toISOString(), id);
      }
      if (recording && durationMs != null) {
        this.database.prepare("UPDATE files SET duration_ms = ? WHERE file_id = ? AND duration_ms IS NULL").run(durationMs, fileId);
      }
      if (previousId !== fileId && !recording) {
        this.database.prepare("DELETE FROM content_files_join WHERE content_id = ? AND file_role = 'keyboard_capture'").run(id);
      }
      linkContentFile(this.database, id, fileId, role);
      if (previousId !== fileId || !linked) {
        this.#activity({
          eventType: recording ? "content.recording.attached" : "content.keyboard.attached",
          status: "complete", name: recording ? "Video recording attached" : "Keyboard log attached",
          subjectType: "content_item", subjectId: id, contentText: content.title, payload: { fileId, role, previousFileId: previousId },
        });
      }
      this.database.exec("COMMIT");
      return { fileId };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  setDirectorVideoSource(idValue, input, bucket) {
    const id = identifier(idValue, "content id");
    const fileId = identifier(input?.fileId, "file id");
    const { action, classification } = input;
    if (!["face", "screen", "clock", "offset", "classify"].includes(action)) throw new OrganizerInputError("Choose a video source action.");
    const adding = action === "face" || action === "screen";
    const classifying = action === "classify";
    if (classifying && !["recording", "face", "screen"].includes(classification)) {
      throw new OrganizerInputError("Choose Recording, Face video, or Screen capture.");
    }
    const expectedClock = adding ? null
      : input.recordingFileId === null ? null : identifier(input.recordingFileId, "current clock file id");
    this.database.exec("START TRANSACTION");
    try {
      const row = this.#directorPlanRow(id, true);
      const recordingId = row.primary_file_id == null ? null : Number(row.primary_file_id);
      const file = this.database.prepare(`
        SELECT file_id, duration_ms FROM files WHERE file_id = ? AND media_kind = 'video' AND mime_type = 'video/mp4'
          AND storage_provider = 'r2' AND storage_bucket = ? AND purged_at_utc IS NULL
      `).get(fileId, bucket);
      if (!file) throw new OrganizerInputError("Choose an uploaded MP4.", 404);
      const linked = this.database.prepare(`
        SELECT 1 FROM content_files_join WHERE content_id = ? AND file_id = ?
          AND file_role IN ('primary', 'recording', 'face_crop')
      `).get(id, fileId);
      if (!adding && !linked && fileId !== recordingId) throw new OrganizerInputError("Choose a video attached to this item.", 404);
      if (action === "clock" && fileId === recordingId) {
        this.database.exec("COMMIT");
        return { fileId, recordingId };
      }
      if (!adding && expectedClock !== recordingId) throw new OrganizerInputError("The master clock changed. Reload the sources.", 409);
      const plan = row.director_json == null ? { version: 1 } : JSON.parse(row.director_json);
      const sources = directorVideoSettings(plan);
      let linksChanged = false;
      if (adding) {
        const { durationMs, width, height } = input;
        if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > dayMilliseconds
          || ![width, height].every((value) => Number.isSafeInteger(value) && value > 0 && value <= 8192)) {
          throw new OrganizerInputError("Read the MP4 duration and frame dimensions before attaching it.");
        }
        linkContentFile(this.database, id, fileId, "face_crop");
        this.database.prepare(`
          UPDATE files SET duration_ms = COALESCE(duration_ms, ?), width = COALESCE(width, ?), height = COALESCE(height, ?)
          WHERE file_id = ?
        `).run(durationMs, width, height, fileId);
        sources.roles[fileId] = action;
      } else if (action === "clock") {
        linkContentFile(this.database, id, fileId, "recording");
      } else if (classifying) {
        const role = classification === "recording" ? "recording" : "face_crop";
        linkContentFile(this.database, id, fileId, role);
        const result = this.database.prepare(`
          DELETE FROM content_files_join WHERE content_id = ? AND file_id = ?
            AND file_role IN ('primary', 'recording', 'face_crop') AND file_role <> ?
        `).run(id, fileId, role);
        linksChanged = !linked || result.changes > 0;
        sources.roles[fileId] = classification;
      } else {
        const { offsetMs } = input;
        if (!recordingId || fileId === recordingId || !Number.isSafeInteger(offsetMs) || Math.abs(offsetMs) > dayMilliseconds) {
          throw new OrganizerInputError("Enter the time where this video starts relative to the master clock.");
        }
        sources.offsets = sources.offsets.filter((entry) => !((entry.fileId === fileId && entry.recordingFileId === recordingId)
          || (entry.fileId === recordingId && entry.recordingFileId === fileId)));
        sources.offsets.push({ fileId, recordingFileId: recordingId, offsetMs });
      }
      if (action === "offset" || classifying) {
        const cleanup = plan.studio?.cleanup;
        if (cleanup?.recordingFileId === recordingId) {
          const { screenFiles, sourceOffsets } = directorMediaClocks(this.database, id, recordingId, { videoSources: sources });
          const screensByTrack = new Map(this.database.prepare(`
            SELECT track.track_id, track.file_id FROM content_metadata_tracks AS track
            JOIN content_files_join AS link ON link.file_id = track.file_id
            WHERE link.content_id = ? AND track.track_kind = 'screen_ocr' AND track.analysis_first_frame = 0
          `).all(id).map((track) => [Number(track.track_id), Number(track.file_id)]));
          for (const track of cleanup.transcripts) {
            for (const placement of track.placements) {
              const evidence = placement.evidence;
              if (evidence?.kind !== "screen") continue;
              const screenId = screensByTrack.get(evidence.trackId);
              if (screenFiles.has(screenId) && sourceOffsets.get(screenId) === evidence.screenOffsetMs) continue;
              placement.evidence = null;
              if (!placement.reviewed) placement.sourceUs = null;
            }
          }
        }
      }
      let nextRecordingId = recordingId;
      if (action === "clock") nextRecordingId = fileId;
      if (classifying && classification !== "recording" && fileId === recordingId) nextRecordingId = null;
      const text = JSON.stringify({ ...plan, videoSources: sources });
      if (Buffer.byteLength(text) > 250_000) throw new OrganizerInputError("Director plan exceeds the saved size limit.");
      const changed = linksChanged || nextRecordingId !== recordingId || text !== row.director_json;
      if (changed) {
        this.database.prepare(`
          UPDATE content_items SET primary_file_id = ?, director_json = ?, updated_at_utc = ? WHERE content_id = ?
        `).run(nextRecordingId, text, new Date().toISOString(), id);
        this.#activity({ eventType: "content.director.video_source", status: "complete",
          name: adding ? `Uploaded ${action} video attached` : action === "clock" ? "Master clock selected"
            : classifying ? "Video source classification saved" : "Video clock offset saved",
          subjectType: "content_item", subjectId: id, contentText: null,
          payload: { fileId, recordingId: nextRecordingId, ...(classifying && { classification }),
            ...(action === "offset" && { offsetMs: input.offsetMs }) } });
      }
      this.database.exec("COMMIT");
      return { fileId, recordingId: nextRecordingId };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  removeDirectorFile(idValue, fileValue, expectedClock) {
    const id = identifier(idValue, "content id");
    const fileId = identifier(fileValue, "file id");
    const expected = expectedClock === null ? null : identifier(expectedClock, "current clock file id");
    this.database.exec("START TRANSACTION");
    try {
      const row = this.#directorPlanRow(id, true);
      const clock = row.primary_file_id == null ? null : Number(row.primary_file_id);
      const links = this.database.prepare("SELECT file_role FROM content_files_join WHERE content_id = ? AND file_id = ?").all(id, fileId);
      if (!links.length && clock !== fileId) {
        this.database.exec("COMMIT");
        return { fileId, recordingId: clock };
      }
      if (clock !== expected) throw new OrganizerInputError("The master clock changed. Reload Director before deleting this source.", 409);
      const plan = row.director_json == null ? null : JSON.parse(row.director_json);
      if (plan?.source?.fileId === fileId || plan?.clips?.some(({ source }) => source?.fileId === fileId)) {
        throw new OrganizerInputError("This file is used by a saved video or clip plan.", 409);
      }
      if (this.database.prepare(`
        SELECT video_job_id FROM video_jobs WHERE content_id = ? AND status IN ('queued', 'preparing', 'rendering')
          AND (? IN (JSON_VALUE(input_json, '$.sourceFileId'), JSON_VALUE(input_json, '$.screenFileId'),
            JSON_VALUE(input_json, '$.audioFileId'), JSON_VALUE(input_json, '$.audioSource.fileId'),
            JSON_VALUE(input_json, '$.keyboardSync.audioFileId'), JSON_VALUE(input_json, '$.voiceFileId'))
            OR JSON_CONTAINS(JSON_EXTRACT(input_json, '$.outputFileIds'), JSON_ARRAY(?))
            OR JSON_VALUE(input_json, '$.keyboardSync.trackId') IN (SELECT track_id FROM content_metadata_tracks WHERE file_id = ?))
        LIMIT 1
      `).get(id, fileId, fileId, fileId)) throw new OrganizerInputError("Wait for processing of this source to finish before deleting it.", 409);
      const recordingId = clock === fileId ? null : clock;
      this.database.prepare("DELETE FROM content_files_join WHERE content_id = ? AND file_id = ?").run(id, fileId);
      if (plan) {
        const studio = plan.studio;
        if (studio?.keyboard?.recordingFileId === fileId) delete studio.keyboard;
        if (studio?.cleanup?.recordingFileId === fileId) delete studio.cleanup;
        if (studio?.outputFileIds?.includes(fileId)) studio.outputFileIds = studio.outputFileIds.filter((id) => id !== fileId);
        for (const track of this.database.prepare("SELECT track_id FROM content_metadata_tracks WHERE file_id = ?").all(fileId)) {
          removeDirectorTrackReferences(plan, Number(track.track_id));
        }
        if (plan.videoSources) {
          const settings = directorVideoSettings(plan);
          delete settings.roles[fileId];
          settings.offsets = settings.offsets.filter((entry) => entry.fileId !== fileId && entry.recordingFileId !== fileId);
          plan.videoSources = settings;
        }
      }
      this.database.prepare("UPDATE content_items SET primary_file_id = ?, director_json = ?, updated_at_utc = ? WHERE content_id = ?")
        .run(recordingId, plan == null ? null : JSON.stringify(plan), new Date().toISOString(), id);
      this.#activity({ eventType: "content.director.file_removed", status: "complete", name: "Source removed from Director",
        subjectType: "content_item", subjectId: id, contentText: null, payload: { fileId, recordingId } });
      this.database.exec("COMMIT");
      return { fileId, recordingId };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  updateContent(idValue, input) {
    const id = identifier(idValue, "content id");
    if (typeof input?.version !== "string" || !input.version) {
      throw new OrganizerInputError("version is required when updating content.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const before = this.getContent(id);
      if (!before) throw new OrganizerInputError("Content not found.", 404);
      const after = {
        ...before,
        groupId: input.groupId === undefined ? before.groupId : identifier(input.groupId, "content group id"),
        sequence: input.sequence === undefined ? before.sequence : optionalPositiveInteger(input.sequence, "sequence"),
        ...contentClassification(input, before),
        title: input.title === undefined ? before.title : requiredText(input.title, "title", 10_000),
        transcript: input.transcript === undefined ? before.transcript : optionalText(input.transcript, "transcript", 1_000_000),
        description: input.description === undefined ? before.description : optionalText(input.description, "description", 1_000_000),
        publishedAtUtc: input.publishedAtUtc === undefined ? before.publishedAtUtc : isoDateTime(input.publishedAtUtc, "publishedAtUtc", { required: true }),
        contentHost: input.contentHost === undefined ? before.contentHost : enumValue(input.contentHost, contentHosts, "contentHost", before.contentHost),
        contentStatus: input.contentStatus === undefined ? before.contentStatus : enumValue(input.contentStatus, contentStatuses, "contentStatus", before.contentStatus),
        contentUrl: input.contentUrl === undefined ? before.contentUrl : httpUrl(input.contentUrl, "contentUrl"),
      };
      const destinationGroup = this.database.prepare(
        "SELECT uses_sequence FROM content_groups WHERE content_group_id = ? AND archived_at_utc IS NULL",
      ).get(after.groupId);
      if (!destinationGroup) throw new OrganizerInputError("Content group not found.", 404);
      if (after.sequence === null && destinationGroup.uses_sequence) {
        const maximumSequence = this.database.prepare(`
          SELECT MAX(sequence) AS value
          FROM content_items
          WHERE content_group_id = ? AND content_id <> ?
        `).get(after.groupId, id).value;
        after.sequence = optionalPositiveInteger(Number(maximumSequence ?? 0) + 1, "sequence");
      }
      const changes = changedFields(before, after, [
        "groupId", "sequence", "contentType", "title", "transcript", "description",
        "publishedAtUtc", "contentHost", "contentStatus", "contentUrl", "medium", "videoDurationOverrideMs",
      ]);
      const tagNames = ["tags", "addTags", "removeTags"].some((field) => Object.hasOwn(input, field)) ? this.#contentTagNames() : null;
      const tags = contentTagChanges(before.tags, input, changes, tagNames);
      if (Object.keys(changes).length === 0) {
        this.database.exec("COMMIT");
        return before;
      }
      const now = new Date().toISOString();
      const result = this.database.prepare(`
        UPDATE content_items
        SET content_group_id = ?, sequence = ?, content_type = ?, title = ?,
            transcript = ?, description = ?, published_at_utc = ?, content_host = ?,
            content_status = ?, content_url = ?, updated_at_utc = ?, medium = ?, video_duration_ms = ?
        WHERE content_id = ? AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(
        after.groupId, after.sequence, after.contentType, after.title, after.transcript,
        after.description, after.publishedAtUtc, after.contentHost, after.contentStatus,
        after.contentUrl, now, after.medium, after.videoDurationOverrideMs, id, input.version,
      );
      if (result.changes !== 1) {
        throw new OrganizerInputError("This content changed while you were saving it. Refresh and try again.", 409);
      }
      if (changes.tags) this.#saveContentTags(id, tags);
      const updated = this.getContent(id);
      this.#activity({
        eventType: "content.updated", status: "complete", name: "Content updated",
        subjectType: "content_item", subjectId: id, contentText: updated.title, payload: { changes },
      });
      this.database.exec("COMMIT");
      return updated;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("content_items.content_group_id, content_items.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this content group.", 409);
      }
      throw error;
    }
  }

  deleteContent(idValue, input) {
    const id = identifier(idValue, "content id");
    if (typeof input?.version !== "string" || !input.version) {
      throw new OrganizerInputError("version is required when deleting content.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const before = this.getContent(id);
      if (!before) throw new OrganizerInputError("Content not found.", 404);
      const ids = [...new Set([id, ...(before.parentContentId == null ? [] : [before.parentContentId])])].sort((left, right) => left - right);
      const rows = new Map(ids.map((itemId) => [itemId, this.#lockContentRow(itemId)]));
      const current = rows.get(id);
      if (!current || (current.parent_content_id == null ? null : Number(current.parent_content_id)) !== before.parentContentId) {
        throw new OrganizerInputError("This content changed before it could be deleted. Refresh and try again.", 409);
      }
      if (this.database.prepare("SELECT 1 FROM content_items WHERE parent_content_id = ? LIMIT 1 FOR UPDATE").get(id)) {
        throw new OrganizerInputError("This Library item is the parent of one or more clips.", 409);
      }
      const result = this.database.prepare(`
        DELETE FROM content_items
        WHERE content_id = ? AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(id, input.version);
      if (result.changes !== 1) {
        throw new OrganizerInputError("This content changed before it could be deleted. Refresh and try again.", 409);
      }
      if (before.parentContentId !== null) this.#retainDirectorParentRole(rows.get(before.parentContentId), new Date().toISOString());
      this.#activity({
        eventType: "content.deleted", status: "complete", name: "Content deleted",
        subjectType: "content_item", subjectId: id, contentText: before.title,
        payload: { contentId: id, groupId: before.groupId, sequence: before.sequence },
      });
      this.database.exec("COMMIT");
      return { deleted: before };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  listJournalTrackers({
    groupId = null,
    includeArchived = false,
    limit = 200,
    query = null,
    timeZone: timeZoneValue = null,
    localDate = null,
  } = {}) {
    const conditions = [];
    const values = [];
    if (!includeArchived) {
      conditions.push("tracker.archived_at_utc IS NULL");
      conditions.push("journal_group.archived_at_utc IS NULL");
    }
    if (groupId != null && groupId !== "") {
      conditions.push("tracker.journal_group_id = ?");
      values.push(identifier(groupId, "journal group id"));
    }
    appendTermSearch(conditions, values, searchPatterns(query), [
      "tracker.name", "tracker.unit", "journal_group.name",
    ]);
    const boundedLimit = integer(limit, "limit", { fallback: 200, minimum: 1, maximum: 500 });
    const trackerRows = this.database.prepare(`
      SELECT tracker.*, journal_group.name AS group_name,
             journal_group.archived_at_utc AS group_archived_at_utc,
             COUNT(entry.journal_entry_id) AS entry_count,
             MAX(entry.occurred_at_utc) AS last_recorded_at_utc
      FROM journal2_trackers AS tracker
      JOIN journal1_groups AS journal_group USING (journal_group_id)
      LEFT JOIN journal3_entries AS entry USING (tracker_id)
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      GROUP BY tracker.tracker_id
      ORDER BY journal_group.name, tracker.name
      LIMIT ?
    `).all(...values, boundedLimit);
    if (trackerRows.length === 0) return [];

    const averageTimeZone = timeZone(timeZoneValue) ?? defaultCalendarTimeZone;
    const asOfDate = localDate == null || localDate === ""
      ? dateKeyFromParts(zonedParts(new Date(), averageTimeZone))
      : calendarDate(localDate);
    const trackerIds = trackerRows.map(({ tracker_id: trackerId }) => trackerId);
    const placeholders = trackerIds.map(() => "?").join(", ");
    const numericRows = this.database.prepare(`
      SELECT tracker_id, number_value, content_text, occurred_at_utc
      FROM journal3_entries
      WHERE number_value IS NOT NULL
        AND tracker_id IN (${placeholders})
      ORDER BY occurred_at_utc
    `).all(...trackerIds);
    const loggedRows = this.database.prepare(`
      SELECT tracker_id, occurred_at_utc
      FROM journal3_entries
      WHERE tracker_id IN (${placeholders})
      ORDER BY occurred_at_utc
    `).all(...trackerIds);
    const averagesByTracker = dailyNumericAverages(numericRows, { averageTimeZone, asOfDate });
    const numericHistoryByTracker = new Map();
    for (const row of numericRows) {
      const history = numericHistoryByTracker.get(row.tracker_id) ?? [];
      history.push({
        occurredAtUtc: row.occurred_at_utc,
        value: Number(row.number_value),
        contentText: row.content_text,
      });
      numericHistoryByTracker.set(row.tracker_id, history);
    }
    const loggedDatesByTracker = new Map();
    for (const row of loggedRows) {
      const occurredAt = new Date(row.occurred_at_utc);
      if (!Number.isFinite(occurredAt.getTime())) continue;
      const dateKey = dateKeyFromParts(zonedParts(occurredAt, averageTimeZone));
      const dates = loggedDatesByTracker.get(row.tracker_id) ?? new Set();
      dates.add(dateKey);
      loggedDatesByTracker.set(row.tracker_id, dates);
    }
    const emptyAverages = {
      sevenDay: { value: null, dayCount: 0 },
      oneYear: { value: null, dayCount: 0 },
      allTime: { value: null, dayCount: 0 },
    };
    return trackerRows.map((row) => {
      const loggedDates = [...(loggedDatesByTracker.get(row.tracker_id) ?? [])].sort();
      return {
        ...publicJournalTracker(row),
        numericAverages: averagesByTracker.get(row.tracker_id) ?? emptyAverages,
        numericHistory: numericHistoryByTracker.get(row.tracker_id) ?? [],
        loggedDates,
        ...loggingStreaks(loggedDates, asOfDate),
      };
    });
  }

  listJournalGroups({ includeArchived = false } = {}) {
    return this.database.prepare(`
      SELECT journal_group.*,
             COUNT(DISTINCT tracker.tracker_id) AS tracker_count,
             COUNT(entry.journal_entry_id) AS entry_count
      FROM journal1_groups AS journal_group
      LEFT JOIN journal2_trackers AS tracker USING (journal_group_id)
      LEFT JOIN journal3_entries AS entry USING (tracker_id)
      ${includeArchived ? "" : "WHERE journal_group.archived_at_utc IS NULL"}
      GROUP BY journal_group.journal_group_id
      ORDER BY journal_group.name, journal_group.journal_group_id
    `).all().map(publicJournalGroup);
  }

  createJournalTracker(input) {
    const name = requiredText(input?.name, "name", 200);
    const unit = requiredText(input?.unit, "unit", 100);
    if (unit.toLowerCase() === "set me") {
      throw new OrganizerInputError("New journal trackers require a real canonical unit, not set me.");
    }
    const groupId = input?.groupId == null || input.groupId === ""
      ? null
      : identifier(input.groupId, "journal group id");
    const groupName = groupId === null ? requiredText(input?.groupName, "groupName", 200) : null;
    const now = new Date().toISOString();

    this.database.exec("START TRANSACTION");
    try {
      const existingTracker = this.database.prepare(
        "SELECT tracker_id, name FROM journal2_trackers WHERE name = ?",
      ).get(name);
      if (existingTracker) {
        throw new OrganizerInputError(
          `A journal tracker named ${existingTracker.name} already exists.`,
          409,
        );
      }

      let group;
      if (groupId !== null) {
        group = this.database.prepare(`
          SELECT * FROM journal1_groups
          WHERE journal_group_id = ? AND archived_at_utc IS NULL
        `).get(groupId);
        if (!group) throw new OrganizerInputError("Journal group not found.", 404);
      } else {
        group = this.database.prepare("SELECT * FROM journal1_groups WHERE name = ?").get(groupName);
        if (group) {
          const message = group.archived_at_utc == null
            ? "That journal group already exists; select it from the group list."
            : "That journal group is archived.";
          throw new OrganizerInputError(message, 409);
        }
        const insertedGroup = this.database.prepare(`
          INSERT INTO journal1_groups (name, updated_at_utc) VALUES (?, ?)
        `).run(groupName, now);
        group = this.database.prepare(
          "SELECT * FROM journal1_groups WHERE journal_group_id = ?",
        ).get(Number(insertedGroup.lastInsertRowid));
      }

      const insertedTracker = this.database.prepare(`
        INSERT INTO journal2_trackers (journal_group_id, name, unit, updated_at_utc)
        VALUES (?, ?, ?, ?)
      `).run(group.journal_group_id, name, unit, now);
      const trackerId = Number(insertedTracker.lastInsertRowid);
      const tracker = publicJournalTracker(this.database.prepare(`
        SELECT tracker.*, journal_group.name AS group_name,
               journal_group.archived_at_utc AS group_archived_at_utc,
               0 AS entry_count, NULL AS last_recorded_at_utc
        FROM journal2_trackers AS tracker
        JOIN journal1_groups AS journal_group USING (journal_group_id)
        WHERE tracker.tracker_id = ?
      `).get(trackerId));
      this.#activity({
        eventType: "personal_journal_tracker.created",
        status: "complete",
        name: "Personal journal tracker created",
        subjectType: "tracker",
        subjectId: tracker.id,
        contentText: tracker.name,
        payload: { tracker },
      });
      this.database.exec("COMMIT");
      return tracker;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("A journal tracker or group with that name already exists.", 409);
      }
      throw error;
    }
  }

  listJournalEntries({ trackerId = null, groupId = null, limit = 200, query = null } = {}) {
    const conditions = [];
    const values = [];
    if (trackerId != null && trackerId !== "") {
      conditions.push("entry.tracker_id = ?");
      values.push(identifier(trackerId, "tracker id"));
    }
    if (groupId != null && groupId !== "") {
      conditions.push("tracker.journal_group_id = ?");
      values.push(identifier(groupId, "journal group id"));
    }
    appendTermSearch(conditions, values, searchPatterns(query), [
      "entry.content_text", "CAST(entry.number_value AS CHAR)", "tracker.name", "tracker.unit", "journal_group.name",
    ]);
    const boundedLimit = integer(limit, "limit", { fallback: 200, minimum: 1, maximum: 500 });
    return this.database.prepare(`
      SELECT entry.*, tracker.name AS tracker_name, tracker.journal_group_id,
             tracker.unit AS tracker_unit,
             journal_group.name AS group_name
      FROM journal3_entries AS entry
      JOIN journal2_trackers AS tracker USING (tracker_id)
      JOIN journal1_groups AS journal_group USING (journal_group_id)
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      ORDER BY entry.occurred_at_utc DESC, entry.journal_entry_id DESC
      LIMIT ?
    `).all(...values, boundedLimit).map(publicJournalEntry);
  }

  renameJournalGroup(idValue, input) {
    const id = identifier(idValue, "journal group id");
    this.database.exec("START TRANSACTION");
    try {
      const result = renameJournalGroup(this.database, { groupId: id, newName: input?.name });
      this.#activity({
        eventType: "personal_journal_group.renamed",
        status: "complete",
        name: "Personal journal group renamed",
        subjectType: "journal_group",
        subjectId: id,
        contentText: `${result.group.previousName} → ${result.group.name}`,
        payload: result,
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  createJournalEntry(input) {
    const trackerId = input?.trackerId == null || input.trackerId === ""
      ? null
      : identifier(input.trackerId, "tracker id");
    const trackerName = trackerId == null ? requiredText(input?.trackerName, "trackerName", 200) : null;
    const groupName = optionalText(input?.groupName, "groupName", 200) ?? "General";
    const contentText = optionalText(input?.contentText, "contentText", 10_000);
    const numberValue = optionalFiniteNumber(input?.numberValue, "numberValue");
    if (contentText === null && numberValue === null) {
      throw new OrganizerInputError("Journal entries require text, a number, or both.");
    }
    const trackerUnit = optionalText(input?.trackerUnit, "trackerUnit", 100);
    const occurredAtUtc = isoDateTime(
      input?.occurredAtUtc ?? new Date().toISOString(),
      "occurredAtUtc",
      { required: true },
    );
    const now = new Date().toISOString();

    this.database.exec("START TRANSACTION");
    try {
      let tracker = trackerId == null
        ? this.database.prepare(`
          SELECT tracker.*, journal_group.name AS group_name,
                 journal_group.archived_at_utc AS group_archived_at_utc
          FROM journal2_trackers AS tracker
          JOIN journal1_groups AS journal_group USING (journal_group_id)
          WHERE tracker.name = ?
        `).get(trackerName)
        : this.database.prepare(`
          SELECT tracker.*, journal_group.name AS group_name,
                 journal_group.archived_at_utc AS group_archived_at_utc
          FROM journal2_trackers AS tracker
          JOIN journal1_groups AS journal_group USING (journal_group_id)
          WHERE tracker.tracker_id = ?
        `).get(trackerId);

      if (!tracker) {
        if (trackerId !== null) throw new OrganizerInputError("Tracker not found.", 404);
        if (trackerUnit === null) throw new OrganizerInputError("New trackers require a canonical unit.");
        let group = this.database.prepare(
          "SELECT * FROM journal1_groups WHERE name = ?",
        ).get(groupName);
        if (!group) {
          group = this.database.prepare(`
            INSERT INTO journal1_groups (name, updated_at_utc) VALUES (?, ?) RETURNING *
          `).get(groupName, now);
        } else if (group.archived_at_utc !== null) {
          group = this.database.prepare(`
            UPDATE journal1_groups SET archived_at_utc = NULL, updated_at_utc = ?
            WHERE journal_group_id = ? RETURNING *
          `).get(now, group.journal_group_id);
        }
        const created = this.database.prepare(`
          INSERT INTO journal2_trackers (journal_group_id, name, unit, updated_at_utc)
          VALUES (?, ?, ?, ?) RETURNING *
        `).get(group.journal_group_id, trackerName, trackerUnit, now);
        tracker = {
          ...created,
          group_name: group.name,
          group_archived_at_utc: group.archived_at_utc,
        };
      } else {
        if (trackerUnit !== null && tracker.unit !== trackerUnit) {
          if (tracker.unit.toLowerCase() !== "set me") {
            throw new OrganizerInputError(
              `Tracker ${tracker.name} uses ${tracker.unit}; numeric entries cannot use ${trackerUnit}.`,
            );
          }
          this.database.prepare(`
            UPDATE journal2_trackers SET unit = ?, updated_at_utc = ? WHERE tracker_id = ?
          `).run(trackerUnit, now, tracker.tracker_id);
        }
        if (tracker.archived_at_utc !== null) {
          this.database.prepare(`
            UPDATE journal2_trackers
            SET archived_at_utc = NULL,
                updated_at_utc = ?
            WHERE tracker_id = ?
          `).run(now, tracker.tracker_id);
        }
        if (tracker.group_archived_at_utc !== null) {
          this.database.prepare(`
            UPDATE journal1_groups SET archived_at_utc = NULL, updated_at_utc = ?
            WHERE journal_group_id = ?
          `).run(now, tracker.journal_group_id);
        }
        tracker = this.database.prepare(`
          SELECT tracker.*, journal_group.name AS group_name,
                 journal_group.archived_at_utc AS group_archived_at_utc
          FROM journal2_trackers AS tracker
          JOIN journal1_groups AS journal_group USING (journal_group_id)
          WHERE tracker.tracker_id = ?
        `).get(tracker.tracker_id);
      }

      if (tracker.unit.toLowerCase() === "set me") {
        throw new OrganizerInputError(
          `Set the canonical unit for tracker ${tracker.name} before recording another entry.`,
        );
      }
      const result = this.database.prepare(`
        INSERT INTO journal3_entries (
          tracker_id, occurred_at_utc, content_text, number_value, updated_at_utc, source
        ) VALUES (?, ?, ?, ?, ?, 'tailnet_web')
      `).run(tracker.tracker_id, occurredAtUtc, contentText, numberValue, now);
      const id = Number(result.lastInsertRowid);
      const entry = publicJournalEntry(this.database.prepare(`
        SELECT entry.*, tracker.name AS tracker_name, tracker.journal_group_id,
               tracker.unit AS tracker_unit,
               journal_group.name AS group_name
        FROM journal3_entries AS entry
        JOIN journal2_trackers AS tracker USING (tracker_id)
        JOIN journal1_groups AS journal_group USING (journal_group_id)
        WHERE entry.journal_entry_id = ?
      `).get(id));
      const eventId = this.#activity({
        eventType: "personal_journal.created",
        status: "complete",
        name: "Personal journal recorded",
        subjectType: "journal_entry",
        subjectId: id,
        contentText: entry.contentText,
        payload: { journalEntry: entry },
      });
      this.database.prepare("UPDATE journal3_entries SET source_event_id = ? WHERE journal_entry_id = ?")
        .run(eventId, id);
      this.database.exec("COMMIT");
      return entry;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error?.code === "ER_DUP_ENTRY") {
        throw new OrganizerInputError("A tracker with that name already exists.", 409);
      }
      throw error;
    }
  }

  updateJournalEntry(idValue, input) {
    const id = identifier(idValue, "journal entry id");
    this.database.exec("START TRANSACTION");
    try {
      const result = updateJournalEntry(this.database, {
        entryId: id,
        contentText: input?.contentText,
        numberValue: input?.numberValue,
        occurredAtUtc: input?.occurredAtUtc,
        expectedVersion: input?.version ?? "",
      });
      const before = publicJournalEntry(result.before);
      const entry = publicJournalEntry(result.entry);
      this.#activity({
        eventType: "personal_journal.updated",
        status: "complete",
        name: "Personal journal entry updated",
        subjectType: "journal_entry",
        subjectId: id,
        contentText: entry.contentText,
        payload: {
          changes: changedFields(before, entry, ["contentText", "numberValue", "occurredAtUtc"]),
          entry,
        },
      });
      this.database.exec("COMMIT");
      return entry;
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (error instanceof JournalEntryOperationError) {
        throw new OrganizerInputError(error.message, error.statusCode);
      }
      throw error;
    }
  }

  createCalendar(input) {
    const event = {
      title: requiredText(input?.title, "title"),
      description: optionalText(input?.description, "description"),
      location: optionalText(input?.location, "location", 1000),
      startsAtUtc: isoDateTime(input?.startsAtUtc, "startsAtUtc", { required: true }),
      endsAtUtc: isoDateTime(input?.endsAtUtc, "endsAtUtc"),
      timeZone: timeZone(input?.timeZone),
      isAllDay: booleanInteger(input?.isAllDay),
      status: enumValue(input?.status, calendarStatuses, "status", "active"),
      recurrenceRule: optionalText(input?.recurrenceRule, "recurrenceRule", 2000),
    };
    Object.assign(event, validatedMilestone(input?.milestoneMode, input?.milestoneAnchor, event.endsAtUtc));
    if (event.endsAtUtc && event.endsAtUtc < event.startsAtUtc) {
      throw new OrganizerInputError("endsAtUtc cannot be earlier than startsAtUtc.");
    }
    if (event.recurrenceRule) {
      try {
        nextOccurrence(event, new Date(new Date(event.startsAtUtc).getTime() - 1000).toISOString());
      } catch {
        throw new OrganizerInputError("recurrenceRule must be a valid RRULE.");
      }
    }

    this.database.exec("START TRANSACTION");
    try {
      const result = this.database.prepare(`
        INSERT INTO calendar_events (
          title, description, location_text, starts_at_utc, ends_at_utc,
          time_zone, is_all_day, status, recurrence_rule, milestone_mode, milestone_anchor
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        event.title, event.description, event.location, event.startsAtUtc, event.endsAtUtc,
        event.timeZone, event.isAllDay, event.status === "active" ? "confirmed" : "cancelled",
        event.recurrenceRule, event.milestoneMode, event.milestoneAnchor,
      );
      const id = Number(result.lastInsertRowid);
      const created = this.getCalendar(id);
      const eventId = this.#activity({
        eventType: "calendar.event.created",
        status: created.status,
        name: "Calendar event created",
        subjectType: "calendar_event",
        subjectId: id,
        contentText: created.title,
        payload: { calendarEvent: created },
      });
      this.database.prepare("UPDATE calendar_events SET source_event_id = ? WHERE calendar_event_id = ?")
        .run(eventId, id);
      this.database.exec("COMMIT");
      return this.getCalendar(id);
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  getCalendarOccurrence(idValue, occurrenceValue) {
    const id = identifier(idValue, "calendar event id");
    const occurrence = isoDateTime(occurrenceValue, "occurrence start", { required: true });
    const master = this.getCalendar(id);
    if (!master || master.status !== "active" || !master.recurrenceRule) return null;
    const exclusions = this.database.prepare(`SELECT excluded_starts_at_utc FROM calendar_event_exclusions
      WHERE calendar_event_id = ? LIMIT 2001`).all(id);
    const exceptions = master.icalUid ? this.database.prepare(`SELECT * FROM calendar_events
      WHERE ical_uid = ? AND ical_recurrence_id IS NOT NULL LIMIT 2001`).all(master.icalUid).map(publicCalendarEvent) : [];
    if (exclusions.length > 2000 || exceptions.length > 2000) throw new OrganizerInputError("Calendar series exceeds the bounded exception scan.");
    const instant = Date.parse(occurrence);
    if (exclusions.some(row => Date.parse(row.excluded_starts_at_utc) === instant)
      || exceptions.some(row => recurrenceIdentifierDate(row.icalRecurrenceId, master)?.getTime() === instant)) return null;
    const start = occurrenceDates(master, occurrence, new Date(instant + 1000).toISOString(), 2200)
      .find(date => date.getTime() === instant);
    if (!start) return null;
    const duration = master.endsAtUtc ? Math.max(0, Date.parse(master.endsAtUtc) - Date.parse(master.startsAtUtc)) : 0;
    return recurringOccurrence(master, start, duration);
  }

  updateCalendarOccurrence(idValue, input, activity = {}) {
    const id = identifier(idValue, "calendar event id");
    const occurrence = isoDateTime(input.occurrenceStartsAtUtc, "occurrenceStartsAtUtc", { required: true });
    this.database.exec("START TRANSACTION");
    try {
      const master = this.database.prepare("SELECT * FROM calendar_events WHERE calendar_event_id = ? FOR UPDATE").get(id);
      if (!master || !master.recurrence_rule || master.status === "cancelled") {
        throw new OrganizerInputError("An active recurring calendar series is required.");
      }
      const uid = master.ical_uid || `agent-slayer-calendar-${id}`;
      const previous = this.database.prepare(`SELECT * FROM calendar_events
        WHERE ical_uid = ? AND ical_recurrence_id = ? FOR UPDATE`).get(uid, occurrence);
      if (!previous) {
        const instance = this.getCalendarOccurrence(id, occurrence);
        if (!instance) throw new OrganizerInputError("That occurrence does not exist or is excluded. Read the current calendar again.");
      }
      const duration = master.ends_at_utc ? Date.parse(master.ends_at_utc) - Date.parse(master.starts_at_utc) : null;
      const before = previous || { ...master, starts_at_utc: occurrence,
        ends_at_utc: duration === null ? null : new Date(Date.parse(occurrence) + duration).toISOString() };
      const starts = input.startsAtUtc == null ? before.starts_at_utc : isoDateTime(input.startsAtUtc, "startsAtUtc", { required: true });
      // Moving an occurrence preserves its duration unless an end is supplied.
      const ends = input.endsAtUtc == null
        ? (before.ends_at_utc ? new Date(Date.parse(starts) + Date.parse(before.ends_at_utc) - Date.parse(before.starts_at_utc)).toISOString() : null)
        : isoDateTime(input.endsAtUtc, "endsAtUtc");
      if (ends && ends < starts) throw new OrganizerInputError("Event end must not precede its start.");
      const title = input.title == null ? before.title : requiredText(input.title, "title", 500);
      const description = input.description == null ? before.description : optionalText(input.description, "description", 10000);
      const status = enumValue(input.status, new Set(["tentative", "confirmed", "cancelled"]), "status", before.status);
      const now = new Date().toISOString();
      if (!master.ical_uid) this.database.prepare("UPDATE calendar_events SET ical_uid = ? WHERE calendar_event_id = ?").run(uid, id);
      this.database.prepare(`INSERT INTO calendar_event_exclusions (calendar_event_id, excluded_starts_at_utc)
        VALUES (?, ?) ON DUPLICATE KEY UPDATE calendar_event_id = calendar_event_id`).run(id, occurrence);
      let eventId = previous?.calendar_event_id;
      if (previous) {
        this.database.prepare(`UPDATE calendar_events SET title = ?, description = ?, starts_at_utc = ?,
          ends_at_utc = ?, status = ?, updated_at_utc = ? WHERE calendar_event_id = ?`)
          .run(title, description, starts, ends, status, now, eventId);
      } else {
        eventId = Number(this.database.prepare(`INSERT INTO calendar_events
          (ical_uid, ical_recurrence_id, title, description, location_text, starts_at_utc, ends_at_utc,
           time_zone, is_all_day, status, milestone_mode, milestone_anchor, updated_at_utc)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING calendar_event_id`)
          .get(uid, occurrence, title, description, master.location_text, starts, ends,
            master.time_zone, master.is_all_day, status, master.milestone_mode, master.milestone_anchor, now).calendar_event_id);
        this.database.prepare(`INSERT INTO calendar_event_contacts_join (calendar_event_id, contact_id, participant_role, response_status)
          SELECT ?, contact_id, participant_role, response_status FROM calendar_event_contacts_join WHERE calendar_event_id = ?`).run(eventId, id);
      }
      const event = this.getCalendar(eventId);
      const result = { event, seriesId: id, occurrenceStartsAtUtc: occurrence };
      this.#activity({ eventType: "calendar.occurrence.updated", status: "complete",
        name: "Calendar occurrence updated", subjectType: "calendar_event", subjectId: eventId,
        contentText: title, payload: { before, ...result }, ...activity });
      this.database.exec("COMMIT");
      return result;
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  getCalendar(id) {
    const event = publicCalendarEvent(this.database.prepare(
      "SELECT * FROM calendar_events WHERE calendar_event_id = ?",
    ).get(identifier(id, "calendar event id")));
    return event ? attachCalendarEventContacts(this.database, [event])[0] : null;
  }

  changeCalendarEventContactLinks(input, context = {}) {
    if (!Array.isArray(input?.links) || input.links.length < 1 || input.links.length > 500) {
      throw new OrganizerInputError("links must contain between 1 and 500 event/contact relationships.");
    }
    const links = input.links.map((link) => ({
      calendarEventId: identifier(link?.calendarEventId, "calendar event id"),
      contactId: identifier(link?.contactId, "contact id"),
      participantRole: enumValue(link?.participantRole,
        new Set(["organizer", "attendee", "customer", "other"]), "participantRole", "other"),
      linked: link?.linked,
    }));
    if (links.some(({ linked }) => typeof linked !== "boolean")) {
      throw new OrganizerInputError("Every link needs a boolean linked value.");
    }
    const keys = links.map(({ calendarEventId, contactId, participantRole }) => (
      `${calendarEventId}:${contactId}:${participantRole}`
    ));
    if (new Set(keys).size !== keys.length) {
      throw new OrganizerInputError("Duplicate event/contact/role relationship in link batch.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const events = new Map();
      const existing = this.database.prepare(`SELECT contact_id FROM calendar_event_contacts_join
        WHERE calendar_event_id = ? AND contact_id = ? AND participant_role = ?`);
      const planned = links.map((link) => {
        let event = events.get(link.calendarEventId);
        if (!event) {
          event = this.getCalendar(link.calendarEventId);
          if (!event) throw new OrganizerInputError("Calendar event not found.", 404);
          if (event.recurrenceRule) {
            throw new OrganizerInputError("Link a contact to a concrete event occurrence, not a recurring series.", 409);
          }
          events.set(link.calendarEventId, event);
        }
        if (link.linked) {
          const contact = this.getContact(link.contactId);
          if (!contact) throw new OrganizerInputError("Contact not found.", 404);
          if (contact.status !== "active") {
            throw new OrganizerInputError("Only active contacts can be linked to an event.", 409);
          }
        }
        return {
          ...link,
          changed: Boolean(existing.get(
            link.calendarEventId, link.contactId, link.participantRole,
          )) !== link.linked,
        };
      });
      const insert = this.database.prepare(`
          INSERT INTO calendar_event_contacts_join
            (calendar_event_id, contact_id, participant_role)
          VALUES (?, ?, ?)
        `);
      const remove = this.database.prepare(`
          DELETE FROM calendar_event_contacts_join
          WHERE calendar_event_id = ? AND contact_id = ? AND participant_role = ?
        `);
      for (const link of planned.filter(({ changed }) => changed)) {
        (link.linked ? insert : remove).run(
          link.calendarEventId, link.contactId, link.participantRole,
        );
      }
      const changedEventIds = [...new Set(planned.filter(({ changed }) => changed)
        .map(({ calendarEventId }) => calendarEventId))];
      const touchEvent = this.database.prepare(`
        UPDATE calendar_events SET updated_at_utc = ? WHERE calendar_event_id = ?
      `);
      for (const eventId of changedEventIds) {
        const event = events.get(eventId);
        const previousVersionMs = new Date(event.version).getTime();
        touchEvent.run(new Date(Math.max(Date.now(), previousVersionMs + 1)).toISOString(), eventId);
      }
      for (const link of planned.filter(({ changed }) => changed)) {
        this.#activity({
          eventType: link.linked ? "calendar.event.contact_link_added" : "calendar.event.contact_link_removed",
          status: "complete",
          name: link.linked ? "Calendar event contact linked" : "Calendar event contact unlinked",
          subjectType: "calendar_event", subjectId: link.calendarEventId,
          contentText: events.get(link.calendarEventId).title,
          payload: { calendarEventId: link.calendarEventId, contactId: link.contactId,
            participantRole: link.participantRole },
          actorType: context.actorType ?? "user", actorName: context.actorName ?? "Nate",
          source: context.source ?? "tailnet_web", channel: context.channel ?? "tailnet_web",
          turnId: context.requestId ?? null, operationId: context.callId ?? null,
        });
      }
      const result = {
        selectedCount: planned.length,
        changedCount: planned.filter(({ changed }) => changed).length,
        unchangedCount: planned.filter(({ changed }) => !changed).length,
        results: planned,
        events: [...events.keys()].map((eventId) => this.getCalendar(eventId)),
      };
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  changeCalendarEventContactLink(idValue, input, context = {}) {
    const result = this.changeCalendarEventContactLinks({ links: [{
      calendarEventId: idValue,
      contactId: input?.contactId,
      participantRole: input?.participantRole,
      linked: input?.linked,
    }] }, context);
    return { changed: result.results[0].changed, event: result.events[0] };
  }

  updateCalendar(idValue, input) {
    const id = identifier(idValue, "calendar event id");
    const before = this.getCalendar(id);
    if (!before) throw new OrganizerInputError("Calendar event not found.", 404);
    if (input?.version !== before.version) {
      throw new OrganizerInputError("This calendar event changed after you opened it. Refresh and try again.", 409);
    }
    const after = {
      ...before,
      title: input.title === undefined ? before.title : requiredText(input.title, "title"),
      description: input.description === undefined ? before.description : optionalText(input.description, "description"),
      location: input.location === undefined ? before.location : optionalText(input.location, "location", 1000),
      startsAtUtc: input.startsAtUtc === undefined
        ? before.startsAtUtc
        : isoDateTime(input.startsAtUtc, "startsAtUtc", { required: true }),
      endsAtUtc: input.endsAtUtc === undefined ? before.endsAtUtc : isoDateTime(input.endsAtUtc, "endsAtUtc"),
      timeZone: input.timeZone === undefined ? before.timeZone : timeZone(input.timeZone),
      isAllDay: input.isAllDay === undefined ? before.isAllDay : Boolean(booleanInteger(input.isAllDay)),
      status: input.status === undefined
        ? before.status
        : enumValue(input.status, calendarStatuses, "status", before.status),
      recurrenceRule: input.recurrenceRule === undefined
        ? before.recurrenceRule
        : optionalText(input.recurrenceRule, "recurrenceRule", 2000),
    };
    Object.assign(after, validatedMilestone(
      input.milestoneMode === undefined ? before.milestoneMode : input.milestoneMode,
      input.milestoneAnchor === undefined ? before.milestoneAnchor : input.milestoneAnchor,
      after.endsAtUtc,
    ));
    if (after.endsAtUtc && after.endsAtUtc < after.startsAtUtc) {
      throw new OrganizerInputError("endsAtUtc cannot be earlier than startsAtUtc.");
    }
    if (after.recurrenceRule) {
      try {
        nextOccurrence(after, new Date(new Date(after.startsAtUtc).getTime() - 1000).toISOString());
      } catch {
        throw new OrganizerInputError("recurrenceRule must be a valid RRULE.");
      }
    }
    const changes = changedFields(before, after, [
      "title", "description", "location", "startsAtUtc", "endsAtUtc", "timeZone", "isAllDay", "status",
      "recurrenceRule", "milestoneMode", "milestoneAnchor",
    ]);
    if (Object.keys(changes).length === 0) return before;
    const updatedAt = new Date().toISOString();

    this.database.exec("START TRANSACTION");
    try {
      const result = this.database.prepare(`
        UPDATE calendar_events
        SET title = ?, description = ?, location_text = ?, starts_at_utc = ?, ends_at_utc = ?,
            time_zone = ?, is_all_day = ?, status = ?, recurrence_rule = ?,
            milestone_mode = ?, milestone_anchor = ?, updated_at_utc = ?
        WHERE calendar_event_id = ?
          AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(
        after.title, after.description, after.location, after.startsAtUtc, after.endsAtUtc,
        after.timeZone, after.isAllDay ? 1 : 0,
        after.status === "active" ? "confirmed" : "cancelled", after.recurrenceRule,
        after.milestoneMode, after.milestoneAnchor, updatedAt, id, before.version,
      );
      if (result.changes !== 1) {
        throw new OrganizerInputError("This calendar event changed while you were saving it. Refresh and try again.", 409);
      }
      this.#activity({
        eventType: "calendar.event.updated",
        status: after.status,
        name: "Calendar event updated",
        subjectType: "calendar_event",
        subjectId: id,
        contentText: after.title,
        payload: { changes },
      });
      this.database.exec("COMMIT");
      return this.getCalendar(id);
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  deleteCalendar(idValue, input) {
    const id = identifier(idValue, "calendar event id");
    if (typeof input?.version !== "string" || !input.version) {
      throw new OrganizerInputError("version is required when deleting a calendar event.");
    }
    this.database.exec("START TRANSACTION");
    try {
      const before = this.getCalendar(id);
      if (!before) throw new OrganizerInputError("Calendar event not found.", 404);
      const result = this.database.prepare(`
        DELETE FROM calendar_events
        WHERE calendar_event_id = ? AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(id, input.version);
      if (result.changes !== 1) {
        throw new OrganizerInputError("This calendar event changed before it could be deleted. Refresh and try again.", 409);
      }
      this.#activity({
        eventType: "calendar.event.deleted",
        status: "complete",
        name: "Calendar event deleted",
        subjectType: "calendar_event",
        subjectId: id,
        contentText: before.title,
        payload: { calendarEventId: id },
      });
      this.database.exec("COMMIT");
      return { deleted: before };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  createTodo(input) {
    const todo = {
      groupId: input?.groupId == null ? null : identifier(input.groupId, "group id"),
      sequence: optionalPositiveInteger(input?.sequence, "sequence"),
      relatedContactId: input?.relatedContactId == null
        ? null
        : identifier(input.relatedContactId, "related contact id"),
      text: requiredText(input?.text, "text", 10_000),
      status: enumValue(input?.status, todoStatuses, "status", "todo"),
    };
    const groupId = todo.groupId ?? this.database.prepare(
      "SELECT todo_group_id FROM todo_groups WHERE name = 'Inbox'",
    ).get()?.todo_group_id;
    const selectedGroup = groupId ? this.database.prepare(
      "SELECT name FROM todo_groups WHERE todo_group_id = ? AND archived_at_utc IS NULL",
    ).get(groupId) : null;
    if (!selectedGroup) throw new OrganizerInputError("To-do group not found.", 404);
    if (todo.relatedContactId !== null && !this.database.prepare(
      "SELECT 1 FROM contacts WHERE contact_id = ? AND status = 'active'",
    ).get(todo.relatedContactId)) throw new OrganizerInputError("Related contact not found.", 404);
    const completedAtUtc = todo.status === "complete" ? new Date().toISOString() : null;

    this.database.exec("START TRANSACTION");
    try {
      const sortPosition = nextTopTodoSortPosition(this.database, groupId);
      const result = this.database.prepare(`
        INSERT INTO todo_personal (
          todo_group_id, sequence, related_contact_id, text,
          status, sort_position, completed_at_utc, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'tailnet_web')
      `).run(
        groupId, todo.sequence, todo.relatedContactId, todo.text,
        todo.status, sortPosition, completedAtUtc,
      );
      const id = Number(result.lastInsertRowid);
      const created = this.getTodo(id);
      const eventId = this.#activity({
        eventType: "personal_todo.created",
        status: created.status,
        name: "Personal todo created",
        subjectType: "personal_task",
        subjectId: id,
        contentText: created.text,
        payload: { personalTodo: created },
      });
      this.database.prepare(
        "UPDATE todo_personal SET source_event_id = ? WHERE personal_task_id = ?",
      ).run(eventId, id);
      this.database.exec("COMMIT");
      return this.getTodo(id);
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("todo_personal.todo_group_id, todo_personal.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this to-do group.", 409);
      }
      throw error;
    }
  }

  getTodo(id) {
    return publicTodo(this.database.prepare(
      `SELECT task.*, todo_group.name AS group_name,
              todo_group.archived_at_utc AS group_archived_at_utc,
              related_contact.display_name AS related_contact_name,
              related_contact.status AS related_contact_status
       FROM todo_personal AS task
       JOIN todo_groups AS todo_group USING (todo_group_id)
       LEFT JOIN contacts AS related_contact ON related_contact.contact_id = task.related_contact_id
       WHERE task.personal_task_id = ?`,
    ).get(identifier(id, "todo id")));
  }

  reorderTodos(groupIdValue, input) {
    const groupId = identifier(groupIdValue, "to-do group id");
    if (!Array.isArray(input?.orderedTodoIds) || input.orderedTodoIds.length === 0) {
      throw new OrganizerInputError("orderedTodoIds must contain at least one to-do id.");
    }
    const orderedTodoIds = input.orderedTodoIds.map((value) => identifier(value, "todo id"));
    if (new Set(orderedTodoIds).size !== orderedTodoIds.length) {
      throw new OrganizerInputError("orderedTodoIds cannot contain duplicates.");
    }

    this.database.exec("START TRANSACTION");
    try {
      const rows = this.database.prepare(`
        SELECT personal_task_id
        FROM todo_personal
        WHERE todo_group_id = ?
        ORDER BY sort_position, personal_task_id
      `).all(groupId);
      if (rows.length === 0) throw new OrganizerInputError("To-do group has no tasks.", 404);
      const groupTodoIds = new Set(rows.map((row) => Number(row.personal_task_id)));
      if (orderedTodoIds.some((id) => !groupTodoIds.has(id))) {
        throw new OrganizerInputError("Every reordered todo must belong to the selected group.", 409);
      }

      const reorderedSet = new Set(orderedTodoIds);
      let reorderedIndex = 0;
      const completeOrder = rows.map((row) => {
        const id = Number(row.personal_task_id);
        return reorderedSet.has(id) ? orderedTodoIds[reorderedIndex++] : id;
      });
      const updatedAt = new Date().toISOString();
      const update = this.database.prepare(`
        UPDATE todo_personal
        SET sort_position = ?, updated_at_utc = ?
        WHERE personal_task_id = ? AND todo_group_id = ?
      `);
      completeOrder.forEach((id, index) => update.run((index + 1) * 10, updatedAt, id, groupId));
      this.#activity({
        eventType: "personal_todo.reordered",
        status: "complete",
        name: "Personal todos reordered",
        subjectType: "todo_group",
        subjectId: groupId,
        contentText: `Reordered ${completeOrder.length} tasks`,
        payload: { orderedTodoIds: completeOrder },
      });
      this.database.exec("COMMIT");
      return completeOrder.map((id) => this.getTodo(id));
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  assignNextTodoSequence(idValue, input) {
    const id = identifier(idValue, "todo id");
    this.database.exec("START TRANSACTION");
    try {
      const before = this.getTodo(id);
      if (!before) throw new OrganizerInputError("Todo not found.", 404);
      if (input?.version !== before.version) {
        throw new OrganizerInputError("This todo changed after you opened it. Refresh and try again.", 409);
      }
      const group = this.database.prepare(`
        SELECT name, uses_sequence
        FROM todo_groups
        WHERE todo_group_id = ? AND archived_at_utc IS NULL
      `).get(before.groupId);
      if (!group) throw new OrganizerInputError("To-do group not found.", 404);
      if (!group.uses_sequence) {
        throw new OrganizerInputError("This to-do group does not use automatic sequence numbers.", 409);
      }
      const sequence = Number(this.database.prepare(`
        SELECT COALESCE(MAX(sequence), 0) + 1 AS value
        FROM todo_personal
        WHERE todo_group_id = ?
      `).get(before.groupId).value);
      const updatedAtUtc = new Date().toISOString();
      const updated = this.database.prepare(`
        UPDATE todo_personal
        SET sequence = ?, updated_at_utc = ?
        WHERE personal_task_id = ?
          AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(sequence, updatedAtUtc, id, before.version);
      if (updated.changes !== 1) {
        throw new OrganizerInputError("This todo changed while assigning its sequence. Refresh and try again.", 409);
      }
      const result = this.getTodo(id);
      this.#activity({
        eventType: "personal_todo.sequence_assigned",
        status: "complete",
        name: "Next personal todo sequence assigned",
        subjectType: "personal_task",
        subjectId: id,
        contentText: `${group.name} #${sequence}: ${result.text}`,
        payload: { previousSequence: before.sequence, personalTodo: result },
      });
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  updateTodo(idValue, input) {
    const id = identifier(idValue, "todo id");
    const before = this.getTodo(id);
    if (!before) throw new OrganizerInputError("Todo not found.", 404);
    if (input?.version !== before.version) {
      throw new OrganizerInputError("This todo changed after you opened it. Refresh and try again.", 409);
    }
    if (input.dailyPaperPinned !== undefined && typeof input.dailyPaperPinned !== "boolean") {
      throw new OrganizerInputError("dailyPaperPinned must be true or false.");
    }
    const after = {
      ...before,
      groupId: input.groupId === undefined ? before.groupId : identifier(input.groupId, "group id"),
      sequence: input.sequence === undefined ? before.sequence : optionalPositiveInteger(input.sequence, "sequence"),
      relatedContactId: input.relatedContactId === undefined
        ? before.relatedContactId
        : (input.relatedContactId == null ? null : identifier(input.relatedContactId, "related contact id")),
      text: input.text === undefined ? before.text : requiredText(input.text, "text", 10_000),
      dailyPaperPinned: input.dailyPaperPinned ?? before.dailyPaperPinned,
      status: input.status === undefined
        ? before.status
        : enumValue(input.status, todoStatuses, "status", before.status),
      sortPosition: input.sortPosition === undefined
        ? before.sortPosition
        : integer(input.sortPosition, "sortPosition", { minimum: -1_000_000_000, maximum: 1_000_000_000 }),
    };
    const selectedAfterGroup = this.database.prepare(
      "SELECT name FROM todo_groups WHERE todo_group_id = ? AND archived_at_utc IS NULL",
    ).get(after.groupId);
    if (!selectedAfterGroup) throw new OrganizerInputError("To-do group not found.", 404);
    if (input.relatedContactId !== undefined && after.relatedContactId !== null && !this.database.prepare(
      "SELECT 1 FROM contacts WHERE contact_id = ? AND status = 'active'",
    ).get(after.relatedContactId)) throw new OrganizerInputError("Related contact not found.", 404);
    if (after.status === "complete" && before.status !== "complete") after.completedAtUtc = new Date().toISOString();
    if (after.status !== "complete" && before.status === "complete") after.completedAtUtc = null;
    const changes = changedFields(before, after, [
      "groupId", "sequence", "relatedContactId", "text", "status", "sortPosition",
      "completedAtUtc", "dailyPaperPinned",
    ]);
    if (Object.keys(changes).length === 0) return before;
    const updatedAt = new Date().toISOString();

    this.database.exec("START TRANSACTION");
    try {
      const result = this.database.prepare(`
        UPDATE todo_personal
        SET todo_group_id = ?, sequence = ?, related_contact_id = ?,
            text = ?, status = ?, sort_position = ?, completed_at_utc = ?,
            daily_paper_pinned = ?, updated_at_utc = ?
        WHERE personal_task_id = ?
          AND COALESCE(updated_at_utc, created_at_utc) = ?
      `).run(
        after.groupId, after.sequence, after.relatedContactId,
        after.text, after.status, after.sortPosition, after.completedAtUtc,
        after.dailyPaperPinned ? 1 : 0, updatedAt, id, before.version,
      );
      if (result.changes !== 1) {
        throw new OrganizerInputError("This todo changed while you were saving it. Refresh and try again.", 409);
      }
      this.#activity({
        eventType: "personal_todo.updated",
        status: after.status,
        name: "Personal todo updated",
        subjectType: "personal_task",
        subjectId: id,
        contentText: after.text,
        payload: { changes },
      });
      this.database.exec("COMMIT");
      return this.getTodo(id);
    } catch (error) {
      this.database.exec("ROLLBACK");
      if (String(error?.message).includes("todo_personal.todo_group_id, todo_personal.sequence")) {
        throw new OrganizerInputError("That sequence is already used in this to-do group.", 409);
      }
      throw error;
    }
  }
}

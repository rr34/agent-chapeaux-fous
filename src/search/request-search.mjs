import { localDateForInstant, localDateUtcBounds } from "../temporal-consistency.mjs";
import { requestMatchTerms } from "./request-matching.mjs";

const scopeOptions = {
  calendar: {},
  contacts: { namesFirst: true },
  correspondence: {},
  todos: {},
  things: {},
  journal: { domainTypes: ["journal.group", "journal.tracker"], tolerateNameTypos: true },
  content: { tolerateNameTypos: true },
  video: {},
  files: {},
  profile: {},
};

function offsetDate(date, days) {
  const shifted = new Date(`${date}T12:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

export async function searchRequest(coordinator, { query, timeZone, nowUtc = new Date().toISOString() }) {
  const text = query.trim().slice(0, 400);
  const today = localDateForInstant(nowUtc, timeZone);
  const window = {
    timeZone,
    startsAtUtc: localDateUtcBounds({ localDate: offsetDate(today, -7), timeZone }).startsAtUtc,
    endsAtUtc: localDateUtcBounds({ localDate: offsetDate(today, 90), timeZone }).endsAtUtc,
  };
  const terms = requestMatchTerms(text);
  if (!terms.length) return {
    query: text, terms, count: 0, partial: false, hasMore: false, scopes: [], providers: [], hits: [],
    calendarWindow: window,
  };
  const options = Object.fromEntries(Object.entries(scopeOptions)
    .map(([scope, settings]) => [scope, { ...settings, requestLookup: true }]));
  options.calendar = { ...options.calendar, window, nowUtc };
  const result = await coordinator.search({
    query: text,
    scopes: Object.keys(scopeOptions),
    options,
    limit: 44,
    perScopeLimit: 4,
  });
  return { ...result, terms, calendarWindow: window };
}

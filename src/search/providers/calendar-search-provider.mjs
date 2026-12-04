import { searchCalendarEventRows } from "../../calendar-search.mjs";
import { objectSearchTerms } from "../../native-object-search.mjs";
import { nativeObjectHit } from "./native-object-domain-search-provider.mjs";

function searchableFields(row, query) {
  const terms = query.toLocaleLowerCase().split(/\s+/u);
  return ["title", "description", "location_text"].filter((field) => {
    const value = String(row[field] ?? "").toLocaleLowerCase();
    return terms.some((term) => value.includes(term));
  });
}

export class CalendarSearchProvider {
  constructor({ store, organizer = null }) {
    this.id = "calendar";
    this.description = "Stored native calendar event series.";
    this.store = store;
    this.organizer = organizer;
    this.capabilities = { phrase: false, proximity: false, snippets: false };
  }

  search({ query, mode, limit, options = {} }) {
    if (options.window) return this.searchOccurrences(query, limit, options);
    const native = searchCalendarEventRows(this.store.requireReady(), {
      query,
      limit,
      includeArchived: options.includeArchived ?? false,
      ...(options.nowUtc ? { nowUtc: options.nowUtc } : {}),
    });
    const routines = this.organizer?.searchNativeObjects({
      query,
      limit: Math.min(48, limit),
      domainTypes: ["calendar.routine"],
    }).objects ?? [];
    return {
      native,
      matchMode: "terms",
      exhaustive: native.rows.length < native.limit && routines.length < Math.min(48, limit),
      hasMore: native.rows.length === native.limit || routines.length === Math.min(48, limit),
      warnings: mode === "terms" ? [] : [
        `Calendar search does not support ${mode} matching; native all-term matching was used.`,
      ],
      hits: [...native.rows.map((row) => ({
        provider: this.id,
        kind: "calendar_event",
        id: String(row.calendar_event_id),
        ref: `agent-slayer://calendar-events/${row.calendar_event_id}`,
        objectType: "calendar.event",
        source: "native:calendar",
        title: row.title,
        snippet: row.description || row.location_text || null,
        matchedFields: searchableFields(row, native.query),
        occurredAtUtc: row.starts_at_utc,
        actionRef: { calendar_event_id: row.calendar_event_id },
      })), ...routines.map((object) => nativeObjectHit(this.id, object))],
    };
  }

  searchOccurrences(query, limit, { window, nowUtc }) {
    const tokens = objectSearchTerms(query);
    if (!tokens.length) return { hits: [] };
    const occurrences = this.organizer.listCalendar({
      from: window.startsAtUtc, to: window.endsAtUtc, strictBounds: true, includeBirthdays: false,
    });
    const matches = occurrences.flatMap((event) => {
      const fields = [
        ["title", event.title, 6],
        ["description", event.description, 2],
        ["location_text", event.location, 2],
      ];
      const matchedFields = [];
      let score = 0;
      for (const [field, value, weight] of fields) {
        const normalized = String(value ?? "").normalize("NFKC").toLocaleLowerCase();
        const count = tokens.filter((token) => normalized.includes(token)).length;
        if (count) {
          matchedFields.push(field);
          score += weight * count;
        }
      }
      if (!score) return [];
      const id = event.seriesId ?? event.id;
      const occurrenceStartsAtUtc = event.isGeneratedOccurrence ? event.startsAtUtc : null;
      return [{
        provider: this.id,
        kind: "calendar_event",
        id: String(id),
        ref: `agent-slayer://calendar-events/${id}`,
        objectType: "calendar.event",
        source: "native:calendar",
        title: event.title,
        snippet: event.description || event.location || null,
        matchedFields,
        occurredAtUtc: event.startsAtUtc,
        providerRank: score,
        actionRef: {
          calendar_event_id: id,
          ...(occurrenceStartsAtUtc ? { occurrence_starts_at_utc: occurrenceStartsAtUtc } : {}),
        },
      }];
    }).sort((left, right) => right.providerRank - left.providerRank
      || Math.abs(Date.parse(left.occurredAtUtc) - Date.parse(nowUtc))
        - Math.abs(Date.parse(right.occurredAtUtc) - Date.parse(nowUtc)));
    return {
      exhaustive: matches.length <= limit,
      hasMore: matches.length > limit,
      hits: matches.slice(0, limit),
    };
  }
}

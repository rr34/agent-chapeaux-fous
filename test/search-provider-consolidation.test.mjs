import assert from "node:assert/strict";
import test from "node:test";
import {
  createNativeSearchCoordinator, nativeGlobalSearchObjectTypes, registerEmailSearchProvider,
} from "../src/search/native-search.mjs";
import { nativeFirstClassObjectTypes } from "../src/native-object-types.mjs";
import { nativeObjectTypes } from "../src/native-object-search.mjs";
import { ContactSearchProvider } from "../src/search/providers/contact-search-provider.mjs";
import { searchRequest } from "../src/search/request-search.mjs";
import { OrganizerStore } from "../src/organizer-store.mjs";
import { RequestCompiler } from "../src/request-compiler.mjs";
import { registerTodoTools } from "../src/tools/todo-tools.mjs";
import { ToolRegistry } from "../src/tools/registry.mjs";
import { registerSearchTools } from "../src/tools/search-tools.mjs";

function objectFor(domainType) {
  const definitions = {
    "todos.personal_task": ["todo", "native:todos", "agent-slayer://todos/7", "Call Alice"],
    "things.physical_item": ["physical_item", "native:things", "agent-slayer://physical-items/7", "Blue cabinet"],
    "journal.entry": ["journal_entry", "native:journal", "agent-slayer://journal-entries/7", "Slept well"],
    "video.content_item": ["content_item", "native:video", "agent-slayer://content-items/7", "Search notes"],
    "video.script": ["video_script", "native:video", "agent-slayer://video-scripts/7", "Search demo"],
    "profile.fact": ["profile_fact", "native:profile", "agent-slayer://profile-facts/7", "Prefers tea"],
    "correspondence.item": ["correspondence", "native:correspondence", "agent-slayer://correspondence/7", "Message from Alice"],
  };
  const definition = definitions[domainType];
  if (!definition) return null;
  const [type, source, ref, title] = definition;
  return {
    type, domainType, source, table: "test", id: 7, ref,
    label: domainType, title, detail: "matched detail", matchedOn: ["title"], related: [],
  };
}

function organizer() {
  return {
    searchNativeObjects({ domainTypes = ["todos.personal_task"] }) {
      return {
        query: "test", source: "native_mariadb_object_tables", capturedAtUtc: "2026-10-20T12:00:00.000Z",
        objects: domainTypes.map(objectFor).filter(Boolean),
      };
    },
  };
}

test("global search reads typed IDs during a focused execution without searching names", async () => {
  const reads = [];
  const exactOrganizer = {
    lookupNativeObjects: OrganizerStore.prototype.lookupNativeObjects,
    database: { prepare(sql) {
      assert.match(sql, /WHERE (contact_id|personal_task_id) = \?/u);
      return { get(id) {
        const type = sql.includes("FROM contacts") ? "contact" : "task";
        reads.push([type, id]);
        if (type === "contact" && id === 7) {
          return { title: "Linked contact", contact_kind: "person", status: "active" };
        }
        if (type === "task" && id === 7) return { title: "Bathroom work", status: "todo" };
        return undefined;
      } };
    } },
    getContact(id) {
      assert.equal(id, 7);
      return {
        displayName: "Linked contact", status: "active", version: "v1",
        methods: [{ kind: "email", value: "customer@example.test", label: null, isPrimary: true, canReceive: true }],
      };
    },
  };
  const coordinator = createNativeSearchCoordinator({ store: {}, organizer: exactOrganizer, ledger: {} });
  const registry = new ToolRegistry();
  registerSearchTools(registry, coordinator);
  registerTodoTools(registry, null, null);

  const compiled = await new RequestCompiler().compile({
    tools: registry.toolDefinitions(),
    text: "Draft an invoice for the contact linked to this to-do.",
    capabilityOverride: ["todos"],
    selectedToolNames: ["todo_list"],
    allowToolExpansion: false,
  });
  assert.ok(compiled.tools.some(({ name }) => name === "global_search"));

  const result = await registry.execute("global_search", { exact_objects: [
    { object_type: "contacts.contact", object_id: 7 },
    { object_type: "todos.personal_task", object_id: 7 },
    { object_type: "contacts.contact", object_id: 8 },
  ] });
  assert.equal(result.matchMode, "exact_id");
  assert.deepEqual(result.results.map(({ status }) => status), ["found", "found", "not_found"]);
  assert.equal(result.results[0].object.contact_id, 7);
  assert.equal(result.results[0].object.ref, "agent-slayer://contacts/7");
  assert.equal(result.results[0].object.email_addresses[0].email_address, "customer@example.test");
  assert.equal(result.results[1].object.personal_task_id, 7);
  assert.equal(result.results[1].object.ref, "agent-slayer://todos/7");
  assert.deepEqual(reads, [["contact", 7], ["task", 7], ["contact", 8]]);
  await assert.rejects(registry.execute("global_search", {
    exact_objects: [{ object_type: "contacts.contact", object_id: "7" }],
  }), /integer/u);
});

test("agent global search combines Library items with different timed passages from the same recording", async () => {
  const calls = [];
  const libraryPassageSearch = { search(input) {
    calls.push(input);
    return {
      passages: [1200, 5400].map((startMs) => ({
        contentId: 7, contentRef: "agent-slayer://content-items/7", title: "Search notes",
        recordingId: 2, trackId: 9, trackRevision: 4,
        excerpt: "Here are the captions on the recording.", matchedTerms: ["captions"],
        startMs, directorPath: `#director/7?at=${startMs}&source=2`,
      })),
      unavailableTracks: 1,
    };
  } };
  const coordinator = createNativeSearchCoordinator({ store: {}, organizer: organizer(), ledger: {}, libraryPassageSearch });
  const registry = new ToolRegistry();
  registerSearchTools(registry, coordinator);
  const definition = registry.toolDefinitions().find(({ name }) => name === "global_search");
  assert.ok(definition.inputSchema.properties.scopes.items.enum.includes("transcripts"));
  const result = await registry.execute("global_search", {
    query: "captions", scopes: ["content", "transcripts"], match_mode: "phrase",
    max_distance: 12, context_tokens: 12, limit: 10,
    transcript_filters: { match_tag: "Caption demo", source_tag: "Livestream", group_id: 7 },
  });
  assert.deepEqual(calls, [{ query: "captions", matchTag: "Caption demo", sourceTag: "Livestream", groupId: 7 }]);
  assert.deepEqual(result.hits.map(({ kind, actionRef }) => [kind, actionRef.passage_start_ms]), [
    ["content_item", undefined], ["transcript_passage", 1200], ["transcript_passage", 5400],
  ]);
  assert.match(result.hits[1].snippet, /\[\[captions\]\]/u);
  assert.equal(result.hits[2].actionRef.director_path, "#director/7?at=5400&source=2");
  assert.equal(result.partial, true);
  const provider = result.providers.find(({ scope }) => scope === "transcripts");
  assert.equal(provider.matchMode, "terms");
  assert.equal(provider.warnings.length, 2);
});

test("global discovery advertises every consolidated native domain while keeping object picker search internal", async () => {
  const coordinator = createNativeSearchCoordinator({ store: {}, organizer: organizer(), ledger: {} });
  assert.deepEqual(coordinator.listProviders().map(({ id }) => id), [
    "calendar", "contacts", "files", "history", "todos", "things", "journal", "content",
    "video", "profile", "correspondence",
  ]);
  assert.equal(coordinator.listProviders().some(({ id }) => id === "objects"), false);
  assert.equal(coordinator.listProviders({ includeInternal: true }).some(({ id }) => id === "objects"), true);

  const result = await coordinator.search({ query: "Alice", scopes: ["todos"], limit: 10 });
  assert.equal(result.partial, false);
  assert.deepEqual(result.hits[0], {
    provider: "todos",
    kind: "todo",
    id: "7",
    ref: "agent-slayer://todos/7",
    objectType: "todos.personal_task",
    source: "native:todos",
    title: "Call Alice",
    snippet: "matched detail",
    matchedFields: ["title"],
    occurredAtUtc: null,
    actionRef: {
      type: "todos.personal_task", source: "native:todos", id: 7, ref: "agent-slayer://todos/7",
    },
    object: objectFor("todos.personal_task"),
  });

  const objects = await coordinator.searchNativeObjects({
    query: "Alice", limit: 10, domainTypes: ["todos.personal_task"],
  });
  assert.equal(objects.objects[0].domainType, "todos.personal_task");
});

test("every local first-class native object type has a global provider owner", () => {
  const localTypes = nativeFirstClassObjectTypes.filter(({ table }) => table).map(({ id }) => id).sort();
  assert.deepEqual(
    [...nativeGlobalSearchObjectTypes].sort(),
    localTypes,
  );
  assert.deepEqual(nativeObjectTypes.map(({ domainType }) => domainType).sort(), localTypes);
});

test("request search keeps distinct occurrences of one series within a local calendar window", async () => {
  const organizer = {
    searchNativeObjects() { return { objects: [] }; },
    listCalendar({ from, to }) {
      assert.equal(from, "2026-11-27T05:00:00.000Z");
      assert.equal(to, "2027-03-05T05:00:00.000Z");
      return ["2026-12-05T14:00:00.000Z", "2026-12-12T14:00:00.000Z"].map((startsAtUtc) => ({
        seriesId: 7, isGeneratedOccurrence: true, title: "Swim", startsAtUtc,
      }));
    },
  };
  const coordinator = createNativeSearchCoordinator({ store: {}, ledger: {}, organizer });
  const result = await searchRequest(coordinator, {
    query: "Move my swim", timeZone: "America/New_York", nowUtc: "2026-12-04T12:00:00.000Z",
  });
  assert.ok(result.scopes.includes("contacts"));
  assert.ok(result.scopes.includes("correspondence"));
  assert.deepEqual(result.hits.map(({ ref, actionRef }) => [ref, actionRef]), [
    ["agent-slayer://calendar-events/7", { calendar_event_id: 7, occurrence_starts_at_utc: "2026-12-05T14:00:00.000Z" }],
    ["agent-slayer://calendar-events/7", { calendar_event_id: 7, occurrence_starts_at_utc: "2026-12-12T14:00:00.000Z" }],
  ]);
});

test("a follow-up with no searchable names returns zero without reading any source", async () => {
  const result = await searchRequest({ search() { assert.fail("Search should not run"); } }, {
    query: "Can you change the times of those two logs to this morning at 9?",
    timeZone: "America/New_York",
  });
  assert.deepEqual(result.terms, []);
  assert.deepEqual(result.hits, []);
  assert.equal(result.partial, false);
});

test("contact-method matches retain their own first-class identity", async () => {
  const provider = new ContactSearchProvider({
    organizer: {
      searchContacts() {
        return {
          queries: ["alice@example.com"], scannedContactCount: 1, scanTruncated: false,
          totalContactCount: 1, totalMatchCount: 1, hasMore: false,
          matches: [{
            matchedQueries: ["alice@example.com"],
            contact: {
              id: 4, displayName: "Alice Rivera", organizationName: null, notes: null,
              version: "v4", tags: [], methods: [{
                id: 9, kind: "email", label: "Work", value: "alice@example.com",
              }],
            },
          }],
        };
      },
    },
  });
  const result = await provider.search({ query: "alice@example.com", mode: "terms", limit: 10 });
  assert.deepEqual(result.hits.map(({ objectType }) => objectType), [
    "contacts.contact", "contacts.method",
  ]);
  assert.deepEqual(result.hits[1], {
    provider: "contacts",
    kind: "contact_method",
    id: "9",
    ref: "agent-slayer://contact-methods/9",
    objectType: "contacts.method",
    source: "native:contacts",
    title: "Work: alice@example.com",
    snippet: "Contact: Alice Rivera",
    matchedFields: ["method_value"],
    occurredAtUtc: null,
    actionRef: { contact_id: 4, contact_method_id: 9, expected_version: "v4" },
  });
});

test("live email joins the same coordinator and returns the normalized global hit shape", async () => {
  const coordinator = createNativeSearchCoordinator({ store: {}, organizer: organizer(), ledger: {} });
  const client = {
    resolveAccountId: () => "account-1",
    async call(method) {
      if (method === "Email/query") {
        return { accountId: "account-1", queryState: "query-1", position: 0, ids: ["mail-1"], total: 1 };
      }
      if (method === "Email/get") {
        return {
          accountId: "account-1", state: "state-1", notFound: [],
          list: [{ id: "mail-1", subject: "Quarterly plan", preview: "Alice sent the plan" }],
        };
      }
      throw new Error(`Unexpected ${method}`);
    },
  };
  registerEmailSearchProvider(coordinator, client);
  const result = await coordinator.search({ query: "Alice", scopes: ["email"], limit: 10 });
  assert.equal(result.hits[0].ref, "agent-slayer://emails/mail-1");
  assert.equal(result.hits[0].objectType, "email.message");
  assert.equal(result.hits[0].source, "native:email");
});


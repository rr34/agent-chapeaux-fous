import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { matchingObjectTitles } from "../src/search/object-title-matching.mjs";
import { nativeObjectTypes, normalizeSelectedObjectCandidates, objectSearchTerms, registerNativeObjectContextView, resolveNativeObjectCandidates, searchNativeObjects, searchNativeObjectTitles } from "../src/native-object-search.mjs";
import { objectReferenceGroupsFromToolResult } from "../src/object-references.mjs";
import { OrganizerStore } from "../src/organizer-store.mjs";
import { ToolRegistry } from "../src/tools/registry.mjs";

test("carried object bindings drop contacts that are now inactive", () => {
  const holder = { database: { prepare(sql) {
    return { all() {
      if (sql.includes("FROM contact_methods")) return [{ contact_method_id: 70 }];
      return [{ contact_id: 7 }];
    } };
  } } };
  const groups = [{
    mention: "Contacts from a prior lookup", role: "subject",
    type: "contacts.contact", source: "native:contacts",
    objects: [
      { id: 7, ref: "agent-slayer://contacts/7", display: "Active Person" },
      { id: 8, ref: "agent-slayer://contacts/8", display: "Deleted Person" },
    ],
    sourceEventSeqs: [41],
  }, {
    mention: "Methods from a prior lookup", role: "subject",
    type: "contacts.method", source: "native:contacts",
    objects: [
      { id: 70, ref: "agent-slayer://contact-methods/70", display: "active@example.test" },
      { id: 80, ref: "agent-slayer://contact-methods/80", display: "deleted@example.test" },
    ],
    sourceEventSeqs: [41],
  }];

  assert.deepEqual(
    OrganizerStore.prototype.filterModelVisibleObjectReferences.call(holder, groups)
      .map(({ type, objects }) => ({ type, ids: objects.map(({ id }) => id) })),
    [
      { type: "contacts.contact", ids: [7] },
      { type: "contacts.method", ids: [70] },
    ],
  );
});

test("native object candidates come from selected authoritative tables and rank direct names above relationships", () => {
  const statements = [];
  const database = { prepare(sql) {
    return { all(...parameters) {
      statements.push({ sql, parameters });
      if (sql.includes("FROM contacts AS c")) return [
        { id: 7, title: "Lucas Ruffing", given_name: "Lucas", family_name: "Ruffing", contact_kind: "person", tag_labels: "family" },
      ];
      if (sql.includes("FROM todo_groups AS g")) return [{ id: 8, title: "Watches" }];
      if (sql.includes("FROM todo_personal AS task")) return [
        { id: 9, title: "Call Lucas", parent_id: 8, parent_title: "Watches", status: "todo", contact_id: 7, contact_title: "Lucas Ruffing" },
      ];
      if (sql.includes("FROM journal1_groups AS journal_group")) return [{ id: 10, title: "Exercise" }];
      if (sql.includes("FROM journal2_trackers AS tracker")) return [
        { id: 11, title: "Push-ups", unit: "reps", parent_id: 10, parent_title: "Exercise" },
      ];
      if (sql.includes("FROM journal3_entries AS entry")) return [
        { id: 12, title: "Did 30 push-ups", parent_id: 11, parent_title: "Push-ups", grandparent_id: 10, grandparent_title: "Exercise" },
      ];
      if (sql.includes("FROM todo_personal\n")) return [{ id: 9, title: "Call Lucas" }];
      if (sql.includes("FROM journal2_trackers\n")) return [{ id: 11, title: "Push-ups" }];
      return [];
    } };
  } };

  assert.deepEqual(objectSearchTerms("Do you see Lucas and Lindsey Ruffing?"), ["lucas", "lindsey", "ruffing"]);
  assert.deepEqual(objectSearchTerms("Do you see the contacts?"), []);
  assert.equal(searchNativeObjects(database, { query: "Do you see the contacts?" }).objects.length, 0);
  assert.equal(statements.length, 0);

  const contacts = searchNativeObjects(database, { query: "Lucas Ruffing" }).objects;
  assert.equal(contacts[0].ref, "agent-slayer://contacts/7");
  assert.equal(contacts[0].title, "Lucas Ruffing");
  assert.deepEqual(contacts[0].related.map(({ ref }) => ref), ["agent-slayer://todos/9"]);
  assert.ok(contacts[0].matchedOn.includes("title"));
  assert.ok(statements.some(({ parameters }) => parameters.includes("%lucas%")));
  assert.ok(statements.every(({ sql }) => !/SELECT\s+\*/iu.test(sql)));

  const exercise = searchNativeObjects(database, { query: "Exercise log items" }).objects;
  assert.equal(exercise[0].ref, "agent-slayer://journal-groups/10");
  assert.deepEqual(exercise[0].related.map(({ ref }) => ref), ["agent-slayer://journal-trackers/11"]);
  assert.ok(exercise.find(({ ref }) => ref === "agent-slayer://journal-trackers/11")?.matchedOn.includes("parent"));
  assert.equal(searchNativeObjects(database, { query: "Push ups" }).objects[0].ref,
    "agent-slayer://journal-trackers/11");
  assert.equal(searchNativeObjects(database, { query: "family" }).objects[0].ref, "agent-slayer://contacts/7");
  assert.deepEqual(nativeObjectTypes.map(({ table }) => table), [
    "contacts", "contact_methods", "todo_groups", "todo_personal", "physical_item_groups", "physical_items", "journal1_groups", "journal2_trackers", "journal3_entries",
    "calendar_events", "calendar_routines", "files", "profile_facts",
    "correspondence", "video_scripts", "content_groups", "content_items", "content_tags",
  ]);
  assert.equal(contacts[0].domainType, "contacts.contact");
  assert.equal(contacts[0].source, "native:contacts");

  statements.length = 0;
  const connectable = searchNativeObjects(database, {
    query: "Lucas", limit: 48, domainTypes: ["todos.personal_task"],
  }).objects;
  assert.deepEqual(connectable.map(({ domainType }) => domainType), ["todos.personal_task"]);
  assert.equal(statements.some(({ sql }) => sql.includes("FROM contacts AS c")), false);
  assert.equal(statements.some(({ sql }) => sql.includes("FROM todo_personal AS task")), true);
});

test("named to-do group sequences outrank similarly numbered content-library titles", () => {
  const statements = [];
  const request = "You can connect Watch Jobs 11 and 12 to the contact Ann Clark.";
  const database = { prepare(sql) {
    return { all(...parameters) {
      statements.push({ sql, parameters });
      if (sql.includes("exact_group_sequence")) return [
        { id: 131, title: "Sector 6500 Quartz", status: "todo", sequence: 11,
          parent_id: 10, parent_title: "Watch Jobs", exact_group_sequence: 1 },
        { id: 132, title: "Gucci Quartz", status: "todo", sequence: 12,
          parent_id: 10, parent_title: "Watch Jobs", exact_group_sequence: 1 },
      ];
      if (sql.includes("FROM contacts AS c")) return [
        { id: 244, title: "Ann Clark", given_name: "Ann", family_name: "Clark", contact_kind: "person" },
      ];
      if (sql.includes("FROM content_items AS content")) return [
        { id: 118, title: "What to Watch 11", parent_id: 3, parent_title: "What to Watch", content_status: "published" },
        { id: 117, title: "What to Watch 12", parent_id: 3, parent_title: "What to Watch", content_status: "published" },
      ];
      if (sql.includes("FROM todo_personal AS task")) return [
        { id: 356, title: "Link Watch Jobs to contacts", status: "todo", sequence: null,
          parent_id: 2, parent_title: "Coding" },
      ];
      return [];
    } };
  } };

  const objects = searchNativeObjects(database, { query: request, limit: 6 }).objects;
  assert.deepEqual(objects.slice(0, 2).map(({ ref }) => ref), [
    "agent-slayer://todos/131", "agent-slayer://todos/132",
  ]);
  assert.deepEqual(objects.slice(0, 2).map(({ detail }) => detail), [
    "Watch Jobs · #11 · todo", "Watch Jobs · #12 · todo",
  ]);
  assert.deepEqual(objects.slice(0, 2).map(({ sequence }) => sequence), [11, 12]);
  const exactRead = statements.find(({ sql }) => sql.includes("exact_group_sequence"));
  assert.deepEqual(exactRead.parameters, [11, 12, request, 24]);
  assert.ok(objects.find(({ ref }) => ref === "agent-slayer://contacts/244"));
});

test("request search matches a tracker typo and preserves its canonical identity", () => {
  const database = { prepare(sql) {
    return { all(...parameters) {
      if (!sql.includes("FROM journal2_trackers AS tracker")) return [];
      assert.ok(parameters.includes("%rt%"));
      return [{ id: 12, title: "Resting Heart Rate" }, { id: 13, title: "Fitness" }];
    } };
  } };
  const result = searchNativeObjects(database, {
    query: "hart", domainTypes: ["journal.tracker"], tolerateNameTypos: true, requestLookup: true,
  });
  assert.deepEqual(result.objects.map(({ id, ref, matchedOn }) => ({ id, ref, matchedOn })), [
    { id: 12, ref: "agent-slayer://journal-trackers/12", matchedOn: ["title (similar spelling)"] },
  ]);
});

test("request search prefers exact names over incidental event or measurement words", () => {
  const database = { prepare(sql) {
    return { all() {
      if (sql.includes("FROM contacts AS c")) return [
        { id: 1, title: "Babysitter" }, { id: 2, title: "UPS" },
      ];
      if (sql.includes("FROM journal2_trackers AS tracker")) return [
        { id: 3, title: "Pull-ups" }, { id: 4, title: "Stretching", unit: "minutes" },
        { id: 5, title: "Stretching after exercise" },
      ];
      return [];
    } };
  } };
  const result = searchNativeObjects(database, {
    query: "Log 110 sit ups and 5 minutes of stretching",
    domainTypes: ["contacts.contact", "journal.tracker"],
    requestLookup: true,
  });
  assert.deepEqual(result.objects.map(({ id }) => id), [4, 5]);
});

test("object search bounds text and result count before database work", () => {
  assert.throws(() => objectSearchTerms("x".repeat(401)), /at most 400 characters/u);
  assert.throws(() => objectSearchTerms(null), /at most 400 characters/u);
  assert.throws(() => searchNativeObjects({ prepare() { throw new Error("unexpected read"); } }, {
    query: "Exercise", limit: 49,
  }), /limit must be from 1 to 48/u);
  assert.throws(() => searchNativeObjects({ prepare() { throw new Error("unexpected read"); } }, {
    query: "Exercise", domainTypes: ["unknown.object"],
  }), /domain type unknown\.object is not searchable/u);
});

test("lexical search stays current while exact stable references reread retained objects", () => {
  const searchSql = [];
  const exactSql = [];
  const database = { prepare(sql) {
    return {
      all() {
        searchSql.push(sql);
        return [];
      },
      get() {
        exactSql.push(sql);
        if (sql.includes("calendar_events")) return { title: "Future meeting" };
        if (sql.includes("todo_personal")) return { title: "Open task" };
        return undefined;
      },
    };
  } };

  searchNativeObjects(database, { query: "meeting task" });
  const todoSearch = searchSql.find((sql) => sql.includes("FROM todo_personal AS task"));
  const eventSearch = searchSql.find((sql) => sql.includes("FROM calendar_events AS event"));
  assert.match(todoSearch, /task\.status IN \('todo', 'ai_suggested'\)/u);
  assert.doesNotMatch(todoSearch, /status NOT IN/u);
  assert.match(eventSearch, /COALESCE\(event\.ends_at_utc, event\.starts_at_utc\) >= DATE_SUB\(UTC_TIMESTAMP\(3\), INTERVAL 1 MONTH\)/u);

  const selected = [{
    mention: "@Open task", type: "todos.personal_task", source: "native:todos",
    id: 9, ref: "agent-slayer://todos/9", display: "Open task",
  }, {
    mention: "@Future meeting", type: "calendar.event", source: "native:calendar",
    id: 14, ref: "agent-slayer://calendar-events/14", display: "Future meeting",
  }];
  assert.equal(resolveNativeObjectCandidates(database, selected).length, 2);
  const todoExact = exactSql.find((sql) => sql.includes("FROM todo_personal"));
  const eventExact = exactSql.find((sql) => sql.includes("FROM calendar_events"));
  assert.match(todoExact, /WHERE personal_task_id = \? AND 1 = 1 LIMIT 1/u);
  assert.match(eventExact, /WHERE calendar_event_id = \? AND 1 = 1 LIMIT 1/u);
});

test("native object context is advertised and read only after strict view selection", async () => {
  const registry = new ToolRegistry();
  registry.registerCapability({ id: "search", title: "Global search" });
  const calls = [];
  registerNativeObjectContextView(registry, {
    searchNativeObjects(input) {
      calls.push(input);
      return { source: "native_mariadb_object_tables", capturedAtUtc: "2026-09-15T12:00:00.000Z",
        objects: [{
          type: "contact", domainType: "contacts.contact", source: "native:contacts",
          table: "contacts", id: 7, ref: "agent-slayer://contacts/7", title: "Lucas Ruffing",
          fields: {
            contact_id: 7, ref: "agent-slayer://contacts/7", display_name: "Lucas Ruffing",
          },
          matchedOn: ["title"], related: [],
        }] };
    },
  });
  const advertised = registry.capabilityManifest("search").contextViews[0];
  assert.equal(advertised.id, "search.native_object_candidates");
  assert.equal(advertised.maximumItems, 506);
  assert.deepEqual(calls, []);
  const prepared = await registry.prepareContext(["search.native_object_candidates"], {
    requestText: "Do you see Lucas Ruffing?",
  });
  assert.deepEqual(calls, [{ query: "Do you see Lucas Ruffing?", limit: 6 }]);
  assert.equal(prepared[0].source, "native_mariadb_object_tables");
  assert.match(prepared[0].text, /agent-slayer:\/\/contacts\/7/u);
  const [candidate] = JSON.parse(prepared[0].text).objects;
  assert.equal(candidate.contact_id, 7);
  assert.equal(Object.hasOwn(candidate, "id"), false);
});

test("content hydration exposes the real primary key and cheap routing fields without a generic id", async () => {
  const database = { prepare(sql) {
    return { all() {
      if (!sql.includes("FROM content_items AS content")) return [];
      return [{
        id: 168,
        title: "Primary-key hydration",
        parent_id: 12,
        parent_title: "Agent notes",
        sequence: 44,
        content_status: "published",
        version: "2026-11-08T14:30:00.000Z",
      }];
    } };
  } };
  const result = searchNativeObjects(database, {
    query: "Primary-key hydration", limit: 1, domainTypes: ["video.content_item"],
  });
  const registry = new ToolRegistry();
  registry.registerCapability({ id: "search", title: "Global search" });
  registerNativeObjectContextView(registry, { searchNativeObjects() { return result; } });
  const [prepared] = await registry.prepareContext(["search.native_object_candidates"], {
    requestText: "Find Primary-key hydration.",
  });
  const [candidate] = JSON.parse(prepared.text).objects;
  assert.deepEqual(candidate, {
    object_type: "video.content_item",
    source: "native:video",
    source_table: "content_items",
    content_id: 168,
    content_ref: "agent-slayer://content-items/168",
    content_title: "Primary-key hydration",
    content_group_id: 12,
    sequence: 44,
    content_status: "published",
    groupId: 12,
    contentStatus: "published",
    version: "2026-11-08T14:30:00.000Z",
    detail: "Agent notes · published",
    matched_on: ["title"],
    related: [],
  });
  assert.equal(Object.hasOwn(candidate, "id"), false);
});

test("composer object selections retain exact searchable identity fields", () => {
  const selected = normalizeSelectedObjectCandidates([{
    mention: "@Lucas Ruffing",
    type: "contacts.contact",
    source: "native:contacts",
    id: 7,
    ref: "agent-slayer://contacts/7",
    display: "Lucas Ruffing",
  }]);
  assert.deepEqual(selected, [{
    mention: "@Lucas Ruffing", type: "contacts.contact", source: "native:contacts",
    id: 7, ref: "agent-slayer://contacts/7", display: "Lucas Ruffing",
  }]);
  assert.throws(() => normalizeSelectedObjectCandidates([{
    ...selected[0], ref: "agent-slayer://contacts/8",
  }]), /not a valid Contact identity/u);
  assert.throws(() => normalizeSelectedObjectCandidates([{
    ...selected[0], mention: "@Someone else",
  }]), /not a valid Contact identity/u);
  assert.deepEqual(normalizeSelectedObjectCandidates([{
    ...selected[0], mention: "@Lucas Ruffing — Contact #7",
  }])[0].mention, "@Lucas Ruffing — Contact #7");

  const cardSelections = nativeObjectTypes.map((definition, index) => {
    const id = index + 1;
    const display = `Selected ${definition.label}`;
    return {
      mention: `@${display}`,
      type: definition.domainType,
      source: definition.source,
      id,
      ref: `${definition.refPrefix}${id}`,
      display,
    };
  });
  assert.deepEqual(
    normalizeSelectedObjectCandidates(cardSelections).map(({ type, id }) => ({ type, id })),
    cardSelections.map(({ type, id }) => ({ type, id })),
  );
});

test("numbered mentions retain the original title and exact object identity", () => {
  const library = {
    type: "video.content_item", source: "native:video", id: 221,
    ref: "agent-slayer://content-items/221", display: "Keyboard Capture from Scratch",
  };
  const todo = {
    type: "todos.personal_task", source: "native:todos", id: 132,
    ref: "agent-slayer://todos/132", display: "Replace battery",
  };
  for (const selection of [
    { ...library, mention: "@#89 Keyboard Capture from Scratch" },
    { ...library, mention: "@#89 Keyboard Capture from Scratch — Content item #221" },
    { ...library, mention: "@Keyboard Capture from Scratch" },
    { ...todo, mention: "@#12 Replace battery" },
  ]) {
    assert.deepEqual(normalizeSelectedObjectCandidates([selection]), [selection]);
  }
  assert.throws(() => normalizeSelectedObjectCandidates([{
    ...library, mention: "@#89 Other title",
  }]), /not a valid Content item identity/u);
  assert.throws(() => normalizeSelectedObjectCandidates([{
    ...library, ref: "agent-slayer://content-items/89", mention: "@#89 Keyboard Capture from Scratch",
  }]), /not a valid Content item identity/u);
});

test("composer calendar selections retain distinct exact occurrences of one recurring master", () => {
  const base = {
    mention: "@Vince Art Class",
    type: "calendar.event",
    source: "native:calendar",
    id: 2948,
    ref: "agent-slayer://calendar-events/2948",
    display: "Vince Art Class",
  };
  const first = { ...base, occurrenceStartsAtUtc: "2026-10-21T20:15:00.000Z" };
  const second = { ...base, occurrenceStartsAtUtc: "2026-10-28T20:15:00.000Z" };

  assert.deepEqual(normalizeSelectedObjectCandidates([first, second, first]), [first, second]);
  assert.throws(() => normalizeSelectedObjectCandidates([{
    ...first, occurrenceStartsAtUtc: "2026-10-21 20:15",
  }]), /not a valid calendar occurrence identity/u);
  assert.throws(() => normalizeSelectedObjectCandidates([{
    mention: "@Task", type: "todos.personal_task", source: "native:todos",
    id: 7, ref: "agent-slayer://todos/7", display: "Task",
    occurrenceStartsAtUtc: "2026-10-21T20:15:00.000Z",
  }]), /not a valid calendar occurrence identity/u);
});

test("exact occurrence selections reread a recurring master and reject a non-recurring event", () => {
  const rows = new Map([
    [2948, { title: "Vince Art Class", recurrence_rule: "FREQ=WEEKLY;BYDAY=WE" }],
    [3000, { title: "One-time meeting", recurrence_rule: null }],
  ]);
  const database = { prepare(sql) {
    assert.match(sql, /recurrence_rule/u);
    return { get(id) { return rows.get(id); } };
  } };
  const selection = (id, display) => ({
    mention: `@${display}`, type: "calendar.event", source: "native:calendar",
    id, ref: `agent-slayer://calendar-events/${id}`, display,
    occurrenceStartsAtUtc: "2026-10-21T20:15:00.000Z",
  });

  const resolved = resolveNativeObjectCandidates(database, [
    selection(2948, "Vince Art Class"), selection(3000, "One-time meeting"),
  ]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 2948);
  assert.equal(resolved[0].occurrenceStartsAtUtc, "2026-10-21T20:15:00.000Z");
});

test("the organizer verifies selected occurrence timestamps against the current expanded series", () => {
  const database = { prepare() {
    return { get() { return { title: "Vince Art Class", recurrence_rule: "FREQ=WEEKLY;BYDAY=WE" }; } };
  } };
  const selectedCandidates = ["2026-10-21T20:15:00.000Z", "2026-10-28T20:15:00.000Z"]
    .map((occurrenceStartsAtUtc) => ({
      mention: "@Vince Art Class", type: "calendar.event", source: "native:calendar",
      id: 2948, ref: "agent-slayer://calendar-events/2948", display: "Vince Art Class",
      occurrenceStartsAtUtc,
    }));
  const holder = {
    database,
    listCalendar({ from, to, strictBounds, includeBirthdays }) {
      assert.equal(from, "2026-10-21T20:15:00.000Z");
      assert.equal(to, "2026-10-28T20:15:00.001Z");
      assert.equal(strictBounds, true);
      assert.equal(includeBirthdays, false);
      return [{
        id: "recurrence:2948:2026-10-21T20:15:00.000Z",
        seriesId: 2948,
        startsAtUtc: "2026-10-21T20:15:00.000Z",
        isGeneratedOccurrence: true,
      }];
    },
  };

  const resolved = OrganizerStore.prototype.resolveNativeObjectCandidates.call(holder, selectedCandidates);
  assert.deepEqual(resolved.map(({ occurrenceStartsAtUtc }) => occurrenceStartsAtUtc), [
    "2026-10-21T20:15:00.000Z",
  ]);
});

test("searchable contact methods remain rereadable by exact stable reference", () => {
  const database = { prepare(sql) {
    assert.match(sql, /FROM contact_methods/u);
    assert.match(sql, /contact_id IN \(SELECT contact_id FROM contacts/u);
    return { get(id) {
      assert.equal(id, 9);
      return { title: "Work: alice@example.com" };
    } };
  } };
  const selected = [{
    mention: "@Work: alice@example.com", type: "contacts.method", source: "native:contacts",
    id: 9, ref: "agent-slayer://contact-methods/9", display: "Work: alice@example.com",
  }];

  assert.deepEqual(resolveNativeObjectCandidates(database, selected), [{
    type: "contact_method", domainType: "contacts.method", source: "native:contacts",
    table: "contact_methods", id: 9, ref: "agent-slayer://contact-methods/9",
    label: "Contact method", title: "Work: alice@example.com", detail: "",
    matchedOn: ["selected stable reference"], related: [], fields: {
      contact_method_id: 9, method_ref: "agent-slayer://contact-methods/9",
      method_display: "Work: alice@example.com",
    },
  }]);
});

test("bulk composer selection accepts 500 exact objects and rejects 501 without truncation", () => {
  const selections = Array.from({ length: 500 }, (_, index) => ({
    mention: `@Task ${index + 1}`,
    type: "todos.personal_task",
    source: "native:todos",
    id: index + 1,
    ref: `agent-slayer://todos/${index + 1}`,
    display: `Task ${index + 1}`,
  }));
  assert.equal(normalizeSelectedObjectCandidates(selections).length, 500);
  assert.throws(() => normalizeSelectedObjectCandidates([
    ...selections,
    { ...selections[0], id: 501, ref: "agent-slayer://todos/501", display: "Task 501", mention: "@Task 501" },
  ]), /At most 500 selected objects are allowed/u);
});

test("composer selections are verified by stable ID without ranked-search truncation", () => {
  const statements = [];
  const database = { prepare(sql) {
    return { get(id) {
      statements.push({ sql, id });
      return id === 7 ? { title: "Lucas Ruffing" } : undefined;
    } };
  } };
  const input = [{
    mention: "@Lucas Ruffing",
    type: "contacts.contact",
    source: "native:contacts",
    id: 7,
    ref: "agent-slayer://contacts/7",
    display: "Lucas Ruffing",
  }];

  assert.deepEqual(resolveNativeObjectCandidates(database, input), [{
    type: "contact", domainType: "contacts.contact", source: "native:contacts",
    table: "contacts", id: 7, ref: "agent-slayer://contacts/7", label: "Contact",
    title: "Lucas Ruffing", detail: "", matchedOn: ["selected stable reference"], related: [],
    fields: { contact_id: 7, ref: "agent-slayer://contacts/7", display_name: "Lucas Ruffing" },
  }]);
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql, /WHERE contact_id = \? AND status <> 'inactive' LIMIT 1/u);
  assert.equal(statements[0].id, 7);

  assert.deepEqual(resolveNativeObjectCandidates(database, [{
    ...input[0], display: "Lucas R.", mention: "@Lucas R.",
  }])[0].title, "Lucas Ruffing");
});

test("content discovery includes every current lifecycle state", () => {
  const source = fs.readFileSync(new URL("../src/native-object-search.mjs", import.meta.url), "utf8");
  assert.match(
    source,
    /content\.content_status IN \('draft', 'unlisted', 'published'\)/u,
  );
});


test("the object picker finds a Library tag by exact ID and rereads its current label", () => {
  const database = { prepare(sql) {
    assert.match(sql, /FROM content_tags/u);
    return {
      all(id) {
        assert.equal(id, 7);
        return [{ id, title: "Coding Terminology", slug: "coding-terminology", exact_tag_id: 1 }];
      },
      get(id) {
        assert.equal(id, 7);
        return { tag_id: id, title: "Coding Vocabulary", slug: "coding-terminology" };
      },
    };
  } };
  const [tag] = searchNativeObjects(database, { query: "7", domainTypes: ["video.content_tag"] }).objects;
  assert.equal(tag.domainType, "video.content_tag");
  assert.deepEqual(tag.fields, {
    tag_id: 7, tag_ref: "agent-slayer://content-tags/7", label: "Coding Terminology", slug: "coding-terminology",
  });
  const [selected] = resolveNativeObjectCandidates(database, [{
    mention: "@Coding Terminology — Library tag #7", type: tag.domainType, source: tag.source,
    display: tag.title, id: tag.id, ref: tag.ref,
  }]);
  assert.equal(selected.title, "Coding Vocabulary");
  assert.equal(selected.fields.tag_id, 7);
});


test("picker title search uses one bounded query across eligible objects and omits descriptions and related reads", async () => {
  let calls = 0;
  const rows = [
    { object_type: "content_tag", id: "32", title: "Vibe Coding Philosophies" },
    { object_type: "content_item", id: "221", title: "Philosophies in Practice" },
  ];
  const database = { async all(sql, parameters) {
    calls++;
    assert.match(sql, /UNION ALL/u);
    assert.match(sql, /content_group.archived_at_utc IS NULL/u);
    assert.doesNotMatch(sql, /content\.description|personal_notes|GROUP_CONCAT/u);
    assert.ok(parameters.includes("losoph"));
    return rows;
  } };
  const result = await searchNativeObjectTitles(database, {
    query: "losoph", domainTypes: ["video.content_tag", "video.content_item"],
  });
  assert.equal(calls, 1);
  assert.equal(result.complete, true);
  assert.ok(result.objects.some(({ ref }) => ref === "agent-slayer://content-tags/32"));
  assert.ok(result.objects.every((object) => !Object.hasOwn(object, "related")));
});

test("picker snapshots detect additional titles per type and keep a bounded share from each type", async () => {
  const database = { async all(sql, parameters) {
    assert.match(sql, /UNION ALL/u);
    assert.deepEqual(parameters, [25, 25]);
    return [
      ...Array.from({ length: 25 }, (_, i) => ({ object_type: "content_tag", id: i + 1, title: `Tag ${i + 1}` })),
      { object_type: "content_item", id: 221, title: "Video" },
    ];
  } };
  const result = await searchNativeObjectTitles(database, { domainTypes: ["video.content_tag", "video.content_item"] });
  assert.equal(result.complete, false);
  assert.equal(result.objects.filter(({ type }) => type === "content_tag").length, 24);
  assert.equal(result.objects.filter(({ type }) => type === "content_item").length, 1);
});

test("local picker searches titles by substring and numbers by sequence, with an optional group", () => {
  const objects = [
    { id: 32, ref: "tag:32", title: "Vibe Coding Philosophies" },
    { id: 33, ref: "tag:33", title: "Philosophies" },
    { id: 221, ref: "video:221", title: "My Coding Philosophy", sequence: 32, groupName: "Livestreams" },
    { id: 104, ref: "job:104", title: "Replace battery", sequence: 32, groupName: "Watch Jobs" },
  ];
  assert.deepEqual(matchingObjectTitles(objects, "philosophies", 48).map(({ id }) => id), [33, 32]);
  assert.deepEqual(matchingObjectTitles(objects, "losophies vibe", 48).map(({ id }) => id), [32]);
  assert.deepEqual(matchingObjectTitles(objects, "philo", 48).map(({ id }) => id), [221, 33, 32]);
  assert.deepEqual(matchingObjectTitles(objects, "32", 48).map(({ id }) => id), [221, 104]);
  assert.deepEqual(matchingObjectTitles(objects, "#32", 48).map(({ id }) => id), [221, 104]);
  assert.deepEqual(matchingObjectTitles(objects, "Watch Jobs #32", 48).map(({ id }) => id), [104]);
  assert.deepEqual(matchingObjectTitles(objects, "#32 Replace battery", 48).map(({ id }) => id), [104]);
  assert.deepEqual(matchingObjectTitles(objects, "Replace #32 battery", 48).map(({ id }) => id), [104]);
  assert.deepEqual(matchingObjectTitles(objects, "32 Coding Philosophy", 48).map(({ id }) => id), [221]);
  assert.deepEqual(matchingObjectTitles(objects, "Coding Philosophy #32", 48).map(({ id }) => id), [221]);
  assert.deepEqual(matchingObjectTitles(objects, "Livestreams 32", 48).map(({ id }) => id), [221]);
  assert.deepEqual(matchingObjectTitles(objects, "221", 48), []);
});

test("picker numeric fallback looks up scoped sequence columns and returns exact underlying identities", async () => {
  const database = { all(sql, parameters) {
    assert.match(sql, /task\.sequence = \?/u);
    assert.match(sql, /content\.sequence = \?/u);
    assert.doesNotMatch(sql, /(?:personal_task_id|content_id) = \?|FROM content_tags|FROM contacts/u);
    assert.deepEqual(parameters, [32, 25, 32, 25]);
    return [
      { object_type: "todo", id: "104", title: "Replace battery", sequence_no: "32", group_name: "Watch Jobs" },
      { object_type: "content_item", id: "221", title: "Vibe Coding", sequence_no: "32", group_name: "Livestreams" },
    ];
  } };
  const { objects } = await searchNativeObjectTitles(database, { query: "#32" });
  assert.deepEqual(objects.map(({ ref, sequence, groupName }) => ({ ref, sequence, groupName })), [
    { ref: "agent-slayer://todos/104", sequence: 32, groupName: "Watch Jobs" },
    { ref: "agent-slayer://content-items/221", sequence: 32, groupName: "Livestreams" },
  ]);
  assert.deepEqual(await searchNativeObjectTitles(database, { query: "32", domainTypes: ["video.content_tag"] }),
    { objects: [], complete: true });
});


test("picker fallback searches the number and title words together in either order", async () => {
  const database = { all(sql, parameters) {
    assert.match(sql, /content\.sequence = \?/u);
    assert.match(sql, /CONCAT_WS\(' ', content_group\.name,/u);
    assert.deepEqual(parameters, [89, "verbose", "chronology", 25]);
    return [{ object_type: "content_item", id: "221", title: "Verbose Chronology Script", sequence_no: 89, group_name: "Time v3" }];
  } };
  for (const query of ["#89 Verbose Chronology", "Verbose Chronology #89"]) {
    const { objects } = await searchNativeObjectTitles(database, { query, domainTypes: ["video.content_item"] });
    assert.deepEqual(objects.map(({ title, sequence }) => ({ title, sequence })), [{ title: "Verbose Chronology Script", sequence: 89 }]);
  }
});

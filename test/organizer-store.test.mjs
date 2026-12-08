import assert from "node:assert/strict";
import test from "node:test";
import { OrganizerInputError, OrganizerStore } from "../src/organizer-store.mjs";
import { temporaryDatabase } from "./helpers.mjs";

test("calendar events use the existing tables with optimistic concurrency and safe deletion", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createCalendar({
      title: "Dentist",
      startsAtUtc: "2026-08-18T19:00:00.000Z",
      endsAtUtc: "2026-08-18T20:00:00.000Z",
      timeZone: "America/New_York",
    });
    assert.equal(created.status, "active");
    assert.equal(organizer.listCalendar({
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-09-01T00:00:00.000Z",
    }).some(({ id }) => id === created.id), true);

    const updated = organizer.updateCalendar(created.id, {
      version: created.version,
      title: "Dental cleaning",
      status: "archived",
    });
    assert.equal(updated.title, "Dental cleaning");
    assert.equal(updated.status, "archived");
    assert.equal(organizer.listCalendar({
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-09-01T00:00:00.000Z",
    }).some(({ id }) => id === created.id), false);
    assert.throws(
      () => organizer.updateCalendar(created.id, { version: created.version, title: "Stale" }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.throws(
      () => organizer.deleteCalendar(created.id, { version: created.version }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    const deleted = organizer.deleteCalendar(created.id, { version: updated.version });
    assert.equal(deleted.deleted.title, "Dental cleaning");
    assert.equal(organizer.getCalendar(created.id), null);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'calendar.event.deleted'
    `).get().count, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("calendar events can create, display, edit, and stop recurring series", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createCalendar({
      title: "Weekly planning",
      startsAtUtc: "2026-08-17T13:00:00.000Z",
      endsAtUtc: "2026-08-17T14:00:00.000Z",
      timeZone: "America/New_York",
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;COUNT=3",
    });
    assert.equal(created.recurrenceRule, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;COUNT=3");

    const occurrences = organizer.listCalendar({
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-09-15T00:00:00.000Z",
    }).filter(({ seriesId }) => seriesId === created.id);
    assert.equal(occurrences.length, 3);
    assert.equal(occurrences[0].seriesStartsAtUtc, created.startsAtUtc);
    assert.equal(occurrences[0].seriesEndsAtUtc, created.endsAtUtc);

    const updated = organizer.updateCalendar(created.id, {
      version: created.version,
      recurrenceRule: null,
    });
    assert.equal(updated.recurrenceRule, null);
    assert.equal(organizer.listCalendar({
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-09-15T00:00:00.000Z",
    }).filter(({ id }) => id === created.id).length, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("calendar search matches all terms across stored event details and optionally includes archived events", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const matching = organizer.createCalendar({
      title: "Dental cleaning",
      description: "Bring insurance card",
      location: "Main Street clinic",
      startsAtUtc: "2099-08-18T19:00:00.000Z",
      endsAtUtc: "2099-08-18T20:00:00.000Z",
      timeZone: "America/New_York",
    });
    organizer.createCalendar({
      title: "Garden planning",
      description: "Bring sketches",
      startsAtUtc: "2099-08-19T19:00:00.000Z",
    });
    organizer.createCalendar({
      title: "Archived dental follow-up",
      location: "Main Street clinic",
      startsAtUtc: "2099-08-20T19:00:00.000Z",
      status: "archived",
    });
    const percentage = organizer.createCalendar({
      title: "Plan the 100% milestone",
      startsAtUtc: "2099-08-21T19:00:00.000Z",
    });

    const active = organizer.searchCalendar({ query: "cleaning Main", limit: 20 });
    assert.equal(active.query, "cleaning Main");
    assert.deepEqual(active.events.map(({ id }) => id), [matching.id]);
    assert.equal(active.events[0].location, "Main Street clinic");

    assert.equal(organizer.searchCalendar({ query: "archived dental" }).events.length, 0);
    assert.equal(organizer.searchCalendar({
      query: "archived dental",
      includeArchived: true,
    }).events[0].status, "archived");
    assert.deepEqual(
      organizer.searchCalendar({ query: "%" }).events.map(({ id }) => id),
      [percentage.id],
    );
    assert.throws(() => organizer.searchCalendar({ query: "   " }), /query is required/);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contacts support searchable-page data, multiple methods, and safe edits", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createContact({
      kind: "person",
      displayName: "Alex Rivera",
      givenName: "Alex",
      familyName: "Rivera",
      birthDate: "--08-18",
      notes: "Met through the neighborhood garden.",
      tags: ["Friend", "Garden"],
      methods: [
        { kind: "email", label: "Personal", value: "Alex@Example.test", isPrimary: true },
        { kind: "phone", label: "Mobile", value: "+1 (555) 010-0200" },
      ],
    });
    assert.equal(created.displayName, "Alex Rivera");
    assert.equal(created.methods.length, 2);
    assert.deepEqual(created.tags, ["Friend", "Garden"]);
    assert.equal(created.methods[0].kind, "email");
    assert.equal(organizer.listContacts()[0].birthDate, "--08-18");

    const email = created.methods.find(({ kind }) => kind === "email");
    const updated = organizer.updateContact(created.id, {
      version: created.version,
      status: "inactive",
      methods: [{ ...email, value: "alex.rivera@example.test" }],
    });
    assert.equal(updated.status, "inactive");
    assert.equal(updated.givenName, "Alex");
    assert.equal(updated.familyName, "Rivera");
    assert.equal(updated.methods.length, 1);
    assert.equal(updated.methods[0].id, email.id);
    assert.deepEqual(organizer.listContacts(), []);
    assert.equal(organizer.listContacts({ scope: "all" })[0].displayName, "Alex Rivera");
    assert.deepEqual(organizer.filterModelVisibleObjectReferences([{
      mention: "Contacts from an earlier exchange",
      role: "subject",
      type: "contacts.contact",
      source: "native:contacts",
      objects: [{ id: created.id, ref: `agent-slayer://contacts/${created.id}`, display: "Alex Rivera" }],
      sourceEventSeqs: [41],
    }, {
      mention: "Contact methods from an earlier exchange",
      role: "subject",
      type: "contacts.method",
      source: "native:contacts",
      objects: [{
        id: email.id,
        ref: `agent-slayer://contact-methods/${email.id}`,
        display: "Personal: Alex@Example.test",
      }],
      sourceEventSeqs: [41],
    }, {
      mention: "Unrelated task",
      role: "subject",
      type: "todos.personal_task",
      source: "native:todos",
      objects: [{ id: 9, ref: "agent-slayer://todos/9", display: "Unrelated task" }],
      sourceEventSeqs: [42],
    }]), [{
      mention: "Unrelated task",
      role: "subject",
      type: "todos.personal_task",
      source: "native:todos",
      objects: [{ id: 9, ref: "agent-slayer://todos/9", display: "Unrelated task" }],
      sourceEventSeqs: [42],
    }]);
    assert.throws(
      () => organizer.updateContact(created.id, { version: "stale", displayName: "Stale" }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.throws(
      () => organizer.createContact({ displayName: "Bad birthday", birthDate: "--02-30" }),
      (error) => error instanceof OrganizerInputError && /birthDate/.test(error.message),
    );
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events
      WHERE event_type IN ('contact.created', 'contact.updated')
    `).get().count, 2);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contacts allow only one primary method of each type", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    assert.throws(() => organizer.createContact({
      displayName: "Alex Rivera",
      methods: [
        { kind: "email", value: "alex.personal@example.test", isPrimary: true },
        { kind: "email", value: "alex.work@example.test", isPrimary: true },
      ],
    }), /Only one primary email contact method is allowed/);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contacts resolve an existing active Time v3 handle to its person id", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target, {
    resolveTimeV3Handle: (value) => String(value).replace(/^@/u, "").toLowerCase() === "vince"
      ? { personId: 7, handle: "@vince", status: "active" }
      : null,
  });
  try {
    const created = organizer.createContact({
      displayName: "Vince",
      methods: [{ kind: "timev3_person", value: "vince", canReceive: true }],
    });
    assert.deepEqual(created.methods.map(({ kind, value, normalizedValue }) => ({ kind, value, normalizedValue })), [{
      kind: "timev3_person", value: "@vince", normalizedValue: "7",
    }]);
    assert.throws(() => organizer.createContact({
      displayName: "Pending person",
      methods: [{ kind: "timev3_person", value: "pending" }],
    }), /No active Time v3 account has @pending/u);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("mobile contacts identify the canonical contacts linked to one Android device", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const linked = organizer.createContact({
      displayName: "Phone Person",
      methods: [{ kind: "phone", value: "+1 555 010 0200" }],
    });
    const agentOnly = organizer.createContact({ displayName: "Agent Only" });
    organizer.database.prepare(`
      INSERT INTO contact_source_aliases (
        contact_id, source, external_id, observed_display_name,
        first_observed_at_utc, last_observed_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      linked.id,
      "android:0123456789abcdef0123456789abcdef",
      "a".repeat(64),
      linked.displayName,
      "2026-11-02T12:00:00.000Z",
      "2026-11-02T12:00:00.000Z",
    );

    const contacts = organizer.listMobileContacts({
      deviceId: "0123456789ABCDEF0123456789ABCDEF",
      limit: 100,
    });
    assert.equal(contacts.find(({ id }) => id === linked.id).androidContactExternalId, "a".repeat(64));
    assert.equal(contacts.find(({ id }) => id === agentOnly.id).androidContactExternalId, null);
    assert.throws(
      () => organizer.listMobileContacts({ deviceId: "not-a-device" }),
      /deviceId must be the Android device identifier/u,
    );
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("bulk contact tagging and deletion are version-checked and atomic", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const first = organizer.createContact({
      displayName: "First Contact",
      tags: ["Friend"],
      methods: [{ kind: "email", value: "first@example.test" }],
    });
    const second = organizer.createContact({ displayName: "Second Contact", tags: ["Work"] });
    const retained = organizer.createContact({ displayName: "Retained Contact", tags: ["Keep"] });

    const tagged = organizer.bulkContacts({
      action: "add_tag",
      tag: "Holiday Card",
      contacts: [
        { id: first.id, expectedVersion: first.version },
        { id: second.id, expectedVersion: second.version },
      ],
    });
    assert.deepEqual(tagged, { action: "add_tag", affectedCount: 2, tag: "Holiday Card" });
    assert.deepEqual(organizer.getContact(first.id).tags, ["Friend", "Holiday Card"]);
    assert.deepEqual(organizer.getContact(second.id).tags, ["Holiday Card", "Work"]);
    assert.deepEqual(organizer.getContact(retained.id).tags, ["Keep"]);

    const firstTagged = organizer.getContact(first.id);
    const secondTagged = organizer.getContact(second.id);
    const secondChanged = organizer.updateContact(second.id, {
      version: secondTagged.version,
      notes: "Changed after selection",
    });
    assert.throws(
      () => organizer.bulkContacts({
        action: "delete",
        contacts: [
          { id: first.id, expectedVersion: firstTagged.version },
          { id: second.id, expectedVersion: secondTagged.version },
        ],
      }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.ok(organizer.getContact(first.id));
    assert.ok(organizer.getContact(second.id));

    const deleted = organizer.bulkContacts({
      action: "delete",
      contacts: [
        { id: first.id, expectedVersion: firstTagged.version },
        { id: second.id, expectedVersion: secondChanged.version },
      ],
    });
    assert.deepEqual(deleted, { action: "delete", affectedCount: 2 });
    assert.equal(organizer.getContact(first.id), null);
    assert.equal(organizer.getContact(second.id), null);
    assert.equal(organizer.getContact(retained.id).displayName, "Retained Contact");
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM contacts_tags_join
      WHERE record_type = 'contact' AND record_id IN (?, ?)
    `).get(String(first.id), String(second.id)).count, 0);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events
      WHERE event_type IN ('contacts.tag_added', 'contacts.deleted')
    `).get().count, 2);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contact tag rename merges existing destinations without touching other record types", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const first = organizer.createContact({ displayName: "First", tags: ["Old Tag", "Target"] });
    const second = organizer.createContact({ displayName: "Second", tags: ["Old Tag"] });
    const third = organizer.createContact({ displayName: "Third", tags: ["Target"] });
    const oldTag = organizer.database.prepare("SELECT tag_id FROM tags WHERE slug = 'old-tag'").get();
    organizer.database.prepare(`
      INSERT INTO contacts_tags_join (tag_id, record_type, record_id)
      VALUES (?, 'future_record', 'example')
    `).run(oldTag.tag_id);

    const renamed = organizer.renameContactTag({ currentTag: "Old Tag", newTag: "Target" });
    assert.deepEqual(renamed, {
      previousTag: "Old Tag",
      tag: "Target",
      affectedContactCount: 2,
      mergedWithExistingTag: true,
    });
    assert.deepEqual(organizer.getContact(first.id).tags, ["Target"]);
    assert.deepEqual(organizer.getContact(second.id).tags, ["Target"]);
    assert.deepEqual(organizer.getContact(third.id).tags, ["Target"]);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM contacts_tags_join
      WHERE tag_id = ? AND record_type = 'contact'
    `).get(oldTag.tag_id).count, 0);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM contacts_tags_join
      WHERE tag_id = ? AND record_type = 'future_record'
    `).get(oldTag.tag_id).count, 1);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'contacts.tag_renamed'
    `).get().count, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contact merges combine methods and tags while retaining inactive source records", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const kept = organizer.createContact({
      displayName: "Jordan Lee",
      givenName: "Jordan",
      tags: ["Friend"],
      methods: [{ kind: "email", value: "jordan@example.test", isPrimary: true }],
    });
    const duplicate = organizer.createContact({
      displayName: "Jordan A. Lee",
      familyName: "Lee",
      birthDate: "1985-03-12",
      notes: "Met at the library.",
      tags: ["Library"],
      methods: [
        { kind: "email", value: "JORDAN@example.test" },
        { kind: "email", value: "jordan.work@example.test", isPrimary: true },
        { kind: "phone", value: "+1 555 010 0199" },
      ],
    });
    const merged = organizer.mergeContacts({
      keepContactId: kept.id,
      mergeContactIds: [duplicate.id],
      versions: { [kept.id]: kept.version, [duplicate.id]: duplicate.version },
    });
    assert.equal(merged.contact.displayName, "Jordan Lee");
    assert.notEqual(merged.contact.version, kept.version);
    assert.equal(merged.contact.familyName, "Lee");
    assert.equal(merged.contact.birthDate, "1985-03-12");
    assert.deepEqual(merged.contact.methods.map(({ kind }) => kind), ["email", "email", "phone"]);
    assert.equal(merged.contact.methods.filter(({ kind, isPrimary }) => kind === "email" && isPrimary).length, 1);
    assert.deepEqual(merged.contact.tags, ["Friend", "Library"]);
    assert.equal(organizer.listContacts().length, 1);
    const source = organizer.listContacts({ scope: "all" }).find(({ id }) => id === duplicate.id);
    assert.equal(source.status, "inactive");
    assert.match(source.notes, /Merged into Jordan Lee/);
    const birthdays = organizer.listCalendar({
      from: "2026-03-11T00:00:00.000Z",
      to: "2026-03-14T00:00:00.000Z",
    }).filter(({ sourceKind }) => sourceKind === "contact_birthday");
    assert.deepEqual(birthdays.map(({ contactId }) => contactId), [kept.id]);
    assert.throws(
      () => organizer.updateContact(kept.id, { version: kept.version, displayName: "Stale merge edit" }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'contacts.merged'
    `).get().count, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contact duplicate review requires a shared name part and method to connect different full names", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const first = organizer.createContact({
      displayName: "Aaron Williams",
      methods: [
        { kind: "email", value: "aaron@example.test" },
        { kind: "phone", value: "+1 (555) 010-0101" },
      ],
    });
    const second = organizer.createContact({
      displayName: "AARON-WILLIAMS",
      methods: [{ kind: "email", value: "AARON@example.test" }],
    });
    const third = organizer.createContact({
      displayName: "Anne Ritchie",
      methods: [
        { kind: "email", value: "anne@example.test" },
        { kind: "phone", value: "1-555-010-0101" },
      ],
    });
    const fourth = organizer.createContact({
      displayName: "ANNE RITCHIE",
      methods: [{ kind: "email", value: "ANNE@example.test" }],
    });
    const ranked = organizer.createContact({
      displayName: "SSgt. Allen",
      methods: [{ kind: "phone", value: "+1 555 010 0199" }],
    });
    const named = organizer.createContact({
      displayName: "Brandon Allen",
      methods: [{ kind: "phone", value: "1-555-010-0199" }],
    });
    organizer.createContact({
      displayName: "Inactive copy",
      status: "inactive",
      methods: [{ kind: "phone", value: "1-555-010-0199" }],
    });

    const review = organizer.listContactDuplicates({ limit: 10 });
    assert.equal(review.activeContactCount, 6);
    assert.equal(review.scannedContactCount, 6);
    assert.equal(review.scanTruncated, false);
    assert.equal(review.totalDuplicateGroups, 3);
    assert.equal(review.hasMore, false);
    const aaronGroup = review.groups.find(({ contactIds }) => contactIds.includes(first.id));
    const anneGroup = review.groups.find(({ contactIds }) => contactIds.includes(third.id));
    const allenGroup = review.groups.find(({ contactIds }) => contactIds.includes(ranked.id));
    assert.deepEqual(new Set(aaronGroup.contactIds), new Set([first.id, second.id]));
    assert.deepEqual(aaronGroup.evidence, ["same name", "same email"]);
    assert.deepEqual(new Set(anneGroup.contactIds), new Set([third.id, fourth.id]));
    assert.deepEqual(anneGroup.evidence, ["same name", "same email"]);
    assert.equal(aaronGroup.contactIds.includes(third.id), false);
    assert.deepEqual(new Set(allenGroup.contactIds), new Set([ranked.id, named.id]));
    assert.deepEqual(allenGroup.evidence, ["same name part", "same phone"]);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("automatic contact dedupe leaves partial-name matches for review", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const insertContact = organizer.database.prepare(`
      INSERT INTO contacts (display_name, source, external_id, updated_at_utc)
      VALUES (?, ?, ?, '2026-08-17T12:00:00.000Z') RETURNING contact_id
    `);
    const insertPhone = organizer.database.prepare(`
      INSERT INTO contact_methods (
        contact_id, method_kind, label, value, normalized_value, is_primary, can_receive
      ) VALUES (?, 'phone', 'Imported', ?, ?, 1, 1)
    `);
    const add = (displayName, source, externalId, phone) => {
      const { contact_id: contactId } = insertContact.get(displayName, source, externalId);
      insertPhone.run(contactId, phone, phone.replace(/\D/g, ""));
    };
    add("Brandon Allen", "source-a", "source-a-brandon", "+1 555 010 0199");
    add("BRANDON-ALLEN", "source-b", "source-b-brandon", "1-555-010-0199");
    add("SSgt. Allen", "source-c", "source-c-allen", "1 (555) 010-0199");

    assert.equal(organizer.listContactDuplicates({ limit: 10 }).groups[0].contactIds.length, 3);
    const result = organizer.dedupeClearContacts({ maxGroups: 10, preferredSource: "source-a" });
    assert.equal(result.candidateGroupCount, 1);
    assert.equal(result.mergedGroupCount, 1);
    assert.equal(result.mergedContactCount, 1);
    assert.deepEqual(
      new Set(organizer.listContacts().map(({ displayName }) => displayName)),
      new Set(["Brandon Allen", "SSgt. Allen"]),
    );
    assert.equal(organizer.listContactDuplicates({ limit: 10 }).totalDuplicateGroups, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("contact merge batches roll back every group when one reviewed version is stale", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const firstKeep = organizer.createContact({ displayName: "First", methods: [{ kind: "email", value: "first@example.test" }] });
    const firstMerge = organizer.createContact({ displayName: "First copy", methods: [{ kind: "email", value: "FIRST@example.test" }] });
    const secondKeep = organizer.createContact({ displayName: "Second", methods: [{ kind: "email", value: "second@example.test" }] });
    const secondMerge = organizer.createContact({ displayName: "Second copy", methods: [{ kind: "email", value: "SECOND@example.test" }] });
    const operation = (keep, merged, keepVersion = keep.version) => ({
      keepContactId: keep.id,
      mergeContactIds: [merged.id],
      versions: { [keep.id]: keepVersion, [merged.id]: merged.version },
    });
    assert.throws(
      () => organizer.mergeContactBatch([
        operation(firstKeep, firstMerge),
        operation(secondKeep, secondMerge, "stale-version"),
      ]),
      /changed while the merge was being reviewed/,
    );
    assert.equal(organizer.listContacts().length, 4);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'contacts.merged'
    `).get().count, 0);

    const merged = organizer.mergeContactBatch([
      operation(firstKeep, firstMerge),
      operation(secondKeep, secondMerge),
    ]);
    assert.equal(merged.mergedGroupCount, 2);
    assert.equal(merged.mergedContactCount, 2);
    assert.equal(organizer.listContacts().length, 2);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("grouped and recurring todos use the existing task tables", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Health" });
    const created = organizer.createTodo({
      text: "Weekly review",
      groupId: group.id,
      scheduledAtUtc: "2026-08-17T04:00:00.000Z",
      dueAtUtc: "2026-08-17T20:00:00.000Z",
      isAllDay: true,
      recurrenceRule: "FREQ=WEEKLY;BYDAY=MO",
      recurrenceTimeZone: "America/New_York",
    });
    assert.equal(created.groupName, "Health");
    assert.equal(created.isAllDay, true);
    assert.ok(created.routineId);

    const completed = organizer.updateTodo(created.id, {
      version: created.version,
      status: "complete",
    });
    assert.ok(completed.completedAtUtc);
    const generated = organizer.listTodos({ scope: "active" })
      .find((todo) => todo.routineId === created.routineId);
    assert.ok(generated);
    assert.equal(generated.isAllDay, true);
    assert.ok(new Date(generated.scheduledAtUtc) > new Date(created.scheduledAtUtc));
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("routine definitions preview and publish as linked idempotent task occurrences", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const inbox = organizer.listTodoGroups().find(({ name }) => name === "Inbox");
    const created = organizer.createRoutine({
      text: "Monthly finance review",
      groupId: inbox.id,
      scheduledAtUtc: "2026-09-04T13:00:00.000Z",
      durationMinutes: 90,
      recurrenceRule: "FREQ=MONTHLY;INTERVAL=1;BYDAY=FR;BYSETPOS=1",
      recurrenceTimeZone: "UTC",
    });
    assert.equal(created.routine.publicationMode, "calendar");
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM todo_personal",
    ).get().count, 0);
    const preview = organizer.previewRoutines({
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-10-01T00:00:00.000Z",
    });
    assert.equal(preview.occurrences.length, 1);
    assert.equal(preview.occurrences[0].routineId, created.routine.id);
    assert.equal(preview.occurrences[0].scheduledAtUtc, "2026-09-04T13:00:00.000Z");
    assert.equal(preview.occurrences[0].durationMinutes, 90);
    const earlierRepresentativeMonth = organizer.previewRoutines({
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-09-01T00:00:00.000Z",
    });
    assert.equal(earlierRepresentativeMonth.occurrences.length, 1);
    assert.equal(earlierRepresentativeMonth.occurrences[0].scheduledAtUtc, "2026-08-07T13:00:00.000Z");

    const first = organizer.publishRoutines({
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-10-01T00:00:00.000Z",
    });
    assert.equal(first.createdCount, 1);
    assert.equal(first.existingCount, 0);
    assert.equal(first.todos[0].routineId, created.routine.id);
    assert.equal(first.todos[0].routineText, "Monthly finance review");
    assert.equal(first.todos[0].routinePublicationMode, "calendar");
    assert.equal(first.todos[0].source, "routine_publish");
    assert.equal(first.todos[0].groupName, "Inbox");
    assert.equal(first.todos[0].durationMinutes, 90);
    assert.ok(organizer.database.prepare(
      "SELECT source_event_id FROM todo_personal WHERE personal_task_id = ?",
    ).get(first.todos[0].id).source_event_id);
    const second = organizer.publishRoutines({
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-10-01T00:00:00.000Z",
    });
    assert.equal(second.createdCount, 0);
    assert.equal(second.existingCount, 1);
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM calendar_events",
    ).get().count, 0);
    const updatedRoutine = organizer.updateRoutine(created.routine.id, {
      version: created.routine.version,
      text: "Monthly books review",
    });
    assert.equal(updatedRoutine.text, "Monthly books review");
    assert.equal(organizer.getTodo(first.todos[0].id).text, "Monthly finance review");
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events
      WHERE event_type = 'personal_routine.updated'
    `).get().count, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("routine previews include an occurrence that began before the range and remains in progress", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    organizer.createRoutine({
      text: "Daddy time",
      scheduledAtUtc: "2026-08-31T21:00:00.000Z",
      durationMinutes: 1_620,
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO",
      recurrenceTimeZone: "America/New_York",
    });

    const preview = organizer.previewRoutines({
      from: "2026-09-01T04:00:00.000Z",
      to: "2026-09-02T04:00:00.000Z",
    });

    assert.equal(preview.occurrences.length, 1);
    assert.equal(preview.occurrences[0].scheduledAtUtc, "2026-08-31T21:00:00.000Z");
    assert.equal(preview.occurrences[0].durationMinutes, 1_620);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("editing a published occurrence does not rewrite its routine definition", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createRoutine({
      text: "Regular work window",
      scheduledAtUtc: "2026-09-03T11:00:00.000Z",
      durationMinutes: 420,
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=TH",
      recurrenceTimeZone: "America/New_York",
      status: "todo",
    });
    const published = organizer.publishRoutines({
      from: "2026-09-03T00:00:00.000Z",
      to: "2026-09-04T00:00:00.000Z",
    }).todos[0];
    const updated = organizer.updateTodo(published.id, {
      version: published.version,
      text: "Finish MariaDB cleanup",
      status: "todo",
    });
    assert.equal(updated.routineId, created.routine.id);
    assert.equal(updated.routineText, "Regular work window");
    assert.equal(updated.text, "Finish MariaDB cleanup");
    assert.equal(updated.status, "todo");
    const definition = organizer.getRoutine(created.routine.id);
    assert.equal(definition.text, "Regular work window");
    assert.equal(definition.status, "todo");
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("agent routine creation stores one definition and no hidden task", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createRoutine({
      text: "Friday planning",
      scheduledAtUtc: "2026-09-04T13:00:00.000Z",
      durationMinutes: 45,
      dueAtUtc: "2026-09-04T18:00:00.000Z",
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=FR",
      recurrenceTimeZone: "UTC",
    }, { requestId: "routine-request", callId: "routine-call" });
    assert.equal(created.routine.groupName, "Inbox");
    assert.equal(created.routine.publicationMode, "calendar");
    assert.equal(created.routine.durationMinutes, 45);
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM todo_personal",
    ).get().count, 0);
    assert.deepEqual(created.nextOccurrences, [
      "2026-09-04T13:00:00.000Z",
      "2026-09-11T13:00:00.000Z",
      "2026-09-18T13:00:00.000Z",
    ]);
    const receipt = organizer.database.prepare(`
      SELECT actor_type, actor_name, turn_id, operation_id
      FROM activity_events WHERE event_type = 'personal_routine.created'
    `).get();
    assert.deepEqual({ ...receipt }, {
      actor_type: "tool",
      actor_name: "routine_add",
      turn_id: "routine-request",
      operation_id: "routine-call",
    });
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("overdue one-time todos move as one batch while routine publications stay scheduled", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Catch up" });
    const timed = organizer.createTodo({
      text: "Overdue timed task",
      groupId: group.id,
      scheduledAtUtc: "2026-08-15T13:30:00.000Z",
      dueAtUtc: "2026-08-16T15:00:00.000Z",
    });
    const allDay = organizer.createTodo({
      text: "Overdue all-day task",
      groupId: group.id,
      scheduledAtUtc: "2026-08-16T04:00:00.000Z",
      isAllDay: true,
    });
    const today = organizer.createTodo({
      text: "Already today",
      groupId: group.id,
      scheduledAtUtc: "2026-08-17T04:00:00.000Z",
      isAllDay: true,
    });
    const completed = organizer.createTodo({
      text: "Completed in the past",
      groupId: group.id,
      scheduledAtUtc: "2026-08-14T14:00:00.000Z",
      status: "complete",
    });
    const publishedRoutineId = Number(organizer.database.prepare(`
      INSERT INTO todo_personal (
        todo_group_id, text, status, scheduled_at_utc, source, external_id
      ) VALUES (?, 'Published routine occurrence', 'todo', ?, 'routine_publish', ?)
    `).run(
      group.id,
      "2026-08-15T11:00:00.000Z",
      "routine:99:2026-08-15T11:00:00.000Z",
    ).lastInsertRowid);

    const result = organizer.moveOverdueTodosToToday({
      localDate: "2026-08-17",
      timeZone: "America/New_York",
    });

    assert.deepEqual(result, { movedCount: 2, movedTodoIds: [timed.id, allDay.id] });
    assert.equal(organizer.getTodo(timed.id).scheduledAtUtc, "2026-08-17T13:30:00.000Z");
    assert.equal(organizer.getTodo(timed.id).dueAtUtc, "2026-08-18T15:00:00.000Z");
    assert.equal(organizer.getTodo(allDay.id).scheduledAtUtc, "2026-08-17T04:00:00.000Z");
    assert.equal(organizer.getTodo(today.id).scheduledAtUtc, "2026-08-17T04:00:00.000Z");
    assert.equal(organizer.getTodo(completed.id).scheduledAtUtc, "2026-08-14T14:00:00.000Z");
    assert.equal(
      organizer.getTodo(publishedRoutineId).scheduledAtUtc,
      "2026-08-15T11:00:00.000Z",
    );
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events
      WHERE event_type = 'personal_todos.moved_to_today'
    `).get().count, 1);
    const receiptPayload = JSON.parse(organizer.database.prepare(`
      SELECT payload_json FROM activity_events
      WHERE event_type = 'personal_todos.moved_to_today'
    `).get().payload_json);
    assert.deepEqual(receiptPayload.moves, [
      {
        id: timed.id,
        previousScheduledAtUtc: "2026-08-15T13:30:00.000Z",
        scheduledAtUtc: "2026-08-17T13:30:00.000Z",
        previousDueAtUtc: "2026-08-16T15:00:00.000Z",
        dueAtUtc: "2026-08-18T15:00:00.000Z",
      },
      {
        id: allDay.id,
        previousScheduledAtUtc: "2026-08-16T04:00:00.000Z",
        scheduledAtUtc: "2026-08-17T04:00:00.000Z",
        previousDueAtUtc: null,
        dueAtUtc: null,
      },
    ]);
    assert.deepEqual(organizer.moveOverdueTodosToToday({
      localDate: "2026-08-17",
      timeZone: "America/New_York",
    }), { movedCount: 0, movedTodoIds: [] });
    assert.throws(
      () => organizer.moveOverdueTodosToToday({ localDate: "2026-02-30", timeZone: "UTC" }),
      /valid calendar date/,
    );
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("personal journal entries and grouped trackers are available to the web organizer", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const first = organizer.createJournalEntry({
      trackerName: "Weight",
      groupName: "Health",
      contentText: "72.1 kg after dinner",
      numberValue: 72.1,
      trackerUnit: "kg",
      occurredAtUtc: "2026-08-16T00:30:00.000Z",
    });
    assert.equal(first.trackerName, "Weight");
    assert.equal(first.groupName, "Health");
    assert.equal(first.source, "tailnet_web");
    assert.equal(first.numberValue, 72.1);

    const second = organizer.createJournalEntry({
      trackerId: first.trackerId,
      contentText: "71.8 kg before breakfast",
      numberValue: 71.8,
      trackerUnit: null,
      occurredAtUtc: "2026-08-16T08:00:00.000Z",
    });
    assert.equal(second.trackerUnit, "kg");
    const numberOnly = organizer.createJournalEntry({
      trackerId: first.trackerId,
      contentText: null,
      numberValue: 71.5,
      trackerUnit: null,
      occurredAtUtc: "2026-08-17T08:00:00.000Z",
    });
    assert.equal(numberOnly.contentText, null);
    assert.equal(numberOnly.numberValue, 71.5);
    assert.throws(
      () => organizer.createJournalEntry({ trackerId: first.trackerId, contentText: null, numberValue: null }),
      (error) => error instanceof OrganizerInputError && /require text, a number, or both/.test(error.message),
    );
    assert.deepEqual(
      organizer.listJournalEntries({ trackerId: first.trackerId }).map(({ contentText }) => contentText),
      [null, "71.8 kg before breakfast", "72.1 kg after dinner"],
    );

    const trackers = organizer.listJournalTrackers();
    assert.equal(trackers.length, 1);
    assert.equal(trackers[0].entryCount, 3);
    assert.equal(trackers[0].lastRecordedAtUtc, "2026-08-17T08:00:00.000Z");
    assert.deepEqual(trackers[0].numericHistory, [
      { occurredAtUtc: "2026-08-16T00:30:00.000Z", value: 72.1, contentText: "72.1 kg after dinner" },
      { occurredAtUtc: "2026-08-16T08:00:00.000Z", value: 71.8, contentText: "71.8 kg before breakfast" },
      { occurredAtUtc: "2026-08-17T08:00:00.000Z", value: 71.5, contentText: null },
    ]);
    assert.throws(
      () => organizer.createJournalEntry({
        trackerName: "Mood",
        contentText: "Calm",
        numberValue: null,
        trackerUnit: null,
      }),
      (error) => error instanceof OrganizerInputError && /require a canonical unit/.test(error.message),
    );
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'personal_journal.created'",
    ).get().count, 3);
    const renamed = organizer.renameJournalGroup(first.groupId, { name: "Wellbeing" });
    assert.equal(renamed.group.previousName, "Health");
    assert.equal(renamed.group.name, "Wellbeing");
    assert.equal(organizer.listJournalTrackers()[0].groupName, "Wellbeing");
    assert.equal(organizer.listJournalEntries({ trackerId: first.trackerId })[0].groupName, "Wellbeing");
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'personal_journal_group.renamed'",
    ).get().count, 1);
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM journal3_entries WHERE source_event_id IS NOT NULL",
    ).get().count, 3);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("the web organizer creates a journal tracker without fabricating an entry", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createJournalTracker({
      name: "Push-ups",
      groupId: null,
      groupName: "Exercise",
      unit: "reps",
    });
    assert.equal(created.name, "Push-ups");
    assert.equal(created.groupName, "Exercise");
    assert.equal(created.unit, "reps");
    assert.equal(created.entryCount, 0);
    assert.equal(organizer.listJournalEntries({ trackerId: created.id }).length, 0);
    assert.deepEqual(organizer.listJournalGroups().map(({ name, trackerCount, entryCount }) => ({ name, trackerCount, entryCount })), [
      { name: "Exercise", trackerCount: 1, entryCount: 0 },
    ]);

    const sameGroup = organizer.createJournalTracker({
      name: "Running",
      groupId: created.groupId,
      unit: "km",
    });
    assert.equal(sameGroup.groupId, created.groupId);
    assert.throws(
      () => organizer.createJournalTracker({ name: "push-UPS", groupId: created.groupId, unit: "count" }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.throws(
      () => organizer.createJournalTracker({ name: "Cycling", groupName: "exercise", unit: "km" }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.equal(organizer.database.prepare(
      "SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'personal_journal_tracker.created'",
    ).get().count, 2);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("the web organizer updates one journal entry with optimistic concurrency", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const created = organizer.createJournalEntry({
      trackerName: "Sleep",
      groupName: "Health",
      contentText: "Slept 6 hours.",
      numberValue: 6,
      trackerUnit: "hours",
      occurredAtUtc: "2026-08-16T12:00:00.000Z",
    });
    const updated = organizer.updateJournalEntry(created.id, {
      version: created.version,
      contentText: "Slept 7.5 hours and woke rested.",
      numberValue: 7.5,
      occurredAtUtc: "2026-08-17T11:30:00.000Z",
    });

    assert.equal(updated.id, created.id);
    assert.equal(updated.trackerId, created.trackerId);
    assert.equal(updated.contentText, "Slept 7.5 hours and woke rested.");
    assert.equal(updated.numberValue, 7.5);
    assert.equal(updated.occurredAtUtc, "2026-08-17T11:30:00.000Z");
    assert.equal(updated.source, created.source);
    assert.notEqual(updated.version, created.version);
    assert.throws(
      () => organizer.updateJournalEntry(created.id, {
        version: created.version,
        contentText: "Stale correction",
        numberValue: null,
        occurredAtUtc: "2026-08-17T11:30:00.000Z",
      }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );
    assert.equal(organizer.listJournalEntries({ trackerId: created.trackerId }).length, 1);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'personal_journal.updated'
    `).get().count, 1);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("numeric journal averages give each recorded local day one equal weight", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const first = organizer.createJournalEntry({
      trackerName: "Weight",
      groupName: "Health",
      contentText: "First reading",
      numberValue: 70,
      trackerUnit: "kg",
      occurredAtUtc: "2026-08-31T12:00:00.000Z",
    });
    for (const [contentText, numberValue, occurredAtUtc] of [
      ["Second reading that day", 74, "2026-08-31T20:00:00.000Z"],
      ["Previous day", 80, "2026-08-30T12:00:00.000Z"],
      ["Eight local days ago", 100, "2026-08-23T12:00:00.000Z"],
      ["Old history", 50, "2020-01-01T12:00:00.000Z"],
    ]) {
      organizer.createJournalEntry({
        trackerId: first.trackerId,
        contentText,
        numberValue,
        occurredAtUtc,
      });
    }

    const tracker = organizer.listJournalTrackers({
      timeZone: "America/New_York",
      localDate: "2026-08-31",
    })[0];
    assert.deepEqual(tracker.numericAverages.sevenDay, { value: 76, dayCount: 2 });
    assert.deepEqual(tracker.numericAverages.oneYear, { value: 84, dayCount: 3 });
    assert.deepEqual(tracker.numericAverages.allTime, { value: 75.5, dayCount: 4 });

    const temperature = organizer.createJournalEntry({
      trackerName: "Temperature",
      groupName: "Health",
      contentText: "Just after midnight UTC",
      numberValue: 10,
      trackerUnit: "°C",
      occurredAtUtc: "2026-08-31T00:30:00.000Z",
    });
    organizer.createJournalEntry({
      trackerId: temperature.trackerId,
      contentText: "Late that UTC day",
      numberValue: 20,
      occurredAtUtc: "2026-08-31T23:30:00.000Z",
    });
    const newYorkTemperature = organizer.listJournalTrackers({
      timeZone: "America/New_York",
      localDate: "2026-08-31",
    }).find(({ id }) => id === temperature.trackerId);
    const utcTemperature = organizer.listJournalTrackers({
      timeZone: "UTC",
      localDate: "2026-08-31",
    }).find(({ id }) => id === temperature.trackerId);
    assert.deepEqual(newYorkTemperature.numericAverages.sevenDay, { value: 15, dayCount: 2 });
    assert.deepEqual(utcTemperature.numericAverages.sevenDay, { value: 15, dayCount: 1 });
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("recurrence can be added, edited, and removed through todo updates", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Home" });
    const created = organizer.createTodo({
      text: "Water plants",
      groupId: group.id,
      scheduledAtUtc: "2026-08-18T12:00:00.000Z",
    });
    assert.equal(created.routineId, null);

    const recurring = organizer.updateTodo(created.id, {
      version: created.version,
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,FR;COUNT=8",
      recurrenceTimeZone: "America/New_York",
    });
    assert.ok(recurring.routineId);
    assert.equal(recurring.recurrenceRule, "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,FR;COUNT=8");

    const edited = organizer.updateTodo(created.id, {
      version: recurring.version,
      text: "Water all plants",
      recurrenceRule: "FREQ=MONTHLY;INTERVAL=1;UNTIL=20261231T235959Z",
      recurrenceTimeZone: "America/New_York",
    });
    assert.equal(edited.routineId, recurring.routineId);
    assert.equal(edited.recurrenceRule, "FREQ=MONTHLY;INTERVAL=1;UNTIL=20261231T235959Z");
    assert.equal(organizer.database.prepare(
      "SELECT text FROM todo_routines WHERE todo_routine_id = ?",
    ).get(recurring.routineId).text, "Water all plants");

    const oneTime = organizer.updateTodo(created.id, {
      version: edited.version,
      recurrenceRule: null,
      recurrenceTimeZone: null,
    });
    assert.equal(oneTime.routineId, null);
    assert.equal(oneTime.recurrenceRule, null);
    assert.ok(organizer.database.prepare(
      "SELECT disabled_at_utc FROM todo_routines WHERE todo_routine_id = ?",
    ).get(recurring.routineId).disabled_at_utc);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("one-time todos can clear only their scheduled date", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Unscheduled" });
    const created = organizer.createTodo({
      text: "Pick up supplies",
      groupId: group.id,
      scheduledAtUtc: "2026-08-18T04:00:00.000Z",
      dueAtUtc: "2026-08-20T16:00:00.000Z",
      isAllDay: true,
    });
    const updated = organizer.updateTodo(created.id, {
      version: created.version,
      scheduledAtUtc: null,
      isAllDay: false,
    });
    assert.equal(updated.scheduledAtUtc, null);
    assert.equal(updated.isAllDay, false);
    assert.equal(updated.dueAtUtc, created.dueAtUtc);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("group reordering atomically normalizes every task position", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Ordered work" });
    const tasks = ["First", "Second", "Third", "Fourth"]
      .map((text) => organizer.createTodo({ text, groupId: group.id }));

    organizer.reorderTodos(group.id, {
      orderedTodoIds: [tasks[3].id, tasks[0].id, tasks[1].id, tasks[2].id],
    });
    organizer.reorderTodos(group.id, {
      orderedTodoIds: [tasks[2].id, tasks[0].id],
    });

    const ordered = organizer.listTodos({ scope: "all" }).filter(({ groupId }) => groupId === group.id);
    assert.deepEqual(ordered.map(({ text }) => text), ["Fourth", "Third", "Second", "First"]);
    assert.deepEqual(ordered.map(({ sortPosition }) => sortPosition), [10, 20, 30, 40]);
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events WHERE event_type = 'personal_todo.reordered'
    `).get().count, 2);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("new to-dos start at the top of their group", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Newest first" });
    organizer.createTodo({ text: "First task", groupId: group.id });
    organizer.createTodo({ text: "Second task", groupId: group.id });
    organizer.createTodo({ text: "Third task", groupId: group.id });

    const ordered = organizer.listTodos({ scope: "all" }).filter(({ groupId }) => groupId === group.id);
    assert.deepEqual(ordered.map(({ text }) => text), ["Third task", "Second task", "First task"]);
    assert.deepEqual(ordered.map(({ sortPosition }) => sortPosition), [-10, 0, 10]);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("to-do group sequence mode assigns stable next numbers only while enabled", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Watch Jobs" });
    const numbered = organizer.createTodo({ text: "Existing numbered task", groupId: group.id, sequence: 7 });
    const first = organizer.createTodo({ text: "First unnumbered task", groupId: group.id });
    const second = organizer.createTodo({ text: "Second unnumbered task", groupId: group.id });

    const enabled = organizer.setTodoGroupSequenceMode(group.id, { usesSequence: true });
    assert.equal(enabled.changed, true);
    assert.equal(enabled.assignedTaskCount, 2);
    assert.equal(organizer.listTodoGroups().find(({ id }) => id === group.id).usesSequence, true);
    assert.deepEqual(
      [numbered.id, first.id, second.id].map((id) => organizer.getTodo(id).sequence),
      [7, 9, 8],
    );
    assert.equal(organizer.createTodo({ text: "Next watch job", groupId: group.id }).sequence, 10);
    assert.deepEqual(
      organizer.listTodos({ scope: "all" })
        .filter(({ groupId }) => groupId === group.id)
        .map(({ sequence }) => sequence),
      [10, 8, 9, 7],
    );

    const reassigned = organizer.assignNextTodoSequence(first.id, {
      version: organizer.getTodo(first.id).version,
    });
    assert.equal(reassigned.sequence, 11);
    assert.equal(organizer.getTodo(second.id).sequence, 8);

    const disabled = organizer.setTodoGroupSequenceMode(group.id, { usesSequence: false });
    assert.equal(disabled.changed, true);
    assert.equal(disabled.assignedTaskCount, 0);
    assert.equal(organizer.createTodo({ text: "Optional number", groupId: group.id }).sequence, null);
    assert.equal(organizer.getTodo(numbered.id).sequence, 7);
    assert.throws(
      () => organizer.assignNextTodoSequence(numbered.id, {
        version: organizer.getTodo(numbered.id).version,
      }),
      (error) => error.statusCode === 409 && /does not use automatic sequence/.test(error.message),
    );
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("to-do group reordering atomically moves whole groups", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const first = organizer.createTodoGroup({ name: "First custom group" });
    const second = organizer.createTodoGroup({ name: "Second custom group" });
    organizer.createTodo({ text: "First grouped task", groupId: first.id });
    organizer.createTodo({ text: "Second grouped task", groupId: second.id });

    organizer.reorderTodoGroups({ orderedGroupIds: [second.id, first.id, 1, 2] });
    organizer.reorderTodoGroups({ orderedGroupIds: [2, second.id] });

    const groups = organizer.listTodoGroups();
    assert.deepEqual(
      groups.map(({ name }) => name),
      ["Development", "First custom group", "Inbox", "Second custom group"],
    );
    assert.deepEqual(groups.map(({ sortPosition }) => sortPosition), [10, 20, 30, 40]);
    assert.deepEqual(
      organizer.listTodos({ scope: "all" }).map(({ text }) => text),
      ["First grouped task", "Second grouped task"],
    );
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events
      WHERE event_type = 'personal_todo_group.reordered'
    `).get().count, 2);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("weekly paper selects pinned open tasks in each group's manual order", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const shopping = organizer.createTodoGroup({ name: "Shopping" });
    organizer.createTodoGroup({ name: "Packing" });
    const coffee = organizer.createTodo({ text: "Coffee beans", groupId: shopping.id, sequence: 1 });
    const filters = organizer.createTodo({ text: "Coffee filters", groupId: shopping.id, sequence: 2 });
    organizer.createTodo({ text: "Sugar", groupId: shopping.id, sequence: 3 });
    const bought = organizer.createTodo({ text: "Already bought", groupId: shopping.id, status: "complete" });

    assert.equal(coffee.dailyPaperPinned, false);
    assert.deepEqual(organizer.listDailyPaperTodoGroups(), []);
    organizer.updateTodo(coffee.id, { dailyPaperPinned: true, version: coffee.version });
    organizer.updateTodo(filters.id, { dailyPaperPinned: true, version: filters.version });
    organizer.updateTodo(bought.id, { dailyPaperPinned: true, version: bought.version });
    organizer.reorderTodos(shopping.id, { orderedTodoIds: [coffee.id, filters.id] });

    const pinned = organizer.listDailyPaperTodoGroups();
    assert.deepEqual(pinned.map(({ name, todos }) => ({
      name, todoIds: todos.map(({ id }) => id),
    })), [{ name: "Shopping", todoIds: [coffee.id, filters.id] }]);
    const pinnedCoffee = organizer.getTodo(coffee.id);
    const pinnedFilters = organizer.getTodo(filters.id);
    assert.equal(pinnedCoffee.dailyPaperPinned, true);
    assert.throws(
      () => organizer.updateTodo(coffee.id, { dailyPaperPinned: "yes", version: pinnedCoffee.version }),
      /must be true or false/u,
    );
    organizer.updateTodo(coffee.id, { dailyPaperPinned: false, version: pinnedCoffee.version });
    organizer.updateTodo(filters.id, { dailyPaperPinned: false, version: pinnedFilters.version });
    assert.deepEqual(organizer.listDailyPaperTodoGroups(), []);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("renaming a group preserves membership and explicit ordering", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Zulu" });
    const task = organizer.createTodo({ text: "Keeps its group ID", groupId: group.id });
    const result = organizer.renameTodoGroup(group.id, { name: "Alpha" });
    assert.equal(result.group.previousName, "Zulu");
    assert.equal(result.group.name, "Alpha");
    assert.equal(organizer.getTodo(task.id).groupName, "Alpha");
    assert.deepEqual(
      organizer.listTodoGroups().map(({ name }) => name),
      ["Development", "Inbox", "Alpha"],
    );
    assert.throws(
      () => organizer.renameTodoGroup(group.id, { name: "Development" }),
      (error) => error.statusCode === 409 && /already exists/.test(error.message),
    );
    assert.throws(
      () => organizer.renameTodoGroup(1, { name: "Incoming" }),
      (error) => error.statusCode === 409 && /cannot be renamed/.test(error.message),
    );
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("archiving a group fails on active tasks and preserves terminal task history", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createTodoGroup({ name: "Temporary" });
    const active = organizer.createTodo({ text: "Still active", groupId: group.id });
    const completed = organizer.createTodo({
      text: "Already done", groupId: group.id, status: "complete", sequence: 7,
    });
    assert.throws(
      () => organizer.archiveTodoGroup(group.id),
      (error) => error.statusCode === 409 && /active task/.test(error.message),
    );

    organizer.updateTodo(active.id, { version: active.version, status: "ignore" });
    const result = organizer.archiveTodoGroup(group.id);
    assert.equal(result.retainedTerminalTaskCount, 2);
    assert.equal(organizer.listTodoGroups().some(({ id }) => id === group.id), false);
    assert.ok(organizer.listTodoGroups({ includeArchived: true }).find(({ id }) => id === group.id)?.archivedAtUtc);
    const retained = [organizer.getTodo(active.id), organizer.getTodo(completed.id)];
    assert.deepEqual(retained.map(({ groupName }) => groupName), ["Temporary", "Temporary"]);
    assert.deepEqual(retained.map(({ sequence }) => sequence), [null, 7]);
    assert.ok(retained.every(({ groupArchivedAtUtc }) => groupArchivedAtUtc));
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("to-dos expose related contacts and carry them into recurring occurrences", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const contact = organizer.createContact({ displayName: "Acme Watch Company" });
    const task = organizer.createTodo({
      text: "Check the open watch job",
      relatedContactId: contact.id,
      scheduledAtUtc: "2099-08-17T14:00:00.000Z",
      recurrenceRule: "FREQ=DAILY;COUNT=2",
      recurrenceTimeZone: "America/New_York",
    });
    assert.equal(task.relatedContactId, contact.id);
    assert.equal(task.relatedContactName, "Acme Watch Company");
    assert.equal(task.relatedContactStatus, "active");
    assert.equal(organizer.listTodos()[0].relatedContactName, "Acme Watch Company");

    const completed = organizer.updateTodo(task.id, { version: task.version, status: "complete" });
    assert.equal(completed.status, "complete");
    const next = organizer.listTodos().find(({ routineId }) => routineId === task.routineId);
    assert.ok(next);
    assert.equal(next.relatedContactId, contact.id);
    assert.equal(next.relatedContactName, "Acme Watch Company");

    const detached = organizer.updateTodo(next.id, {
      version: next.version,
      relatedContactId: null,
    });
    assert.equal(detached.relatedContactId, null);
    assert.equal(detached.relatedContactName, null);
    assert.throws(
      () => organizer.createTodo({ text: "Unknown customer", relatedContactId: 999_999 }),
      (error) => error instanceof OrganizerInputError
        && error.statusCode === 404
        && /Related contact/.test(error.message),
    );
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("grouped content supports sequence-aware CRUD, filtering, and safe group lifecycle", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    assert.deepEqual(organizer.listContentGroups().map(({ name }) => name), ["General"]);
    const campaigns = organizer.createContentGroup({ name: "Campaigns" });
    const research = organizer.createContentGroup({ name: "Research" });
    organizer.reorderContentGroups({ orderedGroupIds: [research.id, campaigns.id, 1] });
    assert.deepEqual(
      organizer.listContentGroups().map(({ name }) => name),
      ["Research", "Campaigns", "General"],
    );

    const defaultDraft = organizer.createContent({
      groupId: campaigns.id,
      title: "New campaign idea",
    });
    assert.equal(defaultDraft.contentStatus, "draft");
    const unlisted = organizer.createContent({
      groupId: campaigns.id,
      title: "Hosted preview",
      contentStatus: "unlisted",
    });
    assert.equal(unlisted.contentStatus, "unlisted");
    const batch = organizer.createContentItems({
      groupId: campaigns.id,
      items: [{
        sequence: null,
        title: "Batch-created idea",
        description: null,
        transcript: null,
        contentHost: "none",
        contentType: "other",
        contentUrl: null,
      }],
    });
    assert.equal(batch.items[0].contentStatus, "draft");

    const first = organizer.createContent({
      groupId: research.id,
      sequence: 1,
      contentType: "audio_personal",
      title: "Launch interview",
      transcript: "An unabridged conversation about the launch.",
      description: "Long-form founder interview.",
      publishedAtUtc: "2026-08-17T15:00:00.000Z",
      contentHost: "spotify",
      contentStatus: "published",
      contentUrl: "https://example.test/launch-interview",
    });
    const second = organizer.createContent({
      groupId: research.id,
      sequence: 2,
      contentType: "image",
      title: "Launch graphic",
      description: "Square social asset.",
      publishedAtUtc: "2026-08-18T15:00:00.000Z",
      contentHost: "none",
      contentStatus: "draft",
    });
    assert.deepEqual(organizer.listContent({ groupId: research.id }).map(({ sequence }) => sequence), [2, 1]);
    assert.deepEqual(organizer.listContent({ status: "published" }).map(({ id }) => id), [first.id]);
    assert.deepEqual(organizer.listContent({ query: "unabridged" }).map(({ id }) => id), [first.id]);
    assert.throws(
      () => organizer.createContent({
        groupId: research.id,
        title: "Unsafe link",
        contentUrl: "javascript:alert(1)",
      }),
      (error) => error instanceof OrganizerInputError && /http or https/.test(error.message),
    );
    assert.throws(
      () => organizer.createContent({ groupId: research.id, sequence: 2, title: "Duplicate sequence" }),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );

    const updated = organizer.updateContent(first.id, {
      version: first.version,
      groupId: 1,
      sequence: 1,
      title: "Published launch interview",
      contentStatus: "obsolete",
    });
    assert.equal(updated.groupName, "General");
    assert.equal(updated.title, "Published launch interview");
    assert.throws(
      () => organizer.archiveContentGroup(research.id),
      (error) => error instanceof OrganizerInputError && error.statusCode === 409,
    );

    organizer.deleteContent(second.id, { version: second.version });
    const archived = organizer.archiveContentGroup(research.id);
    assert.ok(archived.group.archivedAtUtc);
    assert.equal(organizer.listContentGroups().some(({ id }) => id === research.id), false);
    assert.equal(organizer.getContent(first.id).transcript, "An unabridged conversation about the launch.");
    assert.equal(organizer.database.prepare(`
      SELECT COUNT(*) AS count FROM activity_events
      WHERE event_type IN (
        'content_group.created', 'content_group.reordered', 'content.created',
        'content.updated', 'content.deleted', 'content_group.archived'
      )
    `).get().count, 10);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

test("content groups assign numbers only while their explicit sequence setting is enabled", () => {
  const temporary = temporaryDatabase();
  const organizer = new OrganizerStore(temporary.target);
  try {
    const group = organizer.createContentGroup({ name: "Numbered campaign" });
    const unnumbered = organizer.createContent({ groupId: group.id, title: "Planning note" });
    assert.equal(unnumbered.sequence, null);
    assert.equal(
      organizer.listContentGroups().find(({ id }) => id === group.id).usesSequence,
      false,
    );

    const explicit = organizer.createContent({
      groupId: group.id, sequence: 7, title: "First numbered item",
    });
    const stillUnnumbered = organizer.createContent({ groupId: group.id, title: "Still unnumbered" });
    assert.equal(explicit.sequence, 7);
    assert.equal(
      organizer.listContentGroups().find(({ id }) => id === group.id).usesSequence,
      false,
    );

    const enabled = organizer.setContentGroupSequenceMode(group.id, { usesSequence: true });
    assert.equal(enabled.changed, true);
    assert.equal(enabled.assignedItemCount, 2);
    assert.equal(enabled.group.usesSequence, true);
    assert.equal(organizer.getContent(unnumbered.id).sequence, 8);
    assert.equal(organizer.getContent(stillUnnumbered.id).sequence, 9);
    assert.equal(organizer.createContent({ groupId: group.id, title: "Next numbered item" }).sequence, 10);

    const disabled = organizer.setContentGroupSequenceMode(group.id, { usesSequence: false });
    assert.equal(disabled.changed, true);
    assert.equal(disabled.assignedItemCount, 0);
    assert.equal(disabled.group.usesSequence, false);
    assert.equal(organizer.createContent({ groupId: group.id, title: "Optional number" }).sequence, null);
    assert.equal(organizer.getContent(explicit.id).sequence, 7);
  } finally {
    organizer.close();
    temporary.cleanup();
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  parseMigrationLedger,
  readMigrationLedger,
  splitMariaDbStatements,
  validatePendingMigrations,
} from "../scripts/database-migrations.mjs";
import {
  acquireMigrationLock,
  assertMigrationSpecificIntegrity,
  migrationsFilename,
  readCurrentSchemaVersion,
  runDatabaseMigrations,
  joinTableRenames,
  legacyRelationshipEdgeViewColumns,
  relationshipEdgeViewColumns,
  relationshipJoinTables,
  relationshipTableRenames,
} from "../scripts/migrate-database.mjs";
import { requiredEnumColumns } from "../src/database.mjs";
import {
  objectRelationshipEdgeEndpointTables, objectRelationshipEdgeSourceTables, schema69RelationshipTypes,
} from "../scripts/object-relationship-edge-triggers.mjs";

const block = (version, name = `migration-${version}`, sql = `SELECT ${version};`) => {
  const label = String(version).padStart(4, "0");
  return `-- migration ${label}: ${name}\n${sql}\n-- end migration ${label}\n`;
};
const relationshipTypesV68 = schema69RelationshipTypes;

test("calendar-event/to-do link retirement requires the table and trigger surface to be gone", async () => {
  const relationshipTypes = relationshipTypesV68;
  const enumColumn = [{ DATA_TYPE: "enum", COLUMN_TYPE: `enum(${relationshipTypes.map((value) => `'${value}'`).join(",")})` }];
  const cleanupTriggers = [
    { TRIGGER_NAME: "ore_cleanup_calendar_events_bd", ACTION_STATEMENT: "DELETE event relationships" },
    { TRIGGER_NAME: "ore_cleanup_todo_personal_bd", ACTION_STATEMENT: "DELETE todo relationships" },
  ];
  const connection = ({ columns = enumColumn, tables = [], views = [{ VIEW_DEFINITION: "SELECT relationship_type, left_id, right_id FROM canonical_edges" }], triggers = cleanupTriggers } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.COLUMNS")) return [columns];
    if (sql.includes("information_schema.TABLES")) return [tables];
    if (sql.includes("information_schema.VIEWS")) return [views];
    if (sql.includes("information_schema.TRIGGERS")) return [triggers];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 68 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: [] }), { version: 68 }, "test_database"),
    /did not narrow.*enum/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tables: [{ TABLE_NAME: "calendar_events_todo_join" }] }), { version: 68 }, "test_database"),
    /links in place/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ views: [] }), { version: 68 }, "test_database"),
    /did not restore the relationship source/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ triggers: cleanupTriggers.slice(0, 1) }), { version: 68 }, "test_database"),
    /did not replace.*trigger maintenance/u,
  );
});

test("JSON-shaped storage integrity requires text columns and no MariaDB JSON validation", async () => {
  const columns = [
    ["correspondence", "email_keywords_json", "YES"],
    ["correspondence", "source_metadata_json", "YES"],
    ["correspondence_source_aliases", "source_metadata_json", "YES"],
    ["object_relationship_edge_index", "source_key_json", "NO"],
    ["object_relationship_edge_index", "attributes_json", "NO"],
  ].map(([TABLE_NAME, COLUMN_NAME, IS_NULLABLE]) => ({
    TABLE_NAME, COLUMN_NAME, IS_NULLABLE,
    DATA_TYPE: "longtext", CHARACTER_SET_NAME: "utf8mb4", COLLATION_NAME: "utf8mb4_bin",
  }));
  const lengthCheck = {
    CONSTRAINT_NAME: "video_scripts_script_json_length",
    CHECK_CLAUSE: "char_length(`script_json`) <= 500000",
  };
  const connection = ({ selectedColumns = columns, checks = [lengthCheck] } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.COLUMNS")) return [selectedColumns];
    if (sql.includes("information_schema.CHECK_CONSTRAINTS")) return [checks];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 66 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedColumns: columns.slice(1) }), { version: 66 }, "test_database"),
    /explicit utf8mb4_bin LONGTEXT/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ checks: [
      lengthCheck,
      { CONSTRAINT_NAME: "payload_json", CHECK_CLAUSE: "json_valid(`payload_json`)" },
    ] }), { version: 66 }, "test_database"),
    /remove every MariaDB JSON-validity constraint/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ checks: [] }), { version: 66 }, "test_database"),
    /preserve the video script JSON-text length limit/u,
  );
});

test("indexed relationship projection integrity requires its table, lookup key, views, and source triggers", async () => {
  const objects = [
    { TABLE_NAME: "object_relationship_edge_index", TABLE_TYPE: "BASE TABLE" },
    { TABLE_NAME: "object_relationship_edges", TABLE_TYPE: "VIEW" },
    { TABLE_NAME: "object_relationship_edges_source", TABLE_TYPE: "VIEW" },
  ];
  const indexes = ["from_type", "from_id", "to_type", "to_id"].map((COLUMN_NAME, index) => ({
    INDEX_NAME: "object_relationship_edge_lookup", COLUMN_NAME, SEQ_IN_INDEX: index + 1,
  }));
  const views = [
    { TABLE_NAME: "object_relationship_edges", VIEW_DEFINITION: "select * from object_relationship_edge_index", SECURITY_TYPE: "INVOKER" },
    { TABLE_NAME: "object_relationship_edges_source", VIEW_DEFINITION: "select * from every_source", SECURITY_TYPE: "INVOKER" },
  ];
  const triggers = objectRelationshipEdgeSourceTables.flatMap((table) => [
    ["INSERT", "ai"], ["UPDATE", "au"], ["DELETE", "ad"],
  ].map(([EVENT_MANIPULATION, suffix]) => ({
    TRIGGER_NAME: `ore_${table}_${suffix}`, EVENT_OBJECT_TABLE: table, EVENT_MANIPULATION,
  }))).concat(
    Object.keys(objectRelationshipEdgeEndpointTables).map((table) => ({
      TRIGGER_NAME: `ore_cleanup_${table}_bd`, EVENT_OBJECT_TABLE: table, EVENT_MANIPULATION: "DELETE",
    })),
    [
      { TRIGGER_NAME: "ore_payment_invoice_lines_receipts_au", EVENT_OBJECT_TABLE: "payment_invoice_lines", EVENT_MANIPULATION: "UPDATE" },
      { TRIGGER_NAME: "ore_jmap_email_mailboxes_au", EVENT_OBJECT_TABLE: "jmap_email_mailboxes", EVENT_MANIPULATION: "UPDATE" },
      { TRIGGER_NAME: "ore_jmap_email_mailboxes_bd", EVENT_OBJECT_TABLE: "jmap_email_mailboxes", EVENT_MANIPULATION: "DELETE" },
    ],
  );
  const connection = ({ selectedObjects = objects, selectedIndexes = indexes,
    selectedViews = views, selectedTriggers = triggers } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.TABLES")) return [selectedObjects];
    if (sql.includes("information_schema.STATISTICS")) return [selectedIndexes];
    if (sql.includes("information_schema.VIEWS")) return [selectedViews];
    if (sql.includes("information_schema.TRIGGERS")) return [selectedTriggers];
    if (sql.includes("object_relationship_edges_source source_edge")) {
      return [[{ indexed_count: 10, source_count: 10, has_mismatch: 0 }]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 65 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedObjects: objects.slice(1) }), { version: 65 }, "test_database"),
    /indexed relationship projection/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedTriggers: triggers.slice(1) }), { version: 65 }, "test_database"),
    /projection maintenance/u,
  );
});

test("compact relationship integrity requires three columns, both lookup keys, bounded sources, and parity", async () => {
  const enumType = `enum(${relationshipTypesV68
    .map((value) => `'${value}'`).join(",")})`;
  const columns = [
    { COLUMN_NAME: "relationship_type", DATA_TYPE: "enum", COLUMN_TYPE: enumType },
    { COLUMN_NAME: "left_id", DATA_TYPE: "bigint", COLUMN_TYPE: "bigint(20) unsigned" },
    { COLUMN_NAME: "right_id", DATA_TYPE: "bigint", COLUMN_TYPE: "bigint(20) unsigned" },
  ];
  const indexes = [
    ...["left_id", "relationship_type", "right_id"].map((COLUMN_NAME, index) => ({
      INDEX_NAME: "PRIMARY", COLUMN_NAME, SEQ_IN_INDEX: index + 1,
    })),
    ...["right_id", "relationship_type", "left_id"].map((COLUMN_NAME, index) => ({
      INDEX_NAME: "object_relationship_edge_reverse", COLUMN_NAME, SEQ_IN_INDEX: index + 1,
    })),
  ];
  const views = [
    { TABLE_NAME: "object_relationship_edges", VIEW_DEFINITION: "select relationship_type,left_id,right_id from object_relationship_edge_index", SECURITY_TYPE: "INVOKER" },
    { TABLE_NAME: "object_relationship_edges_source", VIEW_DEFINITION: "select distinct relationship_type,left_id,right_id from reviewed_sources", SECURITY_TYPE: "INVOKER" },
  ];
  const triggers = objectRelationshipEdgeSourceTables.flatMap((table) => [
    ["INSERT", "ai"], ["UPDATE", "au"], ["DELETE", "ad"],
  ].map(([EVENT_MANIPULATION, suffix]) => ({
    TRIGGER_NAME: `ore_${table}_${suffix}`, EVENT_OBJECT_TABLE: table, EVENT_MANIPULATION,
  }))).concat(Object.keys(objectRelationshipEdgeEndpointTables).map((table) => ({
    TRIGGER_NAME: `ore_cleanup_${table}_bd`, EVENT_OBJECT_TABLE: table, EVENT_MANIPULATION: "DELETE",
  })));
  const connection = ({ selectedColumns = columns, selectedIndexes = indexes,
    selectedViews = views, selectedTriggers = triggers, parity = { indexed_count: 10, source_count: 10, has_mismatch: 0 } } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.COLUMNS")) return [selectedColumns];
    if (sql.includes("information_schema.STATISTICS")) return [selectedIndexes];
    if (sql.includes("information_schema.VIEWS")) return [selectedViews];
    if (sql.includes("information_schema.TRIGGERS")) return [selectedTriggers];
    if (sql.includes("object_relationship_edges_source source_edge")) return [[parity]];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 67 }, "test_database", 68);
  const legacyTypes = [
    ...relationshipTypesV68.slice(0, 3),
    "todo-event", "todo-event-owned",
    ...relationshipTypesV68.slice(3),
  ];
  const legacyColumns = columns.map((column) => column.COLUMN_NAME === "relationship_type"
    ? { ...column, COLUMN_TYPE: `enum(${legacyTypes.map((value) => `'${value}'`).join(",")})` }
    : column);
  const legacyTriggers = triggers.concat(
    [["INSERT", "ai"], ["UPDATE", "au"], ["DELETE", "ad"]].map(([EVENT_MANIPULATION, suffix]) => ({
      TRIGGER_NAME: `ore_calendar_events_todo_join_${suffix}`,
      EVENT_OBJECT_TABLE: "calendar_events_todo_join",
      EVENT_MANIPULATION,
    })),
  );
  await assertMigrationSpecificIntegrity(connection({
    selectedColumns: legacyColumns, selectedTriggers: legacyTriggers,
  }), { version: 67 }, "test_database", 67);
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedColumns: columns.slice(0, 2) }), { version: 67 }, "test_database", 68),
    /compact relationship index shape/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedViews: [views[0], {
      ...views[1], VIEW_DEFINITION: "select * from correspondence_participants_join",
    }] }), { version: 67 }, "test_database", 68),
    /must exclude correspondence_participants_join/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ parity: { indexed_count: 9, source_count: 10, has_mismatch: 1 } }), { version: 67 }, "test_database", 68),
    /does not match its canonical source/u,
  );
});

test("Google Messages metadata integrity requires text columns and the complete alias medium vocabulary", async () => {
  const completeMedium = `enum(${requiredEnumColumns.correspondence_source_aliases.medium
    .map((value) => `'${value}'`).join(",")})`;
  const columns = [
    { TABLE_NAME: "correspondence", COLUMN_NAME: "source_metadata_json", COLUMN_TYPE: "longtext", IS_NULLABLE: "YES" },
    { TABLE_NAME: "correspondence_source_aliases", COLUMN_NAME: "source_metadata_json", COLUMN_TYPE: "longtext", IS_NULLABLE: "YES" },
    { TABLE_NAME: "correspondence_source_aliases", COLUMN_NAME: "medium", COLUMN_TYPE: completeMedium, IS_NULLABLE: "NO" },
  ];
  const connection = (selectedColumns = columns) => ({ async query(sql) {
    if (sql.includes("information_schema.COLUMNS")) return [selectedColumns];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 62 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection(columns.slice(1)), { version: 62 }, "test_database"),
    /correspondence[.]source_metadata_json/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection(columns.map((column) => (
      column.COLUMN_NAME === "medium" ? { ...column, COLUMN_TYPE: "enum('sms','mms')" } : column
    ))), { version: 62 }, "test_database"),
    /complete correspondence source-alias medium vocabulary/u,
  );
});

test("resumable JMAP baseline integrity requires both sync work tables and their ownership key", async () => {
  const tables = ["jmap_email_sync_work", "jmap_email_sync_work_items"]
    .map((TABLE_NAME) => ({ TABLE_NAME, TABLE_TYPE: "BASE TABLE" }));
  const columns = [
    ...["source_account_key", "target_email_state", "query_state", "next_position", "total", "synchronized_count", "query_changed", "started_at_utc", "updated_at_utc"]
      .map((COLUMN_NAME) => ({ TABLE_NAME: "jmap_email_sync_work", COLUMN_NAME })),
    ...["source_account_key", "email_id", "internet_message_id", "in_reply_to_message_id", "observed_at_utc"]
      .map((COLUMN_NAME) => ({ TABLE_NAME: "jmap_email_sync_work_items", COLUMN_NAME })),
  ];
  const keys = [{
    CONSTRAINT_NAME: "jmap_email_sync_work_items_owner", COLUMN_NAME: "source_account_key",
    REFERENCED_TABLE_NAME: "jmap_email_sync_work", ORDINAL_POSITION: 1,
  }];
  const connection = ({ selectedTables = tables, selectedColumns = columns, selectedKeys = keys } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.TABLES")) return [selectedTables];
    if (sql.includes("information_schema.COLUMNS")) return [selectedColumns];
    if (sql.includes("information_schema.KEY_COLUMN_USAGE")) return [selectedKeys];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 61 }, "test_database");
  await assert.rejects(assertMigrationSpecificIntegrity(connection({ selectedTables: tables.slice(1) }), { version: 61 }, "test_database"), /both resumable JMAP sync work tables/u);
  await assert.rejects(assertMigrationSpecificIntegrity(connection({ selectedColumns: columns.slice(1) }), { version: 61 }, "test_database"), /source_account_key/u);
  await assert.rejects(assertMigrationSpecificIntegrity(connection({ selectedKeys: [] }), { version: 61 }, "test_database"), /item-to-owner foreign key/u);
});

test("JMAP mailbox mirror integrity requires metadata, membership, keywords, and relationship discovery", async () => {
  const tables = ["jmap_email_mailboxes", "correspondence_email_mailboxes_join"]
    .map((TABLE_NAME) => ({ TABLE_NAME, TABLE_TYPE: "BASE TABLE" }));
  const columns = [
    { TABLE_NAME: "correspondence", COLUMN_NAME: "email_keywords_json", COLUMN_TYPE: "longtext", IS_NULLABLE: "YES" },
    ...["source_account_key", "mailbox_id", "name", "role", "parent_mailbox_id", "sort_order", "is_subscribed", "updated_at_utc"]
      .map((COLUMN_NAME) => ({ TABLE_NAME: "jmap_email_mailboxes", COLUMN_NAME })),
    ...["correspondence_id", "source_account_key", "mailbox_id", "created_at_utc"]
      .map((COLUMN_NAME) => ({ TABLE_NAME: "correspondence_email_mailboxes_join", COLUMN_NAME })),
  ];
  const keys = [
    ...["correspondence_id", "source_account_key", "mailbox_id"].map((COLUMN_NAME, index) => ({
      TABLE_NAME: "correspondence_email_mailboxes_join", CONSTRAINT_NAME: "PRIMARY", COLUMN_NAME,
      REFERENCED_TABLE_NAME: null, ORDINAL_POSITION: index + 1,
    })),
    { TABLE_NAME: "correspondence_email_mailboxes_join", CONSTRAINT_NAME: "correspondence_email_mailboxes_message", COLUMN_NAME: "correspondence_id", REFERENCED_TABLE_NAME: "correspondence", ORDINAL_POSITION: 1 },
    ...["source_account_key", "mailbox_id"].map((COLUMN_NAME, index) => ({
      TABLE_NAME: "correspondence_email_mailboxes_join", CONSTRAINT_NAME: "correspondence_email_mailboxes_mailbox_fk",
      COLUMN_NAME, REFERENCED_TABLE_NAME: "jmap_email_mailboxes", ORDINAL_POSITION: index + 1,
    })),
  ];
  const viewQueries = [];
  const connection = ({ selectedTables = tables, selectedColumns = columns,
    definition = "select * from correspondence_email_mailboxes_join" } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.TABLES")) return [selectedTables];
    if (sql.includes("information_schema.COLUMNS")) return [selectedColumns];
    if (sql.includes("information_schema.KEY_COLUMN_USAGE")) return [keys];
    if (sql.includes("information_schema.VIEWS")) {
      viewQueries.push(sql);
      return [[{ VIEW_DEFINITION: definition, SECURITY_TYPE: "INVOKER" }]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 60 }, "test_database");
  await assertMigrationSpecificIntegrity(connection(), { version: 60 }, "test_database", 65);
  await assertMigrationSpecificIntegrity(connection({ definition: "select relationship_type,left_id,right_id" }), { version: 60 }, "test_database", 67);
  assert.match(viewQueries.at(-1), /object_relationship_edges_source/u);
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedTables: tables.slice(1) }), { version: 60 }, "test_database"),
    /both JMAP email mailbox tables/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ selectedColumns: columns.slice(1) }), { version: 60 }, "test_database"),
    /email_keywords_json/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ definition: "select 1" }), { version: 60 }, "test_database"),
    /object_relationship_edges/u,
  );
});

test("Check-in retirement integrity requires the table, calendar columns, and view edges to be absent", async () => {
  const connection = ({ tables = [], columns = [], view = "select 'todo_correspondence_join'" } = {}) => ({
    async query(sql) {
      if (sql.includes("information_schema.TABLES")) return [tables];
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.VIEWS")) return [[{ VIEW_DEFINITION: view }]];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 59 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tables: [{ TABLE_NAME: "catch_up_questions" }] }), { version: 59 }, "test_database"),
    /catch_up_questions/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: [{ TABLE_NAME: "calendar_events", COLUMN_NAME: "planning_prompt_text" }] }), { version: 59 }, "test_database"),
    /calendar planning prompts/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ view: "select * from catch_up_questions" }), { version: 59 }, "test_database"),
    /object-network edges/u,
  );
});

test("to-do planning-prompt retirement removes the field, constraint, and stale view projection", async () => {
  const connection = ({ columns = [], constraints = [], views = [{ VIEW_DEFINITION: "select `text` from `todo_personal`" }] } = {}) => ({
    async query(sql) {
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.TABLE_CONSTRAINTS")) return [constraints];
      if (sql.includes("information_schema.VIEWS")) return [views];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 63 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: [{ TABLE_NAME: "todo_personal", COLUMN_NAME: "planning_prompt_text" }] }), { version: 63 }, "test_database"),
    /to-do planning prompts/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ constraints: [{ CONSTRAINT_NAME: "todo_personal_prompt" }] }), { version: 63 }, "test_database"),
    /planning-prompt constraint/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ views: [{ VIEW_DEFINITION: "select planning_prompt_text from todo_personal" }] }), { version: 63 }, "test_database"),
    /refresh open_todo_personal/u,
  );
});

test("content vocabulary migration requires the new enums and defaults", async () => {
  const expectedColumns = [
    {
      COLUMN_NAME: "content_type",
      COLUMN_TYPE: "enum('video_promo','video_personal','video_tutorial','audio_promo','audio_personal','audio_tutorial','image','other')",
      COLUMN_DEFAULT: "'video_tutorial'",
    },
    {
      COLUMN_NAME: "content_status",
      COLUMN_TYPE: "enum('draft','uploaded_unlisted','published','unused','obsolete')",
      COLUMN_DEFAULT: "'published'",
    },
  ];
  const connection = (columns = expectedColumns) => ({
    async query(sql, parameters) {
      assert.match(sql, /information_schema\.COLUMNS/u);
      assert.deepEqual(parameters, ["test_database"]);
      return [columns];
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 64 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection(expectedColumns.slice(1)), { version: 64 }, "test_database"),
    /content_items\.content_type vocabulary and default/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection(expectedColumns.map((column) => (
      column.COLUMN_NAME === "content_status" ? { ...column, COLUMN_DEFAULT: "'draft'" } : column
    ))), { version: 64 }, "test_database"),
    /content_items\.content_status vocabulary and default/u,
  );
});

test("Library medium migration retires content type from the table and view", async () => {
  const physical = {
    TABLE_NAME: "p_content_items",
    COLUMN_NAME: "medium",
    COLUMN_TYPE: "enum('video','audio','image','other')",
    COLUMN_DEFAULT: "'other'",
    IS_NULLABLE: "NO",
  };
  const view = { ...physical, TABLE_NAME: "content_items" };
  const connection = (columns) => ({
    async query(sql) {
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      assert.equal(sql, "SELECT medium FROM content_items LIMIT 0");
      return [[]];
    },
  });
  await assertMigrationSpecificIntegrity(connection([physical, view]), { version: 91 }, "test_database");
  for (const table of [physical, view]) {
    await assert.rejects(assertMigrationSpecificIntegrity(
      connection([physical, view, { ...table, COLUMN_NAME: "content_type" }]), { version: 91 }, "test_database",
    ), /remove content_type/u);
  }
  await assert.rejects(assertMigrationSpecificIntegrity(
    connection([{ ...physical, COLUMN_DEFAULT: "'unknown'" }, view]), { version: 91 }, "test_database",
  ), /medium enum with an other default/u);
  await assertMigrationSpecificIntegrity({
    async query() { assert.fail("Schema 91 has no content_type to verify for migration 90"); },
  }, { version: 90 }, "test_database", 91);
});

test("content status rename migration requires unlisted and the draft default", async () => {
  const expectedColumns = [{
    COLUMN_TYPE: "enum('draft','unlisted','published','unused','obsolete')",
    COLUMN_DEFAULT: "'draft'",
  }];
  const connection = (columns = expectedColumns) => ({
    async query(sql, parameters) {
      assert.match(sql, /information_schema\.COLUMNS/u);
      assert.deepEqual(parameters, ["test_database"]);
      return [columns];
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 69 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection([{
      COLUMN_TYPE: "enum('draft','uploaded_unlisted','published','unused','obsolete')",
      COLUMN_DEFAULT: "'published'",
    }]), { version: 69 }, "test_database"),
    /content status vocabulary and draft default/u,
  );
});

test("Android contact source alias integrity requires identity, chronology, and provenance", async () => {
  const requiredColumns = [
    "contact_source_alias_id", "contact_id", "source", "external_id",
    "observed_display_name", "observed_given_name", "observed_family_name",
    "observed_organization_name", "provider_updated_at_utc", "source_event_id",
    "first_observed_at_utc", "last_observed_at_utc",
  ];
  const connection = ({ tables = [{ TABLE_NAME: "contact_source_aliases", TABLE_TYPE: "BASE TABLE" }],
    columns = requiredColumns.map((COLUMN_NAME) => ({
      COLUMN_NAME,
      IS_NULLABLE: COLUMN_NAME === "provider_updated_at_utc" ? "YES" : "NO",
    })) } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.TABLES")) return [tables];
    if (sql.includes("information_schema.COLUMNS")) return [columns];
    if (sql.includes("information_schema.STATISTICS")) return [[
      ...["source", "external_id"].map((COLUMN_NAME, index) => ({
        INDEX_NAME: "contact_source_alias_identity", COLUMN_NAME,
        SEQ_IN_INDEX: index + 1, NON_UNIQUE: 0,
      })),
      ...["contact_id", "provider_updated_at_utc", "contact_source_alias_id"]
        .map((COLUMN_NAME, index) => ({
          INDEX_NAME: "contact_source_alias_canonical", COLUMN_NAME,
          SEQ_IN_INDEX: index + 1, NON_UNIQUE: 1,
        })),
    ]];
    if (sql.includes("information_schema.KEY_COLUMN_USAGE")) return [[
      { CONSTRAINT_NAME: "contact_source_alias_contact", COLUMN_NAME: "contact_id", REFERENCED_TABLE_NAME: "contacts", REFERENCED_COLUMN_NAME: "contact_id" },
      { CONSTRAINT_NAME: "contact_source_alias_event_fk", COLUMN_NAME: "source_event_id", REFERENCED_TABLE_NAME: "activity_events", REFERENCED_COLUMN_NAME: "event_id" },
    ]];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 58 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tables: [] }), { version: 58 }, "test_database"),
    /contact_source_aliases/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: requiredColumns.slice(1).map((COLUMN_NAME) => ({ COLUMN_NAME, IS_NULLABLE: "YES" })) }), { version: 58 }, "test_database"),
    /contact source alias columns/u,
  );
});

test("cross-device correspondence alias integrity requires sparse identity storage", async () => {
  const requiredAliasColumns = [
    "correspondence_source_alias_id", "correspondence_id", "medium",
    "source_account_key", "thread_key", "external_id", "provider_status",
    "source_event_id", "first_observed_at_utc", "last_observed_at_utc",
  ];
  const connection = ({ tables = [{ TABLE_NAME: "correspondence_source_aliases", TABLE_TYPE: "BASE TABLE" }],
    aliasColumns = requiredAliasColumns } = {}) => ({ async query(sql) {
    if (sql.includes("information_schema.TABLES")) return [tables];
    if (sql.includes("information_schema.COLUMNS")) return [[
      { TABLE_NAME: "correspondence", COLUMN_NAME: "dedupe_fingerprint", COLUMN_TYPE: "char(64)", IS_NULLABLE: "YES" },
      ...aliasColumns.map((COLUMN_NAME) => ({ TABLE_NAME: "correspondence_source_aliases", COLUMN_NAME })),
    ]];
    if (sql.includes("information_schema.STATISTICS")) return [[
      ...["medium", "dedupe_fingerprint"].map((COLUMN_NAME, index) => ({
        TABLE_NAME: "correspondence", INDEX_NAME: "correspondence_dedupe",
        COLUMN_NAME, SEQ_IN_INDEX: index + 1, NON_UNIQUE: 1,
      })),
      ...["correspondence_id", "correspondence_source_alias_id"].map((COLUMN_NAME, index) => ({
        TABLE_NAME: "correspondence_source_aliases", INDEX_NAME: "correspondence_source_alias_canonical",
        COLUMN_NAME, SEQ_IN_INDEX: index + 1, NON_UNIQUE: 1,
      })),
      ...["medium", "source_account_key", "external_id"].map((COLUMN_NAME, index) => ({
        TABLE_NAME: "correspondence_source_aliases", INDEX_NAME: "correspondence_source_alias_identity",
        COLUMN_NAME, SEQ_IN_INDEX: index + 1, NON_UNIQUE: 0,
      })),
    ]];
    if (sql.includes("information_schema.KEY_COLUMN_USAGE")) return [[
      { CONSTRAINT_NAME: "correspondence_source_alias_correspondence", COLUMN_NAME: "correspondence_id", REFERENCED_TABLE_NAME: "correspondence", REFERENCED_COLUMN_NAME: "correspondence_id" },
      { CONSTRAINT_NAME: "correspondence_source_alias_event_fk", COLUMN_NAME: "source_event_id", REFERENCED_TABLE_NAME: "activity_events", REFERENCED_COLUMN_NAME: "event_id" },
    ]];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 57 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tables: [] }), { version: 57 }, "test_database"),
    /correspondence_source_aliases/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ aliasColumns: requiredAliasColumns.slice(1) }), { version: 57 }, "test_database"),
    /correspondence source alias columns/u,
  );
});

test("explicit content-group sequence integrity requires a non-null boolean setting", async () => {
  const connection = ({ columns = [{ COLUMN_NAME: "uses_sequence", IS_NULLABLE: "NO", COLUMN_DEFAULT: "0" }],
    constraints = [{ CONSTRAINT_NAME: "content_groups_sequence", CONSTRAINT_TYPE: "CHECK" }],
    nullCount = 0 } = {}) => ({ async query(sql, parameters) {
    if (sql.includes("information_schema.COLUMNS")) {
      assert.deepEqual(parameters, ["test_database"]);
      return [columns];
    }
    if (sql.includes("information_schema.TABLE_CONSTRAINTS")) {
      assert.deepEqual(parameters, ["test_database"]);
      return [constraints];
    }
    if (sql.includes("FROM content_groups")) return [[{ null_count: nullCount }]];
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 56 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: [] }), { version: 56 }, "test_database"),
    /content_groups\.uses_sequence/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ constraints: [] }), { version: 56 }, "test_database"),
    /content_groups_sequence/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ nullCount: 1 }), { version: 56 }, "test_database"),
    /without an explicit sequence setting/u,
  );
});

test("relationship edge-view integrity requires its contract and all join sources", async () => {
  const completeDefinition = relationshipJoinTables.map((name) => `SELECT * FROM ${name}`).join(" UNION ALL ");
  const viewQueries = [];
  const connection = ({
    objects = [{ TABLE_NAME: "object_relationship_edges", TABLE_TYPE: "VIEW" }],
    columns = legacyRelationshipEdgeViewColumns.map((COLUMN_NAME) => ({ COLUMN_NAME })),
    definition = completeDefinition,
  } = {}) => ({ async query(sql, parameters) {
    assert.equal(parameters[0], "test_database");
    if (sql.includes("information_schema.TABLES")) return [objects];
    if (sql.includes("information_schema.COLUMNS")) return [columns];
    if (sql.includes("information_schema.VIEWS")) {
      viewQueries.push(sql);
      return [[{ VIEW_DEFINITION: definition, SECURITY_TYPE: "INVOKER" }]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  } });
  await assertMigrationSpecificIntegrity(connection(), { version: 54 }, "test_database");
  await assertMigrationSpecificIntegrity(connection(), { version: 54 }, "test_database", 65);
  assert.match(viewQueries.at(-1), /object_relationship_edges_source/u);
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ objects: [] }), { version: 54 }, "test_database"),
    /Migration 0054 must establish/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: legacyRelationshipEdgeViewColumns.slice(1)
      .map((COLUMN_NAME) => ({ COLUMN_NAME })) }), { version: 54 }, "test_database"),
    /invalid object_relationship_edges column contract/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({
      definition: relationshipJoinTables.slice(1).map((name) => `SELECT * FROM ${name}`).join(" UNION ALL "),
    }), { version: 54 }, "test_database"),
    /missing join sources: activity_event_files_join/u,
  );
});

test("relationship join rename integrity rejects legacy or missing destinations", async () => {
  const expected = Object.values(relationshipTableRenames)
    .map((TABLE_NAME) => ({ TABLE_NAME, TABLE_TYPE: "BASE TABLE" }));
  let rows = expected;
  const connection = { async query(sql, parameters) {
    assert.match(sql, /^SELECT TABLE_NAME, TABLE_TYPE/u);
    assert.equal(parameters[0], "test_database");
    return [rows];
  } };
  await assertMigrationSpecificIntegrity(connection, { version: 53 }, "test_database");
  for (const broken of [
    expected.slice(1),
    [...expected, { TABLE_NAME: "payment_invoice_line_receipts", TABLE_TYPE: "BASE TABLE" }],
    expected.map((row) => ({ ...row, TABLE_TYPE: "VIEW" })),
  ]) {
    rows = broken;
    await assert.rejects(
      assertMigrationSpecificIntegrity(connection, { version: 53 }, "test_database"),
      /Migration 0053/u,
    );
  }
});

test("invoice receipt integrity follows its relationship table across the version 53 rename", async () => {
  const expectedColumns = [
    "payment_invoice_line_id", "file_id", "display_name_snapshot", "mime_type_snapshot", "sha256_snapshot",
  ].map((COLUMN_NAME) => ({ COLUMN_NAME }));
  const expectedKeys = [
    { COLUMN_NAME: "payment_invoice_line_id", REFERENCED_TABLE_NAME: "payment_invoice_lines", REFERENCED_COLUMN_NAME: "payment_invoice_line_id" },
    { COLUMN_NAME: "file_id", REFERENCED_TABLE_NAME: "files", REFERENCED_COLUMN_NAME: "file_id" },
  ];
  const connection = ({ tableName = "payment_invoice_line_receipts_join", columns = expectedColumns, keys = expectedKeys } = {}) => ({
    async query(sql, parameters) {
      assert.equal(parameters[0], "test_database");
      if (sql.includes("information_schema.TABLES")) return [[{ TABLE_NAME: tableName, TABLE_TYPE: "BASE TABLE" }]];
      assert.equal(parameters[1], tableName);
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.KEY_COLUMN_USAGE")) return [keys];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 52 }, "test_database");
  await assertMigrationSpecificIntegrity(
    connection({ tableName: "payment_invoice_line_receipts" }),
    { version: 52 },
    "test_database",
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tableName: "unrelated_table" }), { version: 52 }, "test_database"),
    /Migration 0052 is missing payment_invoice_line_receipts/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: expectedColumns.slice(1) }), { version: 52 }, "test_database"),
    /missing payment_invoice_line_receipts_join\.payment_invoice_line_id/u,
  );
});

test("daily-paper group pin integrity requires a default-false column and check", async () => {
  const validColumn = [{
    COLUMN_NAME: "daily_paper_pinned", DATA_TYPE: "tinyint",
    IS_NULLABLE: "NO", COLUMN_DEFAULT: "0",
  }];
  const validConstraint = [{
    CONSTRAINT_NAME: "todo_groups_daily_paper_pinned", CONSTRAINT_TYPE: "CHECK",
  }];
  const connection = ({ columns = validColumn, constraints = validConstraint } = {}) => ({
    async query(sql, parameters) {
      assert.equal(parameters[0], "test_database");
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.TABLE_CONSTRAINTS")) return [constraints];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 50 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: [] }), { version: 50 }, "test_database"),
    /default-false todo_groups\.daily_paper_pinned/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ constraints: [] }), { version: 50 }, "test_database"),
    /missing todo_groups_daily_paper_pinned/u,
  );
});

test("weekly-paper task pin integrity requires the new column and removal of the old pin", async () => {
  const column = { TABLE_NAME: "p_todo_personal", DATA_TYPE: "tinyint", IS_NULLABLE: "NO", COLUMN_DEFAULT: "0" };
  const check = { CHECK_CLAUSE: "`daily_paper_pinned` in (0,1)" };
  const verify = (columns, checks = [check]) => assertMigrationSpecificIntegrity({
    async query(sql) {
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.CHECK_CONSTRAINTS")) return [checks];
      assert.match(sql, /^SELECT daily_paper_pinned FROM (?:open_)?todo_personal LIMIT 0$/u);
      return [[]];
    },
  }, { version: 82 }, "test_database");
  await verify([column]);
  await assert.rejects(verify([column, { ...column, TABLE_NAME: "p_todo_groups" }]), /replace group pins/u);
  await assert.rejects(verify([{ ...column, COLUMN_DEFAULT: "1" }]), /default-false task pin/u);
  await assert.rejects(verify([column], []), /missing the task pin check constraint/u);
});

test("to-do content join integrity requires the table, columns, and both parent relationships", async () => {
  const expectedColumns = [
    { TABLE_NAME: "todo_content_join", COLUMN_NAME: "personal_task_id" },
    { TABLE_NAME: "todo_content_join", COLUMN_NAME: "content_id" },
    { TABLE_NAME: "todo_content_join", COLUMN_NAME: "created_at_utc" },
  ];
  const expectedKeys = [
    { TABLE_NAME: "todo_content_join", COLUMN_NAME: "personal_task_id", REFERENCED_TABLE_NAME: "todo_personal", REFERENCED_COLUMN_NAME: "personal_task_id" },
    { TABLE_NAME: "todo_content_join", COLUMN_NAME: "content_id", REFERENCED_TABLE_NAME: "content_items", REFERENCED_COLUMN_NAME: "content_id" },
  ];
  const connection = ({ tables = [{ TABLE_NAME: "todo_content_join", TABLE_TYPE: "BASE TABLE" }], columns = expectedColumns, keys = expectedKeys } = {}) => ({
    async query(sql, parameters) {
      assert.equal(parameters[0], "test_database");
      if (sql.includes("information_schema.TABLES")) return [tables];
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.KEY_COLUMN_USAGE")) return [keys];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 49 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tables: [] }), { version: 49 }, "test_database"),
    /missing todo_content_join/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: expectedColumns.slice(1) }), { version: 49 }, "test_database"),
    /missing todo_content_join\.personal_task_id/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ keys: expectedKeys.slice(1) }), { version: 49 }, "test_database"),
    /missing todo_content_join\.personal_task_id to todo_personal relationship/u,
  );
});

test("interaction-guide retirement integrity rejects every surviving schema artifact", async () => {
  const connection = ({ tables = [], columns = [], constraints = [] } = {}) => ({
    async query(sql, parameters) {
      assert.equal(parameters[0], "test_database");
      if (sql.includes("information_schema.TABLES")) return [tables];
      if (sql.includes("information_schema.COLUMNS")) return [columns];
      if (sql.includes("information_schema.TABLE_CONSTRAINTS")) return [constraints];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  });
  await assertMigrationSpecificIntegrity(connection(), { version: 48 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ tables: [{ TABLE_NAME: "interaction_guides" }] }), { version: 48 }, "test_database"),
    /retained obsolete table interaction_guides/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ columns: [{ COLUMN_NAME: "interaction_guide_id" }] }), { version: 48 }, "test_database"),
    /retained todo_personal\.interaction_guide_id/u,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection({ constraints: [{ CONSTRAINT_NAME: "todo_personal_guide" }] }), { version: 48 }, "test_database"),
    /retained todo_personal_guide/u,
  );
});

test("join rename integrity rejects missing, legacy, and non-table destinations", async () => {
  const expected = Object.values(joinTableRenames).map(TABLE_NAME => ({ TABLE_NAME, TABLE_TYPE: "BASE TABLE" }));
  let rows = expected;
  const connection = { async query(sql, parameters) {
    assert.match(sql, /^SELECT TABLE_NAME, TABLE_TYPE/u);
    assert.equal(parameters[0], "test_database");
    return [rows];
  } };
  await assertMigrationSpecificIntegrity(connection, { version: 44 }, "test_database");
  for (const broken of [expected.slice(1), [...expected, { TABLE_NAME: "activity_event_files", TABLE_TYPE: "BASE TABLE" }],
    expected.map(row => ({ ...row, TABLE_TYPE: "VIEW" }))]) {
    rows = broken;
    await assert.rejects(assertMigrationSpecificIntegrity(connection, { version: 44 }, "test_database"), /Migration 0044/u);
  }
});

test("historical enum integrity supports both sides of the join table rename", async () => {
  for (const legacy of [true, false]) {
    const columns = Object.entries(requiredEnumColumns).flatMap(([table, fields]) => Object.entries(fields)
      .map(([field, values]) => ({
      TABLE_NAME: legacy ? Object.entries(joinTableRenames).find(([, current]) => current === table)?.[0] ?? table : table,
      COLUMN_NAME: field,
      COLUMN_TYPE: `enum(${values.map(value => `'${value}'`).join(",")})`,
      })));
    columns.push({
      TABLE_NAME: "content_items",
      COLUMN_NAME: "content_type",
      COLUMN_TYPE: "enum('mobileUGC_tutorial','mobileUGC_ad','webUGC_tutorial','webUGC_ad','video_ad','podcast','image','unknown')",
    });
    const connection = { async query(sql) { return [sql.includes("information_schema.COLUMNS") ? columns : []]; } };
    await assertMigrationSpecificIntegrity(connection, { version: 30 }, "test_database");
  }
});

test("the native datetime and forward correspondence integrity checks require their respective shapes", async () => {
  const temporal = Array.from({ length: 72 }, (_, index) => ({
    TABLE_NAME: `table_${index}`,
    COLUMN_NAME: `value_${index}_at_utc`,
    DATA_TYPE: "datetime",
    DATETIME_PRECISION: 3,
  }));
  const correspondence = [
    ["medium", "enum", "enum('email','sms','mms','rcs','imessage','whatsapp','chat','call','voicemail','other')"],
    ["direction", "enum", "enum('inbound','outbound')"],
    ["delivery_status", "enum", "enum('draft','sent','delivered','failed','unknown')"],
    ["call_disposition", "enum", "enum('answered','missed')"],
    ...["body", "source_account_key", "internet_message_id", "provider_status", "occurred_at_utc", "call_duration_seconds"]
      .map((name) => [name, name === "occurred_at_utc" ? "datetime" : name === "body" ? "longtext" : "varchar", ""]),
  ].map(([COLUMN_NAME, DATA_TYPE, COLUMN_TYPE]) => ({ COLUMN_NAME, DATA_TYPE, COLUMN_TYPE }));
  const syncState = [
    { COLUMN_NAME: "source_account_key", DATA_TYPE: "varchar" },
    { COLUMN_NAME: "email_state", DATA_TYPE: "text" },
    { COLUMN_NAME: "synchronized_at_utc", DATA_TYPE: "datetime", DATETIME_PRECISION: 3 },
  ];
  const connection = {
    async query(sql) {
      if (sql.includes("COLUMN_NAME REGEXP")) {
        assert.match(sql, /JOIN information_schema\.TABLES AS object_definition/u);
        assert.match(sql, /object_definition\.TABLE_TYPE = 'BASE TABLE'/u);
        return [temporal];
      }
      if (sql.includes("TABLE_CONSTRAINTS")) return [[{ CONSTRAINT_NAME: "correspondence_call_state" }]];
      if (sql.includes("TABLE_NAME = 'jmap_email_sync_state'")) return [syncState];
      if (sql.includes("TABLE_NAME = 'correspondence'")) return [correspondence];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  await assertMigrationSpecificIntegrity(connection, { version: 43 }, "test_database");
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 45 }, "test_database"),
    /Migration 0045 did not establish at least 73 DATETIME\(3\) instant columns; found 72/u,
  );
  temporal.push({
    TABLE_NAME: "jmap_email_sync_state",
    COLUMN_NAME: "synchronized_at_utc",
    DATA_TYPE: "datetime",
    DATETIME_PRECISION: 3,
  });
  await assertMigrationSpecificIntegrity(connection, { version: 45 }, "test_database");
  for (const retired of ["body_html", "body_format"]) {
    correspondence.push({ COLUMN_NAME: retired, DATA_TYPE: "longtext", COLUMN_TYPE: "longtext" });
    await assert.rejects(
      assertMigrationSpecificIntegrity(connection, { version: 45 }, "test_database"),
      new RegExp(`retained correspondence\\.${retired}`, "u"),
    );
    correspondence.pop();
  }
  temporal[0].DATA_TYPE = "varchar";
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 45 }, "test_database"),
    /at least 73 DATETIME\(3\) instant columns; found 73; non-native:/u,
  );
});

test("the legacy attempt removal integrity check rejects a surviving table", async () => {
  let rows = [{ TABLE_NAME: "agent_turn_attempts" }];
  const connection = {
    async query(sql, parameters) {
      assert.match(sql, /TABLE_SCHEMA = \? AND TABLE_NAME = 'agent_turn_attempts'/u);
      assert.deepEqual(parameters, ["test_database"]);
      return [rows];
    },
  };
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 38 }, "test_database"),
    /Migration 0038 left the legacy agent_turn_attempts table in place/u,
  );
  rows = [];
  await assertMigrationSpecificIntegrity(connection, { version: 38 }, "test_database");
});

test("the notes removal integrity check rejects a surviving table and scopes its read to the target database", async () => {
  let rows = [{ TABLE_NAME: "notes" }];
  const connection = {
    async query(sql, parameters) {
      assert.match(sql, /SELECT TABLE_NAME FROM information_schema\.TABLES/u);
      assert.match(sql, /TABLE_SCHEMA = \? AND TABLE_NAME = 'notes'/u);
      assert.deepEqual(parameters, ["test_database"]);
      return [rows];
    },
  };
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 33 }, "test_database"),
    /Migration 0033 left the notes table in place/u,
  );
  rows = [];
  await assertMigrationSpecificIntegrity(connection, { version: 33 }, "test_database");
});

test("historical integrity checks accept fields intentionally superseded by later schemas", async () => {
  const version31 = {
    async query(sql) {
      if (sql.includes("information_schema.COLUMNS")) return [[]];
      if (sql.includes("information_schema.TABLE_CONSTRAINTS")) return [[
        ["todo_personal_group", "FOREIGN KEY"],
        ["todo_personal_contact_fk", "FOREIGN KEY"],
        ["todo_personal_source", "FOREIGN KEY"],
        ["todo_personal_sequence", "CHECK"],
        ["todo_personal_prompt", "CHECK"],
      ].map(([CONSTRAINT_NAME, CONSTRAINT_TYPE]) => ({ CONSTRAINT_NAME, CONSTRAINT_TYPE }))];
      if (sql.includes("information_schema.STATISTICS")) return [[
        { INDEX_NAME: "todo_personal_source" },
      ]];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  await assertMigrationSpecificIntegrity(version31, { version: 31 }, "test_database");

  const version63WithoutRetiredPrompt = {
    async query(sql) {
      const [rows] = await version31.query(sql);
      return [rows.filter(({ CONSTRAINT_NAME }) => CONSTRAINT_NAME !== "todo_personal_prompt")];
    },
  };
  await assertMigrationSpecificIntegrity(
    version63WithoutRetiredPrompt, { version: 31 }, "test_database", 63,
  );
  await assert.rejects(
    assertMigrationSpecificIntegrity(
      version63WithoutRetiredPrompt, { version: 31 }, "test_database", 62,
    ),
    /todo_personal_prompt/u,
  );

  const version39 = {
    async query(sql) {
      if (sql.includes("information_schema.TABLES")) return [[
        { TABLE_NAME: "calendar_routines" }, { TABLE_NAME: "calendar_events_todo_join" },
      ]];
      if (sql.includes("information_schema.COLUMNS")) return [[]];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  await assertMigrationSpecificIntegrity(version39, { version: 39 }, "test_database");
});

test("the catch-up source repair requires the restored check", async () => {
  let rows = [];
  const connection = {
    async query(sql, parameters) {
      assert.match(sql, /information_schema\.TABLE_CONSTRAINTS/u);
      assert.match(sql, /CONSTRAINT_NAME = 'catch_up_one_source'/u);
      assert.deepEqual(parameters, ["test_database"]);
      return [rows];
    },
  };
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 41 }, "test_database"),
    /Migration 0041 did not restore check catch_up_one_source/u,
  );
  rows = [{ CONSTRAINT_NAME: "catch_up_one_source", CONSTRAINT_TYPE: "CHECK" }];
  await assertMigrationSpecificIntegrity(connection, { version: 41 }, "test_database");
  await assertMigrationSpecificIntegrity({
    async query() { assert.fail("Retired Check-in constraints must not be queried at schema 59"); },
  }, { version: 41 }, "test_database", 59);
});

test("schema 59 retains the Journal schedule guard without requiring retired Check-in keys", async () => {
  const connection = {
    async query(sql) {
      if (sql.includes("information_schema.COLUMNS")) return [[]];
      if (sql.includes("information_schema.TABLE_CONSTRAINTS")) {
        return [[{ CONSTRAINT_NAME: "trackers_asking_schedule" }]];
      }
      assert.fail(`Retired Check-in metadata must not be queried at schema 59: ${sql}`);
    },
  };
  await assertMigrationSpecificIntegrity(connection, { version: 36 }, "test_database", 59);
});

test("journal number-or-text migration verifies nullable text and the replacement check", async () => {
  const connection = {
    async query(sql, parameters) {
      assert.deepEqual(parameters, ["test_database"]);
      if (sql.includes("information_schema.COLUMNS")) return [[{ IS_NULLABLE: "YES" }]];
      if (sql.includes("information_schema.CHECK_CONSTRAINTS")) {
        return [[{ CHECK_CLAUSE: "(content_text IS NOT NULL AND CHAR_LENGTH(TRIM(content_text)) BETWEEN 1 AND 10000) OR number_value IS NOT NULL" }]];
      }
      assert.fail(`Unexpected SQL: ${sql}`);
    },
  };
  await assertMigrationSpecificIntegrity(connection, { version: 75 }, "test_database");
});

test("the unplanned retirement verifies the enum, rows, and actionable view", async () => {
  const connection = {
    enumType: "enum('todo','complete','ignore','archive','ai_suggested')",
    taskCount: 0,
    view: "select * from todo_personal where status in ('todo','ai_suggested')",
    async query(sql, parameters) {
      if (sql.includes("information_schema.COLUMNS")) {
        assert.deepEqual(parameters, ["test_database"]);
        return [[{ COLUMN_TYPE: this.enumType }]];
      }
      if (sql.includes("COUNT(*) AS task_count")) return [[{ task_count: this.taskCount }]];
      if (sql.includes("information_schema.VIEWS")) {
        assert.deepEqual(parameters, ["test_database"]);
        return [[{ VIEW_DEFINITION: this.view }]];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  await assertMigrationSpecificIntegrity(connection, { version: 42 }, "test_database");
  connection.enumType = "enum('unplanned','todo','complete','ignore','archive','ai_suggested')";
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 42 }, "test_database"),
    /did not retire the unplanned/u,
  );
  connection.enumType = "enum('todo','complete','ignore','archive','ai_suggested')";
  connection.taskCount = 1;
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 42 }, "test_database"),
    /left unplanned personal to-dos/u,
  );
  connection.taskCount = 0;
  connection.view = "select * from todo_personal where status in ('unplanned','todo','ai_suggested')";
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 42 }, "test_database"),
    /did not update open_todo_personal/u,
  );
});

test("contact tag rename integrity rejects incomplete states", async () => {
  const connection = {
    rows: [],
    async query(sql, parameters) {
      assert.match(sql, /information_schema\.TABLES/u);
      assert.deepEqual(parameters, ["test_database"]);
      return [this.rows];
    },
  };
  for (const names of [[], ["record_tags"], ["contacts_tags_join", "record_links"], ["record_tags", "contacts_tags_join"]]) {
    connection.rows = names.map(TABLE_NAME => ({ TABLE_NAME, TABLE_TYPE: "BASE TABLE" }));
    await assert.rejects(
      assertMigrationSpecificIntegrity(connection, { version: 34 }, "test_database"),
      /Migration 0034/u,
    );
  }
  connection.rows = [{ TABLE_NAME: "contacts_tags_join", TABLE_TYPE: "BASE TABLE" }];
  await assertMigrationSpecificIntegrity(connection, { version: 34 }, "test_database");
});

test("Journal migration failures identify the exact leftover constraint without advancing the schema", async () => {
  const calls = [];
  const connection = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("information_schema.COLUMNS")) return [[
        { TABLE_NAME: "journal_groups", COLUMN_NAME: "journal_group_id" },
        { TABLE_NAME: "journal_entries", COLUMN_NAME: "journal_entry_id" },
        { TABLE_NAME: "trackers", COLUMN_NAME: "journal_group_id" },
      ]];
      if (sql.includes("information_schema.TABLE_CONSTRAINTS")) return [[
        ...["journal_groups_name_length", "journal_entries_content", "journal_entries_source_length", "journal_entries_external_length"]
          .map((name) => ({ TABLE_NAME: name.startsWith("journal_groups") ? "journal_groups" : "journal_entries", CONSTRAINT_NAME: name, CONSTRAINT_TYPE: "CHECK" })),
        ...["journal_entries_tracker", "journal_entries_event", "trackers_group"]
          .map((name) => ({ TABLE_NAME: name === "trackers_group" ? "trackers" : "journal_entries", CONSTRAINT_NAME: name, CONSTRAINT_TYPE: "FOREIGN KEY" })),
        { TABLE_NAME: "journal_entries", CONSTRAINT_NAME: "log_entries_legacy_check", CONSTRAINT_TYPE: "CHECK" },
      ]];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  await assert.rejects(
    assertMigrationSpecificIntegrity(connection, { version: 32 }, "test_database"),
    /legacy personal journal constraint names: journal_entries\.log_entries_legacy_check \(CHECK\)/u,
  );
  assert.equal(calls.length, 2);
  assert.ok(calls.every((sql) => /^SELECT\b/u.test(sql)));
});

test("the migration ledger is newest-first and returned oldest-first for execution", () => {
  const migrations = readMigrationLedger(migrationsFilename);
  assert.deepEqual(migrations.map(({ version }) => version), [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91]);
  const latest = migrations.at(-1).version;
  for (let current = 29; current <= latest; current += 1) {
    assert.deepEqual(
      validatePendingMigrations(migrations, current).map(({ version }) => version),
      Array.from({ length: latest - current }, (_, index) => current + index + 1),
    );
  }
});

test("metadata track migration verifies both account ownership triggers", async () => {
  const insert = { TRIGGER_NAME: "t3_person_insert_metadata_tracks", EVENT_MANIPULATION: "INSERT" };
  const update = { TRIGGER_NAME: "t3_person_update_metadata_tracks", EVENT_MANIPULATION: "UPDATE" };
  const verify = (triggers) => assertMigrationSpecificIntegrity({
    async query() { return [triggers]; },
  }, { version: 80 }, "test_database");
  await assert.rejects(verify([insert]), /missing metadata track ownership triggers/u);
  await verify([insert, update]);
});

test("Library migration installs the relationship guard before either metadata backfill", async () => {
  const [migration] = validatePendingMigrations(readMigrationLedger(migrationsFilename), 82);
  const statements = splitMariaDbStatements(migration.sql);
  const install = statements.indexOf("EXECUTE library_trigger_statement;");
  const backfills = statements.flatMap((statement, index) => /^UPDATE p_content_items\b/u.test(statement) ? [index] : []);
  assert.equal(backfills.length, 2);
  assert.ok(install >= 0 && backfills.every((index) => index > install));
  const definition = statements.find((statement) => statement.includes("CREATE OR REPLACE TRIGGER ore_content_items_au"));
  const body = definition.slice(definition.indexOf("BEGIN"), definition.lastIndexOf("'")).replaceAll("''", "'");
  const verify = (ACTION_STATEMENT) => assertMigrationSpecificIntegrity({
    async query(sql) { return sql.includes("information_schema.TRIGGERS") ? [[{ ACTION_STATEMENT }]] : [[]]; },
  }, migration, "test_database");
  await verify(body);
  await assert.rejects(verify("BEGIN DELETE FROM object_relationship_edge_index; END"), /must guard Network edge writes/u);
});

test("renamed content metadata retains account ownership and both search indexes", async () => {
  const columns = (names) => names.map((COLUMN_NAME) => ({ COLUMN_NAME }));
  const verify = (chunkKeys) => assertMigrationSpecificIntegrity({
    async query(sql, values = []) {
      if (sql.includes("SELECT analysis_job_id")) {
        assert.match(sql, /FROM content_metadata_tracks/u);
        return [[]];
      }
      if (sql.includes("content_metadata_analysis_chunk")) return [columns(chunkKeys)];
      if (sql.includes("information_schema.TRIGGERS")) {
        assert.equal(values[1], "p_content_metadata_tracks");
        return [[
          { TRIGGER_NAME: "t3_person_insert_metadata_tracks", EVENT_MANIPULATION: "INSERT" },
          { TRIGGER_NAME: "t3_person_update_metadata_tracks", EVENT_MANIPULATION: "UPDATE" },
        ]];
      }
      if (sql.includes("information_schema.COLUMNS")) {
        assert.equal(values[1], "content_metadata_tracks");
        return [columns(["original_text", "track_json", "search_text"])];
      }
      if (sql.includes("metadata_tracks_fulltext")) {
        assert.equal(values[1], "p_content_metadata_tracks");
        return [columns(["original_text", "search_text"])];
      }
      assert.match(sql, /SELECT track_id FROM content_metadata_tracks/u);
      return [[]];
    },
  }, { version: 81 }, "test_database");
  await assert.rejects(verify(["person_id", "analysis_job_id"]), /missing the unique audio analysis chunk index/u);
  await verify(["person_id", "analysis_job_id", "analysis_tool", "analysis_first_frame"]);
});

test("ledger parser rejects reordered, duplicate, missing, malformed, and outside SQL", () => {
  assert.throws(() => parseMigrationLedger(`${block(1)}${block(2)}`), /newest first/u);
  assert.throws(() => parseMigrationLedger(`${block(2)}${block(2)}`), /duplicate migration version 2/u);
  assert.throws(
    () => validatePendingMigrations(parseMigrationLedger(`${block(4)}${block(2)}`), 1),
    /requires pending migration 3, found 4|newest first/u,
  );
  assert.throws(
    () => parseMigrationLedger("-- migration 0002: example\nSELECT 2;\n-- end migration 0003\n"),
    /ends as 0003/u,
  );
  assert.throws(() => parseMigrationLedger("SELECT 1;\n"), /outside a migration block/u);
  assert.throws(() => validatePendingMigrations([{ version: 3 }], 1), /requires pending migration 2/u);
  assert.throws(
    () => validatePendingMigrations([{ version: 2 }], 3),
    /schema version 3 is newer than migration ledger version 2/u,
  );
});

test("MariaDB statement splitting handles comments, semicolons in values, and prepared statements", () => {
  const statements = splitMariaDbStatements(`
-- comment
INSERT INTO example (value) VALUES ('semi;colon');
/* block ; */ SET @sql = 'SELECT 1;';
PREPARE s FROM @sql;
EXECUTE s;
DEALLOCATE PREPARE s;
`);
  assert.equal(statements.length, 5);
  assert.match(statements[0], /semi;colon/u);
  assert.match(statements[4], /DEALLOCATE/u);
});

test("advisory lock acquisition rejects contention", async () => {
  const calls = [];
  const connection = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      return [[{ acquired: calls.length === 1 ? 1 : 0 }]];
    },
  };
  await acquireMigrationLock(connection, "slayer_test", 7);
  assert.deepEqual(calls[0].params, ["chapeaux-fous:migrations:slayer_test", 7]);
  await assert.rejects(() => acquireMigrationLock(connection, "slayer_test", 7), /Could not acquire/u);
});

function fakeConnection({ version = 2, failStatement = false } = {}) {
  const calls = [];
  const connection = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (/GET_LOCK/u.test(sql)) return [[{ acquired: 1 }]];
      if (/RELEASE_LOCK/u.test(sql)) return [[{ released: 1 }]];
      if (/COUNT\(\*\) AS table_count[\s\S]*information_schema\.TABLES/u.test(sql)) {
        return [[{ table_count: 1 }]];
      }
      if (/SELECT singleton, schema_version FROM database_meta/u.test(sql)) {
        return [[{ singleton: 1, schema_version: version }]];
      }
      if (/@@SESSION\.foreign_key_checks/u.test(sql)) return [[{ enabled: 1 }]];
      if (/TABLE_TYPE = 'BASE TABLE'/u.test(sql)) return [[]];
      if (/information_schema\.KEY_COLUMN_USAGE/u.test(sql)) return [[]];
      if (/SELECT 2/u.test(sql)) {
        if (failStatement) throw new Error("simulated implicit-commit DDL failure");
        return [[], []];
      }
      if (/^UPDATE database_meta/u.test(sql)) {
        version = Number(params[0]);
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL in fake connection: ${sql}`);
    },
    end: async () => calls.push({ end: true }),
  };
  return { calls, connection, currentVersion: () => version };
}

test("a completed block advances the durable schema version after integrity checks", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-ledger-success-"));
  const ledger = path.join(directory, "migrations.sql");
  fs.writeFileSync(ledger, block(2));
  const fake = fakeConnection({ version: 1 });
  try {
    const result = await runDatabaseMigrations({
      connectionSettings: { database: "slayer_test" },
      connect: async () => fake.connection,
      ledgerFilename: ledger,
      backupConfirmed: true,
      output: { write() {} },
    });
    assert.deepEqual(result, { previousVersion: 1, currentVersion: 2, applied: [2] });
    assert.equal(fake.currentVersion(), 2);
    const updateIndex = fake.calls.findIndex(({ sql = "" }) => /^UPDATE database_meta/u.test(sql));
    const integrityIndex = fake.calls.findIndex(({ sql = "" }) => /information_schema\.KEY_COLUMN_USAGE/u.test(sql));
    assert.ok(integrityIndex >= 0 && updateIndex > integrityIndex);
    assert.ok(fake.calls.some(({ sql = "" }) => /RELEASE_LOCK/u.test(sql)));
    assert.ok(fake.calls.some(({ end }) => end));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a failed block does not advance the version and still releases the lock", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-ledger-failure-"));
  const ledger = path.join(directory, "migrations.sql");
  fs.writeFileSync(ledger, block(2));
  const fake = fakeConnection({ version: 1, failStatement: true });
  try {
    await assert.rejects(
      () => runDatabaseMigrations({
        connectionSettings: { database: "slayer_test" },
        connect: async () => fake.connection,
        ledgerFilename: ledger,
        backupConfirmed: true,
        output: { write() {} },
      }),
      /simulated implicit-commit DDL failure/u,
    );
    assert.equal(fake.currentVersion(), 1);
    assert.equal(fake.calls.some(({ sql = "" }) => /^UPDATE database_meta/u.test(sql)), false);
    assert.ok(fake.calls.some(({ sql = "" }) => /RELEASE_LOCK/u.test(sql)));
    assert.ok(fake.calls.some(({ end }) => end));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a block that declares writer downtime requires the operator confirmation", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-ledger-downtime-"));
  const ledger = path.join(directory, "migrations.sql");
  fs.writeFileSync(ledger, block(2, "downtime", "-- writer downtime: required; test rebuild.\nSELECT 2;"));
  const fake = fakeConnection({ version: 1 });
  try {
    await assert.rejects(
      () => runDatabaseMigrations({
        connectionSettings: { database: "slayer_test" },
        connect: async () => fake.connection,
        ledgerFilename: ledger,
        backupConfirmed: true,
        writersStopped: false,
        output: { write() {} },
      }),
      /require database writers to be stopped/u,
    );
    assert.equal(fake.calls.some(({ sql = "" }) => /SELECT 2/u.test(sql)), false);
    assert.equal(fake.currentVersion(), 1);
    assert.ok(fake.calls.some(({ sql = "" }) => /RELEASE_LOCK/u.test(sql)));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("missing schema metadata is never treated as an empty migration baseline", async () => {
  const connection = { query: async () => [[{ table_count: 0 }]] };
  await assert.rejects(
    () => readCurrentSchemaVersion(connection, "slayer_test"),
    /initialize an empty database from db\/mariadb\/0001-baseline\.sql/u,
  );
});

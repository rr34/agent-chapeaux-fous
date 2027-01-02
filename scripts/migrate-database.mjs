#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import mysql from "mysql2/promise";
import { requiredEnumColumns } from "../src/database.mjs";
import { repositoryRoot, retiredPaymentTables } from "./agent-schema.mjs";
import { databaseConnectionFromEnvironment, quoteMariaDbIdentifier } from "./mariadb-schema.mjs";
import {
  readMigrationLedger,
  splitMariaDbStatements,
  validatePendingMigrations,
} from "./database-migrations.mjs";
import {
  objectRelationshipEdgeEndpointTables, objectRelationshipEdgeSourceTables, schema69RelationshipTypes,
} from "./object-relationship-edge-triggers.mjs";
import {
  applyPersonIsolationMigration, applyShortPersonTablePrefixMigration,
  assertPersonIsolationMigration, assertShortPersonTablePrefixMigration,
} from "./person-isolation-migration.mjs";

export const migrationsFilename = path.join(repositoryRoot, "db/migrations.sql");
export const migrationLockTimeoutSeconds = 30;

const version30RemovedConstraints = [
  "files_media_kind",
  "files_title_source",
  "activity_events_phase",
  "activity_events_actor",
  "activity_event_files_role",
  "agent_turn_attempts_correlation",
  "agent_turn_attempts_status",
  "contacts_kind",
  "contacts_status",
  "contact_methods_kind",
  "interaction_guides_status",
  "calendar_events_status",
  "calendar_event_contacts_role",
  "interaction_guide_steps_progress",
  "todo_routines_publication_mode",
  "todo_routines_default_status",
  "todo_personal_status",
  "reminders_delivery",
  "reminders_status",
  "content_items_type",
  "content_items_host",
  "content_items_status",
  "content_items_relationship",
  "video_scripts_status",
  "video_jobs_renderer",
  "video_jobs_status",
  "profile_facts_status",
  "notes_kind",
  "notes_status",
  "correspondence_medium",
  "correspondence_direction",
  "correspondence_files_role",
  "correspondence_participants_role",
];

const version31RequiredConstraints = new Map([
  ["todo_personal_group", "FOREIGN KEY"],
  ["todo_personal_routine", "FOREIGN KEY"],
  ["todo_personal_contact_fk", "FOREIGN KEY"],
  ["todo_personal_source", "FOREIGN KEY"],
  ["todo_personal_sequence", "CHECK"],
  ["todo_personal_all_day", "CHECK"],
  ["todo_personal_duration", "CHECK"],
  ["todo_personal_prompt", "CHECK"],
]);

const version31RemovedConstraints = [
  "personal_tasks_group",
  "personal_tasks_routine",
  "personal_tasks_contact_fk",
  "personal_tasks_source",
  "personal_tasks_sequence",
  "personal_tasks_status",
  "personal_tasks_all_day",
  "personal_tasks_duration",
  "personal_tasks_prompt",
  "todo_personal_status",
];

function enumValues(columnType) {
  const values = [];
  for (const match of String(columnType ?? "").matchAll(/'((?:''|\\'|[^'])*)'/gu)) {
    values.push(match[1].replaceAll("\\'", "'").replaceAll("''", "'"));
  }
  return values;
}

function columnDefaultValue(value) {
  if (typeof value !== "string" || value.length < 2 || !value.startsWith("'") || !value.endsWith("'")) {
    return value;
  }
  return value.slice(1, -1).replaceAll("''", "'").replaceAll("\\'", "'");
}

function relationshipDefinitionView(schemaVersion) {
  return schemaVersion >= 65 ? "object_relationship_edges_source" : "object_relationship_edges";
}

export function migrationLockName(databaseName) {
  const name = `chapeaux-fous:migrations:${databaseName}`;
  if (name.length > 64) throw new Error("MariaDB migration advisory-lock name exceeds 64 characters");
  return name;
}

export async function acquireMigrationLock(connection, databaseName, timeoutSeconds) {
  const [rows] = await connection.query(
    "SELECT GET_LOCK(?, ?) AS acquired",
    [migrationLockName(databaseName), timeoutSeconds],
  );
  if (Number(rows[0]?.acquired) !== 1) {
    throw new Error(`Could not acquire the Chapeaux Fous migration lock within ${timeoutSeconds} seconds`);
  }
}

export async function releaseMigrationLock(connection, databaseName) {
  const [rows] = await connection.query(
    "SELECT RELEASE_LOCK(?) AS released",
    [migrationLockName(databaseName)],
  );
  if (Number(rows[0]?.released) !== 1) {
    throw new Error("MariaDB migration advisory lock was not owned by this connection");
  }
}

export async function readCurrentSchemaVersion(connection, databaseName) {
  const [tableRows] = await connection.query(
    `SELECT COUNT(*) AS table_count
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'database_meta' AND TABLE_TYPE = 'BASE TABLE'`,
    [databaseName],
  );
  if (Number(tableRows[0]?.table_count) !== 1) {
    throw new Error("database_meta is missing; initialize an empty database from db/mariadb/0001-baseline.sql");
  }

  const [rows] = await connection.query(
    "SELECT singleton, schema_version FROM database_meta",
  );
  const version = Number(rows[0]?.schema_version);
  if (rows.length !== 1 || Number(rows[0]?.singleton) !== 1 || !Number.isInteger(version) || version < 1) {
    throw new Error("database_meta must contain exactly one valid singleton row");
  }
  return version;
}

export const joinTableRenames = {
  activity_event_files: "activity_event_files_join",
  calendar_event_contacts: "calendar_event_contacts_join",
  video_script_sources: "video_script_sources_join",
  correspondence_files: "correspondence_files_join",
};

export const relationshipTableRenames = {
  payment_invoice_line_receipts: "payment_invoice_line_receipts_join",
  correspondence_participants: "correspondence_participants_join",
};

export const relationshipJoinTables = Object.freeze([
  "activity_event_files_join",
  "contacts_tags_join",
  "calendar_event_contacts_join",
  "payment_invoice_line_receipts_join",
  "todo_content_join",
  "physical_items_todo_join",
  "physical_items_content_join",
  "physical_items_files_join",
  "physical_items_contacts_join",
  "video_script_sources_join",
  "todo_correspondence_join",
  "calendar_events_correspondence_join",
  "correspondence_files_join",
  "correspondence_participants_join",
  "correspondence_email_mailboxes_join",
]);

export const relationshipEdgeViewColumns = Object.freeze([
  "relationship_type", "left_id", "right_id",
]);
export const legacyRelationshipEdgeViewColumns = Object.freeze([
  "from_type", "from_id", "relationship_type", "to_type", "to_id",
  "relationship_family", "source_table", "source_key_json", "created_at_utc",
  "relationship_qualifier", "sort_order", "attributes_json", "is_reverse",
]);

const relationshipJoinTablesV55 = relationshipJoinTables
  .filter((name) => name !== "correspondence_email_mailboxes_join");
const relationshipJoinTablesV54 = relationshipJoinTablesV55
  .filter((name) => !name.startsWith("physical_items_"));
const relationshipTypesV68 = schema69RelationshipTypes;
const libraryContentTypesV64 = [
  "video_promo", "video_personal", "video_tutorial", "audio_promo", "audio_personal", "audio_tutorial", "image", "other",
];

async function assertVersion30Integrity(connection, databaseName) {
  const [columns] = await connection.query(
    `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND DATA_TYPE = 'enum'`,
    [databaseName],
  );
  const actualByName = new Map(columns.map((column) => [
    `${column.TABLE_NAME}.${column.COLUMN_NAME}`,
    enumValues(column.COLUMN_TYPE),
  ]));
  for (const [tableName, fields] of Object.entries(requiredEnumColumns)) {
    // Physical items are introduced by migration 0055 and do not exist while
    // validating the historical migration 0030 enum conversion.
    if (tableName === "physical_items" || tableName === "content_files_join") continue;
    const historicalFields = tableName === "content_items" ? {
      content_type: libraryContentTypesV64,
      content_host: fields.content_host,
      content_status: fields.content_status,
      relationship_to_user: fields.relationship_to_user,
    } : fields;
    for (const [fieldName, expectedValues] of Object.entries(historicalFields)) {
      const qualifiedName = `${tableName}.${fieldName}`;
      // Historical enum validation also runs before migration 0044 renames
      // these tables. The latest schema is checked separately by inspection.
      const legacyName = Object.entries({ ...joinTableRenames, ...relationshipTableRenames })
        .find(([, current]) => current === tableName)?.[0];
      const actualValues = actualByName.get(qualifiedName)
        ?? (legacyName ? actualByName.get(`${legacyName}.${fieldName}`) : undefined);
      const historicalEnumValues = {
        "content_items.content_type": [
          "mobileUGC_tutorial", "mobileUGC_ad", "webUGC_tutorial", "webUGC_ad",
          "video_ad", "podcast", "image", "unknown",
        ],
        "content_items.content_status": ["active", "obsolete", "unused", "queued"],
        "todo_personal.status": ["unplanned", "todo", "complete", "ignore", "archive", "ai_suggested"],
      };
      const historicallyValidValues = [expectedValues, ...(historicalEnumValues[qualifiedName]
        ? [historicalEnumValues[qualifiedName]] : [])];
      if (!historicallyValidValues.some((values) => (
        JSON.stringify(actualValues) === JSON.stringify(values)
      ))) {
        throw new Error(`Migration 0030 did not establish the expected enum ${qualifiedName}`);
      }
    }
  }

  const [constraintRows] = await connection.query(
    `SELECT CONSTRAINT_NAME
       FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_TYPE = 'CHECK'
        AND CONSTRAINT_NAME IN (${version30RemovedConstraints.map(() => "?").join(", ")})`,
    [databaseName, ...version30RemovedConstraints],
  );
  if (constraintRows.length > 0) {
    throw new Error(
      `Migration 0030 left removed vocabulary constraints: ${constraintRows.map(({ CONSTRAINT_NAME }) => CONSTRAINT_NAME).join(", ")}`,
    );
  }
}

async function assertVersion31Integrity(connection, databaseName, schemaVersion) {
  const [columnRows] = await connection.query(
    `SELECT COLUMN_NAME
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_personal'
        AND COLUMN_NAME IN ('todo_routine_id', 'is_all_day', 'duration_minutes')`,
    [databaseName],
  );
  const currentColumns = new Set(columnRows.map((row) => row.COLUMN_NAME));
  const supersededConstraints = new Set([
    ...(!currentColumns.has("todo_routine_id") ? ["todo_personal_routine"] : []),
    ...(!currentColumns.has("is_all_day") ? ["todo_personal_all_day"] : []),
    ...(!currentColumns.has("duration_minutes") ? ["todo_personal_duration"] : []),
    ...(schemaVersion >= 63 ? ["todo_personal_prompt"] : []),
  ]);
  const relevantConstraintNames = [
    ...version31RequiredConstraints.keys(),
    ...version31RemovedConstraints,
  ];
  const [constraintRows] = await connection.query(
    `SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE
       FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'todo_personal'
        AND CONSTRAINT_NAME IN (${relevantConstraintNames.map(() => "?").join(", ")})`,
    [databaseName, ...relevantConstraintNames],
  );
  const actualConstraints = new Map(constraintRows.map((row) => [
    row.CONSTRAINT_NAME,
    row.CONSTRAINT_TYPE,
  ]));
  for (const [constraintName, constraintType] of version31RequiredConstraints) {
    if (supersededConstraints.has(constraintName)) continue;
    if (actualConstraints.get(constraintName) !== constraintType) {
      throw new Error(
        `Migration 0031 did not establish ${constraintType.toLowerCase()} ${constraintName}`,
      );
    }
  }
  const leftovers = version31RemovedConstraints.filter((name) => actualConstraints.has(name));
  if (leftovers.length > 0) {
    throw new Error(`Migration 0031 left legacy constraints: ${leftovers.join(", ")}`);
  }

  const [indexRows] = await connection.query(
    `SELECT DISTINCT INDEX_NAME
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_personal'
        AND INDEX_NAME IN ('personal_tasks_source', 'todo_personal_source')`,
    [databaseName],
  );
  const indexNames = new Set(indexRows.map((row) => row.INDEX_NAME));
  if (!indexNames.has("todo_personal_source") || indexNames.has("personal_tasks_source")) {
    throw new Error("Migration 0031 did not normalize the todo_personal source index");
  }
}

async function assertVersion32Integrity(connection, databaseName) {
  const [columns] = await connection.query(
    `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME IN ('log_groups', 'log_entries', 'journal_groups', 'journal_entries', 'trackers',
                           'journal1_groups', 'journal2_trackers', 'journal3_entries')`,
    [databaseName],
  );
  const numbered = columns.some((row) => row.TABLE_NAME === "journal1_groups");
  const groupTable = numbered ? "journal1_groups" : "journal_groups";
  const trackerTable = numbered ? "journal2_trackers" : "trackers";
  const entryTable = numbered ? "journal3_entries" : "journal_entries";
  const columnNames = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
  for (const name of [`${groupTable}.journal_group_id`, `${entryTable}.journal_entry_id`, `${trackerTable}.journal_group_id`]) {
    if (!columnNames.has(name)) throw new Error(`Migration 0032 did not establish ${name}`);
  }
  if (columns.some((row) => row.TABLE_NAME.startsWith("log_") || row.COLUMN_NAME.startsWith("log_"))) {
    throw new Error("Migration 0032 left legacy personal journal table or column names");
  }

  const [constraints] = await connection.query(
    `SELECT TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME IN ('journal_groups', 'journal_entries', 'trackers',
                                                     'journal1_groups', 'journal2_trackers', 'journal3_entries')`,
    [databaseName],
  );
  const constraintTypes = new Map(constraints.map((row) => [row.CONSTRAINT_NAME, row.CONSTRAINT_TYPE]));
  for (const [name, type] of [
    ["journal_groups_name_length", "CHECK"],
    ["journal_entries_content", "CHECK"],
    ["journal_entries_source_length", "CHECK"],
    ["journal_entries_external_length", "CHECK"],
    ["journal_entries_tracker", "FOREIGN KEY"],
    ["journal_entries_event", "FOREIGN KEY"],
    ["trackers_group", "FOREIGN KEY"],
  ]) {
    if (constraintTypes.get(name) !== type) throw new Error(`Migration 0032 did not establish ${type} ${name}`);
  }
  const legacyConstraints = constraints.filter((row) => row.CONSTRAINT_NAME.startsWith("log_"));
  if (legacyConstraints.length > 0) {
    const details = legacyConstraints
      .map((row) => `${row.TABLE_NAME}.${row.CONSTRAINT_NAME} (${row.CONSTRAINT_TYPE})`)
      .sort()
      .join(", ");
    throw new Error(`Migration 0032 left legacy personal journal constraint names: ${details}`);
  }

  const [indexes] = await connection.query(
    `SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('journal_groups', 'journal_entries',
                                                'journal1_groups', 'journal3_entries')`,
    [databaseName],
  );
  const indexNames = new Set(indexes.map((row) => row.INDEX_NAME));
  for (const name of ["journal_groups_name", "journal_entries_event", "journal_entries_source_external", "journal_entries_tracker_occurred"]) {
    if (!indexNames.has(name)) throw new Error(`Migration 0032 did not establish index ${name}`);
  }
  if (indexes.some((row) => row.INDEX_NAME.startsWith("log_"))) {
    throw new Error("Migration 0032 left legacy personal journal index names");
  }

  const [triggers] = await connection.query(
    `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_STATEMENT FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE IN ('journal_entries', 'trackers',
                                                          'journal2_trackers', 'journal3_entries')`,
    [databaseName],
  );
  const triggerTables = new Map(triggers.map((row) => [row.TRIGGER_NAME, row.EVENT_OBJECT_TABLE]));
  for (const [name, table] of [
    ["journal_entries_require_tracker_unit_before_insert", entryTable],
    ["journal_entries_require_tracker_unit_before_update", entryTable],
    ["trackers_preserve_numeric_unit_before_update", trackerTable],
  ]) {
    if (triggerTables.get(name) !== table) throw new Error(`Migration 0032 did not restore trigger ${name}`);
  }
  if (triggers.some((row) => row.TRIGGER_NAME.startsWith("log_") || /\blog_entries\b/u.test(row.ACTION_STATEMENT))) {
    throw new Error("Migration 0032 left legacy personal journal trigger references");
  }
}

export async function assertMigrationSpecificIntegrity(
  connection, migration, databaseName, schemaVersion = migration.version,
) {
  if (schemaVersion >= 70 && migration.version < 70) return;
  if (migration.version === 91) {
    const [columns] = await connection.query(`
      SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, COLUMN_DEFAULT, IS_NULLABLE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('p_content_items', 'content_items')
        AND COLUMN_NAME IN ('medium', 'content_type')
    `, [databaseName]);
    const physical = columns.find((column) => column.TABLE_NAME === "p_content_items" && column.COLUMN_NAME === "medium");
    if (columns.some((column) => column.COLUMN_NAME === "content_type")) {
      throw new Error("Migration 0091 must remove content_type from the Library table and view.");
    }
    if (JSON.stringify(enumValues(physical?.COLUMN_TYPE)) !== JSON.stringify(requiredEnumColumns.content_items.medium)
        || physical.IS_NULLABLE !== "NO" || columnDefaultValue(physical.COLUMN_DEFAULT) !== "other") {
      throw new Error("Migration 0091 must establish the Library medium enum with an other default.");
    }
    await connection.query("SELECT medium FROM content_items LIMIT 0");
  }
  if (migration.version === 90 && schemaVersion === 90) {
    const [columns] = await connection.query(`
      SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME = 'p_content_items' AND COLUMN_NAME = 'content_type'
    `, [databaseName]);
    if (JSON.stringify(enumValues(columns[0]?.COLUMN_TYPE)) !== JSON.stringify([...libraryContentTypesV64, "source_audio"])) {
      throw new Error("Migration 0090 must expose the reusable source_audio content type.");
    }
    await connection.query("SELECT content_type FROM content_items LIMIT 0");
  }
  if (migration.version === 89) {
    await connection.query("SELECT clock_scene_edit_json FROM content_items LIMIT 0");
  }
  if (migration.version === 88) {
    const [columns] = await connection.query(`SELECT DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_show_characters'
        AND COLUMN_NAME = 'quote_icon'`, [databaseName]);
    const [column] = columns;
    if (column?.DATA_TYPE !== "tinyint" || column.IS_NULLABLE !== "NO" || String(column.COLUMN_DEFAULT) !== "0") {
      throw new Error("Migration 0088 must add a default-false quote icon setting to the cast registry");
    }
    await connection.query("SELECT quote_icon FROM show_characters LIMIT 0");
  }
  if (migration.version === 87) {
    await assertShortPersonTablePrefixMigration(connection, databaseName, 87);
    await connection.query("SELECT title, prompt_text, selected_objects_json, revision FROM saved_prompts LIMIT 0");
  }
  if (migration.version === 86) {
    const [columns] = await connection.query(`
      SELECT DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_content_tags' AND COLUMN_NAME = 'description'
    `, [databaseName]);
    if (columns[0]?.DATA_TYPE !== "longtext" || columns[0]?.IS_NULLABLE !== "YES") {
      throw new Error("Migration 0086 must store Library tag briefs in nullable LONGTEXT");
    }
    await connection.query("SELECT description FROM content_tags LIMIT 0");
  }
  if (migration.version === 85) {
    await assertShortPersonTablePrefixMigration(connection, databaseName, 85);
  }
  if (migration.version === 84) {
    await connection.query("SELECT description FROM content_tags LIMIT 0");
  }
  if (migration.version === 83) {
    const [triggers] = await connection.query(`
      SELECT ACTION_STATEMENT FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE = 'p_content_items'
        AND TRIGGER_NAME = 'ore_content_items_au' AND ACTION_TIMING = 'AFTER' AND EVENT_MANIPULATION = 'UPDATE'
    `, [databaseName]);
    const statement = String(triggers[0]?.ACTION_STATEMENT).replaceAll("`", "").replace(/\s+/gu, " ");
    if (!/BEGIN IF NOT \(OLD\.content_group_id <=> NEW\.content_group_id AND OLD\.primary_file_id <=> NEW\.primary_file_id AND OLD\.parent_content_id <=> NEW\.parent_content_id\) THEN/iu.test(statement)) {
      throw new Error("Migration 0083 must guard Network edge writes on Library relationship changes");
    }
    await connection.query("SELECT medium, video_duration_ms FROM content_items LIMIT 0");
    await connection.query("SELECT tag_id, slug, label FROM content_tags LIMIT 0");
    await connection.query("SELECT content_id, tag_id FROM content_items_tags_join LIMIT 0");
  }
  if (migration.version === 82) {
    const [columns] = await connection.query(`SELECT TABLE_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_NAME = 'daily_paper_pinned'
        AND TABLE_NAME IN ('p_todo_personal', 'p_todo_groups', 'todo_groups')`, [databaseName]);
    const [column] = columns;
    if (columns.length !== 1 || column.TABLE_NAME !== "p_todo_personal"
      || column.DATA_TYPE !== "tinyint" || column.IS_NULLABLE !== "NO" || String(column.COLUMN_DEFAULT) !== "0") {
      throw new Error("Migration 0082 must replace group pins with a default-false task pin");
    }
    const [checks] = await connection.query(`SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'p_todo_personal'
        AND CONSTRAINT_NAME = 'todo_personal_daily_paper_pinned'`, [databaseName]);
    if (!/daily_paper_pinned\s+in\s*\(0,\s*1\)/iu.test(String(checks[0]?.CHECK_CLAUSE).replaceAll("`", ""))) {
      throw new Error("Migration 0082 is missing the task pin check constraint");
    }
    await connection.query("SELECT daily_paper_pinned FROM todo_personal LIMIT 0");
    await connection.query("SELECT daily_paper_pinned FROM open_todo_personal LIMIT 0");
  }
  if (migration.version === 81) {
    await connection.query("SELECT analysis_job_id, analysis_tool, analysis_first_frame FROM content_metadata_tracks LIMIT 0");
    const [fields] = await connection.query(`SELECT COLUMN_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_content_metadata_tracks'
        AND INDEX_NAME = 'content_metadata_analysis_chunk' AND NON_UNIQUE = 0
      ORDER BY SEQ_IN_INDEX`, [databaseName]);
    if (fields.map(({ COLUMN_NAME }) => COLUMN_NAME).join(",") !== "person_id,analysis_job_id,analysis_tool,analysis_first_frame") {
      throw new Error("Migration 0081 is missing the unique audio analysis chunk index");
    }
  }
  const trackTable = schemaVersion >= 81 ? "content_metadata_tracks" : "metadata_tracks";
  if (migration.version === 80 || migration.version === 81) {
    const [triggers] = await connection.query(`
      SELECT TRIGGER_NAME, EVENT_MANIPULATION FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE = ? AND ACTION_TIMING = 'BEFORE'
    `, [databaseName, `p_${trackTable}`]);
    const ownership = new Map(triggers.map((row) => [row.TRIGGER_NAME, row.EVENT_MANIPULATION]));
    if (ownership.get("t3_person_insert_metadata_tracks") !== "INSERT"
      || ownership.get("t3_person_update_metadata_tracks") !== "UPDATE") {
      throw new Error("Migration 0080 is missing metadata track ownership triggers");
    }
  }
  if (migration.version === 79 || migration.version === 81) {
    const [fields] = await connection.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND DATA_TYPE = 'longtext'
        AND COLUMN_NAME IN ('original_text', 'track_json', 'search_text')`, [databaseName, trackTable]);
    const [indexes] = await connection.query(`SELECT COLUMN_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        AND INDEX_TYPE = 'FULLTEXT' AND INDEX_NAME = 'metadata_tracks_fulltext'
      ORDER BY SEQ_IN_INDEX`, [databaseName, `p_${trackTable}`]);
    if (fields.length !== 3 || indexes.map((row) => row.COLUMN_NAME).join(",") !== "original_text,search_text") {
      throw new Error("Migration 0079 is missing the track payloads or search index");
    }
    await connection.query(`SELECT track_id FROM ${trackTable} LIMIT 0`);
  }
  if (migration.version === 78) {
    const retiredObjects = retiredPaymentTables.flatMap((table) => [table, `p_${table}`]);
    const placeholders = retiredObjects.map(() => "?").join(", ");
    const [objects] = await connection.query(`
      SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${placeholders})
    `, [databaseName, ...retiredObjects]);
    const [pricingColumns] = await connection.query(`
      SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('p_todo_personal', 'todo_personal', 'open_todo_personal')
        AND COLUMN_NAME IN ('billable_amount_minor', 'billable_currency')
    `, [databaseName]);
    const [edgeType] = await connection.query(`
      SELECT COLUMN_TYPE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_object_relationship_edge_index' AND COLUMN_NAME = 'relationship_type'
    `, [databaseName]);
    if (objects.length || pricingColumns.length || JSON.stringify(enumValues(edgeType[0]?.COLUMN_TYPE))
        !== JSON.stringify(requiredEnumColumns.object_relationship_edge_index.relationship_type)) {
      throw new Error("Migration 0078 did not remove the native payment schema and Network relationship types");
    }
    await connection.query("SELECT 1 FROM object_relationship_edges_source LIMIT 0");
    await connection.query("SELECT 1 FROM open_todo_personal LIMIT 0");
  }
  if (migration.version === 77) {
    const [shape] = await connection.query(`
      SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'content_items' AND COLUMN_NAME IN ('director_json', 'parent_content_id'))
        OR (TABLE_NAME = 'content_files_join' AND COLUMN_NAME IN ('content_id', 'file_id', 'file_role'))
      )
    `, [databaseName]);
    if (shape.length !== 5 || !shape.some((column) => column.COLUMN_NAME === "director_json" && column.DATA_TYPE === "longtext")) {
      throw new Error("Migration 0077 did not expose the Director plan and file links through the person-scoped views");
    }
    const [missing] = await connection.query(`
      SELECT item.content_id FROM p_content_items AS item
      WHERE (SELECT schema_version FROM database_meta WHERE singleton = 1) = 76
        AND item.primary_file_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM p_content_files_join AS link WHERE link.person_id = item.person_id
            AND link.content_id = item.content_id AND link.file_id = item.primary_file_id AND link.file_role = 'primary'
        )
      UNION ALL
      SELECT item.content_id FROM p_content_items AS item
      WHERE item.parent_content_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM p_object_relationship_edge_index AS edge WHERE edge.person_id = item.person_id
          AND edge.relationship_type = 'content-derivative' AND edge.left_id = item.parent_content_id AND edge.right_id = item.content_id
      )
      UNION ALL
      SELECT link.content_id FROM p_content_files_join AS link
      WHERE NOT EXISTS (
        SELECT 1 FROM p_object_relationship_edge_index AS edge WHERE edge.person_id = link.person_id
          AND edge.relationship_type = 'content-file' AND edge.left_id = link.content_id AND edge.right_id = link.file_id
      )
      LIMIT 1
    `);
    if (missing.length) throw new Error("Migration 0077 found a Library file or parent link missing from the catalog or Network index");
  }
  if (migration.version === 76) {
    const [columns] = await connection.query(`
      SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('p_files', 'files')
        AND COLUMN_NAME IN ('storage_provider', 'storage_bucket', 'purged_at_utc')
    `, [databaseName]);
    const expected = ["p_files", "files"].flatMap((table) =>
      ["storage_provider", "storage_bucket", "purged_at_utc"].map((column) => `${table}.${column}`));
    const found = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    if (!expected.every((column) => found.has(column))) {
      throw new Error("Migration 0076 did not expose the file storage columns through the person-scoped view");
    }
    const [checks] = await connection.query(`
      SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_files'
        AND CONSTRAINT_TYPE = 'CHECK' AND CONSTRAINT_NAME = 'files_storage_locator'
    `, [databaseName]);
    if (checks.length !== 1) throw new Error("Migration 0076 did not establish the file storage locator check");
  }
  if (migration.version === 75) {
    const [columns] = await connection.query(`SELECT IS_NULLABLE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_journal3_entries'
        AND COLUMN_NAME = 'content_text'`, [databaseName]);
    if (columns.length !== 1 || columns[0].IS_NULLABLE !== "YES") {
      throw new Error("Migration 0075 did not make journal content optional");
    }
    const [checks] = await connection.query(`SELECT cc.CHECK_CLAUSE
      FROM information_schema.TABLE_CONSTRAINTS AS tc
      JOIN information_schema.CHECK_CONSTRAINTS AS cc
        ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
       AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
      WHERE tc.CONSTRAINT_SCHEMA = ? AND tc.TABLE_NAME = 'p_journal3_entries'
        AND tc.CONSTRAINT_TYPE = 'CHECK' AND tc.CONSTRAINT_NAME = 'journal_entries_content'`, [databaseName]);
    const clause = String(checks[0]?.CHECK_CLAUSE ?? "").toLowerCase();
    if (checks.length !== 1 || !clause.includes("content_text") || !clause.includes("number_value")
        || !clause.includes("char_length") || !/\bor\b/u.test(clause)) {
      throw new Error("Migration 0075 did not establish the journal text-or-number check");
    }
  }
  if (migration.version === 71) {
    const [routineRows] = await connection.query(`
      SELECT IS_DETERMINISTIC FROM information_schema.ROUTINES
       WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = 'timev3_current_person_id'
         AND ROUTINE_TYPE = 'FUNCTION'
    `, [databaseName]);
    if (routineRows[0]?.IS_DETERMINISTIC !== "YES") {
      throw new Error("Migration 0071 did not make the person selector statement-stable");
    }
    const expectedIndexes = new Map([
      ["t3_activity_person_turn", ["person_id", "turn_id", "event_seq"]],
      ["t3_activity_person_type", ["person_id", "event_type", "event_seq"]],
      ["t3_activity_person_operation", ["person_id", "operation_id", "event_seq"]],
    ]);
    const [indexRows] = await connection.query(`
      SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX
        FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND INDEX_NAME IN ('t3_activity_person_turn', 't3_activity_person_type', 't3_activity_person_operation')
       ORDER BY INDEX_NAME, SEQ_IN_INDEX
    `, [databaseName, schemaVersion >= 72 ? "p_activity_events" : "person_data_activity_events"]);
    const actualIndexes = new Map();
    for (const row of indexRows) {
      if (!actualIndexes.has(row.INDEX_NAME)) actualIndexes.set(row.INDEX_NAME, []);
      actualIndexes.get(row.INDEX_NAME).push(row.COLUMN_NAME);
    }
    for (const [name, columns] of expectedIndexes) {
      if (JSON.stringify(actualIndexes.get(name)) !== JSON.stringify(columns)) {
        throw new Error(`Migration 0071 did not establish ${name} (${columns.join(", ")})`);
      }
    }
  }
  if (migration.version === 72) {
    await assertShortPersonTablePrefixMigration(connection, databaseName, schemaVersion);
  }
  if (migration.version === 73) {
    const [columns] = await connection.query(`SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'p_calendar_events'
        AND COLUMN_NAME IN ('milestone_mode', 'milestone_anchor')`, [databaseName]);
    const values = new Map(columns.map((column) => [column.COLUMN_NAME, enumValues(column.COLUMN_TYPE)]));
    if (JSON.stringify(values.get("milestone_mode")) !== JSON.stringify(requiredEnumColumns.calendar_events.milestone_mode)
        || JSON.stringify(values.get("milestone_anchor")) !== JSON.stringify(requiredEnumColumns.calendar_events.milestone_anchor)) {
      throw new Error("Migration 0073 did not establish the calendar milestone fields");
    }
    const [checks] = await connection.query(`SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'p_calendar_events'
        AND CONSTRAINT_TYPE = 'CHECK' AND CONSTRAINT_NAME = 'calendar_events_milestone_pair'`, [databaseName]);
    if (checks.length !== 1) throw new Error("Migration 0073 is missing the calendar milestone pair check");
  }
  if (migration.version === 74) {
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME IN ('p_correspondence', 'p_correspondence_source_aliases') AND COLUMN_NAME = 'medium')
        OR (TABLE_NAME = 'p_contact_methods' AND COLUMN_NAME = 'method_kind'))`, [databaseName]);
    const values = new Map(columns.map((column) => [`${column.TABLE_NAME}.${column.COLUMN_NAME}`, enumValues(column.COLUMN_TYPE)]));
    for (const [name, expected] of [
      ["p_correspondence.medium", requiredEnumColumns.correspondence.medium],
      ["p_correspondence_source_aliases.medium", requiredEnumColumns.correspondence_source_aliases.medium],
      ["p_contact_methods.method_kind", requiredEnumColumns.contact_methods.method_kind],
    ]) {
      if (JSON.stringify(values.get(name)) !== JSON.stringify(expected)) {
        throw new Error(`Migration 0074 did not establish ${name}`);
      }
    }
  }
  if (migration.version === 70 && schemaVersion < 72) {
    await assertPersonIsolationMigration(connection, databaseName);
  }
  if (migration.version === 69) {
    const [columns] = await connection.query(`SELECT COLUMN_TYPE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'content_items'
        AND COLUMN_NAME = 'content_status'`, [databaseName]);
    if (JSON.stringify(enumValues(columns[0]?.COLUMN_TYPE))
          !== JSON.stringify(requiredEnumColumns.content_items.content_status)
        || columnDefaultValue(columns[0]?.COLUMN_DEFAULT) !== "draft") {
      throw new Error("Migration 0069 did not establish the content status vocabulary and draft default");
    }
  }
  if (migration.version === 68) {
    const [columns] = await connection.query(`SELECT DATA_TYPE, COLUMN_TYPE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edge_index'
        AND COLUMN_NAME = 'relationship_type'`, [databaseName]);
    if (columns[0]?.DATA_TYPE !== "enum"
        || JSON.stringify(enumValues(columns[0]?.COLUMN_TYPE))
          !== JSON.stringify(relationshipTypesV68)) {
      throw new Error("Migration 0068 did not narrow the relationship type enum");
    }
    const [tables] = await connection.query(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'calendar_events_todo_join'`, [databaseName]);
    if (tables.length !== 0) throw new Error("Migration 0068 left calendar-event/to-do links in place");
    const [views] = await connection.query(`SELECT VIEW_DEFINITION FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edges_source'`, [databaseName]);
    if (views.length !== 1
        || String(views[0]?.VIEW_DEFINITION ?? "").includes("calendar_events_todo_join")) {
      throw new Error("Migration 0068 did not restore the relationship source without calendar-event/to-do links");
    }
    const [triggers] = await connection.query(`SELECT TRIGGER_NAME, ACTION_STATEMENT
      FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME IN (
        'ore_calendar_events_todo_join_ai', 'ore_calendar_events_todo_join_au',
        'ore_calendar_events_todo_join_ad', 'ore_cleanup_calendar_events_bd',
        'ore_cleanup_todo_personal_bd'
      )`, [databaseName]);
    const triggerNames = new Set(triggers.map((row) => row.TRIGGER_NAME));
    if (!triggerNames.has("ore_cleanup_calendar_events_bd")
        || !triggerNames.has("ore_cleanup_todo_personal_bd")
        || triggers.some((row) => row.TRIGGER_NAME.startsWith("ore_calendar_events_todo_join_")
          || /todo-event|calendar_events_todo_join/u.test(String(row.ACTION_STATEMENT ?? "")))) {
      throw new Error("Migration 0068 did not replace calendar-event/to-do trigger maintenance");
    }
  }
  if (migration.version === 66) {
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE,
        CHARACTER_SET_NAME, COLLATION_NAME, IS_NULLABLE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'correspondence' AND COLUMN_NAME IN ('email_keywords_json','source_metadata_json'))
        OR (TABLE_NAME = 'correspondence_source_aliases' AND COLUMN_NAME = 'source_metadata_json')
        OR (TABLE_NAME = 'object_relationship_edge_index' AND COLUMN_NAME IN ('source_key_json','attributes_json'))
      )`, [databaseName]);
    const byName = new Map(columns.map((row) => [`${row.TABLE_NAME}.${row.COLUMN_NAME}`, row]));
    for (const [name, nullable] of [
      ["correspondence.email_keywords_json", "YES"],
      ["correspondence.source_metadata_json", "YES"],
      ["correspondence_source_aliases.source_metadata_json", "YES"],
      ...(schemaVersion < 67 ? [
        ["object_relationship_edge_index.source_key_json", "NO"],
        ["object_relationship_edge_index.attributes_json", "NO"],
      ] : []),
    ]) {
      const column = byName.get(name);
      if (column?.DATA_TYPE !== "longtext" || column.CHARACTER_SET_NAME !== "utf8mb4"
          || column.COLLATION_NAME !== "utf8mb4_bin" || column.IS_NULLABLE !== nullable) {
        throw new Error(`Migration 0066 must store ${name} as explicit utf8mb4_bin LONGTEXT`);
      }
    }
    const [checks] = await connection.query(`SELECT CONSTRAINT_NAME, CHECK_CLAUSE
      FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ?`, [databaseName]);
    if (checks.some((row) => /\bJSON_VALID\s*\(/iu.test(String(row.CHECK_CLAUSE ?? "")))) {
      throw new Error("Migration 0066 must remove every MariaDB JSON-validity constraint");
    }
    const videoLength = checks.find((row) => row.CONSTRAINT_NAME === "video_scripts_script_json_length");
    if (!/CHAR_LENGTH\s*\(\s*`?script_json`?\s*\)\s*<=\s*500000/iu.test(String(videoLength?.CHECK_CLAUSE ?? ""))) {
      throw new Error("Migration 0066 must preserve the video script JSON-text length limit");
    }
  }
  if (migration.version === 67) {
    const [columns] = await connection.query(`SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edge_index'
      ORDER BY ORDINAL_POSITION`, [databaseName]);
    if (JSON.stringify(columns.map((row) => row.COLUMN_NAME)) !== JSON.stringify(relationshipEdgeViewColumns)) {
      throw new Error("Migration 0067 did not establish the compact relationship index shape");
    }
    const relationshipType = columns.find((row) => row.COLUMN_NAME === "relationship_type");
    const currentRelationshipTypes = relationshipTypesV68;
    const expectedRelationshipTypes = schemaVersion < 68
      ? [...currentRelationshipTypes.slice(0, 3), "todo-event", "todo-event-owned", ...currentRelationshipTypes.slice(3)]
      : currentRelationshipTypes;
    if (relationshipType?.DATA_TYPE !== "enum"
        || JSON.stringify(enumValues(relationshipType.COLUMN_TYPE))
          !== JSON.stringify(expectedRelationshipTypes)) {
      throw new Error("Migration 0067 did not establish the reviewed relationship type enum");
    }
    const [indexes] = await connection.query(`SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edge_index'
      ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [databaseName]);
    for (const [name, expected] of [
      ["PRIMARY", ["left_id", "relationship_type", "right_id"]],
      ["object_relationship_edge_reverse", ["right_id", "relationship_type", "left_id"]],
    ]) {
      const actual = indexes.filter((row) => row.INDEX_NAME === name).map((row) => row.COLUMN_NAME);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`Migration 0067 did not establish compact relationship index ${name}`);
      }
    }
    const [views] = await connection.query(`SELECT TABLE_NAME, VIEW_DEFINITION, SECURITY_TYPE
      FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('object_relationship_edges', 'object_relationship_edges_source')`, [databaseName]);
    for (const name of ["object_relationship_edges", "object_relationship_edges_source"]) {
      if (!views.some((row) => row.TABLE_NAME === name && row.SECURITY_TYPE === "INVOKER")) {
        throw new Error(`Migration 0067 did not establish invoker-secured view ${name}`);
      }
    }
    const sourceDefinition = String(views.find((row) => row.TABLE_NAME === "object_relationship_edges_source")?.VIEW_DEFINITION ?? "");
    for (const excluded of ["correspondence_participants_join", "correspondence_email_mailboxes_join", "activity_event_files_join"]) {
      if (sourceDefinition.includes(excluded)) throw new Error(`Migration 0067 compact source must exclude ${excluded}`);
    }
    const [triggers] = await connection.query(`SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, EVENT_MANIPULATION
      FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME LIKE 'ore\\_%'`, [databaseName]);
    const expectedSourceTables = schemaVersion < 68
      ? [...objectRelationshipEdgeSourceTables, "calendar_events_todo_join"]
      : objectRelationshipEdgeSourceTables;
    for (const table of expectedSourceTables) {
      for (const [event, suffix] of [["INSERT", "ai"], ["UPDATE", "au"], ["DELETE", "ad"]]) {
        if (!triggers.some((row) => row.TRIGGER_NAME === `ore_${table}_${suffix}`
          && row.EVENT_OBJECT_TABLE === table && row.EVENT_MANIPULATION === event)) {
          throw new Error(`Migration 0067 did not establish compact ${event.toLowerCase()} maintenance for ${table}`);
        }
      }
    }
    for (const table of Object.keys(objectRelationshipEdgeEndpointTables)) {
      if (!triggers.some((row) => row.TRIGGER_NAME === `ore_cleanup_${table}_bd`
        && row.EVENT_OBJECT_TABLE === table && row.EVENT_MANIPULATION === "DELETE")) {
        throw new Error(`Migration 0067 did not establish compact endpoint cleanup for ${table}`);
      }
    }
    const [parity] = await connection.query(`SELECT
        (SELECT COUNT(*) FROM object_relationship_edge_index) AS indexed_count,
        (SELECT COUNT(*) FROM object_relationship_edges_source) AS source_count,
        EXISTS (
          SELECT 1 FROM object_relationship_edges_source source_edge
          LEFT JOIN object_relationship_edge_index indexed_edge
            USING (relationship_type, left_id, right_id)
          WHERE indexed_edge.relationship_type IS NULL LIMIT 1
        ) AS has_mismatch`);
    if (Number(parity[0]?.indexed_count) !== Number(parity[0]?.source_count)
        || Number(parity[0]?.has_mismatch) !== 0) {
      throw new Error("Migration 0067 compact relationship index does not match its canonical source");
    }
  }
  if (migration.version === 65 && schemaVersion < 67) {
    const [objects] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (
        'object_relationship_edge_index', 'object_relationship_edges', 'object_relationship_edges_source'
      )`, [databaseName]);
    const types = new Map(objects.map((row) => [row.TABLE_NAME, row.TABLE_TYPE]));
    if (types.get("object_relationship_edge_index") !== "BASE TABLE"
        || types.get("object_relationship_edges") !== "VIEW"
        || types.get("object_relationship_edges_source") !== "VIEW") {
      throw new Error("Migration 0065 did not establish the indexed relationship projection and both read-only views");
    }
    const [indexes] = await connection.query(`SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edge_index'
      ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [databaseName]);
    const lookup = indexes.filter((row) => row.INDEX_NAME === "object_relationship_edge_lookup")
      .map((row) => row.COLUMN_NAME);
    if (JSON.stringify(lookup) !== JSON.stringify(["from_type", "from_id", "to_type", "to_id"])) {
      throw new Error("Migration 0065 did not establish the directed relationship lookup index");
    }
    const [views] = await connection.query(`SELECT TABLE_NAME, VIEW_DEFINITION, SECURITY_TYPE
      FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('object_relationship_edges', 'object_relationship_edges_source')`, [databaseName]);
    const publicView = views.find((row) => row.TABLE_NAME === "object_relationship_edges");
    const sourceView = views.find((row) => row.TABLE_NAME === "object_relationship_edges_source");
    if (publicView?.SECURITY_TYPE !== "INVOKER"
        || !String(publicView?.VIEW_DEFINITION ?? "").includes("object_relationship_edge_index")
        || sourceView?.SECURITY_TYPE !== "INVOKER") {
      throw new Error("Migration 0065 did not preserve invoker-secured relationship view ownership");
    }
    const [triggers] = await connection.query(`SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, EVENT_MANIPULATION
      FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME LIKE 'ore\\_%'`, [databaseName]);
    for (const table of objectRelationshipEdgeSourceTables) {
      for (const [event, suffix] of [["INSERT", "ai"], ["UPDATE", "au"], ["DELETE", "ad"]]) {
        if (!triggers.some((row) => row.TRIGGER_NAME === `ore_${table}_${suffix}`
          && row.EVENT_OBJECT_TABLE === table && row.EVENT_MANIPULATION === event)) {
          throw new Error(`Migration 0065 did not establish ${event.toLowerCase()} projection maintenance for ${table}`);
        }
      }
    }
    for (const table of Object.keys(objectRelationshipEdgeEndpointTables)) {
      if (!triggers.some((row) => row.TRIGGER_NAME === `ore_cleanup_${table}_bd`
        && row.EVENT_OBJECT_TABLE === table && row.EVENT_MANIPULATION === "DELETE")) {
        throw new Error(`Migration 0065 did not establish projection cleanup for deleted ${table} objects`);
      }
    }
    for (const [name, table, event] of [
      ["ore_payment_invoice_lines_receipts_au", "payment_invoice_lines", "UPDATE"],
      ["ore_jmap_email_mailboxes_au", "jmap_email_mailboxes", "UPDATE"],
      ["ore_jmap_email_mailboxes_bd", "jmap_email_mailboxes", "DELETE"],
    ]) {
      if (!triggers.some((row) => row.TRIGGER_NAME === name
        && row.EVENT_OBJECT_TABLE === table && row.EVENT_MANIPULATION === event)) {
        throw new Error(`Migration 0065 did not establish dependent projection maintenance trigger ${name}`);
      }
    }
    const [parity] = await connection.query(`SELECT
        (SELECT COUNT(*) FROM object_relationship_edge_index) AS indexed_count,
        (SELECT COUNT(*) FROM object_relationship_edges_source) AS source_count,
        EXISTS (
          SELECT 1
          FROM object_relationship_edges_source source_edge
          LEFT JOIN object_relationship_edge_index indexed_edge
            ON indexed_edge.source_table = source_edge.source_table
           AND indexed_edge.source_key_sha256 = UNHEX(SHA2(CAST(source_edge.source_key_json AS CHAR), 256))
           AND indexed_edge.relationship_type = source_edge.relationship_type
           AND indexed_edge.from_type = source_edge.from_type
           AND indexed_edge.to_type = source_edge.to_type
           AND indexed_edge.is_reverse = source_edge.is_reverse
          WHERE indexed_edge.source_table IS NULL
             OR indexed_edge.from_id <> source_edge.from_id
             OR indexed_edge.to_id <> source_edge.to_id
             OR indexed_edge.relationship_family <> source_edge.relationship_family
             OR NOT (indexed_edge.created_at_utc <=> source_edge.created_at_utc)
             OR NOT (indexed_edge.relationship_qualifier <=> source_edge.relationship_qualifier)
             OR NOT (indexed_edge.sort_order <=> source_edge.sort_order)
             OR indexed_edge.attributes_json <> source_edge.attributes_json
          LIMIT 1
        ) AS has_mismatch`);
    if (Number(parity[0]?.indexed_count) !== Number(parity[0]?.source_count)
        || Number(parity[0]?.has_mismatch) !== 0) {
      throw new Error("Migration 0065 indexed relationship projection does not match its canonical source");
    }
  }
  if (migration.version === 64) {
    const [columns] = await connection.query(`SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'content_items'
        AND COLUMN_NAME IN ('content_type', 'content_status')`, [databaseName]);
    const contentStatusExpectation = schemaVersion >= 69
      ? [requiredEnumColumns.content_items.content_status, "draft"]
      : [["draft", "uploaded_unlisted", "published", "unused", "obsolete"], "published"];
    for (const [name, expectedValues, expectedDefault] of [
      ["content_type", libraryContentTypesV64, "video_tutorial"],
      ["content_status", ...contentStatusExpectation],
    ]) {
      const column = columns.find((row) => row.COLUMN_NAME === name);
      if (JSON.stringify(enumValues(column?.COLUMN_TYPE)) !== JSON.stringify(expectedValues)
          || columnDefaultValue(column?.COLUMN_DEFAULT) !== expectedDefault) {
        throw new Error(`Migration 0064 did not establish the expected content_items.${name} vocabulary and default`);
      }
    }
  }
  if (migration.version === 63) {
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('todo_personal', 'open_todo_personal')
        AND COLUMN_NAME = 'planning_prompt_text'`, [databaseName]);
    if (columns.length) throw new Error("Migration 0063 left to-do planning prompts in place");
    const [constraints] = await connection.query(`SELECT CONSTRAINT_NAME
      FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'todo_personal'
        AND CONSTRAINT_NAME = 'todo_personal_prompt'`, [databaseName]);
    if (constraints.length) throw new Error("Migration 0063 left the to-do planning-prompt constraint in place");
    const [views] = await connection.query(`SELECT VIEW_DEFINITION
      FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'open_todo_personal'`, [databaseName]);
    if (views.length !== 1 || String(views[0].VIEW_DEFINITION).includes("planning_prompt_text")) {
      throw new Error("Migration 0063 did not refresh open_todo_personal");
    }
  }
  if (migration.version === 62) {
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'correspondence' AND COLUMN_NAME = 'source_metadata_json')
        OR (TABLE_NAME = 'correspondence_source_aliases'
          AND COLUMN_NAME IN ('medium', 'source_metadata_json'))
      )`, [databaseName]);
    for (const tableName of ["correspondence", "correspondence_source_aliases"]) {
      const column = columns.find((row) => row.TABLE_NAME === tableName
        && row.COLUMN_NAME === "source_metadata_json");
      if (column?.COLUMN_TYPE !== "longtext" || column.IS_NULLABLE !== "YES") {
        throw new Error(`Migration 0062 did not establish nullable ${tableName}.source_metadata_json text storage`);
      }
    }
    const medium = columns.find((row) => row.TABLE_NAME === "correspondence_source_aliases"
      && row.COLUMN_NAME === "medium");
    if (JSON.stringify(enumValues(medium?.COLUMN_TYPE))
        !== JSON.stringify(requiredEnumColumns.correspondence_source_aliases.medium)) {
      throw new Error("Migration 0062 did not establish the complete correspondence source-alias medium vocabulary");
    }
  }
  if (migration.version === 61) {
    const requiredTables = ["jmap_email_sync_work", "jmap_email_sync_work_items"];
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...requiredTables]);
    if (requiredTables.some((name) => !tables.some((row) => row.TABLE_NAME === name && row.TABLE_TYPE === "BASE TABLE"))) {
      throw new Error("Migration 0061 did not establish both resumable JMAP sync work tables");
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...requiredTables]);
    const requiredColumns = [
      ...["source_account_key", "target_email_state", "query_state", "next_position", "total", "synchronized_count", "query_changed", "started_at_utc", "updated_at_utc"]
        .map((name) => `jmap_email_sync_work.${name}`),
      ...["source_account_key", "email_id", "internet_message_id", "in_reply_to_message_id", "observed_at_utc"]
        .map((name) => `jmap_email_sync_work_items.${name}`),
    ];
    const names = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    const missing = requiredColumns.filter((name) => !names.has(name));
    if (missing.length) throw new Error(`Migration 0061 is missing baseline columns: ${missing.join(", ")}`);
    const [keys] = await connection.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, ORDINAL_POSITION
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME = 'jmap_email_sync_work_items'`, [databaseName]);
    const foreignKey = keys.filter((row) => row.CONSTRAINT_NAME === "jmap_email_sync_work_items_owner")
      .toSorted((left, right) => Number(left.ORDINAL_POSITION) - Number(right.ORDINAL_POSITION));
    if (foreignKey.length !== 1 || foreignKey[0].COLUMN_NAME !== "source_account_key"
        || foreignKey[0].REFERENCED_TABLE_NAME !== "jmap_email_sync_work") {
      throw new Error("Migration 0061 did not establish the sync work item-to-owner foreign key");
    }
  }
  if (migration.version === 60) {
    const requiredTables = ["jmap_email_mailboxes", "correspondence_email_mailboxes_join"];
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...requiredTables]);
    if (requiredTables.some((name) => !tables.some((row) => row.TABLE_NAME === name && row.TABLE_TYPE === "BASE TABLE"))) {
      throw new Error("Migration 0060 did not establish both JMAP email mailbox tables");
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND
        ((TABLE_NAME = 'correspondence' AND COLUMN_NAME = 'email_keywords_json')
          OR TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")}))`, [databaseName, ...requiredTables]);
    const requiredColumns = [
      "correspondence.email_keywords_json",
      ...["source_account_key", "mailbox_id", "name", "role", "parent_mailbox_id", "sort_order", "is_subscribed", "updated_at_utc"]
        .map((name) => `jmap_email_mailboxes.${name}`),
      ...["correspondence_id", "source_account_key", "mailbox_id", "created_at_utc"]
        .map((name) => `correspondence_email_mailboxes_join.${name}`),
    ];
    const columnNames = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    const missingColumns = requiredColumns.filter((name) => !columnNames.has(name));
    if (missingColumns.length) throw new Error(`Migration 0060 is missing mailbox columns: ${missingColumns.join(", ")}`);
    const keywordColumn = columns.find((row) => row.TABLE_NAME === "correspondence" && row.COLUMN_NAME === "email_keywords_json");
    if (keywordColumn?.COLUMN_TYPE !== "longtext" || keywordColumn.IS_NULLABLE !== "YES") {
      throw new Error("Migration 0060 did not establish nullable correspondence.email_keywords_json text storage");
    }
    const [keys] = await connection.query(`SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME,
        REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, ORDINAL_POSITION
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME = 'correspondence_email_mailboxes_join'`, [databaseName]);
    for (const [constraint, columnsExpected, target] of [
      ["PRIMARY", ["correspondence_id", "source_account_key", "mailbox_id"], null],
      ["correspondence_email_mailboxes_message", ["correspondence_id"], "correspondence"],
      ["correspondence_email_mailboxes_mailbox_fk", ["source_account_key", "mailbox_id"], "jmap_email_mailboxes"],
    ]) {
      const matches = keys.filter((row) => row.CONSTRAINT_NAME === constraint)
        .toSorted((left, right) => Number(left.ORDINAL_POSITION) - Number(right.ORDINAL_POSITION));
      if (JSON.stringify(matches.map((row) => row.COLUMN_NAME)) !== JSON.stringify(columnsExpected)
          || (target && matches.some((row) => row.REFERENCED_TABLE_NAME !== target))) {
        throw new Error(`Migration 0060 did not establish mailbox key ${constraint}`);
      }
    }
    const definitionView = relationshipDefinitionView(schemaVersion);
    const [views] = await connection.query(`SELECT VIEW_DEFINITION, SECURITY_TYPE FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = '${definitionView}'`, [databaseName]);
    const includesMailboxMembership = String(views[0]?.VIEW_DEFINITION ?? "")
      .includes("correspondence_email_mailboxes_join");
    if (views.length !== 1 || views[0].SECURITY_TYPE !== "INVOKER"
        || (schemaVersion < 67 && !includesMailboxMembership)
        || (schemaVersion >= 67 && includesMailboxMembership)) {
      throw new Error(schemaVersion >= 67
        ? `Migration 0067 must keep mailbox membership out of ${definitionView}`
        : `Migration 0060 did not expose mailbox membership through ${definitionView}`);
    }
  }
  if (migration.version === 59) {
    const [retiredTables] = await connection.query(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'catch_up_questions'`, [databaseName]);
    if (retiredTables.length) throw new Error("Migration 0059 left catch_up_questions in place");
    const [retiredColumns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME IN ('calendar_events', 'calendar_routines')
        AND COLUMN_NAME = 'planning_prompt_text'`, [databaseName]);
    if (retiredColumns.length) throw new Error("Migration 0059 left calendar planning prompts in place");
    const definitionView = relationshipDefinitionView(schemaVersion);
    const [views] = await connection.query(`SELECT VIEW_DEFINITION FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = '${definitionView}'`, [databaseName]);
    if (views.length !== 1 || /catch_up_questions|catch_up\.question/u.test(views[0].VIEW_DEFINITION)) {
      throw new Error("Migration 0059 did not retire Check-in object-network edges");
    }
  }
  if (migration.version === 58) {
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'contact_source_aliases'`,
    [databaseName]);
    if (tables.length !== 1 || tables[0].TABLE_TYPE !== "BASE TABLE") {
      throw new Error("Migration 0058 did not establish contact_source_aliases");
    }
    const [columns] = await connection.query(`SELECT COLUMN_NAME, IS_NULLABLE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'contact_source_aliases'`, [databaseName]);
    const requiredColumns = [
      "contact_source_alias_id", "contact_id", "source", "external_id",
      "observed_display_name", "observed_given_name", "observed_family_name",
      "observed_organization_name", "provider_updated_at_utc", "source_event_id",
      "first_observed_at_utc", "last_observed_at_utc",
    ];
    const columnNames = new Set(columns.map((row) => row.COLUMN_NAME));
    const missingColumns = requiredColumns.filter((name) => !columnNames.has(name));
    if (missingColumns.length > 0) {
      throw new Error(`Migration 0058 is missing contact source alias columns: ${missingColumns.join(", ")}`);
    }
    if (columns.find((row) => row.COLUMN_NAME === "provider_updated_at_utc")?.IS_NULLABLE !== "YES") {
      throw new Error("Migration 0058 must allow legacy contact observations without a provider update instant");
    }
    const [indexes] = await connection.query(`SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'contact_source_aliases'
        AND INDEX_NAME IN ('contact_source_alias_identity', 'contact_source_alias_canonical')
      ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [databaseName]);
    const indexColumns = (name) => indexes
      .filter((row) => row.INDEX_NAME === name)
      .map((row) => row.COLUMN_NAME);
    const identity = indexes.filter((row) => row.INDEX_NAME === "contact_source_alias_identity");
    if (identity.some((row) => Number(row.NON_UNIQUE) !== 0)
      || JSON.stringify(indexColumns("contact_source_alias_identity"))
        !== JSON.stringify(["source", "external_id"])) {
      throw new Error("Migration 0058 is missing the unique contact source alias identity");
    }
    if (JSON.stringify(indexColumns("contact_source_alias_canonical"))
      !== JSON.stringify(["contact_id", "provider_updated_at_utc", "contact_source_alias_id"])) {
      throw new Error("Migration 0058 is missing the canonical contact source alias index");
    }
    const [keys] = await connection.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME,
        REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'contact_source_aliases'
        AND REFERENCED_TABLE_NAME IS NOT NULL`, [databaseName]);
    for (const [name, column, table, target] of [
      ["contact_source_alias_contact", "contact_id", "contacts", "contact_id"],
      ["contact_source_alias_event_fk", "source_event_id", "activity_events", "event_id"],
    ]) {
      if (!keys.some((row) => row.CONSTRAINT_NAME === name && row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === table && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0058 is missing foreign key ${name}`);
      }
    }
  }
  if (migration.version === 57) {
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'correspondence_source_aliases'`,
    [databaseName]);
    if (tables.length !== 1 || tables[0].TABLE_TYPE !== "BASE TABLE") {
      throw new Error("Migration 0057 did not establish correspondence_source_aliases");
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'correspondence' AND COLUMN_NAME = 'dedupe_fingerprint')
        OR TABLE_NAME = 'correspondence_source_aliases'
      )`, [databaseName]);
    const fingerprint = columns.find((row) => (
      row.TABLE_NAME === "correspondence" && row.COLUMN_NAME === "dedupe_fingerprint"
    ));
    if (!fingerprint || fingerprint.COLUMN_TYPE !== "char(64)" || fingerprint.IS_NULLABLE !== "YES") {
      throw new Error("Migration 0057 did not establish nullable correspondence.dedupe_fingerprint");
    }
    const requiredAliasColumns = [
      "correspondence_source_alias_id", "correspondence_id", "medium",
      "source_account_key", "thread_key", "external_id", "provider_status",
      "source_event_id", "first_observed_at_utc", "last_observed_at_utc",
    ];
    const aliasColumns = new Set(columns
      .filter((row) => row.TABLE_NAME === "correspondence_source_aliases")
      .map((row) => row.COLUMN_NAME));
    const missingColumns = requiredAliasColumns.filter((name) => !aliasColumns.has(name));
    if (missingColumns.length > 0) {
      throw new Error(`Migration 0057 is missing correspondence source alias columns: ${missingColumns.join(", ")}`);
    }
    const [indexes] = await connection.query(`SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME,
        SEQ_IN_INDEX, NON_UNIQUE
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'correspondence' AND INDEX_NAME = 'correspondence_dedupe')
        OR (TABLE_NAME = 'correspondence_source_aliases'
          AND INDEX_NAME IN ('correspondence_source_alias_identity',
            'correspondence_source_alias_canonical'))
      ) ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, [databaseName]);
    const indexColumns = (table, name) => indexes
      .filter((row) => row.TABLE_NAME === table && row.INDEX_NAME === name)
      .map((row) => row.COLUMN_NAME);
    if (JSON.stringify(indexColumns("correspondence", "correspondence_dedupe"))
      !== JSON.stringify(["medium", "dedupe_fingerprint"])) {
      throw new Error("Migration 0057 is missing correspondence_dedupe");
    }
    const identityIndex = indexes.filter((row) => (
      row.TABLE_NAME === "correspondence_source_aliases"
      && row.INDEX_NAME === "correspondence_source_alias_identity"
    ));
    if (identityIndex.some((row) => Number(row.NON_UNIQUE) !== 0)
      || JSON.stringify(identityIndex.map((row) => row.COLUMN_NAME))
        !== JSON.stringify(["medium", "source_account_key", "external_id"])) {
      throw new Error("Migration 0057 is missing the unique correspondence source alias identity");
    }
    if (JSON.stringify(indexColumns("correspondence_source_aliases", "correspondence_source_alias_canonical"))
      !== JSON.stringify(["correspondence_id", "correspondence_source_alias_id"])) {
      throw new Error("Migration 0057 is missing the canonical correspondence alias index");
    }
    const [keys] = await connection.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME,
        REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'correspondence_source_aliases'
        AND REFERENCED_TABLE_NAME IS NOT NULL`, [databaseName]);
    for (const [name, column, table, target] of [
      ["correspondence_source_alias_correspondence", "correspondence_id", "correspondence", "correspondence_id"],
      ["correspondence_source_alias_event_fk", "source_event_id", "activity_events", "event_id"],
    ]) {
      if (!keys.some((row) => row.CONSTRAINT_NAME === name && row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === table && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0057 is missing foreign key ${name}`);
      }
    }
  }
  if (migration.version === 56) {
    const [columns] = await connection.query(`SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'content_groups' AND COLUMN_NAME = 'uses_sequence'`,
    [databaseName]);
    if (columns.length !== 1 || columns[0].IS_NULLABLE !== "NO" || Number(columns[0].COLUMN_DEFAULT) !== 0) {
      throw new Error("Migration 0056 did not establish content_groups.uses_sequence");
    }
    const [constraints] = await connection.query(`SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE
      FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'content_groups'
        AND CONSTRAINT_NAME = 'content_groups_sequence'`, [databaseName]);
    if (constraints.length !== 1 || constraints[0].CONSTRAINT_TYPE !== "CHECK") {
      throw new Error("Migration 0056 did not establish check content_groups_sequence");
    }
    const [nullRows] = await connection.query(
      "SELECT COUNT(*) AS null_count FROM content_groups WHERE uses_sequence IS NULL",
    );
    if (Number(nullRows[0]?.null_count) !== 0) {
      throw new Error("Migration 0056 left content groups without an explicit sequence setting");
    }
  }
  if (migration.version === 55) {
    const requiredTables = [
      "physical_item_groups", "physical_items", "physical_items_todo_join",
      "physical_items_content_join", "physical_items_files_join", "physical_items_contacts_join",
    ];
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...requiredTables]);
    const tableTypes = new Map(tables.map((row) => [row.TABLE_NAME, row.TABLE_TYPE]));
    for (const name of requiredTables) {
      if (tableTypes.get(name) !== "BASE TABLE") throw new Error(`Migration 0055 is missing ${name}`);
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...requiredTables]);
    const names = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    for (const name of [
      "physical_item_groups.physical_item_group_id", "physical_item_groups.name",
      "physical_items.physical_item_id", "physical_items.physical_item_group_id",
      "physical_items.name", "physical_items.quantity", "physical_items.item_condition",
      "physical_items.status", "physical_items.version",
      "physical_items_todo_join.personal_task_id", "physical_items_content_join.content_id",
      "physical_items_files_join.file_id", "physical_items_contacts_join.contact_id",
    ]) if (!names.has(name)) throw new Error(`Migration 0055 is missing ${name}`);
    for (const [field, values] of Object.entries(requiredEnumColumns.physical_items)) {
      const column = columns.find((row) => row.TABLE_NAME === "physical_items" && row.COLUMN_NAME === field);
      if (column?.DATA_TYPE !== "enum"
          || JSON.stringify(enumValues(column.COLUMN_TYPE)) !== JSON.stringify(values)) {
        throw new Error(`Migration 0055 did not establish physical_items.${field}`);
      }
    }
    const [keys] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`, [databaseName, ...requiredTables]);
    for (const [child, column, parent, target] of [
      ["physical_items", "physical_item_group_id", "physical_item_groups", "physical_item_group_id"],
      ["physical_items", "source_event_id", "activity_events", "event_id"],
      ["physical_items_todo_join", "physical_item_id", "physical_items", "physical_item_id"],
      ["physical_items_todo_join", "personal_task_id", "todo_personal", "personal_task_id"],
      ["physical_items_content_join", "physical_item_id", "physical_items", "physical_item_id"],
      ["physical_items_content_join", "content_id", "content_items", "content_id"],
      ["physical_items_files_join", "physical_item_id", "physical_items", "physical_item_id"],
      ["physical_items_files_join", "file_id", "files", "file_id"],
      ["physical_items_contacts_join", "physical_item_id", "physical_items", "physical_item_id"],
      ["physical_items_contacts_join", "contact_id", "contacts", "contact_id"],
    ]) {
      if (!keys.some((row) => row.TABLE_NAME === child && row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === parent && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0055 is missing ${child}.${column} to ${parent} relationship`);
      }
    }
  }
  if ((migration.version === 54 || migration.version === 55) && schemaVersion < 67) {
    const label = String(migration.version).padStart(4, "0");
    const [objects] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edges'`, [databaseName]);
    if (objects.length !== 1 || objects[0].TABLE_TYPE !== "VIEW") {
      throw new Error(`Migration ${label} must establish the object_relationship_edges view`);
    }
    const [columns] = await connection.query(`SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'object_relationship_edges'
      ORDER BY ORDINAL_POSITION`, [databaseName]);
    if (JSON.stringify(columns.map((row) => row.COLUMN_NAME)) !== JSON.stringify(legacyRelationshipEdgeViewColumns)) {
      throw new Error(`Migration ${label} established an invalid object_relationship_edges column contract`);
    }
    const definitionView = relationshipDefinitionView(schemaVersion);
    const [views] = await connection.query(`SELECT VIEW_DEFINITION, SECURITY_TYPE
      FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = '${definitionView}'`, [databaseName]);
    if (views.length !== 1 || views[0].SECURITY_TYPE !== "INVOKER") {
      throw new Error(`Migration ${label} relationship definition view must use invoker security`);
    }
    const definition = String(views[0]?.VIEW_DEFINITION ?? "").replaceAll("`", "").toLowerCase();
    const expectedSources = migration.version === 54 ? relationshipJoinTablesV54 : relationshipJoinTablesV55;
    const missingSources = expectedSources.filter((tableName) => !definition.includes(tableName));
    if (missingSources.length > 0) {
      throw new Error(`Migration ${label} relationship view is missing join sources: ${missingSources.join(", ")}`);
    }
  }
  if (migration.version === 53) {
    const names = Object.entries(relationshipTableRenames).flat();
    const [rows] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${names.map(() => "?").join(", ")})`, [databaseName, ...names]);
    const tables = new Map(rows.map((row) => [row.TABLE_NAME, row.TABLE_TYPE]));
    for (const [previous, current] of Object.entries(relationshipTableRenames)) {
      if (tables.has(previous) || tables.get(current) !== "BASE TABLE") {
        throw new Error(`Migration 0053 must rename ${previous} to ${current}`);
      }
    }
  }
  if (migration.version === 52) {
    const legacyTableName = "payment_invoice_line_receipts";
    const currentTableName = relationshipTableRenames[legacyTableName];
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?, ?)`, [databaseName, legacyTableName, currentTableName]);
    const tableName = [currentTableName, legacyTableName]
      .find((candidate) => tables.some((row) => row.TABLE_NAME === candidate && row.TABLE_TYPE === "BASE TABLE"));
    if (!tableName) {
      throw new Error(`Migration 0052 is missing ${legacyTableName} (currently ${currentTableName})`);
    }
    const [columns] = await connection.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`, [databaseName, tableName]);
    const names = new Set(columns.map((row) => row.COLUMN_NAME));
    for (const name of ["payment_invoice_line_id", "file_id", "display_name_snapshot", "mime_type_snapshot", "sha256_snapshot"]) {
      if (!names.has(name)) throw new Error(`Migration 0052 is missing ${tableName}.${name}`);
    }
    const [keys] = await connection.query(`SELECT COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME = ?`, [databaseName, tableName]);
    for (const [column, parent, target] of [
      ["payment_invoice_line_id", "payment_invoice_lines", "payment_invoice_line_id"],
      ["file_id", "files", "file_id"],
    ]) {
      if (!keys.some((row) => row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === parent && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0052 is missing ${tableName}.${column} to ${parent} relationship`);
      }
    }
  }
  if (migration.version === 51) {
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, IS_NULLABLE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'payment_invoices' AND COLUMN_NAME IN ('payer_contact_id','due_on','payer_name_snapshot','payer_email_snapshot','amount_minor'))
        OR (TABLE_NAME = 'payment_invoice_lines' AND COLUMN_NAME = 'amount_minor_snapshot'))`, [databaseName]);
    const byName = new Map(columns.map((row) => [`${row.TABLE_NAME}.${row.COLUMN_NAME}`, row]));
    for (const name of ["payer_contact_id", "due_on", "payer_name_snapshot", "payer_email_snapshot"]) {
      if (byName.get(`payment_invoices.${name}`)?.IS_NULLABLE !== "YES") {
        throw new Error(`Migration 0051 must allow payment_invoices.${name} to be null`);
      }
    }
    for (const name of ["payment_invoices.amount_minor", "payment_invoice_lines.amount_minor_snapshot"]) {
      const column = byName.get(name);
      if (column?.IS_NULLABLE !== "NO" || Number(column.COLUMN_DEFAULT) !== 0) {
        throw new Error(`Migration 0051 must default ${name} to zero`);
      }
    }
    const [constraints] = await connection.query(`SELECT CONSTRAINT_NAME, CHECK_CLAUSE
      FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_NAME IN ('payment_invoices_amount','payment_invoice_lines_amount')`, [databaseName]);
    const checks = new Map(constraints.map((row) => [row.CONSTRAINT_NAME, String(row.CHECK_CLAUSE).replaceAll("`", "")]));
    if (!/>=\s*0/u.test(checks.get("payment_invoices_amount") ?? "")) {
      throw new Error("Migration 0051 must allow zero payment_invoices.amount_minor");
    }
    if (!/>=\s*0/u.test(checks.get("payment_invoice_lines_amount") ?? "")) {
      throw new Error("Migration 0051 must allow zero payment_invoice_lines.amount_minor_snapshot");
    }
  }
  if (migration.version === 50) {
    const [columns] = await connection.query(`SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_groups'
        AND COLUMN_NAME = 'daily_paper_pinned'`, [databaseName]);
    const column = columns[0];
    if (column?.DATA_TYPE !== "tinyint" || column.IS_NULLABLE !== "NO"
      || Number(column.COLUMN_DEFAULT) !== 0) {
      throw new Error("Migration 0050 is missing the required default-false todo_groups.daily_paper_pinned column");
    }
    const [constraints] = await connection.query(`SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE
      FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'todo_groups'
        AND CONSTRAINT_NAME = 'todo_groups_daily_paper_pinned'`, [databaseName]);
    if (constraints[0]?.CONSTRAINT_TYPE !== "CHECK") {
      throw new Error("Migration 0050 is missing todo_groups_daily_paper_pinned");
    }
  }
  if (migration.version === 49) {
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_content_join'`, [databaseName]);
    if (tables[0]?.TABLE_TYPE !== "BASE TABLE") {
      throw new Error("Migration 0049 is missing todo_content_join");
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_content_join'
        AND COLUMN_NAME IN ('personal_task_id','content_id','created_at_utc')`, [databaseName]);
    const names = new Set(columns.map((row) => row.COLUMN_NAME));
    for (const name of ["personal_task_id", "content_id", "created_at_utc"]) {
      if (!names.has(name)) throw new Error(`Migration 0049 is missing todo_content_join.${name}`);
    }
    const [keys] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME = 'todo_content_join'`, [databaseName]);
    for (const [column, parent, target] of [
      ["personal_task_id", "todo_personal", "personal_task_id"],
      ["content_id", "content_items", "content_id"],
    ]) {
      if (!keys.some((row) => row.TABLE_NAME === "todo_content_join" && row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === parent && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0049 is missing todo_content_join.${column} to ${parent} relationship`);
      }
    }
  }
  if (migration.version === 48) {
    const retiredTables = ["interaction_guide_steps", "interaction_guides"];
    const [tables] = await connection.query(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${retiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...retiredTables]);
    if (tables.length > 0) {
      throw new Error(`Migration 0048 retained obsolete table ${tables.map((row) => row.TABLE_NAME).join(", ")}`);
    }
    const [columns] = await connection.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_personal' AND COLUMN_NAME = 'interaction_guide_id'`,
    [databaseName]);
    if (columns.length > 0) {
      throw new Error("Migration 0048 retained todo_personal.interaction_guide_id");
    }
    const [constraints] = await connection.query(`SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'todo_personal' AND CONSTRAINT_NAME = 'todo_personal_guide'`,
    [databaseName]);
    if (constraints.length > 0) {
      throw new Error("Migration 0048 retained todo_personal_guide");
    }
  }
  if (migration.version === 47) {
    const requiredTables = ["payment_provider_accounts", "payment_invoices", "payment_invoice_lines"];
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${requiredTables.map(() => "?").join(", ")})`,
    [databaseName, ...requiredTables]);
    const tableTypes = new Map(tables.map((row) => [row.TABLE_NAME, row.TABLE_TYPE]));
    for (const name of requiredTables) {
      if (tableTypes.get(name) !== "BASE TABLE") throw new Error(`Migration 0047 is missing ${name}`);
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND ((TABLE_NAME = 'todo_personal' AND COLUMN_NAME IN ('billable_amount_minor','billable_currency'))
        OR TABLE_NAME IN ('payment_provider_accounts','payment_invoices','payment_invoice_lines'))`, [databaseName]);
    const names = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    for (const name of [
      "todo_personal.billable_amount_minor", "todo_personal.billable_currency",
      "payment_invoices.payment_invoice_id", "payment_invoice_lines.payment_invoice_id",
      "payment_invoice_lines.line_source", "payment_invoice_lines.personal_task_id",
    ]) if (!names.has(name)) throw new Error(`Migration 0047 is missing ${name}`);
    const [keys] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME IN ('payment_invoices','payment_invoice_lines')`, [databaseName]);
    for (const [child, column, parent, target] of [
      ["payment_invoices", "payer_contact_id", "contacts", "contact_id"],
      ["payment_invoice_lines", "payment_invoice_id", "payment_invoices", "payment_invoice_id"],
      ["payment_invoice_lines", "personal_task_id", "todo_personal", "personal_task_id"],
    ]) {
      if (!keys.some((row) => row.TABLE_NAME === child && row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === parent && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0047 is missing ${child} to ${parent} relationship`);
      }
    }
  }
  if (migration.version === 46) {
    const pairs = [
      ["journal_groups", "journal1_groups", "journal_group_id"],
      ["trackers", "journal2_trackers", "tracker_id"],
      ["journal_entries", "journal3_entries", "journal_entry_id"],
    ];
    const [tables] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${pairs.flatMap(([oldName, newName]) => [oldName, newName]).map(() => "?").join(", ")})`,
    [databaseName, ...pairs.flatMap(([oldName, newName]) => [oldName, newName])]);
    const byName = new Map(tables.map((row) => [row.TABLE_NAME, row.TABLE_TYPE]));
    for (const [oldName, newName] of pairs) {
      if (byName.has(oldName) || byName.get(newName) !== "BASE TABLE") {
        throw new Error(`Migration 0046 must rename ${oldName} to ${newName}`);
      }
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('journal1_groups', 'journal2_trackers', 'journal3_entries')`,
    [databaseName]);
    const names = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    for (const [, tableName, key] of pairs) {
      if (!names.has(`${tableName}.${key}`)) throw new Error(`Migration 0046 is missing ${tableName}.${key}`);
    }
    const [keys] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ?
        AND TABLE_NAME IN ('journal2_trackers', 'journal3_entries')`, [databaseName]);
    for (const [child, column, parent, target] of [
      ["journal2_trackers", "journal_group_id", "journal1_groups", "journal_group_id"],
      ["journal3_entries", "tracker_id", "journal2_trackers", "tracker_id"],
    ]) {
      if (!keys.some((row) => row.TABLE_NAME === child && row.COLUMN_NAME === column
        && row.REFERENCED_TABLE_NAME === parent && row.REFERENCED_COLUMN_NAME === target)) {
        throw new Error(`Migration 0046 is missing ${child} to ${parent} relationship`);
      }
    }
    const [triggers] = await connection.query(`SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_STATEMENT
      FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?
        AND EVENT_OBJECT_TABLE IN ('journal2_trackers', 'journal3_entries')`, [databaseName]);
    for (const [name, table, referenced] of [
      ["journal_entries_require_tracker_unit_before_insert", "journal3_entries", "journal2_trackers"],
      ["journal_entries_require_tracker_unit_before_update", "journal3_entries", "journal2_trackers"],
      ["trackers_preserve_numeric_unit_before_update", "journal2_trackers", "journal3_entries"],
    ]) {
      if (!triggers.some((row) => row.TRIGGER_NAME === name && row.EVENT_OBJECT_TABLE === table
        && new RegExp(`\\b${referenced}\\b`, "u").test(String(row.ACTION_STATEMENT)))) {
        throw new Error(`Migration 0046 is missing renamed-table trigger ${name}`);
      }
    }
  }
  if (migration.version === 44) {
    const names = Object.entries(joinTableRenames).flat();
    const [rows] = await connection.query(`SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${names.map(() => "?").join(", ")})`, [databaseName, ...names]);
    const tables = new Map(rows.map(row => [row.TABLE_NAME, row.TABLE_TYPE]));
    for (const [previous, current] of Object.entries(joinTableRenames)) {
      if (tables.has(previous) || tables.get(current) !== "BASE TABLE") {
        throw new Error(`Migration 0044 must rename ${previous} to ${current}`);
      }
    }
  }
  if (migration.version === 43 || migration.version === 45) {
    const [temporalColumns] = await connection.query(`SELECT column_definition.TABLE_NAME, column_definition.COLUMN_NAME,
             column_definition.DATA_TYPE, column_definition.DATETIME_PRECISION
      FROM information_schema.COLUMNS AS column_definition
      JOIN information_schema.TABLES AS object_definition
        ON object_definition.TABLE_SCHEMA = column_definition.TABLE_SCHEMA
       AND object_definition.TABLE_NAME = column_definition.TABLE_NAME
       AND object_definition.TABLE_TYPE = 'BASE TABLE'
      WHERE column_definition.TABLE_SCHEMA = ? AND (
        column_definition.COLUMN_NAME REGEXP '_at_utc$'
        OR column_definition.COLUMN_NAME IN ('ask_after', 'resolved_at', 'routine_occurrence_key')
      )`, [databaseName]);
    const nonNative = temporalColumns.filter((row) => row.DATA_TYPE !== "datetime"
      || Number(row.DATETIME_PRECISION) !== 3);
    const minimumCount = migration.version === 43 ? 72 : 73;
    if (nonNative.length > 0 || temporalColumns.length < minimumCount) {
      const detail = nonNative.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}:${row.DATA_TYPE}`).join(", ");
      throw new Error(`Migration ${String(migration.version).padStart(4, "0")} did not establish at least ${minimumCount} DATETIME(3) instant columns; found ${temporalColumns.length}${detail ? `; non-native: ${detail}` : ""}`);
    }
  }
  if (migration.version === 45) {
    const [correspondenceColumns] = await connection.query(`SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'correspondence'`, [databaseName]);
    const byName = new Map(correspondenceColumns.map((row) => [row.COLUMN_NAME, row]));
    const historicalCorrespondenceEnums = {
      ...requiredEnumColumns.correspondence,
      medium: requiredEnumColumns.correspondence.medium.filter((value) => value !== "timev3"),
    };
    for (const [field, values] of Object.entries(historicalCorrespondenceEnums)) {
      if (byName.get(field)?.DATA_TYPE !== "enum"
          || JSON.stringify(enumValues(byName.get(field)?.COLUMN_TYPE)) !== JSON.stringify(values)) {
        throw new Error(`Migration 0045 did not establish correspondence.${field}`);
      }
    }
    for (const field of ["source_account_key", "internet_message_id", "body", "provider_status", "occurred_at_utc", "call_duration_seconds"]) {
      if (!byName.has(field)) throw new Error(`Migration 0045 is missing correspondence.${field}`);
    }
    if (byName.get("body")?.DATA_TYPE !== "longtext") {
      throw new Error("Migration 0045 did not establish correspondence.body as LONGTEXT");
    }
    for (const retired of ["account_key", "status", "body_text", "body_html", "body_format"]) {
      if (byName.has(retired)) throw new Error(`Migration 0045 retained correspondence.${retired}`);
    }
    const [syncColumns] = await connection.query(`SELECT COLUMN_NAME, DATA_TYPE, DATETIME_PRECISION
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'jmap_email_sync_state'`, [databaseName]);
    const syncByName = new Map(syncColumns.map((row) => [row.COLUMN_NAME, row]));
    if (syncColumns.length !== 3
        || syncByName.get("source_account_key")?.DATA_TYPE !== "varchar"
        || syncByName.get("email_state")?.DATA_TYPE !== "text"
        || syncByName.get("synchronized_at_utc")?.DATA_TYPE !== "datetime"
        || Number(syncByName.get("synchronized_at_utc")?.DATETIME_PRECISION) !== 3) {
      throw new Error("Migration 0045 did not establish JMAP Email synchronization state");
    }
    const [checks] = await connection.query(`SELECT CONSTRAINT_NAME
      FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'correspondence' AND CONSTRAINT_TYPE = 'CHECK'`, [databaseName]);
    if (!checks.some((row) => row.CONSTRAINT_NAME === "correspondence_call_state")) {
      throw new Error("Migration 0045 is missing correspondence_call_state");
    }
  }
  if (migration.version === 42) {
    const [columns] = await connection.query(`SELECT COLUMN_TYPE
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'todo_personal' AND COLUMN_NAME = 'status'`, [databaseName]);
    if (JSON.stringify(enumValues(columns[0]?.COLUMN_TYPE))
        !== JSON.stringify(requiredEnumColumns.todo_personal.status)) {
      throw new Error("Migration 0042 did not retire the unplanned to-do status enum value");
    }
    const [tasks] = await connection.query(
      "SELECT COUNT(*) AS task_count FROM todo_personal WHERE CAST(status AS CHAR) = 'unplanned'",
    );
    if (Number(tasks[0]?.task_count) !== 0) {
      throw new Error("Migration 0042 left unplanned personal to-dos");
    }
    const [views] = await connection.query(`SELECT VIEW_DEFINITION
      FROM information_schema.VIEWS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'open_todo_personal'`, [databaseName]);
    const definition = String(views[0]?.VIEW_DEFINITION ?? "").toLowerCase();
    if (!definition.includes("'todo'") || !definition.includes("'ai_suggested'")
        || definition.includes("'unplanned'")) {
      throw new Error("Migration 0042 did not update open_todo_personal");
    }
  }
  if (migration.version === 41 && schemaVersion < 59) {
    const [checks] = await connection.query(`SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE
      FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'catch_up_questions'
        AND CONSTRAINT_NAME = 'catch_up_one_source'`, [databaseName]);
    if (!checks.some(row => row.CONSTRAINT_NAME === "catch_up_one_source" && row.CONSTRAINT_TYPE === "CHECK")) {
      throw new Error("Migration 0041 did not restore check catch_up_one_source");
    }
  }
  if (migration.version === 40 && schemaVersion < 68) {
    const [tables] = await connection.query(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('calendar_routines', 'calendar_events_todo_join', 'todo_routines')`, [databaseName]);
    const names = new Set(tables.map(row => row.TABLE_NAME));
    if (!names.has("calendar_routines") || !names.has("calendar_events_todo_join") || names.has("todo_routines")) {
      throw new Error("Migration 0040 must retain calendar routines and event/task joins and remove todo_routines");
    }
    const [columns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('todo_personal', 'calendar_events', 'catch_up_questions')`, [databaseName]);
    const present = new Set(columns.map(row => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    for (const field of ["todo_routine_id", "scheduled_at_utc", "due_at_utc", "is_all_day", "duration_minutes"]) {
      if (present.has(`todo_personal.${field}`)) throw new Error(`Migration 0040 left temporal to-do column ${field}`);
    }
    for (const field of ["migration_personal_task_id", "migration_relationship_kind"]) {
      if (present.has(`calendar_events.${field}`)) throw new Error(`Migration 0040 left temporary calendar column ${field}`);
    }
    if (present.has("catch_up_questions.personal_task_id")) {
      throw new Error("Migration 0040 left task-derived catch-up storage");
    }
  }
  if (migration.version === 39 && schemaVersion < 68) {
    const [tables] = await connection.query(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('calendar_routines', 'calendar_events_todo_join')`, [databaseName]);
    if (new Set(tables.map(row => row.TABLE_NAME)).size !== 2) {
      throw new Error("Migration 0039 did not create calendar routines and event/task joins");
    }
    const [legacyColumns] = await connection.query(`SELECT TABLE_NAME, COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND (
        (TABLE_NAME = 'todo_personal' AND COLUMN_NAME IN ('scheduled_at_utc', 'due_at_utc'))
        OR (TABLE_NAME = 'calendar_events' AND COLUMN_NAME IN ('migration_personal_task_id', 'migration_relationship_kind'))
      )`, [databaseName]);
    const legacyNames = new Set(legacyColumns.map(row => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    const backfillColumns = [
      "todo_personal.scheduled_at_utc", "todo_personal.due_at_utc",
      "calendar_events.migration_personal_task_id", "calendar_events.migration_relationship_kind",
    ];
    if (legacyNames.size === 0) return;
    if (!backfillColumns.every((name) => legacyNames.has(name))) {
      throw new Error("Migration 0039 has an incomplete intermediate backfill shape");
    }
    const [missing] = await connection.query(`SELECT
      SUM(task.scheduled_at_utc IS NOT NULL AND work_link.calendar_event_id IS NULL) AS missing_work,
      SUM(task.due_at_utc IS NOT NULL AND deadline_link.calendar_event_id IS NULL) AS missing_deadline
      FROM todo_personal AS task
      LEFT JOIN calendar_events AS work_event
        ON work_event.migration_personal_task_id = task.personal_task_id
       AND work_event.migration_relationship_kind = 'work'
      LEFT JOIN calendar_events_todo_join AS work_link
        ON work_link.calendar_event_id = work_event.calendar_event_id
       AND work_link.personal_task_id = task.personal_task_id
       AND work_link.relationship_kind = 'work'
      LEFT JOIN calendar_events AS deadline_event
        ON deadline_event.migration_personal_task_id = task.personal_task_id
       AND deadline_event.migration_relationship_kind = 'deadline'
      LEFT JOIN calendar_events_todo_join AS deadline_link
        ON deadline_link.calendar_event_id = deadline_event.calendar_event_id
       AND deadline_link.personal_task_id = task.personal_task_id
       AND deadline_link.relationship_kind = 'deadline'`);
    if (Number(missing[0]?.missing_work || 0) !== 0 || Number(missing[0]?.missing_deadline || 0) !== 0) {
      throw new Error("Migration 0039 did not preserve every scheduled time and deadline as a linked calendar event");
    }
  }
  if (migration.version === 38) {
    const [rows] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'agent_turn_attempts'`,
      [databaseName],
    );
    if (rows.length > 0) throw new Error("Migration 0038 left the legacy agent_turn_attempts table in place");
  }
  if (migration.version === 37) {
    for (const [table, field, parent, role] of [
      ["todo_correspondence_join", "personal_task_id", "todo_personal", "task"],
      ["calendar_events_correspondence_join", "calendar_event_id", "calendar_events", "event"],
    ]) {
      const fail = (detail) => { throw new Error(`Migration 0037: ${table} ${detail}`); };
      const [columns] = await connection.query(`SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`, [databaseName, table]);
      for (const id of [field, "correspondence_id"]) {
        if (!columns.some(row => row.COLUMN_NAME === id && /^bigint(?:\(20\))? unsigned$/u.test(row.COLUMN_TYPE)
          && row.IS_NULLABLE === "NO")) fail(`is missing required unsigned ID ${id}`);
      }
      if (!columns.some(row => row.COLUMN_NAME === "created_at_utc" && ["varchar(32)", "datetime(3)"].includes(row.COLUMN_TYPE)
        && row.IS_NULLABLE === "NO" && row.COLUMN_DEFAULT != null)) fail("is missing its creation timestamp default");
      const [indexes] = await connection.query(`SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [databaseName, table]);
      const primary = indexes.filter(row => row.INDEX_NAME === "PRIMARY" && Number(row.NON_UNIQUE) === 0)
        .map(row => row.COLUMN_NAME);
      if (JSON.stringify(primary) !== JSON.stringify([field, "correspondence_id"])) fail("is missing its unique pair primary key");
      if (!indexes.some(row => row.INDEX_NAME === `${table}_message` && row.COLUMN_NAME === "correspondence_id"
        && Number(row.SEQ_IN_INDEX) === 1)) fail("is missing the message lookup index");
      const [keys] = await connection.query(`SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME,
          k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.DELETE_RULE
        FROM information_schema.KEY_COLUMN_USAGE k
        JOIN information_schema.REFERENTIAL_CONSTRAINTS r
          ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME
          AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
        WHERE k.CONSTRAINT_SCHEMA = ? AND k.TABLE_NAME = ?`, [databaseName, table]);
      for (const [suffix, column, target] of [[role, field, parent], ["message", "correspondence_id", "correspondence"]]) {
        if (!keys.some(row => row.CONSTRAINT_NAME === `${table}_${suffix}` && row.COLUMN_NAME === column
          && row.REFERENCED_TABLE_NAME === target && row.REFERENCED_COLUMN_NAME === column
          && row.DELETE_RULE === "CASCADE")) fail(`is missing cascading foreign key ${suffix}`);
      }
    }
  }
  if (migration.version === 36) {
    const catchUpRetired = schemaVersion >= 59;
    const [sourceColumns] = await connection.query(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'catch_up_questions'`, [databaseName]);
    const retainsTaskSource = sourceColumns.some(row => row.COLUMN_NAME === "personal_task_id");
    if (!catchUpRetired) {
      const [keys] = await connection.query(`SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
        FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'catch_up_questions'`, [databaseName]);
      for (const [name, column, table, target] of [
        ...(retainsTaskSource ? [["catch_up_task", "personal_task_id", "todo_personal", "personal_task_id"]] : []),
        ["catch_up_event", "calendar_event_id", "calendar_events", "calendar_event_id"],
        ["catch_up_tracker", "tracker_id", null, "tracker_id"],
      ]) {
        if (!keys.some(row => row.CONSTRAINT_NAME === name && row.COLUMN_NAME === column
          && (table === null ? ["trackers", "journal2_trackers"].includes(row.REFERENCED_TABLE_NAME)
            : row.REFERENCED_TABLE_NAME === table)
          && row.REFERENCED_COLUMN_NAME === target)) {
          throw new Error(`Migration 0036 did not establish source foreign key ${name}`);
        }
      }
    }
    const [checks] = await connection.query(`SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME IN ('catch_up_questions', 'trackers', 'journal2_trackers') AND CONSTRAINT_TYPE = 'CHECK'`, [databaseName]);
    const requiredChecks = catchUpRetired
      ? ["trackers_asking_schedule"]
      : ["catch_up_one_source", "catch_up_question_text", "trackers_asking_schedule"];
    for (const name of requiredChecks) {
      if (!checks.some(row => row.CONSTRAINT_NAME === name)) throw new Error(`Migration 0036 is missing check ${name}`);
    }
    if (!catchUpRetired) {
      const [indexes] = await connection.query(`SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE
        FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'catch_up_questions'
        ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [databaseName]);
      for (const [name, field] of [...(retainsTaskSource ? [["catch_up_task_occurrence", "personal_task_id"]] : []),
        ["catch_up_event_occurrence", "calendar_event_id"], ["catch_up_tracker_period", "tracker_id"]]) {
        const columns = indexes.filter(row => row.INDEX_NAME === name && Number(row.NON_UNIQUE) === 0).map(row => row.COLUMN_NAME);
        if (JSON.stringify(columns) !== JSON.stringify([field, "occurrence_key"])) throw new Error(`Migration 0036 is missing unique source/occurrence index ${name}`);
      }
    }
  }
  if (migration.version === 30) await assertVersion30Integrity(connection, databaseName);
  if (migration.version === 31) await assertVersion31Integrity(connection, databaseName, schemaVersion);
  if (migration.version === 32) await assertVersion32Integrity(connection, databaseName);
  if (migration.version === 33) {
    const [rows] = await connection.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'notes'`,
      [databaseName],
    );
    if (rows.length > 0) throw new Error("Migration 0033 left the notes table in place");
  }
  if (migration.version === 34) {
    const [rows] = await connection.query(
      `SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
          AND TABLE_NAME IN ('record_tags', 'contacts_tags_join', 'record_links')`,
      [databaseName],
    );
    if (rows.length !== 1 || rows[0].TABLE_NAME !== "contacts_tags_join" || rows[0].TABLE_TYPE !== "BASE TABLE") {
      throw new Error("Migration 0034 must leave contacts_tags_join and remove record_tags and record_links");
    }
  }
}

export async function assertGeneralMariaDbIntegrity(connection, expectedVersion, databaseName) {
  const [foreignKeyMode] = await connection.query(
    "SELECT @@SESSION.foreign_key_checks AS enabled",
  );
  if (Number(foreignKeyMode[0]?.enabled) !== 1) {
    throw new Error("FOREIGN_KEY_CHECKS must be enabled during Chapeaux Fous migrations");
  }

  const [tableRows] = await connection.query(
    `SELECT TABLE_NAME
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
      ORDER BY TABLE_NAME`,
    [databaseName],
  );
  for (const tableName of tableRows.map((row) => row.TABLE_NAME).filter(Boolean)) {
    const [checkRows] = await connection.query(
      `CHECK TABLE ${quoteMariaDbIdentifier(tableName)} QUICK`,
    );
    const failures = checkRows.filter(
      (row) => String(row.Msg_type ?? "").toLowerCase() === "error"
        || (String(row.Msg_type ?? "").toLowerCase() === "status"
          && String(row.Msg_text ?? "").toLowerCase() !== "ok"),
    );
    if (failures.length > 0) {
      throw new Error(`MariaDB CHECK TABLE failed for ${tableName}: ${JSON.stringify(failures)}`);
    }
  }

  const [foreignKeyRows] = await connection.query(
    `SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION,
            REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE CONSTRAINT_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
    [databaseName],
  );
  const constraints = new Map();
  for (const row of foreignKeyRows) {
    const key = `${row.TABLE_NAME}\u0000${row.CONSTRAINT_NAME}`;
    if (!constraints.has(key)) constraints.set(key, []);
    constraints.get(key).push(row);
  }
  for (const entries of constraints.values()) {
    const requiredValues = entries
      .map((entry) => `child.${quoteMariaDbIdentifier(entry.COLUMN_NAME)} IS NOT NULL`)
      .join(" AND ");
    const join = entries
      .map(
        (entry) => `parent.${quoteMariaDbIdentifier(entry.REFERENCED_COLUMN_NAME)} = child.${quoteMariaDbIdentifier(entry.COLUMN_NAME)}`,
      )
      .join(" AND ");
    const [orphanRows] = await connection.query(
      `SELECT 1 AS orphan
         FROM ${quoteMariaDbIdentifier(entries[0].TABLE_NAME)} child
        WHERE ${requiredValues}
          AND NOT EXISTS (
            SELECT 1 FROM ${quoteMariaDbIdentifier(entries[0].REFERENCED_TABLE_NAME)} parent WHERE ${join}
          )
        LIMIT 1`,
    );
    if (orphanRows.length > 0) {
      throw new Error(
        `Foreign-key integrity failed for ${entries[0].TABLE_NAME}.${entries[0].CONSTRAINT_NAME}`,
      );
    }
  }

  const currentVersion = await readCurrentSchemaVersion(connection, databaseName);
  if (currentVersion !== expectedVersion) {
    throw new Error(`Schema metadata does not report expected version ${expectedVersion}`);
  }
}

async function advanceSchemaVersion(connection, currentVersion, migration) {
  const [result] = await connection.query(
    `UPDATE database_meta
        SET schema_version = ?
      WHERE singleton = 1 AND schema_version = ?`,
    [migration.version, currentVersion],
  );
  if (Number(result?.affectedRows) !== 1) {
    throw new Error(`Could not advance schema version from ${currentVersion} to ${migration.version}`);
  }
}

export async function runDatabaseMigrations({
  connectionSettings = databaseConnectionFromEnvironment(),
  connect = (settings) => mysql.createConnection({
    ...settings,
    charset: "utf8mb4",
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: true,
  }),
  databaseName = connectionSettings.database,
  ledgerFilename = migrationsFilename,
  lockTimeoutSeconds = migrationLockTimeoutSeconds,
  backupConfirmed = process.env.SLAYER_MIGRATION_BACKUP_CONFIRMED === "1",
  writersStopped = process.env.SLAYER_MIGRATION_WRITERS_STOPPED === "1",
  output = process.stdout,
} = {}) {
  if (!databaseName) throw new Error("MARIADB_NAME is required for migration");
  const migrations = readMigrationLedger(ledgerFilename);
  const connection = await connect(connectionSettings);
  let lockAcquired = false;

  try {
    await acquireMigrationLock(connection, databaseName, lockTimeoutSeconds);
    lockAcquired = true;
    let currentVersion = await readCurrentSchemaVersion(connection, databaseName);
    const pending = validatePendingMigrations(migrations, currentVersion);

    if (pending.length === 0) {
      for (const migration of migrations.filter(({ version }) => version <= currentVersion)) {
        await assertMigrationSpecificIntegrity(connection, migration, databaseName, currentVersion);
      }
      await assertGeneralMariaDbIntegrity(connection, currentVersion, databaseName);
      output.write(`Chapeaux Fous MariaDB is already at schema version ${currentVersion}.\n`);
      return { previousVersion: currentVersion, currentVersion, applied: [] };
    }

    if (!backupConfirmed) {
      throw new Error(
        "Pending migrations require a recoverable backup. Set SLAYER_MIGRATION_BACKUP_CONFIRMED=1 only after confirming it.",
      );
    }
    const downtimeMigrations = pending.filter(({ sql }) => (
      /^-- writer downtime: required\b/imu.test(sql)
    ));
    if (downtimeMigrations.length > 0 && !writersStopped) {
      throw new Error(
        `Pending migrations ${downtimeMigrations.map(({ label }) => label).join(", ")} require database writers to be stopped. Set SLAYER_MIGRATION_WRITERS_STOPPED=1 after stopping Agent Slayer.`,
      );
    }

    output.write(
      "MariaDB DDL can implicitly commit. A failed migration is not automatically rolled back; keep writers stopped and follow db/MIGRATIONS.md recovery steps.\n",
    );
    output.write(`Pending migrations (oldest first): ${pending.map(({ label }) => label).join(", ")}.\n`);
    const previousVersion = currentVersion;
    for (const migration of pending) {
      if (migration.version === 70) {
        await applyPersonIsolationMigration(connection, databaseName, {
          initialPersonId: process.env.SLAYER_LEGACY_PERSON_ID || 1,
          output,
        });
      }
      if (migration.version === 72) {
        await applyShortPersonTablePrefixMigration(connection, databaseName, { output });
      }
      const statements = splitMariaDbStatements(migration.sql, `migration ${migration.label}`);
      for (const statement of statements) await connection.query(statement);
      await assertMigrationSpecificIntegrity(connection, migration, databaseName);
      await assertGeneralMariaDbIntegrity(connection, currentVersion, databaseName);
      await advanceSchemaVersion(connection, currentVersion, migration);
      currentVersion = migration.version;
      output.write(`Applied migration ${migration.label}.\n`);
    }

    await assertGeneralMariaDbIntegrity(connection, currentVersion, databaseName);
    output.write(`Chapeaux Fous MariaDB migrated to schema version ${currentVersion}. Run npm run db:verify before restarting the service.\n`);
    return { previousVersion, currentVersion, applied: pending.map(({ version }) => version) };
  } finally {
    try {
      if (lockAcquired) await releaseMigrationLock(connection, databaseName);
    } finally {
      await connection.end();
    }
  }
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const environmentFilename = path.join(repositoryRoot, ".env");
  if (fs.existsSync(environmentFilename)) process.loadEnvFile(environmentFilename);
  await runDatabaseMigrations();
}

#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import mysql from "mysql2/promise";
import {
  SlayerDatabase, inspectDatabase, requiredDatabaseSchemaVersion, summarizeDatabaseObjects,
} from "../src/database.mjs";
import { repositoryRoot } from "./agent-schema.mjs";
import { databaseConnectionFromEnvironment } from "./mariadb-schema.mjs";
import { assertMigrationSpecificIntegrity, migrationsFilename } from "./migrate-database.mjs";
import { readMigrationLedger } from "./database-migrations.mjs";
import { legacyPersonDataTablePrefix, personDataTablePrefix } from "../src/person-isolation.mjs";

export function readDatabaseSchemaVersion(database) {
  const row = database.prepare("SELECT schema_version FROM database_meta WHERE singleton = 1").get();
  const version = Number(row?.schema_version);
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
}

export function databaseSchemaVersionLine(schemaVersion) {
  return `Database schema version: ${schemaVersion ?? "unavailable"} (application requires ${requiredDatabaseSchemaVersion}).`;
}

export async function verifyDatabase(database, integrityConnection = null) {
  const inspection = inspectDatabase(database);
  if (!inspection.ready) {
    throw new Error(`Database is not compatible with Agent Slayer:\n- ${inspection.problems.join("\n- ")}`);
  }
  const databaseName = database.prepare("SELECT DATABASE() AS name").get().name;
  const schemaVersion = readDatabaseSchemaVersion(database);
  const connection = integrityConnection ?? {
    query: async (sql, parameters = []) => [database.prepare(sql).all(...parameters)],
  };
  // Reuse reviewed migration postconditions for keys, indexes and trigger guards.
  // These checks only SELECT metadata; verification never runs a migration.
  for (const migration of readMigrationLedger(migrationsFilename)) {
    await assertMigrationSpecificIntegrity(connection, migration, databaseName, schemaVersion);
  }
  const fullTextIndexes = database.prepare(`
    SELECT TABLE_NAME AS table_name, INDEX_NAME AS index_name,
           COLUMN_NAME AS column_name, SEQ_IN_INDEX AS position
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND INDEX_TYPE = 'FULLTEXT'
    ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
  `).all();
  for (const [table, index, columns] of [
    ["files", "files_fulltext", ["title", "description", "original_filename"]],
    ["activity_events", "activity_events_fulltext", ["name", "content_text", "source"]],
    [schemaVersion >= 81 ? "content_metadata_tracks" : "metadata_tracks", "metadata_tracks_fulltext", ["original_text", "search_text"]],
  ]) {
    const physicalPrefix = schemaVersion >= 72 ? personDataTablePrefix : legacyPersonDataTablePrefix;
    const physicalTable = schemaVersion >= 70 ? `${physicalPrefix}${table}` : table;
    const actual = fullTextIndexes.filter(row => row.table_name === physicalTable && row.index_name === index)
      .map(row => row.column_name);
    if (JSON.stringify(actual) !== JSON.stringify(columns)) {
      throw new Error(`Required FULLTEXT index ${table}.${index} must cover ${columns.join(", ")}`);
    }
  }
  return {
    ...summarizeDatabaseObjects(inspection.objects.map(object => ({
      type: object.table_type === "BASE TABLE" ? "table" : "view",
    }))),
    fullTextIndexCount: new Set(fullTextIndexes.map(row => `${row.table_name}.${row.index_name}`)).size,
    schemaVersion,
    requiredSchemaVersion: requiredDatabaseSchemaVersion,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const environmentFilename = path.join(repositoryRoot, ".env");
  if (fs.existsSync(environmentFilename)) process.loadEnvFile(environmentFilename);

  const connection = databaseConnectionFromEnvironment();
  const store = new SlayerDatabase({ engine: "mariadb", connection });
  let integrityConnection = null;
  try {
    const schemaVersion = store.database ? readDatabaseSchemaVersion(store.database) : null;
    console.log(databaseSchemaVersionLine(schemaVersion));
    if (!store.status.ready) throw new Error(store.status.reason);
    const database = store.requireReady();
    integrityConnection = await mysql.createConnection({
      ...connection,
      charset: "utf8mb4",
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: true,
    });
    const counts = await verifyDatabase(database, integrityConnection);
    console.log(`Agent Slayer MariaDB database is ready: ${connection.database}`);
    console.log(
      `Verified ${counts.applicationTableCount} application tables and ${counts.applicationViewCount} views (${counts.applicationObjectCount} schema objects).`,
    );
    console.log(`Verified ${counts.fullTextIndexCount} FULLTEXT indexes and migration integrity.`);
  } finally {
    await integrityConnection?.end();
    store.close();
  }
}

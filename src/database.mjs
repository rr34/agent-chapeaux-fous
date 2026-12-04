import { openApplicationDatabase } from "./database-connection.mjs";
import { legacyPersonDataTablePrefix, personDataTablePrefix } from "./person-isolation.mjs";

export const requiredDatabaseSchemaVersion = 77;

export const requiredDatabaseShape = {
  database_meta: ["singleton", "schema_version"],
  activity_events: [
    "event_seq", "event_id", "event_type", "event_phase", "status", "actor_type",
    "source", "channel", "session_id", "turn_id", "trace_id", "operation_id",
    "name", "content_text", "payload_json", "primary_file_id", "subject_type", "subject_id", "error_text",
  ],
  files: [
    "file_id", "storage_path", "original_filename", "title", "description", "title_source",
    "media_kind", "mime_type", "sha256", "byte_size", "created_at_utc", "updated_at_utc",
    "storage_provider", "storage_bucket", "purged_at_utc",
  ],
  contacts: [
    "contact_id", "contact_kind", "display_name", "given_name", "family_name",
    "organization_name", "is_self", "status", "birth_date", "notes", "source", "external_id",
  ],
  contact_methods: [
    "contact_method_id", "contact_id", "method_kind", "label", "value",
    "normalized_value", "is_primary", "can_receive",
  ],
  contact_source_aliases: [
    "contact_source_alias_id", "contact_id", "source", "external_id",
    "observed_display_name", "observed_given_name", "observed_family_name",
    "observed_organization_name", "provider_updated_at_utc", "source_event_id",
    "first_observed_at_utc", "last_observed_at_utc",
  ],
  tags: ["tag_id", "slug", "label", "is_active"],
  correspondence: [
    "correspondence_id", "medium", "direction", "source_account_key", "thread_key",
    "external_id", "dedupe_fingerprint", "internet_message_id", "in_reply_to_id", "subject", "body",
    "delivery_status", "call_disposition", "call_duration_seconds", "provider_status",
    "email_keywords_json", "source_metadata_json", "occurred_at_utc", "sent_at_utc", "received_at_utc", "source_event_id", "created_at_utc",
  ],
  correspondence_source_aliases: [
    "correspondence_source_alias_id", "correspondence_id", "medium",
    "source_account_key", "thread_key", "external_id", "provider_status", "source_metadata_json",
    "source_event_id", "first_observed_at_utc", "last_observed_at_utc",
  ],
  jmap_email_sync_state: ["source_account_key", "email_state", "synchronized_at_utc"],
  jmap_email_sync_work: [
    "source_account_key", "target_email_state", "query_state", "next_position", "total",
    "synchronized_count", "query_changed", "started_at_utc", "updated_at_utc",
  ],
  jmap_email_sync_work_items: [
    "source_account_key", "email_id", "internet_message_id", "in_reply_to_message_id", "observed_at_utc",
  ],
  correspondence_files_join: ["correspondence_id", "file_id", "attachment_role"],
  correspondence_participants_join: [
    "correspondence_id", "participant_role", "contact_id", "contact_method_id",
    "address_value", "display_name",
  ],
  jmap_email_mailboxes: [
    "source_account_key", "mailbox_id", "name", "role", "parent_mailbox_id",
    "sort_order", "is_subscribed", "updated_at_utc",
  ],
  correspondence_email_mailboxes_join: [
    "correspondence_id", "source_account_key", "mailbox_id", "created_at_utc",
  ],
  todo_correspondence_join: ["personal_task_id", "correspondence_id", "created_at_utc"],
  calendar_events_correspondence_join: ["calendar_event_id", "correspondence_id", "created_at_utc"],
  contacts_tags_join: ["tag_id", "record_type", "record_id"],
  content_groups: ["content_group_id", "name", "sort_position", "uses_sequence", "archived_at_utc"],
  content_items: [
    "content_id", "content_group_id", "sequence", "content_type", "title",
    "transcript", "description", "published_at_utc", "content_host", "content_status", "content_url",
    "primary_file_id", "parent_content_id", "director_json",
  ],
  content_files_join: ["content_id", "file_id", "file_role", "created_at_utc"],
  todo_content_join: ["personal_task_id", "content_id", "created_at_utc"],
  physical_item_groups: [
    "physical_item_group_id", "name", "sort_position", "archived_at_utc",
  ],
  physical_items: [
    "physical_item_id", "physical_item_group_id", "name", "description", "personal_notes",
    "quantity", "location_text", "item_condition", "status", "manufacturer", "model_number",
    "serial_number", "acquired_on", "sort_position", "source_event_id", "version",
  ],
  physical_items_todo_join: ["physical_item_id", "personal_task_id", "relationship_kind", "created_at_utc"],
  physical_items_content_join: ["physical_item_id", "content_id", "relationship_kind", "created_at_utc"],
  physical_items_files_join: ["physical_item_id", "file_id", "file_role", "sort_order", "created_at_utc"],
  physical_items_contacts_join: ["physical_item_id", "contact_id", "relationship_kind", "created_at_utc"],
  video_scripts: [
    "video_script_id", "title", "status", "schema_version", "script_json", "script_text",
    "created_by_event_id", "created_at_utc", "updated_at_utc", "archived_at_utc", "version",
  ],
  video_script_sources_join: ["video_script_id", "request_event_id", "source_order"],
  video_jobs: [
    "video_job_id", "request_event_id", "source_turn_id", "content_id", "renderer",
    "template", "status", "input_json", "output_file_id", "error_text", "created_at_utc",
    "started_at_utc", "completed_at_utc", "updated_at_utc", "personal_task_id", "video_script_id",
  ],
  calendar_events: [
    "calendar_event_id", "calendar_routine_id", "routine_occurrence_key", "title", "description", "location_text", "starts_at_utc",
    "ends_at_utc", "time_zone", "is_all_day", "status", "recurrence_rule", "milestone_mode", "milestone_anchor",
    "source_event_id", "created_at_utc", "updated_at_utc",
  ],
  calendar_routines: [
    "calendar_routine_id", "title", "description", "location_text", "first_starts_at_utc",
    "first_ends_at_utc", "time_zone", "is_all_day", "recurrence_rule", "disabled_at_utc",
    "source_event_id", "created_at_utc", "updated_at_utc",
  ],
  calendar_event_exclusions: ["calendar_event_id", "excluded_starts_at_utc"],
  todo_groups: [
    "todo_group_id", "name", "sort_position", "uses_sequence",
    "daily_paper_pinned", "archived_at_utc",
  ],
  todo_personal: [
    "personal_task_id", "todo_group_id", "text", "status", "sort_position",
    "completed_at_utc", "source_event_id", "billable_amount_minor", "billable_currency",
  ],
  payment_provider_accounts: [
    "provider", "connected_account_id", "account_status", "charges_enabled",
    "payouts_enabled", "details_submitted", "disabled_reason", "last_synced_at_utc",
  ],
  payment_invoices: [
    "payment_invoice_id", "payer_contact_id", "status", "currency", "amount_minor",
    "due_on", "payment_method_policy", "payer_name_snapshot", "payer_email_snapshot",
    "preview_digest", "preparation_expires_at_utc", "local_idempotency_key",
    "stripe_connected_account_id", "stripe_customer_id", "stripe_invoice_id",
    "processor_status", "hosted_invoice_url", "amount_paid_minor", "created_at_utc",
  ],
  payment_invoice_lines: [
    "payment_invoice_line_id", "payment_invoice_id", "line_source", "personal_task_id", "line_position",
    "description_snapshot", "amount_minor_snapshot", "created_at_utc",
  ],
  payment_invoice_line_receipts_join: [
    "payment_invoice_line_id", "file_id", "display_name_snapshot", "mime_type_snapshot",
    "sha256_snapshot", "created_at_utc",
  ],
  object_relationship_edge_index: [
    "relationship_type", "left_id", "right_id",
  ],
  journal1_groups: ["journal_group_id", "name", "archived_at_utc"],
  journal2_trackers: ["tracker_id", "journal_group_id", "name", "unit", "archived_at_utc", "asking_starts_at_utc", "asking_recurrence_rule", "asking_time_zone"],
  journal3_entries: [
    "journal_entry_id", "tracker_id", "occurred_at_utc", "content_text",
    "number_value", "source_event_id", "source", "external_id",
  ],
  profile_facts: [
    "profile_fact_id", "fact_type", "fact_text", "fact_status", "source_event_id",
    "archived_by_event_id",
    "created_at_utc", "updated_at_utc", "archived_at_utc",
  ],
};

export const requiredDatabaseViewShape = {
  object_relationship_edges: [
    "relationship_type", "left_id", "right_id",
  ],
  object_relationship_edges_source: [
    "relationship_type", "left_id", "right_id",
  ],
};

export const requiredEnumColumns = {
  object_relationship_edge_index: {
    relationship_type: [
      "event-contact", "event-contact-owned", "invoice-file-receipt",
      "todo-content",
      "thing-todo", "thing-todo-owned", "thing-content", "thing-content-owned",
      "thing-file", "thing-file-owned", "thing-contact", "thing-contact-owned",
      "todo-correspondence", "event-correspondence", "correspondence-file",
      "todo-group", "physical-item-group", "todo-contact", "invoice-payer",
      "invoice-line", "journal-group", "tracker-entry", "routine-event",
      "content-group", "content-file", "script-content", "content-derivative",
    ],
  },
  content_files_join: {
    file_role: ["primary", "recording", "keyboard_capture", "transcript", "summary",
      "face_crop", "extracted_audio", "cover", "export"],
  },
  files: {
    media_kind: ["audio", "video", "image", "document", "archive", "other"],
    title_source: ["original_filename", "ai", "user"],
    storage_provider: ["local", "r2"],
  },
  activity_events: {
    event_phase: ["point", "start", "end", "error"],
    actor_type: ["user", "agent", "model", "tool", "system", "service", "external"],
  },
  activity_event_files_join: { file_role: ["attachment", "input", "output", "other"] },
  contacts: {
    contact_kind: ["person", "organization", "service"],
    status: ["active", "inactive", "blocked", "deceased"],
  },
  contact_methods: { method_kind: ["email", "phone", "postal_address", "handle", "url", "timev3_person", "other"] },
  calendar_events: {
    status: ["tentative", "confirmed", "cancelled"],
    milestone_mode: ["countdown", "countup", "automatic"],
    milestone_anchor: ["start", "end"],
  },
  calendar_event_contacts_join: { participant_role: ["organizer", "attendee", "customer", "other"] },
  todo_personal: { status: ["todo", "complete", "ignore", "archive", "ai_suggested"] },
  payment_provider_accounts: {
    provider: ["stripe"],
    account_status: ["pending", "restricted", "enabled", "disabled"],
  },
  payment_invoices: {
    status: ["prepared", "sending", "open", "processing", "paid", "failed", "voided", "uncollectible"],
    payment_method_policy: ["ach_only", "card_only", "card_and_ach"],
  },
  payment_invoice_lines: { line_source: ["todo", "manual"] },
  reminders: {
    delivery_method: ["agent", "webhook", "notification", "email", "sms", "other"],
    status: ["pending", "processing", "delivered", "snoozed", "cancelled", "error"],
  },
  content_items: {
    content_type: ["video_promo", "video_personal", "video_tutorial", "audio_promo", "audio_personal", "audio_tutorial", "image", "other"],
    content_host: ["youtube", "vimeo", "spotify", "mytlomdotcom", "none"],
    content_status: ["draft", "unlisted", "published", "unused", "obsolete"],
    relationship_to_user: ["mine", "reference"],
  },
  physical_items: {
    item_condition: ["unknown", "new", "good", "fair", "poor", "broken"],
    status: ["active", "loaned", "lost", "disposed", "archived"],
  },
  video_scripts: { status: ["draft", "archived"] },
  video_jobs: {
    renderer: ["remotion", "adobe_premiere", "other"],
    status: ["queued", "preparing", "rendering", "complete", "error", "cancelled"],
  },
  profile_facts: { fact_status: ["active", "archived"] },
  correspondence: {
    medium: ["email", "sms", "mms", "rcs", "imessage", "whatsapp", "chat", "call", "voicemail", "timev3", "other"],
    direction: ["inbound", "outbound"],
    delivery_status: ["draft", "sent", "delivered", "failed", "unknown"],
    call_disposition: ["answered", "missed"],
  },
  correspondence_source_aliases: {
    medium: ["email", "sms", "mms", "rcs", "imessage", "whatsapp", "chat", "call", "voicemail", "timev3", "other"],
  },
  correspondence_files_join: { attachment_role: ["attachment", "inline", "recording", "other"] },
  correspondence_participants_join: { participant_role: ["from", "to", "cc", "bcc", "reply_to", "sender", "recipient"] },
};

// Focused native domains own every current application table. Generic model
// writes remain default-deny; content changes use the video-domain tools.
export const modelWritableTables = new Set();

function identifier(name, label = "identifier") {
  if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Invalid MariaDB ${label}: ${String(name)}`);
  }
  return `"${name}"`;
}

function serializable(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serializable(item)]));
  }
  return value;
}

function normalizeValue(value) {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value !== null && typeof value === "object") return JSON.stringify(serializable(value));
  return value;
}

function enumValues(columnType) {
  const values = [];
  for (const match of String(columnType ?? "").matchAll(/'((?:''|\\'|[^'])*)'/gu)) {
    values.push(match[1].replaceAll("\\'", "'").replaceAll("''", "'"));
  }
  return values;
}

export function inspectDatabase(database) {
  const problems = [];
  const meta = database.prepare(`
    SELECT schema_version FROM database_meta WHERE singleton = 1
  `).get();
  const schemaVersion = Number(meta?.schema_version);
  const personIsolated = schemaVersion >= 70;
  const physicalPrefix = schemaVersion >= 72 ? personDataTablePrefix : legacyPersonDataTablePrefix;
  const objects = database.prepare(`
    SELECT TABLE_NAME AS name, TABLE_TYPE AS table_type
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
    ORDER BY TABLE_TYPE, TABLE_NAME
  `).all();
  const byName = new Map(objects.map((object) => [object.name, object]));
  for (const [name, requiredColumns] of Object.entries(requiredDatabaseShape)) {
    const object = byName.get(name);
    const expectedType = personIsolated && name !== "database_meta" ? "VIEW" : "BASE TABLE";
    if (!object || object.table_type !== expectedType) {
      problems.push(`Missing required ${expectedType === "VIEW" ? "person view" : "table"}: ${name}`);
      continue;
    }
    const columns = new Set(database.prepare(`
      SELECT COLUMN_NAME AS name
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
    `).all(name).map((row) => row.name));
    for (const column of requiredColumns) {
      if (!columns.has(column)) problems.push(`Missing required column: ${name}.${column}`);
    }
  }
  for (const [name, requiredColumns] of Object.entries(requiredDatabaseViewShape)) {
    const object = byName.get(name);
    if (!object || object.table_type !== "VIEW") {
      problems.push(`Missing required view: ${name}`);
      continue;
    }
    const columns = new Set(database.prepare(`
      SELECT COLUMN_NAME AS name
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
    `).all(name).map((row) => row.name));
    for (const column of requiredColumns) {
      if (!columns.has(column)) problems.push(`Missing required column: ${name}.${column}`);
    }
  }
  const enumColumns = database.prepare(`
    SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name,
           DATA_TYPE AS data_type, COLUMN_TYPE AS column_type
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
  `).all();
  const relevantEnumColumns = personIsolated
    ? enumColumns.filter(({ table_name: tableName }) => tableName.startsWith(physicalPrefix))
    : enumColumns;
  const enumsByName = new Map(relevantEnumColumns.map((column) => [
    `${column.table_name.startsWith(physicalPrefix) ? column.table_name.slice(physicalPrefix.length) : column.table_name}.${column.column_name}`,
    column,
  ]));
  for (const [tableName, fields] of Object.entries(requiredEnumColumns)) {
    for (const [fieldName, expectedValues] of Object.entries(fields)) {
      const qualifiedName = `${tableName}.${fieldName}`;
      const actual = enumsByName.get(qualifiedName);
      const actualValues = enumValues(actual?.column_type);
      if (actual?.data_type !== "enum" || JSON.stringify(actualValues) !== JSON.stringify(expectedValues)) {
        problems.push(`Expected MariaDB enum ${qualifiedName}(${expectedValues.join(", ")})`);
      }
    }
  }
  if (schemaVersion !== requiredDatabaseSchemaVersion) {
    problems.push(
      `Expected MariaDB schema version ${requiredDatabaseSchemaVersion}, found ${meta?.schema_version ?? "none"}`,
    );
  }
  return {
    ready: problems.length === 0,
    problems,
    objects: objects.filter(({ name }) => (
      !name.startsWith(personDataTablePrefix) && !name.startsWith(legacyPersonDataTablePrefix)
    )),
  };
}

export function summarizeDatabaseObjects(objects) {
  const entries = Array.isArray(objects) ? objects : [];
  const applicationTableCount = entries.filter(({ type }) => type === "table").length;
  const applicationViewCount = entries.filter(({ type }) => type === "view").length;
  return {
    applicationTableCount,
    applicationViewCount,
    applicationObjectCount: applicationTableCount + applicationViewCount,
  };
}

export class SlayerDatabase {
  constructor(target) {
    this.databaseTarget = target;
    this.filename = target?.connection?.database ?? null;
    this.engine = "mariadb";
    this.database = null;
    this.status = { ready: false, reason: "database has not been opened" };
    try {
      this.database = openApplicationDatabase(target);
      const inspection = inspectDatabase(this.database);
      this.status = inspection.ready
        ? { ready: true, engine: this.engine, database: this.filename }
        : { ready: false, reason: inspection.problems.join("; "), engine: this.engine, database: this.filename };
    } catch (error) {
      this.status = {
        ready: false,
        reason: error instanceof Error ? error.message : String(error),
        engine: this.engine,
        database: this.filename,
      };
      this.database?.close();
      this.database = null;
    }
  }

  requireReady() {
    if (!this.database || !this.status.ready) throw new Error(`Slayer database unavailable: ${this.status.reason}`);
    return this.database;
  }

  close() {
    this.database?.close();
    this.database = null;
  }

  objects() {
    return this.requireReady().prepare(`
      SELECT CASE WHEN TABLE_TYPE = 'BASE TABLE' THEN 'table' ELSE 'view' END AS type,
             TABLE_NAME AS name, TABLE_COMMENT AS comment, NULL AS \`sql\`
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME NOT LIKE 'person\\_data\\_%'
        AND TABLE_NAME NOT LIKE 'p\\_%'
      ORDER BY type, name
    `).all().map(serializable);
  }

  objectInfo(name, { writable = false } = {}) {
    identifier(name, "object");
    const object = this.objects().find((candidate) => candidate.name === name);
    if (!object) throw new Error(`Unknown database object: ${name}`);
    if (writable && (object.type !== "table" || !modelWritableTables.has(name))) {
      throw new Error(`Model writes are not permitted on ${name}`);
    }
    const columns = this.requireReady().prepare(`
          SELECT ORDINAL_POSITION - 1 AS cid, COLUMN_NAME AS name, COLUMN_TYPE AS type,
                 CASE WHEN IS_NULLABLE = 'NO' THEN 1 ELSE 0 END AS notnull,
                 COLUMN_DEFAULT AS dflt_value, COLUMN_COMMENT AS comment,
                 CASE WHEN COLUMN_KEY = 'PRI' THEN 1 ELSE 0 END AS pk
          FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
          ORDER BY ORDINAL_POSITION
        `).all(name).map(serializable);
    const foreignKeys = this.requireReady().prepare(`
          SELECT ORDINAL_POSITION - 1 AS id, POSITION_IN_UNIQUE_CONSTRAINT - 1 AS seq,
                 REFERENCED_TABLE_NAME AS \`table\`, COLUMN_NAME AS \`from\`,
                 REFERENCED_COLUMN_NAME AS \`to\`
          FROM information_schema.KEY_COLUMN_USAGE
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
          ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION
        `).all(name).map(serializable);
    return { ...object, writable: object.type === "table" && modelWritableTables.has(name), columns, foreignKeys };
  }

  quotedIdentifier(name, label) {
    identifier(name, label);
    return `\`${name}\``;
  }

  validateColumns(names, available) {
    const allowed = new Set(available.map((column) => column.name));
    for (const name of names) {
      identifier(name, "column");
      if (!allowed.has(name)) throw new Error(`Unknown column: ${name}`);
    }
  }

  buildWhere(where, columns) {
    const entries = Object.entries(where ?? {});
    this.validateColumns(entries.map(([column]) => column), columns);
    if (entries.length === 0) return { sql: "", values: [] };
    const clauses = [];
    const values = [];
    for (const [column, item] of entries) {
      if (item === null) clauses.push(`${this.quotedIdentifier(column, "column")} IS NULL`);
      else {
        clauses.push(`${this.quotedIdentifier(column, "column")} = ?`);
        values.push(normalizeValue(item));
      }
    }
    return { sql: ` WHERE ${clauses.join(" AND ")}`, values };
  }

  read({ objectName, columns = null, where = {}, orderBy = null, orderDirection = "asc", limit = 50, offset = 0 }) {
    const object = this.objectInfo(objectName);
    const selected = Array.isArray(columns) && columns.length ? columns : object.columns.map((column) => column.name);
    this.validateColumns(selected, object.columns);
    const condition = this.buildWhere(where, object.columns);
    let ordering = "";
    if (orderBy) {
      this.validateColumns([orderBy], object.columns);
      ordering = ` ORDER BY ${this.quotedIdentifier(orderBy, "column")} ${orderDirection === "desc" ? "DESC" : "ASC"}`;
    }
    const boundedLimit = Number(limit);
    if (!Number.isInteger(boundedLimit) || boundedLimit < 1 || boundedLimit > 200) {
      throw new Error("limit must be an integer from 1 to 200");
    }
    const boundedOffset = Number(offset);
    if (!Number.isSafeInteger(boundedOffset) || boundedOffset < 0 || boundedOffset > 1_000_000) {
      throw new Error("offset must be an integer from 0 to 1000000");
    }
    const sql = `SELECT ${selected.map((column) => this.quotedIdentifier(column, "column")).join(", ")} FROM ${this.quotedIdentifier(objectName, "object")}${condition.sql}${ordering} LIMIT ? OFFSET ?`;
    const fetched = this.requireReady().prepare(sql).all(...condition.values, boundedLimit + 1, boundedOffset).map(serializable);
    const hasMore = fetched.length > boundedLimit;
    const rows = fetched.slice(0, boundedLimit);
    return {
      objectName,
      sql,
      count: rows.length,
      limit: boundedLimit,
      offset: boundedOffset,
      hasMore,
      nextOffset: hasMore ? boundedOffset + rows.length : null,
      rows,
    };
  }

  aggregate({ objectName, where = {}, dimensions, limit = 50, offset = 0 }) {
    const object = this.objectInfo(objectName);
    if (!Array.isArray(dimensions) || dimensions.length < 1 || dimensions.length > 3) {
      throw new Error("dimensions must contain from 1 through 3 entries");
    }
    const normalizedDimensions = dimensions.map((dimension, index) => {
      if (!dimension || typeof dimension !== "object" || Array.isArray(dimension)) {
        throw new Error(`dimensions[${index}] must be an object`);
      }
      const column = dimension.column;
      const mode = dimension.mode ?? "value";
      if (!["value", "presence"].includes(mode)) {
        throw new Error(`dimensions[${index}].mode must be value or presence`);
      }
      return { column, mode };
    });
    const dimensionColumns = normalizedDimensions.map(({ column }) => column);
    if (new Set(dimensionColumns).size !== dimensionColumns.length) {
      throw new Error("dimensions must use distinct columns");
    }
    this.validateColumns(dimensionColumns, object.columns);
    const condition = this.buildWhere(where, object.columns);
    const boundedLimit = Number(limit);
    if (!Number.isInteger(boundedLimit) || boundedLimit < 1 || boundedLimit > 200) {
      throw new Error("limit must be an integer from 1 to 200");
    }
    const boundedOffset = Number(offset);
    if (!Number.isSafeInteger(boundedOffset) || boundedOffset < 0 || boundedOffset > 1_000_000) {
      throw new Error("offset must be an integer from 0 to 1000000");
    }
    const expressions = normalizedDimensions.map(({ column, mode }) => {
      const quoted = this.quotedIdentifier(column, "column");
      return mode === "presence"
        ? `CASE WHEN ${quoted} IS NULL THEN 'missing' ELSE 'present' END`
        : quoted;
    });
    const aliases = expressions.map((_, index) => `dimension_${index}`);
    const groupSql = expressions.join(", ");
    const fromSql = `FROM ${this.quotedIdentifier(objectName, "object")}${condition.sql}`;
    const sql = `SELECT ${expressions.map((expression, index) => `${expression} AS \`${aliases[index]}\``).join(", ")}, COUNT(*) AS aggregate_count ${fromSql} GROUP BY ${groupSql} ORDER BY aggregate_count DESC, ${aliases.map((alias) => `\`${alias}\` ASC`).join(", ")} LIMIT ? OFFSET ?`;
    const database = this.requireReady();
    database.exec("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    try {
      const totalRow = database.prepare(
        `SELECT COUNT(*) AS aggregate_count ${fromSql}`,
      ).get(...condition.values);
      const bucketCountRow = database.prepare(
        `SELECT COUNT(*) AS aggregate_count FROM (SELECT 1 ${fromSql} GROUP BY ${groupSql}) AS aggregate_buckets`,
      ).get(...condition.values);
      const fetched = database.prepare(sql)
        .all(...condition.values, boundedLimit + 1, boundedOffset)
        .map(serializable);
      const capturedAtUtc = new Date().toISOString();
      database.exec("COMMIT");
      const hasMore = fetched.length > boundedLimit;
      const rows = fetched.slice(0, boundedLimit);
      const totalCount = Number(totalRow?.aggregate_count ?? 0);
      const totalBucketCount = Number(bucketCountRow?.aggregate_count ?? 0);
      if (!Number.isSafeInteger(totalCount) || !Number.isSafeInteger(totalBucketCount)) {
        throw new Error("Aggregate counts exceed the supported safe-integer range");
      }
      const buckets = rows.map((row) => ({
        values: Object.fromEntries(normalizedDimensions.map(({ column }, index) => (
          [column, row[aliases[index]]]
        ))),
        count: Number(row.aggregate_count),
      }));
      if (buckets.some(({ count }) => !Number.isSafeInteger(count))) {
        throw new Error("An aggregate bucket count exceeds the supported safe-integer range");
      }
      return {
        objectName,
        dimensions: normalizedDimensions,
        where: serializable(where),
        capturedAtUtc,
        totalCount,
        totalBucketCount,
        returnedBucketCount: buckets.length,
        limit: boundedLimit,
        offset: boundedOffset,
        hasMore,
        nextOffset: hasMore ? boundedOffset + buckets.length : null,
        exhaustive: boundedOffset === 0 && !hasMore,
        buckets,
      };
    } catch (error) {
      try { database.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  write({ action, table, values = {}, where = {} }) {
    const object = this.objectInfo(table, { writable: true });
    const database = this.requireReady();
    let rows;
    database.exec("START TRANSACTION");
    try {
      if (action === "insert") {
        const entries = Object.entries(values);
        if (entries.length === 0) throw new Error("Insert requires values");
        this.validateColumns(entries.map(([column]) => column), object.columns);
        const sql = `INSERT INTO ${this.quotedIdentifier(table, "table")} (${entries.map(([column]) => this.quotedIdentifier(column, "column")).join(", ")}) VALUES (${entries.map(() => "?").join(", ")}) RETURNING *`;
        rows = database.prepare(sql).all(...entries.map(([, value]) => normalizeValue(value)));
      } else {
        if (!where || Object.keys(where).length === 0) throw new Error(`${action} requires a nonempty where object`);
        const condition = this.buildWhere(where, object.columns);
        if (action === "update") {
          const entries = Object.entries(values);
          if (entries.length === 0) throw new Error("Update requires values");
          this.validateColumns(entries.map(([column]) => column), object.columns);
          const set = entries.map(([column]) => `${this.quotedIdentifier(column, "column")} = ?`).join(", ");
          rows = database.prepare(`UPDATE ${this.quotedIdentifier(table, "table")} SET ${set}${condition.sql} RETURNING *`)
            .all(...entries.map(([, value]) => normalizeValue(value)), ...condition.values);
        } else if (action === "delete") {
          rows = database.prepare(`DELETE FROM ${this.quotedIdentifier(table, "table")}${condition.sql} RETURNING *`).all(...condition.values);
        } else {
          throw new Error(`Unsupported database action: ${action}`);
        }
      }
      database.exec("COMMIT");
      return { action, table, affectedRows: rows.length, rows: rows.map(serializable) };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}

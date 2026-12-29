# Chapeaux Fous MariaDB migrations

`migrations.sql` is the incremental migration ledger. Add each migration block
directly below its header, newest first. The runner validates that layout and
applies pending blocks oldest first. `mariadb/0001-baseline.sql` currently
bootstraps schema 69. Fresh installations must run the migration runner to
apply the person-isolation conversion and subsequent migrations.

`database_meta.schema_version` is the durable completion marker. The runner
updates it only after every SQL statement in a block and the migration's
integrity checks succeed. Applied blocks remain in the ledger and are skipped
on later runs. Versions are immutable after application, and pending versions
must be sequential with no gaps.

## Version 88: Quoted character icons

Adds the **Use quoted text as the icon** setting to the account-scoped
cast. Existing characters keep their linked image and start with the setting
turned off. The table change takes a metadata lock and can scan existing rows.

With Agent writers stopped and a verified recoverable backup, run
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate`
on the server. Use `npm run db:verify` to verify version 88. If interrupted,
keep writers stopped and rerun. Publish the updated RunPod CPU worker for
quoted caption popups in exported video.

## Version 85: Agent Director storytelling

Creates the account-scoped show registries and immutable script revisions.
The additive tables and views take brief metadata locks on their referenced
Library and Files tables. Music marks use existing file-scoped metadata tracks.

With a verified recoverable backup, run the migration on the server with
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 npm run db:migrate` and then run
`npm run db:verify`. The block can be rerun after partial DDL. Publish the
updated RunPod CPU worker before using the new story render action.

## Version 84: Library tag descriptions

Adds an optional description to each Library tag and exposes it in the
person-scoped tag view. Existing tags and assignments are preserved. Passage
search uses the existing speech-track text index and word timings.

With Agent writers stopped and a verified backup, run
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate`
followed by `npm run db:verify`. If interrupted, keep writers stopped and rerun.

## Version 83: Content Library medium, tags, and video length

Adds the item's medium, a nullable video duration in milliseconds, and
account-scoped Library tag definitions and assignments. Backfills the medium
from the old type, with primary-file metadata as the fallback for `other`.
Copies promo and personal types to corresponding tags. The old tutorial
default produces no tag. The old column is retained for compatibility.
Known primary-video durations are read from Files without copying them.
Existing promoted clips with saved start and end times get their clip duration.

With Agent writers stopped and a verified backup, run
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate`
followed by `npm run db:verify`. If interrupted, keep writers stopped and rerun.
This migration locks catalog tables while altering them and only reads file metadata.
The corrected migration updates the Network trigger before either data backfill.
If an earlier copy stopped with `CHECK OPTION failed` on
`object_relationship_edge_index`, install the corrected migration file and
rerun version 83 with writers stopped. The initial ALTER may already have
committed. The corrected migration reuses those columns and constraints.

## Version 82: Pin individual to-dos to the weekly paper

Adds the default-false `todo_personal.daily_paper_pinned` preference and
exposes it through the person-scoped task view. Drops the former group pin
column and its check constraint. Existing tasks and groups are preserved, old
group pins are discarded, and every task starts unpinned.

Stop Agent writers and verify a recoverable backup. Run
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate`
on the server. Table alterations and view replacements take metadata locks.
If interrupted, keep writers stopped and rerun the migration. Run
`npm run db:verify` before starting the matching application.

## Version 80: Metadata track update ownership

Adds the missing ownership trigger on updates to `p_metadata_tracks`.
The trigger preserves the row's account owner. Existing rows and files
are preserved.

With Agent writers stopped and a verified backup, run
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate`
and then `npm run db:verify`. If interrupted, keep writers stopped and rerun
the migration. Trigger creation takes a metadata lock on the track table.

## Version 79: Director metadata tracks

Adds the person-scoped `metadata_tracks` catalog and search index and the
`source_audio` Library file role. Each track belongs to exactly one Library
item or stored file. Existing Files rows, objects, and attachments are
preserved. The migration creates no tracks from existing files.

Stop Agent writers and verify a recoverable backup before applying the
migration. The file-role alteration and view replacement take metadata
locks. Rerun the block after an interruption with writers still stopped.
Run `npm run db:verify` before restarting the matching application.

## Version 78: Retire native payments

Drops the four Agent payment and invoice tables and their person-scoped views.
Removes to-do pricing columns and the three invoice relationships from the
Network. The migration preserves task records, contacts, file records and
bytes, non-invoice relationships, and historical activity receipts.

Stop Agent writers and verify a recoverable database backup before applying the
migration. Table and view changes take metadata locks, and narrowing the enum
may rebuild the Network index table. Run
`SLAYER_MIGRATION_BACKUP_CONFIRMED=1 SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate`
and then `npm run db:verify` before starting the matching application. After
an interruption, keep writers stopped and rerun the migration. Use the backup
to recover retired records if needed.

## Version 77: Library video sources and lineage

Adds the person-scoped `content_files_join` catalog links, a nullable
same-person parent link on Library items, and the nullable UTF-8 `LONGTEXT`
Director plan column. Existing primary-file links are copied as `primary`
roles. Files, file locators, and assigned sequences are preserved. The Network
index keeps a single edge per content/file pair and exposes promoted clips in
both directions. Originals with enrolled shorts are protected from deletion.

Apply with Agent stopped and a verified database backup. Table alterations,
view replacement, and trigger replacement take metadata locks. The backfill
reads and writes catalog rows only. Keep writers stopped and replay the
migration after an interrupted DDL commit. Run `npm run db:verify` before
restarting the matching app and uploading recordings.

## Version 76: File storage locators

Adds the storage provider, bucket, and purge timestamp to the existing
person-owned file records. Existing records default to local storage. The
person-scoped `files` view remains the only application catalog surface.
This migration only updates metadata structure.

Apply with Agent stopped and a verified database backup. The table
alteration and view replacement take metadata locks. If interrupted, keep
Agent stopped and rerun the replayable migration before verification and
restart. Use the usual `SLAYER_MIGRATION_BACKUP_CONFIRMED=1
SLAYER_MIGRATION_WRITERS_STOPPED=1 npm run db:migrate` command and verify
with `npm run db:verify`.

## Version 75: Journal number or text

Allows a personal journal entry to contain text, a numeric value, or both, while
rejecting entries that contain neither. Apply with Agent stopped because the
matching application may write null `content_text`. The physical table alteration
takes a metadata lock and may briefly rebuild the table. If interrupted, keep
Agent stopped and rerun the replayable migration before verification and restart.

## Version 74: Native Time v3 correspondence

Adds the `timev3` correspondence medium and `timev3_person` contact-method
kind to the existing person-owned tables. An approved native recipient remains
an ordinary contact; its Time v3 method stores the target person id. No table or
first-class object is introduced.

Apply with Agent stopped. The three enum-only physical table alterations take
metadata locks. If interrupted, keep Agent stopped and rerun the complete
replayable migration before verification and restart.

## Version 73: Calendar-event milestones

Adds nullable `milestone_mode` and `milestone_anchor` columns to the existing
person-owned calendar-event table and refreshes its filtered logical view. A
null pair omits an event from the Calendar milestone strip; a populated pair
selects countdown, count-up, or automatic display anchored to the event start
or end. The constraint rejects partial configuration and end anchors on events
without an end. No new table or first-class object is introduced.

Apply with Agent stopped because the matching application requires schema 73.
The physical table alteration and logical view replacement take metadata locks.
If interrupted, keep Agent stopped and rerun the complete replayable migration
before verification and restart.

## Version 72: Short person-table prefix

Renames the physical person-owned tables from `person_data_<table>` to the
shorter `p_<table>` form. The original domain names remain the filtered views
used by application SQL, because MariaDB does not apply row filtering merely
because a `person_id` column exists. No domain data or ownership value changes.

Apply with Agent stopped. This coordinated rename replaces the person and
derived views around the table rename; restore the schema-71 backup if the DDL
fails before completion.

## Version 71: Person-scoped activity indexes

Marks the session person selector deterministic for the duration of each SQL
statement and adds physical activity-ledger indexes beginning with `person_id`
for turn, event-type, and operation reads. These indexes allow MariaDB to merge
the schema-70 person view while keeping request-feed, trace, and model-usage
queries bounded to the selected person.

Apply with Agent stopped. Building the indexes reads the complete activity
ledger and may take time on a large history. Each index statement is replayable;
after an interruption, keep Agent stopped and rerun the migration before
verification and restart.

## Version 70: Direct person data isolation

Assigns every existing private Agent row to person `1`, then converts all 47
domain tables into `person_data_<table>` physical tables with direct
`person_id` ownership. Same-named `MERGE` views filter every ordinary read and
write through the MariaDB session's selected person. Insert/update triggers,
person-prefixed unique keys, and composite foreign keys preserve ownership and
prevent cross-person relationships. `database_meta` remains global schema
metadata.

This is a writer-downtime migration and its DDL is not transactionally
rollbackable. Before running it, stop Agent, make and verify a recoverable
backup of the Agent database, confirm the identity database is initialized and
contains no people, and set `SLAYER_LEGACY_PERSON_ID=1`. If any migration step
fails, keep Agent stopped. If all person-owned physical tables and logical
views were installed, rerunning the corrected migration repairs the
foreign-key and derived-view phase in place. The runner reports that repair
explicitly. A failure before that complete structural stage still requires the
pre-migration backup. Never start Agent against a partially converted schema.

With the service stopped and backup confirmed, run:

```bash
SLAYER_MIGRATION_BACKUP_CONFIRMED=1 \
SLAYER_MIGRATION_WRITERS_STOPPED=1 \
npm run db:migrate
npm run db:verify
npm run identity:verify
```

After verification, configure `TIMEV3_AUTH_INITIAL_OWNER_EMAIL` with the
existing owner's email and enable Auth. That email must complete the first
registration and therefore receives person `1`; subsequent registration is
public.

## Version 69: Draft content default and unlisted status

Changes the default lifecycle for newly created Content Library items from
`published` to `draft` and renames `uploaded_unlisted` to `unlisted`. Existing
`uploaded_unlisted` rows retain their lifecycle meaning under the shorter name;
all other item data and statuses remain unchanged.

Apply with writers stopped because the application validators, agent tool
schemas, web editor, and MariaDB enum must switch together. The migration first
widens the enum, rewrites only the renamed status, and then narrows the enum,
so the complete block can be replayed after a partial MariaDB DDL commit.

## Version 68: Remove calendar-event/to-do links

Deletes the two derived object-network edge kinds, drops the authoritative
`calendar_events_todo_join` table and its maintenance triggers, narrows the
relationship-type enum, and rebuilds the canonical relationship source without
that relationship. Calendar events, personal to-dos, calendar routines, and
every other relationship remain intact.

Apply with writers stopped and a verified backup. Existing calendar-event/to-do
link rows are intentionally deleted and can be recovered only from that backup.
MariaDB DDL commits implicitly; after a partial failure keep writers stopped,
replay the complete idempotent block, and run `npm run db:verify` before restart.

## Version 67: Compact first-class object adjacency

Replaces the wide, bidirectionally duplicated relationship projection with one
canonical existence row containing only a reviewed relationship `ENUM` and two
local numeric endpoint IDs. Its primary and reverse keys preserve fast one-hop
lookup from either endpoint. Relationship types fix their ordered first-class
endpoint types; specialized domain-owned relationships use distinct enum values
so the shared network preserves removal rules without copied qualifiers.

The rebuild source now includes only relationships between interactive
first-class native objects. Correspondence participants, email mailbox
membership, activity-event file links, tags, contact methods, and other
non-network facts remain solely in their authoritative domains. `DISTINCT`
collapses multiple authoritative facts that imply the same logical connection,
and maintenance triggers recheck the compact source before removing such an
existence row. Verification compares only the exact three-column tuple set.

Apply with writers stopped and a verified backup. The migration drops the
derived version-65 table, immediately removing its copied payload and indexes,
then rebuilds the much smaller derived index. No authoritative domain or
relationship row is changed. MariaDB DDL commits implicitly; after a partial
failure keep writers stopped and replay the complete idempotent block before
verification and restart.

## Version 66: Store JSON-shaped values as text

Removes every MariaDB JSON-validity constraint, changes the five columns that
used MariaDB's `JSON` alias to explicit UTF-8 `LONGTEXT`, and preserves the
independent size limit on video-script plans. JSON serialization, parsing, and
schema validation remain application responsibilities. SQL may still extract
known fields from JSON-shaped text where that supports a bounded read, but the
database no longer certifies JSON syntax on writes or reads.

Apply with writers stopped because the migration changes columns and
constraints on active application tables. Each `ALTER TABLE` takes a metadata
lock. MariaDB implements its `JSON` alias as `LONGTEXT`, so the type changes are
storage-compatible and do not intentionally rewrite stored values. Every DDL
operation is guarded or idempotent; after a partial implicit commit, keep
writers stopped, replay the complete migration, and run `npm run db:verify`
before restart.

## Version 65: Indexed object relationship projection

Adds `object_relationship_edge_index`, populates it from the complete canonical
relationship computation, and redirects the existing read-only
`object_relationship_edges` consumer view to that indexed table. The former
full computation remains available as `object_relationship_edges_source` for
rebuild and parity verification. Database triggers maintain both directed edge
rows in the same transaction as every authoritative relationship-source
insert, update, or delete, while endpoint cleanup covers foreign-key cascades.
The owning domain tables and tools remain authoritative.

Apply with writers stopped and a verified backup. Initial population reads all
relationship sources and writes two derived rows per canonical relationship;
on the current correspondence volume this is expected to be the long-running
part. Migration replay deletes and rebuilds only the derived index and safely
recreates its views and triggers. The runner compares the final index with the
canonical source before recording schema version 65. Do not start the matching
application unless that parity check and `npm run db:verify` both succeed.

## Version 64: Content lifecycle and format vocabulary

Replaces the Content Library lifecycle with `draft`, `uploaded_unlisted`,
`published`, `unused`, and `obsolete`, and replaces its format vocabulary with
the eight medium-and-purpose values used by the application. Existing
`queued` rows become `draft`, and existing `active` rows become `published`.
Legacy tutorial formats become `video_tutorial`; legacy advertisement formats
become `video_promo`; `podcast` becomes `audio_personal`; `unknown` becomes
`other`; and `image`, `unused`, and `obsolete` retain their meanings.

Apply with writers stopped because the application validators, agent tool
schemas, web editor, and MariaDB enums must switch together. The migration
temporarily widens both enums before rewriting rows and narrowing them, making
the complete block replayable after a partial MariaDB DDL commit.

## Version 63: Retire to-do planning prompts

Drops `todo_personal.planning_prompt_text` and its check constraint, then
refreshes `open_todo_personal`. The matching application removes the field from
agent tools, web APIs, search, object cards, and the to-do editor. Existing
values are intentionally discarded; the task `text` field remains the complete
place for wording, instructions, and exact references.

Apply with writers stopped because the application and schema must stop using
the field together. The table alteration takes a metadata lock. Its destructive
clauses are guarded and the derived-view replacement is idempotent, so the
complete migration can be replayed after a partial MariaDB DDL commit.

## Version 61: Resumable bounded JMAP email baselines

Adds the clearly operational `jmap_email_sync_work` checkpoint table and
`jmap_email_sync_work_items` ID-only staging table. Full email imports now
commit every 100-message batch, retain only that batch's bodies in process
memory, and record the next JMAP query position in the same transaction. A
process restart therefore resumes the incomplete baseline instead of discarding
its work. The staging rows support final reply-link repair and safe stale-row
reconciliation without a giant `NOT IN` list.

Apply with writers stopped because the matching application reads both new
tables whenever it starts or resumes a full email baseline. The tables begin
empty, no correspondence is rewritten by the migration, and both guarded
creates can be replayed after a partial MariaDB DDL commit.

## Version 60: Persist JMAP mailbox membership

Adds the provider-owned JMAP mailbox snapshot and the many-to-many membership
between synchronized email correspondence and mailboxes. Correspondence also
retains the complete active JMAP keyword set so unread state is not inferred
from folder placement. The object-network projection exposes mailbox
membership without making the local mirror authoritative.

Apply with writers stopped because email synchronization requires both new
tables and the keyword column. The migration clears the old email state cursor:
the pre-version-60 importer could mark a truncated 500-message import complete,
so the next explicit email sync must establish a full baseline before its state
can be trusted. Existing correspondence rows remain and are idempotently
refreshed by that sync.

## Version 59: Retire Check-in and calendar planning prompts

Drops `catch_up_questions` and its data, removes calendar-event and
calendar-routine planning prompt columns, and removes Check-in edges from the
object-network projection. Journal tracker schedules remain in
`journal2_trackers` and are now owned directly by Journal scheduling.

Apply with writers stopped because the matching application no longer reads the
retired table or columns. The migration intentionally discards Check-in data.
Its guarded destructive DDL and derived-view replacement can be replayed after
a partial MariaDB DDL commit.

## Version 58: Android contact source aliases

Adds the authoritative mapping from every synchronized Android contact identity
to its canonical contact, including the latest observed name fields and Android
modification instant. Exact source identity is resolved before phone/email
matching. A newer Android observation may update canonical name fields, while a
late older-phone observation remains recorded without overwriting a newer name.

Apply with writers stopped because the contact importer requires the table.
The migration creates an empty table and does not rewrite existing contacts.
Its guarded creation is replayable after a partial MariaDB DDL commit.

## Version 57: Cross-device correspondence aliases

Adds one nullable conservative deduplication fingerprint to canonical
correspondence and a sparse alias table for second and later Android source
identities. The first phone identity remains on `correspondence`; an alias row
is created only when one unambiguous SMS, MMS, or call already exists from a
different device. Ambiguous candidates remain separate. Existing phone rows
receive their fingerprints inside the next explicit foreground phone-sync
transaction rather than during the DDL migration.

Apply with writers stopped because the matching application requires schema
version 57. `ALTER TABLE` takes a metadata lock and builds a secondary index;
the new alias table is empty. Every DDL clause is guarded so a partial MariaDB
commit can be inspected and the complete migration replayed before writers are
restarted.

## Version 56: Explicit Library sequencing

Adds `content_groups.uses_sequence` as the authoritative automatic-numbering
setting for Library groups. Existing groups that already contain numbered
items are backfilled to enabled; all other groups remain disabled. Disabling
the setting preserves existing item numbers, while enabling it numbers existing
unnumbered items and causes later ordinary saves without a number to receive
the next group-local value.

Apply with writers stopped so the schema and application switch from inferred
to explicit sequencing together. The nullable guarded add and null-only
backfill make the migration replayable after a partial MariaDB DDL commit.

## Version 55: Physical Things object family

Adds authoritative `physical_item_groups` and `physical_items` tables plus
four constrained many-to-many joins from physical items to personal to-dos,
content-library items, durable files, and contacts. It replaces the read-only
`object_relationship_edges` definition so those joins and physical-item group
membership appear as typed, bidirectional edges without becoming a write path.

The matching application requires schema version 55. Apply with writers
stopped because the new Things tools and object reads require all six tables
and the expanded view together. MariaDB DDL commits implicitly; all table
creates are guarded and the view replacement is idempotent, so keep writers
stopped and replay the complete migration after a partial commit. Confirm a
recoverable backup before applying it even though no existing rows are changed.

## Version 54: Unified object relationship edges

Adds `object_relationship_edges`, a read-only non-materialized view that emits
each curated native relationship in both directions. It covers all eleven
physical `_join` tables and the direct foreign-key relationships used by the
interactive object network. Typed endpoints, relationship family and qualifier,
source table and key, ordering, timestamps, and domain attributes remain visible
without copying relationship rows or becoming a write path.

The matching application requires schema version 54. Writer downtime is not
required for this additive view, though deployment must still migrate before
starting the matching application. Replaying the guarded `CREATE OR REPLACE
VIEW` statement restores the reviewed definition after a partial DDL commit.

## Version 53: Finish relationship join-table names

Renames `payment_invoice_line_receipts` to
`payment_invoice_line_receipts_join` and `correspondence_participants` to
`correspondence_participants_join`. The rename preserves every relationship
row, index, check, and foreign key; it does not add the deferred correspondence
mutation tools.

The matching application requires schema version 53. Apply with writers
stopped because payment and correspondence readers must switch table names with
the schema. MariaDB DDL commits implicitly; after a partial failure, keep
writers stopped and replay the guarded migration.

## Version 52: Attach receipts to invoice lines

Adds a payment-owned association from each invoice line to at most one durable
receipt file while allowing the same receipt to support several lines. The
relationship freezes the customer-facing label, MIME type, and SHA-256 used by
the prepared preview. Generated local invoice PDFs append each distinct receipt
once and identify the supported line positions.

The matching application requires schema version 52. Apply with writers stopped
because payment readers, writers, preview digests, and PDF generation must switch
together. The new empty table is additive and safe to replay after a partial DDL
commit.

## Version 51: Allow incomplete invoice drafts

Allows prepared local invoice drafts to omit the payer and due date and to keep
line prices at zero. Sending remains the enforcement boundary for complete
customer, due-date, and positive-price data.

The matching application requires schema version 51. Apply with writers
stopped because invoice readers and writers must switch together. MariaDB DDL
commits implicitly; keep writers stopped and replay the guarded migration after
a partial failure.

## Version 50: Pin to-do groups to the daily paper

Adds the default-false `todo_groups.daily_paper_pinned` preference. A pinned
active group and its open tasks appear on every daily-paper PDF; the group also
appears when it is empty. The preference belongs to the group, not to
individual to-dos.

The matching application requires schema version 50. This additive migration
does not require writer downtime. Its guarded column and constraint additions
are safe to replay after a partial MariaDB DDL commit.

## Version 49: Join to-dos to library content

Adds `todo_content_join` as the authoritative many-to-many relationship between
personal to-do items and content-library items. Each pair is unique, both
directions are indexed, and deleting either parent removes only the dependent
association row.

The matching application requires schema version 49. This additive migration
does not require writer downtime and is safe to replay after a partial MariaDB
DDL commit.

## Version 48: Remove interaction guides

Permanently removes the retired briefing subsystem's two owning tables,
`interaction_guide_steps` and `interaction_guides`, including every stored
step contract, current answer, and progress value. It also removes the
`todo_personal.interaction_guide_id` link and its foreign key. The shared
`activity_events` ledger is retained as literal historical trace.

The matching application requires schema version 48. Apply with writers
stopped and a confirmed recoverable backup. MariaDB DDL commits implicitly;
after a partial failure, keep writers stopped and rerun the guarded migration
to finish removing the obsolete objects. Restoring the pre-migration backup is
the only way to recover the deleted briefing data.

## Version 47: Billable to-dos and Stripe invoices

Adds an optional positive amount and ISO currency pair to native to-dos, plus
native payment-provider, invoice, and invoice-line tables. Invoice lines may
either reference a to-do or be entered manually; both retain immutable
descriptions and prices after preparation. Stripe identifiers
and synchronized state are stored, but credentials remain environment-only.

The matching application requires schema version 47. Apply this migration with
writers stopped and a confirmed recoverable backup. It is additive and safe to
replay after partial MariaDB DDL commits; verification requires all three
payment tables, both priced-to-do columns, and their foreign-key relationships.

## Version 46: Numbered Journal table levels

Renames `journal_groups` to `journal1_groups`, `trackers` to
`journal2_trackers`, and `journal_entries` to `journal3_entries`. These are
table-only renames: IDs, rows, columns, indexes, and foreign keys are retained.
The three Journal triggers are recreated with reads of the new table names;
their guard behavior and stable trigger names remain the same. Historical
migration blocks and activity receipts keep their original names.

The version 46 application requires schema version 46. Apply this migration with
writers stopped and a confirmed recoverable backup, using the operator sequence
below. A partial DDL commit can be resumed by replaying version 46 while
writers remain stopped. Verification checks that the old tables are absent,
the new tables and relationships exist, and the three guards read the new tables.

Every block must use these exact boundary markers:

```sql
-- migration 0032: short-description
-- writer downtime: required or not required; explain why.
-- locking: describe metadata locks, table rebuilds, or long-running work.
-- recovery: explain how to inspect, resume, or restore after partial commit.

-- SQL statements

-- end migration 0032
```

MariaDB DDL can implicitly commit, so a failed multi-statement migration is not
automatically rolled back. Order additive work first, populate and validate
data before stricter constraints, make safe replay explicit, and keep database
writers stopped after a failure until the committed state has been inspected.

## Version 44: Consistent join table names

Renames four relationship tables while preserving their rows, columns, indexes,
and foreign keys:

- `activity_event_files` → `activity_event_files_join`
- `calendar_event_contacts` → `calendar_event_contacts_join`
- `video_script_sources` → `video_script_sources_join`
- `correspondence_files` → `correspondence_files_join`

Index and constraint names retain their existing identities. Parent-table
comments referencing these tables are updated. Historical migration blocks and
activity receipts remain literal records of the earlier names.

The matching application requires schema version 45. Apply during approved
writer downtime using the operator sequence below. Each rename is replayable
after a partial commit; an existing destination is never overwritten. Run
`npm run db:verify` before starting the matching application.

## Production operator sequence

Run the migration only after creating and testing a current recoverable dump.
The confirmation variables are assertions by the operator; the script does not
create a backup or stop the service itself.

```bash
cd /home/nate/code/agent-chapeaux-fous

systemctl --user stop agent-slayer.service

# Create a current mariadb-dump and prove it can be restored before continuing.

export SLAYER_MIGRATION_BACKUP_CONFIRMED=1
export SLAYER_MIGRATION_WRITERS_STOPPED=1
npm run db:migrate
unset SLAYER_MIGRATION_BACKUP_CONFIRMED SLAYER_MIGRATION_WRITERS_STOPPED

npm run db:verify
npm test

systemctl --user start agent-slayer.service
systemctl --user status agent-slayer.service --no-pager
```

Do not restart the service when migration or verification fails. If no
migrations are pending, `npm run db:migrate` is a read-only integrity check and
does not require the confirmation variables.

## Version 45: Final correspondence and JMAP state

Repairs databases that had already recorded versions 43 and 44 before the
one-body correspondence design and JMAP cursor were finalized. Because the
owner confirmed that the correspondence family is empty, the migration safely
drops and recreates that family in the authoritative shape: one canonical HTML
`body`, no `body_format`, nullable `internet_message_id`, the unchanged single
participants table, and the three-column `jmap_email_sync_state` table.

This is a forward migration rather than another rewrite of an already-applied
migration. Keep writers stopped and replay the complete block after any partial
DDL commit.

## Version 43: Native UTC instants and unified correspondence

Converts every repository column that represents an actual instant to MariaDB
`DATETIME(3)`. Existing canonical UTC values are normalized before each column
change, and the runtime keeps UTC at the connection boundary while returning
canonical ISO-8601 `Z` strings to existing application code.

The correspondence family is deliberately dropped and recreated because the
owner confirmed that those tables contain no data. Its final vocabulary covers
email, SMS, MMS, RCS, iMessage, WhatsApp, other chat, calls, and voicemail.
Calls are ordinary timeline rows whose disposition is exactly `answered` or
`missed`; message delivery state is separate from retained provider status.
Participants preserve the observed sender and recipients for each message or
call without promising group-thread reconstruction. Each message body is stored
once as canonical renderable HTML in `body`; plain-text-only sources are escaped
and converted to simple HTML during import. Email rows may retain the primary
Internet Message-ID in `internet_message_id` for cross-provider deduplication
and reply matching. `jmap_email_sync_state` stores one opaque incremental Email
state per source account and advances only after the corresponding imports have
been stored durably. The existing single `correspondence_participants` table
continues to hold all observed senders and recipients.

This migration requires stopped writers and a verified backup. Its broad type
changes take metadata locks and may rebuild populated tables. If interrupted,
leave writers stopped and replay the whole block; the empty correspondence
family will be recreated again, while the other normalizations and type changes
are idempotent.

## Version 42: Retire the unplanned to-do status

Converts every existing `unplanned` personal to-do to `todo`, removes
`unplanned` from the authoritative status enum, and updates the derived
`open_todo_personal` view. No task or event association is deleted. This
migration requires writer downtime because the application and enum contract
must change together.

## Version 41: Restore the catch-up source check

Restores `catch_up_one_source`, which version 40 intended to replace after
removing task-derived catch-up questions. MariaDB can evaluate `ADD CONSTRAINT
IF NOT EXISTS` against the state before other actions in the same `ALTER TABLE`;
the original constraint was therefore dropped while its replacement was
skipped. Version 41 performs the guarded drop and unconditional add in separate
statements and verifies that the final constraint exists. Keep writers stopped
while this repair is applied.

## Versions 39–40: Calendar-owned time and calendar routines

Version 39 additively creates `calendar_routines` and
`calendar_events_todo_join`, adds generated-occurrence identity to
`calendar_events`, and converts every existing scheduled to-do time and deadline
into a concrete linked calendar event. Deadlines become point events titled
`Due: <task text>`. Existing to-do routine definitions are copied to calendar
routines, including disabled state and recurrence timing. Calendar routines
generate events only; they never generate tasks.

Version 40 removes the legacy temporal and recurrence columns from
`todo_personal`, removes derived task catch-up questions, and drops
`todo_routines`. To-dos retain their text, group, status, completion history,
contacts, planning prompts, interaction guides, and source references. Apply
both versions during the same approved writer downtime. Do not start the new
application against the intermediate version 39 schema.

These migrations rewrite authoritative scheduling representation and remove
legacy columns. A current tested backup and stopped writers are required. After
version 39, inspect that every non-null legacy scheduled/deadline value has a
matching `calendar_events_todo_join` row before allowing version 40 to proceed.
The migration runner performs this integrity check automatically.

## Version 38: Remove legacy agent turn attempts

Drops `agent_turn_attempts` and permanently deletes its retained
previous-runtime correlation rows. The standalone Agent Slayer runtime never
reads or writes this table; current request history remains in
`activity_events` and is unaffected.

This block raised the application schema to version 38; the current application
requires version 43. Prepare a verified backup before running the migration.
Writer downtime is not required for this block because
the removed table has no current writer, though earlier pending migrations may
still require it. The guarded drop supports replay, and the migration verifies
that the table is absent before advancing the schema version.

## Version 37: Correspondence join tables

Adds `todo_correspondence_join` and `calendar_events_correspondence_join`.
Each stores the two linked IDs as a composite primary key and `created_at_utc`,
with a reverse message lookup index and cascading foreign keys on both IDs.
Deleting a parent removes its links, never the other parent. Calendar links
refer to the event record (the whole series for recurring events).

This migration adds empty tables without copying or importing messages. Linking
UI and model tools are separate work; the tables do not make provider emails
or text messages available as local correspondence automatically. Generic
database write permissions remain unchanged.

Version 37 introduced these tables. Replay retains existing links and validates
the table definitions before advancing the schema version.

## Version 35: Native database comments

This migration moves storage descriptions into MariaDB table and column
comments. It repeats the version 34 column definitions with COMMENT clauses;
rows, constraints, indexes, defaults, and generated expressions are preserved.
It requires writer downtime and uses ALGORITHM=INSTANT to refuse a table rebuild.
Generated-column descriptions remain SQL source comments: modifying those
columns even for a comment can require a table rebuild.
If the algorithm is refused, inspect the actual column definitions for drift;
do not remove the guard to force the migration through. Rerunning after a partial
DDL commit safely sets the same comments again. Restore prior comments from the
backup if their previous text must be recovered.

The matching application requires schema version 35 and removes the schema
compiler dependency and generated semantic file. Pull the application, install
its locked dependencies, apply migrations, and run `npm run db:verify` before
starting it. There is no semantic synchronization step. If a previous server
sync left the formerly tracked JSON locally modified, preserve that file outside
the checkout or stash it before pulling; inspect any local authored notes before
discarding the saved copy. Do not reapply old generated mechanics after upgrade.

Table/column comments in the baseline and migration ledger own storage prose.
Longer notes and view descriptions are SQL source comments. Tool execution
instructions and input/output schemas own model-facing behavior and meanings.
Legacy keyword and synonym notes are retained beside the SQL definitions;
compiler fingerprints, timestamps, and routing weights are intentionally retired.

The comment migration uses MariaDB [COMMENT clauses and ALTER TABLE](https://mariadb.com/docs/server/reference/sql-statements/data-definition/alter/alter-table); column definitions must be retained when using MODIFY.

## Version 34: Contact tag join table

Version 34 renames `record_tags` to `contacts_tags_join` and drops `record_links`
with its contents. The rename preserves every tag assignment, timestamp, column,
index, and foreign key. It retains `record_type` and `record_id`; converting
those legacy columns into a contact foreign key is a separate schema change.
The existing index and constraint names also remain intact.

Apply this migration and the matching application during approved writer
downtime using the operator sequence above. The application requires schema
version 34. Verify before starting writers.
If the rename commits before the migration finishes, rerunning skips that
rename and completes the drop. An existing destination is never overwritten.

## Version 33: Remove unused notes

Version 33 drops the standalone `notes` table and its contents. Personal writing
uses the existing Journal feature and `journal_entries.content_text`. Journal
entries, trackers, contact notes, and historical activity receipts are unchanged.
That application version requires schema version 33.

This block does not require writer downtime because no application feature
reads or writes `notes`. Create and test a recoverable backup as above, then run
`npm run db:migrate` with `SLAYER_MIGRATION_BACKUP_CONFIRMED=1`, run `npm run db:verify`. Do not assert that writers were
stopped when applying this block online. Earlier pending migrations may still
require the downtime described in their own blocks.

The drop is replayable if it commits before the version marker advances.
Recovering discarded notes requires restoring them from the verified backup.

## Version 32: Journal

Version 32 renames the personal journal tables, primary-key columns, tracker
group reference, indexes, constraints, and triggers. It retains existing entry
and tracker IDs, content, timestamps, import provenance, and source-event links.
Historical activity receipts remain literal records of the tools originally
called and are not rewritten.

Deploy this migration and the matching Journal application together during the
approved writer downtime. That application version requires schema version 32
and uses
`journal_add`, `journal_import`, `journal_list`, `journal_update`,
`journal.active_trackers`, `/api/journal-trackers`, and `/api/journal-entries`.
Verify the migrated database before starting the application.

If an earlier attempt stopped with `log_entries_event` and
`log_entries_tracker` still present on `journal_entries`, keep writers stopped
and rerun migration 0032 with the corrected ledger. It explicitly drops both
legacy and replacement foreign keys before recreating the replacements in
separate statements, addressing [MariaDB MDEV-32270](https://jira.mariadb.org/browse/MDEV-32270).
The runner records version 32 only after integrity checks pass; do not advance
the version manually. Then run `db:verify`
before starting the application.

Trigger bodies use prepared SQL so the ledger retains complete compound
statements with the existing statement splitter. This is supported by the
MariaDB 10.11 baseline target; see the [MariaDB PREPARE documentation](https://mariadb.com/docs/server/reference/sql-statements/prepared-statements/prepare-statement).

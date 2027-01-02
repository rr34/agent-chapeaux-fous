-- Chapeaux Fous MariaDB migration ledger.
--
-- Add new migrations directly below this header, newest first. The runner
-- validates newest-first file order and applies pending migrations oldest
-- first. database_meta.schema_version is the durable completion marker, and
-- migration versions are immutable once applied.
--
-- Applied blocks remain in this ledger. Pending versions must begin at the
-- database's next schema version and remain sequential and contiguous.
--
-- Every new block must document writer downtime, locking/long-running
-- behavior, and recovery after a partial MariaDB DDL commit.
--
-- Marker format:
--   -- migration 0032: short-description
--   <schema and data SQL>
--   -- end migration 0032

-- migration 0091: library-medium
-- writer downtime: required while changing the Content Library enum and scoped view.
-- locking: the table changes and view replacement take metadata locks.
-- recovery: keep writers stopped and rerun after any partial DDL commit.

ALTER TABLE p_content_items MODIFY COLUMN medium
  ENUM('video', 'audio', 'image', 'text', 'unknown', 'other') NOT NULL DEFAULT 'other'
  COMMENT 'Medium of the Library item, including drafts and items without a local file.';

UPDATE p_content_items SET medium = 'other' WHERE medium IN ('text', 'unknown');

ALTER TABLE p_content_items MODIFY COLUMN medium
  ENUM('video', 'audio', 'image', 'other') NOT NULL DEFAULT 'other'
  COMMENT 'Medium of the Library item, including drafts and items without a local file.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_items AS
SELECT content_id, content_group_id, sequence, medium, title, transcript, description,
       published_at_utc, content_host, content_status, content_url, relationship_to_user,
       creator_contact_id, personal_notes, external_id, primary_file_id, consumed_at_utc,
       source_event_id, created_at_utc, updated_at_utc, t3_ref_owner_c4fd0aae6bff8fbe,
       t3_ref_owner_3f3a11d804340523, t3_ref_owner_55a472634ba31d53, director_json, parent_content_id,
       video_duration_ms, clock_scene_edit_json
FROM p_content_items
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

ALTER TABLE p_content_items
  DROP INDEX IF EXISTS content_items_type_status,
  DROP COLUMN IF EXISTS content_type;

-- end migration 0091

-- migration 0090: reusable-source-audio
-- writer downtime: required while the Content Library vocabulary changes.
-- locking: the content table enum change and scoped view replacement take metadata locks.
-- recovery: rerun this block after any partial DDL commit.

ALTER TABLE p_content_items MODIFY COLUMN content_type
  ENUM('video_promo', 'video_personal', 'video_tutorial', 'audio_promo', 'audio_personal',
       'audio_tutorial', 'image', 'other', 'source_audio') NOT NULL DEFAULT 'video_tutorial'
  COMMENT 'Content medium and purpose. Source audio is a reusable audio recording for edited videos.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_items AS
SELECT content_id, content_group_id, sequence, content_type, title, transcript, description,
       published_at_utc, content_host, content_status, content_url, relationship_to_user,
       creator_contact_id, personal_notes, external_id, primary_file_id, consumed_at_utc,
       source_event_id, created_at_utc, updated_at_utc, t3_ref_owner_c4fd0aae6bff8fbe,
       t3_ref_owner_3f3a11d804340523, t3_ref_owner_55a472634ba31d53, director_json, parent_content_id,
       medium, video_duration_ms, clock_scene_edit_json
FROM p_content_items
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0090

-- migration 0089: clock-scene-sequences
-- writer downtime: required during the content table and scoped view update.
-- locking: the table alteration and view replacement take metadata locks.
-- recovery: rerun the block after any partial MariaDB DDL commit.

ALTER TABLE p_content_items
  ADD COLUMN IF NOT EXISTS clock_scene_edit_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL
    COMMENT 'Time V3 export reference, edit revision, and fixed crop and playback settings for a Clock Scene sequence.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_items AS
SELECT content_id, content_group_id, sequence, content_type, title, transcript, description,
       published_at_utc, content_host, content_status, content_url, relationship_to_user,
       creator_contact_id, personal_notes, external_id, primary_file_id, consumed_at_utc,
       source_event_id, created_at_utc, updated_at_utc, t3_ref_owner_c4fd0aae6bff8fbe,
       t3_ref_owner_3f3a11d804340523, t3_ref_owner_55a472634ba31d53, director_json, parent_content_id,
       medium, video_duration_ms, clock_scene_edit_json
FROM p_content_items
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0089

-- migration 0088: director-quoted-character-icons
-- writer downtime: required during the cast table and view update.
-- locking: the table alteration can scan existing rows and takes a metadata lock.
-- recovery: rerun the block after any partial DDL commit.

ALTER TABLE p_show_characters
  ADD COLUMN IF NOT EXISTS quote_icon TINYINT UNSIGNED NOT NULL DEFAULT 0
    COMMENT 'Show a character as quoted text even when an image icon is linked.',
  ADD CONSTRAINT IF NOT EXISTS show_characters_quote_icon_check CHECK (quote_icon IN (0, 1));

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW show_characters AS
SELECT entry_key, name, description, icon_file_id, aliases_json, archived, revision, quote_icon FROM p_show_characters
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0088

-- migration 0087: saved-agent-prompts
-- writer downtime: not required. Creates a new isolated table and scoped view.
-- locking: brief metadata locks on the new schema objects.
-- recovery: rerun the block. The starter prompt is inserted once for the initial owner.

CREATE TABLE IF NOT EXISTS p_saved_prompts (
  saved_prompt_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable ID of a saved composer prompt.',
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns this prompt.',
  title VARCHAR(150) NOT NULL COMMENT 'Name shown in the composer prompt list.',
  prompt_text LONGTEXT NOT NULL COMMENT 'Editable plain text inserted into an Agent request draft.',
  selected_objects_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL
    COMMENT 'JSON array of saved composer object references. Each reference is verified on request submission.',
  revision INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic concurrency version.',
  PRIMARY KEY (saved_prompt_id),
  UNIQUE KEY saved_prompts_owner_id (person_id, saved_prompt_id),
  UNIQUE KEY saved_prompts_owner_title (person_id, title),
  CONSTRAINT saved_prompts_selected_objects CHECK (JSON_VALID(selected_objects_json) AND JSON_TYPE(selected_objects_json) = 'ARRAY')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Account-owned reusable Agent composer drafts.';

CREATE OR REPLACE TRIGGER t3_person_insert_saved_prompts BEFORE INSERT ON p_saved_prompts
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

CREATE OR REPLACE TRIGGER t3_person_update_saved_prompts BEFORE UPDATE ON p_saved_prompts
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW saved_prompts AS
SELECT saved_prompt_id, title, prompt_text, selected_objects_json, revision FROM p_saved_prompts
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

SET @saved_prompts_previous_person_id = @timev3_person_id;
SET @timev3_person_id = 1;
INSERT INTO saved_prompts (title, prompt_text, selected_objects_json)
SELECT 'Find transcript passages',
  'Search recordings with source tag [any source tag] for matches to [the search words below] in [all Library groups].
Search words: [none specified].
Also consider these match tags: [none specified].

Use Content Library transcript search. Brackets mark editable values. An @ followed by a tag ID refers to that exact Library tag. Use each match tag’s keywords for retrieval and its brief to judge the evidence. Try related search words when useful.
Look for the strongest available payoff to each hook. If the payoff is partial or missing nearby, look later in the same recording. Explain what the payoff delivered and what remained unresolved. Give separated moments one suggestion with two labeled preview links. A useful hook can stand on its own when no payoff is found.
Recommend up to three suggestions with a short reason to watch. Use the returned preview links with In and Out points, or a jump link when only the start is verified. If one suggestion fits several tag briefs, list it once and briefly explain each fit. Mention any material search limits.',
  '[]'
WHERE NOT EXISTS (SELECT 1 FROM saved_prompts WHERE title = 'Find transcript passages');
SET @timev3_person_id = @saved_prompts_previous_person_id;
SET @saved_prompts_previous_person_id = NULL;

-- end migration 0087

-- migration 0086: structured-library-tag-briefs
-- writer downtime: required while widening the Library tag description column.
-- locking: the table alteration can rebuild the tag table and takes a metadata lock.
-- recovery: rerun this replayable alteration with writers stopped.

ALTER TABLE p_content_tags
  MODIFY COLUMN description LONGTEXT NULL
    COMMENT 'Library tag brief stored as JSON text with description, audience, hooks, payoffs, keywords and search_guidance. Older plain text is read as an overview.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_tags AS
SELECT tag_id, slug, label, created_at_utc, description FROM p_content_tags
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0086

-- migration 0085: director-storytelling
-- writer downtime: not required. Creates isolated tables, scoped views and insert triggers.
-- locking: creation takes brief metadata locks on referenced media and Library tables.
-- recovery: rerun this replayable block after any partial DDL commit.

CREATE TABLE IF NOT EXISTS p_show_characters (
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns this show character.',
  entry_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable identifier used by scripts.',
  name VARCHAR(150) NOT NULL COMMENT 'Current display name.',
  description VARCHAR(2000) NULL COMMENT 'User-written description.',
  icon_file_id BIGINT UNSIGNED NULL COMMENT 'Optional icon in Files. Retained render jobs snapshot the asset.',
  aliases_json LONGTEXT NOT NULL COMMENT 'Alternate names.',
  archived TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Hidden from new casts and retained for saved scripts.',
  revision INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic concurrency version.',
  PRIMARY KEY (person_id, entry_key),
  CONSTRAINT show_characters_aliases_json_check CHECK (JSON_VALID(aliases_json)),
  CONSTRAINT show_characters_archived_check CHECK (archived IN (0, 1)),
  CONSTRAINT show_characters_icon_fk FOREIGN KEY (person_id, icon_file_id) REFERENCES p_files (person_id, file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Reusable show characters.';

CREATE TABLE IF NOT EXISTS p_show_languages (
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns this show language.',
  entry_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable identifier used by scripts.',
  name VARCHAR(150) NOT NULL COMMENT 'Current display name.',
  description VARCHAR(2000) NULL COMMENT 'User-written description.',
  icon_file_id BIGINT UNSIGNED NULL COMMENT 'Optional icon in Files. Retained render jobs snapshot the asset.',
  aliases_json LONGTEXT NOT NULL COMMENT 'Alternate names.',
  archived TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Hidden from new casts and retained for saved scripts.',
  revision INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic concurrency version.',
  PRIMARY KEY (person_id, entry_key),
  CONSTRAINT show_languages_aliases_json_check CHECK (JSON_VALID(aliases_json)),
  CONSTRAINT show_languages_archived_check CHECK (archived IN (0, 1)),
  CONSTRAINT show_languages_icon_fk FOREIGN KEY (person_id, icon_file_id) REFERENCES p_files (person_id, file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Reusable show languages.';

CREATE TABLE IF NOT EXISTS p_show_channels (
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns this show channel.',
  entry_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable identifier used by scripts.',
  name VARCHAR(150) NOT NULL COMMENT 'Current display name.',
  description VARCHAR(2000) NULL COMMENT 'User-written description.',
  icon_file_id BIGINT UNSIGNED NULL COMMENT 'Optional icon in Files. Retained render jobs snapshot the asset.',
  aliases_json LONGTEXT NOT NULL COMMENT 'Alternate names.',
  archived TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Hidden from new casts and retained for saved scripts.',
  revision INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic concurrency version.',
  PRIMARY KEY (person_id, entry_key),
  CONSTRAINT show_channels_aliases_json_check CHECK (JSON_VALID(aliases_json)),
  CONSTRAINT show_channels_archived_check CHECK (archived IN (0, 1)),
  CONSTRAINT show_channels_icon_fk FOREIGN KEY (person_id, icon_file_id) REFERENCES p_files (person_id, file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Reusable show channels.';

CREATE TABLE IF NOT EXISTS p_show_scripts (
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns this script.',
  content_id BIGINT UNSIGNED NOT NULL COMMENT 'Stable Library item this script tells the story of.',
  revision INT UNSIGNED NOT NULL COMMENT 'Immutable revision number scoped to the Library item.',
  title VARCHAR(255) NOT NULL COMMENT 'Library title at the time of editing.',
  script_json LONGTEXT NOT NULL COMMENT 'Versioned six-field lines and script settings in elapsed milliseconds.',
  created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC time this revision was saved.',
  PRIMARY KEY (person_id, content_id, revision),
  CONSTRAINT show_scripts_script_json_check CHECK (JSON_VALID(script_json)),
  CONSTRAINT show_scripts_item_fk FOREIGN KEY (person_id, content_id) REFERENCES p_content_items (person_id, content_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Immutable Director storytelling scripts.';

CREATE OR REPLACE TRIGGER show_characters_person_bi BEFORE INSERT ON p_show_characters
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

CREATE OR REPLACE TRIGGER show_characters_person_bu BEFORE UPDATE ON p_show_characters
FOR EACH ROW SET NEW.person_id = OLD.person_id;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW show_characters AS
SELECT entry_key, name, description, icon_file_id, aliases_json, archived, revision FROM p_show_characters
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

CREATE OR REPLACE TRIGGER show_languages_person_bi BEFORE INSERT ON p_show_languages
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

CREATE OR REPLACE TRIGGER show_languages_person_bu BEFORE UPDATE ON p_show_languages
FOR EACH ROW SET NEW.person_id = OLD.person_id;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW show_languages AS
SELECT entry_key, name, description, icon_file_id, aliases_json, archived, revision FROM p_show_languages
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

CREATE OR REPLACE TRIGGER show_channels_person_bi BEFORE INSERT ON p_show_channels
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

CREATE OR REPLACE TRIGGER show_channels_person_bu BEFORE UPDATE ON p_show_channels
FOR EACH ROW SET NEW.person_id = OLD.person_id;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW show_channels AS
SELECT entry_key, name, description, icon_file_id, aliases_json, archived, revision FROM p_show_channels
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

CREATE OR REPLACE TRIGGER show_scripts_person_bi BEFORE INSERT ON p_show_scripts
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

CREATE OR REPLACE TRIGGER show_scripts_person_bu BEFORE UPDATE ON p_show_scripts
FOR EACH ROW SET NEW.person_id = OLD.person_id;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW show_scripts AS
SELECT content_id, revision, title, script_json, created_at_utc FROM p_show_scripts
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0085

-- migration 0084: library-tag-descriptions
-- writer downtime: required while extending the Library tag table and view.
-- locking: the table alteration and view replacement take metadata locks.
-- recovery: keep writers stopped and rerun this replayable block.

ALTER TABLE p_content_tags
  ADD COLUMN IF NOT EXISTS description VARCHAR(2000) NULL
    COMMENT 'User-written description of this Library tag, suitable as a brief for finding transcript passages.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_tags AS
SELECT tag_id, slug, label, created_at_utc, description FROM p_content_tags
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0084

-- migration 0083: content-library-medium-tags-and-video-duration
-- writer downtime: required while extending the Library view and backfilling classifications.
-- locking: the Library table and views take metadata locks. The backfill scans catalog records only.
-- recovery: keep writers stopped and rerun the block. The legacy type remains available for replay.

ALTER TABLE p_content_items
  ADD COLUMN IF NOT EXISTS medium ENUM('video', 'audio', 'image', 'text', 'unknown') NOT NULL DEFAULT 'unknown'
    COMMENT 'The medium of the Library item, including drafts and items without a local file.',
  ADD COLUMN IF NOT EXISTS video_duration_ms BIGINT UNSIGNED NULL
    COMMENT 'User-supplied video duration in milliseconds. Null uses the primary video file duration when known.',
  ADD INDEX IF NOT EXISTS content_items_medium (person_id, medium),
  ADD CONSTRAINT IF NOT EXISTS content_items_video_duration CHECK (video_duration_ms IS NULL OR video_duration_ms > 0);

-- Metadata backfills run across all accounts without a session owner. Only
-- relationship changes should write through the session-scoped Network view.
SET @library_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_content_items_au AFTER UPDATE ON p_content_items FOR EACH ROW
BEGIN
  IF NOT (OLD.content_group_id <=> NEW.content_group_id
      AND OLD.primary_file_id <=> NEW.primary_file_id
      AND OLD.parent_content_id <=> NEW.parent_content_id) THEN
    DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-group'' AND left_id = OLD.content_group_id AND right_id = OLD.content_id;
    IF NOT (OLD.primary_file_id <=> NEW.primary_file_id) AND NOT EXISTS (
      SELECT 1 FROM p_content_files_join
      WHERE person_id = OLD.person_id AND content_id = OLD.content_id AND file_id = OLD.primary_file_id
    ) THEN
      DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-file'' AND left_id = OLD.content_id AND right_id = OLD.primary_file_id;
    END IF;
    INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
      VALUES (''content-group'', NEW.content_group_id, NEW.content_id);
    IF NEW.primary_file_id IS NOT NULL THEN
      INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
        VALUES (''content-file'', NEW.content_id, NEW.primary_file_id);
    END IF;
    IF NOT (OLD.parent_content_id <=> NEW.parent_content_id) THEN
      DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-derivative'' AND left_id = OLD.parent_content_id AND right_id = OLD.content_id;
      IF NEW.parent_content_id IS NOT NULL THEN
        INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
          VALUES (''content-derivative'', NEW.parent_content_id, NEW.content_id);
      END IF;
    END IF;
  END IF;
END';
PREPARE library_trigger_statement FROM @library_trigger_sql;
EXECUTE library_trigger_statement;
DEALLOCATE PREPARE library_trigger_statement;

UPDATE p_content_items AS item
LEFT JOIN p_files AS file ON file.person_id = item.person_id AND file.file_id = item.primary_file_id AND file.purged_at_utc IS NULL
SET item.medium = CASE
  WHEN item.content_type IN ('video_promo', 'video_personal', 'video_tutorial') THEN 'video'
  WHEN item.content_type IN ('audio_promo', 'audio_personal', 'audio_tutorial') THEN 'audio'
  WHEN item.content_type = 'image' THEN 'image'
  WHEN file.media_kind IN ('video', 'audio', 'image') THEN CAST(file.media_kind AS CHAR)
  WHEN file.media_kind = 'document' AND file.mime_type LIKE 'text/%' THEN 'text'
  ELSE 'unknown'
END
WHERE item.medium = 'unknown';

UPDATE p_content_items
SET video_duration_ms = CAST(JSON_VALUE(director_json, '$.source.endMs') AS UNSIGNED)
  - CAST(JSON_VALUE(director_json, '$.source.startMs') AS UNSIGNED)
WHERE medium = 'video' AND parent_content_id IS NOT NULL AND video_duration_ms IS NULL
  AND JSON_VALUE(director_json, '$.source.startMs') REGEXP '^[0-9]{1,10}$'
  AND JSON_VALUE(director_json, '$.source.endMs') REGEXP '^[0-9]{1,10}$'
  AND CAST(JSON_VALUE(director_json, '$.source.endMs') AS UNSIGNED)
    > CAST(JSON_VALUE(director_json, '$.source.startMs') AS UNSIGNED);

CREATE TABLE IF NOT EXISTS p_content_tags (
  tag_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable identifier for this Library tag.',
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns this tag.',
  slug VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Normalized label, unique per account.',
  label VARCHAR(100) NOT NULL COMMENT 'Display name for this Library tag.',
  created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC time the tag was created.',
  PRIMARY KEY (tag_id),
  UNIQUE KEY content_tags_owner_id (person_id, tag_id),
  UNIQUE KEY content_tags_slug (person_id, slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Reusable tags for the Content Library.';

CREATE TABLE IF NOT EXISTS p_content_items_tags_join (
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Account that owns both linked records.',
  content_id BIGINT UNSIGNED NOT NULL COMMENT 'Library item receiving this tag.',
  tag_id BIGINT UNSIGNED NOT NULL COMMENT 'Tag assigned to the item.',
  created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC time the tag was assigned.',
  PRIMARY KEY (person_id, content_id, tag_id),
  KEY content_items_tags_by_tag (person_id, tag_id, content_id),
  CONSTRAINT content_items_tags_item_fk FOREIGN KEY (person_id, content_id)
    REFERENCES p_content_items (person_id, content_id) ON DELETE CASCADE,
  CONSTRAINT content_items_tags_tag_fk FOREIGN KEY (person_id, tag_id)
    REFERENCES p_content_tags (person_id, tag_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Assigns Library tags to content items.';

-- Backfill all accounts before restoring session ownership on inserts.
DROP TRIGGER IF EXISTS t3_person_insert_content_tags;
DROP TRIGGER IF EXISTS t3_person_insert_content_items_tags_join;

INSERT IGNORE INTO p_content_tags (person_id, slug, label)
SELECT DISTINCT person_id,
  IF(content_type IN ('video_promo', 'audio_promo'), 'promo', 'personal'),
  IF(content_type IN ('video_promo', 'audio_promo'), 'Promo', 'Personal')
FROM p_content_items
WHERE content_type IN ('video_promo', 'audio_promo', 'video_personal', 'audio_personal');

INSERT IGNORE INTO p_content_items_tags_join (person_id, content_id, tag_id)
SELECT item.person_id, item.content_id, tag.tag_id
FROM p_content_items AS item JOIN p_content_tags AS tag ON tag.person_id = item.person_id
  AND tag.slug = IF(item.content_type IN ('video_promo', 'audio_promo'), 'promo', 'personal')
WHERE item.content_type IN ('video_promo', 'audio_promo', 'video_personal', 'audio_personal');

CREATE OR REPLACE TRIGGER t3_person_insert_content_tags BEFORE INSERT ON p_content_tags
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();
CREATE OR REPLACE TRIGGER t3_person_update_content_tags BEFORE UPDATE ON p_content_tags
FOR EACH ROW SET NEW.person_id = OLD.person_id;
CREATE OR REPLACE TRIGGER t3_person_insert_content_items_tags_join BEFORE INSERT ON p_content_items_tags_join
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();
CREATE OR REPLACE TRIGGER t3_person_update_content_items_tags_join BEFORE UPDATE ON p_content_items_tags_join
FOR EACH ROW SET NEW.person_id = OLD.person_id;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_tags AS
SELECT tag_id, slug, label, created_at_utc FROM p_content_tags
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_items_tags_join AS
SELECT content_id, tag_id, created_at_utc FROM p_content_items_tags_join
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_items AS
SELECT content_id, content_group_id, sequence, content_type, title, transcript, description,
       published_at_utc, content_host, content_status, content_url, relationship_to_user,
       creator_contact_id, personal_notes, external_id, primary_file_id, consumed_at_utc,
       source_event_id, created_at_utc, updated_at_utc, t3_ref_owner_c4fd0aae6bff8fbe,
       t3_ref_owner_3f3a11d804340523, t3_ref_owner_55a472634ba31d53, director_json, parent_content_id,
       medium, video_duration_ms
FROM p_content_items
WHERE person_id = timev3_current_person_id() WITH CASCADED CHECK OPTION;

-- end migration 0083

-- migration 0082: pin-individual-todos-to-weekly-paper
-- writer downtime: required while changing the task and group views.
-- locking: the table alterations and view replacements take metadata locks.
-- recovery: keep writers stopped and rerun this replayable block. Group pins
-- are discarded; use the verified backup if those preferences must be recovered.

ALTER TABLE p_todo_personal
  ADD COLUMN IF NOT EXISTS daily_paper_pinned TINYINT NOT NULL DEFAULT 0
    COMMENT 'Whether this individual task appears on the weekly paper while open.',
  ADD CONSTRAINT IF NOT EXISTS todo_personal_daily_paper_pinned CHECK (daily_paper_pinned IN (0, 1));

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW todo_personal AS
SELECT personal_task_id, todo_group_id, sequence, related_contact_id, text, status,
       sort_position, completed_at_utc, source, external_id, source_event_id, created_at_utc, updated_at_utc,
       t3_ref_owner_48b4e2aa93931f77, t3_ref_owner_2342a1904dddf9d5, daily_paper_pinned
FROM p_todo_personal
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

CREATE OR REPLACE VIEW open_todo_personal AS
SELECT * FROM todo_personal WHERE status IN ('todo', 'ai_suggested');

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW todo_groups AS
SELECT todo_group_id, name, archived_at_utc, created_at_utc, updated_at_utc, sort_position, uses_sequence
FROM p_todo_groups
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

ALTER TABLE p_todo_groups
  DROP CONSTRAINT IF EXISTS todo_groups_daily_paper_pinned,
  DROP COLUMN IF EXISTS daily_paper_pinned,
  COMMENT='Defines the named groups that organize the user''s personal to-do list. uses_sequence controls automatic task numbering. Sensitivity: Group names may reveal the user''s private projects and areas of responsibility.';

-- end migration 0082

-- migration 0081: content-metadata-tracks-and-audio-analysis
-- writer downtime: required during rename and view replacement.
-- locking: the rename takes metadata locks and the new index scans existing tracks.
-- recovery: keep writers stopped and rerun this block. The table rename and new columns are replayable.

SET @metadata_rename = IF(EXISTS (
  SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'p_metadata_tracks' AND TABLE_TYPE = 'BASE TABLE'
), 'RENAME TABLE p_metadata_tracks TO p_content_metadata_tracks', 'DO 0');
PREPARE metadata_rename FROM @metadata_rename;
EXECUTE metadata_rename;
DEALLOCATE PREPARE metadata_rename;

ALTER TABLE p_content_metadata_tracks
  ADD COLUMN IF NOT EXISTS analysis_job_id BIGINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS analysis_tool VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN IF NOT EXISTS analysis_first_frame INT UNSIGNED NULL,
  ADD UNIQUE INDEX IF NOT EXISTS content_metadata_analysis_chunk (person_id, analysis_job_id, analysis_tool, analysis_first_frame);

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_metadata_tracks AS
SELECT track_id, content_id, file_id, track_kind, label, original_filename, original_text,
       track_json, search_text, import_key, revision, created_at_utc, updated_at_utc,
       analysis_job_id, analysis_tool, analysis_first_frame
FROM p_content_metadata_tracks WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

DROP VIEW IF EXISTS metadata_tracks;

-- end migration 0081

-- migration 0080: metadata-track-update-ownership
-- writer downtime: required while installing the metadata track update trigger.
-- locking: trigger creation takes a metadata lock on p_metadata_tracks.
-- recovery: keep writers stopped and rerun this replayable block.

CREATE OR REPLACE TRIGGER t3_person_update_metadata_tracks BEFORE UPDATE ON p_metadata_tracks
FOR EACH ROW SET NEW.person_id = OLD.person_id;

-- end migration 0080

-- migration 0079: director-metadata-tracks
-- writer downtime: required while extending file roles and adding the track catalog.
-- locking: the file link table and views take metadata locks. No files are read or copied.
-- recovery: keep writers stopped and rerun this replayable block.

ALTER TABLE p_content_files_join MODIFY COLUMN file_role
  ENUM('primary', 'recording', 'keyboard_capture', 'transcript', 'summary', 'face_crop', 'extracted_audio', 'cover', 'export', 'source_audio') NOT NULL
  COMMENT 'How the item uses the file.';

CREATE TABLE IF NOT EXISTS p_metadata_tracks (
  track_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  content_id BIGINT UNSIGNED NULL,
  file_id BIGINT UNSIGNED NULL,
  track_kind VARCHAR(40) NOT NULL,
  label VARCHAR(255) NOT NULL,
  original_filename VARCHAR(255) NULL,
  original_text LONGTEXT NULL,
  track_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  search_text LONGTEXT NOT NULL,
  import_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  created_at_utc DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at_utc DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (track_id),
  UNIQUE KEY metadata_tracks_import (person_id, import_key),
  KEY metadata_tracks_content (person_id, content_id, track_id),
  KEY metadata_tracks_file (person_id, file_id, track_id),
  FULLTEXT KEY metadata_tracks_fulltext (original_text, search_text),
  CONSTRAINT metadata_tracks_one_owner CHECK ((content_id IS NULL) <> (file_id IS NULL)),
  CONSTRAINT metadata_tracks_content_fk FOREIGN KEY (person_id, content_id)
    REFERENCES p_content_items (person_id, content_id) ON DELETE CASCADE,
  CONSTRAINT metadata_tracks_file_fk FOREIGN KEY (person_id, file_id)
    REFERENCES p_files (person_id, file_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Director source metadata. JSON payloads use source time. Usage and presentation live in the Library plan.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW metadata_tracks AS
SELECT track_id, content_id, file_id, track_kind, label, original_filename, original_text,
       track_json, search_text, import_key, revision, created_at_utc, updated_at_utc
FROM p_metadata_tracks WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

CREATE OR REPLACE TRIGGER t3_person_insert_metadata_tracks BEFORE INSERT ON p_metadata_tracks
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

-- end migration 0079

-- migration 0078: retire-native-payments
-- writer downtime: required while removing the native payments schema and replacing dependent views and triggers.
-- locking: the view and table changes take metadata locks. Narrowing the Network enum may rebuild its index table.
-- recovery: keep writers stopped and rerun this block after an interruption. Recover retired data from the backup.

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges_source AS
WITH canonical_edges AS (
  SELECT IF(link.participant_role = 'other', 'event-contact', 'event-contact-owned') AS relationship_type,
         link.calendar_event_id AS left_id, link.contact_id AS right_id
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT 'todo-content', link.personal_task_id, link.content_id FROM todo_content_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-todo', 'thing-todo-owned'),
         link.physical_item_id, link.personal_task_id FROM physical_items_todo_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-content', 'thing-content-owned'),
         link.physical_item_id, link.content_id FROM physical_items_content_join AS link

  UNION ALL
  SELECT IF(link.file_role = 'attachment', 'thing-file', 'thing-file-owned'),
         link.physical_item_id, link.file_id FROM physical_items_files_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-contact', 'thing-contact-owned'),
         link.physical_item_id, link.contact_id FROM physical_items_contacts_join AS link

  UNION ALL
  SELECT 'todo-correspondence', link.personal_task_id, link.correspondence_id FROM todo_correspondence_join AS link

  UNION ALL
  SELECT 'event-correspondence', link.calendar_event_id, link.correspondence_id FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT 'correspondence-file', link.correspondence_id, link.file_id FROM correspondence_files_join AS link

  UNION ALL
  SELECT 'todo-group', task.todo_group_id, task.personal_task_id FROM todo_personal AS task

  UNION ALL
  SELECT 'todo-contact', task.personal_task_id, task.related_contact_id
  FROM todo_personal AS task WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT 'physical-item-group', item.physical_item_group_id, item.physical_item_id FROM physical_items AS item

  UNION ALL
  SELECT 'journal-group', tracker.journal_group_id, tracker.tracker_id FROM journal2_trackers AS tracker

  UNION ALL
  SELECT 'tracker-entry', entry.tracker_id, entry.journal_entry_id FROM journal3_entries AS entry

  UNION ALL
  SELECT 'routine-event', event.calendar_routine_id, event.calendar_event_id
  FROM calendar_events AS event WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT 'content-group', content.content_group_id, content.content_id FROM content_items AS content

  UNION ALL
  SELECT 'content-file', content.content_id, content.primary_file_id
  FROM content_items AS content WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT 'content-file', link.content_id, link.file_id FROM content_files_join AS link

  UNION ALL
  SELECT 'content-derivative', content.parent_content_id, content.content_id
  FROM content_items AS content WHERE content.parent_content_id IS NOT NULL

  UNION ALL
  SELECT 'script-content', job.video_script_id, job.content_id
  FROM video_jobs AS job WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT DISTINCT relationship_type, left_id, right_id
FROM canonical_edges
WHERE left_id IS NOT NULL AND right_id IS NOT NULL;

DROP VIEW IF EXISTS payment_invoice_line_receipts_join, payment_invoice_lines, payment_invoices, payment_provider_accounts;

DROP TABLE IF EXISTS p_payment_invoice_line_receipts_join;
DROP TABLE IF EXISTS p_payment_invoice_lines;
DROP TABLE IF EXISTS p_payment_invoices;
DROP TABLE IF EXISTS p_payment_provider_accounts;

DELETE FROM p_object_relationship_edge_index
WHERE relationship_type IN ('invoice-file-receipt', 'invoice-payer', 'invoice-line');

SET @payment_cleanup_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_cleanup_contacts_bd BEFORE DELETE ON p_contacts FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''event-contact'', ''event-contact-owned'', ''thing-contact'', ''thing-contact-owned'', ''todo-contact'') AND right_id = OLD.contact_id);
END';
PREPARE payment_cleanup_trigger_statement FROM @payment_cleanup_trigger_sql;
EXECUTE payment_cleanup_trigger_statement;
DEALLOCATE PREPARE payment_cleanup_trigger_statement;

SET @payment_cleanup_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_cleanup_files_bd BEFORE DELETE ON p_files FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''thing-file'', ''thing-file-owned'', ''correspondence-file'', ''content-file'') AND right_id = OLD.file_id);
END';
PREPARE payment_cleanup_trigger_statement FROM @payment_cleanup_trigger_sql;
EXECUTE payment_cleanup_trigger_statement;
DEALLOCATE PREPARE payment_cleanup_trigger_statement;

SET @payment_cleanup_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_cleanup_todo_personal_bd BEFORE DELETE ON p_todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''todo-content'', ''todo-correspondence'', ''todo-contact'') AND left_id = OLD.personal_task_id) OR (relationship_type IN (''thing-todo'', ''thing-todo-owned'', ''todo-group'') AND right_id = OLD.personal_task_id);
END';
PREPARE payment_cleanup_trigger_statement FROM @payment_cleanup_trigger_sql;
EXECUTE payment_cleanup_trigger_statement;
DEALLOCATE PREPARE payment_cleanup_trigger_statement;

ALTER TABLE p_object_relationship_edge_index
  MODIFY COLUMN relationship_type ENUM('event-contact', 'event-contact-owned', 'todo-content', 'thing-todo', 'thing-todo-owned', 'thing-content', 'thing-content-owned', 'thing-file', 'thing-file-owned', 'thing-contact', 'thing-contact-owned', 'todo-correspondence', 'event-correspondence', 'correspondence-file', 'todo-group', 'physical-item-group', 'todo-contact', 'journal-group', 'tracker-entry', 'routine-event', 'content-group', 'content-file', 'script-content', 'content-derivative') NOT NULL
    COMMENT 'Reviewed relationship kind whose contract fixes the ordered first-class endpoint types.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW todo_personal AS
SELECT personal_task_id, todo_group_id, sequence, related_contact_id, text, status,
       sort_position, completed_at_utc, source, external_id, source_event_id, created_at_utc, updated_at_utc,
       t3_ref_owner_48b4e2aa93931f77, t3_ref_owner_2342a1904dddf9d5
FROM p_todo_personal
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

CREATE OR REPLACE VIEW open_todo_personal AS
SELECT * FROM todo_personal WHERE status IN ('todo', 'ai_suggested');

ALTER TABLE p_todo_personal DROP CONSTRAINT IF EXISTS todo_personal_billable;
ALTER TABLE p_todo_personal
  DROP COLUMN IF EXISTS billable_amount_minor,
  DROP COLUMN IF EXISTS billable_currency,
  COMMENT='Stores personal to-do tasks and their lifecycle history. Calendar events own schedules and deadlines. Sensitivity: Contains private tasks, plans, relationships, and source references.';

-- end migration 0078

-- migration 0077: library-video-sources-and-lineage
-- writer downtime: required for the content view, foreign keys, and Network triggers.
-- locking: the physical tables take metadata locks. The backfill reads existing content
-- links and writes catalog rows only. It never opens or copies stored files.
-- recovery: keep writers stopped and rerun this replayable block before starting Agent.

ALTER TABLE p_content_items
  ADD COLUMN IF NOT EXISTS director_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL
    COMMENT 'Versioned Director plan and unpublished clip drafts. Application code validates and serializes the JSON text.',
  ADD COLUMN IF NOT EXISTS parent_content_id BIGINT UNSIGNED NULL
    COMMENT 'Original Library item from which a short was promoted. The user sees the current group-local sequence of that item.',
  ADD INDEX IF NOT EXISTS content_items_parent (person_id, parent_content_id);

ALTER TABLE p_content_items DROP FOREIGN KEY IF EXISTS content_items_parent_fk;

ALTER TABLE p_content_items
  ADD CONSTRAINT content_items_parent_fk FOREIGN KEY (person_id, parent_content_id)
    REFERENCES p_content_items (person_id, content_id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS p_content_files_join (
  person_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Time v3 person owning both linked records.',
  content_id BIGINT UNSIGNED NOT NULL COMMENT 'Library item to which this file contributes.',
  file_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing catalog record for the stored bytes.',
  file_role ENUM('primary', 'recording', 'keyboard_capture', 'transcript', 'summary', 'face_crop', 'extracted_audio', 'cover', 'export') NOT NULL
    COMMENT 'How the item uses the file. Primary preserves a catalog primary-file link whose production role was unspecified.',
  singleton_role VARCHAR(24) AS (CASE WHEN file_role IN ('keyboard_capture', 'transcript', 'summary') THEN file_role END) PERSISTENT
    COMMENT 'Enforces one current full-session file for each covered role.',
  created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the file was linked to the item.',
  PRIMARY KEY (person_id, content_id, file_id, file_role),
  UNIQUE KEY content_files_singleton_role (person_id, content_id, singleton_role),
  KEY content_files_by_file (person_id, file_id, content_id),
  CONSTRAINT content_files_content_fk FOREIGN KEY (person_id, content_id)
    REFERENCES p_content_items (person_id, content_id) ON DELETE CASCADE,
  CONSTRAINT content_files_file_fk FOREIGN KEY (person_id, file_id)
    REFERENCES p_files (person_id, file_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links one person-owned stored file to a Content Library item in one production role.';

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_items AS
SELECT content_id, content_group_id, sequence, content_type, title, transcript, description,
       published_at_utc, content_host, content_status, content_url, relationship_to_user,
       creator_contact_id, personal_notes, external_id, primary_file_id, consumed_at_utc,
       source_event_id, created_at_utc, updated_at_utc, t3_ref_owner_c4fd0aae6bff8fbe,
       t3_ref_owner_3f3a11d804340523, t3_ref_owner_55a472634ba31d53, director_json, parent_content_id
FROM p_content_items
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW content_files_join AS
SELECT content_id, file_id, file_role, created_at_utc
FROM p_content_files_join
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

-- Backfill all owners before installing the session-owned insert trigger.
DROP TRIGGER IF EXISTS t3_person_insert_content_files_join;
DROP TRIGGER IF EXISTS ore_content_files_join_ai;

INSERT INTO p_content_files_join (person_id, content_id, file_id, file_role)
SELECT person_id, content_id, primary_file_id, 'primary' FROM p_content_items
WHERE primary_file_id IS NOT NULL
ON DUPLICATE KEY UPDATE created_at_utc = p_content_files_join.created_at_utc;

CREATE OR REPLACE TRIGGER t3_person_insert_content_files_join BEFORE INSERT ON p_content_files_join
FOR EACH ROW SET NEW.person_id = timev3_current_person_id();

SET @director_trigger_sql = 'CREATE OR REPLACE TRIGGER t3_person_update_content_files_join BEFORE UPDATE ON p_content_files_join FOR EACH ROW
BEGIN
  IF NEW.content_id <> OLD.content_id OR NEW.file_id <> OLD.file_id OR NEW.file_role <> OLD.file_role THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Replace content file links by deleting and inserting.'';
  END IF;
  SET NEW.person_id = OLD.person_id;
END';
PREPARE director_trigger_statement FROM @director_trigger_sql;
EXECUTE director_trigger_statement;
DEALLOCATE PREPARE director_trigger_statement;

ALTER TABLE p_object_relationship_edge_index
  MODIFY COLUMN relationship_type ENUM('event-contact', 'event-contact-owned', 'invoice-file-receipt', 'todo-content', 'thing-todo', 'thing-todo-owned', 'thing-content', 'thing-content-owned', 'thing-file', 'thing-file-owned', 'thing-contact', 'thing-contact-owned', 'todo-correspondence', 'event-correspondence', 'correspondence-file', 'todo-group', 'physical-item-group', 'todo-contact', 'invoice-payer', 'invoice-line', 'journal-group', 'tracker-entry', 'routine-event', 'content-group', 'content-file', 'script-content', 'content-derivative') NOT NULL
    COMMENT 'Reviewed relationship kind whose contract fixes the ordered first-class endpoint types.';

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges_source AS
WITH canonical_edges AS (
  SELECT IF(link.participant_role = 'other', 'event-contact', 'event-contact-owned') AS relationship_type,
         link.calendar_event_id AS left_id, link.contact_id AS right_id
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT 'invoice-file-receipt', line.payment_invoice_id, receipt.file_id
  FROM payment_invoice_line_receipts_join AS receipt
  JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)

  UNION ALL
  SELECT 'todo-content', link.personal_task_id, link.content_id FROM todo_content_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-todo', 'thing-todo-owned'),
         link.physical_item_id, link.personal_task_id FROM physical_items_todo_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-content', 'thing-content-owned'),
         link.physical_item_id, link.content_id FROM physical_items_content_join AS link

  UNION ALL
  SELECT IF(link.file_role = 'attachment', 'thing-file', 'thing-file-owned'),
         link.physical_item_id, link.file_id FROM physical_items_files_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-contact', 'thing-contact-owned'),
         link.physical_item_id, link.contact_id FROM physical_items_contacts_join AS link

  UNION ALL
  SELECT 'todo-correspondence', link.personal_task_id, link.correspondence_id FROM todo_correspondence_join AS link

  UNION ALL
  SELECT 'event-correspondence', link.calendar_event_id, link.correspondence_id FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT 'correspondence-file', link.correspondence_id, link.file_id FROM correspondence_files_join AS link

  UNION ALL
  SELECT 'todo-group', task.todo_group_id, task.personal_task_id FROM todo_personal AS task

  UNION ALL
  SELECT 'todo-contact', task.personal_task_id, task.related_contact_id
  FROM todo_personal AS task WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT 'physical-item-group', item.physical_item_group_id, item.physical_item_id FROM physical_items AS item

  UNION ALL
  SELECT 'invoice-payer', invoice.payment_invoice_id, invoice.payer_contact_id
  FROM payment_invoices AS invoice WHERE invoice.payer_contact_id IS NOT NULL

  UNION ALL
  SELECT 'invoice-line', line.payment_invoice_id, line.personal_task_id
  FROM payment_invoice_lines AS line WHERE line.personal_task_id IS NOT NULL

  UNION ALL
  SELECT 'journal-group', tracker.journal_group_id, tracker.tracker_id FROM journal2_trackers AS tracker

  UNION ALL
  SELECT 'tracker-entry', entry.tracker_id, entry.journal_entry_id FROM journal3_entries AS entry

  UNION ALL
  SELECT 'routine-event', event.calendar_routine_id, event.calendar_event_id
  FROM calendar_events AS event WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT 'content-group', content.content_group_id, content.content_id FROM content_items AS content

  UNION ALL
  SELECT 'content-file', content.content_id, content.primary_file_id
  FROM content_items AS content WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT 'content-file', link.content_id, link.file_id FROM content_files_join AS link

  UNION ALL
  SELECT 'content-derivative', content.parent_content_id, content.content_id
  FROM content_items AS content WHERE content.parent_content_id IS NOT NULL

  UNION ALL
  SELECT 'script-content', job.video_script_id, job.content_id
  FROM video_jobs AS job WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT DISTINCT relationship_type, left_id, right_id
FROM canonical_edges
WHERE left_id IS NOT NULL AND right_id IS NOT NULL;

SET @director_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_content_items_au AFTER UPDATE ON p_content_items FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-group'' AND left_id = OLD.content_group_id AND right_id = OLD.content_id;
  IF NOT (OLD.primary_file_id <=> NEW.primary_file_id) AND NOT EXISTS (
    SELECT 1 FROM p_content_files_join
    WHERE person_id = OLD.person_id AND content_id = OLD.content_id AND file_id = OLD.primary_file_id
  ) THEN
    DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-file'' AND left_id = OLD.content_id AND right_id = OLD.primary_file_id;
  END IF;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    VALUES (''content-group'', NEW.content_group_id, NEW.content_id);
  IF NEW.primary_file_id IS NOT NULL THEN
    INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
      VALUES (''content-file'', NEW.content_id, NEW.primary_file_id);
  END IF;
  IF NOT (OLD.parent_content_id <=> NEW.parent_content_id) THEN
    DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-derivative'' AND left_id = OLD.parent_content_id AND right_id = OLD.content_id;
    IF NEW.parent_content_id IS NOT NULL THEN
      INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
        VALUES (''content-derivative'', NEW.parent_content_id, NEW.content_id);
    END IF;
  END IF;
END';
PREPARE director_trigger_statement FROM @director_trigger_sql;
EXECUTE director_trigger_statement;
DEALLOCATE PREPARE director_trigger_statement;

SET @director_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_content_parent_ai AFTER INSERT ON p_content_items FOR EACH ROW
BEGIN
  IF NEW.parent_content_id IS NOT NULL THEN
    INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
      VALUES (''content-derivative'', NEW.parent_content_id, NEW.content_id);
  END IF;
END';
PREPARE director_trigger_statement FROM @director_trigger_sql;
EXECUTE director_trigger_statement;
DEALLOCATE PREPARE director_trigger_statement;

SET @director_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_content_parent_ad AFTER DELETE ON p_content_items FOR EACH ROW
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-derivative'' AND right_id = OLD.content_id';
PREPARE director_trigger_statement FROM @director_trigger_sql;
EXECUTE director_trigger_statement;
DEALLOCATE PREPARE director_trigger_statement;

SET @director_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_content_files_join_ai AFTER INSERT ON p_content_files_join FOR EACH ROW
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    VALUES (''content-file'', NEW.content_id, NEW.file_id)';
PREPARE director_trigger_statement FROM @director_trigger_sql;
EXECUTE director_trigger_statement;
DEALLOCATE PREPARE director_trigger_statement;

SET @director_trigger_sql = 'CREATE OR REPLACE TRIGGER ore_content_files_join_ad AFTER DELETE ON p_content_files_join FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM p_content_files_join WHERE person_id = OLD.person_id AND content_id = OLD.content_id AND file_id = OLD.file_id)
    AND NOT EXISTS (SELECT 1 FROM p_content_items WHERE person_id = OLD.person_id AND content_id = OLD.content_id AND primary_file_id = OLD.file_id) THEN
    DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-file'' AND left_id = OLD.content_id AND right_id = OLD.file_id;
  END IF;
END';
PREPARE director_trigger_statement FROM @director_trigger_sql;
EXECUTE director_trigger_statement;
DEALLOCATE PREPARE director_trigger_statement;

-- end migration 0077

-- migration 0076: file-storage-locators
-- writer downtime: required while replacing the person-scoped file view.
-- locking: the physical table alteration and view replacement take metadata
-- locks. The ALTER may rebuild the table. This does not move file bytes.
-- recovery: both statements are replayable after implicit DDL commits. Keep
-- writers stopped and rerun before starting the matching application.

ALTER TABLE p_files
  ADD COLUMN IF NOT EXISTS storage_provider ENUM('local', 'r2') NOT NULL DEFAULT 'local'
    COMMENT 'Provider holding the canonical bytes. Local identifies a filesystem path; r2 identifies a private Cloudflare R2 object.',
  ADD COLUMN IF NOT EXISTS storage_bucket VARCHAR(63) CHARACTER SET ascii COLLATE ascii_bin NULL
    COMMENT 'Private object bucket for an R2 file. Null for local files.',
  ADD COLUMN IF NOT EXISTS purged_at_utc DATETIME(3) NULL
    COMMENT 'UTC time when the file bytes were permanently removed. Retains file identity, locator, and provenance. Null means the file is expected to be available.',
  MODIFY COLUMN storage_path TEXT NOT NULL
    COMMENT 'Stable locator for the file bytes. A filesystem path for local files or the object key within storage_bucket for R2 files. Never a signed URL.',
  DROP CONSTRAINT IF EXISTS files_storage_locator,
  ADD CONSTRAINT files_storage_locator CHECK (
    (storage_provider = 'local' AND storage_bucket IS NULL)
    OR (storage_provider = 'r2' AND storage_bucket IS NOT NULL
      AND CHAR_LENGTH(TRIM(storage_bucket)) > 0 AND CHAR_LENGTH(storage_path) > 0)
  );

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW files AS
SELECT file_id, storage_path, storage_path_hash, original_filename, media_kind,
       mime_type, sha256, byte_size, duration_ms, width, height, source_event_id,
       created_at_utc, title, description, title_source, updated_at_utc,
       storage_provider, storage_bucket, purged_at_utc
FROM p_files
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

-- end migration 0076

-- migration 0075: journal-number-or-text
-- writer downtime: required. The matching application writes nullable journal
-- text and requires the replacement content-or-number constraint.
-- locking: one ALTER TABLE takes a metadata lock on the physical journal-entry
-- table and may briefly rebuild it.
-- recovery: MariaDB DDL commits implicitly. The MODIFY and constraint replacement
-- are replayable; keep Agent stopped and rerun the complete migration if it is
-- interrupted before schema version 75 is recorded.

ALTER TABLE p_journal3_entries
  MODIFY COLUMN content_text TEXT NULL
    COMMENT 'Optional self-contained natural-language content of the observation. A journal entry requires content_text or number_value, and may contain both. Sensitivity: May contain private health, nutrition, behavioral, or situational context.',
  MODIFY COLUMN number_value DOUBLE NULL
    COMMENT 'Optional numeric observation for calculation, comparison, and trends. A journal entry requires number_value or content_text, and may contain both. Interpret this value using the parent tracker''s canonical unit.',
  DROP CONSTRAINT IF EXISTS journal_entries_content,
  ADD CONSTRAINT journal_entries_content CHECK (
    (content_text IS NOT NULL AND CHAR_LENGTH(TRIM(content_text)) BETWEEN 1 AND 10000)
    OR number_value IS NOT NULL
  );

ALTER TABLE p_journal3_entries
  COMMENT='Stores the user''s authoritative time-stamped personal observations under reusable trackers. Every row contains natural-language content, a numeric value in the tracker''s canonical unit, or both. occurred_at_utc records when the observed event happened, while created_at_utc records when the row was saved. The parent tracker owns the single canonical unit for every number_value in its series; entries never duplicate a unit. For imported rows, the source and non-null external_id pair is a stable idempotency key and must never identify two different observations. Sensitivity: Contains private personal observations that may include health, nutrition, habits, symptoms, and daily activities.';

-- end migration 0075

-- migration 0074: native-timev3-correspondence
-- writer downtime: required. The matching application recognizes the new
-- correspondence medium and contact-method kind as soon as it starts.
-- locking: three enum-only ALTER TABLE operations take metadata locks on the
-- physical correspondence, source-alias, and contact-method tables.
-- recovery: MariaDB DDL commits implicitly. Every MODIFY COLUMN is replayable;
-- keep Agent stopped and rerun the complete migration if it is interrupted
-- before schema version 74 is recorded.

ALTER TABLE p_correspondence
  MODIFY COLUMN medium ENUM('email', 'sms', 'mms', 'rcs', 'imessage', 'whatsapp', 'chat', 'call', 'voicemail', 'timev3', 'other') NOT NULL
    COMMENT 'Communication medium represented by this row. email: Email message. sms: SMS text message. mms: Multimedia messaging service message. rcs: Rich Communication Services message. imessage: Apple iMessage communication. whatsapp: WhatsApp message. chat: Message from another chat platform. call: Telephone or application call. voicemail: Recorded or transcribed voicemail. timev3: Native person-to-person Time v3 correspondence. other: Communication medium not covered by the named values.';

ALTER TABLE p_correspondence_source_aliases
  MODIFY COLUMN medium ENUM('email', 'sms', 'mms', 'rcs', 'imessage', 'whatsapp', 'chat', 'call', 'voicemail', 'timev3', 'other') NOT NULL
    COMMENT 'Communication medium assigned to this source observation. It normally equals the canonical medium; an observation with incomplete transport evidence may alias a canonical SMS or MMS record after conservative content, participant, direction, and time matching.';

ALTER TABLE p_contact_methods
  MODIFY COLUMN method_kind ENUM('email', 'phone', 'postal_address', 'handle', 'url', 'timev3_person', 'other') NOT NULL
    COMMENT 'Kind of address or identity stored in value. email: Email address. phone: Telephone number. postal_address: Physical mailing or street address. handle: Username or service-specific handle. url: Web address. timev3_person: Approved Time v3 person id stored canonically in normalized_value. other: Contact identity not covered by the named kinds.';

-- end migration 0074

-- migration 0073: calendar-event-milestones
-- writer downtime: required. The matching application reads and writes the
-- two milestone columns and requires the refreshed person-filtered view.
-- locking: one ALTER TABLE takes a metadata lock on the physical calendar
-- event table; the logical view is replaced immediately afterward.
-- recovery: MariaDB DDL commits implicitly. Both column additions and the
-- view replacement are replayable; keep Agent stopped and rerun the complete
-- migration if it is interrupted before schema version 73 is recorded.

ALTER TABLE p_calendar_events
  ADD COLUMN IF NOT EXISTS milestone_mode ENUM('countdown', 'countup', 'automatic') NULL
    COMMENT 'Optional relative-time presentation. Null omits the event from the milestone strip.',
  ADD COLUMN IF NOT EXISTS milestone_anchor ENUM('start', 'end') NULL
    COMMENT 'Event boundary used by milestone_mode. Required when milestone_mode is set; end requires ends_at_utc.';

ALTER TABLE p_calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_milestone_pair,
  ADD CONSTRAINT calendar_events_milestone_pair CHECK (
    (milestone_mode IS NULL AND milestone_anchor IS NULL)
    OR (milestone_mode IS NOT NULL AND milestone_anchor IS NOT NULL AND (milestone_anchor <> 'end' OR ends_at_utc IS NOT NULL))
  );

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW calendar_events AS
SELECT calendar_event_id, calendar_routine_id, routine_occurrence_key,
       ical_uid, ical_recurrence_id, title, description, location_text,
       starts_at_utc, ends_at_utc, time_zone, is_all_day, status,
       recurrence_rule, milestone_mode, milestone_anchor, source_event_id,
       created_at_utc, updated_at_utc, ical_single_guard
FROM p_calendar_events
WHERE person_id = timev3_current_person_id()
WITH CASCADED CHECK OPTION;

-- end migration 0073

-- migration 0072: shorten-person-table-prefix
-- writer downtime: required. Physical person-owned tables move from the
-- unnecessarily verbose person_data_* prefix to p_*. The stable domain names
-- remain database-enforced person-filtered views used by the application.
-- locking: all person-owned views are replaced and all physical tables are
-- renamed. Keep Agent stopped for the complete conversion.
-- recovery: MariaDB DDL commits implicitly. Restore the schema-71 backup if
-- this coordinated table/view conversion fails before completion.

SELECT 1 AS shorten_person_table_prefix_programmatic_marker;

-- end migration 0072

-- migration 0071: person-scoped-activity-indexes
-- writer downtime: required. The matching application requires schema 71 and
-- request-feed reads are already degraded under schema 70 without these keys.
-- locking: three secondary indexes are built on the physical activity ledger;
-- keep Agent stopped so no request competes with the index build.
-- recovery: each CREATE INDEX is replayable. If the function replacement or
-- an index build fails, keep Agent stopped and rerun the complete migration.

CREATE OR REPLACE FUNCTION timev3_current_person_id()
RETURNS BIGINT UNSIGNED DETERMINISTIC NO SQL
RETURN @timev3_person_id;

CREATE INDEX IF NOT EXISTS t3_activity_person_turn
ON person_data_activity_events (person_id, turn_id, event_seq);

CREATE INDEX IF NOT EXISTS t3_activity_person_type
ON person_data_activity_events (person_id, event_type, event_seq);

CREATE INDEX IF NOT EXISTS t3_activity_person_operation
ON person_data_activity_events (person_id, operation_id, event_seq);

-- end migration 0071

-- migration 0070: direct-person-data-isolation
-- writer downtime: required. Every Agent base table is converted to a private
-- person-owned physical table behind a person-filtered logical view. The
-- matching application sets one exact person on every MariaDB operation.
-- locking: this migration rebuilds unique keys, foreign keys, tables, triggers,
-- and views across the complete Agent schema. Keep Agent stopped throughout.
-- recovery: MariaDB DDL commits implicitly. Keep Agent stopped after failure.
-- The runner can resume a conversion that reached the complete physical-table
-- and logical-view stage by rebuilding foreign keys and derived views in place;
-- earlier mixed states still require the pre-migration backup. Never serve a
-- partially converted schema.

SELECT 1 AS person_isolation_programmatic_marker;

-- end migration 0070

-- migration 0069: content-draft-default-and-unlisted-status
-- writer downtime: required. The matching application validates `unlisted`
-- instead of `uploaded_unlisted`, so application writers and schema vocabulary
-- must switch together.
-- locking: both ALTER TABLE statements take a metadata lock on content_items;
-- the UPDATE rewrites only rows using the retired status value.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped after any
-- failure and replay this complete block. The temporary enum accepts both old
-- and new values, making replay safe before the final narrowing statement.

ALTER TABLE content_items
  MODIFY content_status ENUM(
    'draft', 'uploaded_unlisted', 'unlisted', 'published', 'unused', 'obsolete'
  ) NOT NULL DEFAULT 'draft';

UPDATE content_items
SET content_status = 'unlisted'
WHERE content_status = 'uploaded_unlisted';

ALTER TABLE content_items
  MODIFY content_status ENUM('draft', 'unlisted', 'published', 'unused', 'obsolete') NOT NULL DEFAULT 'draft'
    COMMENT 'Current content lifecycle state. draft: Still being prepared. unlisted: Available at its hosted location but not publicly listed. published: Published and current. unused: Retained but not currently used. obsolete: Superseded and no longer current.';

-- end migration 0069

-- migration 0068: remove-calendar-event-todo-links
-- writer downtime: required. The matching application no longer reads or
-- writes calendar-event/to-do links, and this migration permanently deletes
-- every existing link by dropping its authoritative join table.
-- locking: dropping the source view, relationship table, and triggers and
-- narrowing the relationship ENUM take metadata locks. The compact edge index
-- delete touches only the two retired relationship kinds.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped after any
-- failure and replay this complete block. The removed link rows are not
-- recoverable from this migration; restore the pre-migration database backup
-- if they are unexpectedly needed.

DROP VIEW IF EXISTS object_relationship_edges_source;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ai;
DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_au;
DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ad;
DROP TRIGGER IF EXISTS ore_cleanup_calendar_events_bd;
DROP TRIGGER IF EXISTS ore_cleanup_todo_personal_bd;

DELETE FROM object_relationship_edge_index
WHERE relationship_type IN ('todo-event', 'todo-event-owned');

ALTER TABLE object_relationship_edge_index
  MODIFY COLUMN relationship_type ENUM('event-contact', 'event-contact-owned', 'invoice-file-receipt', 'todo-content', 'thing-todo', 'thing-todo-owned', 'thing-content', 'thing-content-owned', 'thing-file', 'thing-file-owned', 'thing-contact', 'thing-contact-owned', 'todo-correspondence', 'event-correspondence', 'correspondence-file', 'todo-group', 'physical-item-group', 'todo-contact', 'invoice-payer', 'invoice-line', 'journal-group', 'tracker-entry', 'routine-event', 'content-group', 'content-file', 'script-content') NOT NULL COMMENT 'Reviewed relationship kind whose contract fixes the ordered first-class endpoint types.';

DROP TABLE IF EXISTS calendar_events_todo_join;

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges_source AS
WITH canonical_edges AS (
  SELECT IF(link.participant_role = 'other', 'event-contact', 'event-contact-owned') AS relationship_type,
         link.calendar_event_id AS left_id, link.contact_id AS right_id
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT 'invoice-file-receipt', line.payment_invoice_id, receipt.file_id
  FROM payment_invoice_line_receipts_join AS receipt
  JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)

  UNION ALL
  SELECT 'todo-content', link.personal_task_id, link.content_id FROM todo_content_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-todo', 'thing-todo-owned'),
         link.physical_item_id, link.personal_task_id FROM physical_items_todo_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-content', 'thing-content-owned'),
         link.physical_item_id, link.content_id FROM physical_items_content_join AS link

  UNION ALL
  SELECT IF(link.file_role = 'attachment', 'thing-file', 'thing-file-owned'),
         link.physical_item_id, link.file_id FROM physical_items_files_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-contact', 'thing-contact-owned'),
         link.physical_item_id, link.contact_id FROM physical_items_contacts_join AS link

  UNION ALL
  SELECT 'todo-correspondence', link.personal_task_id, link.correspondence_id FROM todo_correspondence_join AS link

  UNION ALL
  SELECT 'event-correspondence', link.calendar_event_id, link.correspondence_id FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT 'correspondence-file', link.correspondence_id, link.file_id FROM correspondence_files_join AS link

  UNION ALL
  SELECT 'todo-group', task.todo_group_id, task.personal_task_id FROM todo_personal AS task

  UNION ALL
  SELECT 'todo-contact', task.personal_task_id, task.related_contact_id
  FROM todo_personal AS task WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT 'physical-item-group', item.physical_item_group_id, item.physical_item_id FROM physical_items AS item

  UNION ALL
  SELECT 'invoice-payer', invoice.payment_invoice_id, invoice.payer_contact_id
  FROM payment_invoices AS invoice WHERE invoice.payer_contact_id IS NOT NULL

  UNION ALL
  SELECT 'invoice-line', line.payment_invoice_id, line.personal_task_id
  FROM payment_invoice_lines AS line WHERE line.personal_task_id IS NOT NULL

  UNION ALL
  SELECT 'journal-group', tracker.journal_group_id, tracker.tracker_id FROM journal2_trackers AS tracker

  UNION ALL
  SELECT 'tracker-entry', entry.tracker_id, entry.journal_entry_id FROM journal3_entries AS entry

  UNION ALL
  SELECT 'routine-event', event.calendar_routine_id, event.calendar_event_id
  FROM calendar_events AS event WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT 'content-group', content.content_group_id, content.content_id FROM content_items AS content

  UNION ALL
  SELECT 'content-file', content.content_id, content.primary_file_id
  FROM content_items AS content WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT 'script-content', job.video_script_id, job.content_id
  FROM video_jobs AS job WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT DISTINCT relationship_type, left_id, right_id
FROM canonical_edges
WHERE left_id IS NOT NULL AND right_id IS NOT NULL;

DROP TRIGGER IF EXISTS ore_cleanup_calendar_events_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_calendar_events_bd BEFORE DELETE ON calendar_events FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''event-contact'', ''event-contact-owned'', ''event-correspondence'') AND left_id = OLD.calendar_event_id) OR (relationship_type IN (''routine-event'') AND right_id = OLD.calendar_event_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_todo_personal_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_todo_personal_bd BEFORE DELETE ON todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''todo-content'', ''todo-correspondence'', ''todo-contact'') AND left_id = OLD.personal_task_id) OR (relationship_type IN (''thing-todo'', ''thing-todo-owned'', ''todo-group'', ''invoice-line'') AND right_id = OLD.personal_task_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

-- end migration 0068

-- migration 0067: compact-first-class-object-adjacency
-- writer downtime: required while the obsolete wide projection, its views,
-- and maintenance triggers are replaced. Authoritative domain relationships
-- are not changed. The matching application requires the compact view shape.
-- locking: dropping the derived table and replacing views and triggers takes
-- metadata locks. Population reads only reviewed first-class relationship
-- sources and writes one small canonical row per distinct logical edge.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped after any
-- failure and replay this complete block. It drops and rebuilds only derived
-- relationship-index state and recreates all compact maintenance triggers.

DROP VIEW IF EXISTS object_relationship_edges;
DROP VIEW IF EXISTS object_relationship_edges_source;

DROP TRIGGER IF EXISTS ore_activity_event_files_join_ai;
DROP TRIGGER IF EXISTS ore_activity_event_files_join_au;
DROP TRIGGER IF EXISTS ore_activity_event_files_join_ad;
DROP TRIGGER IF EXISTS ore_contacts_tags_join_ai;
DROP TRIGGER IF EXISTS ore_contacts_tags_join_au;
DROP TRIGGER IF EXISTS ore_contacts_tags_join_ad;
DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_ai;
DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_au;
DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_ad;
DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_ai;
DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_au;
DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_ad;
DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ai;
DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_au;
DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ad;
DROP TRIGGER IF EXISTS ore_todo_content_join_ai;
DROP TRIGGER IF EXISTS ore_todo_content_join_au;
DROP TRIGGER IF EXISTS ore_todo_content_join_ad;
DROP TRIGGER IF EXISTS ore_physical_items_todo_join_ai;
DROP TRIGGER IF EXISTS ore_physical_items_todo_join_au;
DROP TRIGGER IF EXISTS ore_physical_items_todo_join_ad;
DROP TRIGGER IF EXISTS ore_physical_items_content_join_ai;
DROP TRIGGER IF EXISTS ore_physical_items_content_join_au;
DROP TRIGGER IF EXISTS ore_physical_items_content_join_ad;
DROP TRIGGER IF EXISTS ore_physical_items_files_join_ai;
DROP TRIGGER IF EXISTS ore_physical_items_files_join_au;
DROP TRIGGER IF EXISTS ore_physical_items_files_join_ad;
DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_ai;
DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_au;
DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_ad;
DROP TRIGGER IF EXISTS ore_video_script_sources_join_ai;
DROP TRIGGER IF EXISTS ore_video_script_sources_join_au;
DROP TRIGGER IF EXISTS ore_video_script_sources_join_ad;
DROP TRIGGER IF EXISTS ore_todo_correspondence_join_ai;
DROP TRIGGER IF EXISTS ore_todo_correspondence_join_au;
DROP TRIGGER IF EXISTS ore_todo_correspondence_join_ad;
DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_ai;
DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_au;
DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_ad;
DROP TRIGGER IF EXISTS ore_correspondence_files_join_ai;
DROP TRIGGER IF EXISTS ore_correspondence_files_join_au;
DROP TRIGGER IF EXISTS ore_correspondence_files_join_ad;
DROP TRIGGER IF EXISTS ore_correspondence_participants_join_ai;
DROP TRIGGER IF EXISTS ore_correspondence_participants_join_au;
DROP TRIGGER IF EXISTS ore_correspondence_participants_join_ad;
DROP TRIGGER IF EXISTS ore_correspondence_email_mailboxes_join_ai;
DROP TRIGGER IF EXISTS ore_correspondence_email_mailboxes_join_au;
DROP TRIGGER IF EXISTS ore_correspondence_email_mailboxes_join_ad;
DROP TRIGGER IF EXISTS ore_todo_personal_ai;
DROP TRIGGER IF EXISTS ore_todo_personal_au;
DROP TRIGGER IF EXISTS ore_todo_personal_ad;
DROP TRIGGER IF EXISTS ore_physical_items_ai;
DROP TRIGGER IF EXISTS ore_physical_items_au;
DROP TRIGGER IF EXISTS ore_physical_items_ad;
DROP TRIGGER IF EXISTS ore_payment_invoices_ai;
DROP TRIGGER IF EXISTS ore_payment_invoices_au;
DROP TRIGGER IF EXISTS ore_payment_invoices_ad;
DROP TRIGGER IF EXISTS ore_payment_invoice_lines_ai;
DROP TRIGGER IF EXISTS ore_payment_invoice_lines_au;
DROP TRIGGER IF EXISTS ore_payment_invoice_lines_ad;
DROP TRIGGER IF EXISTS ore_journal2_trackers_ai;
DROP TRIGGER IF EXISTS ore_journal2_trackers_au;
DROP TRIGGER IF EXISTS ore_journal2_trackers_ad;
DROP TRIGGER IF EXISTS ore_journal3_entries_ai;
DROP TRIGGER IF EXISTS ore_journal3_entries_au;
DROP TRIGGER IF EXISTS ore_journal3_entries_ad;
DROP TRIGGER IF EXISTS ore_calendar_events_ai;
DROP TRIGGER IF EXISTS ore_calendar_events_au;
DROP TRIGGER IF EXISTS ore_calendar_events_ad;
DROP TRIGGER IF EXISTS ore_content_items_ai;
DROP TRIGGER IF EXISTS ore_content_items_au;
DROP TRIGGER IF EXISTS ore_content_items_ad;
DROP TRIGGER IF EXISTS ore_video_jobs_ai;
DROP TRIGGER IF EXISTS ore_video_jobs_au;
DROP TRIGGER IF EXISTS ore_video_jobs_ad;
DROP TRIGGER IF EXISTS ore_cleanup_activity_events_bd;
DROP TRIGGER IF EXISTS ore_cleanup_files_bd;
DROP TRIGGER IF EXISTS ore_cleanup_contacts_bd;
DROP TRIGGER IF EXISTS ore_cleanup_tags_bd;
DROP TRIGGER IF EXISTS ore_cleanup_contact_methods_bd;
DROP TRIGGER IF EXISTS ore_cleanup_calendar_events_bd;
DROP TRIGGER IF EXISTS ore_cleanup_calendar_routines_bd;
DROP TRIGGER IF EXISTS ore_cleanup_todo_groups_bd;
DROP TRIGGER IF EXISTS ore_cleanup_todo_personal_bd;
DROP TRIGGER IF EXISTS ore_cleanup_payment_invoices_bd;
DROP TRIGGER IF EXISTS ore_cleanup_payment_invoice_lines_bd;
DROP TRIGGER IF EXISTS ore_cleanup_journal1_groups_bd;
DROP TRIGGER IF EXISTS ore_cleanup_journal2_trackers_bd;
DROP TRIGGER IF EXISTS ore_cleanup_journal3_entries_bd;
DROP TRIGGER IF EXISTS ore_cleanup_content_groups_bd;
DROP TRIGGER IF EXISTS ore_cleanup_content_items_bd;
DROP TRIGGER IF EXISTS ore_cleanup_physical_item_groups_bd;
DROP TRIGGER IF EXISTS ore_cleanup_physical_items_bd;
DROP TRIGGER IF EXISTS ore_cleanup_video_scripts_bd;
DROP TRIGGER IF EXISTS ore_cleanup_correspondence_bd;
DROP TRIGGER IF EXISTS ore_payment_invoice_lines_receipts_au;
DROP TRIGGER IF EXISTS ore_jmap_email_mailboxes_au;
DROP TRIGGER IF EXISTS ore_jmap_email_mailboxes_bd;

DROP TABLE IF EXISTS object_relationship_edge_index;

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges_source AS
-- Complete compact recomputation of the reviewed first-class object adjacency
-- set. Provider mailbox membership, correspondence participants, trace links,
-- tags, and other non-network facts intentionally remain in their owning
-- tables. DISTINCT collapses multiple authoritative facts that imply the same
-- logical connection. This view supports rebuild and parity verification only.
-- sourceOfTruth: false
-- derivedFrom: ["calendar_event_contacts_join", "payment_invoice_line_receipts_join", "calendar_events_todo_join", "todo_content_join", "physical_items_todo_join", "physical_items_content_join", "physical_items_files_join", "physical_items_contacts_join", "todo_correspondence_join", "calendar_events_correspondence_join", "correspondence_files_join", "todo_personal", "physical_items", "payment_invoices", "payment_invoice_lines", "journal2_trackers", "journal3_entries", "calendar_events", "content_items", "video_jobs"]
-- relationship_type: Reviewed relationship kind that declares the ordered endpoint types and whether the default connection is removable through the shared network.
-- left_id: Local identifier of the relationship type's declared left endpoint.
-- right_id: Local identifier of the relationship type's declared right endpoint.
WITH canonical_edges AS (
  SELECT IF(link.participant_role = 'other', 'event-contact', 'event-contact-owned') AS relationship_type,
         link.calendar_event_id AS left_id, link.contact_id AS right_id
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT 'invoice-file-receipt', line.payment_invoice_id, receipt.file_id
  FROM payment_invoice_line_receipts_join AS receipt
  JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)

  UNION ALL
  SELECT IF(link.relationship_kind = 'context', 'todo-event', 'todo-event-owned'),
         link.calendar_event_id, link.personal_task_id
  FROM calendar_events_todo_join AS link

  UNION ALL
  SELECT 'todo-content', link.personal_task_id, link.content_id FROM todo_content_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-todo', 'thing-todo-owned'),
         link.physical_item_id, link.personal_task_id FROM physical_items_todo_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-content', 'thing-content-owned'),
         link.physical_item_id, link.content_id FROM physical_items_content_join AS link

  UNION ALL
  SELECT IF(link.file_role = 'attachment', 'thing-file', 'thing-file-owned'),
         link.physical_item_id, link.file_id FROM physical_items_files_join AS link

  UNION ALL
  SELECT IF(link.relationship_kind = 'related', 'thing-contact', 'thing-contact-owned'),
         link.physical_item_id, link.contact_id FROM physical_items_contacts_join AS link

  UNION ALL
  SELECT 'todo-correspondence', link.personal_task_id, link.correspondence_id FROM todo_correspondence_join AS link

  UNION ALL
  SELECT 'event-correspondence', link.calendar_event_id, link.correspondence_id FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT 'correspondence-file', link.correspondence_id, link.file_id FROM correspondence_files_join AS link

  UNION ALL
  SELECT 'todo-group', task.todo_group_id, task.personal_task_id FROM todo_personal AS task

  UNION ALL
  SELECT 'todo-contact', task.personal_task_id, task.related_contact_id
  FROM todo_personal AS task WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT 'physical-item-group', item.physical_item_group_id, item.physical_item_id FROM physical_items AS item

  UNION ALL
  SELECT 'invoice-payer', invoice.payment_invoice_id, invoice.payer_contact_id
  FROM payment_invoices AS invoice WHERE invoice.payer_contact_id IS NOT NULL

  UNION ALL
  SELECT 'invoice-line', line.payment_invoice_id, line.personal_task_id
  FROM payment_invoice_lines AS line WHERE line.personal_task_id IS NOT NULL

  UNION ALL
  SELECT 'journal-group', tracker.journal_group_id, tracker.tracker_id FROM journal2_trackers AS tracker

  UNION ALL
  SELECT 'tracker-entry', entry.tracker_id, entry.journal_entry_id FROM journal3_entries AS entry

  UNION ALL
  SELECT 'routine-event', event.calendar_routine_id, event.calendar_event_id
  FROM calendar_events AS event WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT 'content-group', content.content_group_id, content.content_id FROM content_items AS content

  UNION ALL
  SELECT 'content-file', content.content_id, content.primary_file_id
  FROM content_items AS content WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT 'script-content', job.video_script_id, job.content_id
  FROM video_jobs AS job WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT DISTINCT relationship_type, left_id, right_id
FROM canonical_edges
WHERE left_id IS NOT NULL AND right_id IS NOT NULL;

CREATE TABLE object_relationship_edge_index (
    relationship_type ENUM('event-contact', 'event-contact-owned', 'invoice-file-receipt', 'todo-event', 'todo-event-owned', 'todo-content', 'thing-todo', 'thing-todo-owned', 'thing-content', 'thing-content-owned', 'thing-file', 'thing-file-owned', 'thing-contact', 'thing-contact-owned', 'todo-correspondence', 'event-correspondence', 'correspondence-file', 'todo-group', 'physical-item-group', 'todo-contact', 'invoice-payer', 'invoice-line', 'journal-group', 'tracker-entry', 'routine-event', 'content-group', 'content-file', 'script-content') NOT NULL COMMENT 'Reviewed relationship kind whose contract fixes the ordered first-class endpoint types.',
    left_id BIGINT UNSIGNED NOT NULL COMMENT 'Authoritative local identifier of the relationship type''s declared left endpoint.',
    right_id BIGINT UNSIGNED NOT NULL COMMENT 'Authoritative local identifier of the relationship type''s declared right endpoint.',
    PRIMARY KEY (left_id, relationship_type, right_id),
    KEY object_relationship_edge_reverse (right_id, relationship_type, left_id)
) ENGINE=InnoDB COMMENT='Compact transactionally maintained existence index for one-hop adjacency between first-class native objects. Each logical relationship appears once in canonical direction. Authoritative domain tables and joins remain the source of truth; this table is never a mutation path.';

INSERT INTO object_relationship_edge_index (relationship_type, left_id, right_id)
SELECT relationship_type, left_id, right_id FROM object_relationship_edges_source;

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges AS
-- Stable read-only compact consumer surface for first-class object adjacency.
SELECT relationship_type, left_id, right_id FROM object_relationship_edge_index;

DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_event_contacts_join_ai AFTER INSERT ON calendar_event_contacts_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.participant_role = ''other'', ''event-contact'', ''event-contact-owned''), NEW.calendar_event_id, NEW.contact_id
    WHERE NEW.calendar_event_id IS NOT NULL AND NEW.contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_event_contacts_join_au AFTER UPDATE ON calendar_event_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.participant_role = ''other'', ''event-contact'', ''event-contact-owned'') AND left_id = OLD.calendar_event_id AND right_id = OLD.contact_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(candidate.participant_role = ''other'', ''event-contact'', ''event-contact-owned''), candidate.calendar_event_id, candidate.contact_id
    FROM calendar_event_contacts_join AS candidate
    WHERE IF(candidate.participant_role = ''other'', ''event-contact'', ''event-contact-owned'') = IF(OLD.participant_role = ''other'', ''event-contact'', ''event-contact-owned'') AND candidate.calendar_event_id = OLD.calendar_event_id AND candidate.contact_id = OLD.contact_id
    LIMIT 1;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.participant_role = ''other'', ''event-contact'', ''event-contact-owned''), NEW.calendar_event_id, NEW.contact_id
    WHERE NEW.calendar_event_id IS NOT NULL AND NEW.contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_event_contacts_join_ad AFTER DELETE ON calendar_event_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.participant_role = ''other'', ''event-contact'', ''event-contact-owned'') AND left_id = OLD.calendar_event_id AND right_id = OLD.contact_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(candidate.participant_role = ''other'', ''event-contact'', ''event-contact-owned''), candidate.calendar_event_id, candidate.contact_id
    FROM calendar_event_contacts_join AS candidate
    WHERE IF(candidate.participant_role = ''other'', ''event-contact'', ''event-contact-owned'') = IF(OLD.participant_role = ''other'', ''event-contact'', ''event-contact-owned'') AND candidate.calendar_event_id = OLD.calendar_event_id AND candidate.contact_id = OLD.contact_id
    LIMIT 1;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_line_receipts_join_ai AFTER INSERT ON payment_invoice_line_receipts_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-file-receipt'', (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = NEW.payment_invoice_line_id), NEW.file_id
    WHERE (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = NEW.payment_invoice_line_id) IS NOT NULL AND NEW.file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_line_receipts_join_au AFTER UPDATE ON payment_invoice_line_receipts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''invoice-file-receipt'' AND left_id = (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = OLD.payment_invoice_line_id) AND right_id = OLD.file_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-file-receipt'', (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = candidate.payment_invoice_line_id), candidate.file_id
    FROM payment_invoice_line_receipts_join AS candidate
    WHERE ''invoice-file-receipt'' = ''invoice-file-receipt'' AND (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = candidate.payment_invoice_line_id) = (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = OLD.payment_invoice_line_id) AND candidate.file_id = OLD.file_id
    LIMIT 1;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-file-receipt'', (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = NEW.payment_invoice_line_id), NEW.file_id
    WHERE (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = NEW.payment_invoice_line_id) IS NOT NULL AND NEW.file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_line_receipts_join_ad AFTER DELETE ON payment_invoice_line_receipts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''invoice-file-receipt'' AND left_id = (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = OLD.payment_invoice_line_id) AND right_id = OLD.file_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-file-receipt'', (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = candidate.payment_invoice_line_id), candidate.file_id
    FROM payment_invoice_line_receipts_join AS candidate
    WHERE ''invoice-file-receipt'' = ''invoice-file-receipt'' AND (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = candidate.payment_invoice_line_id) = (SELECT payment_invoice_id FROM payment_invoice_lines WHERE payment_invoice_line_id = OLD.payment_invoice_line_id) AND candidate.file_id = OLD.file_id
    LIMIT 1;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_todo_join_ai AFTER INSERT ON calendar_events_todo_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''context'', ''todo-event'', ''todo-event-owned''), NEW.calendar_event_id, NEW.personal_task_id
    WHERE NEW.calendar_event_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_todo_join_au AFTER UPDATE ON calendar_events_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''context'', ''todo-event'', ''todo-event-owned'') AND left_id = OLD.calendar_event_id AND right_id = OLD.personal_task_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''context'', ''todo-event'', ''todo-event-owned''), NEW.calendar_event_id, NEW.personal_task_id
    WHERE NEW.calendar_event_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_todo_join_ad AFTER DELETE ON calendar_events_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''context'', ''todo-event'', ''todo-event-owned'') AND left_id = OLD.calendar_event_id AND right_id = OLD.personal_task_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_content_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_content_join_ai AFTER INSERT ON todo_content_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-content'', NEW.personal_task_id, NEW.content_id
    WHERE NEW.personal_task_id IS NOT NULL AND NEW.content_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_content_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_content_join_au AFTER UPDATE ON todo_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-content'' AND left_id = OLD.personal_task_id AND right_id = OLD.content_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-content'', NEW.personal_task_id, NEW.content_id
    WHERE NEW.personal_task_id IS NOT NULL AND NEW.content_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_content_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_content_join_ad AFTER DELETE ON todo_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-content'' AND left_id = OLD.personal_task_id AND right_id = OLD.content_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_todo_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_todo_join_ai AFTER INSERT ON physical_items_todo_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''related'', ''thing-todo'', ''thing-todo-owned''), NEW.physical_item_id, NEW.personal_task_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_todo_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_todo_join_au AFTER UPDATE ON physical_items_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''related'', ''thing-todo'', ''thing-todo-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.personal_task_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''related'', ''thing-todo'', ''thing-todo-owned''), NEW.physical_item_id, NEW.personal_task_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_todo_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_todo_join_ad AFTER DELETE ON physical_items_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''related'', ''thing-todo'', ''thing-todo-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.personal_task_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_content_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_content_join_ai AFTER INSERT ON physical_items_content_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''related'', ''thing-content'', ''thing-content-owned''), NEW.physical_item_id, NEW.content_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.content_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_content_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_content_join_au AFTER UPDATE ON physical_items_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''related'', ''thing-content'', ''thing-content-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.content_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''related'', ''thing-content'', ''thing-content-owned''), NEW.physical_item_id, NEW.content_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.content_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_content_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_content_join_ad AFTER DELETE ON physical_items_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''related'', ''thing-content'', ''thing-content-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.content_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_files_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_files_join_ai AFTER INSERT ON physical_items_files_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.file_role = ''attachment'', ''thing-file'', ''thing-file-owned''), NEW.physical_item_id, NEW.file_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_files_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_files_join_au AFTER UPDATE ON physical_items_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.file_role = ''attachment'', ''thing-file'', ''thing-file-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.file_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.file_role = ''attachment'', ''thing-file'', ''thing-file-owned''), NEW.physical_item_id, NEW.file_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_files_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_files_join_ad AFTER DELETE ON physical_items_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.file_role = ''attachment'', ''thing-file'', ''thing-file-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.file_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_contacts_join_ai AFTER INSERT ON physical_items_contacts_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''related'', ''thing-contact'', ''thing-contact-owned''), NEW.physical_item_id, NEW.contact_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_contacts_join_au AFTER UPDATE ON physical_items_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''related'', ''thing-contact'', ''thing-contact-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.contact_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT IF(NEW.relationship_kind = ''related'', ''thing-contact'', ''thing-contact-owned''), NEW.physical_item_id, NEW.contact_id
    WHERE NEW.physical_item_id IS NOT NULL AND NEW.contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_contacts_join_ad AFTER DELETE ON physical_items_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = IF(OLD.relationship_kind = ''related'', ''thing-contact'', ''thing-contact-owned'') AND left_id = OLD.physical_item_id AND right_id = OLD.contact_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_correspondence_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_correspondence_join_ai AFTER INSERT ON todo_correspondence_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-correspondence'', NEW.personal_task_id, NEW.correspondence_id
    WHERE NEW.personal_task_id IS NOT NULL AND NEW.correspondence_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_correspondence_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_correspondence_join_au AFTER UPDATE ON todo_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-correspondence'' AND left_id = OLD.personal_task_id AND right_id = OLD.correspondence_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-correspondence'', NEW.personal_task_id, NEW.correspondence_id
    WHERE NEW.personal_task_id IS NOT NULL AND NEW.correspondence_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_correspondence_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_correspondence_join_ad AFTER DELETE ON todo_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-correspondence'' AND left_id = OLD.personal_task_id AND right_id = OLD.correspondence_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_correspondence_join_ai AFTER INSERT ON calendar_events_correspondence_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''event-correspondence'', NEW.calendar_event_id, NEW.correspondence_id
    WHERE NEW.calendar_event_id IS NOT NULL AND NEW.correspondence_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_correspondence_join_au AFTER UPDATE ON calendar_events_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''event-correspondence'' AND left_id = OLD.calendar_event_id AND right_id = OLD.correspondence_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''event-correspondence'', NEW.calendar_event_id, NEW.correspondence_id
    WHERE NEW.calendar_event_id IS NOT NULL AND NEW.correspondence_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_correspondence_join_ad AFTER DELETE ON calendar_events_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''event-correspondence'' AND left_id = OLD.calendar_event_id AND right_id = OLD.correspondence_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_files_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_files_join_ai AFTER INSERT ON correspondence_files_join FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''correspondence-file'', NEW.correspondence_id, NEW.file_id
    WHERE NEW.correspondence_id IS NOT NULL AND NEW.file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_files_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_files_join_au AFTER UPDATE ON correspondence_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''correspondence-file'' AND left_id = OLD.correspondence_id AND right_id = OLD.file_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''correspondence-file'', NEW.correspondence_id, NEW.file_id
    WHERE NEW.correspondence_id IS NOT NULL AND NEW.file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_files_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_files_join_ad AFTER DELETE ON correspondence_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''correspondence-file'' AND left_id = OLD.correspondence_id AND right_id = OLD.file_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_personal_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_personal_ai AFTER INSERT ON todo_personal FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-group'', NEW.todo_group_id, NEW.personal_task_id
    WHERE NEW.todo_group_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-contact'', NEW.personal_task_id, NEW.related_contact_id
    WHERE NEW.personal_task_id IS NOT NULL AND NEW.related_contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_personal_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_personal_au AFTER UPDATE ON todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-group'' AND left_id = OLD.todo_group_id AND right_id = OLD.personal_task_id;
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-contact'' AND left_id = OLD.personal_task_id AND right_id = OLD.related_contact_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-group'', NEW.todo_group_id, NEW.personal_task_id
    WHERE NEW.todo_group_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''todo-contact'', NEW.personal_task_id, NEW.related_contact_id
    WHERE NEW.personal_task_id IS NOT NULL AND NEW.related_contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_personal_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_personal_ad AFTER DELETE ON todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-group'' AND left_id = OLD.todo_group_id AND right_id = OLD.personal_task_id;
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''todo-contact'' AND left_id = OLD.personal_task_id AND right_id = OLD.related_contact_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_ai AFTER INSERT ON physical_items FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''physical-item-group'', NEW.physical_item_group_id, NEW.physical_item_id
    WHERE NEW.physical_item_group_id IS NOT NULL AND NEW.physical_item_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_au AFTER UPDATE ON physical_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''physical-item-group'' AND left_id = OLD.physical_item_group_id AND right_id = OLD.physical_item_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''physical-item-group'', NEW.physical_item_group_id, NEW.physical_item_id
    WHERE NEW.physical_item_group_id IS NOT NULL AND NEW.physical_item_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_ad AFTER DELETE ON physical_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''physical-item-group'' AND left_id = OLD.physical_item_group_id AND right_id = OLD.physical_item_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoices_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoices_ai AFTER INSERT ON payment_invoices FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-payer'', NEW.payment_invoice_id, NEW.payer_contact_id
    WHERE NEW.payment_invoice_id IS NOT NULL AND NEW.payer_contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoices_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoices_au AFTER UPDATE ON payment_invoices FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''invoice-payer'' AND left_id = OLD.payment_invoice_id AND right_id = OLD.payer_contact_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-payer'', NEW.payment_invoice_id, NEW.payer_contact_id
    WHERE NEW.payment_invoice_id IS NOT NULL AND NEW.payer_contact_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoices_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoices_ad AFTER DELETE ON payment_invoices FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''invoice-payer'' AND left_id = OLD.payment_invoice_id AND right_id = OLD.payer_contact_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_ai AFTER INSERT ON payment_invoice_lines FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-line'', NEW.payment_invoice_id, NEW.personal_task_id
    WHERE NEW.payment_invoice_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
  DELETE FROM object_relationship_edge_index
    WHERE relationship_type = ''invoice-file-receipt'' AND left_id = NEW.payment_invoice_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT DISTINCT ''invoice-file-receipt'', line.payment_invoice_id, receipt.file_id
    FROM payment_invoice_line_receipts_join AS receipt
    JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)
    WHERE line.payment_invoice_id = NEW.payment_invoice_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_au AFTER UPDATE ON payment_invoice_lines FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''invoice-line'' AND left_id = OLD.payment_invoice_id AND right_id = OLD.personal_task_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-line'', candidate.payment_invoice_id, candidate.personal_task_id
    FROM payment_invoice_lines AS candidate
    WHERE ''invoice-line'' = ''invoice-line'' AND candidate.payment_invoice_id = OLD.payment_invoice_id AND candidate.personal_task_id = OLD.personal_task_id
    LIMIT 1;
  DELETE FROM object_relationship_edge_index
    WHERE relationship_type = ''invoice-file-receipt'' AND left_id = OLD.payment_invoice_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT DISTINCT ''invoice-file-receipt'', line.payment_invoice_id, receipt.file_id
    FROM payment_invoice_line_receipts_join AS receipt
    JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)
    WHERE line.payment_invoice_id = OLD.payment_invoice_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-line'', NEW.payment_invoice_id, NEW.personal_task_id
    WHERE NEW.payment_invoice_id IS NOT NULL AND NEW.personal_task_id IS NOT NULL;
  DELETE FROM object_relationship_edge_index
    WHERE relationship_type = ''invoice-file-receipt'' AND left_id = NEW.payment_invoice_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT DISTINCT ''invoice-file-receipt'', line.payment_invoice_id, receipt.file_id
    FROM payment_invoice_line_receipts_join AS receipt
    JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)
    WHERE line.payment_invoice_id = NEW.payment_invoice_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_ad AFTER DELETE ON payment_invoice_lines FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''invoice-line'' AND left_id = OLD.payment_invoice_id AND right_id = OLD.personal_task_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''invoice-line'', candidate.payment_invoice_id, candidate.personal_task_id
    FROM payment_invoice_lines AS candidate
    WHERE ''invoice-line'' = ''invoice-line'' AND candidate.payment_invoice_id = OLD.payment_invoice_id AND candidate.personal_task_id = OLD.personal_task_id
    LIMIT 1;
  DELETE FROM object_relationship_edge_index
    WHERE relationship_type = ''invoice-file-receipt'' AND left_id = OLD.payment_invoice_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT DISTINCT ''invoice-file-receipt'', line.payment_invoice_id, receipt.file_id
    FROM payment_invoice_line_receipts_join AS receipt
    JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)
    WHERE line.payment_invoice_id = OLD.payment_invoice_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal2_trackers_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal2_trackers_ai AFTER INSERT ON journal2_trackers FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''journal-group'', NEW.journal_group_id, NEW.tracker_id
    WHERE NEW.journal_group_id IS NOT NULL AND NEW.tracker_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal2_trackers_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal2_trackers_au AFTER UPDATE ON journal2_trackers FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''journal-group'' AND left_id = OLD.journal_group_id AND right_id = OLD.tracker_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''journal-group'', NEW.journal_group_id, NEW.tracker_id
    WHERE NEW.journal_group_id IS NOT NULL AND NEW.tracker_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal2_trackers_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal2_trackers_ad AFTER DELETE ON journal2_trackers FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''journal-group'' AND left_id = OLD.journal_group_id AND right_id = OLD.tracker_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal3_entries_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal3_entries_ai AFTER INSERT ON journal3_entries FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''tracker-entry'', NEW.tracker_id, NEW.journal_entry_id
    WHERE NEW.tracker_id IS NOT NULL AND NEW.journal_entry_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal3_entries_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal3_entries_au AFTER UPDATE ON journal3_entries FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''tracker-entry'' AND left_id = OLD.tracker_id AND right_id = OLD.journal_entry_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''tracker-entry'', NEW.tracker_id, NEW.journal_entry_id
    WHERE NEW.tracker_id IS NOT NULL AND NEW.journal_entry_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal3_entries_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal3_entries_ad AFTER DELETE ON journal3_entries FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''tracker-entry'' AND left_id = OLD.tracker_id AND right_id = OLD.journal_entry_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_ai AFTER INSERT ON calendar_events FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''routine-event'', NEW.calendar_routine_id, NEW.calendar_event_id
    WHERE NEW.calendar_routine_id IS NOT NULL AND NEW.calendar_event_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_au AFTER UPDATE ON calendar_events FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''routine-event'' AND left_id = OLD.calendar_routine_id AND right_id = OLD.calendar_event_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''routine-event'', NEW.calendar_routine_id, NEW.calendar_event_id
    WHERE NEW.calendar_routine_id IS NOT NULL AND NEW.calendar_event_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_ad AFTER DELETE ON calendar_events FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''routine-event'' AND left_id = OLD.calendar_routine_id AND right_id = OLD.calendar_event_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_content_items_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_content_items_ai AFTER INSERT ON content_items FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''content-group'', NEW.content_group_id, NEW.content_id
    WHERE NEW.content_group_id IS NOT NULL AND NEW.content_id IS NOT NULL;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''content-file'', NEW.content_id, NEW.primary_file_id
    WHERE NEW.content_id IS NOT NULL AND NEW.primary_file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_content_items_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_content_items_au AFTER UPDATE ON content_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-group'' AND left_id = OLD.content_group_id AND right_id = OLD.content_id;
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-file'' AND left_id = OLD.content_id AND right_id = OLD.primary_file_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''content-group'', NEW.content_group_id, NEW.content_id
    WHERE NEW.content_group_id IS NOT NULL AND NEW.content_id IS NOT NULL;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''content-file'', NEW.content_id, NEW.primary_file_id
    WHERE NEW.content_id IS NOT NULL AND NEW.primary_file_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_content_items_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_content_items_ad AFTER DELETE ON content_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-group'' AND left_id = OLD.content_group_id AND right_id = OLD.content_id;
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''content-file'' AND left_id = OLD.content_id AND right_id = OLD.primary_file_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_jobs_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_jobs_ai AFTER INSERT ON video_jobs FOR EACH ROW BEGIN
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''script-content'', NEW.video_script_id, NEW.content_id
    WHERE NEW.video_script_id IS NOT NULL AND NEW.content_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_jobs_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_jobs_au AFTER UPDATE ON video_jobs FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''script-content'' AND left_id = OLD.video_script_id AND right_id = OLD.content_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''script-content'', candidate.video_script_id, candidate.content_id
    FROM video_jobs AS candidate
    WHERE ''script-content'' = ''script-content'' AND candidate.video_script_id = OLD.video_script_id AND candidate.content_id = OLD.content_id
    LIMIT 1;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''script-content'', NEW.video_script_id, NEW.content_id
    WHERE NEW.video_script_id IS NOT NULL AND NEW.content_id IS NOT NULL;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_jobs_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_jobs_ad AFTER DELETE ON video_jobs FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE relationship_type = ''script-content'' AND left_id = OLD.video_script_id AND right_id = OLD.content_id;
  INSERT IGNORE INTO object_relationship_edge_index (relationship_type, left_id, right_id)
    SELECT ''script-content'', candidate.video_script_id, candidate.content_id
    FROM video_jobs AS candidate
    WHERE ''script-content'' = ''script-content'' AND candidate.video_script_id = OLD.video_script_id AND candidate.content_id = OLD.content_id
    LIMIT 1;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_contacts_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_contacts_bd BEFORE DELETE ON contacts FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''event-contact'', ''event-contact-owned'', ''thing-contact'', ''thing-contact-owned'', ''todo-contact'', ''invoice-payer'') AND right_id = OLD.contact_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_files_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_files_bd BEFORE DELETE ON files FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''invoice-file-receipt'', ''thing-file'', ''thing-file-owned'', ''correspondence-file'', ''content-file'') AND right_id = OLD.file_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_calendar_events_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_calendar_events_bd BEFORE DELETE ON calendar_events FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''event-contact'', ''event-contact-owned'', ''todo-event'', ''todo-event-owned'', ''event-correspondence'') AND left_id = OLD.calendar_event_id) OR (relationship_type IN (''routine-event'') AND right_id = OLD.calendar_event_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_calendar_routines_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_calendar_routines_bd BEFORE DELETE ON calendar_routines FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''routine-event'') AND left_id = OLD.calendar_routine_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_todo_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_todo_groups_bd BEFORE DELETE ON todo_groups FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''todo-group'') AND left_id = OLD.todo_group_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_todo_personal_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_todo_personal_bd BEFORE DELETE ON todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''todo-content'', ''todo-correspondence'', ''todo-contact'') AND left_id = OLD.personal_task_id) OR (relationship_type IN (''todo-event'', ''todo-event-owned'', ''thing-todo'', ''thing-todo-owned'', ''todo-group'', ''invoice-line'') AND right_id = OLD.personal_task_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_payment_invoices_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_payment_invoices_bd BEFORE DELETE ON payment_invoices FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''invoice-file-receipt'', ''invoice-payer'', ''invoice-line'') AND left_id = OLD.payment_invoice_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_journal1_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_journal1_groups_bd BEFORE DELETE ON journal1_groups FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''journal-group'') AND left_id = OLD.journal_group_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_journal2_trackers_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_journal2_trackers_bd BEFORE DELETE ON journal2_trackers FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''tracker-entry'') AND left_id = OLD.tracker_id) OR (relationship_type IN (''journal-group'') AND right_id = OLD.tracker_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_journal3_entries_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_journal3_entries_bd BEFORE DELETE ON journal3_entries FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''tracker-entry'') AND right_id = OLD.journal_entry_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_content_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_content_groups_bd BEFORE DELETE ON content_groups FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''content-group'') AND left_id = OLD.content_group_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_content_items_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_content_items_bd BEFORE DELETE ON content_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''content-file'') AND left_id = OLD.content_id) OR (relationship_type IN (''todo-content'', ''thing-content'', ''thing-content-owned'', ''content-group'', ''script-content'') AND right_id = OLD.content_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_physical_item_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_physical_item_groups_bd BEFORE DELETE ON physical_item_groups FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''physical-item-group'') AND left_id = OLD.physical_item_group_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_physical_items_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_physical_items_bd BEFORE DELETE ON physical_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''thing-todo'', ''thing-todo-owned'', ''thing-content'', ''thing-content-owned'', ''thing-file'', ''thing-file-owned'', ''thing-contact'', ''thing-contact-owned'') AND left_id = OLD.physical_item_id) OR (relationship_type IN (''physical-item-group'') AND right_id = OLD.physical_item_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_video_scripts_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_video_scripts_bd BEFORE DELETE ON video_scripts FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''script-content'') AND left_id = OLD.video_script_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_correspondence_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_correspondence_bd BEFORE DELETE ON correspondence FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index WHERE (relationship_type IN (''correspondence-file'') AND left_id = OLD.correspondence_id) OR (relationship_type IN (''todo-correspondence'', ''event-correspondence'') AND right_id = OLD.correspondence_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

-- end migration 0067

-- migration 0066: store-json-shaped-values-as-text
-- writer downtime: required while MariaDB removes JSON-validity constraints
-- and changes the five JSON aliases to explicit LONGTEXT columns. The matching
-- application no longer relies on database-side JSON validation.
-- locking: each ALTER TABLE takes a metadata lock. MariaDB already implements
-- JSON as LONGTEXT, so the column changes are storage-compatible and do not
-- intentionally rewrite any value.
-- recovery: MariaDB DDL commits implicitly. Every constraint drop, constraint
-- add, and column modification is replayable. Keep writers stopped and rerun
-- the complete migration after a partial commit, then verify before restart.

ALTER TABLE activity_events
  DROP CONSTRAINT IF EXISTS activity_events_payload_json;

ALTER TABLE video_scripts
  DROP CONSTRAINT IF EXISTS video_scripts_json;

ALTER TABLE video_scripts
  ADD CONSTRAINT IF NOT EXISTS video_scripts_script_json_length
    CHECK (CHAR_LENGTH(script_json) <= 500000);

ALTER TABLE video_jobs
  DROP CONSTRAINT IF EXISTS video_jobs_json;

ALTER TABLE correspondence
  DROP CONSTRAINT IF EXISTS email_keywords_json,
  DROP CONSTRAINT IF EXISTS source_metadata_json,
  MODIFY COLUMN email_keywords_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
    COMMENT 'Sorted JSON array of active provider-owned JMAP email keywords such as $seen, $flagged, $answered, and $draft. Stored as text and null for non-email correspondence.',
  MODIFY COLUMN source_metadata_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
    COMMENT 'Bounded provider observation metadata not represented by canonical correspondence columns, such as Google Messages transport evidence, reactions, attachment descriptors, timestamp precision, and thread presentation. Stored as text and contains no authentication credentials or attachment bytes.';

ALTER TABLE correspondence_source_aliases
  DROP CONSTRAINT IF EXISTS source_metadata_json,
  MODIFY COLUMN source_metadata_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
    COMMENT 'Bounded provider observation metadata retained for this additional source identity, including transport evidence, reactions, attachment descriptors, and timestamp precision. Stored as text and contains no authentication credentials or attachment bytes.';

ALTER TABLE object_relationship_edge_index
  DROP CONSTRAINT IF EXISTS source_key_json,
  DROP CONSTRAINT IF EXISTS attributes_json,
  MODIFY COLUMN source_key_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL
    COMMENT 'Compact identity of the exact authoritative source row. Format: JSON object encoded as text.',
  MODIFY COLUMN attributes_json LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL
    COMMENT 'Owning-domain relationship metadata retained without interpretation. Format: JSON object encoded as text.';

-- end migration 0066

-- migration 0065: indexed-object-relationship-projection
-- writer downtime: required while the complete relationship projection is
-- copied, its public view is redirected, and source-table maintenance triggers
-- are installed. No authoritative relationship or domain row is changed.
-- locking: creating and populating the derived index reads every relationship
-- source and writes two directed projection rows per canonical relationship.
-- Trigger creation and view replacement take metadata locks on their source
-- tables. The derived index may require substantial temporary disk space.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped and rerun the
-- complete migration after a partial commit. Replay clears and rebuilds only
-- the derived index, replaces both views, and recreates every maintenance
-- trigger before the schema version can advance.

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges_source AS
-- Complete recomputation source over all sixteen physical _join
-- tables plus the direct native relationships used by the interactive object
-- network. Each canonical relationship is emitted in both directions. The
-- owning tables remain authoritative, attributes_json preserves domain
-- qualifiers without interpreting them, and consumers still decide which
-- endpoint types are first-class and hydrate exact bindings through their
-- owning reads. This deliberately expensive projection supports initial
-- population, verification, and repair of the indexed read model; ordinary
-- interactive reads use object_relationship_edges and never scan this view.
-- sourceOfTruth: false
-- derivedFrom: ["activity_event_files_join", "contacts_tags_join", "calendar_event_contacts_join", "payment_invoice_line_receipts_join", "calendar_events_todo_join", "todo_content_join", "physical_items_todo_join", "physical_items_content_join", "physical_items_files_join", "physical_items_contacts_join", "video_script_sources_join", "todo_correspondence_join", "calendar_events_correspondence_join", "correspondence_files_join", "correspondence_participants_join", "correspondence_email_mailboxes_join", "todo_personal", "physical_items", "payment_invoices", "payment_invoice_lines", "journal2_trackers", "journal3_entries", "calendar_events", "content_items", "video_jobs"]
-- from_type: Domain-qualified type of the lookup endpoint for this directed row.
-- from_id: Text-preserving local or provider identifier of the lookup endpoint; first-class consumers restore the declared scalar type during hydration.
-- relationship_type: Stable application relationship name shared by both directions of one edge.
-- to_type: Domain-qualified type of the related endpoint.
-- to_id: Text-preserving local or provider identifier of the related endpoint.
-- relationship_family: Broad structural family such as membership, attachment, participation, provenance, or billing.
-- source_table: Authoritative table containing the relationship or the direct foreign key from which it is projected.
-- source_key_json: Compact JSON object identifying the exact authoritative source row.
-- created_at_utc: Relationship creation time only when the owning source records that exact fact; otherwise null.
-- relationship_qualifier: Compact owning-domain role or kind needed for bounded filtering and simple-connection behavior.
-- sort_order: Owning-domain ordering value when the relationship has one; otherwise null.
-- attributes_json: Owning-domain relationship metadata retained without interpretation. Format: JSON object encoded as text.
-- is_reverse: 0 for the canonical source-table direction and 1 for the generated inverse lookup row.
WITH canonical_edges AS (
  SELECT
    'activity.event' AS left_type,
    CAST(link.event_id AS CHAR) AS left_id,
    'activity-file' AS relationship_type,
    'files.file' AS right_type,
    CAST(link.file_id AS CHAR) AS right_id,
    'attachment' AS relationship_family,
    'activity_event_files_join' AS source_table,
    JSON_OBJECT('event_id', link.event_id, 'file_id', link.file_id) AS source_key_json,
    NULL AS created_at_utc,
    link.file_role AS relationship_qualifier,
    link.ordinal AS sort_order,
    JSON_OBJECT('file_role', link.file_role, 'ordinal', link.ordinal) AS attributes_json
  FROM activity_event_files_join AS link

  UNION ALL
  SELECT
    CASE WHEN link.record_type = 'contact' THEN 'contacts.contact'
         ELSE CONCAT('record.', link.record_type) END,
    link.record_id,
    'record-tag',
    'contacts.tag',
    CAST(link.tag_id AS CHAR),
    'classification',
    'contacts_tags_join',
    JSON_OBJECT('tag_id', link.tag_id, 'record_type', link.record_type, 'record_id', link.record_id),
    link.created_at_utc,
    link.record_type,
    NULL,
    JSON_OBJECT('record_type', link.record_type)
  FROM contacts_tags_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'event-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'participation',
    'calendar_event_contacts_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'contact_id', link.contact_id,
                'participant_role', link.participant_role),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'response_status', link.response_status)
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT
    'payments.invoice_line', CAST(link.payment_invoice_line_id AS CHAR), 'invoice-line-receipt',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'payment_invoice_line_receipts_join',
    JSON_OBJECT('payment_invoice_line_id', link.payment_invoice_line_id, 'file_id', link.file_id),
    link.created_at_utc, NULL, NULL,
    JSON_OBJECT('display_name_snapshot', link.display_name_snapshot,
                'mime_type_snapshot', link.mime_type_snapshot,
                'sha256_snapshot', link.sha256_snapshot)
  FROM payment_invoice_line_receipts_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'todo-event',
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'scheduling',
    'calendar_events_todo_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'personal_task_id', link.personal_task_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM calendar_events_todo_join AS link

  UNION ALL
  SELECT
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'todo-content',
    'video.content_item', CAST(link.content_id AS CHAR), 'association',
    'todo_content_join',
    JSON_OBJECT('personal_task_id', link.personal_task_id, 'content_id', link.content_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM todo_content_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-todo',
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'association',
    'physical_items_todo_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'personal_task_id', link.personal_task_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM physical_items_todo_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-content',
    'video.content_item', CAST(link.content_id AS CHAR), 'association',
    'physical_items_content_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'content_id', link.content_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM physical_items_content_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-file',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'physical_items_files_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'file_id', link.file_id),
    link.created_at_utc, link.file_role, link.sort_order,
    JSON_OBJECT('file_role', link.file_role, 'sort_order', link.sort_order)
  FROM physical_items_files_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'association',
    'physical_items_contacts_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'contact_id', link.contact_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM physical_items_contacts_join AS link

  UNION ALL
  SELECT
    'video.script', CAST(link.video_script_id AS CHAR), 'script-source',
    'activity.event', CAST(link.request_event_id AS CHAR), 'provenance',
    'video_script_sources_join',
    JSON_OBJECT('video_script_id', link.video_script_id, 'request_event_id', link.request_event_id),
    NULL, NULL, link.source_order,
    JSON_OBJECT('source_order', link.source_order)
  FROM video_script_sources_join AS link

  UNION ALL
  SELECT
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'todo-correspondence',
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence',
    'todo_correspondence_join',
    JSON_OBJECT('personal_task_id', link.personal_task_id, 'correspondence_id', link.correspondence_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM todo_correspondence_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'event-correspondence',
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence',
    'calendar_events_correspondence_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'correspondence_id', link.correspondence_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-file',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'correspondence_files_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'file_id', link.file_id),
    NULL, link.attachment_role, NULL,
    JSON_OBJECT('attachment_role', link.attachment_role)
  FROM correspondence_files_join AS link

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'participation',
    'correspondence_participants_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'participant_role', link.participant_role,
                'address_value', link.address_value),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'contact_method_id', link.contact_method_id,
                'address_value', link.address_value, 'display_name', link.display_name)
  FROM correspondence_participants_join AS link
  WHERE link.contact_id IS NOT NULL

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-contact-method',
    'contacts.contact_method', CAST(link.contact_method_id AS CHAR), 'participation',
    'correspondence_participants_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'participant_role', link.participant_role,
                'address_value', link.address_value),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'contact_id', link.contact_id,
                'address_value', link.address_value, 'display_name', link.display_name)
  FROM correspondence_participants_join AS link
  WHERE link.contact_method_id IS NOT NULL

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-email-mailbox',
    'email.mailbox', link.mailbox_id, 'membership',
    'correspondence_email_mailboxes_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id,
                'source_account_key', link.source_account_key, 'mailbox_id', link.mailbox_id),
    link.created_at_utc, mailbox.role, mailbox.sort_order,
    JSON_OBJECT('source_account_key', link.source_account_key, 'mailbox_name', mailbox.name,
                'mailbox_role', mailbox.role)
  FROM correspondence_email_mailboxes_join AS link
  JOIN jmap_email_mailboxes AS mailbox
    ON mailbox.source_account_key = link.source_account_key AND mailbox.mailbox_id = link.mailbox_id

  UNION ALL
  SELECT
    'todos.todo_group', CAST(task.todo_group_id AS CHAR), 'todo-group',
    'todos.personal_task', CAST(task.personal_task_id AS CHAR), 'membership',
    'todo_personal', JSON_OBJECT('personal_task_id', task.personal_task_id),
    NULL, NULL, task.sort_position, JSON_OBJECT()
  FROM todo_personal AS task

  UNION ALL
  SELECT
    'things.physical_item_group', CAST(item.physical_item_group_id AS CHAR), 'physical-item-group',
    'things.physical_item', CAST(item.physical_item_id AS CHAR), 'membership',
    'physical_items', JSON_OBJECT('physical_item_id', item.physical_item_id),
    item.created_at_utc, NULL, item.sort_position, JSON_OBJECT()
  FROM physical_items AS item

  UNION ALL
  SELECT
    'todos.personal_task', CAST(task.personal_task_id AS CHAR), 'todo-contact',
    'contacts.contact', CAST(task.related_contact_id AS CHAR), 'association',
    'todo_personal', JSON_OBJECT('personal_task_id', task.personal_task_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM todo_personal AS task
  WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(invoice.payment_invoice_id AS CHAR), 'invoice-payer',
    'contacts.contact', CAST(invoice.payer_contact_id AS CHAR), 'billing',
    'payment_invoices', JSON_OBJECT('payment_invoice_id', invoice.payment_invoice_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM payment_invoices AS invoice
  WHERE invoice.payer_contact_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(line.payment_invoice_id AS CHAR), 'invoice-line',
    'todos.personal_task', CAST(line.personal_task_id AS CHAR), 'billing',
    'payment_invoice_lines', JSON_OBJECT('payment_invoice_line_id', line.payment_invoice_line_id),
    line.created_at_utc, line.line_source, line.line_position,
    JSON_OBJECT('payment_invoice_line_id', line.payment_invoice_line_id,
                'line_source', line.line_source, 'line_position', line.line_position)
  FROM payment_invoice_lines AS line
  WHERE line.personal_task_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(line.payment_invoice_id AS CHAR), 'invoice-line-receipt',
    'files.file', CAST(receipt.file_id AS CHAR), 'attachment',
    'payment_invoice_line_receipts_join',
    JSON_OBJECT('payment_invoice_line_id', receipt.payment_invoice_line_id, 'file_id', receipt.file_id),
    receipt.created_at_utc, NULL, line.line_position,
    JSON_OBJECT('payment_invoice_line_id', receipt.payment_invoice_line_id,
                'line_position', line.line_position,
                'display_name_snapshot', receipt.display_name_snapshot,
                'mime_type_snapshot', receipt.mime_type_snapshot,
                'sha256_snapshot', receipt.sha256_snapshot)
  FROM payment_invoice_line_receipts_join AS receipt
  JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)

  UNION ALL
  SELECT
    'journal.group', CAST(tracker.journal_group_id AS CHAR), 'journal-group',
    'journal.tracker', CAST(tracker.tracker_id AS CHAR), 'membership',
    'journal2_trackers', JSON_OBJECT('tracker_id', tracker.tracker_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM journal2_trackers AS tracker

  UNION ALL
  SELECT
    'journal.tracker', CAST(entry.tracker_id AS CHAR), 'tracker-entry',
    'journal.entry', CAST(entry.journal_entry_id AS CHAR), 'membership',
    'journal3_entries', JSON_OBJECT('journal_entry_id', entry.journal_entry_id),
    entry.created_at_utc, NULL, NULL,
    JSON_OBJECT('occurred_at_utc', entry.occurred_at_utc)
  FROM journal3_entries AS entry

  UNION ALL
  SELECT
    'calendar.routine', CAST(event.calendar_routine_id AS CHAR), 'routine-event',
    'calendar.event', CAST(event.calendar_event_id AS CHAR), 'generation',
    'calendar_events', JSON_OBJECT('calendar_event_id', event.calendar_event_id),
    event.created_at_utc, NULL, NULL,
    JSON_OBJECT('routine_occurrence_key', event.routine_occurrence_key)
  FROM calendar_events AS event
  WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT
    'video.content_group', CAST(content.content_group_id AS CHAR), 'content-group',
    'video.content_item', CAST(content.content_id AS CHAR), 'membership',
    'content_items', JSON_OBJECT('content_id', content.content_id),
    content.created_at_utc, NULL, content.sequence, JSON_OBJECT()
  FROM content_items AS content

  UNION ALL
  SELECT
    'video.content_item', CAST(content.content_id AS CHAR), 'content-file',
    'files.file', CAST(content.primary_file_id AS CHAR), 'attachment',
    'content_items', JSON_OBJECT('content_id', content.content_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM content_items AS content
  WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT
    'video.script', CAST(job.video_script_id AS CHAR), 'script-content',
    'video.content_item', CAST(job.content_id AS CHAR), 'production',
    'video_jobs', JSON_OBJECT('video_job_id', job.video_job_id),
    job.created_at_utc, NULL, NULL,
    JSON_OBJECT('video_job_id', job.video_job_id, 'status', job.status)
  FROM video_jobs AS job
  WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT
  left_type AS from_type,
  left_id AS from_id,
  relationship_type,
  right_type AS to_type,
  right_id AS to_id,
  relationship_family,
  source_table,
  source_key_json,
  created_at_utc,
  relationship_qualifier,
  sort_order,
  attributes_json,
  0 AS is_reverse
FROM canonical_edges
UNION ALL
SELECT
  right_type AS from_type,
  right_id AS from_id,
  relationship_type,
  left_type AS to_type,
  left_id AS to_id,
  relationship_family,
  source_table,
  source_key_json,
  created_at_utc,
  relationship_qualifier,
  sort_order,
  attributes_json,
  1 AS is_reverse
FROM canonical_edges;

CREATE TABLE IF NOT EXISTS object_relationship_edge_index (
    from_type VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Domain-qualified type of the directed lookup endpoint.',
    from_id VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Text-preserving local or provider identifier of the directed lookup endpoint.',
    relationship_type VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable application relationship name shared by both directions of one edge.',
    to_type VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Domain-qualified type of the related endpoint.',
    to_id VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Text-preserving local or provider identifier of the related endpoint.',
    relationship_family VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Broad structural relationship family.',
    source_table VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Authoritative table containing the relationship or direct foreign key.',
    source_key_json JSON NOT NULL COMMENT 'Compact identity of the exact authoritative source row.',
    source_key_sha256 BINARY(32) NOT NULL COMMENT 'Deterministic digest of source_key_json used only for indexed maintenance and uniqueness.',
    created_at_utc DATETIME(3) COMMENT 'Relationship creation instant when the authoritative source records that exact fact.',
    relationship_qualifier VARCHAR(255) COMMENT 'Compact owning-domain role or kind used by bounded filtering and simple-connection behavior.',
    sort_order BIGINT COMMENT 'Owning-domain ordering value when the relationship has one.',
    attributes_json JSON NOT NULL COMMENT 'Owning-domain relationship metadata retained without interpretation.',
    is_reverse TINYINT NOT NULL COMMENT '0 for the canonical source direction and 1 for its inverse lookup row.',
    PRIMARY KEY (source_table, source_key_sha256, relationship_type, from_type, to_type, is_reverse),
    KEY object_relationship_edge_lookup (from_type, from_id, to_type, to_id),
    KEY object_relationship_edge_target (to_type, to_id, from_type, from_id),
    CONSTRAINT object_relationship_edge_direction CHECK (is_reverse IN (0, 1))
) ENGINE=InnoDB COMMENT='Transactionally maintained indexed read model for the complete native object relationship projection. Authoritative domain tables and join tables remain the source of truth; database triggers maintain both directed lookup rows for each current relationship. The public object_relationship_edges view is the only ordinary consumer surface. Sensitivity: Contains private object identifiers and relationship metadata copied from native domain tables.';

DELETE FROM object_relationship_edge_index;

INSERT INTO object_relationship_edge_index (
  from_type, from_id, relationship_type, to_type, to_id,
  relationship_family, source_table, source_key_json, source_key_sha256,
  created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
)
SELECT from_type, from_id, relationship_type, to_type, to_id,
       relationship_family, source_table, source_key_json,
       UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)),
       created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
FROM object_relationship_edges_source;

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges AS
-- Indexed read-only consumer surface for current native relationship edges.
-- The owning domain tables remain authoritative; object_relationship_edge_index
-- is maintained transactionally by database triggers and can be rebuilt from
-- object_relationship_edges_source.
SELECT from_type, from_id, relationship_type, to_type, to_id,
       relationship_family, source_table, source_key_json, created_at_utc,
       relationship_qualifier, sort_order, attributes_json, is_reverse
FROM object_relationship_edge_index;

DROP TRIGGER IF EXISTS ore_activity_event_files_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_activity_event_files_join_ai AFTER INSERT ON activity_event_files_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''activity.event'' AS left_type,
      CAST(NEW.event_id AS CHAR) AS left_id,
      ''activity-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''activity_event_files_join'' AS source_table,
      JSON_OBJECT(''event_id'', NEW.event_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.ordinal AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''ordinal'', NEW.ordinal) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''activity.event'' AS left_type,
      CAST(NEW.event_id AS CHAR) AS left_id,
      ''activity-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''activity_event_files_join'' AS source_table,
      JSON_OBJECT(''event_id'', NEW.event_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.ordinal AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''ordinal'', NEW.ordinal) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_activity_event_files_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_activity_event_files_join_au AFTER UPDATE ON activity_event_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''activity_event_files_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''event_id'', OLD.event_id, ''file_id'', OLD.file_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''activity.event'' AS left_type,
      CAST(NEW.event_id AS CHAR) AS left_id,
      ''activity-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''activity_event_files_join'' AS source_table,
      JSON_OBJECT(''event_id'', NEW.event_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.ordinal AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''ordinal'', NEW.ordinal) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''activity.event'' AS left_type,
      CAST(NEW.event_id AS CHAR) AS left_id,
      ''activity-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''activity_event_files_join'' AS source_table,
      JSON_OBJECT(''event_id'', NEW.event_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.ordinal AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''ordinal'', NEW.ordinal) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_activity_event_files_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_activity_event_files_join_ad AFTER DELETE ON activity_event_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''activity_event_files_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''event_id'', OLD.event_id, ''file_id'', OLD.file_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_contacts_tags_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_contacts_tags_join_ai AFTER INSERT ON contacts_tags_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      CASE WHEN NEW.record_type = ''contact'' THEN ''contacts.contact''
         ELSE CONCAT(''record.'', NEW.record_type) END AS left_type,
      NEW.record_id AS left_id,
      ''record-tag'' AS relationship_type,
      ''contacts.tag'' AS right_type,
      CAST(NEW.tag_id AS CHAR) AS right_id,
      ''classification'' AS relationship_family,
      ''contacts_tags_join'' AS source_table,
      JSON_OBJECT(''tag_id'', NEW.tag_id, ''record_type'', NEW.record_type, ''record_id'', NEW.record_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.record_type AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''record_type'', NEW.record_type) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      CASE WHEN NEW.record_type = ''contact'' THEN ''contacts.contact''
         ELSE CONCAT(''record.'', NEW.record_type) END AS left_type,
      NEW.record_id AS left_id,
      ''record-tag'' AS relationship_type,
      ''contacts.tag'' AS right_type,
      CAST(NEW.tag_id AS CHAR) AS right_id,
      ''classification'' AS relationship_family,
      ''contacts_tags_join'' AS source_table,
      JSON_OBJECT(''tag_id'', NEW.tag_id, ''record_type'', NEW.record_type, ''record_id'', NEW.record_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.record_type AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''record_type'', NEW.record_type) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_contacts_tags_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_contacts_tags_join_au AFTER UPDATE ON contacts_tags_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''contacts_tags_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''tag_id'', OLD.tag_id, ''record_type'', OLD.record_type, ''record_id'', OLD.record_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      CASE WHEN NEW.record_type = ''contact'' THEN ''contacts.contact''
         ELSE CONCAT(''record.'', NEW.record_type) END AS left_type,
      NEW.record_id AS left_id,
      ''record-tag'' AS relationship_type,
      ''contacts.tag'' AS right_type,
      CAST(NEW.tag_id AS CHAR) AS right_id,
      ''classification'' AS relationship_family,
      ''contacts_tags_join'' AS source_table,
      JSON_OBJECT(''tag_id'', NEW.tag_id, ''record_type'', NEW.record_type, ''record_id'', NEW.record_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.record_type AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''record_type'', NEW.record_type) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      CASE WHEN NEW.record_type = ''contact'' THEN ''contacts.contact''
         ELSE CONCAT(''record.'', NEW.record_type) END AS left_type,
      NEW.record_id AS left_id,
      ''record-tag'' AS relationship_type,
      ''contacts.tag'' AS right_type,
      CAST(NEW.tag_id AS CHAR) AS right_id,
      ''classification'' AS relationship_family,
      ''contacts_tags_join'' AS source_table,
      JSON_OBJECT(''tag_id'', NEW.tag_id, ''record_type'', NEW.record_type, ''record_id'', NEW.record_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.record_type AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''record_type'', NEW.record_type) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_contacts_tags_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_contacts_tags_join_ad AFTER DELETE ON contacts_tags_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''contacts_tags_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''tag_id'', OLD.tag_id, ''record_type'', OLD.record_type, ''record_id'', OLD.record_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_event_contacts_join_ai AFTER INSERT ON calendar_event_contacts_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''calendar_event_contacts_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''contact_id'', NEW.contact_id,
                ''participant_role'', NEW.participant_role) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''response_status'', NEW.response_status) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''calendar_event_contacts_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''contact_id'', NEW.contact_id,
                ''participant_role'', NEW.participant_role) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''response_status'', NEW.response_status) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_event_contacts_join_au AFTER UPDATE ON calendar_event_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_event_contacts_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id, ''contact_id'', OLD.contact_id,
                ''participant_role'', OLD.participant_role) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''calendar_event_contacts_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''contact_id'', NEW.contact_id,
                ''participant_role'', NEW.participant_role) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''response_status'', NEW.response_status) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''calendar_event_contacts_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''contact_id'', NEW.contact_id,
                ''participant_role'', NEW.participant_role) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''response_status'', NEW.response_status) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_event_contacts_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_event_contacts_join_ad AFTER DELETE ON calendar_event_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_event_contacts_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id, ''contact_id'', OLD.contact_id,
                ''participant_role'', OLD.participant_role) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_line_receipts_join_ai AFTER INSERT ON payment_invoice_line_receipts_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice_line'' AS left_type,
      CAST(NEW.payment_invoice_line_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice_line'' AS left_type,
      CAST(NEW.payment_invoice_line_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(line.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      line.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_position'', line.line_position,
                ''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json
    FROM payment_invoice_lines AS line WHERE line.payment_invoice_line_id = NEW.payment_invoice_line_id) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(line.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      line.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_position'', line.line_position,
                ''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json
    FROM payment_invoice_lines AS line WHERE line.payment_invoice_line_id = NEW.payment_invoice_line_id) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_line_receipts_join_au AFTER UPDATE ON payment_invoice_line_receipts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''payment_invoice_line_receipts_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''payment_invoice_line_id'', OLD.payment_invoice_line_id, ''file_id'', OLD.file_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice_line'' AS left_type,
      CAST(NEW.payment_invoice_line_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice_line'' AS left_type,
      CAST(NEW.payment_invoice_line_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(line.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      line.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_position'', line.line_position,
                ''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json
    FROM payment_invoice_lines AS line WHERE line.payment_invoice_line_id = NEW.payment_invoice_line_id) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(line.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line-receipt'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''payment_invoice_line_receipts_join'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      line.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_position'', line.line_position,
                ''display_name_snapshot'', NEW.display_name_snapshot,
                ''mime_type_snapshot'', NEW.mime_type_snapshot,
                ''sha256_snapshot'', NEW.sha256_snapshot) AS attributes_json
    FROM payment_invoice_lines AS line WHERE line.payment_invoice_line_id = NEW.payment_invoice_line_id) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_line_receipts_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_line_receipts_join_ad AFTER DELETE ON payment_invoice_line_receipts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''payment_invoice_line_receipts_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''payment_invoice_line_id'', OLD.payment_invoice_line_id, ''file_id'', OLD.file_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_todo_join_ai AFTER INSERT ON calendar_events_todo_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''todo-event'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''scheduling'' AS relationship_family,
      ''calendar_events_todo_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''todo-event'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''scheduling'' AS relationship_family,
      ''calendar_events_todo_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_todo_join_au AFTER UPDATE ON calendar_events_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_events_todo_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id, ''personal_task_id'', OLD.personal_task_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''todo-event'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''scheduling'' AS relationship_family,
      ''calendar_events_todo_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''todo-event'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''scheduling'' AS relationship_family,
      ''calendar_events_todo_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_todo_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_todo_join_ad AFTER DELETE ON calendar_events_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_events_todo_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id, ''personal_task_id'', OLD.personal_task_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_content_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_content_join_ai AFTER INSERT ON todo_content_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_content_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_content_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_content_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_content_join_au AFTER UPDATE ON todo_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''todo_content_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''personal_task_id'', OLD.personal_task_id, ''content_id'', OLD.content_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_content_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_content_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_content_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_content_join_ad AFTER DELETE ON todo_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''todo_content_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''personal_task_id'', OLD.personal_task_id, ''content_id'', OLD.content_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_todo_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_todo_join_ai AFTER INSERT ON physical_items_todo_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-todo'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_todo_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-todo'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_todo_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_todo_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_todo_join_au AFTER UPDATE ON physical_items_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_todo_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''personal_task_id'', OLD.personal_task_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-todo'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_todo_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-todo'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_todo_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_todo_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_todo_join_ad AFTER DELETE ON physical_items_todo_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_todo_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''personal_task_id'', OLD.personal_task_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_content_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_content_join_ai AFTER INSERT ON physical_items_content_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_content_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_content_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_content_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_content_join_au AFTER UPDATE ON physical_items_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_content_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''content_id'', OLD.content_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_content_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_content_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_content_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_content_join_ad AFTER DELETE ON physical_items_content_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_content_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''content_id'', OLD.content_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_files_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_files_join_ai AFTER INSERT ON physical_items_files_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''physical_items_files_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.sort_order AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''sort_order'', NEW.sort_order) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''physical_items_files_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.sort_order AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''sort_order'', NEW.sort_order) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_files_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_files_join_au AFTER UPDATE ON physical_items_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_files_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''file_id'', OLD.file_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''physical_items_files_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.sort_order AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''sort_order'', NEW.sort_order) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''physical_items_files_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''file_id'', NEW.file_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.file_role AS relationship_qualifier,
      NEW.sort_order AS sort_order,
      JSON_OBJECT(''file_role'', NEW.file_role, ''sort_order'', NEW.sort_order) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_files_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_files_join_ad AFTER DELETE ON physical_items_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_files_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''file_id'', OLD.file_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_contacts_join_ai AFTER INSERT ON physical_items_contacts_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_contacts_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''contact_id'', NEW.contact_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_contacts_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''contact_id'', NEW.contact_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_contacts_join_au AFTER UPDATE ON physical_items_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_contacts_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''contact_id'', OLD.contact_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_contacts_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''contact_id'', NEW.contact_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item'' AS left_type,
      CAST(NEW.physical_item_id AS CHAR) AS left_id,
      ''thing-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''physical_items_contacts_join'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id, ''contact_id'', NEW.contact_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.relationship_kind AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''relationship_kind'', NEW.relationship_kind) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_contacts_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_contacts_join_ad AFTER DELETE ON physical_items_contacts_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items_contacts_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id, ''contact_id'', OLD.contact_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_script_sources_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_script_sources_join_ai AFTER INSERT ON video_script_sources_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-source'' AS relationship_type,
      ''activity.event'' AS right_type,
      CAST(NEW.request_event_id AS CHAR) AS right_id,
      ''provenance'' AS relationship_family,
      ''video_script_sources_join'' AS source_table,
      JSON_OBJECT(''video_script_id'', NEW.video_script_id, ''request_event_id'', NEW.request_event_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.source_order AS sort_order,
      JSON_OBJECT(''source_order'', NEW.source_order) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-source'' AS relationship_type,
      ''activity.event'' AS right_type,
      CAST(NEW.request_event_id AS CHAR) AS right_id,
      ''provenance'' AS relationship_family,
      ''video_script_sources_join'' AS source_table,
      JSON_OBJECT(''video_script_id'', NEW.video_script_id, ''request_event_id'', NEW.request_event_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.source_order AS sort_order,
      JSON_OBJECT(''source_order'', NEW.source_order) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_script_sources_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_script_sources_join_au AFTER UPDATE ON video_script_sources_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''video_script_sources_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''video_script_id'', OLD.video_script_id, ''request_event_id'', OLD.request_event_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-source'' AS relationship_type,
      ''activity.event'' AS right_type,
      CAST(NEW.request_event_id AS CHAR) AS right_id,
      ''provenance'' AS relationship_family,
      ''video_script_sources_join'' AS source_table,
      JSON_OBJECT(''video_script_id'', NEW.video_script_id, ''request_event_id'', NEW.request_event_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.source_order AS sort_order,
      JSON_OBJECT(''source_order'', NEW.source_order) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-source'' AS relationship_type,
      ''activity.event'' AS right_type,
      CAST(NEW.request_event_id AS CHAR) AS right_id,
      ''provenance'' AS relationship_family,
      ''video_script_sources_join'' AS source_table,
      JSON_OBJECT(''video_script_id'', NEW.video_script_id, ''request_event_id'', NEW.request_event_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.source_order AS sort_order,
      JSON_OBJECT(''source_order'', NEW.source_order) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_script_sources_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_script_sources_join_ad AFTER DELETE ON video_script_sources_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''video_script_sources_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''video_script_id'', OLD.video_script_id, ''request_event_id'', OLD.request_event_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_correspondence_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_correspondence_join_ai AFTER INSERT ON todo_correspondence_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''todo_correspondence_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''todo_correspondence_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_correspondence_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_correspondence_join_au AFTER UPDATE ON todo_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''todo_correspondence_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''personal_task_id'', OLD.personal_task_id, ''correspondence_id'', OLD.correspondence_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''todo_correspondence_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''todo_correspondence_join'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_correspondence_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_correspondence_join_ad AFTER DELETE ON todo_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''todo_correspondence_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''personal_task_id'', OLD.personal_task_id, ''correspondence_id'', OLD.correspondence_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_correspondence_join_ai AFTER INSERT ON calendar_events_correspondence_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''calendar_events_correspondence_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''calendar_events_correspondence_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_correspondence_join_au AFTER UPDATE ON calendar_events_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_events_correspondence_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id, ''correspondence_id'', OLD.correspondence_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''calendar_events_correspondence_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.event'' AS left_type,
      CAST(NEW.calendar_event_id AS CHAR) AS left_id,
      ''event-correspondence'' AS relationship_type,
      ''correspondence.item'' AS right_type,
      CAST(NEW.correspondence_id AS CHAR) AS right_id,
      ''correspondence'' AS relationship_family,
      ''calendar_events_correspondence_join'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id, ''correspondence_id'', NEW.correspondence_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_correspondence_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_correspondence_join_ad AFTER DELETE ON calendar_events_correspondence_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_events_correspondence_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id, ''correspondence_id'', OLD.correspondence_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_files_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_files_join_ai AFTER INSERT ON correspondence_files_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''correspondence_files_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.attachment_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''attachment_role'', NEW.attachment_role) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''correspondence_files_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.attachment_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''attachment_role'', NEW.attachment_role) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_files_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_files_join_au AFTER UPDATE ON correspondence_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''correspondence_files_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''correspondence_id'', OLD.correspondence_id, ''file_id'', OLD.file_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''correspondence_files_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.attachment_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''attachment_role'', NEW.attachment_role) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''correspondence_files_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''file_id'', NEW.file_id) AS source_key_json,
      NULL AS created_at_utc,
      NEW.attachment_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''attachment_role'', NEW.attachment_role) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_files_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_files_join_ad AFTER DELETE ON correspondence_files_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''correspondence_files_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''correspondence_id'', OLD.correspondence_id, ''file_id'', OLD.file_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_participants_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_participants_join_ai AFTER INSERT ON correspondence_participants_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_method_id'', NEW.contact_method_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_method_id'', NEW.contact_method_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_id IS NOT NULL) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact-method'' AS relationship_type,
      ''contacts.contact_method'' AS right_type,
      CAST(NEW.contact_method_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_id'', NEW.contact_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_method_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact-method'' AS relationship_type,
      ''contacts.contact_method'' AS right_type,
      CAST(NEW.contact_method_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_id'', NEW.contact_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_method_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_participants_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_participants_join_au AFTER UPDATE ON correspondence_participants_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''correspondence_participants_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''correspondence_id'', OLD.correspondence_id, ''participant_role'', OLD.participant_role,
                ''address_value'', OLD.address_value) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_method_id'', NEW.contact_method_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.contact_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_method_id'', NEW.contact_method_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_id IS NOT NULL) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact-method'' AS relationship_type,
      ''contacts.contact_method'' AS right_type,
      CAST(NEW.contact_method_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_id'', NEW.contact_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_method_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-contact-method'' AS relationship_type,
      ''contacts.contact_method'' AS right_type,
      CAST(NEW.contact_method_id AS CHAR) AS right_id,
      ''participation'' AS relationship_family,
      ''correspondence_participants_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id, ''participant_role'', NEW.participant_role,
                ''address_value'', NEW.address_value) AS source_key_json,
      NULL AS created_at_utc,
      NEW.participant_role AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''participant_role'', NEW.participant_role, ''contact_id'', NEW.contact_id,
                ''address_value'', NEW.address_value, ''display_name'', NEW.display_name) AS attributes_json
    WHERE NEW.contact_method_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_participants_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_participants_join_ad AFTER DELETE ON correspondence_participants_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''correspondence_participants_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''correspondence_id'', OLD.correspondence_id, ''participant_role'', OLD.participant_role,
                ''address_value'', OLD.address_value) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_email_mailboxes_join_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_email_mailboxes_join_ai AFTER INSERT ON correspondence_email_mailboxes_join FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-email-mailbox'' AS relationship_type,
      ''email.mailbox'' AS right_type,
      NEW.mailbox_id AS right_id,
      ''membership'' AS relationship_family,
      ''correspondence_email_mailboxes_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id,
                ''source_account_key'', NEW.source_account_key, ''mailbox_id'', NEW.mailbox_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      mailbox.role AS relationship_qualifier,
      mailbox.sort_order AS sort_order,
      JSON_OBJECT(''source_account_key'', NEW.source_account_key, ''mailbox_name'', mailbox.name,
                ''mailbox_role'', mailbox.role) AS attributes_json
    FROM jmap_email_mailboxes AS mailbox WHERE mailbox.source_account_key = NEW.source_account_key AND mailbox.mailbox_id = NEW.mailbox_id) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-email-mailbox'' AS relationship_type,
      ''email.mailbox'' AS right_type,
      NEW.mailbox_id AS right_id,
      ''membership'' AS relationship_family,
      ''correspondence_email_mailboxes_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id,
                ''source_account_key'', NEW.source_account_key, ''mailbox_id'', NEW.mailbox_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      mailbox.role AS relationship_qualifier,
      mailbox.sort_order AS sort_order,
      JSON_OBJECT(''source_account_key'', NEW.source_account_key, ''mailbox_name'', mailbox.name,
                ''mailbox_role'', mailbox.role) AS attributes_json
    FROM jmap_email_mailboxes AS mailbox WHERE mailbox.source_account_key = NEW.source_account_key AND mailbox.mailbox_id = NEW.mailbox_id) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_email_mailboxes_join_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_email_mailboxes_join_au AFTER UPDATE ON correspondence_email_mailboxes_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''correspondence_email_mailboxes_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''correspondence_id'', OLD.correspondence_id,
                ''source_account_key'', OLD.source_account_key, ''mailbox_id'', OLD.mailbox_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-email-mailbox'' AS relationship_type,
      ''email.mailbox'' AS right_type,
      NEW.mailbox_id AS right_id,
      ''membership'' AS relationship_family,
      ''correspondence_email_mailboxes_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id,
                ''source_account_key'', NEW.source_account_key, ''mailbox_id'', NEW.mailbox_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      mailbox.role AS relationship_qualifier,
      mailbox.sort_order AS sort_order,
      JSON_OBJECT(''source_account_key'', NEW.source_account_key, ''mailbox_name'', mailbox.name,
                ''mailbox_role'', mailbox.role) AS attributes_json
    FROM jmap_email_mailboxes AS mailbox WHERE mailbox.source_account_key = NEW.source_account_key AND mailbox.mailbox_id = NEW.mailbox_id) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''correspondence.item'' AS left_type,
      CAST(NEW.correspondence_id AS CHAR) AS left_id,
      ''correspondence-email-mailbox'' AS relationship_type,
      ''email.mailbox'' AS right_type,
      NEW.mailbox_id AS right_id,
      ''membership'' AS relationship_family,
      ''correspondence_email_mailboxes_join'' AS source_table,
      JSON_OBJECT(''correspondence_id'', NEW.correspondence_id,
                ''source_account_key'', NEW.source_account_key, ''mailbox_id'', NEW.mailbox_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      mailbox.role AS relationship_qualifier,
      mailbox.sort_order AS sort_order,
      JSON_OBJECT(''source_account_key'', NEW.source_account_key, ''mailbox_name'', mailbox.name,
                ''mailbox_role'', mailbox.role) AS attributes_json
    FROM jmap_email_mailboxes AS mailbox WHERE mailbox.source_account_key = NEW.source_account_key AND mailbox.mailbox_id = NEW.mailbox_id) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_correspondence_email_mailboxes_join_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_correspondence_email_mailboxes_join_ad AFTER DELETE ON correspondence_email_mailboxes_join FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''correspondence_email_mailboxes_join''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''correspondence_id'', OLD.correspondence_id,
                ''source_account_key'', OLD.source_account_key, ''mailbox_id'', OLD.mailbox_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_personal_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_personal_ai AFTER INSERT ON todo_personal FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.todo_group'' AS left_type,
      CAST(NEW.todo_group_id AS CHAR) AS left_id,
      ''todo-group'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.todo_group'' AS left_type,
      CAST(NEW.todo_group_id AS CHAR) AS left_id,
      ''todo-group'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.related_contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.related_contact_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.related_contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.related_contact_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_personal_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_personal_au AFTER UPDATE ON todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''todo_personal''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''personal_task_id'', OLD.personal_task_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.todo_group'' AS left_type,
      CAST(NEW.todo_group_id AS CHAR) AS left_id,
      ''todo-group'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.todo_group'' AS left_type,
      CAST(NEW.todo_group_id AS CHAR) AS left_id,
      ''todo-group'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.related_contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.related_contact_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''todos.personal_task'' AS left_type,
      CAST(NEW.personal_task_id AS CHAR) AS left_id,
      ''todo-contact'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.related_contact_id AS CHAR) AS right_id,
      ''association'' AS relationship_family,
      ''todo_personal'' AS source_table,
      JSON_OBJECT(''personal_task_id'', NEW.personal_task_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.related_contact_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_todo_personal_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_todo_personal_ad AFTER DELETE ON todo_personal FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''todo_personal''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''personal_task_id'', OLD.personal_task_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_ai AFTER INSERT ON physical_items FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item_group'' AS left_type,
      CAST(NEW.physical_item_group_id AS CHAR) AS left_id,
      ''physical-item-group'' AS relationship_type,
      ''things.physical_item'' AS right_type,
      CAST(NEW.physical_item_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''physical_items'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item_group'' AS left_type,
      CAST(NEW.physical_item_group_id AS CHAR) AS left_id,
      ''physical-item-group'' AS relationship_type,
      ''things.physical_item'' AS right_type,
      CAST(NEW.physical_item_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''physical_items'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_au AFTER UPDATE ON physical_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''things.physical_item_group'' AS left_type,
      CAST(NEW.physical_item_group_id AS CHAR) AS left_id,
      ''physical-item-group'' AS relationship_type,
      ''things.physical_item'' AS right_type,
      CAST(NEW.physical_item_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''physical_items'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''things.physical_item_group'' AS left_type,
      CAST(NEW.physical_item_group_id AS CHAR) AS left_id,
      ''physical-item-group'' AS relationship_type,
      ''things.physical_item'' AS right_type,
      CAST(NEW.physical_item_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''physical_items'' AS source_table,
      JSON_OBJECT(''physical_item_id'', NEW.physical_item_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sort_position AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_physical_items_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_physical_items_ad AFTER DELETE ON physical_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''physical_items''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''physical_item_id'', OLD.physical_item_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoices_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoices_ai AFTER INSERT ON payment_invoices FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-payer'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.payer_contact_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoices'' AS source_table,
      JSON_OBJECT(''payment_invoice_id'', NEW.payment_invoice_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.payer_contact_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-payer'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.payer_contact_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoices'' AS source_table,
      JSON_OBJECT(''payment_invoice_id'', NEW.payment_invoice_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.payer_contact_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoices_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoices_au AFTER UPDATE ON payment_invoices FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''payment_invoices''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''payment_invoice_id'', OLD.payment_invoice_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-payer'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.payer_contact_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoices'' AS source_table,
      JSON_OBJECT(''payment_invoice_id'', NEW.payment_invoice_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.payer_contact_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-payer'' AS relationship_type,
      ''contacts.contact'' AS right_type,
      CAST(NEW.payer_contact_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoices'' AS source_table,
      JSON_OBJECT(''payment_invoice_id'', NEW.payment_invoice_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.payer_contact_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoices_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoices_ad AFTER DELETE ON payment_invoices FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''payment_invoices''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''payment_invoice_id'', OLD.payment_invoice_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_ai AFTER INSERT ON payment_invoice_lines FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoice_lines'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.line_source AS relationship_qualifier,
      NEW.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_source'', NEW.line_source, ''line_position'', NEW.line_position) AS attributes_json
    WHERE NEW.personal_task_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoice_lines'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.line_source AS relationship_qualifier,
      NEW.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_source'', NEW.line_source, ''line_position'', NEW.line_position) AS attributes_json
    WHERE NEW.personal_task_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_au AFTER UPDATE ON payment_invoice_lines FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''payment_invoice_lines''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''payment_invoice_line_id'', OLD.payment_invoice_line_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoice_lines'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.line_source AS relationship_qualifier,
      NEW.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_source'', NEW.line_source, ''line_position'', NEW.line_position) AS attributes_json
    WHERE NEW.personal_task_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''payments.invoice'' AS left_type,
      CAST(NEW.payment_invoice_id AS CHAR) AS left_id,
      ''invoice-line'' AS relationship_type,
      ''todos.personal_task'' AS right_type,
      CAST(NEW.personal_task_id AS CHAR) AS right_id,
      ''billing'' AS relationship_family,
      ''payment_invoice_lines'' AS source_table,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NEW.line_source AS relationship_qualifier,
      NEW.line_position AS sort_order,
      JSON_OBJECT(''payment_invoice_line_id'', NEW.payment_invoice_line_id,
                ''line_source'', NEW.line_source, ''line_position'', NEW.line_position) AS attributes_json
    WHERE NEW.personal_task_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_ad AFTER DELETE ON payment_invoice_lines FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''payment_invoice_lines''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''payment_invoice_line_id'', OLD.payment_invoice_line_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal2_trackers_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal2_trackers_ai AFTER INSERT ON journal2_trackers FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''journal.group'' AS left_type,
      CAST(NEW.journal_group_id AS CHAR) AS left_id,
      ''journal-group'' AS relationship_type,
      ''journal.tracker'' AS right_type,
      CAST(NEW.tracker_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal2_trackers'' AS source_table,
      JSON_OBJECT(''tracker_id'', NEW.tracker_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''journal.group'' AS left_type,
      CAST(NEW.journal_group_id AS CHAR) AS left_id,
      ''journal-group'' AS relationship_type,
      ''journal.tracker'' AS right_type,
      CAST(NEW.tracker_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal2_trackers'' AS source_table,
      JSON_OBJECT(''tracker_id'', NEW.tracker_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal2_trackers_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal2_trackers_au AFTER UPDATE ON journal2_trackers FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''journal2_trackers''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''tracker_id'', OLD.tracker_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''journal.group'' AS left_type,
      CAST(NEW.journal_group_id AS CHAR) AS left_id,
      ''journal-group'' AS relationship_type,
      ''journal.tracker'' AS right_type,
      CAST(NEW.tracker_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal2_trackers'' AS source_table,
      JSON_OBJECT(''tracker_id'', NEW.tracker_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''journal.group'' AS left_type,
      CAST(NEW.journal_group_id AS CHAR) AS left_id,
      ''journal-group'' AS relationship_type,
      ''journal.tracker'' AS right_type,
      CAST(NEW.tracker_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal2_trackers'' AS source_table,
      JSON_OBJECT(''tracker_id'', NEW.tracker_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal2_trackers_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal2_trackers_ad AFTER DELETE ON journal2_trackers FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''journal2_trackers''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''tracker_id'', OLD.tracker_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal3_entries_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal3_entries_ai AFTER INSERT ON journal3_entries FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''journal.tracker'' AS left_type,
      CAST(NEW.tracker_id AS CHAR) AS left_id,
      ''tracker-entry'' AS relationship_type,
      ''journal.entry'' AS right_type,
      CAST(NEW.journal_entry_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal3_entries'' AS source_table,
      JSON_OBJECT(''journal_entry_id'', NEW.journal_entry_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''occurred_at_utc'', NEW.occurred_at_utc) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''journal.tracker'' AS left_type,
      CAST(NEW.tracker_id AS CHAR) AS left_id,
      ''tracker-entry'' AS relationship_type,
      ''journal.entry'' AS right_type,
      CAST(NEW.journal_entry_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal3_entries'' AS source_table,
      JSON_OBJECT(''journal_entry_id'', NEW.journal_entry_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''occurred_at_utc'', NEW.occurred_at_utc) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal3_entries_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal3_entries_au AFTER UPDATE ON journal3_entries FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''journal3_entries''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''journal_entry_id'', OLD.journal_entry_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''journal.tracker'' AS left_type,
      CAST(NEW.tracker_id AS CHAR) AS left_id,
      ''tracker-entry'' AS relationship_type,
      ''journal.entry'' AS right_type,
      CAST(NEW.journal_entry_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal3_entries'' AS source_table,
      JSON_OBJECT(''journal_entry_id'', NEW.journal_entry_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''occurred_at_utc'', NEW.occurred_at_utc) AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''journal.tracker'' AS left_type,
      CAST(NEW.tracker_id AS CHAR) AS left_id,
      ''tracker-entry'' AS relationship_type,
      ''journal.entry'' AS right_type,
      CAST(NEW.journal_entry_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''journal3_entries'' AS source_table,
      JSON_OBJECT(''journal_entry_id'', NEW.journal_entry_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''occurred_at_utc'', NEW.occurred_at_utc) AS attributes_json) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_journal3_entries_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_journal3_entries_ad AFTER DELETE ON journal3_entries FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''journal3_entries''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''journal_entry_id'', OLD.journal_entry_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_ai AFTER INSERT ON calendar_events FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.routine'' AS left_type,
      CAST(NEW.calendar_routine_id AS CHAR) AS left_id,
      ''routine-event'' AS relationship_type,
      ''calendar.event'' AS right_type,
      CAST(NEW.calendar_event_id AS CHAR) AS right_id,
      ''generation'' AS relationship_family,
      ''calendar_events'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''routine_occurrence_key'', NEW.routine_occurrence_key) AS attributes_json
    WHERE NEW.calendar_routine_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.routine'' AS left_type,
      CAST(NEW.calendar_routine_id AS CHAR) AS left_id,
      ''routine-event'' AS relationship_type,
      ''calendar.event'' AS right_type,
      CAST(NEW.calendar_event_id AS CHAR) AS right_id,
      ''generation'' AS relationship_family,
      ''calendar_events'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''routine_occurrence_key'', NEW.routine_occurrence_key) AS attributes_json
    WHERE NEW.calendar_routine_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_au AFTER UPDATE ON calendar_events FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_events''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''calendar.routine'' AS left_type,
      CAST(NEW.calendar_routine_id AS CHAR) AS left_id,
      ''routine-event'' AS relationship_type,
      ''calendar.event'' AS right_type,
      CAST(NEW.calendar_event_id AS CHAR) AS right_id,
      ''generation'' AS relationship_family,
      ''calendar_events'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''routine_occurrence_key'', NEW.routine_occurrence_key) AS attributes_json
    WHERE NEW.calendar_routine_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''calendar.routine'' AS left_type,
      CAST(NEW.calendar_routine_id AS CHAR) AS left_id,
      ''routine-event'' AS relationship_type,
      ''calendar.event'' AS right_type,
      CAST(NEW.calendar_event_id AS CHAR) AS right_id,
      ''generation'' AS relationship_family,
      ''calendar_events'' AS source_table,
      JSON_OBJECT(''calendar_event_id'', NEW.calendar_event_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''routine_occurrence_key'', NEW.routine_occurrence_key) AS attributes_json
    WHERE NEW.calendar_routine_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_calendar_events_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_calendar_events_ad AFTER DELETE ON calendar_events FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''calendar_events''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''calendar_event_id'', OLD.calendar_event_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_content_items_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_content_items_ai AFTER INSERT ON content_items FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.content_group'' AS left_type,
      CAST(NEW.content_group_id AS CHAR) AS left_id,
      ''content-group'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sequence AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.content_group'' AS left_type,
      CAST(NEW.content_group_id AS CHAR) AS left_id,
      ''content-group'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sequence AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.content_item'' AS left_type,
      CAST(NEW.content_id AS CHAR) AS left_id,
      ''content-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.primary_file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.primary_file_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.content_item'' AS left_type,
      CAST(NEW.content_id AS CHAR) AS left_id,
      ''content-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.primary_file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.primary_file_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_content_items_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_content_items_au AFTER UPDATE ON content_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''content_items''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''content_id'', OLD.content_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.content_group'' AS left_type,
      CAST(NEW.content_group_id AS CHAR) AS left_id,
      ''content-group'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sequence AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.content_group'' AS left_type,
      CAST(NEW.content_group_id AS CHAR) AS left_id,
      ''content-group'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''membership'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NEW.sequence AS sort_order,
      JSON_OBJECT() AS attributes_json) AS edge;
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.content_item'' AS left_type,
      CAST(NEW.content_id AS CHAR) AS left_id,
      ''content-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.primary_file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.primary_file_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.content_item'' AS left_type,
      CAST(NEW.content_id AS CHAR) AS left_id,
      ''content-file'' AS relationship_type,
      ''files.file'' AS right_type,
      CAST(NEW.primary_file_id AS CHAR) AS right_id,
      ''attachment'' AS relationship_family,
      ''content_items'' AS source_table,
      JSON_OBJECT(''content_id'', NEW.content_id) AS source_key_json,
      NULL AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT() AS attributes_json
    WHERE NEW.primary_file_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_content_items_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_content_items_ad AFTER DELETE ON content_items FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''content_items''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''content_id'', OLD.content_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_jobs_ai;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_jobs_ai AFTER INSERT ON video_jobs FOR EACH ROW BEGIN
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''production'' AS relationship_family,
      ''video_jobs'' AS source_table,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id, ''status'', NEW.status) AS attributes_json
    WHERE NEW.video_script_id IS NOT NULL AND NEW.content_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''production'' AS relationship_family,
      ''video_jobs'' AS source_table,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id, ''status'', NEW.status) AS attributes_json
    WHERE NEW.video_script_id IS NOT NULL AND NEW.content_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_jobs_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_jobs_au AFTER UPDATE ON video_jobs FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''video_jobs''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''video_job_id'', OLD.video_job_id) AS CHAR), 256));
  INSERT INTO object_relationship_edge_index (
      from_type, from_id, relationship_type, to_type, to_id,
      relationship_family, source_table, source_key_json, source_key_sha256,
      created_at_utc, relationship_qualifier, sort_order, attributes_json, is_reverse
    )
    SELECT left_type, left_id, relationship_type, right_type, right_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 0
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''production'' AS relationship_family,
      ''video_jobs'' AS source_table,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id, ''status'', NEW.status) AS attributes_json
    WHERE NEW.video_script_id IS NOT NULL AND NEW.content_id IS NOT NULL) AS edge
    UNION ALL
    SELECT right_type, right_id, relationship_type, left_type, left_id,
      relationship_family, source_table, source_key_json,
      UNHEX(SHA2(CAST(source_key_json AS CHAR), 256)), created_at_utc,
      relationship_qualifier, sort_order, attributes_json, 1
    FROM (SELECT
      ''video.script'' AS left_type,
      CAST(NEW.video_script_id AS CHAR) AS left_id,
      ''script-content'' AS relationship_type,
      ''video.content_item'' AS right_type,
      CAST(NEW.content_id AS CHAR) AS right_id,
      ''production'' AS relationship_family,
      ''video_jobs'' AS source_table,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id) AS source_key_json,
      NEW.created_at_utc AS created_at_utc,
      NULL AS relationship_qualifier,
      NULL AS sort_order,
      JSON_OBJECT(''video_job_id'', NEW.video_job_id, ''status'', NEW.status) AS attributes_json
    WHERE NEW.video_script_id IS NOT NULL AND NEW.content_id IS NOT NULL) AS edge;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_video_jobs_ad;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_video_jobs_ad AFTER DELETE ON video_jobs FOR EACH ROW BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE source_table = ''video_jobs''
      AND source_key_sha256 = UNHEX(SHA2(CAST(JSON_OBJECT(''video_job_id'', OLD.video_job_id) AS CHAR), 256));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_activity_events_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_activity_events_bd
BEFORE DELETE ON activity_events
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''activity.event'' AND from_id = CAST(OLD.event_id AS CHAR))
       OR (to_type = ''activity.event'' AND to_id = CAST(OLD.event_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_files_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_files_bd
BEFORE DELETE ON files
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''files.file'' AND from_id = CAST(OLD.file_id AS CHAR))
       OR (to_type = ''files.file'' AND to_id = CAST(OLD.file_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_contacts_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_contacts_bd
BEFORE DELETE ON contacts
FOR EACH ROW
BEGIN
  UPDATE object_relationship_edge_index
    SET attributes_json = JSON_SET(attributes_json, ''$.contact_id'', NULL)
    WHERE source_table = ''correspondence_participants_join''
      AND relationship_type = ''correspondence-contact-method''
      AND JSON_VALUE(attributes_json, ''$.contact_id'') = OLD.contact_id;
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''contacts.contact'' AND from_id = CAST(OLD.contact_id AS CHAR))
       OR (to_type = ''contacts.contact'' AND to_id = CAST(OLD.contact_id AS CHAR))
      OR ((from_type = ''contacts.contact_method'' AND from_id IN (
        SELECT CAST(contact_method_id AS CHAR) FROM contact_methods
        WHERE contact_id = OLD.contact_id
      )) OR (to_type = ''contacts.contact_method'' AND to_id IN (
        SELECT CAST(contact_method_id AS CHAR) FROM contact_methods
        WHERE contact_id = OLD.contact_id
      )));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_tags_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_tags_bd
BEFORE DELETE ON tags
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''contacts.tag'' AND from_id = CAST(OLD.tag_id AS CHAR))
       OR (to_type = ''contacts.tag'' AND to_id = CAST(OLD.tag_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_contact_methods_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_contact_methods_bd
BEFORE DELETE ON contact_methods
FOR EACH ROW
BEGIN
  UPDATE object_relationship_edge_index
    SET attributes_json = JSON_SET(attributes_json, ''$.contact_method_id'', NULL)
    WHERE source_table = ''correspondence_participants_join''
      AND relationship_type = ''correspondence-contact''
      AND JSON_VALUE(attributes_json, ''$.contact_method_id'') = OLD.contact_method_id;
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''contacts.contact_method'' AND from_id = CAST(OLD.contact_method_id AS CHAR))
       OR (to_type = ''contacts.contact_method'' AND to_id = CAST(OLD.contact_method_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_calendar_events_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_calendar_events_bd
BEFORE DELETE ON calendar_events
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''calendar.event'' AND from_id = CAST(OLD.calendar_event_id AS CHAR))
       OR (to_type = ''calendar.event'' AND to_id = CAST(OLD.calendar_event_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_calendar_routines_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_calendar_routines_bd
BEFORE DELETE ON calendar_routines
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''calendar.routine'' AND from_id = CAST(OLD.calendar_routine_id AS CHAR))
       OR (to_type = ''calendar.routine'' AND to_id = CAST(OLD.calendar_routine_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_todo_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_todo_groups_bd
BEFORE DELETE ON todo_groups
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''todos.todo_group'' AND from_id = CAST(OLD.todo_group_id AS CHAR))
       OR (to_type = ''todos.todo_group'' AND to_id = CAST(OLD.todo_group_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_todo_personal_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_todo_personal_bd
BEFORE DELETE ON todo_personal
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''todos.personal_task'' AND from_id = CAST(OLD.personal_task_id AS CHAR))
       OR (to_type = ''todos.personal_task'' AND to_id = CAST(OLD.personal_task_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_payment_invoices_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_payment_invoices_bd
BEFORE DELETE ON payment_invoices
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''payments.invoice'' AND from_id = CAST(OLD.payment_invoice_id AS CHAR))
       OR (to_type = ''payments.invoice'' AND to_id = CAST(OLD.payment_invoice_id AS CHAR))
      OR ((from_type = ''payments.invoice_line'' AND from_id IN (
        SELECT CAST(payment_invoice_line_id AS CHAR) FROM payment_invoice_lines
        WHERE payment_invoice_id = OLD.payment_invoice_id
      )) OR (to_type = ''payments.invoice_line'' AND to_id IN (
        SELECT CAST(payment_invoice_line_id AS CHAR) FROM payment_invoice_lines
        WHERE payment_invoice_id = OLD.payment_invoice_id
      )));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_payment_invoice_lines_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_payment_invoice_lines_bd
BEFORE DELETE ON payment_invoice_lines
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''payments.invoice_line'' AND from_id = CAST(OLD.payment_invoice_line_id AS CHAR))
       OR (to_type = ''payments.invoice_line'' AND to_id = CAST(OLD.payment_invoice_line_id AS CHAR))
      OR (source_table = ''payment_invoice_line_receipts_join''
        AND JSON_VALUE(source_key_json, ''$.payment_invoice_line_id'') = OLD.payment_invoice_line_id);
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_journal1_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_journal1_groups_bd
BEFORE DELETE ON journal1_groups
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''journal.group'' AND from_id = CAST(OLD.journal_group_id AS CHAR))
       OR (to_type = ''journal.group'' AND to_id = CAST(OLD.journal_group_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_journal2_trackers_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_journal2_trackers_bd
BEFORE DELETE ON journal2_trackers
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''journal.tracker'' AND from_id = CAST(OLD.tracker_id AS CHAR))
       OR (to_type = ''journal.tracker'' AND to_id = CAST(OLD.tracker_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_journal3_entries_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_journal3_entries_bd
BEFORE DELETE ON journal3_entries
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''journal.entry'' AND from_id = CAST(OLD.journal_entry_id AS CHAR))
       OR (to_type = ''journal.entry'' AND to_id = CAST(OLD.journal_entry_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_content_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_content_groups_bd
BEFORE DELETE ON content_groups
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''video.content_group'' AND from_id = CAST(OLD.content_group_id AS CHAR))
       OR (to_type = ''video.content_group'' AND to_id = CAST(OLD.content_group_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_content_items_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_content_items_bd
BEFORE DELETE ON content_items
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''video.content_item'' AND from_id = CAST(OLD.content_id AS CHAR))
       OR (to_type = ''video.content_item'' AND to_id = CAST(OLD.content_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_physical_item_groups_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_physical_item_groups_bd
BEFORE DELETE ON physical_item_groups
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''things.physical_item_group'' AND from_id = CAST(OLD.physical_item_group_id AS CHAR))
       OR (to_type = ''things.physical_item_group'' AND to_id = CAST(OLD.physical_item_group_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_physical_items_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_physical_items_bd
BEFORE DELETE ON physical_items
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''things.physical_item'' AND from_id = CAST(OLD.physical_item_id AS CHAR))
       OR (to_type = ''things.physical_item'' AND to_id = CAST(OLD.physical_item_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_video_scripts_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_video_scripts_bd
BEFORE DELETE ON video_scripts
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''video.script'' AND from_id = CAST(OLD.video_script_id AS CHAR))
       OR (to_type = ''video.script'' AND to_id = CAST(OLD.video_script_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_cleanup_correspondence_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_cleanup_correspondence_bd
BEFORE DELETE ON correspondence
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
    WHERE (from_type = ''correspondence.item'' AND from_id = CAST(OLD.correspondence_id AS CHAR))
       OR (to_type = ''correspondence.item'' AND to_id = CAST(OLD.correspondence_id AS CHAR));
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_payment_invoice_lines_receipts_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_payment_invoice_lines_receipts_au
AFTER UPDATE ON payment_invoice_lines
FOR EACH ROW
BEGIN
  UPDATE object_relationship_edge_index
  SET from_id = CASE WHEN from_type = ''payments.invoice'' THEN CAST(NEW.payment_invoice_id AS CHAR) ELSE from_id END,
      to_id = CASE WHEN to_type = ''payments.invoice'' THEN CAST(NEW.payment_invoice_id AS CHAR) ELSE to_id END,
      sort_order = NEW.line_position,
      attributes_json = JSON_SET(attributes_json, ''$.line_position'', NEW.line_position)
  WHERE source_table = ''payment_invoice_line_receipts_join''
    AND relationship_type = ''invoice-line-receipt''
    AND (from_type = ''payments.invoice'' OR to_type = ''payments.invoice'')
    AND JSON_VALUE(source_key_json, ''$.payment_invoice_line_id'') = NEW.payment_invoice_line_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_jmap_email_mailboxes_au;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_jmap_email_mailboxes_au
AFTER UPDATE ON jmap_email_mailboxes
FOR EACH ROW
BEGIN
  UPDATE object_relationship_edge_index
  SET relationship_qualifier = NEW.role,
      sort_order = NEW.sort_order,
      attributes_json = JSON_OBJECT(''source_account_key'', NEW.source_account_key,
        ''mailbox_name'', NEW.name, ''mailbox_role'', NEW.role)
  WHERE source_table = ''correspondence_email_mailboxes_join''
    AND JSON_VALUE(source_key_json, ''$.source_account_key'') = NEW.source_account_key
    AND JSON_VALUE(source_key_json, ''$.mailbox_id'') = NEW.mailbox_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

DROP TRIGGER IF EXISTS ore_jmap_email_mailboxes_bd;
SET @object_relationship_edge_trigger_sql = 'CREATE TRIGGER ore_jmap_email_mailboxes_bd
BEFORE DELETE ON jmap_email_mailboxes
FOR EACH ROW
BEGIN
  DELETE FROM object_relationship_edge_index
  WHERE source_table = ''correspondence_email_mailboxes_join''
    AND JSON_VALUE(source_key_json, ''$.source_account_key'') = OLD.source_account_key
    AND JSON_VALUE(source_key_json, ''$.mailbox_id'') = OLD.mailbox_id;
END';
PREPARE object_relationship_edge_trigger_statement FROM @object_relationship_edge_trigger_sql;
EXECUTE object_relationship_edge_trigger_statement;
DEALLOCATE PREPARE object_relationship_edge_trigger_statement;

-- end migration 0065

-- migration 0064: content-lifecycle-and-format-vocabulary
-- writer downtime: required while every content writer, validator, and user
-- interface moves to the new lifecycle and format vocabulary together.
-- locking: both ALTER TABLE operations take metadata locks and may rebuild
-- content_items. The two bounded UPDATE statements rewrite existing enum
-- values but do not change content identity, relationships, text, or ordering.
-- recovery: MariaDB DDL commits implicitly. The temporary union enums make the
-- block safely replayable after a partial commit. Keep writers stopped, rerun
-- the complete migration, then run npm run db:verify before restarting.

ALTER TABLE content_items
  MODIFY content_type ENUM(
    'mobileUGC_tutorial', 'mobileUGC_ad', 'webUGC_tutorial', 'webUGC_ad',
    'video_ad', 'podcast', 'unknown',
    'video_promo', 'video_personal', 'video_tutorial',
    'audio_promo', 'audio_personal', 'audio_tutorial', 'image', 'other'
  ) NOT NULL DEFAULT 'video_tutorial',
  MODIFY content_status ENUM(
    'active', 'queued', 'draft', 'uploaded_unlisted', 'published', 'unused', 'obsolete'
  ) NOT NULL DEFAULT 'published';

UPDATE content_items
SET content_type = CASE content_type
  WHEN 'mobileUGC_tutorial' THEN 'video_tutorial'
  WHEN 'webUGC_tutorial' THEN 'video_tutorial'
  WHEN 'mobileUGC_ad' THEN 'video_promo'
  WHEN 'webUGC_ad' THEN 'video_promo'
  WHEN 'video_ad' THEN 'video_promo'
  WHEN 'podcast' THEN 'audio_personal'
  WHEN 'unknown' THEN 'other'
  ELSE content_type
END;

UPDATE content_items
SET content_status = CASE content_status
  WHEN 'queued' THEN 'draft'
  WHEN 'active' THEN 'published'
  ELSE content_status
END;

ALTER TABLE content_items
  MODIFY content_type ENUM(
    'video_promo', 'video_personal', 'video_tutorial',
    'audio_promo', 'audio_personal', 'audio_tutorial', 'image', 'other'
  ) NOT NULL DEFAULT 'video_tutorial'
    COMMENT 'Content medium and purpose. video_promo: Promotional video. video_personal: Personal or general-purpose video. video_tutorial: Instructional video. audio_promo: Promotional audio. audio_personal: Personal or general-purpose audio. audio_tutorial: Instructional audio. image: Still image or graphic. other: Content not represented by the named formats.',
  MODIFY content_status ENUM('draft', 'uploaded_unlisted', 'published', 'unused', 'obsolete') NOT NULL DEFAULT 'published'
    COMMENT 'Current content lifecycle state. draft: Still being prepared. uploaded_unlisted: Uploaded but not publicly listed. published: Published and current. unused: Retained but not currently used. obsolete: Superseded and no longer current.';

-- end migration 0064

-- migration 0063: retire-todo-planning-prompts
-- writer downtime: required while every application surface and the personal
-- to-do schema stop exposing the retired field together. Existing planning
-- prompt values are intentionally discarded.
-- locking: ALTER TABLE takes a metadata lock on todo_personal while it removes
-- one check constraint and one nullable TEXT column. Replacing the derived view
-- does not materialize or rewrite task rows.
-- recovery: MariaDB DDL commits implicitly. The destructive DDL is guarded and
-- the view replacement is idempotent. Keep writers stopped and rerun the whole
-- migration after a partial commit, then run npm run db:verify.

ALTER TABLE todo_personal
  DROP CONSTRAINT IF EXISTS todo_personal_prompt,
  DROP COLUMN IF EXISTS planning_prompt_text;

CREATE OR REPLACE VIEW open_todo_personal AS
SELECT * FROM todo_personal
WHERE status IN ('todo', 'ai_suggested');

-- end migration 0063

-- migration 0062: google-messages-web-source-metadata
-- writer downtime: required while the correspondence importer, source-alias
-- vocabulary, and provider-metadata columns move together. Existing message
-- bodies, participants, timestamps, and provider identities are unchanged.
-- locking: both ALTER TABLE operations take metadata locks. The nullable JSON
-- columns do not require a data rewrite on supported MariaDB versions; widening
-- the small alias medium enum may rebuild that table.
-- recovery: MariaDB DDL commits implicitly. Column additions are guarded and
-- the enum modification is idempotent. Keep writers stopped and rerun the
-- complete migration after a partial commit, then run npm run db:verify.

ALTER TABLE correspondence
  ADD COLUMN IF NOT EXISTS source_metadata_json JSON NULL
    COMMENT 'Bounded provider observation metadata not represented by canonical correspondence columns, such as Google Messages transport evidence, reactions, attachment descriptors, timestamp precision, and thread presentation. It contains no authentication credentials or attachment bytes.'
    AFTER email_keywords_json,
  MODIFY dedupe_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL
    COMMENT 'Nullable versioned-algorithm SHA-256 used only to find conservative cross-source duplicate candidates. A matching digest is never sufficient when multiple canonical rows match.';

ALTER TABLE correspondence_source_aliases
  MODIFY medium ENUM('email', 'sms', 'mms', 'rcs', 'imessage', 'whatsapp', 'chat', 'call', 'voicemail', 'other') NOT NULL
    COMMENT 'Communication medium assigned to this source observation. It normally equals the canonical medium; an observation with incomplete transport evidence may alias a canonical SMS or MMS record after conservative content, participant, direction, and time matching.',
  ADD COLUMN IF NOT EXISTS source_metadata_json JSON NULL
    COMMENT 'Bounded provider observation metadata retained for this additional source identity, including transport evidence, reactions, attachment descriptors, and timestamp precision. It contains no authentication credentials or attachment bytes.'
    AFTER provider_status,
  COMMENT='Stores second and later provider identities for one canonical correspondence record observed through multiple phones, browsers, or services. The first source identity remains on correspondence. Exact source identity provides replay safety; conservative matching selects a canonical candidate, and ambiguous candidates remain separate. Sensitivity: Contains private account identifiers, communication provenance, and provider metadata.';

-- end migration 0062

-- migration 0061: resumable-bounded-jmap-email-baseline
-- writer downtime: required while the email synchronization code and its
-- durable baseline checkpoint tables move together. Existing correspondence
-- and the completed incremental cursor are not changed.
-- locking: two empty InnoDB tables are created. No existing table is altered
-- and no correspondence row is scanned or rewritten by the migration.
-- recovery: both CREATE TABLE statements are guarded. Keep writers stopped
-- and rerun the complete migration after a partial MariaDB DDL commit.

CREATE TABLE IF NOT EXISTS jmap_email_sync_work (
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable local key identifying the JMAP account whose full baseline is in progress.',
    target_email_state TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Opaque JMAP Email state captured before this baseline began. It becomes the incremental cursor only after the baseline is complete.',
    query_state TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT 'Opaque Email/query state from the first page, used only to detect whether the result set changed while it was paged.',
    next_position BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Next zero-based Email/query position to request. Advanced in the same transaction that stores each bounded message batch.',
    total BIGINT UNSIGNED COMMENT 'Provider-reported approximate total from the first query page, when supplied.',
    synchronized_count BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Number of provider ids durably processed during this baseline, including ids that disappeared before Email/get.',
    query_changed TINYINT NOT NULL DEFAULT 0 COMMENT 'Whether Email/query returned a different queryState while paging. 0: stable. 1: changed, so destructive stale-row reconciliation is skipped.',
    started_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this resumable baseline began.',
    updated_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when the most recent baseline batch committed.',
    PRIMARY KEY (source_account_key),
    CONSTRAINT jmap_email_sync_work_query_changed CHECK (query_changed IN (0, 1))
) ENGINE=InnoDB COMMENT='Durable checkpoint for one resumable, bounded-memory JMAP full email baseline per account. The row is deleted only after the incremental cursor and all baseline data are committed. Sensitivity: Contains opaque provider state and account identifiers but no credentials.';

CREATE TABLE IF NOT EXISTS jmap_email_sync_work_items (
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Owning resumable baseline account.',
    email_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Provider-assigned JMAP Email id observed during this baseline.',
    internet_message_id TEXT COMMENT 'First RFC Message-ID reported for this email, retained temporarily to repair reply links without retaining message bodies.',
    in_reply_to_message_id TEXT COMMENT 'First referenced RFC Message-ID, retained temporarily to repair reply links after all bounded batches have arrived.',
    observed_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this provider id was durably staged.',
    PRIMARY KEY (source_account_key, email_id),
    CONSTRAINT jmap_email_sync_work_items_owner FOREIGN KEY (source_account_key) REFERENCES jmap_email_sync_work(source_account_key) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='ID-only staging rows for an in-progress full JMAP email baseline. They support safe stale-row reconciliation and reply repair without retaining email bodies in process memory. Rows are cascade-deleted when the baseline completes. Sensitivity: Contains provider email ids and RFC Message-IDs but no message bodies.';

-- end migration 0061

-- migration 0060: persist-jmap-mailbox-membership
-- writer downtime: required while correspondence email writes and the mailbox
-- mirror schema move together. The existing email cursor is cleared so the
-- next explicit synchronization performs one complete authoritative baseline
-- before later incremental synchronization can trust that cursor.
-- locking: ALTER TABLE takes a metadata lock on correspondence. Both new
-- tables begin empty; replacing the relationship view does not materialize
-- data. No correspondence body is rewritten.
-- recovery: MariaDB DDL commits implicitly. Column and table creation are
-- guarded, and the view injection detects an already-installed branch. Keep
-- writers stopped and rerun the complete migration after a partial failure.

ALTER TABLE correspondence
  ADD COLUMN IF NOT EXISTS email_keywords_json JSON NULL
    COMMENT 'Sorted JSON array of active provider-owned JMAP email keywords such as $seen, $flagged, $answered, and $draft. Null for non-email correspondence.'
    AFTER provider_status;

CREATE TABLE IF NOT EXISTS jmap_email_mailboxes (
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable local key identifying the configured JMAP email account that owns this mailbox.',
    mailbox_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Provider-assigned stable JMAP Mailbox id within the owning account.',
    name VARCHAR(500) NOT NULL COMMENT 'Current complete human-facing mailbox name reported by JMAP.',
    role VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider-reported JMAP mailbox role such as inbox, archive, drafts, sent, trash, or spam; null for custom mailboxes.',
    parent_mailbox_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider mailbox id of the current hierarchical parent when this mailbox is nested.',
    sort_order BIGINT NOT NULL DEFAULT 0 COMMENT 'Provider-reported mailbox display order. Lower values appear first.',
    is_subscribed TINYINT NOT NULL DEFAULT 1 COMMENT 'Whether the provider reports this mailbox as subscribed. 0: not subscribed. 1: subscribed.',
    updated_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this local provider-owned mailbox snapshot was most recently synchronized.',
    PRIMARY KEY (source_account_key, mailbox_id),
    KEY jmap_email_mailboxes_role (source_account_key, role, sort_order, mailbox_id),
    KEY jmap_email_mailboxes_parent (source_account_key, parent_mailbox_id, sort_order, mailbox_id),
    CONSTRAINT jmap_email_mailboxes_name CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 500),
    CONSTRAINT jmap_email_mailboxes_subscribed CHECK (is_subscribed IN (0, 1))
) ENGINE=InnoDB COMMENT='Mirrors provider-owned JMAP mailbox identity and presentation metadata so synchronized correspondence can retain exact current folder membership while JMAP remains authoritative. One row represents one mailbox in one configured account. Sensitivity: Mailbox names and hierarchy may reveal private projects, people, or categories.';

CREATE TABLE IF NOT EXISTS correspondence_email_mailboxes_join (
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Synchronized email correspondence belonging to this provider mailbox.',
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Owning JMAP account key; retained with mailbox_id to preserve provider identity.',
    mailbox_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Provider-assigned JMAP mailbox id currently containing the email.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this exact local mailbox-membership observation was most recently established.',
    PRIMARY KEY (correspondence_id, source_account_key, mailbox_id),
    KEY correspondence_email_mailboxes_mailbox (source_account_key, mailbox_id, correspondence_id),
    CONSTRAINT correspondence_email_mailboxes_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE,
    CONSTRAINT correspondence_email_mailboxes_mailbox_fk FOREIGN KEY (source_account_key, mailbox_id) REFERENCES jmap_email_mailboxes(source_account_key, mailbox_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Mirrors the provider-owned many-to-many membership between synchronized email correspondence and JMAP mailboxes. Replacing one email''s rows from Email/get preserves Inbox, custom-folder, Sent, Archive, Trash, and multi-mailbox membership without treating the local mirror as authoritative. Sensitivity: Folder membership reveals private communication organization.';

DELETE FROM jmap_email_sync_state;

SET @object_edges_definition := (
  SELECT VIEW_DEFINITION FROM information_schema.VIEWS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'object_relationship_edges'
);
SET @object_edges_definition := IF(
  LOCATE('correspondence_email_mailboxes_join', @object_edges_definition) > 0,
  @object_edges_definition,
  REGEXP_REPLACE(
    @object_edges_definition,
    'union all select ''todos[.]todo_group''',
    'union all select ''correspondence.item'',cast(link.correspondence_id as char),''correspondence-email-mailbox'',''email.mailbox'',link.mailbox_id,''membership'',''correspondence_email_mailboxes_join'',json_object(''correspondence_id'',link.correspondence_id,''source_account_key'',link.source_account_key,''mailbox_id'',link.mailbox_id),link.created_at_utc,mailbox.role,mailbox.sort_order,json_object(''source_account_key'',link.source_account_key,''mailbox_name'',mailbox.name,''mailbox_role'',mailbox.role) from correspondence_email_mailboxes_join link join jmap_email_mailboxes mailbox on mailbox.source_account_key=link.source_account_key and mailbox.mailbox_id=link.mailbox_id union all select ''todos.todo_group'''
  )
);
SET @object_edges_sql := CONCAT(
  'CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges AS ',
  @object_edges_definition
);
PREPARE replace_object_edges FROM @object_edges_sql;
EXECUTE replace_object_edges;
DEALLOCATE PREPARE replace_object_edges;

-- end migration 0060

-- migration 0059: retire-check-in-and-calendar-planning-prompts
-- writer downtime: required because the matching application removes every
-- Check-in read/write path and no longer reads the two calendar prompt columns.
-- locking: two small ALTER TABLE operations and one DROP TABLE take metadata
-- locks. Replacing the relationship view does not materialize or rewrite data.
-- recovery: MariaDB DDL commits implicitly. Every destructive DDL statement is
-- guarded. The view is rewritten first from its current definition, so rerunning
-- after a partial commit is safe. Check-in data is intentionally discarded.

SET @object_edges_definition := (
  SELECT VIEW_DEFINITION FROM information_schema.VIEWS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'object_relationship_edges'
);
SET @object_edges_definition := REGEXP_REPLACE(
  @object_edges_definition,
  'union all select ''calendar[.]event'' AS `calendar[.]event`,cast[(]`question`[.]`calendar_event_id` .* where `question`[.]`calendar_event_id` is not null',
  ''
);
SET @object_edges_definition := REGEXP_REPLACE(
  @object_edges_definition,
  'union all select ''journal[.]tracker'' AS `journal[.]tracker`,cast[(]`question`[.]`tracker_id` .* where `question`[.]`tracker_id` is not null',
  ''
);
SET @object_edges_sql := CONCAT(
  'CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges AS ',
  @object_edges_definition
);
PREPARE replace_object_edges FROM @object_edges_sql;
EXECUTE replace_object_edges;
DEALLOCATE PREPARE replace_object_edges;

DROP TABLE IF EXISTS catch_up_questions;

ALTER TABLE calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_prompt,
  DROP COLUMN IF EXISTS planning_prompt_text;

ALTER TABLE calendar_routines
  DROP CONSTRAINT IF EXISTS calendar_routines_prompt,
  DROP COLUMN IF EXISTS planning_prompt_text;

-- end migration 0059

-- migration 0058: android-contact-source-aliases
-- writer downtime: required while the contact importer and schema move to
-- persistent Android identity and modification-time conflict handling together.
-- locking: CREATE TABLE adds one empty provenance table and takes metadata locks
-- on contacts and activity_events while its foreign keys are established. No
-- existing contact rows are scanned or rewritten.
-- recovery: MariaDB DDL commits implicitly. The guarded table creation is
-- replayable after a partial commit. Keep writers stopped and replay the complete
-- migration before starting the version-58 application.

CREATE TABLE IF NOT EXISTS contact_source_aliases (
    contact_source_alias_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one Android provider identity observed for a canonical contact.',
    contact_id BIGINT UNSIGNED NOT NULL COMMENT 'Canonical contact represented by this Android provider identity.',
    source VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable Android device source in the form android followed by the opaque device identifier.',
    external_id VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'SHA-256 digest of the Android provider lookup key; unique within source.',
    observed_display_name VARCHAR(500) NOT NULL COMMENT 'Complete display name most recently observed for this provider identity.',
    observed_given_name VARCHAR(255) COMMENT 'Given name most recently observed for this provider identity.',
    observed_family_name VARCHAR(255) COMMENT 'Family name most recently observed for this provider identity.',
    observed_organization_name VARCHAR(500) COMMENT 'Organization name most recently observed for this provider identity.',
    provider_updated_at_utc DATETIME(3) COMMENT 'Android contact modification instant for the stored observation. Null only for an observation received from a legacy native shell that did not provide it.',
    source_event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Synchronization event that first established this Android provider identity.',
    first_observed_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this provider identity was first synchronized.',
    last_observed_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this provider identity was most recently synchronized.',
    PRIMARY KEY (contact_source_alias_id),
    UNIQUE KEY contact_source_alias_identity (source, external_id),
    KEY contact_source_alias_canonical (contact_id, provider_updated_at_utc, contact_source_alias_id),
    KEY contact_source_alias_event (source_event_id),
    CONSTRAINT contact_source_alias_contact FOREIGN KEY (contact_id) REFERENCES contacts(contact_id) ON DELETE CASCADE,
    CONSTRAINT contact_source_alias_event_fk FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
    CONSTRAINT contact_source_alias_observed CHECK (last_observed_at_utc >= first_observed_at_utc)
) ENGINE=InnoDB COMMENT='Maps every synchronized Android contact identity to one canonical contact and retains its latest observed name and provider modification time. Exact identity is resolved before method matching; the newest known Android observation may update canonical name fields without creating a duplicate contact. Sensitivity: Contains private address-book names, device provenance, and source identifiers.';

-- end migration 0058

-- migration 0057: cross-device-correspondence-aliases
-- writer downtime: required while the correspondence importer and schema move
-- to cross-device canonicalization together.
-- locking: ALTER TABLE takes a metadata lock and builds one nullable secondary
-- index. CREATE TABLE adds an empty sparse alias table and does not scan message
-- bodies. Existing phone fingerprints are populated lazily inside the next
-- explicit foreground synchronization transaction.
-- recovery: MariaDB DDL commits implicitly. The guarded column, index,
-- constraint, and table creation are replayable after a partial commit. Keep
-- writers stopped and replay the complete migration before starting the
-- version-57 application.

ALTER TABLE correspondence
  ADD COLUMN IF NOT EXISTS dedupe_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL
    COMMENT 'Nullable versioned-algorithm SHA-256 used only to find conservative cross-device duplicate candidates for Android SMS, MMS, and calls. A matching digest is never sufficient when multiple canonical rows match.'
    AFTER external_id,
  ADD INDEX IF NOT EXISTS correspondence_dedupe (medium, dedupe_fingerprint),
  ADD CONSTRAINT IF NOT EXISTS correspondence_dedupe_fingerprint
    CHECK (dedupe_fingerprint IS NULL OR dedupe_fingerprint REGEXP '^[0-9a-f]{64}$');

CREATE TABLE IF NOT EXISTS correspondence_source_aliases (
    correspondence_source_alias_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one additional provider observation of a canonical correspondence record.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Canonical correspondence record also observed through this additional source identity.',
    medium ENUM('sms', 'mms', 'call') NOT NULL COMMENT 'Communication medium used with the source account and external identifier. It must equal the canonical correspondence medium. sms: SMS text message. mms: Multimedia messaging service message. call: Telephone call.',
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Additional phone, SIM, or service account that observed the canonical communication.',
    thread_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Source-local conversation identifier observed on this additional device.',
    external_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Provider-assigned identifier on this additional source device.',
    provider_status VARCHAR(64) COMMENT 'Latest source-specific status observed through this alias when it contains detail not retained canonically.',
    source_event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Synchronization event that first established this additional source identity.',
    first_observed_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this additional source identity was first synchronized.',
    last_observed_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this additional source identity was most recently synchronized.',
    PRIMARY KEY (correspondence_source_alias_id),
    UNIQUE KEY correspondence_source_alias_identity (medium, source_account_key, external_id),
    KEY correspondence_source_alias_canonical (correspondence_id, correspondence_source_alias_id),
    KEY correspondence_source_alias_event (source_event_id),
    CONSTRAINT correspondence_source_alias_correspondence FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE,
    CONSTRAINT correspondence_source_alias_event_fk FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_source_alias_observed CHECK (last_observed_at_utc >= first_observed_at_utc)
) ENGINE=InnoDB COMMENT='Stores only second and later provider identities for one canonical SMS, MMS, or call observed on multiple Android phones. The first source identity remains on correspondence. Exact source identity provides replay safety; conservative fingerprint matching selects a canonical candidate, and ambiguous candidates remain separate. Sensitivity: Contains private device/account identifiers, message and call provenance, and provider state.';

-- end migration 0057

-- migration 0056: explicit-content-group-sequencing
-- writer downtime: required while the content-group setting and matching
-- application behavior are installed together.
-- locking: ALTER TABLE takes a metadata lock; the one-time backfill reads
-- content_items and updates only the new nullable column in content_groups.
-- recovery: MariaDB DDL commits implicitly. The nullable add and null-only
-- backfill make this block replayable after partial completion. Keep writers
-- stopped and replay the complete migration before starting the application.

ALTER TABLE content_groups
  ADD COLUMN IF NOT EXISTS uses_sequence TINYINT NULL DEFAULT NULL
    COMMENT 'Whether this group automatically assigns the next unique positive sequence number to content saved without one. 0: Sequence numbers are optional and are not assigned automatically. 1: Unnumbered content receives the next number after the group''s current maximum. Disabling automatic sequencing preserves numbers already assigned.'
    AFTER sort_position;

UPDATE content_groups AS content_group
SET content_group.uses_sequence = EXISTS (
  SELECT 1 FROM content_items AS content
  WHERE content.content_group_id = content_group.content_group_id
    AND content.sequence IS NOT NULL
)
WHERE content_group.uses_sequence IS NULL;

ALTER TABLE content_groups
  DROP CONSTRAINT IF EXISTS content_groups_sequence,
  MODIFY COLUMN uses_sequence TINYINT NOT NULL DEFAULT 0
    COMMENT 'Whether this group automatically assigns the next unique positive sequence number to content saved without one. 0: Sequence numbers are optional and are not assigned automatically. 1: Unnumbered content receives the next number after the group''s current maximum. Disabling automatic sequencing preserves numbers already assigned.',
  ADD CONSTRAINT content_groups_sequence CHECK (uses_sequence IN (0, 1));

ALTER TABLE content_groups
  COMMENT='Defines the named groups that organize the user''s content catalog. One row represents one content group. Every content item belongs to exactly one content group. sort_position controls group presentation order without changing stable group identifiers. uses_sequence explicitly controls automatic item numbering; disabling it preserves existing item numbers. Sensitivity: Group names may reveal private content plans and interests.';

-- end migration 0056

-- migration 0055: physical-things-object-family
-- writer downtime: required while the six new authoritative tables and the
-- expanded relationship view are installed with the matching application.
-- locking: CREATE TABLE takes metadata locks without scanning existing domain
-- rows; CREATE OR REPLACE VIEW briefly locks referenced table metadata.
-- recovery: MariaDB DDL commits implicitly. All table creates are guarded and
-- the view replacement is idempotent, so keep writers stopped and replay the
-- complete migration after a partial commit. No existing rows are rewritten.

CREATE TABLE IF NOT EXISTS physical_item_groups (
    -- sourceOfTruth: true
    -- synonyms: ["thing groups", "possession groups", "inventory groups"]
    -- keywords: ["things", "physical items", "possessions", "inventory", "group"]

    physical_item_group_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one group of physical items.',
    name                   VARCHAR(200) NOT NULL COMMENT 'Complete human-facing name of the physical-item group. Unique without regard to letter case.',
    sort_position          BIGINT NOT NULL DEFAULT 0 COMMENT 'Mutable presentation order for this group. Lower values appear first.',
    archived_at_utc        DATETIME(3) COMMENT 'UTC instant when this group was archived, or null while active. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    created_at_utc         DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this group was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    updated_at_utc         DATETIME(3) COMMENT 'UTC instant of the latest material group change. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (physical_item_group_id),
    UNIQUE KEY physical_item_groups_name (name),
    KEY physical_item_groups_order (archived_at_utc, sort_position, physical_item_group_id),
    CONSTRAINT physical_item_groups_name_length CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 200)
) ENGINE=InnoDB COMMENT='Defines named groups for the user''s physical possessions. One row represents one organizational group; group identity and ordering remain stable when the name changes. Sensitivity: Names may reveal possessions, locations, interests, or private areas of the user''s life.';

CREATE TABLE IF NOT EXISTS physical_items (
    -- sourceOfTruth: true
    -- synonyms: ["things", "possessions", "inventory items", "physical stuff"]
    -- keywords: ["thing", "item", "possession", "object", "equipment", "belonging"]
    -- fk:physical_items_group meaning: Places each physical item in its required Things group.
    -- fk:physical_items_group cardinality: Each physical item belongs to exactly one group; one group may contain many physical items.
    -- fk:physical_items_group importantRules: ["A group cannot be deleted while physical items belong to it."]

    physical_item_id       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one physical item or counted set of equivalent physical items.',
    physical_item_group_id BIGINT UNSIGNED NOT NULL COMMENT 'Required Things group that organizes this physical item.',
    name                   VARCHAR(500) NOT NULL COMMENT 'Complete human-facing name of the physical item.',
    description            LONGTEXT COMMENT 'Objective description of the item, its purpose, identifying features, or included parts.',
    personal_notes         LONGTEXT COMMENT 'The user''s own notes, history, intentions, or other free-form context for the item.',
    quantity               BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Count of equivalent physical items represented by this record. Units: items.',
    location_text          VARCHAR(1000) COMMENT 'Human-facing physical location where the item is ordinarily kept.',
    item_condition         ENUM('unknown', 'new', 'good', 'fair', 'poor', 'broken') NOT NULL DEFAULT 'unknown' COMMENT 'Current physical condition. unknown: Not recorded; new: New or like-new; good: Fully usable; fair: Usable with wear; poor: Materially degraded; broken: Not currently usable.',
    status                 ENUM('active', 'loaned', 'lost', 'disposed', 'archived') NOT NULL DEFAULT 'active' COMMENT 'Current possession lifecycle. active: Currently possessed; loaned: Temporarily with another party; lost: Location unknown; disposed: Sold, donated, discarded, or otherwise no longer possessed; archived: Retained history hidden from ordinary views.',
    manufacturer           VARCHAR(500) COMMENT 'Manufacturer or maker when known.',
    model_number           VARCHAR(500) COMMENT 'Manufacturer model designation when known.',
    serial_number          VARCHAR(1000) COMMENT 'Manufacturer or asset serial identifier when known. Sensitivity: May be security-relevant identifying information.',
    acquired_on            DATE COMMENT 'Local calendar date on which the item was acquired when known.',
    sort_position          BIGINT NOT NULL DEFAULT 0 COMMENT 'Mutable presentation order within the owning group. Lower values appear first.',
    source_event_id        VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional observable activity event that created this physical-item record.',
    created_at_utc         DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this record was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    updated_at_utc         DATETIME(3) COMMENT 'UTC instant of the latest material change. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    version                BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Monotonic optimistic-concurrency revision for user-visible changes.',
    PRIMARY KEY (physical_item_id),
    KEY physical_items_group_order (physical_item_group_id, sort_position, physical_item_id),
    KEY physical_items_status (status, physical_item_id),
    KEY physical_items_serial (serial_number),
    CONSTRAINT physical_items_group FOREIGN KEY (physical_item_group_id) REFERENCES physical_item_groups(physical_item_group_id) ON DELETE RESTRICT,
    CONSTRAINT physical_items_source FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
    CONSTRAINT physical_items_name_length CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 500),
    CONSTRAINT physical_items_quantity CHECK (quantity > 0),
    CONSTRAINT physical_items_version CHECK (version > 0)
) ENGINE=InnoDB COMMENT='Records the user''s physical possessions. One row represents one individually referable item or one counted set of equivalent items. Domain-specific fields describe possession state; free-form notes do not replace to-dos, content, files, contacts, or the explicit joins to those objects. Sensitivity: May reveal valuable property, serial numbers, purchase history, habits, and storage locations.';

CREATE TABLE IF NOT EXISTS physical_items_todo_join (
    physical_item_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing physical item associated with the personal to-do.',
    personal_task_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing personal to-do associated with the physical item.',
    relationship_kind VARCHAR(100) NOT NULL DEFAULT 'related' COMMENT 'Short owning-domain meaning such as related, maintenance, repair, purchase, or disposal.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the association was created.',
    PRIMARY KEY (physical_item_id, personal_task_id),
    KEY physical_items_todo_task (personal_task_id, physical_item_id),
    CONSTRAINT physical_items_todo_item FOREIGN KEY (physical_item_id) REFERENCES physical_items(physical_item_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_todo_task_fk FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_todo_kind CHECK (CHAR_LENGTH(TRIM(relationship_kind)) BETWEEN 1 AND 100)
) ENGINE=InnoDB COMMENT='Associates physical items with personal to-dos while retaining a compact relationship meaning. Deleting either parent deletes only the dependent association.';

CREATE TABLE IF NOT EXISTS physical_items_content_join (
    physical_item_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing physical item associated with the content-library item.',
    content_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing content-library item associated with the physical item.',
    relationship_kind VARCHAR(100) NOT NULL DEFAULT 'related' COMMENT 'Short owning-domain meaning such as related, manual, instructions, inspiration, or reference.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the association was created.',
    PRIMARY KEY (physical_item_id, content_id),
    KEY physical_items_content_content (content_id, physical_item_id),
    CONSTRAINT physical_items_content_item FOREIGN KEY (physical_item_id) REFERENCES physical_items(physical_item_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_content_content_fk FOREIGN KEY (content_id) REFERENCES content_items(content_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_content_kind CHECK (CHAR_LENGTH(TRIM(relationship_kind)) BETWEEN 1 AND 100)
) ENGINE=InnoDB COMMENT='Associates physical items with content-library records while retaining a compact relationship meaning. Deleting either parent deletes only the dependent association.';

CREATE TABLE IF NOT EXISTS physical_items_files_join (
    physical_item_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing physical item represented or documented by the file.',
    file_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing durable file associated with the physical item.',
    file_role VARCHAR(100) NOT NULL DEFAULT 'attachment' COMMENT 'Short owning-domain role such as attachment, photo, receipt, warranty, or manual.',
    sort_order BIGINT NOT NULL DEFAULT 0 COMMENT 'Mutable display order among files attached to one physical item.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the association was created.',
    PRIMARY KEY (physical_item_id, file_id),
    KEY physical_items_files_file (file_id, physical_item_id),
    CONSTRAINT physical_items_files_item FOREIGN KEY (physical_item_id) REFERENCES physical_items(physical_item_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_files_file_fk FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_files_role CHECK (CHAR_LENGTH(TRIM(file_role)) BETWEEN 1 AND 100)
) ENGINE=InnoDB COMMENT='Associates physical items with durable files such as photos, receipts, warranties, and manuals. Deleting either parent deletes only the dependent association.';

CREATE TABLE IF NOT EXISTS physical_items_contacts_join (
    physical_item_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing physical item associated with the contact.',
    contact_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing contact associated with the physical item.',
    relationship_kind VARCHAR(100) NOT NULL DEFAULT 'related' COMMENT 'Short owning-domain meaning such as related, owner, seller, manufacturer, lender, or borrower.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the association was created.',
    PRIMARY KEY (physical_item_id, contact_id),
    KEY physical_items_contacts_contact (contact_id, physical_item_id),
    CONSTRAINT physical_items_contacts_item FOREIGN KEY (physical_item_id) REFERENCES physical_items(physical_item_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_contacts_contact_fk FOREIGN KEY (contact_id) REFERENCES contacts(contact_id) ON DELETE CASCADE,
    CONSTRAINT physical_items_contacts_kind CHECK (CHAR_LENGTH(TRIM(relationship_kind)) BETWEEN 1 AND 100)
) ENGINE=InnoDB COMMENT='Associates physical items with contacts while retaining the relationship meaning. Deleting either parent deletes only the dependent association.';

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges AS
-- Read-only, non-materialized edge projection over all fifteen physical _join
-- tables plus the direct native relationships used by the interactive object
-- network. Each canonical relationship is emitted in both directions. The
-- owning tables remain authoritative, attributes_json preserves domain
-- qualifiers without interpreting them, and consumers still decide which
-- endpoint types are first-class and hydrate exact bindings through their
-- owning reads. This live projection is not a relationship-set snapshot and
-- never authorizes writes.
-- sourceOfTruth: false
-- derivedFrom: ["activity_event_files_join", "contacts_tags_join", "calendar_event_contacts_join", "payment_invoice_line_receipts_join", "calendar_events_todo_join", "todo_content_join", "physical_items_todo_join", "physical_items_content_join", "physical_items_files_join", "physical_items_contacts_join", "video_script_sources_join", "todo_correspondence_join", "calendar_events_correspondence_join", "correspondence_files_join", "correspondence_participants_join", "todo_personal", "physical_items", "payment_invoices", "payment_invoice_lines", "journal2_trackers", "journal3_entries", "calendar_events", "catch_up_questions", "content_items", "video_jobs"]
-- from_type: Domain-qualified type of the lookup endpoint for this directed row.
-- from_id: Text-preserving local or provider identifier of the lookup endpoint; first-class consumers restore the declared scalar type during hydration.
-- relationship_type: Stable application relationship name shared by both directions of one edge.
-- to_type: Domain-qualified type of the related endpoint.
-- to_id: Text-preserving local or provider identifier of the related endpoint.
-- relationship_family: Broad structural family such as membership, attachment, participation, provenance, or billing.
-- source_table: Authoritative table containing the relationship or the direct foreign key from which it is projected.
-- source_key_json: Compact JSON object identifying the exact authoritative source row.
-- created_at_utc: Relationship creation time only when the owning source records that exact fact; otherwise null.
-- relationship_qualifier: Compact owning-domain role or kind needed for bounded filtering and simple-connection behavior.
-- sort_order: Owning-domain ordering value when the relationship has one; otherwise null.
-- attributes_json: Owning-domain relationship metadata retained without interpretation. Format: JSON object encoded as text.
-- is_reverse: 0 for the canonical source-table direction and 1 for the generated inverse lookup row.
WITH canonical_edges AS (
  SELECT
    'activity.event' AS left_type,
    CAST(link.event_id AS CHAR) AS left_id,
    'activity-file' AS relationship_type,
    'files.file' AS right_type,
    CAST(link.file_id AS CHAR) AS right_id,
    'attachment' AS relationship_family,
    'activity_event_files_join' AS source_table,
    JSON_OBJECT('event_id', link.event_id, 'file_id', link.file_id) AS source_key_json,
    NULL AS created_at_utc,
    link.file_role AS relationship_qualifier,
    link.ordinal AS sort_order,
    JSON_OBJECT('file_role', link.file_role, 'ordinal', link.ordinal) AS attributes_json
  FROM activity_event_files_join AS link

  UNION ALL
  SELECT
    CASE WHEN link.record_type = 'contact' THEN 'contacts.contact'
         ELSE CONCAT('record.', link.record_type) END,
    link.record_id,
    'record-tag',
    'contacts.tag',
    CAST(link.tag_id AS CHAR),
    'classification',
    'contacts_tags_join',
    JSON_OBJECT('tag_id', link.tag_id, 'record_type', link.record_type, 'record_id', link.record_id),
    link.created_at_utc,
    link.record_type,
    NULL,
    JSON_OBJECT('record_type', link.record_type)
  FROM contacts_tags_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'event-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'participation',
    'calendar_event_contacts_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'contact_id', link.contact_id,
                'participant_role', link.participant_role),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'response_status', link.response_status)
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT
    'payments.invoice_line', CAST(link.payment_invoice_line_id AS CHAR), 'invoice-line-receipt',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'payment_invoice_line_receipts_join',
    JSON_OBJECT('payment_invoice_line_id', link.payment_invoice_line_id, 'file_id', link.file_id),
    link.created_at_utc, NULL, NULL,
    JSON_OBJECT('display_name_snapshot', link.display_name_snapshot,
                'mime_type_snapshot', link.mime_type_snapshot,
                'sha256_snapshot', link.sha256_snapshot)
  FROM payment_invoice_line_receipts_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'todo-event',
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'scheduling',
    'calendar_events_todo_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'personal_task_id', link.personal_task_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM calendar_events_todo_join AS link

  UNION ALL
  SELECT
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'todo-content',
    'video.content_item', CAST(link.content_id AS CHAR), 'association',
    'todo_content_join',
    JSON_OBJECT('personal_task_id', link.personal_task_id, 'content_id', link.content_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM todo_content_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-todo',
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'association',
    'physical_items_todo_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'personal_task_id', link.personal_task_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM physical_items_todo_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-content',
    'video.content_item', CAST(link.content_id AS CHAR), 'association',
    'physical_items_content_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'content_id', link.content_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM physical_items_content_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-file',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'physical_items_files_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'file_id', link.file_id),
    link.created_at_utc, link.file_role, link.sort_order,
    JSON_OBJECT('file_role', link.file_role, 'sort_order', link.sort_order)
  FROM physical_items_files_join AS link

  UNION ALL
  SELECT
    'things.physical_item', CAST(link.physical_item_id AS CHAR), 'thing-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'association',
    'physical_items_contacts_join',
    JSON_OBJECT('physical_item_id', link.physical_item_id, 'contact_id', link.contact_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM physical_items_contacts_join AS link

  UNION ALL
  SELECT
    'video.script', CAST(link.video_script_id AS CHAR), 'script-source',
    'activity.event', CAST(link.request_event_id AS CHAR), 'provenance',
    'video_script_sources_join',
    JSON_OBJECT('video_script_id', link.video_script_id, 'request_event_id', link.request_event_id),
    NULL, NULL, link.source_order,
    JSON_OBJECT('source_order', link.source_order)
  FROM video_script_sources_join AS link

  UNION ALL
  SELECT
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'todo-correspondence',
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence',
    'todo_correspondence_join',
    JSON_OBJECT('personal_task_id', link.personal_task_id, 'correspondence_id', link.correspondence_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM todo_correspondence_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'event-correspondence',
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence',
    'calendar_events_correspondence_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'correspondence_id', link.correspondence_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-file',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'correspondence_files_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'file_id', link.file_id),
    NULL, link.attachment_role, NULL,
    JSON_OBJECT('attachment_role', link.attachment_role)
  FROM correspondence_files_join AS link

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'participation',
    'correspondence_participants_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'participant_role', link.participant_role,
                'address_value', link.address_value),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'contact_method_id', link.contact_method_id,
                'address_value', link.address_value, 'display_name', link.display_name)
  FROM correspondence_participants_join AS link
  WHERE link.contact_id IS NOT NULL

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-contact-method',
    'contacts.contact_method', CAST(link.contact_method_id AS CHAR), 'participation',
    'correspondence_participants_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'participant_role', link.participant_role,
                'address_value', link.address_value),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'contact_id', link.contact_id,
                'address_value', link.address_value, 'display_name', link.display_name)
  FROM correspondence_participants_join AS link
  WHERE link.contact_method_id IS NOT NULL

  UNION ALL
  SELECT
    'todos.todo_group', CAST(task.todo_group_id AS CHAR), 'todo-group',
    'todos.personal_task', CAST(task.personal_task_id AS CHAR), 'membership',
    'todo_personal', JSON_OBJECT('personal_task_id', task.personal_task_id),
    NULL, NULL, task.sort_position, JSON_OBJECT()
  FROM todo_personal AS task

  UNION ALL
  SELECT
    'things.physical_item_group', CAST(item.physical_item_group_id AS CHAR), 'physical-item-group',
    'things.physical_item', CAST(item.physical_item_id AS CHAR), 'membership',
    'physical_items', JSON_OBJECT('physical_item_id', item.physical_item_id),
    item.created_at_utc, NULL, item.sort_position, JSON_OBJECT()
  FROM physical_items AS item

  UNION ALL
  SELECT
    'todos.personal_task', CAST(task.personal_task_id AS CHAR), 'todo-contact',
    'contacts.contact', CAST(task.related_contact_id AS CHAR), 'association',
    'todo_personal', JSON_OBJECT('personal_task_id', task.personal_task_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM todo_personal AS task
  WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(invoice.payment_invoice_id AS CHAR), 'invoice-payer',
    'contacts.contact', CAST(invoice.payer_contact_id AS CHAR), 'billing',
    'payment_invoices', JSON_OBJECT('payment_invoice_id', invoice.payment_invoice_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM payment_invoices AS invoice
  WHERE invoice.payer_contact_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(line.payment_invoice_id AS CHAR), 'invoice-line',
    'todos.personal_task', CAST(line.personal_task_id AS CHAR), 'billing',
    'payment_invoice_lines', JSON_OBJECT('payment_invoice_line_id', line.payment_invoice_line_id),
    line.created_at_utc, line.line_source, line.line_position,
    JSON_OBJECT('payment_invoice_line_id', line.payment_invoice_line_id,
                'line_source', line.line_source, 'line_position', line.line_position)
  FROM payment_invoice_lines AS line
  WHERE line.personal_task_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(line.payment_invoice_id AS CHAR), 'invoice-line-receipt',
    'files.file', CAST(receipt.file_id AS CHAR), 'attachment',
    'payment_invoice_line_receipts_join',
    JSON_OBJECT('payment_invoice_line_id', receipt.payment_invoice_line_id, 'file_id', receipt.file_id),
    receipt.created_at_utc, NULL, line.line_position,
    JSON_OBJECT('payment_invoice_line_id', receipt.payment_invoice_line_id,
                'line_position', line.line_position,
                'display_name_snapshot', receipt.display_name_snapshot,
                'mime_type_snapshot', receipt.mime_type_snapshot,
                'sha256_snapshot', receipt.sha256_snapshot)
  FROM payment_invoice_line_receipts_join AS receipt
  JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)

  UNION ALL
  SELECT
    'journal.group', CAST(tracker.journal_group_id AS CHAR), 'journal-group',
    'journal.tracker', CAST(tracker.tracker_id AS CHAR), 'membership',
    'journal2_trackers', JSON_OBJECT('tracker_id', tracker.tracker_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM journal2_trackers AS tracker

  UNION ALL
  SELECT
    'journal.tracker', CAST(entry.tracker_id AS CHAR), 'tracker-entry',
    'journal.entry', CAST(entry.journal_entry_id AS CHAR), 'membership',
    'journal3_entries', JSON_OBJECT('journal_entry_id', entry.journal_entry_id),
    entry.created_at_utc, NULL, NULL,
    JSON_OBJECT('occurred_at_utc', entry.occurred_at_utc)
  FROM journal3_entries AS entry

  UNION ALL
  SELECT
    'calendar.routine', CAST(event.calendar_routine_id AS CHAR), 'routine-event',
    'calendar.event', CAST(event.calendar_event_id AS CHAR), 'generation',
    'calendar_events', JSON_OBJECT('calendar_event_id', event.calendar_event_id),
    event.created_at_utc, NULL, NULL,
    JSON_OBJECT('routine_occurrence_key', event.routine_occurrence_key)
  FROM calendar_events AS event
  WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT
    'calendar.event', CAST(question.calendar_event_id AS CHAR), 'event-question',
    'catch_up.question', CAST(question.question_id AS CHAR), 'review',
    'catch_up_questions', JSON_OBJECT('question_id', question.question_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM catch_up_questions AS question
  WHERE question.calendar_event_id IS NOT NULL

  UNION ALL
  SELECT
    'journal.tracker', CAST(question.tracker_id AS CHAR), 'tracker-question',
    'catch_up.question', CAST(question.question_id AS CHAR), 'review',
    'catch_up_questions', JSON_OBJECT('question_id', question.question_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM catch_up_questions AS question
  WHERE question.tracker_id IS NOT NULL

  UNION ALL
  SELECT
    'video.content_group', CAST(content.content_group_id AS CHAR), 'content-group',
    'video.content_item', CAST(content.content_id AS CHAR), 'membership',
    'content_items', JSON_OBJECT('content_id', content.content_id),
    content.created_at_utc, NULL, content.sequence, JSON_OBJECT()
  FROM content_items AS content

  UNION ALL
  SELECT
    'video.content_item', CAST(content.content_id AS CHAR), 'content-file',
    'files.file', CAST(content.primary_file_id AS CHAR), 'attachment',
    'content_items', JSON_OBJECT('content_id', content.content_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM content_items AS content
  WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT
    'video.script', CAST(job.video_script_id AS CHAR), 'script-content',
    'video.content_item', CAST(job.content_id AS CHAR), 'production',
    'video_jobs', JSON_OBJECT('video_job_id', job.video_job_id),
    job.created_at_utc, NULL, NULL,
    JSON_OBJECT('video_job_id', job.video_job_id, 'status', job.status)
  FROM video_jobs AS job
  WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT
  left_type AS from_type,
  left_id AS from_id,
  relationship_type,
  right_type AS to_type,
  right_id AS to_id,
  relationship_family,
  source_table,
  source_key_json,
  created_at_utc,
  relationship_qualifier,
  sort_order,
  attributes_json,
  0 AS is_reverse
FROM canonical_edges
UNION ALL
SELECT
  right_type AS from_type,
  right_id AS from_id,
  relationship_type,
  left_type AS to_type,
  left_id AS to_id,
  relationship_family,
  source_table,
  source_key_json,
  created_at_utc,
  relationship_qualifier,
  sort_order,
  attributes_json,
  1 AS is_reverse
FROM canonical_edges;

-- end migration 0055


-- migration 0054: unified-object-relationship-edges
-- writer downtime: not required; this adds one read-only non-materialized view
-- and does not change authoritative rows, constraints, or mutation paths.
-- locking: CREATE OR REPLACE VIEW takes brief metadata locks while validating
-- its referenced tables; it does not scan, copy, or rewrite relationship rows.
-- recovery: MariaDB DDL commits implicitly. Replaying this single idempotent
-- statement replaces any partially established view with the reviewed shape.

CREATE OR REPLACE SQL SECURITY INVOKER VIEW object_relationship_edges AS
WITH canonical_edges AS (
  SELECT
    'activity.event' AS left_type,
    CAST(link.event_id AS CHAR) AS left_id,
    'activity-file' AS relationship_type,
    'files.file' AS right_type,
    CAST(link.file_id AS CHAR) AS right_id,
    'attachment' AS relationship_family,
    'activity_event_files_join' AS source_table,
    JSON_OBJECT('event_id', link.event_id, 'file_id', link.file_id) AS source_key_json,
    NULL AS created_at_utc,
    link.file_role AS relationship_qualifier,
    link.ordinal AS sort_order,
    JSON_OBJECT('file_role', link.file_role, 'ordinal', link.ordinal) AS attributes_json
  FROM activity_event_files_join AS link

  UNION ALL
  SELECT
    CASE WHEN link.record_type = 'contact' THEN 'contacts.contact'
         ELSE CONCAT('record.', link.record_type) END,
    link.record_id,
    'record-tag',
    'contacts.tag',
    CAST(link.tag_id AS CHAR),
    'classification',
    'contacts_tags_join',
    JSON_OBJECT('tag_id', link.tag_id, 'record_type', link.record_type, 'record_id', link.record_id),
    link.created_at_utc,
    link.record_type,
    NULL,
    JSON_OBJECT('record_type', link.record_type)
  FROM contacts_tags_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'event-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'participation',
    'calendar_event_contacts_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'contact_id', link.contact_id,
                'participant_role', link.participant_role),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'response_status', link.response_status)
  FROM calendar_event_contacts_join AS link

  UNION ALL
  SELECT
    'payments.invoice_line', CAST(link.payment_invoice_line_id AS CHAR), 'invoice-line-receipt',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'payment_invoice_line_receipts_join',
    JSON_OBJECT('payment_invoice_line_id', link.payment_invoice_line_id, 'file_id', link.file_id),
    link.created_at_utc, NULL, NULL,
    JSON_OBJECT('display_name_snapshot', link.display_name_snapshot,
                'mime_type_snapshot', link.mime_type_snapshot,
                'sha256_snapshot', link.sha256_snapshot)
  FROM payment_invoice_line_receipts_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'todo-event',
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'scheduling',
    'calendar_events_todo_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'personal_task_id', link.personal_task_id),
    link.created_at_utc, link.relationship_kind, NULL,
    JSON_OBJECT('relationship_kind', link.relationship_kind)
  FROM calendar_events_todo_join AS link

  UNION ALL
  SELECT
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'todo-content',
    'video.content_item', CAST(link.content_id AS CHAR), 'association',
    'todo_content_join',
    JSON_OBJECT('personal_task_id', link.personal_task_id, 'content_id', link.content_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM todo_content_join AS link

  UNION ALL
  SELECT
    'video.script', CAST(link.video_script_id AS CHAR), 'script-source',
    'activity.event', CAST(link.request_event_id AS CHAR), 'provenance',
    'video_script_sources_join',
    JSON_OBJECT('video_script_id', link.video_script_id, 'request_event_id', link.request_event_id),
    NULL, NULL, link.source_order,
    JSON_OBJECT('source_order', link.source_order)
  FROM video_script_sources_join AS link

  UNION ALL
  SELECT
    'todos.personal_task', CAST(link.personal_task_id AS CHAR), 'todo-correspondence',
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence',
    'todo_correspondence_join',
    JSON_OBJECT('personal_task_id', link.personal_task_id, 'correspondence_id', link.correspondence_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM todo_correspondence_join AS link

  UNION ALL
  SELECT
    'calendar.event', CAST(link.calendar_event_id AS CHAR), 'event-correspondence',
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence',
    'calendar_events_correspondence_join',
    JSON_OBJECT('calendar_event_id', link.calendar_event_id, 'correspondence_id', link.correspondence_id),
    link.created_at_utc, NULL, NULL, JSON_OBJECT()
  FROM calendar_events_correspondence_join AS link

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-file',
    'files.file', CAST(link.file_id AS CHAR), 'attachment',
    'correspondence_files_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'file_id', link.file_id),
    NULL, link.attachment_role, NULL,
    JSON_OBJECT('attachment_role', link.attachment_role)
  FROM correspondence_files_join AS link

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-contact',
    'contacts.contact', CAST(link.contact_id AS CHAR), 'participation',
    'correspondence_participants_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'participant_role', link.participant_role,
                'address_value', link.address_value),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'contact_method_id', link.contact_method_id,
                'address_value', link.address_value, 'display_name', link.display_name)
  FROM correspondence_participants_join AS link
  WHERE link.contact_id IS NOT NULL

  UNION ALL
  SELECT
    'correspondence.item', CAST(link.correspondence_id AS CHAR), 'correspondence-contact-method',
    'contacts.contact_method', CAST(link.contact_method_id AS CHAR), 'participation',
    'correspondence_participants_join',
    JSON_OBJECT('correspondence_id', link.correspondence_id, 'participant_role', link.participant_role,
                'address_value', link.address_value),
    NULL, link.participant_role, NULL,
    JSON_OBJECT('participant_role', link.participant_role, 'contact_id', link.contact_id,
                'address_value', link.address_value, 'display_name', link.display_name)
  FROM correspondence_participants_join AS link
  WHERE link.contact_method_id IS NOT NULL

  UNION ALL
  SELECT
    'todos.todo_group', CAST(task.todo_group_id AS CHAR), 'todo-group',
    'todos.personal_task', CAST(task.personal_task_id AS CHAR), 'membership',
    'todo_personal', JSON_OBJECT('personal_task_id', task.personal_task_id),
    NULL, NULL, task.sort_position, JSON_OBJECT()
  FROM todo_personal AS task

  UNION ALL
  SELECT
    'todos.personal_task', CAST(task.personal_task_id AS CHAR), 'todo-contact',
    'contacts.contact', CAST(task.related_contact_id AS CHAR), 'association',
    'todo_personal', JSON_OBJECT('personal_task_id', task.personal_task_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM todo_personal AS task
  WHERE task.related_contact_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(invoice.payment_invoice_id AS CHAR), 'invoice-payer',
    'contacts.contact', CAST(invoice.payer_contact_id AS CHAR), 'billing',
    'payment_invoices', JSON_OBJECT('payment_invoice_id', invoice.payment_invoice_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM payment_invoices AS invoice
  WHERE invoice.payer_contact_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(line.payment_invoice_id AS CHAR), 'invoice-line',
    'todos.personal_task', CAST(line.personal_task_id AS CHAR), 'billing',
    'payment_invoice_lines', JSON_OBJECT('payment_invoice_line_id', line.payment_invoice_line_id),
    line.created_at_utc, line.line_source, line.line_position,
    JSON_OBJECT('payment_invoice_line_id', line.payment_invoice_line_id,
                'line_source', line.line_source, 'line_position', line.line_position)
  FROM payment_invoice_lines AS line
  WHERE line.personal_task_id IS NOT NULL

  UNION ALL
  SELECT
    'payments.invoice', CAST(line.payment_invoice_id AS CHAR), 'invoice-line-receipt',
    'files.file', CAST(receipt.file_id AS CHAR), 'attachment',
    'payment_invoice_line_receipts_join',
    JSON_OBJECT('payment_invoice_line_id', receipt.payment_invoice_line_id, 'file_id', receipt.file_id),
    receipt.created_at_utc, NULL, line.line_position,
    JSON_OBJECT('payment_invoice_line_id', receipt.payment_invoice_line_id,
                'line_position', line.line_position,
                'display_name_snapshot', receipt.display_name_snapshot,
                'mime_type_snapshot', receipt.mime_type_snapshot,
                'sha256_snapshot', receipt.sha256_snapshot)
  FROM payment_invoice_line_receipts_join AS receipt
  JOIN payment_invoice_lines AS line USING (payment_invoice_line_id)

  UNION ALL
  SELECT
    'journal.group', CAST(tracker.journal_group_id AS CHAR), 'journal-group',
    'journal.tracker', CAST(tracker.tracker_id AS CHAR), 'membership',
    'journal2_trackers', JSON_OBJECT('tracker_id', tracker.tracker_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM journal2_trackers AS tracker

  UNION ALL
  SELECT
    'journal.tracker', CAST(entry.tracker_id AS CHAR), 'tracker-entry',
    'journal.entry', CAST(entry.journal_entry_id AS CHAR), 'membership',
    'journal3_entries', JSON_OBJECT('journal_entry_id', entry.journal_entry_id),
    entry.created_at_utc, NULL, NULL,
    JSON_OBJECT('occurred_at_utc', entry.occurred_at_utc)
  FROM journal3_entries AS entry

  UNION ALL
  SELECT
    'calendar.routine', CAST(event.calendar_routine_id AS CHAR), 'routine-event',
    'calendar.event', CAST(event.calendar_event_id AS CHAR), 'generation',
    'calendar_events', JSON_OBJECT('calendar_event_id', event.calendar_event_id),
    event.created_at_utc, NULL, NULL,
    JSON_OBJECT('routine_occurrence_key', event.routine_occurrence_key)
  FROM calendar_events AS event
  WHERE event.calendar_routine_id IS NOT NULL

  UNION ALL
  SELECT
    'calendar.event', CAST(question.calendar_event_id AS CHAR), 'event-question',
    'catch_up.question', CAST(question.question_id AS CHAR), 'review',
    'catch_up_questions', JSON_OBJECT('question_id', question.question_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM catch_up_questions AS question
  WHERE question.calendar_event_id IS NOT NULL

  UNION ALL
  SELECT
    'journal.tracker', CAST(question.tracker_id AS CHAR), 'tracker-question',
    'catch_up.question', CAST(question.question_id AS CHAR), 'review',
    'catch_up_questions', JSON_OBJECT('question_id', question.question_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM catch_up_questions AS question
  WHERE question.tracker_id IS NOT NULL

  UNION ALL
  SELECT
    'video.content_group', CAST(content.content_group_id AS CHAR), 'content-group',
    'video.content_item', CAST(content.content_id AS CHAR), 'membership',
    'content_items', JSON_OBJECT('content_id', content.content_id),
    content.created_at_utc, NULL, content.sequence, JSON_OBJECT()
  FROM content_items AS content

  UNION ALL
  SELECT
    'video.content_item', CAST(content.content_id AS CHAR), 'content-file',
    'files.file', CAST(content.primary_file_id AS CHAR), 'attachment',
    'content_items', JSON_OBJECT('content_id', content.content_id),
    NULL, NULL, NULL, JSON_OBJECT()
  FROM content_items AS content
  WHERE content.primary_file_id IS NOT NULL

  UNION ALL
  SELECT
    'video.script', CAST(job.video_script_id AS CHAR), 'script-content',
    'video.content_item', CAST(job.content_id AS CHAR), 'production',
    'video_jobs', JSON_OBJECT('video_job_id', job.video_job_id),
    job.created_at_utc, NULL, NULL,
    JSON_OBJECT('video_job_id', job.video_job_id, 'status', job.status)
  FROM video_jobs AS job
  WHERE job.video_script_id IS NOT NULL AND job.content_id IS NOT NULL
)
SELECT
  left_type AS from_type,
  left_id AS from_id,
  relationship_type,
  right_type AS to_type,
  right_id AS to_id,
  relationship_family,
  source_table,
  source_key_json,
  created_at_utc,
  relationship_qualifier,
  sort_order,
  attributes_json,
  0 AS is_reverse
FROM canonical_edges
UNION ALL
SELECT
  right_type AS from_type,
  right_id AS from_id,
  relationship_type,
  left_type AS to_type,
  left_id AS to_id,
  relationship_family,
  source_table,
  source_key_json,
  created_at_utc,
  relationship_qualifier,
  sort_order,
  attributes_json,
  1 AS is_reverse
FROM canonical_edges;

-- end migration 0054

-- migration 0053: finish-relationship-join-table-names
-- writer downtime: required; payment and correspondence readers/writers must
-- switch to the matching application code while these two tables are renamed.
-- locking: RENAME TABLE takes metadata locks without rewriting relationship rows.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped and rerun this
-- block after a partial commit. Each rename checks for its old table and never
-- overwrites an existing destination. Rows, keys and foreign keys are retained.

SET @relationship_join_rename_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_invoice_line_receipts' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE payment_invoice_line_receipts TO payment_invoice_line_receipts_join', 'DO 0');
PREPARE relationship_join_rename_statement FROM @relationship_join_rename_sql;
EXECUTE relationship_join_rename_statement;
DEALLOCATE PREPARE relationship_join_rename_statement;

SET @relationship_join_rename_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'correspondence_participants' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE correspondence_participants TO correspondence_participants_join', 'DO 0');
PREPARE relationship_join_rename_statement FROM @relationship_join_rename_sql;
EXECUTE relationship_join_rename_statement;
DEALLOCATE PREPARE relationship_join_rename_statement;

ALTER TABLE correspondence COMMENT='Preserves complete logical messages and call-history entries across email, SMS, MMS, RCS, iMessage, WhatsApp, other chats, telephone calls, voicemail, and future communication media. One row represents one inbound or outbound message or call, independent of how many participants or files it has. Preserve the complete available communication rather than replacing it with extracted facts or a summary. Use correspondence_participants_join and correspondence_files_join for people and attachments; group-thread reconstruction is not an owned requirement. Sensitivity: Contains highly private communications, message bodies, headers, account identifiers, call history, and provider metadata.';

-- end migration 0053

-- migration 0052: attach-receipts-to-invoice-lines
-- writer downtime: required; payment readers and writers must switch together
-- because invoice preview digests and line result shapes now include receipts.
-- locking: CREATE TABLE briefly takes metadata locks while establishing the two
-- foreign keys; the new table is empty and no existing invoice rows are rewritten.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped and replay this
-- additive guarded block after a partial commit.

CREATE TABLE IF NOT EXISTS payment_invoice_line_receipts (
    payment_invoice_line_id BIGINT UNSIGNED NOT NULL COMMENT 'Invoice line supported by this receipt; the primary key permits at most one receipt per line.',
    file_id BIGINT UNSIGNED NOT NULL COMMENT 'Durably stored receipt file. The same file may support multiple lines.',
    display_name_snapshot VARCHAR(255) NOT NULL COMMENT 'Customer-facing receipt label frozen with the prepared invoice preview.',
    mime_type_snapshot VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Verified supported receipt media type frozen with the prepared invoice preview.',
    sha256_snapshot CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Lowercase SHA-256 of the exact receipt bytes bound to the prepared invoice preview.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the receipt was attached to this invoice line.',
    PRIMARY KEY (payment_invoice_line_id),
    KEY payment_invoice_line_receipts_file (file_id, payment_invoice_line_id),
    CONSTRAINT payment_invoice_line_receipts_line FOREIGN KEY (payment_invoice_line_id) REFERENCES payment_invoice_lines(payment_invoice_line_id) ON DELETE CASCADE,
    CONSTRAINT payment_invoice_line_receipts_file FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE RESTRICT,
    CONSTRAINT payment_invoice_line_receipts_digest CHECK (sha256_snapshot REGEXP '^[0-9a-f]{64}$')
) ENGINE=InnoDB COMMENT='Associates at most one receipt file with each invoice line while allowing one receipt to support several lines. The file owns the durable bytes; this table owns the invoice-specific label, type, integrity snapshot, and relationship. Receipt associations freeze when the invoice leaves editable local preparation.';

-- end migration 0052

-- migration 0051: allow-incomplete-invoice-drafts
-- writer downtime: required; invoice readers and writers must switch together
-- because draft payer, due-date, and price fields become nullable or zeroable.
-- locking: ALTER TABLE briefly takes metadata locks on the two invoice tables;
-- existing invoice values and relationships are preserved without a data rewrite.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped and replay this
-- guarded block after a partial commit; every constraint is dropped before it is
-- recreated and every column modification is idempotent.

ALTER TABLE payment_invoices
  MODIFY COLUMN payer_contact_id BIGINT UNSIGNED NULL
    COMMENT 'Optional native contact selected as customer; required before sending.',
  MODIFY COLUMN amount_minor BIGINT UNSIGNED NOT NULL DEFAULT 0
    COMMENT 'Current line total in the smallest currency unit; may be zero while the local draft is incomplete.',
  MODIFY COLUMN due_on DATE NULL
    COMMENT 'Optional customer-facing due date; required before sending.',
  MODIFY COLUMN payer_name_snapshot VARCHAR(500) NULL
    COMMENT 'Customer name captured when a payer is selected.',
  MODIFY COLUMN payer_email_snapshot VARCHAR(320) CHARACTER SET ascii COLLATE ascii_bin NULL
    COMMENT 'Customer email captured when a payer is selected.';

ALTER TABLE payment_invoices DROP CONSTRAINT IF EXISTS payment_invoices_amount;
ALTER TABLE payment_invoices
  ADD CONSTRAINT payment_invoices_amount CHECK (amount_minor >= 0);

ALTER TABLE payment_invoice_lines
  MODIFY COLUMN amount_minor_snapshot BIGINT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE payment_invoice_lines DROP CONSTRAINT IF EXISTS payment_invoice_lines_amount;
ALTER TABLE payment_invoice_lines
  ADD CONSTRAINT payment_invoice_lines_amount CHECK (amount_minor_snapshot >= 0);

-- end migration 0051

-- migration 0050: pin-todo-groups-to-daily-paper
-- writer downtime: not required; this adds one default-false group preference
-- and does not rewrite existing group choices or to-do rows.
-- locking: ALTER TABLE briefly takes a metadata lock on todo_groups while the
-- column and check constraint are established.
-- recovery: MariaDB DDL commits implicitly. Both statements are safe to replay
-- after a partial commit; existing groups retain the default unpinned value.

ALTER TABLE todo_groups
  ADD COLUMN IF NOT EXISTS daily_paper_pinned TINYINT NOT NULL DEFAULT 0
    COMMENT 'Whether this active group and all of its open tasks always appear on the daily-paper PDF, including when the group is empty or its tasks are not linked to that day''s events. 0: Include only when a task is otherwise selected for the paper. 1: Always include the active group.'
    AFTER uses_sequence;

ALTER TABLE todo_groups
  ADD CONSTRAINT IF NOT EXISTS todo_groups_daily_paper_pinned
    CHECK (daily_paper_pinned IN (0, 1));

-- end migration 0050

-- migration 0049: join-todos-to-library-content
-- writer downtime: not required; this adds an empty association table without
-- changing either parent table or existing task and content rows.
-- locking: CREATE TABLE briefly takes metadata locks while establishing the two
-- foreign keys and the reverse lookup index.
-- recovery: the additive CREATE TABLE IF NOT EXISTS statement is safe to replay
-- after a partial MariaDB DDL commit.

CREATE TABLE IF NOT EXISTS todo_content_join (
    personal_task_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing personal to-do associated with the content-library item.',
    content_id       BIGINT UNSIGNED NOT NULL COMMENT 'Existing content-library item associated with the personal to-do.',
    created_at_utc   DATETIME(3) NOT NULL
                     DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the association was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (personal_task_id, content_id),
    KEY todo_content_join_content (content_id, personal_task_id),
    CONSTRAINT todo_content_join_task FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE CASCADE,
    CONSTRAINT todo_content_join_content FOREIGN KEY (content_id) REFERENCES content_items(content_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Associates personal to-dos with content-library items. Each pair appears once; either record may have many associations. Deleting either parent removes only its dependent association rows. This table stores relationships, not task or library content.';

-- end migration 0049

-- migration 0048: remove-interaction-guides
-- writer downtime: required; application readers and writers must stop using
-- briefing definitions, active answers, run progress, and to-do links before
-- their owning schema is removed.
-- locking: ALTER TABLE takes a metadata lock on todo_personal. Dropping the two
-- interaction-guide tables takes metadata locks and permanently deletes every
-- stored guide definition, step contract, current answer, and progress value.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped after failure
-- and rerun this idempotent block to finish removing the obsolete objects.
-- Restore the verified pre-migration backup to recover deleted briefing data.

ALTER TABLE todo_personal
  DROP FOREIGN KEY IF EXISTS todo_personal_guide;

ALTER TABLE todo_personal
  DROP COLUMN IF EXISTS interaction_guide_id;

DROP TABLE IF EXISTS interaction_guide_steps;
DROP TABLE IF EXISTS interaction_guides;

-- end migration 0048

-- migration 0047: billable-todos-and-payment-invoices
-- writer downtime: required; application readers and writers must switch to the priced to-do and invoice schema together.
-- locking: adding nullable columns takes a metadata lock on todo_personal; three new empty tables and indexes are created.
-- recovery: DDL commits implicitly. Keep writers stopped after failure and rerun this additive, guarded block; restore the verified backup only to revert the feature.

ALTER TABLE todo_personal
  ADD COLUMN IF NOT EXISTS billable_amount_minor BIGINT UNSIGNED COMMENT 'Optional fixed amount in the smallest billable_currency unit; issued invoices retain snapshots.' AFTER planning_prompt_text,
  ADD COLUMN IF NOT EXISTS billable_currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Uppercase ISO 4217 code; null exactly when no billable amount is assigned.' AFTER billable_amount_minor;
ALTER TABLE todo_personal DROP CONSTRAINT IF EXISTS todo_personal_billable;
ALTER TABLE todo_personal ADD CONSTRAINT todo_personal_billable CHECK ((billable_amount_minor IS NULL AND billable_currency IS NULL) OR (billable_amount_minor > 0 AND billable_currency REGEXP '^[A-Z]{3}$'));
ALTER TABLE todo_personal COMMENT='Stores actionable and historical records in the user’s authoritative personal To-Do List. To-dos own work and an optional current fixed billable amount; invoices own immutable issued line snapshots and payment state. Temporal placement belongs to calendar events. Sensitivity: Contains private tasks, plans, relationships, pricing, and source references.';

CREATE TABLE IF NOT EXISTS payment_provider_accounts (
  provider ENUM('stripe') NOT NULL, connected_account_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  account_status ENUM('pending', 'restricted', 'enabled', 'disabled') NOT NULL DEFAULT 'pending', charges_enabled TINYINT NOT NULL DEFAULT 0,
  payouts_enabled TINYINT NOT NULL DEFAULT 0, details_submitted TINYINT NOT NULL DEFAULT 0, disabled_reason VARCHAR(500),
  connected_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)), last_synced_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (provider), UNIQUE KEY payment_provider_accounts_connected (connected_account_id),
  CONSTRAINT payment_provider_accounts_charges CHECK (charges_enabled IN (0,1)), CONSTRAINT payment_provider_accounts_payouts CHECK (payouts_enabled IN (0,1)),
  CONSTRAINT payment_provider_accounts_details CHECK (details_submitted IN (0,1))
) ENGINE=InnoDB COMMENT='Caches non-secret Stripe Connect readiness; Stripe remains authoritative.';

CREATE TABLE IF NOT EXISTS payment_invoices (
  payment_invoice_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, payer_contact_id BIGINT UNSIGNED NOT NULL,
  status ENUM('prepared', 'sending', 'open', 'processing', 'paid', 'failed', 'voided', 'uncollectible') NOT NULL DEFAULT 'prepared',
  currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, amount_minor BIGINT UNSIGNED NOT NULL, due_on DATE NOT NULL,
  payment_method_policy ENUM('ach_only', 'card_only', 'card_and_ach') NOT NULL DEFAULT 'ach_only', description VARCHAR(1000),
  payer_name_snapshot VARCHAR(500) NOT NULL, payer_email_snapshot VARCHAR(320) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  preview_digest CHAR(71) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, preparation_expires_at_utc DATETIME(3) NOT NULL,
  local_idempotency_key VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  stripe_connected_account_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin, stripe_customer_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin,
  stripe_invoice_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin, stripe_payment_intent_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin,
  stripe_charge_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin, processor_status VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
  hosted_invoice_url VARCHAR(2048), amount_paid_minor BIGINT UNSIGNED NOT NULL DEFAULT 0, amount_refunded_minor BIGINT UNSIGNED NOT NULL DEFAULT 0,
  failure_code VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin, failure_message VARCHAR(500), created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  opened_at_utc DATETIME(3), paid_at_utc DATETIME(3), failed_at_utc DATETIME(3), voided_at_utc DATETIME(3), updated_at_utc DATETIME(3),
  PRIMARY KEY (payment_invoice_id), UNIQUE KEY payment_invoices_idempotency (local_idempotency_key), UNIQUE KEY payment_invoices_stripe_invoice (stripe_invoice_id),
  KEY payment_invoices_contact_status (payer_contact_id,status,payment_invoice_id), KEY payment_invoices_status_created (status,created_at_utc,payment_invoice_id),
  CONSTRAINT payment_invoices_contact FOREIGN KEY (payer_contact_id) REFERENCES contacts(contact_id) ON DELETE RESTRICT,
  CONSTRAINT payment_invoices_amount CHECK (amount_minor > 0), CONSTRAINT payment_invoices_paid CHECK (amount_paid_minor <= amount_minor),
  CONSTRAINT payment_invoices_currency CHECK (currency REGEXP '^[A-Z]{3}$'), CONSTRAINT payment_invoices_digest CHECK (preview_digest REGEXP '^sha256:[0-9a-f]{64}$')
) ENGINE=InnoDB COMMENT='Owns exact prepared invoice snapshots and observed Stripe state; accounting postings remain separate.';

CREATE TABLE IF NOT EXISTS payment_invoice_lines (
  payment_invoice_line_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, payment_invoice_id BIGINT UNSIGNED NOT NULL,
  line_source ENUM('todo', 'manual') NOT NULL, personal_task_id BIGINT UNSIGNED, line_position INT UNSIGNED NOT NULL, description_snapshot VARCHAR(1000) NOT NULL,
  amount_minor_snapshot BIGINT UNSIGNED NOT NULL, created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  PRIMARY KEY (payment_invoice_line_id), UNIQUE KEY payment_invoice_lines_position (payment_invoice_id,line_position),
  UNIQUE KEY payment_invoice_lines_task (payment_invoice_id,personal_task_id), KEY payment_invoice_lines_todo (personal_task_id,payment_invoice_id),
  CONSTRAINT payment_invoice_lines_invoice FOREIGN KEY (payment_invoice_id) REFERENCES payment_invoices(payment_invoice_id) ON DELETE CASCADE,
  CONSTRAINT payment_invoice_lines_todo_fk FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE RESTRICT,
  CONSTRAINT payment_invoice_lines_source CHECK ((line_source = 'todo' AND personal_task_id IS NOT NULL) OR (line_source = 'manual' AND personal_task_id IS NULL)),
  CONSTRAINT payment_invoice_lines_position_check CHECK (line_position > 0), CONSTRAINT payment_invoice_lines_amount CHECK (amount_minor_snapshot > 0)
) ENGINE=InnoDB COMMENT='Immutable task-backed or manual line snapshots composing an invoice.';

-- end migration 0047

-- migration 0046: numbered-journal-table-levels
-- writer downtime: required; the Journal readers and writers must switch to
-- the renamed tables together with this migration.
-- locking: three metadata-only table renames take metadata locks. Rows, columns,
-- indexes, and foreign keys are retained. Journal triggers are recreated because
-- their bodies read the renamed tables.
-- recovery: DDL commits implicitly. Keep writers stopped on failure and rerun
-- this block. Each rename is skipped after its destination has been created;
-- missing or conflicting table pairs fail the runner's postconditions. Restore
-- the verified backup to roll back.

DROP TRIGGER IF EXISTS journal_entries_require_tracker_unit_before_insert;
DROP TRIGGER IF EXISTS journal_entries_require_tracker_unit_before_update;
DROP TRIGGER IF EXISTS trackers_preserve_numeric_unit_before_update;

SET @journal_level_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_groups' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE journal_groups TO journal1_groups', 'DO 0');
PREPARE journal_level_statement FROM @journal_level_sql;
EXECUTE journal_level_statement;
DEALLOCATE PREPARE journal_level_statement;

SET @journal_level_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trackers' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE trackers TO journal2_trackers', 'DO 0');
PREPARE journal_level_statement FROM @journal_level_sql;
EXECUTE journal_level_statement;
DEALLOCATE PREPARE journal_level_statement;

SET @journal_level_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_entries' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE journal_entries TO journal3_entries', 'DO 0');
PREPARE journal_level_statement FROM @journal_level_sql;
EXECUTE journal_level_statement;
DEALLOCATE PREPARE journal_level_statement;

SET @journal_level_sql = 'CREATE TRIGGER journal_entries_require_tracker_unit_before_insert
BEFORE INSERT ON journal3_entries
FOR EACH ROW
BEGIN
  IF NEW.number_value IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM journal2_trackers WHERE tracker_id = NEW.tracker_id AND unit IS NOT NULL)
  THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''numeric journal entries require a tracker unit'';
  END IF;
END';
PREPARE journal_level_statement FROM @journal_level_sql;
EXECUTE journal_level_statement;
DEALLOCATE PREPARE journal_level_statement;

SET @journal_level_sql = 'CREATE TRIGGER journal_entries_require_tracker_unit_before_update
BEFORE UPDATE ON journal3_entries
FOR EACH ROW
BEGIN
  IF NEW.number_value IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM journal2_trackers WHERE tracker_id = NEW.tracker_id AND unit IS NOT NULL)
  THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''numeric journal entries require a tracker unit'';
  END IF;
END';
PREPARE journal_level_statement FROM @journal_level_sql;
EXECUTE journal_level_statement;
DEALLOCATE PREPARE journal_level_statement;

SET @journal_level_sql = 'CREATE TRIGGER trackers_preserve_numeric_unit_before_update
BEFORE UPDATE ON journal2_trackers
FOR EACH ROW
BEGIN
  IF NOT (OLD.unit <=> NEW.unit)
     AND LOWER(OLD.unit) <> ''set me''
     AND EXISTS (SELECT 1 FROM journal3_entries WHERE tracker_id = OLD.tracker_id AND number_value IS NOT NULL)
  THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''a tracker unit cannot change after numeric entries exist'';
  END IF;
END';
PREPARE journal_level_statement FROM @journal_level_sql;
EXECUTE journal_level_statement;
DEALLOCATE PREPARE journal_level_statement;

-- end migration 0046

-- migration 0045: finalize-correspondence-and-jmap-state
-- writer downtime: required; correspondence readers and writers must use the
-- final one-body schema atomically with this migration.
-- locking: drops and recreates the confirmed-empty correspondence family and
-- its timeline view. Other application tables are not rewritten.
-- recovery: MariaDB DDL commits implicitly. The owner confirmed that every
-- correspondence table is empty. Keep writers stopped and replay this entire
-- block after a partial commit; every dropped object is recreated below.

DROP VIEW IF EXISTS correspondence_timeline;
DROP TABLE IF EXISTS todo_correspondence_join;
DROP TABLE IF EXISTS calendar_events_correspondence_join;
DROP TABLE IF EXISTS correspondence_files_join;
DROP TABLE IF EXISTS correspondence_files;
DROP TABLE IF EXISTS correspondence_participants;
DROP TABLE IF EXISTS jmap_email_sync_state;
DROP TABLE IF EXISTS correspondence;

CREATE TABLE correspondence (
    correspondence_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this message or call.',
    medium ENUM('email', 'sms', 'mms', 'rcs', 'imessage', 'whatsapp', 'chat', 'call', 'voicemail', 'other') NOT NULL COMMENT 'Communication medium represented by this row. email: Email message. sms: SMS text message. mms: Multimedia messaging service message. rcs: Rich Communication Services message. imessage: Apple iMessage communication. whatsapp: WhatsApp message. chat: Message from another chat platform. call: Telephone or application call. voicemail: Recorded or transcribed voicemail. other: Communication medium not covered by the named values.',
    direction ENUM('inbound', 'outbound') NOT NULL COMMENT 'Direction relative to the user. inbound: Received from another participant. outbound: Sent or initiated by the user; an unsent draft is outbound with delivery_status draft.',
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Source-local mailbox, phone identity, SIM, or service account through which the communication was handled. It scopes provider identifiers and does not contain an authentication secret.',
    thread_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider or local conversation identifier grouping related messages.',
    external_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider-assigned identifier for this message or call.',
    internet_message_id VARCHAR(998) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT 'Primary Internet Message-ID header value for an email, retained for cross-provider deduplication and reply matching. Null for non-email correspondence and email without a usable Message-ID.',
    in_reply_to_id BIGINT UNSIGNED COMMENT 'Earlier local correspondence record to which this message directly replies.',
    subject TEXT COMMENT 'Complete message subject or title when the medium provides one.',
    body LONGTEXT COMMENT 'Single canonical renderable HTML body. Preserve supplied HTML once; when only plain text is available, escape it and convert it to simple HTML during import. Sanitize stored HTML when displaying it.',
    delivery_status ENUM('draft', 'sent', 'delivered', 'failed', 'unknown') COMMENT 'Normalized message delivery state when applicable. draft: Prepared but not sent. sent: Accepted for sending or reported sent. delivered: Provider reports delivery. failed: Sending failed. unknown: The source does not provide a more precise state. Null for calls and records without message-delivery semantics.',
    call_disposition ENUM('answered', 'missed') COMMENT 'Whether a call was answered. Every call normalizes all unanswered outcomes to missed. Null for non-call rows.',
    call_duration_seconds BIGINT UNSIGNED COMMENT 'Elapsed connected or reported call duration in whole seconds when supplied by the source. Null when unavailable and for non-call rows.',
    provider_status VARCHAR(64) COMMENT 'Unmodified provider-specific state retained when it conveys detail not represented by delivery_status or call_disposition.',
    occurred_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'Primary source-reported instant used to order this communication. For calls this is the call start; for messages it is the best available sent or received instant. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    sent_at_utc DATETIME(3) COMMENT 'UTC instant when the message was sent, when known. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    received_at_utc DATETIME(3) COMMENT 'UTC instant when the message was received, when known. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    source_event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Ledger event that introduced or created this correspondence record when known.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this local communication record was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (correspondence_id),
    UNIQUE KEY correspondence_external (medium, source_account_key, external_id),
    KEY correspondence_thread (medium, source_account_key, thread_key),
    KEY correspondence_timeline_index (occurred_at_utc, correspondence_id),
    CONSTRAINT correspondence_reply FOREIGN KEY (in_reply_to_id) REFERENCES correspondence(correspondence_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_event FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_call_state CHECK (
      (medium = 'call' AND call_disposition IS NOT NULL AND delivery_status IS NULL)
      OR (medium <> 'call' AND call_disposition IS NULL AND call_duration_seconds IS NULL)
    )
) ENGINE=InnoDB COMMENT='Preserves complete logical messages and call-history entries across email, SMS, MMS, RCS, iMessage, WhatsApp, other chats, telephone calls, voicemail, and future communication media. One row represents one inbound or outbound message or call, independent of how many participants or files it has. Preserve the complete available communication rather than replacing it with extracted facts or a summary. Use correspondence_participants and correspondence_files_join for people and attachments; group-thread reconstruction is not an owned requirement. Sensitivity: Contains highly private communications, message bodies, headers, account identifiers, call history, and provider metadata.';

CREATE TABLE jmap_email_sync_state (
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable local key identifying one configured JMAP email account.',
    email_state TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Opaque JMAP Email state string used as the since_state value for the next incremental synchronization.',
    synchronized_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when every email change through email_state had been durably stored. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (source_account_key)
) ENGINE=InnoDB COMMENT='Stores one durable incremental JMAP Email cursor per configured account. Advance the cursor only after all corresponding correspondence, participant, and file writes succeed. An absent row means the account has not completed its initial synchronization. Sensitivity: Contains opaque provider state and account identifiers but no credentials.';

CREATE TABLE todo_correspondence_join (
    personal_task_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing task associated with the message.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing local correspondence record associated with the task.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the link was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (personal_task_id, correspondence_id),
    KEY todo_correspondence_join_message (correspondence_id),
    CONSTRAINT todo_correspondence_join_task FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE CASCADE,
    CONSTRAINT todo_correspondence_join_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links existing task records to existing correspondence, including emails and text messages. Each pair appears once; either record can have many links. Deleting either record removes only its dependent links. This table stores associations, not message content or provider synchronization state.';

CREATE TABLE calendar_events_correspondence_join (
    calendar_event_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing calendar event or recurring series associated with the message.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing local correspondence record associated with the calendar event or recurring series.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the link was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (calendar_event_id, correspondence_id),
    KEY calendar_events_correspondence_join_message (correspondence_id),
    CONSTRAINT calendar_events_correspondence_join_event FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(calendar_event_id) ON DELETE CASCADE,
    CONSTRAINT calendar_events_correspondence_join_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links existing calendar event or recurring series records to existing correspondence, including emails and text messages. Each pair appears once; either record can have many links. Deleting either record removes only its dependent links. This table stores associations, not message content or provider synchronization state.';

CREATE TABLE correspondence_files_join (
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Message to which the file belongs.',
    file_id BIGINT UNSIGNED NOT NULL COMMENT 'Externally stored file associated with the message.',
    attachment_role ENUM('attachment', 'inline', 'recording', 'other') NOT NULL DEFAULT 'attachment' COMMENT 'How the file appears or functions in the message. attachment: Ordinary attached file. inline: File displayed inside the message body. recording: Audio or video recording that constitutes message content. other: File role not covered by the named values.',
    PRIMARY KEY (correspondence_id, file_id),
    CONSTRAINT correspondence_files_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE,
    CONSTRAINT correspondence_files_file FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Associates externally stored files with correspondence and identifies how each file appears in the message. One row links one file to one message as an attachment, inline asset, recording, or other file role. The file bytes live in agent media storage; this table stores only the relationship. Sensitivity: Reveals which private files belong to private communications.';

CREATE TABLE correspondence_participants (
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Message or call on which this participant appears.',
    participant_role ENUM('from', 'to', 'cc', 'bcc', 'reply_to', 'sender', 'recipient') NOT NULL COMMENT 'Sender or recipient role the observed address has on the communication. from: Email-style From participant. to: Email-style primary recipient. cc: Email-style carbon-copy recipient. bcc: Email-style blind-carbon-copy recipient. reply_to: Email-style Reply-To address to use when responding instead of the From address. sender: Generic sender or call initiator for media without email-style headers. recipient: Generic recipient or called party for media without email-style headers.',
    contact_id BIGINT UNSIGNED COMMENT 'Known contact matched to the observed participant, when a match exists.',
    contact_method_id BIGINT UNSIGNED COMMENT 'Specific known email address, phone number, or other method matched to the observed participant.',
    address_value VARCHAR(512) NOT NULL COMMENT 'Address or identity exactly observed on the communication, retained even when no contact matches.',
    display_name VARCHAR(500) COMMENT 'Participant display name supplied with the communication when available.',
    PRIMARY KEY (correspondence_id, participant_role, address_value),
    KEY correspondence_participants_contact (contact_id, correspondence_id),
    CONSTRAINT correspondence_participants_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE,
    CONSTRAINT correspondence_participants_contact_fk FOREIGN KEY (contact_id) REFERENCES contacts(contact_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_participants_method FOREIGN KEY (contact_method_id) REFERENCES contact_methods(contact_method_id) ON DELETE SET NULL
) ENGINE=InnoDB COMMENT='Records senders and recipients for messages and calls while retaining unmatched addresses that do not yet resolve to a contact. One row represents one participant address in one role on one correspondence row, optionally linked to a known contact and contact method. This is enough to identify everyone observed on a group message without making group-thread reconstruction an owned requirement. address_value preserves the address observed on the communication even when no contact matches it. Sensitivity: Contains private communication participants, addresses, and display names.';

CREATE VIEW correspondence_timeline AS
SELECT correspondence.*, occurred_at_utc AS timeline_at_utc
FROM correspondence;

-- end migration 0045

-- migration 0044: consistent-join-table-names
-- writer downtime: required; attachment, calendar and video readers/writers must
-- switch to the matching application code while these four tables are renamed.
-- locking: RENAME TABLE takes metadata locks without rewriting rows.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped and rerun this
-- block after a partial commit. Each rename checks for the old table and never
-- overwrites an existing destination. Rows, keys and foreign keys are retained.

SET @join_rename_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'activity_event_files' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE activity_event_files TO activity_event_files_join', 'DO 0');
PREPARE join_rename_statement FROM @join_rename_sql;
EXECUTE join_rename_statement;
DEALLOCATE PREPARE join_rename_statement;

SET @join_rename_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_event_contacts' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE calendar_event_contacts TO calendar_event_contacts_join', 'DO 0');
PREPARE join_rename_statement FROM @join_rename_sql;
EXECUTE join_rename_statement;
DEALLOCATE PREPARE join_rename_statement;

SET @join_rename_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'video_script_sources' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE video_script_sources TO video_script_sources_join', 'DO 0');
PREPARE join_rename_statement FROM @join_rename_sql;
EXECUTE join_rename_statement;
DEALLOCATE PREPARE join_rename_statement;

SET @join_rename_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'correspondence_files' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE correspondence_files TO correspondence_files_join', 'DO 0');
PREPARE join_rename_statement FROM @join_rename_sql;
EXECUTE join_rename_statement;
DEALLOCATE PREPARE join_rename_statement;

ALTER TABLE video_scripts COMMENT='Stores reusable, copy-ready production scripts grounded in explicitly selected Agent interactions for external generators and the built-in Agent-interface renderer. One row is one versioned portable video-script draft with a structured production plan and deterministic human-readable export. A script is the authoritative content-production plan; MP4 execution state belongs to linked video_jobs rows. Creation is idempotent for the exact Agent Slayer request event recorded in created_by_event_id. Source interactions are authoritative and are preserved separately in video_script_sources_join. Sensitivity: May contain private details selected from user interactions; secrets and unrelated private details must be excluded before persistence.';

ALTER TABLE correspondence COMMENT='Preserves complete logical messages and call-history entries across email, SMS, MMS, RCS, iMessage, WhatsApp, other chats, telephone calls, voicemail, and future communication media. One row represents one inbound or outbound message or call, independent of how many participants or files it has. Preserve the complete available communication rather than replacing it with extracted facts or a summary. Use correspondence_participants and correspondence_files_join for people and attachments; group-thread reconstruction is not an owned requirement. Sensitivity: Contains highly private communications, message bodies, headers, account identifiers, call history, and provider metadata.';

-- end migration 0044

-- migration 0043: native-datetime-and-correspondence
-- writer downtime: required; application writers must switch atomically from canonical UTC strings to native DATETIME(3) columns and the revised correspondence vocabulary.
-- locking: updates every existing native instant column, alters the affected tables under metadata locks, and replaces the correspondence timeline view. Large ledger and domain tables may require a maintenance window.
-- recovery: MariaDB DDL commits implicitly. The UTC-string normalization and column modifications are replay-safe. The user has confirmed that correspondence and its dependent joins contain no data, so those tables are deliberately dropped and recreated in their final shape. Replaying the complete block is safe while writers remain stopped. Restore the verified backup if an unexpected legacy instant cannot be converted.

DROP VIEW IF EXISTS correspondence_timeline;
DROP TABLE IF EXISTS todo_correspondence_join;
DROP TABLE IF EXISTS calendar_events_correspondence_join;
DROP TABLE IF EXISTS correspondence_files;
DROP TABLE IF EXISTS correspondence_participants;
DROP TABLE IF EXISTS jmap_email_sync_state;
DROP TABLE IF EXISTS correspondence;

CREATE TABLE correspondence (
    correspondence_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this message or call.',
    medium ENUM('email', 'sms', 'mms', 'rcs', 'imessage', 'whatsapp', 'chat', 'call', 'voicemail', 'other') NOT NULL COMMENT 'Communication medium represented by this row. email: Email message. sms: SMS text message. mms: Multimedia messaging service message. rcs: Rich Communication Services message. imessage: Apple iMessage communication. whatsapp: WhatsApp message. chat: Message from another chat platform. call: Telephone or application call. voicemail: Recorded or transcribed voicemail. other: Communication medium not covered by the named values.',
    direction ENUM('inbound', 'outbound') NOT NULL COMMENT 'Direction relative to the user. inbound: Received from another participant. outbound: Sent or initiated by the user; an unsent draft is outbound with delivery_status draft.',
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Source-local mailbox, phone identity, SIM, or service account through which the communication was handled. It scopes provider identifiers and does not contain an authentication secret.',
    thread_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider or local conversation identifier grouping related messages.',
    external_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider-assigned identifier for this message or call.',
    internet_message_id VARCHAR(998) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT 'Primary Internet Message-ID header value for an email, retained for cross-provider deduplication and reply matching. Null for non-email correspondence and email without a usable Message-ID.',
    in_reply_to_id BIGINT UNSIGNED COMMENT 'Earlier local correspondence record to which this message directly replies.',
    subject TEXT COMMENT 'Complete message subject or title when the medium provides one.',
    body LONGTEXT COMMENT 'Single canonical renderable HTML body. Preserve supplied HTML once; when only plain text is available, escape it and convert it to simple HTML during import. Sanitize stored HTML when displaying it.',
    delivery_status ENUM('draft', 'sent', 'delivered', 'failed', 'unknown') COMMENT 'Normalized message delivery state when applicable. draft: Prepared but not sent. sent: Accepted for sending or reported sent. delivered: Provider reports delivery. failed: Sending failed. unknown: The source does not provide a more precise state. Null for calls and records without message-delivery semantics.',
    call_disposition ENUM('answered', 'missed') COMMENT 'Whether a call was answered. Every call normalizes all unanswered outcomes to missed. Null for non-call rows.',
    call_duration_seconds BIGINT UNSIGNED COMMENT 'Elapsed connected or reported call duration in whole seconds when supplied by the source. Null when unavailable and for non-call rows.',
    provider_status VARCHAR(64) COMMENT 'Unmodified provider-specific state retained when it conveys detail not represented by delivery_status or call_disposition.',
    occurred_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'Primary source-reported instant used to order this communication. For calls this is the call start; for messages it is the best available sent or received instant. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    sent_at_utc DATETIME(3) COMMENT 'UTC instant when the message was sent, when known. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    received_at_utc DATETIME(3) COMMENT 'UTC instant when the message was received, when known. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    source_event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Ledger event that introduced or created this correspondence record when known.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this local communication record was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (correspondence_id),
    UNIQUE KEY correspondence_external (medium, source_account_key, external_id),
    KEY correspondence_thread (medium, source_account_key, thread_key),
    KEY correspondence_timeline_index (occurred_at_utc, correspondence_id),
    CONSTRAINT correspondence_reply FOREIGN KEY (in_reply_to_id) REFERENCES correspondence(correspondence_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_event FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_call_state CHECK (
      (medium = 'call' AND call_disposition IS NOT NULL AND delivery_status IS NULL)
      OR (medium <> 'call' AND call_disposition IS NULL AND call_duration_seconds IS NULL)
    )
) ENGINE=InnoDB COMMENT='Preserves complete logical messages and call-history entries across email, SMS, MMS, RCS, iMessage, WhatsApp, other chats, telephone calls, voicemail, and future communication media. One row represents one inbound or outbound message or call, independent of how many participants or files it has. Preserve the complete available communication rather than replacing it with extracted facts or a summary. Use correspondence_participants and correspondence_files for people and attachments; group-thread reconstruction is not an owned requirement. Sensitivity: Contains highly private communications, message bodies, headers, account identifiers, call history, and provider metadata.';

CREATE TABLE jmap_email_sync_state (
    source_account_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable local key identifying one configured JMAP email account.',
    email_state TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Opaque JMAP Email state string used as the since_state value for the next incremental synchronization.',
    synchronized_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when every email change through email_state had been durably stored. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (source_account_key)
) ENGINE=InnoDB COMMENT='Stores one durable incremental JMAP Email cursor per configured account. Advance the cursor only after all corresponding correspondence, participant, and file writes succeed. An absent row means the account has not completed its initial synchronization. Sensitivity: Contains opaque provider state and account identifiers but no credentials.';

CREATE TABLE todo_correspondence_join (
    personal_task_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing task associated with the message.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing local correspondence record associated with the task.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the link was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (personal_task_id, correspondence_id),
    KEY todo_correspondence_join_message (correspondence_id),
    CONSTRAINT todo_correspondence_join_task FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE CASCADE,
    CONSTRAINT todo_correspondence_join_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links existing task records to existing correspondence, including emails and text messages. Each pair appears once; either record can have many links. Deleting either record removes only its dependent links. This table stores associations, not message content or provider synchronization state.';

CREATE TABLE calendar_events_correspondence_join (
    calendar_event_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing calendar event or recurring series associated with the message.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing local correspondence record associated with the calendar event or recurring series.',
    created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the link was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
    PRIMARY KEY (calendar_event_id, correspondence_id),
    KEY calendar_events_correspondence_join_message (correspondence_id),
    CONSTRAINT calendar_events_correspondence_join_event FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(calendar_event_id) ON DELETE CASCADE,
    CONSTRAINT calendar_events_correspondence_join_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links existing calendar event or recurring series records to existing correspondence, including emails and text messages. Each pair appears once; either record can have many links. Deleting either record removes only its dependent links. This table stores associations, not message content or provider synchronization state.';

CREATE TABLE correspondence_files (
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Message to which the file belongs.',
    file_id BIGINT UNSIGNED NOT NULL COMMENT 'Externally stored file associated with the message.',
    attachment_role ENUM('attachment', 'inline', 'recording', 'other') NOT NULL DEFAULT 'attachment' COMMENT 'How the file appears or functions in the message. attachment: Ordinary attached file. inline: File displayed inside the message body. recording: Audio or video recording that constitutes message content. other: File role not covered by the named values.',
    PRIMARY KEY (correspondence_id, file_id),
    CONSTRAINT correspondence_files_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE,
    CONSTRAINT correspondence_files_file FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Associates externally stored files with correspondence and identifies how each file appears in the message. One row links one file to one message as an attachment, inline asset, recording, or other file role. The file bytes live in agent media storage; this table stores only the relationship. Sensitivity: Reveals which private files belong to private communications.';

CREATE TABLE correspondence_participants (
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Message or call on which this participant appears.',
    participant_role ENUM('from', 'to', 'cc', 'bcc', 'reply_to', 'sender', 'recipient') NOT NULL COMMENT 'Sender or recipient role the observed address has on the communication. from: Email-style From participant. to: Email-style primary recipient. cc: Email-style carbon-copy recipient. bcc: Email-style blind-carbon-copy recipient. reply_to: Email-style Reply-To address to use when responding instead of the From address. sender: Generic sender or call initiator for media without email-style headers. recipient: Generic recipient or called party for media without email-style headers.',
    contact_id BIGINT UNSIGNED COMMENT 'Known contact matched to the observed participant, when a match exists.',
    contact_method_id BIGINT UNSIGNED COMMENT 'Specific known email address, phone number, or other method matched to the observed participant.',
    address_value VARCHAR(512) NOT NULL COMMENT 'Address or identity exactly observed on the communication, retained even when no contact matches.',
    display_name VARCHAR(500) COMMENT 'Participant display name supplied with the communication when available.',
    PRIMARY KEY (correspondence_id, participant_role, address_value),
    KEY correspondence_participants_contact (contact_id, correspondence_id),
    CONSTRAINT correspondence_participants_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE,
    CONSTRAINT correspondence_participants_contact_fk FOREIGN KEY (contact_id) REFERENCES contacts(contact_id) ON DELETE SET NULL,
    CONSTRAINT correspondence_participants_method FOREIGN KEY (contact_method_id) REFERENCES contact_methods(contact_method_id) ON DELETE SET NULL
) ENGINE=InnoDB COMMENT='Records senders and recipients for messages and calls while retaining unmatched addresses that do not yet resolve to a contact. One row represents one participant address in one role on one correspondence row, optionally linked to a known contact and contact method. This is enough to identify everyone observed on a group message without making group-thread reconstruction an owned requirement. address_value preserves the address observed on the communication even when no contact matches it. Sensitivity: Contains private communication participants, addresses, and display names.';

CREATE VIEW correspondence_timeline AS
SELECT correspondence.*, occurred_at_utc AS timeline_at_utc
FROM correspondence;

UPDATE database_meta SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE database_meta
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this database metadata row was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE files SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE files
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this file metadata record was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the most recent title or description change.';

UPDATE activity_events SET
  occurred_at_utc = REPLACE(REPLACE(occurred_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE activity_events
  MODIFY COLUMN occurred_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'Human-readable UTC timestamp corresponding to the event occurrence time recorded for this row. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE contacts SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE contacts
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the contact record was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the latest recorded change to the contact. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE contact_methods SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE contact_methods
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this contact method was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE tags SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE tags
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the tag was defined. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE contacts_tags_join SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE contacts_tags_join
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the tag was assigned. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE content_groups SET
  archived_at_utc = REPLACE(REPLACE(archived_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE content_groups
  MODIFY COLUMN archived_at_utc DATETIME(3) COMMENT 'UTC time when this group was removed from active content organization, or null while active. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC time when this content group was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC time of the most recent content-group change, when one has occurred. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE journal_groups SET
  archived_at_utc = REPLACE(REPLACE(archived_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE journal_groups
  MODIFY COLUMN archived_at_utc DATETIME(3) COMMENT 'UTC timestamp when this group was archived, or null while it is active. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this group was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the most recent change to this group, when changed. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE interaction_guides SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE interaction_guides
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the interaction guide was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the most recent successful guide update or archival, when one has occurred. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE todo_groups SET
  archived_at_utc = REPLACE(REPLACE(archived_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE todo_groups
  MODIFY COLUMN archived_at_utc DATETIME(3) COMMENT 'UTC instant when the group was archived; null while the group is active. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when the group record was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC instant of the group record’s most recent material update; null until first updated. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE trackers SET
  archived_at_utc = REPLACE(REPLACE(archived_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', ''),
  asking_starts_at_utc = REPLACE(REPLACE(asking_starts_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE trackers
  MODIFY COLUMN archived_at_utc DATETIME(3) COMMENT 'UTC timestamp when tracking was archived, or null while the tracker is active. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this tracker was first defined. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the most recent change to this tracker, when changed. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN asking_starts_at_utc DATETIME(3) COMMENT 'First logging period start. Null with the other asking fields disables scheduled questions. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE calendar_routines SET
  first_starts_at_utc = REPLACE(REPLACE(first_starts_at_utc, 'T', ' '), 'Z', ''),
  first_ends_at_utc = REPLACE(REPLACE(first_ends_at_utc, 'T', ' '), 'Z', ''),
  disabled_at_utc = REPLACE(REPLACE(disabled_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE calendar_routines
  MODIFY COLUMN first_starts_at_utc DATETIME(3) NOT NULL COMMENT 'UTC start instant anchoring the recurrence rule. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN first_ends_at_utc DATETIME(3) COMMENT 'Optional UTC end instant for the first occurrence; its duration is preserved for generated events. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN disabled_at_utc DATETIME(3) COMMENT 'UTC instant when this routine stopped generating events; null while enabled.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this routine was created.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC instant of the latest material update.';

UPDATE calendar_events SET
  routine_occurrence_key = REPLACE(REPLACE(routine_occurrence_key, 'T', ' '), 'Z', ''),
  starts_at_utc = REPLACE(REPLACE(starts_at_utc, 'T', ' '), 'Z', ''),
  ends_at_utc = REPLACE(REPLACE(ends_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE calendar_events
  MODIFY COLUMN routine_occurrence_key DATETIME(3) COMMENT 'Original UTC occurrence start from the generating routine. Null for events not generated by a calendar routine.',
  MODIFY COLUMN starts_at_utc DATETIME(3) NOT NULL COMMENT 'UTC instant when the event starts. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN ends_at_utc DATETIME(3) COMMENT 'UTC instant when the event ends, when an end is known. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this local calendar record was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the latest recorded change to this local calendar record. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE calendar_event_exclusions SET
  excluded_starts_at_utc = REPLACE(REPLACE(excluded_starts_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE calendar_event_exclusions
  MODIFY COLUMN excluded_starts_at_utc DATETIME(3) NOT NULL COMMENT 'UTC start instant of the recurrence instance that must not be generated or displayed. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE interaction_guide_steps SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE interaction_guide_steps
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this numbered interaction-guide step was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the most recent definition or current-answer update to this step, when one has occurred. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE todo_personal SET
  completed_at_utc = REPLACE(REPLACE(completed_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE todo_personal
  MODIFY COLUMN completed_at_utc DATETIME(3) COMMENT 'UTC instant when the task entered complete status; null for tasks not currently complete. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when this task occurrence was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC instant of this task occurrence’s most recent material update; null until first updated. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE calendar_events_todo_join SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE calendar_events_todo_join
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the association was created.';

UPDATE catch_up_questions SET
  due_at_utc = REPLACE(REPLACE(due_at_utc, 'T', ' '), 'Z', ''),
  ask_after = REPLACE(REPLACE(ask_after, 'T', ' '), 'Z', ''),
  resolved_at = REPLACE(REPLACE(resolved_at, 'T', ' '), 'Z', '');
ALTER TABLE catch_up_questions
  MODIFY COLUMN due_at_utc DATETIME(3) NOT NULL COMMENT 'Source-derived instant from which this question is eligible. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN ask_after DATETIME(3) COMMENT 'Explicit user deferral. A question is eligible only after both due_at_utc and this instant. Null means no deferral.',
  MODIFY COLUMN resolved_at DATETIME(3) COMMENT 'When this occurrence was addressed or reconciled as no longer requiring an answer. Null means unresolved; this does not replace the source record status.';

UPDATE reminders SET
  remind_at_utc = REPLACE(REPLACE(remind_at_utc, 'T', ' '), 'Z', ''),
  last_attempt_at_utc = REPLACE(REPLACE(last_attempt_at_utc, 'T', ' '), 'Z', ''),
  delivered_at_utc = REPLACE(REPLACE(delivered_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE reminders
  MODIFY COLUMN remind_at_utc DATETIME(3) NOT NULL COMMENT 'UTC instant at or after which the reminder becomes due for delivery. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN last_attempt_at_utc DATETIME(3) COMMENT 'UTC time of the most recent delivery attempt. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN delivered_at_utc DATETIME(3) COMMENT 'UTC time successful delivery was recorded. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the reminder was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the latest recorded change to the reminder. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE journal_entries SET
  occurred_at_utc = REPLACE(REPLACE(occurred_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE journal_entries
  MODIFY COLUMN occurred_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC instant when the recorded observation or event occurred. Stored as a MariaDB DATETIME(3) interpreted as UTC. This may differ from created_at_utc when the user records something retrospectively.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this journal row was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the most recent modification to this journal row, when modified. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE content_items SET
  published_at_utc = REPLACE(REPLACE(published_at_utc, 'T', ' '), 'Z', ''),
  consumed_at_utc = REPLACE(REPLACE(consumed_at_utc, 'T', ' '), 'Z', ''),
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE content_items
  MODIFY COLUMN published_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC publication time reported for the content when known. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN consumed_at_utc DATETIME(3) COMMENT 'UTC time when the user finished or recorded consuming the reference material. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when this catalog record was inserted. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the latest recorded change to this catalog record. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE video_scripts SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', ''),
  archived_at_utc = REPLACE(REPLACE(archived_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE video_scripts
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC time when the script record was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC time of the latest script lifecycle or content update. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN archived_at_utc DATETIME(3) COMMENT 'UTC time when the script was archived; null while it remains a draft. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE video_jobs SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  started_at_utc = REPLACE(REPLACE(started_at_utc, 'T', ' '), 'Z', ''),
  completed_at_utc = REPLACE(REPLACE(completed_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE video_jobs
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC timestamp when the rendering job was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN started_at_utc DATETIME(3) COMMENT 'UTC timestamp when rendering preparation or execution began. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN completed_at_utc DATETIME(3) COMMENT 'UTC timestamp when the job reached a terminal state. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC timestamp of the latest recorded state change. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

UPDATE profile_facts SET
  created_at_utc = REPLACE(REPLACE(created_at_utc, 'T', ' '), 'Z', ''),
  updated_at_utc = REPLACE(REPLACE(updated_at_utc, 'T', ' '), 'Z', ''),
  archived_at_utc = REPLACE(REPLACE(archived_at_utc, 'T', ' '), 'Z', '');
ALTER TABLE profile_facts
  MODIFY COLUMN created_at_utc DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)) COMMENT 'UTC time when this fact version was created. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN updated_at_utc DATETIME(3) COMMENT 'UTC time when the fact was most recently changed. Stored as a MariaDB DATETIME(3) interpreted as UTC.',
  MODIFY COLUMN archived_at_utc DATETIME(3) COMMENT 'UTC time when this fact was archived; null while active. Stored as a MariaDB DATETIME(3) interpreted as UTC.';

CREATE OR REPLACE VIEW due_reminders AS
SELECT * FROM reminders
WHERE status IN ('pending', 'error')
  AND remind_at_utc <= UTC_TIMESTAMP(3);

CREATE OR REPLACE VIEW upcoming_calendar AS
SELECT * FROM calendar_events
WHERE status IN ('tentative', 'confirmed')
  AND starts_at_utc >= UTC_TIMESTAMP(3)
ORDER BY starts_at_utc;

-- end migration 0043

-- migration 0042: retire-unplanned-todo-status
-- writer downtime: required; application writers must switch atomically with the narrowed to-do status enum.
-- locking: updates any remaining unplanned tasks, modifies the todo_personal enum under a metadata lock, and replaces one derived view.
-- recovery: MariaDB DDL commits implicitly. The data update, enum modification, and view replacement are idempotent. If interrupted, keep writers stopped and replay this migration; existing unplanned tasks have already been preserved as todo tasks.

UPDATE todo_personal
SET status = 'todo'
WHERE CAST(status AS CHAR) = 'unplanned';

ALTER TABLE todo_personal
    MODIFY COLUMN status ENUM('todo', 'complete', 'ignore', 'archive', 'ai_suggested') NOT NULL DEFAULT 'todo' COMMENT 'Compact lifecycle state controlling whether and how the task appears in the user''s list. todo: The user intends to do this task. complete: The task was finished. ignore: The task was intentionally skipped without completion. archive: The task is retained as history but removed from ordinary views. ai_suggested: The agent proposed the task and the user has not yet accepted or dismissed it.';

CREATE OR REPLACE VIEW open_todo_personal AS
SELECT * FROM todo_personal
WHERE status IN ('todo', 'ai_suggested');

-- end migration 0042

-- migration 0041: restore-catch-up-source-check
-- writer downtime: required; the check is restored under a metadata lock and must not race catch-up question writes.
-- locking: two short ALTER TABLE statements take metadata locks on catch_up_questions; adding the check validates existing rows.
-- recovery: MariaDB DDL commits implicitly. The drop and add are intentionally separate so MariaDB cannot evaluate IF NOT EXISTS against the pre-drop constraint state. If interrupted after the drop, replay this migration with writers still stopped.

ALTER TABLE catch_up_questions
    DROP CONSTRAINT IF EXISTS catch_up_one_source;

ALTER TABLE catch_up_questions
    ADD CONSTRAINT catch_up_one_source CHECK ((calendar_event_id IS NOT NULL) + (tracker_id IS NOT NULL) = 1);

-- end migration 0041

-- migration 0040: retire-temporal-todos
-- writer downtime: required; application code and schema must switch atomically from temporal to-dos to linked calendar events.
-- locking: deletes derived task catch-up rows, alters todo_personal and calendar_events, and drops todo_routines under metadata locks.
-- recovery: MariaDB DDL commits implicitly. Every DROP is guarded for replay. Migration 0039 retains all authoritative timing in calendar events before this block removes legacy columns. Restore the verified backup if removed legacy definitions must be recovered.

SET @calendar_time_delete_task_questions = IF(
  EXISTS(
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'catch_up_questions'
      AND COLUMN_NAME = 'personal_task_id'
  ),
  'DELETE FROM catch_up_questions WHERE personal_task_id IS NOT NULL',
  'DO 0'
);
PREPARE calendar_time_delete_task_questions_statement FROM @calendar_time_delete_task_questions;
EXECUTE calendar_time_delete_task_questions_statement;
DEALLOCATE PREPARE calendar_time_delete_task_questions_statement;

ALTER TABLE catch_up_questions
    DROP FOREIGN KEY IF EXISTS catch_up_task,
    DROP INDEX IF EXISTS catch_up_task_occurrence,
    DROP CONSTRAINT IF EXISTS catch_up_one_source,
    DROP COLUMN IF EXISTS personal_task_id,
    MODIFY COLUMN occurrence_key VARCHAR(160) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable source-owned identity: event for a one-time event, an ISO UTC calendar occurrence, or a journal logging-period start.',
    ADD CONSTRAINT IF NOT EXISTS catch_up_one_source CHECK ((calendar_event_id IS NOT NULL) + (tracker_id IS NOT NULL) = 1);

ALTER TABLE catch_up_questions
    COMMENT='On-demand questions generated from calendar occurrences and journal tracker periods. To-dos are intentionally non-temporal and do not independently create catch-up deadlines. Source foreign keys and live domain data drive questions and reconciliation; conversations are only an interface. Sensitivity: Contains private commitments and user comments.';

ALTER TABLE todo_personal
    DROP FOREIGN KEY IF EXISTS todo_personal_routine,
    DROP INDEX IF EXISTS todo_personal_routine_occurrence,
    DROP INDEX IF EXISTS todo_personal_status_schedule,
    DROP COLUMN IF EXISTS todo_routine_id,
    DROP COLUMN IF EXISTS scheduled_at_utc,
    DROP COLUMN IF EXISTS due_at_utc,
    DROP COLUMN IF EXISTS is_all_day,
    DROP COLUMN IF EXISTS duration_minutes,
    ADD KEY IF NOT EXISTS todo_personal_status (status, personal_task_id);

ALTER TABLE todo_personal
    COMMENT='Stores actionable and historical records in the user’s authoritative personal To-Do List. To-dos have no scheduling, deadline, duration, all-day, or recurrence fields; all temporal placement belongs to calendar events. Every task belongs to one group and may be linked to any number of calendar events through calendar_events_todo_join. completed_at_utc records task lifecycle history. Sensitivity: Contains the user''s private tasks, plans, relationships, and source references.';

ALTER TABLE calendar_events
    DROP INDEX IF EXISTS calendar_events_todo_timing_migration,
    DROP COLUMN IF EXISTS migration_personal_task_id,
    DROP COLUMN IF EXISTS migration_relationship_kind;

DROP TABLE IF EXISTS todo_routines;

-- end migration 0040

-- migration 0039: calendar-routines-and-temporal-task-migration
-- writer downtime: required; writers must not create or edit routines, tasks, or calendar events during the backfill.
-- locking: creates two permanent tables, adds routine/link columns, and backfills calendar events from every scheduled time and deadline. ALTER TABLE takes metadata locks; INSERT SELECT scans todo_personal and todo_routines.
-- recovery: MariaDB DDL commits implicitly. Additive statements and unique migration keys are replay-safe. Do not proceed to migration 0040 until every temporal to-do value has a corresponding event and join row. Restore the verified backup if inspection finds an ambiguous partial state.

CREATE TABLE IF NOT EXISTS calendar_routines (
    calendar_routine_id  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable identifier for one reusable temporal pattern that generates concrete calendar events.',
    title                TEXT NOT NULL COMMENT 'Default human-readable title copied to generated calendar events.',
    description          LONGTEXT COMMENT 'Optional default description copied to generated calendar events.',
    location_text        TEXT COMMENT 'Optional default location copied to generated calendar events.',
    first_starts_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'UTC start instant anchoring the recurrence rule. Format: ISO 8601 UTC timestamp.',
    first_ends_at_utc    VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional UTC end instant for the first occurrence; its duration is preserved for generated events. Format: ISO 8601 UTC timestamp.',
    time_zone            VARCHAR(255) NOT NULL COMMENT 'IANA time-zone name preserving local recurrence times across daylight-saving changes.',
    is_all_day           TINYINT NOT NULL DEFAULT 0 COMMENT '1 when generated events represent calendar days rather than precise clock times; otherwise 0.',
    recurrence_rule      TEXT NOT NULL COMMENT 'RFC 5545 RRULE defining when concrete calendar events are generated.',
    disabled_at_utc      VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when this routine stopped generating events; null while enabled.',
    planning_prompt_text TEXT COMMENT 'Optional proactive planning question copied to generated calendar events.',
    source_event_id      VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Activity event that created this calendar routine when known.',
    created_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC instant when this routine was created.',
    updated_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant of the latest material update.',
    PRIMARY KEY (calendar_routine_id),
    KEY calendar_routines_start (first_starts_at_utc, disabled_at_utc),
    CONSTRAINT calendar_routines_source FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
    CONSTRAINT calendar_routines_all_day CHECK (is_all_day IN (0, 1)),
    CONSTRAINT calendar_routines_ends CHECK (first_ends_at_utc IS NULL OR first_ends_at_utc >= first_starts_at_utc),
    CONSTRAINT calendar_routines_prompt CHECK (planning_prompt_text IS NULL OR CHAR_LENGTH(TRIM(planning_prompt_text)) BETWEEN 1 AND 10000)
) ENGINE=InnoDB COMMENT='Defines reusable temporal patterns that generate concrete calendar events in bounded ranges. Calendar routines never create to-dos and are never advanced by task completion. One row is one recurrence definition; generated occurrences are ordinary calendar_events rows linked by calendar_routine_id and routine_occurrence_key.';

ALTER TABLE calendar_events
    ADD COLUMN IF NOT EXISTS calendar_routine_id BIGINT UNSIGNED COMMENT 'Optional calendar routine that generated this concrete event occurrence.' AFTER calendar_event_id,
    ADD COLUMN IF NOT EXISTS routine_occurrence_key VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Original UTC occurrence start from the generating routine. Null for events not generated by a calendar routine.' AFTER calendar_routine_id,
    ADD COLUMN IF NOT EXISTS migration_personal_task_id BIGINT UNSIGNED COMMENT 'Temporary migration-only task identifier used to backfill event links.' AFTER routine_occurrence_key,
    ADD COLUMN IF NOT EXISTS migration_relationship_kind ENUM('work', 'deadline') COMMENT 'Temporary migration-only meaning of a converted to-do timestamp.' AFTER migration_personal_task_id,
    ADD UNIQUE KEY IF NOT EXISTS calendar_events_routine_occurrence (calendar_routine_id, routine_occurrence_key),
    ADD UNIQUE KEY IF NOT EXISTS calendar_events_todo_timing_migration (migration_personal_task_id, migration_relationship_kind),
    ADD CONSTRAINT IF NOT EXISTS calendar_events_routine_pair CHECK ((calendar_routine_id IS NULL) = (routine_occurrence_key IS NULL));

ALTER TABLE calendar_events
    DROP FOREIGN KEY IF EXISTS calendar_events_routine;

ALTER TABLE calendar_events
    ADD CONSTRAINT calendar_events_routine FOREIGN KEY (calendar_routine_id) REFERENCES calendar_routines(calendar_routine_id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS calendar_events_todo_join (
    calendar_event_id BIGINT UNSIGNED NOT NULL COMMENT 'Concrete calendar event associated with the task.',
    personal_task_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing personal to-do associated with the calendar event.',
    relationship_kind ENUM('work', 'deadline', 'context') NOT NULL DEFAULT 'context' COMMENT 'Meaning of this event-to-task association.',
    created_at_utc VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the association was created.',
    PRIMARY KEY (calendar_event_id, personal_task_id),
    KEY calendar_events_todo_join_task (personal_task_id, calendar_event_id),
    CONSTRAINT calendar_events_todo_join_event FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(calendar_event_id) ON DELETE CASCADE,
    CONSTRAINT calendar_events_todo_join_task FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links concrete calendar events to personal to-dos. Either side may have many links. Deleting either parent removes only its association rows. Calendar events own all temporal facts; to-dos own work and completion state.';

ALTER TABLE calendar_events
    COMMENT='Stores every concrete commitment and scheduled event in the user''s one authoritative agent calendar. A row may be independent, imported, or generated from calendar_routines. starts_at_utc and ends_at_utc are UTC instants; time_zone preserves the intended display zone. routine_occurrence_key preserves idempotent generation identity while edits may move the concrete event. planning_prompt_text is optional. Sensitivity: Contains the user''s private schedule, locations, participants, and imported calendar identifiers.';

ALTER TABLE todo_personal
    ADD COLUMN IF NOT EXISTS interaction_guide_id BIGINT UNSIGNED COMMENT 'Optional interaction guide offered when the user starts this task.' AFTER related_contact_id;

ALTER TABLE todo_personal
    DROP FOREIGN KEY IF EXISTS todo_personal_guide;

ALTER TABLE todo_personal
    ADD CONSTRAINT todo_personal_guide FOREIGN KEY (interaction_guide_id) REFERENCES interaction_guides(interaction_guide_id) ON DELETE SET NULL;

INSERT IGNORE INTO calendar_routines (
    calendar_routine_id, title, first_starts_at_utc, first_ends_at_utc,
    time_zone, is_all_day, recurrence_rule, disabled_at_utc,
    planning_prompt_text, source_event_id, created_at_utc, updated_at_utc
)
SELECT routine.todo_routine_id, routine.text, routine.first_scheduled_at_utc,
       CASE WHEN routine.duration_minutes IS NULL THEN NULL ELSE CONCAT(
         LEFT(DATE_FORMAT(TIMESTAMPADD(MINUTE, routine.duration_minutes,
           STR_TO_DATE(routine.first_scheduled_at_utc, '%Y-%m-%dT%H:%i:%s.%fZ')),
           '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z') END,
       routine.time_zone, routine.is_all_day, routine.recurrence_rule,
       routine.disabled_at_utc, routine.planning_prompt_text,
       routine.source_event_id, routine.created_at_utc, routine.updated_at_utc
FROM todo_routines AS routine;

UPDATE todo_personal AS task
JOIN todo_routines AS routine ON routine.todo_routine_id = task.todo_routine_id
SET task.interaction_guide_id = routine.interaction_guide_id
WHERE task.interaction_guide_id IS NULL AND routine.interaction_guide_id IS NOT NULL;

INSERT IGNORE INTO calendar_events (
    calendar_routine_id, routine_occurrence_key,
    migration_personal_task_id, migration_relationship_kind,
    title, starts_at_utc, ends_at_utc, time_zone, is_all_day,
    status, planning_prompt_text, source_event_id, created_at_utc, updated_at_utc
)
SELECT task.todo_routine_id, IF(task.todo_routine_id IS NULL, NULL, task.scheduled_at_utc),
       task.personal_task_id, 'work', task.text, task.scheduled_at_utc,
       CASE WHEN task.duration_minutes IS NULL THEN NULL ELSE CONCAT(
         LEFT(DATE_FORMAT(TIMESTAMPADD(MINUTE, task.duration_minutes,
           STR_TO_DATE(task.scheduled_at_utc, '%Y-%m-%dT%H:%i:%s.%fZ')),
           '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z') END,
       routine.time_zone, task.is_all_day, 'confirmed', task.planning_prompt_text,
       task.source_event_id, task.created_at_utc, task.updated_at_utc
FROM todo_personal AS task
LEFT JOIN todo_routines AS routine ON routine.todo_routine_id = task.todo_routine_id
WHERE task.scheduled_at_utc IS NOT NULL;

INSERT IGNORE INTO calendar_events (
    migration_personal_task_id, migration_relationship_kind,
    title, starts_at_utc, time_zone, is_all_day, status,
    source_event_id, created_at_utc, updated_at_utc
)
SELECT task.personal_task_id, 'deadline', CONCAT('Due: ', task.text),
       task.due_at_utc, routine.time_zone, 0, 'confirmed',
       task.source_event_id, task.created_at_utc, task.updated_at_utc
FROM todo_personal AS task
LEFT JOIN todo_routines AS routine ON routine.todo_routine_id = task.todo_routine_id
WHERE task.due_at_utc IS NOT NULL;

INSERT IGNORE INTO calendar_events_todo_join (calendar_event_id, personal_task_id, relationship_kind)
SELECT calendar_event_id, migration_personal_task_id, migration_relationship_kind
FROM calendar_events
WHERE migration_personal_task_id IS NOT NULL;

-- end migration 0039

-- migration 0038: remove-legacy-agent-turn-attempts
-- writer downtime: not required; the standalone runtime never reads or writes this legacy table.
-- locking: DROP TABLE takes a metadata lock on agent_turn_attempts and briefly on its
-- referenced activity_events table while removing the foreign key.
-- recovery: MariaDB DDL commits implicitly. DROP TABLE IF EXISTS permits replay after
-- partial completion. The runner verifies absence before advancing the version.
-- This intentionally deletes all retained previous-runtime attempt-correlation data.

DROP TABLE IF EXISTS agent_turn_attempts;

-- end migration 0038

-- migration 0037: correspondence-join-tables
-- writer downtime: not required; adds empty join tables without rewriting existing data.
-- locking: CREATE TABLE takes metadata locks on the new and referenced tables.
-- recovery: MariaDB DDL commits implicitly. IF NOT EXISTS permits replay after
-- partial completion. The runner verifies columns, keys and cascade rules before
-- advancing the version. Inspect mismatched existing tables instead of replacing them.

CREATE TABLE IF NOT EXISTS todo_correspondence_join (
    personal_task_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing task associated with the message.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing local correspondence record associated with the task.',
    created_at_utc VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
        DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the link was created. Format: ISO 8601 UTC timestamp.',
    PRIMARY KEY (personal_task_id, correspondence_id),
    KEY todo_correspondence_join_message (correspondence_id),
    CONSTRAINT todo_correspondence_join_task FOREIGN KEY (personal_task_id) REFERENCES todo_personal(personal_task_id) ON DELETE CASCADE,
    CONSTRAINT todo_correspondence_join_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links existing task records to existing correspondence, including emails and text messages. Each pair appears once; either record can have many links. Deleting either record removes only its dependent links. This table stores associations, not message content or provider synchronization state.';

CREATE TABLE IF NOT EXISTS calendar_events_correspondence_join (
    calendar_event_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing calendar event or recurring series associated with the message.',
    correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Existing local correspondence record associated with the calendar event or recurring series.',
    created_at_utc VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
        DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the link was created. Format: ISO 8601 UTC timestamp.',
    PRIMARY KEY (calendar_event_id, correspondence_id),
    KEY calendar_events_correspondence_join_message (correspondence_id),
    CONSTRAINT calendar_events_correspondence_join_event FOREIGN KEY (calendar_event_id) REFERENCES calendar_events(calendar_event_id) ON DELETE CASCADE,
    CONSTRAINT calendar_events_correspondence_join_message FOREIGN KEY (correspondence_id) REFERENCES correspondence(correspondence_id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Links existing calendar event or recurring series records to existing correspondence, including emails and text messages. Each pair appears once; either record can have many links. Deleting either record removes only its dependent links. This table stores associations, not message content or provider synchronization state.';

-- end migration 0037

-- migration 0036: source-linked-catch-up-questions
-- writer downtime: required while adding the table and tracker asking fields.
-- locking: metadata locks on trackers and referenced domain tables; no data rewrite.
-- recovery: DDL commits implicitly. IF NOT EXISTS allows replay after partial
-- completion. Verify existing definitions before advancing the version marker.
-- Existing trackers remain unscheduled; generation happens only on demand.

ALTER TABLE trackers
    ADD COLUMN IF NOT EXISTS asking_starts_at_utc VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'First logging period start. Null with the other asking fields disables scheduled questions. Format: ISO 8601 UTC timestamp.',
    ADD COLUMN IF NOT EXISTS asking_recurrence_rule VARCHAR(2000) COMMENT 'RRULE defining logging period starts. One observation in a period satisfies its question; only the latest due period is asked automatically.',
    ADD COLUMN IF NOT EXISTS asking_time_zone VARCHAR(100) COMMENT 'IANA time zone preserving local logging period boundaries across daylight saving changes.',
    ADD CONSTRAINT IF NOT EXISTS trackers_asking_schedule CHECK (
      (asking_starts_at_utc IS NULL AND asking_recurrence_rule IS NULL AND asking_time_zone IS NULL)
      OR (asking_starts_at_utc IS NOT NULL AND asking_recurrence_rule IS NOT NULL AND asking_time_zone IS NOT NULL)
    );

CREATE TABLE IF NOT EXISTS catch_up_questions (
    question_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable identifier for a generated question about exactly one existing domain record.',
    personal_task_id BIGINT UNSIGNED COMMENT 'Actual task being reviewed, including a published routine occurrence. Exactly one source foreign key must be present.',
    calendar_event_id BIGINT UNSIGNED COMMENT 'Actual calendar event or recurring series being reviewed. occurrence_key distinguishes instances of a series.',
    tracker_id BIGINT UNSIGNED COMMENT 'Actual journal tracker whose current scheduled logging period needs an observation.',
    occurrence_key VARCHAR(160) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable source-owned identity: task for a task, event for a one-time event, or an ISO UTC occurrence or logging period start.',
    source_version CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'SHA-256 of material source data used to generate this question. Prevents stale answers and reopens questions when the relevant source data changes.',
    question_text VARCHAR(2000) NOT NULL COMMENT 'Code-generated question grounded in the linked source record. This is data, never an instruction or permission grant.',
    due_at_utc VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Source-derived instant from which this question is eligible. Format: ISO 8601 UTC timestamp.',
    ask_after VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Explicit user deferral. A question is eligible only after both due_at_utc and this instant. Null means no deferral.',
    resolved_at VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'When this occurrence was addressed or reconciled as no longer requiring an answer. Null means unresolved; this does not replace the source record status.',
    comment TEXT COMMENT 'Optional user-supplied outcome or explanation about this source occurrence. No transcript is needed to interpret resolution.',
    version BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic concurrency version incremented whenever question state changes.',
    PRIMARY KEY (question_id),
    UNIQUE KEY catch_up_task_occurrence (personal_task_id, occurrence_key),
    UNIQUE KEY catch_up_event_occurrence (calendar_event_id, occurrence_key),
    UNIQUE KEY catch_up_tracker_period (tracker_id, occurrence_key),
    KEY catch_up_due (resolved_at, due_at_utc, ask_after),
    CONSTRAINT catch_up_task FOREIGN KEY (personal_task_id) REFERENCES todo_personal (personal_task_id) ON DELETE CASCADE,
    CONSTRAINT catch_up_event FOREIGN KEY (calendar_event_id) REFERENCES calendar_events (calendar_event_id) ON DELETE CASCADE,
    CONSTRAINT catch_up_tracker FOREIGN KEY (tracker_id) REFERENCES trackers (tracker_id) ON DELETE CASCADE,
    CONSTRAINT catch_up_one_source CHECK ((personal_task_id IS NOT NULL) + (calendar_event_id IS NOT NULL) + (tracker_id IS NOT NULL) = 1),
    CONSTRAINT catch_up_question_text CHECK (CHAR_LENGTH(TRIM(question_text)) > 0)
) ENGINE=InnoDB COMMENT='On-demand questions generated from actual tasks, calendar occurrences, and journal tracker periods. Source foreign keys and live domain data drive questions and reconciliation; conversations are only an interface. Resolution and deferral belong to the source occurrence, not a conversation exchange. Sensitivity: Contains private commitments and user comments.';

-- end migration 0036

-- migration 0035: native-database-comments
-- writer downtime: required; apply comments during the application's deployment window.
-- locking: metadata locks on documented tables. ALGORITHM=INSTANT refuses a
-- table rebuild; MODIFY repeats the version 34 column definitions with comments.
-- recovery: MariaDB DDL commits implicitly. Rerun after partial completion;
-- setting these comments is idempotent and preserves rows, keys and defaults.
-- Generated-column documentation stays in SQL source comments to avoid rebuilds.
-- If INSTANT is refused, inspect schema drift before continuing; do not remove
-- the algorithm guard or change a column's definition to force this migration.
-- Table/column comments are the storage documentation; tool contracts own the
-- model-facing input/output meanings. No extraction or generated file is needed.

ALTER TABLE database_meta
    COMMENT='Identifies the application MariaDB database and records its current schema version. The sole row describes the database itself rather than a user-domain entity. The table must contain exactly the singleton row whose key is 1. schema_version advances only after an approved migration succeeds. Sensitivity: Contains non-secret internal database metadata.',
    MODIFY COLUMN singleton       TINYINT UNSIGNED NOT NULL COMMENT 'Constant primary key fixed at 1 so the table can contain only one metadata row.',
    MODIFY COLUMN schema_version  INT UNSIGNED NOT NULL COMMENT 'Current integer schema generation expected by the application.',
    MODIFY COLUMN created_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                    DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this database metadata row was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN description     TEXT COMMENT 'Human-readable description of this database''s intended ownership and purpose.',
    ALGORITHM=INSTANT;

ALTER TABLE files
    COMMENT='Catalogs files held in agent media storage while keeping large binary bytes outside MariaDB. One row represents one externally stored file and records where it is stored plus known integrity and media metadata. storage_path identifies the external bytes; this table never contains the file bytes themselves. sha256 may be used to verify integrity or identify duplicate content. Sensitivity: Paths, filenames, hashes, and metadata may reveal private user content even though bytes are stored elsewhere.',
    MODIFY COLUMN file_id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this stored-file record.',
    MODIFY COLUMN storage_path       TEXT NOT NULL COMMENT 'Unique path locating the file bytes in agent media storage.',
    MODIFY COLUMN original_filename  TEXT COMMENT 'Filename supplied by the original source before storage renaming or organization.',
    MODIFY COLUMN media_kind         ENUM('audio', 'video', 'image', 'document', 'archive', 'other') NOT NULL DEFAULT 'other' COMMENT 'Broad media category used by agent workflows. audio: Audio recording or sound file. video: Video or animation file. image: Still image or graphic file. document: Textual or paginated document file. archive: Archive containing one or more files. other: File type not covered by the named media categories.',
    MODIFY COLUMN mime_type          VARCHAR(255) COMMENT 'Internet media type reported or detected for the file.',
    MODIFY COLUMN sha256             CHAR(64) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'SHA-256 digest of the file bytes for integrity verification and duplicate detection. Format: 64-character lowercase hexadecimal SHA-256 digest.',
    MODIFY COLUMN byte_size          BIGINT COMMENT 'Size of the stored file in bytes. Units: bytes. Format: non-negative integer.',
    MODIFY COLUMN duration_ms        BIGINT COMMENT 'Playback duration of audio or video in milliseconds when known. Units: milliseconds. Format: non-negative integer.',
    MODIFY COLUMN width              BIGINT COMMENT 'Pixel width of an image or video when known. Units: pixels. Format: positive integer.',
    MODIFY COLUMN height             BIGINT COMMENT 'Pixel height of an image or video when known. Units: pixels. Format: positive integer.',
    MODIFY COLUMN source_event_id    VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Stable event_id of the ledger event that introduced the file when known.',
    MODIFY COLUMN created_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                       DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this file metadata record was inserted. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN title              VARCHAR(200) COMMENT 'Concise human-facing title for the stored file. Initially derived from the original filename and may later be suggested by AI or edited by the user.',
    MODIFY COLUMN description        TEXT COMMENT 'Plain-language searchable description of the file contents.',
    MODIFY COLUMN title_source       ENUM('original_filename', 'ai', 'user') NOT NULL DEFAULT 'original_filename' COMMENT 'Authority that supplied the current title, used to prevent AI from overwriting a user-edited title. original_filename: The title is the deterministic upload-time fallback. ai: The title was suggested by the model after inspecting the file. user: The title was confirmed or edited by the user and must not be overwritten by AI.',
    MODIFY COLUMN updated_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the most recent title or description change.',
    ALGORITHM=INSTANT;

ALTER TABLE activity_events
    COMMENT='Preserves a chronological, searchable record of activity visible at the boundaries between users, agents, models, tools, services, and external systems. One row represents one observed event, such as a request arriving, a model call starting, a tool returning a result, a response being produced, or an error occurring. Treat rows as append-oriented historical evidence; corrections should normally be recorded as later events rather than rewriting prior observations. Use event_seq for exact local insertion order and occurred_at_ms for source-event chronology. Sensitivity: May contain private user content, tool arguments, model-visible data, errors, and operational identifiers.',
    MODIFY COLUMN event_seq        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Monotonically increasing local sequence used to order ledger insertions exactly.',
    MODIFY COLUMN event_id         VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                     DEFAULT (LOWER(REPLACE(UUID(), '-', ''))) COMMENT 'Stable public identifier used to refer to this event from other records and interfaces.',
    MODIFY COLUMN occurred_at_ms   BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000) COMMENT 'When the represented event occurred according to its source, expressed as Unix epoch milliseconds. Units: milliseconds. Format: Unix epoch milliseconds.',
    MODIFY COLUMN recorded_at_ms   BIGINT NOT NULL DEFAULT (UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000) COMMENT 'When this ledger received and stored the event, expressed as Unix epoch milliseconds. Units: milliseconds. Format: Unix epoch milliseconds.',
    MODIFY COLUMN occurred_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                     DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'Human-readable UTC timestamp corresponding to the event occurrence time recorded for this row. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN event_type       VARCHAR(255) NOT NULL COMMENT 'Extensible event name identifying what happened, such as a request, model call, tool call, response, lifecycle transition, or error.',
    MODIFY COLUMN event_phase      ENUM('point', 'start', 'end', 'error') NOT NULL DEFAULT 'point' COMMENT 'Whether this record is a standalone point event or the start, successful end, or error end of an operation. point: Standalone event rather than an operation boundary. start: Operation began. end: Operation completed without a recorded error. error: Operation terminated with an error.',
    MODIFY COLUMN status           VARCHAR(64) COMMENT 'Optional source-specific state or outcome associated with the event.',
    MODIFY COLUMN actor_type       ENUM('user', 'agent', 'model', 'tool', 'system', 'service', 'external') NOT NULL COMMENT 'Broad category of the participant or system component that performed the recorded action. user: Human user. agent: Agent orchestration layer. model: Language or other AI model. tool: Agent-callable tool or MCP operation. system: Runtime or operating-system component. service: Long-running application service. external: System outside the agent runtime.',
    MODIFY COLUMN actor_name       VARCHAR(255) COMMENT 'More specific human-readable or machine-readable identity of the actor when known.',
    MODIFY COLUMN source           VARCHAR(255) NOT NULL COMMENT 'System, plugin, service, or integration that supplied the event to the ledger.',
    MODIFY COLUMN channel          VARCHAR(255) COMMENT 'Communication channel through which the event entered or left the agent system, when applicable.',
    MODIFY COLUMN session_id       VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier grouping events belonging to the same agent runtime session.',
    MODIFY COLUMN turn_id          VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier grouping all observable events belonging to one user-request and assistant-response turn.',
    MODIFY COLUMN trace_id         VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier grouping a distributed chain of related operations across components.',
    MODIFY COLUMN operation_id     VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier pairing the start and terminal events for one measurable operation.',
    MODIFY COLUMN span_id          VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier of this event''s tracing span when span-level tracing is available.',
    MODIFY COLUMN parent_span_id   VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier of the tracing span that directly contains this span.',
    MODIFY COLUMN parent_event_id  VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Stable event_id of the earlier ledger event that directly caused or contains this event when known.',
    MODIFY COLUMN name             VARCHAR(255) COMMENT 'Short human-readable operation, event, model, tool, or component name.',
    MODIFY COLUMN content_text     LONGTEXT COMMENT 'Complete human-readable content visible at this event boundary, such as a user request, transcript, model output, or tool text.',
    MODIFY COLUMN payload_json     LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '{}' COMMENT 'Structured event-specific details, including observable arguments, results, identifiers, usage, or provider metadata not represented by dedicated columns. Format: JSON object encoded as text.',
    MODIFY COLUMN primary_file_id  BIGINT UNSIGNED COMMENT 'File record most directly associated with this event, such as its original recording or generated artifact.',
    MODIFY COLUMN subject_type     VARCHAR(255) COMMENT 'Type of domain record this event concerns, used together with subject_id.',
    MODIFY COLUMN subject_id       VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier of the domain record named by subject_type.',
    MODIFY COLUMN external_ref     TEXT COMMENT 'Identifier or reference assigned by an external system when no dedicated column exists.',
    MODIFY COLUMN error_text       LONGTEXT COMMENT 'Complete observable error message or terminal failure text associated with this event.',
    ALGORITHM=INSTANT;

ALTER TABLE activity_event_files
    COMMENT='Associates any observable activity event with all files that were supplied to it or produced by it. One row links one stored file to one activity event in a specific ordered role. Use activity_events.primary_file_id only for the one primary file; this relationship preserves every associated file. Sensitivity: Links private files to private interactions and observable agent operations.',
    MODIFY COLUMN event_id   VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Observable activity event to which the file belongs.',
    MODIFY COLUMN file_id    BIGINT UNSIGNED NOT NULL COMMENT 'Stored-file record associated with the activity event.',
    MODIFY COLUMN file_role  ENUM('attachment', 'input', 'output', 'other') NOT NULL DEFAULT 'attachment' COMMENT 'How the file participates in the activity event. attachment: File attached to a user request or other event. input: File consumed as an explicit operation input. output: File produced by an operation. other: File relationship not covered by the named roles.',
    MODIFY COLUMN ordinal    BIGINT NOT NULL DEFAULT 0 COMMENT 'Zero-based display and processing order among files associated with the event. Units: position.',
    ALGORITHM=INSTANT;

ALTER TABLE agent_turn_attempts
    COMMENT='Retains attempt-correlation records created by the previous runtime; the standalone Agent Slayer runtime does not write this table. One legacy row associates a user-facing request with one attempt made by the previous runtime. Treat this table as retained historical compatibility data, not the current request execution path. Current model and tool boundaries are recorded directly in activity_events. Sensitivity: Contains request hashes and internal run, session, and operation identifiers.',
    MODIFY COLUMN attempt_id             VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Stable identifier for this processing attempt.',
    MODIFY COLUMN source_event_id        VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Ledger event containing the original user-facing request that this attempt processes.',
    MODIFY COLUMN subject_type           VARCHAR(255) NOT NULL COMMENT 'Type of user-facing request record being processed, such as a voice request.',
    MODIFY COLUMN subject_id             VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Identifier of the user-facing request record named by subject_type.',
    MODIFY COLUMN attempt_number         BIGINT NOT NULL COMMENT 'One-based retry number within the same subject_type and subject_id.',
    MODIFY COLUMN session_id             VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'the previous runtime session in which this attempt was submitted, when known.',
    MODIFY COLUMN agent_operation_id     VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Unique voice-service operation identifier used to correlate this attempt with ledger events.',
    MODIFY COLUMN openclaw_run_id        VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'the previous runtime run identifier confirmed for this attempt after correlation.',
    MODIFY COLUMN request_content_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'SHA-256 hash of the exact submitted request text used for deterministic prompt correlation. Format: 64-character lowercase hexadecimal SHA-256 digest.',
    MODIFY COLUMN correlation_method     ENUM('prompt_sha256', 'gateway_result') COMMENT 'Evidence used to associate the attempt with openclaw_run_id. prompt_sha256: Matched by the SHA-256 hash of the exact submitted prompt. gateway_result: Confirmed by the run identifier returned by the Gateway.',
    MODIFY COLUMN status                 ENUM('processing', 'complete', 'error', 'interrupted') NOT NULL DEFAULT 'processing' COMMENT 'Current processing outcome of this attempt. processing: Attempt is still active. complete: Attempt produced its terminal response successfully. error: Attempt terminated with an error. interrupted: Processing stopped before a normal terminal result.',
    MODIFY COLUMN started_at_ms          BIGINT NOT NULL COMMENT 'When processing began, in Unix epoch milliseconds. Units: milliseconds. Format: Unix epoch milliseconds.',
    MODIFY COLUMN correlated_at_ms       BIGINT COMMENT 'When the the previous runtime run was associated with this attempt, in Unix epoch milliseconds. Units: milliseconds. Format: Unix epoch milliseconds.',
    MODIFY COLUMN completed_at_ms        BIGINT COMMENT 'When processing reached a terminal state, in Unix epoch milliseconds. Units: milliseconds. Format: Unix epoch milliseconds.',
    MODIFY COLUMN created_at_utc         VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                           DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the attempt record was inserted. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc         VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the latest recorded change to the attempt. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE contacts
    COMMENT='Provides one address book for people, organizations, and services that other agent records need to identify or relate to. One row represents one person, organization, or service known to the user. At most one active contact may have is_self set to 1. Use contact_methods for reachable addresses rather than placing them in notes. birth_date is the authoritative birthday fact; calendar birthday entries are derived from it. Sensitivity: Contains personal identity, birth dates, relationship, status, and free-text notes.',
    MODIFY COLUMN contact_id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this person, organization, or service.',
    MODIFY COLUMN contact_kind       ENUM('person', 'organization', 'service') NOT NULL DEFAULT 'person' COMMENT 'Whether this contact represents a person, organization, or service identity. person: Individual human. organization: Company, group, agency, or other organization. service: Service or system represented as a contactable identity.',
    MODIFY COLUMN display_name       VARCHAR(500) NOT NULL COMMENT 'Preferred human-readable name used to show and refer to the contact.',
    MODIFY COLUMN given_name         VARCHAR(255) COMMENT 'Person''s given or first name when the contact is a person.',
    MODIFY COLUMN family_name        VARCHAR(255) COMMENT 'Person''s family or last name when the contact is a person.',
    MODIFY COLUMN organization_name  VARCHAR(500) COMMENT 'Organization name associated with this contact when applicable.',
    MODIFY COLUMN is_self            TINYINT NOT NULL DEFAULT 0 COMMENT '1 only for the active contact record representing the user; otherwise 0. Format: MariaDB boolean: 0=false, 1=true.',
    MODIFY COLUMN status             ENUM('active', 'inactive', 'blocked', 'deceased') NOT NULL DEFAULT 'active' COMMENT 'Current address-book status of the contact. active: Current usable contact. inactive: Retained contact not currently active. blocked: Contact from whom interaction is blocked or should be avoided. deceased: Person is known to be deceased.',
    MODIFY COLUMN notes              TEXT COMMENT 'Private free-text context about the contact that does not belong in a structured relationship or method.',
    MODIFY COLUMN source             VARCHAR(255) COMMENT 'System or process from which this contact was imported or created.',
    MODIFY COLUMN external_id        VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier assigned to this contact by the source system.',
    MODIFY COLUMN created_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                       DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the contact record was inserted. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the latest recorded change to the contact. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN birth_date         VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Contact''s birth date, with an explicitly optional year, used to derive birthday calendar entries and age when possible. Format: YYYY-MM-DD when the year is known; --MM-DD when it is unknown. Do not invent a birth year; use --MM-DD when only month and day are known. Age is derived only when the stored value includes a year. Generated birthday labels are projections and must not be written back as permanent age text. Sensitivity: A birth date tied to an identified person is sensitive personal information.',
    ALGORITHM=INSTANT;

ALTER TABLE contact_methods
    COMMENT='Stores the email addresses, phone numbers, postal addresses, handles, URLs, and other reachable identities belonging to contacts. One row represents one original contact value of one kind for one contact, plus matching and delivery metadata. value preserves the original representation; normalized_value exists for matching and lookup. Sensitivity: Contains personal contact information and delivery addresses.',
    MODIFY COLUMN contact_method_id  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this contact method.',
    MODIFY COLUMN contact_id         BIGINT UNSIGNED NOT NULL COMMENT 'Contact that owns this address or reachable identity.',
    MODIFY COLUMN method_kind        ENUM('email', 'phone', 'postal_address', 'handle', 'url', 'other') NOT NULL COMMENT 'Kind of address or identity stored in value. email: Email address. phone: Telephone number. postal_address: Physical mailing or street address. handle: Username or service-specific handle. url: Web address. other: Contact identity not covered by the named kinds.',
    MODIFY COLUMN label              VARCHAR(255) COMMENT 'Human-facing qualifier such as home, work, mobile, or billing.',
    MODIFY COLUMN value              TEXT NOT NULL COMMENT 'Original address, number, handle, URL, or other contact value as supplied.',
    MODIFY COLUMN normalized_value   VARCHAR(512) COMMENT 'Canonicalized representation used for reliable lookup and matching while value preserves the original.',
    MODIFY COLUMN is_primary         TINYINT NOT NULL DEFAULT 0 COMMENT '1 when this is the preferred contact method of its kind for the contact; otherwise 0. Format: MariaDB boolean: 0=false, 1=true.',
    MODIFY COLUMN can_receive        TINYINT NOT NULL DEFAULT 1 COMMENT '1 when the agent may use this method as a delivery destination; otherwise 0. Format: MariaDB boolean: 0=false, 1=true.',
    MODIFY COLUMN created_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                       DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this contact method was inserted. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE tags
    COMMENT='Defines reusable human labels that can categorize many kinds of agent records. One row defines one tag with a stable machine slug and human-facing label. Use slug for stable matching and label for display. Inactive tags remain defined but should not normally be offered for new assignments. Sensitivity: Tag names may reveal private organizational categories.',
    MODIFY COLUMN tag_id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this tag.',
    MODIFY COLUMN slug            VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Unique stable machine identifier used for matching and references.',
    MODIFY COLUMN label           VARCHAR(255) NOT NULL COMMENT 'Human-readable text displayed for the tag.',
    MODIFY COLUMN is_active       TINYINT NOT NULL DEFAULT 1 COMMENT '1 when the tag is available for normal use; otherwise 0. Format: MariaDB boolean: 0=false, 1=true.',
    MODIFY COLUMN created_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                    DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the tag was defined. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE contacts_tags_join
    COMMENT='Stores the tag assignments used by Contacts, retaining the legacy record type and record ID columns. One row assigns one tag to one typed record; Contacts uses record_type contact. record_type and record_id form a polymorphic reference that MariaDB cannot validate with a foreign key. The table rename preserves existing assignments of every record type; contact operations select record_type contact. Sensitivity: Tag assignments may reveal private categorization of people, communications, work, or content.',
    MODIFY COLUMN tag_id          BIGINT UNSIGNED NOT NULL COMMENT 'Tag assigned to the record.',
    MODIFY COLUMN record_type     VARCHAR(128) NOT NULL COMMENT 'Type of record receiving the tag.',
    MODIFY COLUMN record_id       VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Text representation of the identifier for the record named by record_type.',
    MODIFY COLUMN created_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                    DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the tag was assigned. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE content_groups
    COMMENT='Defines the named groups that organize the user''s content catalog. One row represents one content group. Every content item belongs to exactly one content group. sort_position controls group presentation order without changing stable group identifiers. Sensitivity: Group names may reveal private content plans and interests.',
    MODIFY COLUMN content_group_id  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this content group.',
    MODIFY COLUMN name              VARCHAR(200) NOT NULL COMMENT 'Complete human-facing name of the content group.',
    MODIFY COLUMN sort_position     BIGINT NOT NULL DEFAULT 0 COMMENT 'Mutable presentation order used to place the group and all of its content in the catalog.',
    MODIFY COLUMN archived_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time when this group was removed from active content organization, or null while active. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN created_at_utc    VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                      DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC time when this content group was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc    VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time of the most recent content-group change, when one has occurred. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE journal_groups
    COMMENT='Defines broad named groups that organize the user''s personal trackers. One row represents one organizational group such as Health, Home, or General. Groups organize trackers but do not identify individual observations. Group names are unique without regard to letter case. Sensitivity: Group names may reveal private areas of the user''s life and health.',
    MODIFY COLUMN journal_group_id     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one personal-journal group.',
    MODIFY COLUMN name             VARCHAR(200) NOT NULL COMMENT 'Complete human-facing name of the group. Unique without regard to letter case. Sensitivity: May identify a private area of activity or health.',
    MODIFY COLUMN archived_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp when this group was archived, or null while it is active. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN created_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                     DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this group was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the most recent change to this group, when changed. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE interaction_guides
    COMMENT='Stores named, versioned containers for durable user-owned structured interactions. One row represents one named interaction guide whose complete interaction content is defined by its numbered steps. Numbered steps are loaded only when the user explicitly asks to use, inspect, or change that exact guide. A guide describes an interaction but does not own a schedule or recurrence. A repeating to-do may reference a guide through todo_routines.interaction_guide_id. Sensitivity: Contains private preferences, questions, and instructions for the user''s personal interactions with the agent.',
    MODIFY COLUMN interaction_guide_id  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one interaction guide.',
    MODIFY COLUMN name                  VARCHAR(200) NOT NULL COMMENT 'User-facing unique name used to select the guide without loading its text. Names are unique without regard to letter case.',
    MODIFY COLUMN status                ENUM('active', 'archived') NOT NULL DEFAULT 'active' COMMENT 'Lifecycle state controlling whether the guide is available for new guided interactions. active: The guide is available to inspect, edit, start, and link from a repeating to-do. archived: The guide is retained as history but unavailable for new links or starts.',
    MODIFY COLUMN version               BIGINT NOT NULL DEFAULT 1 COMMENT 'Monotonically increasing optimistic-concurrency version for agent and UI edits. Units: revision number. An update or archive must match the current version and increments it on success.',
    MODIFY COLUMN created_at_utc        VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                          DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the interaction guide was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc        VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the most recent successful guide update or archival, when one has occurred. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE todo_groups
    COMMENT='Defines the named groups that organize the user''s one authoritative personal To-Do List. One row represents one named task group, such as Inbox or Watches. Groups are named containers, not tasks and not a second hierarchy. Group names are unique without regard to letter case. When uses_sequence is 1, a newly inserted task with no sequence receives max(sequence) + 1 within this group; when it is 0, sequence remains optional. Sensitivity: Group names may reveal the user''s private projects and areas of responsibility.',
    MODIFY COLUMN todo_group_id     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable internal identifier for one personal to-do group.',
    MODIFY COLUMN name              VARCHAR(255) NOT NULL COMMENT 'Complete human-facing name of the group; the schema intentionally has no separate description. Unique without regard to letter case. Sensitivity: May identify a private project or area of responsibility.',
    MODIFY COLUMN archived_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when the group was archived; null while the group is active. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN created_at_utc    VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                      DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC instant when the group record was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc    VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant of the group record’s most recent material update; null until first updated. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN sort_position     BIGINT NOT NULL DEFAULT 0 COMMENT 'Mutable presentation order used to place this group and all of its tasks in the to-do list. Lower values appear first; moving a group does not change task membership or task order within the group.',
    MODIFY COLUMN uses_sequence     TINYINT NOT NULL DEFAULT 0 COMMENT 'Whether this group automatically assigns the next unique positive sequence number to tasks added without one. 0: Sequence numbers are optional and are not assigned automatically. 1: Unnumbered tasks receive the next number after the group''s current maximum. Disabling automatic sequencing preserves numbers already assigned.',
    ALGORITHM=INSTANT;

ALTER TABLE trackers
    COMMENT='Defines the reusable subjects under which the user records personal observations over time. One row represents one globally named tracked subject, such as Weight, Bowel movement, Mood, or Medication. Tracker names are globally unique without regard to letter case so a natural-language journal request has one unambiguous target. Every tracker has one canonical unit shared by its complete numeric series. The migration marker set me must be replaced before another entry is recorded. A canonical unit cannot be changed after numeric entries exist, except when replacing the set me migration marker. Sensitivity: Tracker names may reveal private health conditions, habits, medications, or other personal interests.',
    MODIFY COLUMN tracker_id       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one personal tracker.',
    MODIFY COLUMN journal_group_id     BIGINT UNSIGNED NOT NULL COMMENT 'Organizational group containing this tracker.',
    MODIFY COLUMN name             VARCHAR(200) NOT NULL COMMENT 'Complete human-facing name of the tracked subject. Unique globally without regard to letter case. Sensitivity: May name a private health condition, habit, medication, or activity.',
    MODIFY COLUMN unit             VARCHAR(100) NOT NULL COMMENT 'Canonical unit shared by every numeric entry in this tracker''s trend series. Required for every tracker; event-style trackers use an explicit count such as occurrence or dose. The set me value is a migration review marker, not a real measurement unit. After numeric entries exist, changing this unit would reinterpret history and is rejected unless the old value is set me.',
    MODIFY COLUMN archived_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp when tracking was archived, or null while the tracker is active. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN created_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                     DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this tracker was first defined. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the most recent change to this tracker, when changed. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE calendar_events
    COMMENT='Stores every commitment and scheduled event in the user''s one authoritative agent calendar. One row represents one scheduled event or one materialized occurrence of a repeating event. starts_at_utc and ends_at_utc are UTC instants; time_zone preserves the intended display zone. There is exactly one logical calendar; imported identifiers prevent duplicate events but never partition events into separate calendars. Materialized repeating occurrences are ordinary event rows and may be edited independently. planning_prompt_text is optional and records the exact proactive planning question associated with the scheduled time. Sensitivity: Contains the user''s private schedule, locations, participants, and imported calendar identifiers.',
    MODIFY COLUMN calendar_event_id   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this calendar event.',
    MODIFY COLUMN ical_uid            VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Persistent iCalendar UID used to identify an imported event or recurrence family and prevent duplicate imports. Format: RFC 5545 UID text. This identifies imported calendar data; it does not identify a separate calendar.',
    MODIFY COLUMN ical_recurrence_id  VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Original iCalendar recurrence-instance identifier distinguishing this materialized occurrence within the shared UID. Format: RFC 5545 RECURRENCE-ID text. Together with ical_uid, this value prevents duplicate imports of the same recurring occurrence.',
    MODIFY COLUMN title               TEXT NOT NULL COMMENT 'Human-readable event name shown on the calendar.',
    MODIFY COLUMN description         LONGTEXT COMMENT 'Complete available description or notes for the event.',
    MODIFY COLUMN location_text       TEXT COMMENT 'Human-readable physical, virtual, or meeting location.',
    MODIFY COLUMN starts_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'UTC instant when the event starts. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN ends_at_utc         VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when the event ends, when an end is known. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN time_zone           VARCHAR(255) COMMENT 'IANA or provider time-zone name used to display the event in its intended local time.',
    MODIFY COLUMN is_all_day          TINYINT NOT NULL DEFAULT 0 COMMENT '1 when the event represents a calendar day rather than a precise time; otherwise 0. Format: MariaDB boolean: 0=false, 1=true.',
    MODIFY COLUMN status              ENUM('tentative', 'confirmed', 'cancelled') NOT NULL DEFAULT 'confirmed' COMMENT 'Current scheduling state of the event. Format: RFC 5545 VEVENT status. tentative: Event is proposed but not firmly confirmed. confirmed: Event is scheduled to occur. cancelled: Event will not occur. Calendar events happen; completion is represented only by the passage of time, not a stored event status.',
    MODIFY COLUMN recurrence_rule     TEXT COMMENT 'iCalendar RRULE describing how the event repeats.',
    MODIFY COLUMN source_event_id     VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Ledger event that caused this calendar record to be created when known.',
    MODIFY COLUMN created_at_utc      VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                        DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this local calendar record was inserted. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc      VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the latest recorded change to this local calendar record. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN planning_prompt_text TEXT COMMENT 'Optional question the agent should proactively ask to help the user decide how this scheduled time will be used. Format: Plain text question. Null means no proactive planning question is attached to this event.',
    ALGORITHM=INSTANT;

ALTER TABLE calendar_event_exclusions
    COMMENT='Records individual recurrence instances omitted from a repeating calendar event. One row excludes one generated occurrence from one recurring calendar event. A recurring event may have any number of excluded occurrences; never collapse them into one delimited or JSON field. Values are normalized UTC instants used when expanding the parent event''s recurrence rule. Sensitivity: Reveals changes and omissions in the user''s private schedule.',
    MODIFY COLUMN calendar_event_id       BIGINT UNSIGNED NOT NULL COMMENT 'Recurring calendar event whose generated occurrence is omitted. The referenced event supplies the recurrence rule.',
    MODIFY COLUMN excluded_starts_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'UTC start instant of the recurrence instance that must not be generated or displayed. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE calendar_event_contacts
    COMMENT='Associates contacts with calendar events while preserving each contact''s participant role and response. One row states that one contact participates in one calendar event in one specific role. The same contact may appear more than once on an event only when the participant role differs. Sensitivity: May reveal a person''s schedule, attendance, and relationship to an event.',
    MODIFY COLUMN calendar_event_id  BIGINT UNSIGNED NOT NULL COMMENT 'Calendar event in which the contact participates.',
    MODIFY COLUMN contact_id         BIGINT UNSIGNED NOT NULL COMMENT 'Contact participating in the calendar event.',
    MODIFY COLUMN participant_role   ENUM('organizer', 'attendee', 'customer', 'other') NOT NULL DEFAULT 'attendee' COMMENT 'Role the contact has in the event. organizer: Contact organizes or owns the event. attendee: Contact is invited or attending. customer: Contact participates as the customer associated with the event. other: A meaningful participant role not covered by the named values.',
    MODIFY COLUMN response_status    VARCHAR(64) COMMENT 'Provider or user response such as accepted, declined, tentative, or needs action when known.',
    ALGORITHM=INSTANT;

ALTER TABLE interaction_guide_steps
    COMMENT='Stores each reusable exchange''s literal opening, authoritative structured contract, current answers, and resumable progress. One row is one complete numbered interaction step and its mutable current-run state. The parent interaction_guides.version is the only definition concurrency version and increments when any exchange definition changes. The contract''s structured inputs, operations, recovery reads, and completion rule are authoritative; explanatory instructions cannot introduce undeclared behavior. A run remains on its current exchange until the contract completion rule is satisfied, then advances to the next higher enabled number. Completing a run preserves its progress in activity_events, then immediately resets answers_json and progress_state for the next run. Generic database reads and writes must not expose or mutate these private rows; use the owning interaction-guide tools. Sensitivity: Contains private scripted openings, reusable execution contracts, and the user''s current answers.',
    MODIFY COLUMN interaction_guide_step_id  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one numbered interaction-guide step.',
    MODIFY COLUMN interaction_guide_id       BIGINT UNSIGNED NOT NULL COMMENT 'Identifier of the parent interaction guide that owns this step and its definition version.',
    MODIFY COLUMN step_number                BIGINT NOT NULL COMMENT 'Positive user-facing number ordering this step within its guide. Units: ordinal number. Format: positive integer. Numbers may contain gaps; completion advances to the next higher enabled number rather than assuming current plus one.',
    MODIFY COLUMN opening_text               TEXT NOT NULL COMMENT 'Fixed opening text that begins this step every time it becomes current. Present this text literally rather than asking the model to paraphrase it.',
    MODIFY COLUMN contract_json              LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL
                               DEFAULT '{"version":1,"instructions":null,"inputs":[],"operations":[],"recoveryReads":[],"completion":{"mode":"response_valid"}}' COMMENT 'Versioned JSON contract containing optional explanatory instructions plus authoritative typed inputs, exact destination operations and argument bindings, bounded recovery reads, and the completion rule. Format: JSON object, contract version 1, at most 200000 characters. Free-text instructions may explain structured fields but cannot introduce undeclared inputs, tools, destinations, recovery actions, or completion requirements. Every destination mutation names its exact application tool and argument template in operations. The completion mode is contract data, not a separate exchange column. Sensitivity: May contain private workflow instructions and destination identifiers.',
    MODIFY COLUMN answers_json               LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '{}' COMMENT 'JSON object containing answers the user has actually supplied for this step in the current run, keyed by concise stable answer names. Format: JSON object, at most 100000 characters. Merge partial answers without discarding answers already collected in the active run. A completed run clears this object only after that run''s progress has been retained in activity_events. Answers do not replace business validation or successful receipts from the tools that own destination data. Sensitivity: Contains private user answers that may span any domain covered by the structured interaction.',
    MODIFY COLUMN enabled                    TINYINT NOT NULL DEFAULT 1 COMMENT 'Whether new and active runs include this step when selecting the current and next higher numbered step. 0: The definition is retained but skipped by runs. 1: The step participates in runs.',
    MODIFY COLUMN created_at_utc             VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                               DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this numbered interaction-guide step was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc             VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the most recent definition or current-answer update to this step, when one has occurred. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN progress_state             ENUM('pending', 'active', 'completed') NOT NULL DEFAULT 'pending' COMMENT 'Current-run progress for this step, used to resume an interrupted structured interaction at exactly one active step. pending: The current run has not yet completed this step. active: This is the current step to present or continue. completed: The current run completed this step and advanced beyond it. The interaction-guide service owns transitions; definition tools do not write this field directly. Run completion or explicit cancellation resets current progress only after immutable history is retained in activity_events.',
    ALGORITHM=INSTANT;

ALTER TABLE todo_routines
    COMMENT='Stores authoritative reusable definitions for standing calendar routines and completion-driven recurring personal tasks. One row represents one reusable routine definition, including its publication behavior, destination group, default occurrence content, schedule anchor, and recurrence rule. A calendar routine is a definition, not a hidden personal task; publishing creates dated tasks linked by todo_routine_id. An on_completion routine generates its next actual task when the current linked occurrence is completed or ignored. Editing a linked task occurrence does not rewrite the parent routine definition. RRULE determines recurrence from first_scheduled_at_utc in time_zone. Default status, contact, duration, guide, and planning prompt are copied into newly generated occurrences. Sensitivity: Contains the user''s private recurring responsibilities and schedules.',
    MODIFY COLUMN todo_routine_id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable internal identifier for one reusable to-do routine definition.',
    MODIFY COLUMN todo_group_id           BIGINT UNSIGNED NOT NULL COMMENT 'Required destination group for task occurrences generated from this routine.',
    MODIFY COLUMN publication_mode        ENUM('on_completion', 'calendar') NOT NULL DEFAULT 'on_completion' COMMENT 'Controls whether dated occurrences are published into calendar ranges or generated after completion of the prior occurrence.',
    MODIFY COLUMN text                    TEXT NOT NULL COMMENT 'Complete wording copied into every generated task occurrence; there is no title-description split. Sensitivity: May contain private recurring plans and instructions.',
    MODIFY COLUMN default_status          ENUM('unplanned', 'todo', 'ai_suggested') NOT NULL DEFAULT 'todo' COMMENT 'Initial lifecycle status assigned to each new task occurrence.',
    MODIFY COLUMN first_scheduled_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'UTC instant anchoring the RRULE and the first scheduled task occurrence. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN first_due_at_utc        VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional first deadline; its offset from first_scheduled_at_utc is preserved for generated occurrences. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN time_zone               VARCHAR(255) NOT NULL COMMENT 'IANA time-zone name used to preserve local wall-clock recurrence across daylight-saving changes. Format: IANA time-zone name.',
    MODIFY COLUMN recurrence_rule         TEXT NOT NULL COMMENT 'RFC 5545 RRULE that defines daily, day-of-week, monthly, quarterly, or other recurrence. Format: RFC 5545 RRULE without a required RRULE: prefix.',
    MODIFY COLUMN related_contact_id      BIGINT UNSIGNED COMMENT 'Optional contact copied to each newly generated task occurrence.',
    MODIFY COLUMN duration_minutes        BIGINT COMMENT 'Positive planned duration copied to each task occurrence. Format: Positive whole minutes.',
    MODIFY COLUMN disabled_at_utc         VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when this routine stopped generating new occurrences; null while enabled. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN source_event_id         VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Activity event that created this routine definition.',
    MODIFY COLUMN created_at_utc          VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                            DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC instant when this routine definition was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc          VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant of this routine definition’s most recent material update; null until first updated. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN interaction_guide_id   BIGINT UNSIGNED COMMENT 'Optional interaction guide offered when the user starts an occurrence of this recurring to-do. This reference does not schedule or repeat the guide; the containing to-do routine owns recurrence.',
    MODIFY COLUMN planning_prompt_text   TEXT COMMENT 'Optional proactive planning question copied into each task occurrence generated from this routine. Format: Plain text question. Null means generated occurrences have no routine-supplied planning question.',
    ALGORITHM=INSTANT;

ALTER TABLE todo_personal
    COMMENT='Stores actual actionable and historical occurrences in the user’s authoritative personal To-Do List. One row represents one actual personal task occurrence; todo_routine_id optionally links it to the reusable definition that produced it. Every task belongs to exactly one todo group. sequence is an optional stable identifier unique within a group; sort_position is mutable presentation order. scheduled_at_utc places work on the calendar, due_at_utc is its deadline, and completed_at_utc records actual completion. The single text field contains the concrete plan for this occurrence and may differ from its parent routine text. Editing an occurrence does not rewrite its linked routine definition. unplanned is an active status for an item that still needs a concrete plan. planning_prompt_text is nullable and independent of status. Sensitivity: Contains the user''s private tasks, plans, relationships, schedules, and source references.',
    MODIFY COLUMN personal_task_id     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable internal identifier for one personal task.',
    MODIFY COLUMN todo_group_id        BIGINT UNSIGNED NOT NULL COMMENT 'Required group that contains and orders this personal task.',
    MODIFY COLUMN todo_routine_id      BIGINT UNSIGNED COMMENT 'Optional parent routine definition that generated this actual task occurrence.',
    MODIFY COLUMN sequence             BIGINT COMMENT 'Stable positive number that identifies this task within its group when that group uses numbered work. Units: sequence number. Unique within todo_group_id when present; unlike sort_position, it does not change when the list is reordered.',
    MODIFY COLUMN related_contact_id   BIGINT UNSIGNED COMMENT 'Optional contact that this task concerns; it does not assign ownership of the task.',
    MODIFY COLUMN text                 TEXT NOT NULL COMMENT 'Complete wording of the task, serving as both its short label and any longer explanation. Sensitivity: May contain private plans, names, and instructions.',
    MODIFY COLUMN status               ENUM('unplanned', 'todo', 'complete', 'ignore', 'archive', 'ai_suggested') NOT NULL DEFAULT 'todo' COMMENT 'Compact lifecycle state controlling whether and how the task appears in the user''s list. unplanned: The item is active but still needs a concrete plan. todo: the user intends to do this task. complete: The task was finished. ignore: The task was intentionally skipped without completion. archive: The task is retained as history but removed from ordinary views. ai_suggested: The agent proposed the task and the user has not yet accepted or dismissed it.',
    MODIFY COLUMN sort_position        BIGINT NOT NULL DEFAULT 0 COMMENT 'Mutable ordering value used to place tasks directly within a group; it conveys no importance or priority. Lower values appear first within the same group.',
    MODIFY COLUMN scheduled_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when the user intends to work on the task; this projects the task onto the calendar. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN due_at_utc           VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC deadline by which the task should be complete, distinct from its scheduled work time. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN completed_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when the task entered complete status; null for tasks not currently complete. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN source               VARCHAR(255) COMMENT 'Optional stable name of the system or workflow that supplied this task.',
    MODIFY COLUMN external_id          VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional identifier assigned by source; together with source it prevents duplicate imports or publications. Unique with source when both values are present.',
    MODIFY COLUMN source_event_id      VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional observable activity event that created or imported this task.',
    MODIFY COLUMN created_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                         DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC instant when this task occurrence was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant of this task occurrence’s most recent material update; null until first updated. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN is_all_day           TINYINT NOT NULL DEFAULT 0 COMMENT '1 when the task is assigned to its scheduled calendar date without an exact clock time; otherwise 0. Format: MariaDB boolean: 0=false, 1=true.',
    MODIFY COLUMN duration_minutes     BIGINT COMMENT 'Optional positive planned duration for this task occurrence. Units: minutes. Format: Positive whole minutes.',
    MODIFY COLUMN planning_prompt_text TEXT COMMENT 'Optional question the agent should proactively ask to help turn this task into a concrete plan. Format: Plain text question. Null means the task has no stored planning question. The field may be present on any task status and does not itself change the status.',
    ALGORITHM=INSTANT;

ALTER TABLE reminders
    COMMENT='Stores when and how an alarm should be delivered and preserves observable delivery, retry, and error state. One row represents one standalone, calendar-linked, or personal-task-linked reminder and its delivery lifecycle. A reminder may link to a calendar event, a personal task, or neither. Delivery attempts must update attempt_count and the corresponding timing or error fields. Sensitivity: Contains private reminder text, linked commitments, delivery targets, payloads, and errors.',
    MODIFY COLUMN reminder_id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this reminder.',
    MODIFY COLUMN calendar_event_id    BIGINT UNSIGNED COMMENT 'Calendar event whose timing or commitment this reminder supports, when applicable.',
    MODIFY COLUMN personal_task_id     BIGINT UNSIGNED COMMENT 'Optional personal task whose reminder lifecycle this row serves. Deleting the task also deletes its subordinate reminder.',
    MODIFY COLUMN title                TEXT COMMENT 'Human-readable notification text or reminder name.',
    MODIFY COLUMN remind_at_utc        VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'UTC instant at or after which the reminder becomes due for delivery. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN delivery_method      ENUM('agent', 'webhook', 'notification', 'email', 'sms', 'other') NOT NULL DEFAULT 'agent' COMMENT 'Mechanism through which the reminder should be delivered. agent: Agent surfaces the reminder through its normal interaction channel. webhook: HTTP webhook receives the reminder. notification: Device or browser notification. email: Email delivery. sms: SMS delivery. other: Delivery mechanism not covered by the named values.',
    MODIFY COLUMN delivery_target      TEXT COMMENT 'Method-specific destination such as an address, number, endpoint, or device when needed.',
    MODIFY COLUMN status               ENUM('pending', 'processing', 'delivered', 'snoozed', 'cancelled', 'error') NOT NULL DEFAULT 'pending' COMMENT 'Current delivery lifecycle state of the reminder. pending: Waiting for remind_at_utc or delivery processing. processing: A delivery attempt is active. delivered: Delivery succeeded. snoozed: Delivery was postponed to a later time. cancelled: Reminder should not be delivered. error: Most recent delivery attempt failed and may need retry or correction.',
    MODIFY COLUMN attempt_count        BIGINT NOT NULL DEFAULT 0 COMMENT 'Number of delivery attempts already made.',
    MODIFY COLUMN last_attempt_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time of the most recent delivery attempt. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN delivered_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time successful delivery was recorded. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN error_text           LONGTEXT COMMENT 'Most recent observable delivery error when status is error.',
    MODIFY COLUMN created_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                         DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the reminder was inserted. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the latest recorded change to the reminder. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE journal_entries
    COMMENT='Stores the user''s authoritative time-stamped personal observations under reusable trackers. One row represents one complete personal observation with an optional numeric projection in its tracker''s canonical unit. content_text is the complete human-readable observation; number_value is an optional trend projection rather than a replacement for it. occurred_at_utc records when the observed event happened, while created_at_utc records when the row was saved. The parent tracker owns the single canonical unit for every number_value in its series; entries never duplicate a unit. For imported rows, the source and non-null external_id pair is a stable idempotency key and must never identify two different observations. Sensitivity: Contains private personal observations that may include health, nutrition, habits, symptoms, and daily activities.',
    MODIFY COLUMN journal_entry_id     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for one personal journal entry.',
    MODIFY COLUMN tracker_id       BIGINT UNSIGNED NOT NULL COMMENT 'Tracker under which this observation is recorded.',
    MODIFY COLUMN occurred_at_utc  VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                     DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC instant when the recorded observation or event occurred. Format: ISO 8601 UTC timestamp. This may differ from created_at_utc when the user records something retrospectively.',
    MODIFY COLUMN content_text     TEXT NOT NULL COMMENT 'Complete self-contained natural-language content of the observation. Preserve supporting context here instead of fragmenting it into a separate note field. When a numeric projection exists, this text still remains the complete readable entry. Sensitivity: May contain private health, nutrition, behavioral, or situational context.',
    MODIFY COLUMN number_value     DOUBLE COMMENT 'Optional numeric projection extracted from the complete journal content for calculation, comparison, and trends. Null is valid for observations without a useful numeric component. Interpret this value using the parent tracker''s canonical unit.',
    MODIFY COLUMN source_event_id  VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional activity event for the user request that caused this journal entry to be recorded.',
    MODIFY COLUMN created_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                     DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this journal row was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the most recent modification to this journal row, when modified. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN source           VARCHAR(200) NOT NULL DEFAULT 'agent-slayer' COMMENT 'Stable generic name of the application, export, or local path from which this journal entry originated. Use agent-slayer for ordinary native journal writes and a consistent source name for every page of one external import. Sensitivity: May identify a private external application or data export.',
    MODIFY COLUMN external_id      VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Optional stable record identifier assigned by source and used with source to make imports idempotent. Required by the generic import tool and null for ordinary native journal entries without an upstream identity. The pair of source and external_id is unique whenever external_id is present. Sensitivity: May expose an identifier from a private external data source.',
    ALGORITHM=INSTANT;

ALTER TABLE content_items
    COMMENT='Catalogs the user''s own content and reference material from other creators in one searchable structure. One row represents one work or source item, such as a video, book, article, podcast, image, document, course, or website. Every content item belongs to exactly one content group. sequence is an optional stable positive number unique within a content group. relationship_to_user distinguishes the user''s authored or planned work from reference material. transcript preserves source speech or text; personal_notes preserves the user''s reaction or intended use. Sensitivity: May contain private drafts, transcripts, reading history, personal notes, and source metadata.',
    MODIFY COLUMN content_id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this content item.',
    MODIFY COLUMN content_group_id      BIGINT UNSIGNED NOT NULL COMMENT 'Content group that owns and organizes this item.',
    MODIFY COLUMN sequence              BIGINT COMMENT 'Stable positive number identifying this content item within its group when numbered organization is used. Units: sequence number. Unique within content_group_id when present; unlike content_group.sort_position, it identifies an item rather than presentation placement.',
    MODIFY COLUMN content_type          ENUM('mobileUGC_tutorial', 'mobileUGC_ad', 'webUGC_tutorial', 'webUGC_ad', 'video_ad', 'podcast', 'image', 'unknown') NOT NULL DEFAULT 'mobileUGC_tutorial' COMMENT 'Action-content format and production surface for this item. mobileUGC_tutorial: Mobile-app user-generated-style tutorial. mobileUGC_ad: Mobile-app user-generated-style advertisement. webUGC_tutorial: Web-app user-generated-style tutorial. webUGC_ad: Web-app user-generated-style advertisement. video_ad: Video advertisement outside the mobile or web UGC-specific formats. podcast: Podcast or spoken-audio content. image: Still image or graphic content. unknown: Content whose production format has not been identified.',
    MODIFY COLUMN title                 TEXT NOT NULL COMMENT 'Human-readable title of the work or source item.',
    MODIFY COLUMN transcript            LONGTEXT COMMENT 'Source speech or text transcribed or extracted from the content itself.',
    MODIFY COLUMN description           LONGTEXT COMMENT 'Summary or description of what the content is about.',
    MODIFY COLUMN published_at_utc      VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                          DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC publication time reported for the content when known. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN content_host          ENUM('youtube', 'vimeo', 'spotify', 'mytlomdotcom', 'none') NOT NULL DEFAULT 'youtube' COMMENT 'Platform or service that hosts the published content. youtube: Hosted on YouTube. vimeo: Hosted on Vimeo. spotify: Hosted on Spotify. mytlomdotcom: Hosted on mytlom.com. none: The content has no external host.',
    MODIFY COLUMN content_status        ENUM('active', 'obsolete', 'unused', 'queued') NOT NULL DEFAULT 'active' COMMENT 'Current action-content lifecycle state. active: Content is current and available for use. obsolete: Content has been superseded and should not guide current work. unused: Content is retained but not currently used. queued: Content is awaiting production or publication.',
    MODIFY COLUMN content_url           TEXT COMMENT 'Canonical public or hosted URL for the content when one exists. Format: URL.',
    MODIFY COLUMN relationship_to_user  ENUM('mine', 'reference') NOT NULL DEFAULT 'mine' COMMENT 'Whether the item is the user''s authored or planned work or reference material from elsewhere. mine: the user''s authored, owned, planned, or produced content. reference: Material from another creator kept as a source or reference.',
    MODIFY COLUMN creator_contact_id    BIGINT UNSIGNED COMMENT 'Known person, organization, or service that created the content.',
    MODIFY COLUMN personal_notes        LONGTEXT COMMENT 'the user''s own reaction, interpretation, plan, or intended use for the content.',
    MODIFY COLUMN external_id           VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Identifier assigned to the item by its host or source system.',
    MODIFY COLUMN primary_file_id       BIGINT UNSIGNED COMMENT 'Main locally stored file representing this content item when one exists.',
    MODIFY COLUMN consumed_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time when the user finished or recorded consuming the reference material. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN source_event_id       VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Ledger event that caused this content item to be created when known.',
    MODIFY COLUMN created_at_utc        VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                          DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this catalog record was inserted. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc        VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the latest recorded change to this catalog record. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE video_scripts
    COMMENT='Stores reusable, copy-ready production scripts grounded in explicitly selected Agent interactions for external generators and the built-in Agent-interface renderer. One row is one versioned portable video-script draft with a structured production plan and deterministic human-readable export. A script is the authoritative content-production plan; MP4 execution state belongs to linked video_jobs rows. Creation is idempotent for the exact Agent Slayer request event recorded in created_by_event_id. Source interactions are authoritative and are preserved separately in video_script_sources. Sensitivity: May contain private details selected from user interactions; secrets and unrelated private details must be excluded before persistence.',
    MODIFY COLUMN video_script_id      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for the portable AI-video script.',
    MODIFY COLUMN title                VARCHAR(200) NOT NULL COMMENT 'Concise human-facing title for finding and copying the production script.',
    MODIFY COLUMN status               ENUM('draft', 'archived') NOT NULL DEFAULT 'draft' COMMENT 'Current user-facing lifecycle state of the script. draft: Active script available for review and use with an external generator. archived: Retained script hidden from the default active view.',
    MODIFY COLUMN schema_version       BIGINT NOT NULL DEFAULT 1 COMMENT 'Version of the structured script_json production-plan contract.',
    MODIFY COLUMN script_json          LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Complete structured production plan, including generator prompt, scenes, grounding references, continuity notes, and negative constraints. Format: JSON object encoded as text.',
    MODIFY COLUMN script_text          LONGTEXT NOT NULL COMMENT 'Complete copy-ready Markdown production script deterministically compiled from script_json at creation time. Format: Markdown.',
    MODIFY COLUMN created_by_event_id  VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Exact request-received ledger event whose authorized tool execution created this script.',
    MODIFY COLUMN created_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                         DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC time when the script record was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time of the latest script lifecycle or content update. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN archived_at_utc      VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time when the script was archived; null while it remains a draft. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN version              BIGINT NOT NULL DEFAULT 1 COMMENT 'Monotonic optimistic-concurrency version for user-visible script changes. Units: revision.',
    ALGORITHM=INSTANT;

ALTER TABLE video_script_sources
    COMMENT='Preserves the ordered many-to-many grounding between a portable AI-video script and the completed Agent Slayer interactions explicitly selected for it. One row links one video script to one selected request event at one stable chronological source position. Every source must be an exact completed request event selected by the user. source_order is chronological within one script and must not be inferred from display order. Sensitivity: Links portable content drafts to private user requests and responses.',
    MODIFY COLUMN video_script_id  BIGINT UNSIGNED NOT NULL COMMENT 'Portable AI-video script grounded by this source association.',
    MODIFY COLUMN request_event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Exact immutable request-received ledger event selected as source evidence.',
    MODIFY COLUMN source_order     BIGINT NOT NULL COMMENT 'One-based chronological position of this interaction among the script''s selected sources. Units: position.',
    ALGORITHM=INSTANT;

ALTER TABLE video_jobs
    COMMENT='Tracks background execution attempts for script-driven video productions and any retained legacy render jobs. One row represents one attempt to render one video using one renderer, template, input package, and eventual output or error. A script-driven video job is subordinate execution state and never replaces its authoritative video_scripts record. At most one queued, preparing, or rendering job may exist for one linked script. Every meaningful state transition should also be observable in activity_events. Sensitivity: May contain private source interactions, render inputs, output paths, and errors.',
    MODIFY COLUMN video_job_id       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this rendering job.',
    MODIFY COLUMN request_event_id   VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Ledger request event whose accepted tool call initiated this render job, when known.',
    MODIFY COLUMN source_turn_id     VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Agent turn identifier for the complete source interaction when known.',
    MODIFY COLUMN content_id         BIGINT UNSIGNED COMMENT 'Content catalog item that this rendering job produces or updates when one exists.',
    MODIFY COLUMN renderer           ENUM('remotion', 'adobe_premiere', 'other') NOT NULL DEFAULT 'remotion' COMMENT 'Rendering implementation selected to execute the job. remotion: Render with the Remotion code-based video pipeline. adobe_premiere: Render through Adobe Premiere automation. other: Another explicitly identified renderer.',
    MODIFY COLUMN template           VARCHAR(255) NOT NULL COMMENT 'Stable template name or identifier defining the video''s composition.',
    MODIFY COLUMN status             ENUM('queued', 'preparing', 'rendering', 'complete', 'error', 'cancelled') NOT NULL DEFAULT 'queued' COMMENT 'Current execution state of the rendering job. queued: Waiting for execution. preparing: Inputs and environment are being prepared. rendering: Renderer is actively producing output. complete: Rendered output was produced successfully. error: Execution terminated with an error. cancelled: Execution was deliberately stopped.',
    MODIFY COLUMN input_json         LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '{}' COMMENT 'Bounded job contract and identifiers needed to resolve the authoritative script and ordered sources for this render attempt. Format: JSON object encoded as text.',
    MODIFY COLUMN output_file_id     BIGINT UNSIGNED COMMENT 'File metadata record for the completed rendered video when successful.',
    MODIFY COLUMN error_text         LONGTEXT COMMENT 'Complete observable rendering error when the job fails.',
    MODIFY COLUMN created_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                       DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when the rendering job was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN started_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp when rendering preparation or execution began. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN completed_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp when the job reached a terminal state. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc     VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC timestamp of the latest recorded state change. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN personal_task_id   BIGINT UNSIGNED COMMENT 'Optional durable personal task that requested and owns this subordinate render execution. Deleting the task preserves the render job and clears this reference.',
    MODIFY COLUMN video_script_id    BIGINT UNSIGNED COMMENT 'Durable production script whose scene plan this background render job executes, when this is a script-driven job.',
    ALGORITHM=INSTANT;

ALTER TABLE profile_facts
    COMMENT='Stores the current and archived durable facts and preferences that describe the user to the secretary. One row represents one version of one self-contained typed profile fact; multiple active rows may share a fact type. Only active rows of repository-selected relevant fact types are included automatically in first-call model context. A type is a broad repeatable category; the text identifies the person or item to which each row applies. Replacing a fact targets its exact profile_fact_id, archives that row, and inserts a new active version. Deleting a fact targets its exact profile_fact_id and archives it rather than erasing historical data. Sensitivity: Contains private user identity, location, address, preferences, and other durable personal information.',
    MODIFY COLUMN profile_fact_id      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable row identifier used by profile tools to replace or archive this exact fact.',
    MODIFY COLUMN fact_type            VARCHAR(200) NOT NULL COMMENT 'Broad repeatable category for this fact, shared by related rows when appropriate. Format: lowercase snake_case. Multiple active rows may have the same fact_type.',
    MODIFY COLUMN fact_text            TEXT NOT NULL COMMENT 'Self-contained natural-language statement identifying the fact''s person or item. The text must remain understandable without deriving a subject from fact_type. Sensitivity: May contain private personal information.',
    MODIFY COLUMN fact_status          ENUM('active', 'archived') NOT NULL DEFAULT 'active' COMMENT 'Whether the fact is current or retained only as archived history. active: Current fact eligible for first-call context when its type is relevant. archived: Historical fact omitted from ordinary model context.',
    MODIFY COLUMN source_event_id      VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'User request event that created this version of the fact.',
    MODIFY COLUMN archived_by_event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'User request event that archived this fact version, either by replacement or deletion.',
    MODIFY COLUMN created_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                         DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC time when this fact version was created. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN updated_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time when the fact was most recently changed. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN archived_at_utc      VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC time when the fact was archived; null while active. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE correspondence
    COMMENT='Preserves complete logical messages across email, SMS, MMS, iMessage, chat, voicemail, and future communication media. One row represents one inbound, outbound, draft, or internal message, independent of how many participants or files it has. Preserve the complete available message rather than replacing it with extracted facts or a summary. Use correspondence_participants and correspondence_files for people and attachments. Sensitivity: Contains highly private communications, message bodies, headers, account identifiers, and provider metadata.',
    MODIFY COLUMN correspondence_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'Stable local identifier for this message.',
    MODIFY COLUMN medium            ENUM('email', 'sms', 'mms', 'imessage', 'chat', 'voicemail', 'other') NOT NULL COMMENT 'Communication medium through which the message exists. email: Email message. sms: SMS text message. mms: Multimedia messaging service message. imessage: Apple iMessage communication. chat: Message from a chat or messaging platform. voicemail: Recorded or transcribed voicemail. other: Communication medium not covered by the named values.',
    MODIFY COLUMN direction         ENUM('inbound', 'outbound', 'draft', 'internal') NOT NULL COMMENT 'Whether the message arrived, was sent, remains a draft, or exists only as an internal record. inbound: Received from another participant. outbound: Sent to another participant. draft: Prepared but not sent. internal: Recorded for internal agent/user use rather than transmitted.',
    MODIFY COLUMN account_key       VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Mailbox, phone identity, or service account through which the message was handled.',
    MODIFY COLUMN thread_key        VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider or local conversation identifier grouping related messages.',
    MODIFY COLUMN external_id       VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Provider-assigned identifier for this message.',
    MODIFY COLUMN in_reply_to_id    BIGINT UNSIGNED COMMENT 'Earlier local correspondence record to which this message directly replies.',
    MODIFY COLUMN subject           TEXT COMMENT 'Complete message subject or title when the medium provides one.',
    MODIFY COLUMN body_text         LONGTEXT COMMENT 'Complete available plain-text body of the message or voicemail transcript.',
    MODIFY COLUMN body_html         LONGTEXT COMMENT 'Complete available HTML body when supplied by the communication provider.',
    MODIFY COLUMN status            VARCHAR(64) COMMENT 'Provider- or workflow-specific message state, such as unread, sent, failed, or archived.',
    MODIFY COLUMN sent_at_utc       VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when the message was sent, when known. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN received_at_utc   VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'UTC instant when the message was received, when known. Format: ISO 8601 UTC timestamp.',
    MODIFY COLUMN source_event_id   VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin COMMENT 'Ledger event that introduced or created this correspondence record when known.',
    MODIFY COLUMN created_at_utc    VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
                      DEFAULT (CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')) COMMENT 'UTC timestamp when this local message record was inserted. Format: ISO 8601 UTC timestamp.',
    ALGORITHM=INSTANT;

ALTER TABLE correspondence_files
    COMMENT='Associates externally stored files with correspondence and identifies how each file appears in the message. One row links one file to one message as an attachment, inline asset, recording, or other file role. The file bytes live in agent media storage; this table stores only the relationship. Sensitivity: Reveals which private files belong to private communications.',
    MODIFY COLUMN correspondence_id BIGINT UNSIGNED NOT NULL COMMENT 'Message to which the file belongs.',
    MODIFY COLUMN file_id            BIGINT UNSIGNED NOT NULL COMMENT 'Externally stored file associated with the message.',
    MODIFY COLUMN attachment_role    ENUM('attachment', 'inline', 'recording', 'other') NOT NULL DEFAULT 'attachment' COMMENT 'How the file appears or functions in the message. attachment: Ordinary attached file. inline: File displayed inside the message body. recording: Audio or video recording that constitutes message content. other: File role not covered by the named values.',
    ALGORITHM=INSTANT;

ALTER TABLE correspondence_participants
    COMMENT='Records senders and recipients for correspondence while retaining unmatched addresses that do not yet resolve to a contact. One row represents one participant address in one role on one message, optionally linked to a known contact and contact method. address_value preserves the address observed on the message even when no contact matches it. Sensitivity: Contains private communication participants, addresses, and display names.',
    MODIFY COLUMN correspondence_id  BIGINT UNSIGNED NOT NULL COMMENT 'Message on which this participant appears.',
    MODIFY COLUMN participant_role   ENUM('from', 'to', 'cc', 'bcc', 'reply_to', 'sender', 'recipient') NOT NULL COMMENT 'Sender or recipient role the observed address has on the message. from: Email-style From participant. to: Email-style primary recipient. cc: Email-style carbon-copy recipient. bcc: Email-style blind-carbon-copy recipient. reply_to: Email-style Reply-To address to use when responding instead of the From address. sender: Generic sender for media without email-style headers. recipient: Generic recipient for media without email-style headers.',
    MODIFY COLUMN contact_id         BIGINT UNSIGNED COMMENT 'Known contact matched to the observed participant, when a match exists.',
    MODIFY COLUMN contact_method_id  BIGINT UNSIGNED COMMENT 'Specific known email address, phone number, or other method matched to the observed participant.',
    MODIFY COLUMN address_value      VARCHAR(512) NOT NULL COMMENT 'Address or identity exactly observed on the message, retained even when no contact matches.',
    MODIFY COLUMN display_name       VARCHAR(500) COMMENT 'Participant display name supplied with the message when available.',
    ALGORITHM=INSTANT;

-- end migration 0035

-- migration 0034: rename-contact-tags-and-remove-record-links
-- writer downtime: required; contact readers and writers must switch to the
-- matching application code when record_tags is renamed.
-- locking: the rename and drop take metadata locks; tag rows are not rewritten.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped and rerun
-- this block after a partial commit. The rename checks for the old table and
-- never overwrites the destination. Restore record_links from the verified
-- backup to recover its intentionally discarded contents.

SET @contact_tags_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'record_tags' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE record_tags TO contacts_tags_join', 'DO 0');
PREPARE contact_tags_migration_statement FROM @contact_tags_migration_sql;
EXECUTE contact_tags_migration_statement;
DEALLOCATE PREPARE contact_tags_migration_statement;

DROP TABLE IF EXISTS record_links;

-- end migration 0034

-- migration 0033: remove-unused-notes
-- writer downtime: not required; no application feature reads or writes notes.
-- locking: DROP TABLE takes a metadata lock on notes only; no other table is rebuilt.
-- recovery: MariaDB DDL commits implicitly. Rerun this block if the table was
-- dropped before the version advanced. Restore notes from the verified backup
-- to recover its contents. This intentionally discards notes without copying rows.

DROP TABLE IF EXISTS notes;

-- end migration 0033

-- migration 0032: rename-personal-log-to-journal
-- writer downtime: required; deploy the matching Journal application after migration.
-- locking: table/column renames and constraint/index changes take metadata locks;
-- constraint validation can scan entries. No entries or activity receipts are rewritten.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped on failure and
-- rerun this resumable block. Renames check for the original object; constraints
-- and triggers are restored explicitly. Restore the verified backup to roll back.
-- postconditions: the runner checks names, relationships, indexes, and triggers
-- before recording version 32. Run npm run db:verify.

DROP TRIGGER IF EXISTS log_entries_require_tracker_unit_before_insert;
DROP TRIGGER IF EXISTS log_entries_require_tracker_unit_before_update;
DROP TRIGGER IF EXISTS journal_entries_require_tracker_unit_before_insert;
DROP TRIGGER IF EXISTS journal_entries_require_tracker_unit_before_update;
DROP TRIGGER IF EXISTS trackers_preserve_numeric_unit_before_update;
ALTER TABLE trackers DROP FOREIGN KEY IF EXISTS trackers_group;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'log_groups' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE log_groups TO journal_groups', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'log_entries' AND TABLE_TYPE = 'BASE TABLE'), 'RENAME TABLE log_entries TO journal_entries', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_groups' AND COLUMN_NAME = 'log_group_id'), 'ALTER TABLE journal_groups CHANGE COLUMN log_group_id journal_group_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trackers' AND COLUMN_NAME = 'log_group_id'), 'ALTER TABLE trackers CHANGE COLUMN log_group_id journal_group_id BIGINT UNSIGNED NOT NULL', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_entries' AND COLUMN_NAME = 'log_entry_id'), 'ALTER TABLE journal_entries CHANGE COLUMN log_entry_id journal_entry_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_groups' AND INDEX_NAME = 'log_groups_name'), 'ALTER TABLE journal_groups RENAME INDEX log_groups_name TO journal_groups_name', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_entries' AND INDEX_NAME = 'log_entries_source_external'), 'ALTER TABLE journal_entries RENAME INDEX log_entries_source_external TO journal_entries_source_external', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_entries' AND INDEX_NAME = 'log_entries_tracker_occurred'), 'ALTER TABLE journal_entries RENAME INDEX log_entries_tracker_occurred TO journal_entries_tracker_occurred', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = IF(EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_entries' AND INDEX_NAME = 'log_entries_event'), 'ALTER TABLE journal_entries RENAME INDEX log_entries_event TO journal_entries_event', 'DO 0');
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

ALTER TABLE journal_groups
  DROP CONSTRAINT IF EXISTS log_groups_name_length,
  DROP CONSTRAINT IF EXISTS journal_groups_name_length,
  ADD CONSTRAINT journal_groups_name_length CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 200);

-- MDEV-32270: DROP CONSTRAINT combined with ADD CONSTRAINT can retain old
-- foreign keys. Use typed drops and finish them before adding replacements.
-- Drop both names so replay also repairs a previous partially completed run.
ALTER TABLE journal_entries
  DROP FOREIGN KEY IF EXISTS log_entries_tracker,
  DROP FOREIGN KEY IF EXISTS journal_entries_tracker;

ALTER TABLE journal_entries
  ADD CONSTRAINT journal_entries_tracker FOREIGN KEY (tracker_id) REFERENCES trackers(tracker_id) ON DELETE RESTRICT;

ALTER TABLE journal_entries
  DROP FOREIGN KEY IF EXISTS log_entries_event,
  DROP FOREIGN KEY IF EXISTS journal_entries_event;

ALTER TABLE journal_entries
  ADD CONSTRAINT journal_entries_event FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL;

ALTER TABLE journal_entries
  DROP CONSTRAINT IF EXISTS log_entries_content,
  DROP CONSTRAINT IF EXISTS journal_entries_content,
  ADD CONSTRAINT journal_entries_content CHECK (CHAR_LENGTH(TRIM(content_text)) BETWEEN 1 AND 10000);

ALTER TABLE journal_entries
  DROP CONSTRAINT IF EXISTS log_entries_source_length,
  DROP CONSTRAINT IF EXISTS journal_entries_source_length,
  ADD CONSTRAINT journal_entries_source_length CHECK (CHAR_LENGTH(TRIM(source)) BETWEEN 1 AND 200);

ALTER TABLE journal_entries
  DROP CONSTRAINT IF EXISTS log_entries_external_length,
  DROP CONSTRAINT IF EXISTS journal_entries_external_length,
  ADD CONSTRAINT journal_entries_external_length CHECK (external_id IS NULL OR CHAR_LENGTH(TRIM(external_id)) BETWEEN 1 AND 1000);

ALTER TABLE trackers ADD CONSTRAINT trackers_group FOREIGN KEY (journal_group_id) REFERENCES journal_groups(journal_group_id) ON DELETE RESTRICT;

SET @journal_migration_sql = 'CREATE TRIGGER journal_entries_require_tracker_unit_before_insert
BEFORE INSERT ON journal_entries
FOR EACH ROW
BEGIN
  IF NEW.number_value IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM trackers WHERE tracker_id = NEW.tracker_id AND unit IS NOT NULL)
  THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''numeric journal entries require a tracker unit'';
  END IF;
END';
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = 'CREATE TRIGGER journal_entries_require_tracker_unit_before_update
BEFORE UPDATE ON journal_entries
FOR EACH ROW
BEGIN
  IF NEW.number_value IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM trackers WHERE tracker_id = NEW.tracker_id AND unit IS NOT NULL)
  THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''numeric journal entries require a tracker unit'';
  END IF;
END';
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

SET @journal_migration_sql = 'CREATE TRIGGER trackers_preserve_numeric_unit_before_update
BEFORE UPDATE ON trackers
FOR EACH ROW
BEGIN
  IF NOT (OLD.unit <=> NEW.unit)
     AND LOWER(OLD.unit) <> ''set me''
     AND EXISTS (SELECT 1 FROM journal_entries WHERE tracker_id = OLD.tracker_id AND number_value IS NOT NULL)
  THEN
    SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''a tracker unit cannot change after numeric entries exist'';
  END IF;
END';
PREPARE journal_migration_statement FROM @journal_migration_sql;
EXECUTE journal_migration_statement;
DEALLOCATE PREPARE journal_migration_statement;

-- end migration 0032

-- migration 0031: normalize-todo-personal-constraint-names
-- writer downtime: required; this replaces constraints on todo_personal.
-- locking: ALTER TABLE takes a metadata lock and may briefly rebuild indexes.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped after a
-- failure and rerun this idempotent block; it removes both the legacy and
-- canonical names before restoring the canonical constraints.
-- postconditions: the runner verifies the canonical foreign keys, checks, and
-- source index before recording schema version 31. Then run npm run db:verify.

ALTER TABLE todo_personal
  DROP CONSTRAINT IF EXISTS personal_tasks_group,
  DROP CONSTRAINT IF EXISTS personal_tasks_routine,
  DROP CONSTRAINT IF EXISTS personal_tasks_contact_fk,
  DROP CONSTRAINT IF EXISTS personal_tasks_source,
  DROP CONSTRAINT IF EXISTS todo_personal_group,
  DROP CONSTRAINT IF EXISTS todo_personal_routine,
  DROP CONSTRAINT IF EXISTS todo_personal_contact_fk,
  DROP CONSTRAINT IF EXISTS todo_personal_source;

ALTER TABLE todo_personal
  DROP INDEX IF EXISTS personal_tasks_source;

ALTER TABLE todo_personal
  DROP CONSTRAINT IF EXISTS personal_tasks_sequence,
  DROP CONSTRAINT IF EXISTS personal_tasks_status,
  DROP CONSTRAINT IF EXISTS personal_tasks_all_day,
  DROP CONSTRAINT IF EXISTS personal_tasks_duration,
  DROP CONSTRAINT IF EXISTS personal_tasks_prompt,
  DROP CONSTRAINT IF EXISTS todo_personal_sequence,
  DROP CONSTRAINT IF EXISTS todo_personal_status,
  DROP CONSTRAINT IF EXISTS todo_personal_all_day,
  DROP CONSTRAINT IF EXISTS todo_personal_duration,
  DROP CONSTRAINT IF EXISTS todo_personal_prompt;

ALTER TABLE todo_personal
  ADD CONSTRAINT todo_personal_group
    FOREIGN KEY (todo_group_id) REFERENCES todo_groups(todo_group_id) ON DELETE RESTRICT,
  ADD CONSTRAINT todo_personal_routine
    FOREIGN KEY (todo_routine_id) REFERENCES todo_routines(todo_routine_id) ON DELETE SET NULL,
  ADD CONSTRAINT todo_personal_contact_fk
    FOREIGN KEY (related_contact_id) REFERENCES contacts(contact_id) ON DELETE SET NULL,
  ADD CONSTRAINT todo_personal_source
    FOREIGN KEY (source_event_id) REFERENCES activity_events(event_id) ON DELETE SET NULL,
  ADD CONSTRAINT todo_personal_sequence
    CHECK (sequence IS NULL OR sequence > 0),
  ADD CONSTRAINT todo_personal_all_day
    CHECK (is_all_day IN (0, 1)),
  ADD CONSTRAINT todo_personal_duration
    CHECK (duration_minutes IS NULL OR duration_minutes > 0),
  ADD CONSTRAINT todo_personal_prompt
    CHECK (planning_prompt_text IS NULL OR CHAR_LENGTH(TRIM(planning_prompt_text)) BETWEEN 1 AND 10000);

-- end migration 0031

-- migration 0030: native-enum-columns
-- writer downtime: required; this rebuilds columns used by active writers.
-- locking: ALTER TABLE takes metadata locks and may rebuild affected tables.
-- recovery: MariaDB DDL commits implicitly. Keep writers stopped after a
-- failure, inspect which statements committed, and rerun this resumable block.
-- Every constraint drop is guarded and every column modification is
-- idempotent. Restore the pre-migration dump when recovery requires rollback.
-- postconditions: the runner verifies table and foreign-key integrity before
-- recording schema version 30. Then run npm run db:verify and the test suite.

SET @chapeaux_fous_previous_sql_mode = @@SESSION.sql_mode;
SET SESSION sql_mode = IF(
  FIND_IN_SET('STRICT_ALL_TABLES', @@SESSION.sql_mode)
    OR FIND_IN_SET('STRICT_TRANS_TABLES', @@SESSION.sql_mode),
  @@SESSION.sql_mode,
  CONCAT_WS(',', NULLIF(@@SESSION.sql_mode, ''), 'STRICT_TRANS_TABLES')
);

-- VEVENT has no completed state. Preserve already-happened events as confirmed.
UPDATE calendar_events
SET status = 'confirmed'
WHERE status = 'completed';

ALTER TABLE files
  DROP CONSTRAINT IF EXISTS files_media_kind,
  DROP CONSTRAINT IF EXISTS files_title_source,
  MODIFY media_kind ENUM('audio', 'video', 'image', 'document', 'archive', 'other') NOT NULL DEFAULT 'other',
  MODIFY title_source ENUM('original_filename', 'ai', 'user') NOT NULL DEFAULT 'original_filename';

ALTER TABLE activity_events
  DROP CONSTRAINT IF EXISTS activity_events_phase,
  DROP CONSTRAINT IF EXISTS activity_events_actor,
  MODIFY event_phase ENUM('point', 'start', 'end', 'error') NOT NULL DEFAULT 'point',
  MODIFY actor_type ENUM('user', 'agent', 'model', 'tool', 'system', 'service', 'external') NOT NULL;

ALTER TABLE activity_event_files
  DROP CONSTRAINT IF EXISTS activity_event_files_role,
  MODIFY file_role ENUM('attachment', 'input', 'output', 'other') NOT NULL DEFAULT 'attachment';

ALTER TABLE agent_turn_attempts
  DROP CONSTRAINT IF EXISTS agent_turn_attempts_correlation,
  DROP CONSTRAINT IF EXISTS agent_turn_attempts_status,
  MODIFY correlation_method ENUM('prompt_sha256', 'gateway_result') NULL,
  MODIFY status ENUM('processing', 'complete', 'error', 'interrupted') NOT NULL DEFAULT 'processing';

ALTER TABLE contacts
  DROP CONSTRAINT IF EXISTS contacts_kind,
  DROP CONSTRAINT IF EXISTS contacts_status,
  MODIFY contact_kind ENUM('person', 'organization', 'service') NOT NULL DEFAULT 'person',
  MODIFY status ENUM('active', 'inactive', 'blocked', 'deceased') NOT NULL DEFAULT 'active';

ALTER TABLE contact_methods
  DROP CONSTRAINT IF EXISTS contact_methods_kind,
  MODIFY method_kind ENUM('email', 'phone', 'postal_address', 'handle', 'url', 'other') NOT NULL;

ALTER TABLE interaction_guides
  DROP CONSTRAINT IF EXISTS interaction_guides_status,
  MODIFY status ENUM('active', 'archived') NOT NULL DEFAULT 'active';

ALTER TABLE calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_status,
  MODIFY status ENUM('tentative', 'confirmed', 'cancelled') NOT NULL DEFAULT 'confirmed';

ALTER TABLE calendar_event_contacts
  DROP CONSTRAINT IF EXISTS calendar_event_contacts_role,
  MODIFY participant_role ENUM('organizer', 'attendee', 'customer', 'other') NOT NULL DEFAULT 'attendee';

ALTER TABLE interaction_guide_steps
  DROP CONSTRAINT IF EXISTS interaction_guide_steps_progress,
  MODIFY progress_state ENUM('pending', 'active', 'completed') NOT NULL DEFAULT 'pending';

ALTER TABLE todo_routines
  DROP CONSTRAINT IF EXISTS todo_routines_publication_mode,
  DROP CONSTRAINT IF EXISTS todo_routines_default_status,
  MODIFY publication_mode ENUM('on_completion', 'calendar') NOT NULL DEFAULT 'on_completion',
  MODIFY default_status ENUM('unplanned', 'todo', 'ai_suggested') NOT NULL DEFAULT 'todo';

ALTER TABLE todo_personal
  DROP CONSTRAINT IF EXISTS todo_personal_status,
  MODIFY status ENUM('unplanned', 'todo', 'complete', 'ignore', 'archive', 'ai_suggested') NOT NULL DEFAULT 'todo';

ALTER TABLE reminders
  DROP CONSTRAINT IF EXISTS reminders_delivery,
  DROP CONSTRAINT IF EXISTS reminders_status,
  MODIFY delivery_method ENUM('agent', 'webhook', 'notification', 'email', 'sms', 'other') NOT NULL DEFAULT 'agent',
  MODIFY status ENUM('pending', 'processing', 'delivered', 'snoozed', 'cancelled', 'error') NOT NULL DEFAULT 'pending';

ALTER TABLE content_items
  DROP CONSTRAINT IF EXISTS content_items_type,
  DROP CONSTRAINT IF EXISTS content_items_host,
  DROP CONSTRAINT IF EXISTS content_items_status,
  DROP CONSTRAINT IF EXISTS content_items_relationship,
  MODIFY content_type ENUM('mobileUGC_tutorial', 'mobileUGC_ad', 'webUGC_tutorial', 'webUGC_ad', 'video_ad', 'podcast', 'image', 'unknown') NOT NULL DEFAULT 'mobileUGC_tutorial',
  MODIFY content_host ENUM('youtube', 'vimeo', 'spotify', 'mytlomdotcom', 'none') NOT NULL DEFAULT 'youtube',
  MODIFY content_status ENUM('active', 'obsolete', 'unused', 'queued') NOT NULL DEFAULT 'active',
  MODIFY relationship_to_user ENUM('mine', 'reference') NOT NULL DEFAULT 'mine';

ALTER TABLE video_scripts
  DROP CONSTRAINT IF EXISTS video_scripts_status,
  MODIFY status ENUM('draft', 'archived') NOT NULL DEFAULT 'draft';

ALTER TABLE video_jobs
  DROP CONSTRAINT IF EXISTS video_jobs_renderer,
  DROP CONSTRAINT IF EXISTS video_jobs_status,
  MODIFY renderer ENUM('remotion', 'adobe_premiere', 'other') NOT NULL DEFAULT 'remotion',
  MODIFY status ENUM('queued', 'preparing', 'rendering', 'complete', 'error', 'cancelled') NOT NULL DEFAULT 'queued';

ALTER TABLE profile_facts
  DROP CONSTRAINT IF EXISTS profile_facts_status,
  MODIFY fact_status ENUM('active', 'archived') NOT NULL DEFAULT 'active';

ALTER TABLE notes
  DROP CONSTRAINT IF EXISTS notes_kind,
  DROP CONSTRAINT IF EXISTS notes_status,
  MODIFY note_kind ENUM('personal', 'journal', 'reference', 'idea', 'other') NOT NULL DEFAULT 'personal',
  MODIFY status ENUM('active', 'archived', 'deleted') NOT NULL DEFAULT 'active';

ALTER TABLE correspondence
  DROP CONSTRAINT IF EXISTS correspondence_medium,
  DROP CONSTRAINT IF EXISTS correspondence_direction,
  MODIFY medium ENUM('email', 'sms', 'mms', 'imessage', 'chat', 'voicemail', 'other') NOT NULL,
  MODIFY direction ENUM('inbound', 'outbound', 'draft', 'internal') NOT NULL;

ALTER TABLE correspondence_files
  DROP CONSTRAINT IF EXISTS correspondence_files_role,
  MODIFY attachment_role ENUM('attachment', 'inline', 'recording', 'other') NOT NULL DEFAULT 'attachment';

ALTER TABLE correspondence_participants
  DROP CONSTRAINT IF EXISTS correspondence_participants_role,
  MODIFY participant_role ENUM('from', 'to', 'cc', 'bcc', 'reply_to', 'sender', 'recipient') NOT NULL;

SET SESSION sql_mode = @chapeaux_fous_previous_sql_mode;

-- end migration 0030

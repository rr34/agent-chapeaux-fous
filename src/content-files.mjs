export function linkContentFile(database, contentId, fileId, role) {
  database.prepare(`
    INSERT INTO content_files_join (content_id, file_id, file_role) VALUES (?, ?, ?)
    ON DUPLICATE KEY UPDATE created_at_utc = created_at_utc
  `).run(contentId, fileId, role);
}

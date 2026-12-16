import { escapeStoryMarkup, storyMessagePresentation, validateStoryAudioRanges } from "../video/src/session-remotion/story-emphasis.mjs";
import { hasInteractionCard, isScrollingStoryCaption, storyCaptionStyles, storyCardMs, storyScrollTiming } from "../video/src/session-remotion/story-caption-spec.mjs";
import { normalizeNarrationHighlight } from "../video/src/session-remotion/narration-settings.mjs";
import { alignTimedWordsToDisplay } from "../video/src/word-timing.mjs";

export const registryKinds = ["characters", "languages", "channels"];
export const captionTypes = Object.keys(storyCaptionStyles);
export const defaultMarkTypes = [
  { id: "beat", name: "Beat", key: "f" },
  { id: "hard", name: "Hard beat", key: "j" },
  { id: "soft", name: "Soft beat", key: "d" },
  { id: "key", name: "Key change", key: "k" },
  { id: "chord", name: "Chord change", key: "l" },
];
const entryKey = /^[a-z0-9][a-z0-9_-]{0,99}$/u;
const markId = /^[a-z0-9-]{1,60}$/u;
const musicLimit = 86_400_000;
export const spokenAudioChannel = { id: "spoken_audio", name: "Spoken audio" };
const builtIn = {
  characters: { narrator: "Narrator", viewer: "Viewer", unidentified: "Unidentified participant", human: "Human",
    terminal: "Terminal", livestream_chatters: "Livestream chatters" },
  languages: { english: "English", unspecified_language: "Unspecified language" },
  channels: { title_card: "Title card", credits: "Credits", narration: "Narration", introduction: "Introduction",
    unspecified_channel: "Unspecified channel", chat: "Chat", keyboard: "Keyboard", terminal: "Terminal",
    [spokenAudioChannel.id]: spokenAudioChannel.name },
};

export function storyError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function label(text, name, maximum) {
  if (typeof text !== "string" || !text.trim() || text.length > maximum) throw storyError(`Enter ${name} (up to ${maximum} characters).`);
  return text.trim();
}

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw storyError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function key(value) {
  if (typeof value !== "string" || !entryKey.test(value)) throw storyError("Use a stable registry key with lowercase letters, numbers, underscores or hyphens.");
  return value;
}

const normalized = (value) => value.normalize("NFKC").trim().toLowerCase();

function tableFor(kind) {
  if (!registryKinds.includes(kind)) throw storyError("Choose characters, languages, or channels.");
  return `show_${kind}`;
}

function publicEntry(row, kind) {
  return {
    id: row.entry_key, name: row.name, description: row.description, aliases: JSON.parse(row.aliases_json),
    iconFileId: row.icon_file_id == null ? null : Number(row.icon_file_id),
    archived: Boolean(row.archived), revision: Number(row.revision),
    system: kind === "characters" && Object.hasOwn(builtIn.characters, row.entry_key),
  };
}

export function validateMusicMarks(input, durationMs = musicLimit) {
  if (!Array.isArray(input?.types) || !input.types.length || input.types.length > 36
    || !Array.isArray(input.marks) || input.marks.length > 10_000) {
    throw storyError("A music track supports 1–36 mark types and up to 10,000 marks.");
  }
  const ids = new Set();
  const keys = new Set();
  const types = input.types.map((type) => {
    const id = type?.id;
    const shortcut = String(type?.key ?? "").toLowerCase();
    if (typeof id !== "string" || !markId.test(id) || ids.has(id)
      || (shortcut && (!/^[a-z0-9]$/u.test(shortcut) || keys.has(shortcut)))) {
      throw storyError("Use unique mark types and single-letter or digit shortcuts.");
    }
    ids.add(id);
    if (shortcut) keys.add(shortcut);
    return { id, name: label(type.name, "a mark name", 60), key: shortcut };
  });
  const seen = new Set();
  const marks = input.marks.map((mark) => {
    if (typeof mark?.id !== "string" || !markId.test(mark.id) || seen.has(mark.id) || !ids.has(mark.type)) {
      throw storyError("Each music mark needs a unique ID and a saved type.");
    }
    seen.add(mark.id);
    return { id: mark.id, type: mark.type, ms: integer(mark.ms, 0, durationMs, "Mark time") };
  }).sort((a, b) => a.ms - b.ms || a.id.localeCompare(b.id));
  return { types, marks };
}

export function captionFor(line) {
  if (line.caption) return line.caption;
  if (line.C === "title_card") return "opening";
  if (line.C === "credits") return "credits";
  if (["narration", "introduction"].includes(line.C) || (line.X === "narrator" && line.Y === "viewer")) return "narration-1";
  return "interaction";
}

export function storyPlaybackCaption(story, line) {
  const caption = captionFor(line);
  return story.alternating && caption === "interaction" ? "message" : caption;
}

export function storySceneMinimumMs(story, line, caption = storyPlaybackCaption(story, line)) {
  if (!story.pacing) return 0;
  const { minimumCutMs, slowCps } = story.pacing;
  const { message, highlights } = storyMessagePresentation(line);
  const width = story.orientation === "portrait" ? 1080 : 1620;
  const visualMs = isScrollingStoryCaption(caption)
    ? storyScrollTiming(message, highlights, caption, width, story.pacing, line.textPace).minimumMs
    : ["message", "interaction", "opening", "credits"].includes(caption)
      ? Math.ceil(Array.from(message).length * 1000 / slowCps) : 0;
  return Math.max(minimumCutMs, visualMs) + (hasInteractionCard(story.alternating, caption) ? storyCardMs : 0);
}

export function extendStoryTimeline(lines, durationMs, minimums) {
  let earliest = 0;
  const natural = lines.map((line, index) => {
    const timestamp = Math.max(line.timestamp, earliest);
    earliest = timestamp + minimums[index];
    return { ...line, timestamp };
  });
  return { lines: natural, durationMs: Math.max(durationMs, earliest) };
}

export function validateStory(input) {
  if (!Array.isArray(input?.lines) || !input.lines.length) throw storyError("Enter at least one script line.");
  const durationMs = integer(input.durationMs, 500, Number.MAX_SAFE_INTEGER, "Runtime");
  let prior = -34;
  const lines = input.lines.map((line) => {
    if (!line || Object.keys(line).some((field) => !["timestamp", "X", "M", "Y", "L", "C", "senderLabel", "caption", "highlight", "highlights", "audioRanges", "textPace"].includes(field))
      || (line.caption != null && !captionTypes.includes(line.caption))) throw storyError("Use the six script fields and supported caption styles.");
    if (line.textPace != null && (line.textPace !== "slow" || !isScrollingStoryCaption(line.caption))) {
      throw storyError("Slow text pace applies to Code Rain and Linux Terminal.");
    }
    if (line.highlight != null && typeof line.highlight !== "boolean") throw storyError("Use a boolean highlight for a whole beat.");
    const timestamp = integer(line.timestamp, 0, durationMs - 250, "Script timestamp");
    if (timestamp - prior < 34) throw storyError("Script lines must be at least 34 ms apart.");
    prior = timestamp;
    if (typeof line.M !== "string" || !line.M.trim()) throw storyError("Enter a message for each script line.");
    try {
      if (!storyMessagePresentation(line).message.trim()) throw new Error("Enter a message for each script line.");
    } catch (error) { throw storyError(error.message); }
    return { timestamp, X: key(line.X), M: line.M, Y: key(line.Y), L: key(line.L), C: key(line.C),
      ...(line.senderLabel !== undefined && { senderLabel: label(line.senderLabel, "a sender label", 150) }),
      ...(line.caption && { caption: line.caption }), ...(line.highlight && { highlight: true }),
      ...(line.textPace && { textPace: line.textPace }),
      ...(line.highlights?.length && { highlights: line.highlights }),
      ...(line.audioRanges !== undefined && { audioRanges: line.audioRanges }) };
  });
  if (lines[0].timestamp !== 0) throw storyError("Start the first script line at 0 ms.");
  const orientation = input.orientation ?? "landscape";
  if (!["landscape", "portrait"].includes(orientation)) throw storyError("Choose an output orientation.");
  const musicFileId = input.musicFileId == null ? null : integer(input.musicFileId, 1, Number.MAX_SAFE_INTEGER, "Music file ID");
  let musicLoop;
  if (input.musicLoop != null) {
    if (!musicFileId) throw storyError("Choose a music track for the loop.");
    const startMs = integer(input.musicLoop.startMs, 0, musicLimit - 34, "Music loop start");
    const endMs = integer(input.musicLoop.endMs, startMs + 34, musicLimit, "Music loop end");
    musicLoop = { startMs, endMs };
  }
  const coverMs = integer(input.coverMs ?? 0, 0, durationMs - 34, "Cover time");
  const evidence = input.evidence ?? [];
  if (!Array.isArray(evidence) || evidence.length > lines.length) throw storyError("Attach at most one evidence entry per script line.");
  const timestamps = new Set(lines.map(({ timestamp }) => timestamp));
  const provenance = evidence.map((entry) => {
    if (!entry || !timestamps.delete(entry.timestamp) || !["authored", "observed", "inferred", "hypothetical"].includes(entry.kind)) {
      throw storyError("Each evidence entry needs a unique script timestamp and a provenance type.");
    }
    const source = entry.source == null ? null : {
      fileId: integer(entry.source.fileId, 1, Number.MAX_SAFE_INTEGER, "Evidence file ID"),
      ms: entry.source.ms === null && entry.source.trackId != null ? null : integer(entry.source.ms, 0, musicLimit, "Evidence time"),
    };
    if (entry.kind === "observed" && source?.ms == null) throw storyError("An observed interaction needs a source time and file.");
    if (source && entry.source.trackId != null) {
      source.trackId = integer(entry.source.trackId, 1, Number.MAX_SAFE_INTEGER, "Evidence track ID");
      source.trackRevision = integer(entry.source.trackRevision, 1, Number.MAX_SAFE_INTEGER, "Evidence track revision");
      if (entry.source.entryId != null) source.entryId = integer(entry.source.entryId, 0, Number.MAX_SAFE_INTEGER, "Keyboard entry ID");
      if (entry.source.line != null) source.line = integer(entry.source.line, 1, Number.MAX_SAFE_INTEGER, "Transcript line");
      if (entry.source.textOffset != null) source.textOffset = integer(entry.source.textOffset, 0, Number.MAX_SAFE_INTEGER, "Keyboard text offset");
      if (entry.source.endMs != null && source.ms == null) throw storyError("A source range needs a start time.");
      if (entry.source.endMs != null) source.endMs = integer(entry.source.endMs, source.ms + 34, musicLimit, "Evidence end time");
    }
    return { timestamp: entry.timestamp, kind: entry.kind, source };
  });
  const sources = new Map(provenance.map(({ timestamp, source }) => [timestamp, source]));
  for (const line of lines) {
    const source = sources.get(line.timestamp);
    const recordedSpeech = captionFor(line) === "guitar-string-v2" && Boolean(source?.trackId)
      && source.ms != null && source.endMs != null;
    if (!recordedSpeech && line.audioRanges === undefined) continue;
    if (!recordedSpeech) throw storyError("Audio ranges apply to a recorded speech line with timed evidence.");
    try {
      const { message, audioRanges } = storyMessagePresentation(line, { recordedSpeech });
      if (audioRanges === undefined) continue;
      const validated = validateStoryAudioRanges(audioRanges, source.endMs - source.ms, message);
      if (line.audioRanges !== undefined) line.audioRanges = validated;
    } catch (error) { throw storyError(error.message); }
  }
  let narrationHighlightColor;
  if (lines.some(({ caption }) => caption === "narration-2")) {
    try { narrationHighlightColor = normalizeNarrationHighlight(input.narrationHighlightColor); }
    catch (error) { throw storyError(error.message); }
  }
  if (input.alternating != null && typeof input.alternating !== "boolean") throw storyError("Choose whether to show interaction cards.");
  const pacing = input.pacing == null ? null : {
    minimumCutMs: integer(input.pacing.minimumCutMs, 500, 480_000, "Minimum cut time"),
    slowCps: integer(input.pacing.slowCps, 1, 2000, "Slow visual text characters per second"),
    fastCps: integer(input.pacing.fastCps, 1, 2000, "Fast visual text characters per second"),
  };
  if (pacing && pacing.fastCps < pacing.slowCps) throw storyError("Set the fast text rate at least as high as the slow rate.");
  return { version: 1, durationMs, orientation, musicFileId, coverMs, lines, evidence: provenance,
    ...(pacing && { pacing }),
    ...(musicLoop && { musicLoop }),
    ...(input.alternating && { alternating: true }),
    ...(narrationHighlightColor && { narrationHighlightColor }) };
}

export function alignStoryCuts(lines, marks, durationMs, { windowMs = 350, minimumMs = 450, narrationMs = [], musicLoop, sceneMinimums } = {}) {
  const cuts = [0];
  const period = musicLoop ? musicLoop.endMs - musicLoop.startMs : 0;
  const musicMarks = musicLoop ? marks.filter(({ ms }) => ms >= musicLoop.startMs && ms < musicLoop.endMs)
    .map((mark) => ({ ...mark, ms: mark.ms - musicLoop.startMs })) : marks;
  function markFrom(time) {
    let low = 0;
    let high = musicMarks.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (musicMarks[middle].ms < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  // Reserve enough room for every later scene before moving a cut forward.
  const latestCuts = [];
  if (sceneMinimums) {
    let latest = durationMs;
    for (let i = lines.length - 1; i > 0; i--) {
      latest = Math.min(lines[i].timestamp + windowMs, latest - sceneMinimums[i]);
      latestCuts[i] = latest;
    }
  }
  for (let i = 1; i < lines.length; i++) {
    const { timestamp } = lines[i];
    const next = lines[i + 1]?.timestamp ?? durationMs;
    const previous = cuts[i - 1];
    const earliest = Math.max(timestamp - windowMs, previous + (sceneMinimums?.[i - 1] ?? Math.max(minimumMs, narrationMs[i - 1] ?? 0)));
    const latest = latestCuts[i] ?? Math.min(timestamp + windowMs, next - Math.max(minimumMs, narrationMs[i] ?? 0));
    let chosen = null;
    const first = period ? Math.floor(earliest / period) : 0;
    const last = period ? Math.floor(latest / period) : 0;
    for (let repeat = first; repeat <= last && musicMarks.length; repeat++) {
      const offset = repeat * period;
      for (let j = markFrom(earliest - offset); j < musicMarks.length && musicMarks[j].ms + offset <= latest; j++) {
        const { ms, type } = musicMarks[j];
        const time = ms + offset;
        const distance = Math.abs(time - timestamp);
        if (!chosen || distance < chosen.distance || distance === chosen.distance && type === "hard") {
          chosen = { time, distance };
        }
      }
    }
    cuts.push(chosen?.time ?? (sceneMinimums ? Math.max(timestamp, earliest) : timestamp));
  }
  return cuts;
}

export function storyCaptionTiming(text, words) {
  const { pieces, pieceIndexes } = alignTimedWordsToDisplay(text, words);
  return { pieces, timings: words.flatMap(({ startMs, endMs }, index) =>
    pieceIndexes[index] == null ? [] : [{ piece: pieceIndexes[index], startMs, endMs }]) };
}

export class DirectorStory {
  constructor(database, organizer, ledger, tracks) {
    this.database = database;
    this.organizer = organizer;
    this.ledger = ledger;
    this.tracks = tracks;
  }

  transaction(work) {
    this.database.exec("START TRANSACTION");
    try {
      const result = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  entries(kind) {
    const table = tableFor(kind);
    return this.database.prepare(`SELECT * FROM ${table} ORDER BY name, entry_key`).all().map((row) => publicEntry(row, kind));
  }

  find(kind, { query, offset = 0, limit = 30, includeArchived = false } = {}) {
    const entries = this.entries(kind).filter((entry) =>
      (includeArchived || !entry.archived) && (!query || [entry.id, entry.name, ...entry.aliases].some((name) => normalized(name).includes(normalized(query)))));
    return { entries: entries.slice(offset, offset + limit), nextOffset: offset + limit < entries.length ? offset + limit : null };
  }

  updateRegistry(kind, updates) {
    const table = tableFor(kind);
    if (!Array.isArray(updates) || !updates.length || updates.length > 100) throw storyError("Submit 1–100 registry entries.");
    return this.transaction(() => {
      // Serialize registry batches per account by locking the same built-in row.
      this.seed(kind);
      this.database.prepare(`SELECT entry_key FROM ${table} WHERE entry_key = ? FOR UPDATE`).get(Object.keys(builtIn[kind])[0]);
      const entries = new Map(this.entries(kind).map((entry) => [entry.id, entry]));
      const seen = new Set();
      const results = updates.map((item) => {
        const id = key(item?.id);
        if (seen.has(id)) throw storyError(`Duplicate registry entry: ${id}.`);
        seen.add(id);
        const old = entries.get(id);
        if ((old?.revision ?? 0) !== item.revision) throw storyError(`Reload ${id} before saving. Its registry entry changed.`, 409);
        const next = { ...old, ...item, id, revision: item.revision + 1 };
        next.name = label(next.name, "a registry name", 150);
        next.description = next.description == null || next.description === "" ? null : label(next.description, "a description", 2000);
        if (!Array.isArray(next.aliases ?? []) || (next.aliases ?? []).length > 30) throw storyError("Use up to 30 aliases.");
        next.aliases = (next.aliases ?? []).map((alias) => label(alias, "an alias", 150));
        if (next.iconFileId != null) this.icon(next.iconFileId);
        if (next.archived && Object.hasOwn(builtIn[kind], id)) throw storyError("Director uses that entry in its generated scripts.");
        entries.set(id, next);
        return next;
      });
      const names = new Map();
      for (const entry of entries.values()) {
        for (const name of new Set([entry.id, entry.name, ...entry.aliases].map(normalized))) {
          if (names.has(name) && names.get(name) !== entry.id) throw storyError(`“${name}” matches both ${names.get(name)} and ${entry.id}. Choose distinct names or aliases.`, 409);
          names.set(name, entry.id);
        }
      }
      for (const { id, name, description, aliases, iconFileId, archived, revision } of results) {
        this.database.prepare(`INSERT INTO ${table} (entry_key, name, description, aliases_json, icon_file_id, archived, revision)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description),
          aliases_json = VALUES(aliases_json), icon_file_id = VALUES(icon_file_id), archived = VALUES(archived), revision = VALUES(revision)`)
          .run(id, name, description, JSON.stringify(aliases), iconFileId ?? null, archived ? 1 : 0, revision);
      }
      this.ledger.append({
        type: "video.story.registry.saved", name: "Show registry entries saved", status: "complete",
        actorType: "user", payload: { kind, entries: results.map(({ id, revision }) => ({ id, revision })) },
      });
      return { entries: results.map(({ id }) => publicEntry(this.database.prepare(`SELECT * FROM ${table} WHERE entry_key = ?`).get(id), kind)) };
    });
  }

  seed(kind) {
    const table = tableFor(kind);
    for (const [id, name] of Object.entries(builtIn[kind])) {
      this.database.prepare(`INSERT INTO ${table} (entry_key, name, aliases_json) VALUES (?, ?, '[]')
        ON DUPLICATE KEY UPDATE entry_key = VALUES(entry_key)`).run(id, name);
    }
  }

  icon(fileId) {
    integer(fileId, 1, Number.MAX_SAFE_INTEGER, "Icon file ID");
    const file = this.database.prepare("SELECT * FROM files WHERE file_id = ? AND purged_at_utc IS NULL").get(fileId);
    if (!file || !["image/svg+xml", "image/png", "image/jpeg", "image/webp"].includes(file.mime_type)
      || file.storage_provider !== "r2" || Number(file.byte_size) < 1 || Number(file.byte_size) > 20 * 1024 ** 2) {
      throw storyError("Choose an SVG, PNG, JPEG, or WebP image uploaded to Files (up to 20 MiB).");
    }
    return file;
  }

  music(contentId, fileId, lock = false) {
    const file = this.database.prepare(`SELECT file.* FROM content_files_join AS link JOIN files AS file USING (file_id)
      WHERE link.content_id = ? AND link.file_id = ? AND file.media_kind = 'audio' AND file.purged_at_utc IS NULL ${lock ? "FOR UPDATE" : ""}`)
      .get(contentId, fileId);
    if (!file) throw storyError("Choose an audio file attached to this Library item.", 404);
    return file;
  }

  marks(contentId, fileId) {
    this.music(contentId, fileId);
    const track = this.tracks.musicMarks(fileId);
    return track ? { trackId: track.id, revision: track.revision, types: track.data.types, marks: track.data.marks }
      : { trackId: null, revision: 0, types: defaultMarkTypes, marks: [] };
  }

  saveMarks(contentId, fileId, input) {
    return this.transaction(() => {
      const file = this.music(contentId, fileId, true);
      const current = this.tracks.musicMarks(fileId);
      if (input?.revision !== (current?.revision ?? 0) || input.trackId !== (current?.id ?? null)) {
        throw storyError("Marks changed in another editor. Reload before saving.", 409);
      }
      const payload = validateMusicMarks(input, file.duration_ms == null ? musicLimit : Math.min(musicLimit, Number(file.duration_ms) + 50));
      const track = this.tracks.saveMusicMarks(fileId, current, payload);
      return { trackId: track.id, revision: track.revision, ...payload };
    });
  }

  latest(contentId) {
    const row = this.database.prepare("SELECT * FROM show_scripts WHERE content_id = ? ORDER BY revision DESC LIMIT 1").get(contentId);
    return row ? { ...JSON.parse(row.script_json), revision: Number(row.revision), title: row.title, createdAt: row.created_at_utc } : null;
  }

  references(lines) {
    const used = { characters: new Set(), languages: new Set(), channels: new Set() };
    for (const { X, Y, L, C } of lines) {
      used.characters.add(X);
      used.characters.add(Y);
      used.languages.add(L);
      used.channels.add(C);
    }
    return Object.fromEntries(registryKinds.map((kind) => {
      const entries = new Map(this.entries(kind).map((entry) => [entry.id, entry]));
      const resolved = [...used[kind]].map((id) => {
        const entry = entries.get(id);
        if (!entry) throw storyError(`Missing ${kind} registry reference: ${id}.`);
        return entry;
      });
      return [kind, resolved];
    }));
  }

  save(content, input) {
    const story = validateStory(input);
    if (story.pacing) {
      const timed = extendStoryTimeline(story.lines, story.durationMs, story.lines.map((line) => storySceneMinimumMs(story, line)));
      const timestamps = new Map(story.lines.map((line, index) => [line.timestamp, timed.lines[index].timestamp]));
      const coverLine = story.lines.findLast(({ timestamp }) => timestamp <= story.coverMs);
      story.coverMs += timestamps.get(coverLine.timestamp) - coverLine.timestamp;
      story.evidence = story.evidence.map((entry) => ({ ...entry, timestamp: timestamps.get(entry.timestamp) }));
      Object.assign(story, timed);
    }
    return this.transaction(() => {
      const { id, title } = content;
      this.database.prepare("SELECT content_id FROM content_items WHERE content_id = ? FOR UPDATE").get(id);
      const revision = this.latest(id)?.revision ?? 0;
      if (input.revision !== revision) throw storyError("The script changed. Reload before saving.", 409);
      for (const kind of registryKinds) this.seed(kind);
      this.references(story.lines);
      if (story.musicFileId) {
        const music = this.music(id, story.musicFileId);
        if (story.musicLoop && music.duration_ms != null && story.musicLoop.endMs > Number(music.duration_ms) + 50) {
          throw storyError("Keep the loop within the music track.");
        }
      }
      const evidenceSources = story.evidence.some(({ source }) => source)
        ? new Map(this.organizer.directorFiles(id).map((file) => [file.fileId, file])) : new Map();
      const evidenceTracks = new Map();
      for (const { source } of story.evidence) {
        if (!source) continue;
        const file = evidenceSources.get(source.fileId);
        if (!file || (file.durationMs != null && (source.endMs ?? source.ms) > file.durationMs)) {
          throw storyError("Evidence must point to a time within an attached source file.");
        }
        if (source.trackId) {
          if (!evidenceTracks.has(source.trackId)) evidenceTracks.set(source.trackId, this.tracks.read(id, source.trackId));
          const track = evidenceTracks.get(source.trackId);
          if (track.revision !== source.trackRevision) throw storyError("An evidence track changed. Refresh the recording draft.", 409);
          if (source.endMs != null && (track.kind !== "speech" || track.fileId !== source.fileId)) {
            throw storyError("Speech ranges must refer to the original audio used by the timed transcript.");
          }
        }
      }
      this.database.prepare("INSERT INTO show_scripts (content_id, revision, title, script_json) VALUES (?, ?, ?, ?)")
        .run(id, revision + 1, title, JSON.stringify(story));
      this.ledger.append({
        type: "video.story.script.saved", name: "Story script saved", status: "complete",
        actorType: "user", channel: "web", subjectType: "content_item", subjectId: String(id),
        payload: { revision: revision + 1, lineCount: story.lines.length },
      });
      return this.latest(id);
    });
  }

  castDraft(content, { excluded = [], musicFileId = null, orientation } = {}) {
    if (!Array.isArray(excluded)) throw storyError("Choose the characters to exclude.");
    const cast = this.entries("characters").filter(({ id, archived, system }) => !archived && !system && !excluded.includes(id));
    if (!cast.length) throw storyError("Add at least one show character first.");
    const lines = [];
    let timestamp = 0;
    function add(M, C, X = "narrator") {
      lines.push({ timestamp, X, M: escapeStoryMarkup(M), Y: "viewer", L: "english", C });
      timestamp += Math.max(2400, Math.ceil(M.split(/\s+/u).length * 405) + 800);
    }
    add(content.title.slice(0, 255), "title_card");
    for (const character of cast) add(
      `${character.name}${character.description ? `. ${character.description.slice(0, 1800)}` : ""}`, "introduction", character.id,
    );
    add("Thanks for watching", "credits");
    return validateStory({ lines, durationMs: timestamp, orientation, musicFileId });
  }

  preview(contentId, story) {
    const references = this.references(story.lines);
    const music = story.musicFileId ? this.marks(contentId, story.musicFileId) : null;
    const sceneMinimums = story.pacing && story.lines.map((line) => storySceneMinimumMs(story, line));
    const cuts = alignStoryCuts(story.lines, music?.marks ?? [], story.durationMs, { musicLoop: story.musicLoop, sceneMinimums });
    const missing = references.characters.filter(({ system, description, iconFileId }) => !system && (!description || !iconFileId));
    return {
      cuts, missing, musicTrackId: music?.trackId ?? null, musicRevision: music?.revision || null, musicLoop: story.musicLoop ?? null,
      scenes: story.lines.map((line, index) => {
        const resolve = (kind, id) => references[kind].find((entry) => entry.id === id);
        const caption = storyPlaybackCaption(story, line);
        const startMs = cuts[index];
        const endMs = cuts[index + 1] ?? story.durationMs;
        const sender = resolve("characters", line.X);
        return { line, caption, startMs, endMs, cardMs: hasInteractionCard(story.alternating, caption)
          ? Math.max(0, Math.min(storyCardMs, endMs - startMs - 250)) : 0,
          sender: line.senderLabel ? { ...sender, name: line.senderLabel } : sender, receiver: resolve("characters", line.Y),
          language: resolve("languages", line.L), channel: resolve("channels", line.C) };
      }),
    };
  }
}

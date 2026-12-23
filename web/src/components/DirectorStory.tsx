import { escapeStoryMarkup, markedTextPieces, parseStoryMarkup, storyCaptionPresentation, type StoryAudioRange, type StoryHighlight } from "../../../video/src/session-remotion/story-emphasis.mjs";
import { defaultStoryPacing, isScrollingStoryCaption, storyAgentRevealMs, storyCaptionStyles, storyOverlayChannel } from "../../../video/src/session-remotion/story-caption-spec.mjs";
import { defaultNarrationHighlight } from "../../../video/src/session-remotion/narration-settings.mjs";
import { narrationPhrases } from "../../../video/src/session-remotion/narration-timing.mjs";
import { mentionCaption, mentionPopupOpacity, type NarrationWords, type StoryMention, type TimedStoryMention } from "../../../video/src/session-remotion/story-mentions.mjs";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { copyText } from "../clipboard";
import { useApi } from "../hooks";
import { uploadDirectorSource } from "../r2-multipart";
import { formatDirectorTime } from "../director-time";
import { DirectorColorInput } from "./DirectorColorInput";
import { DirectorStoryMentions } from "./DirectorStoryMentions";
import { DirectorTimeInput } from "./DirectorTimeInput";
import type { TimelineFile } from "./DirectorCleanup";

type Character = {
  id: string; name: string; description: string | null; aliases: string[];
  iconFileId: number | null; revision: number; archived: boolean; system: boolean;
};
type Line = { timestamp: number; X: string; M: string; Y: string; L: string; C: string; senderLabel?: string;
  caption?: string; textPace?: "slow"; highlight?: boolean; highlights?: StoryHighlight[]; audioRanges?: StoryAudioRange[]; mentions?: StoryMention[] };
type MusicRange = { startMs: number; endMs: number };
type MusicLoop = MusicRange | "whole";
type Settings = { durationMs: number; coverMs: number; orientation: "landscape" | "portrait"; musicFileId: number | null;
  musicLoop: MusicLoop | null; musicDurationMs: number | null; narrationHighlightColor: string; alternating: boolean; pacing: typeof defaultStoryPacing | null;
  concurrentChannels: string[] };
type StoryEvidence = { timestamp: number; source: { fileId: number; ms: number | null; endMs?: number; entryId?: number; line?: number; trackId?: number } | null };
type Script = Settings & { lines: Line[]; revision: number; evidence?: StoryEvidence[] };
type ScriptContent = { lines: Line[]; evidence: StoryEvidence[] };
type RegistryOption = { id: string; name: string; archived: boolean };
type StoryDetails = { script: Script | null; characters: Character[]; channels?: RegistryOption[];
  languages?: RegistryOption[]; editingPrompt: string };
type Scene = {
  cardMs?: number; startMs: number; endMs: number; caption: string; line: Line;
  sender: Character; receiver: Character; language: { name: string }; channel: { name: string };
  recordedNarration?: { words: NarrationWords; mentions: (TimedStoryMention & { character: Character })[] };
};
type ChatOverlay = { timestamp: number; message: string; name: string; lane: number; startMs: number; endMs: number };
type Preview = { scenes: Scene[]; missing: Character[]; musicRevision: number | null; musicLoop: MusicRange | null;
  repeatWholeMusic?: boolean; durationMs?: number; overlays?: ChatOverlay[] };
type StoryRange = { startMs: number; endMs: number };
type Job = { range: StoryRange | null; id: number; revision: number; status: string; error: string | null;
  outputFileId: number | null; coverFileId: number | null; musicFileId?: number | null };

const defaults: Settings = { durationMs: 10000, coverMs: 0, orientation: "landscape", musicFileId: null, musicLoop: null, musicDurationMs: null,
  narrationHighlightColor: defaultNarrationHighlight, alternating: false, pacing: null, concurrentChannels: [] };
const captions = storyCaptionStyles;
const promptStorageKey = "director-story-editing-prompt";
const pacingFields = [
  { key: "minimumCutMs", label: "Minimum cut time (ms)", min: 500, max: 480000 },
  { key: "fastCps", label: "Fast visual text (characters per second)", min: 1, max: 2000 },
  { key: "slowCps", label: "Slow visual text (characters per second)", min: 1, max: 2000 },
  { key: "readingWpm", label: "Static reading (words per minute)", min: 30, max: 1200 },
] as const;

function parseStoryPaste(text: string) {
  const paste = text.trim();
  const json = /^(`{3,}|~{3,})(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\1[ \t]*$/iu.exec(paste)?.[2] ?? paste;
  let parsed: unknown;
  try { parsed = JSON.parse(json); }
  catch { throw new Error("Paste the complete script JSON from the editor or the chronology export."); }
  if (parsed == null || typeof parsed !== "object" || !("lines" in parsed) || !Array.isArray(parsed.lines)) {
    throw new Error("Paste the complete script JSON, including its scenes and any source references.");
  }
  if (!parsed.lines.length) throw new Error("The script has no scenes.");
  return parsed;
}

function storySettings(script: Script): Settings {
  return { orientation: script.orientation, durationMs: script.durationMs, coverMs: script.coverMs ?? 0,
    musicFileId: script.musicFileId, musicLoop: script.musicLoop ?? null, musicDurationMs: script.musicDurationMs ?? null,
    alternating: Boolean(script.alternating),
    pacing: script.pacing ? { ...defaultStoryPacing, ...script.pacing } : null,
    concurrentChannels: script.concurrentChannels ?? [],
    narrationHighlightColor: script.narrationHighlightColor ?? defaultNarrationHighlight };
}

function registryOptions(entries: RegistryOption[] | undefined, current: string) {
  const choices = new Map(entries?.filter(({ id, archived }) => !archived || id === current).map(({ id, name }) => [id, name]));
  if (!choices.has(current)) choices.set(current, current);
  return [...choices].map(([id, name]) => <option key={id} value={id}>{name}</option>);
}

function CastPicker({ cast, selected, disabled, onAdd, onRemove }: {
  cast: Character[]; selected: Character[]; disabled: boolean;
  onAdd: (id: string) => void; onRemove: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const resultsId = useId();
  const filter = query.trim().toLowerCase();
  const selectedIds = new Set(selected.map(({ id }) => id));
  const available = cast.filter(({ id }) => !selectedIds.has(id));
  const matches = open ? available.filter(({ id, name, aliases }) =>
    [name, id, ...aliases].some((value) => value.toLowerCase().includes(filter))) : [];

  function add(id: string) {
    onAdd(id);
    setQuery("");
    search.current?.focus();
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  return <div className="director-cast-picker" ref={picker}
    onBlur={({ currentTarget, relatedTarget }) => {
      if (relatedTarget && !currentTarget.contains(relatedTarget)) setOpen(false);
    }}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || !open || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      search.current?.focus();
      setOpen(false);
    }}>
    <label>Add a character
      <input ref={search} type="search" placeholder="Search by name or alias" autoComplete="off" disabled={disabled}
        aria-controls={resultsId} value={query} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          if (results.current) results.current.scrollTop = 0;
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (open) results.current?.querySelector("button")?.focus();
            else setOpen(true);
          } else if (event.key === "Enter" && matches.length === 1) {
            event.preventDefault();
            add(matches[0].id);
          }
        }} />
    </label>
    <div className="director-cast-dropdown" id={resultsId} role="group" aria-label="Matching characters" hidden={!open || disabled}>
      {open && <div className="director-cast-results" ref={results}>
        {matches.length ? matches.map((character) => <button key={character.id} type="button"
          className="button button--quiet" onClick={() => add(character.id)}>
          <span>{character.name}
            {(!character.description || !character.iconFileId) && <small> {(character.description ? ["icon"] : character.iconFileId
              ? ["description"] : ["icon", "description"]).join(" and ")} needed</small>}
          </span>
        </button>) : <p role="status">{available.length ? "No matching characters." : "No characters available to add."}</p>}
      </div>}
    </div>
    {selected.length > 0 && <div className="contact-tag-list director-cast-tags" role="group" aria-label="Selected characters">
      {selected.map(({ id, name }) => <button key={id} type="button" className="button button--quiet"
        aria-label={`Remove ${name}`} disabled={disabled} onClick={() => {
          onRemove(id);
          search.current?.focus();
          setOpen(false);
        }}>{name} ×</button>)}
    </div>}
  </div>;
}

export function DirectorStory({ contentId, files, recordingId }: { contentId: number; files: TimelineFile[]; recordingId: number | null }) {
  const path = `/api/content-items/${contentId}/story`;
  const jobsPath = "/api/director/stories";
  const data = useApi<StoryDetails>(path);
  const jobs = useApi<{ configured: boolean; jobs: Job[] }>(`${jobsPath}?contentId=${contentId}`, 5000);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [settings, setSettings] = useState(defaults);
  const [measuredMusic, setMeasuredMusic] = useState<{ fileId: number; durationMs: number } | null>(null);
  const [draft, setDraft] = useState<ScriptContent>({ lines: [], evidence: [] });
  const { lines, evidence } = draft;
  const [revision, setRevision] = useState<number | null>(null);
  const [castIds, setCastIds] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [linesEdited, setLinesEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [allowPlaceholders, setAllowPlaceholders] = useState(false);
  const [narration, setNarration] = useState(true);
  const [request, setRequest] = useState<{ id: string; key: string } | null>(null);
  const [rangeStart, setRangeStart] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [recordingFrom, setRecordingFrom] = useState("0");
  const [recordingTo, setRecordingTo] = useState("");
  const [generatingChronology, setGeneratingChronology] = useState(false);
  const [generatedChronology, setGeneratedChronology] = useState(false);
  const [chronologyNotice, setChronologyNotice] = useState("");
  const [chronologyError, setChronologyError] = useState("");
  const [promptCopyStatus, setPromptCopyStatus] = useState("");
  const [customPrompt, setCustomPrompt] = useState(() => localStorage.getItem(promptStorageKey));
  const [editorJson, setEditorJson] = useState("");
  const [captionLine, setCaptionLine] = useState(0);
  const [highlightError, setHighlightError] = useState("");
  const sceneText = useRef<HTMLTextAreaElement>(null);
  const renderStatusId = useId();
  const mentionReviewId = useId();
  const editingPrompt = customPrompt ?? data.data?.editingPrompt;
  const pacing = settings.pacing ?? defaultStoryPacing;
  const musicId = data.data?.script?.musicFileId;
  const audio = files.filter(({ mediaKind, role }) => mediaKind === "audio" && role !== "extracted_audio");
  const selectedMusicFile = audio.find(({ fileId }) => fileId === settings.musicFileId);
  const musicDurationMs = selectedMusicFile?.durationMs ?? (measuredMusic?.fileId === settings.musicFileId ? measuredMusic?.durationMs : null)
    ?? settings.musicDurationMs;
  const musicLabel = (id?: number | null) => {
    if (!id) return "No music";
    const file = audio.find(({ fileId }) => fileId === id);
    return file?.title || file?.filename || `File #${id}`;
  };
  const cast = data.data?.characters.filter(({ archived, system }) => !archived && !system) ?? [];
  const castById = new Map(cast.map((character) => [character.id, character]));
  const selectedCast = castIds.map((id) => castById.get(id)).filter((character) => character !== undefined);
  const pending = (range: StoryRange | null) => jobs.data?.jobs.some((job) =>
    ["queued", "preparing", "rendering"].includes(job.status) && (range
      ? job.range?.startMs === range.startMs && job.range?.endMs === range.endMs : !job.range));
  const range = { startMs: Number(rangeStart), endMs: Number(rangeEnd) };
  const playbackMs = preview?.durationMs ?? settings.durationMs;
  const needsCastDetails = Boolean(preview?.missing.length && !allowPlaceholders);
  const renderBlocker = playbackMs > 480000 ? "Trim the edited story to eight minutes for one render."
    : jobs.error != null && !jobs.data ? "Could not check whether the render worker is available."
    : !jobs.data ? "Checking render worker availability…"
    : !jobs.data.configured ? "Story rendering requires the configured RunPod CPU worker."
    : needsCastDetails ? "Complete the cast details above or choose Use placeholders for missing cast details."
    : "";
  const fullStoryPending = pending(null);
  const renderStatus = renderBlocker || (fullStoryPending ? "A full-story render is already in progress." : "");
  const selection = lines[Math.min(captionLine, lines.length - 1)];
  const sceneSource = evidence.find(({ timestamp }) => timestamp === selection?.timestamp)?.source;
  const sourceFile = files.find(({ fileId }) => fileId === sceneSource?.fileId);
  const usesCapturedTiming = sceneSource?.endMs != null || sceneSource?.entryId != null;
  const hasSpeechRange = Boolean(sceneSource?.trackId && sceneSource.ms != null && sceneSource.endMs != null);
  const mentionScenes = lines.filter(({ caption }) => caption === mentionCaption);
  const channels = new Map((data.data?.channels ?? []).filter(({ archived }) => !archived).map(({ id, name }) => [id, name]));
  if (!channels.has("livestream_chat")) channels.set("livestream_chat", "Livestream chat");
  for (const line of lines) if (!channels.has(line.C)) channels.set(line.C, line.C);
  const overlayChannels = [...new Set(lines.map(storyOverlayChannel).filter((id) => id != null))];


  useEffect(() => {
    if (!data.data || revision != null) return;
    const script = data.data.script;
    setRevision(script?.revision ?? 0);
    if (script) {
      setDraft({ lines: script.lines, evidence: script.evidence ?? [] });
      setSettings(storySettings(script));
      setReviewing(true);
    }
  }, [data.data, revision]);

  useEffect(() => {
    if (!reviewing || !revision) return;
    let active = true;
    const refresh = () => void api<{ preview: Preview | null }>(`${path}/preview`).then((result) => {
      if (active) setPreview(result.preview);
    }, (caught) => {
      if (active) { setPreview(null); setFailure(String(caught)); }
    });
    const marksSaved = (event: Event) => {
      if ((event as CustomEvent<number>).detail === musicId) refresh();
    };
    refresh();
    window.addEventListener("director-marks-saved", marksSaved);
    window.addEventListener("director-marks-deleted", marksSaved);
    return () => {
      active = false;
      window.removeEventListener("director-marks-saved", marksSaved);
      window.removeEventListener("director-marks-deleted", marksSaved);
    };
  }, [path, reviewing, revision, musicId, data.data?.characters]);

  function change<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
    setDirty(true);
    setRequest(null);
  }

  function changeScenes(update: (line: Line) => Line) {
    setDraft((current) => ({ ...current, lines: current.lines.map(update) }));
    setDirty(true);
    setLinesEdited(true);
    setRequest(null);
  }

  function changeScene(next: Line) {
    changeScenes((line) => line.timestamp === next.timestamp ? next : line);
    setHighlightError("");
  }

  function highlightSelection(line: Line) {
    const start = sceneText.current?.selectionStart ?? 0;
    const end = sceneText.current?.selectionEnd ?? start;
    if (!line.M.slice(start, end).trim()) {
      setHighlightError("Select the passage you want to highlight.");
      return;
    }
    const M = line.M.slice(0, start) + "⟦" + line.M.slice(start, end) + "⟧" + line.M.slice(end);
    try {
      const original = parseStoryMarkup(line.M);
      const next = parseStoryMarkup(M);
      if (original.message !== next.message || next.spans.length !== original.spans.length + 1) {
        throw new Error("Choose a passage outside the existing highlights.");
      }
      changeScene({ ...line, M });
    } catch {
      setHighlightError("Choose a passage outside the existing highlights.");
    }
  }

  function clearPassageHighlights(line: Line) {
    try {
      changeScene({ ...line, M: escapeStoryMarkup(parseStoryMarkup(line.M).message), highlights: undefined });
    } catch {
      setHighlightError("Close the inline highlight markers in the scene text first.");
    }
  }

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setFailure("");
    setNotice("");
    try { await work(); }
    catch (caught) { setFailure(String(caught)); }
    finally { setBusy(false); }
  }

  function save() {
    return act(async () => {
      const { script } = await api<{ script: Script }>(path, {
        method: "PUT", body: JSON.stringify({ ...settings, musicDurationMs, ...draft, revision }),
      });
      setRevision(script.revision);
      data.setData((current) => current && { ...current, script });
      setSettings(storySettings(script));
      setDraft({ lines: script.lines, evidence: script.evidence ?? [] });
      setPreview(null);
      setReviewing(true);
      setDirty(false);
      setLinesEdited(false);
      setRequest(null);
      setAllowPlaceholders(false);
      setNotice(`Saved script revision ${script.revision}.`);
    });
  }

  function draftCast() {
    return act(async () => {
      const { draft } = await api<{ draft: Script }>(`${path}/cast`, {
        method: "POST", body: JSON.stringify({
          characterIds: selectedCast.map(({ id }) => id), musicFileId: settings.musicFileId, orientation: settings.orientation,
        }),
      });
      setDraft({ lines: draft.lines, evidence: draft.evidence ?? [] });
      setCaptionLine(0);
      setSettings({ ...settings, durationMs: draft.durationMs, coverMs: draft.coverMs });
      setDirty(true);
      setLinesEdited(true);
      setRequest(null);
    });
  }

  function loadDraft(draft: Script) {
    setDraft({ lines: draft.lines, evidence: draft.evidence ?? [] });
    setSettings(storySettings(draft));
    setCaptionLine(0);
    setHighlightError("");
    setDirty(true);
    setLinesEdited(true);
    setRequest(null);
  }

  async function timeEdit(script: unknown, keepCover = false) {
    const { draft } = await api<{ draft: Script }>(`${path}/prepare-edit`, {
      method: "POST", body: JSON.stringify({ ...settings, musicDurationMs, pacing, script, keepCover }),
    });
    return draft;
  }

  async function prepareEdit(script: unknown, keepCover = false) {
    const draft = await timeEdit(script, keepCover);
    loadDraft(draft);
    setNotice(`Director timed ${draft.lines.length} scenes for an estimated ${formatDirectorTime(draft.durationMs)}.`);
  }

  function downloadText(text: string, name: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function generateChronology() {
    setGeneratingChronology(true);
    setChronologyError("");
    setChronologyNotice("");
    try {
      const { draft, notices } = await api<{ draft: Script; notices: string[] }>(`${path}/recorded-draft`, {
        method: "POST", body: JSON.stringify({ fromMs: Number(recordingFrom), toMs: recordingTo ? Number(recordingTo) : null,
          orientation: settings.orientation }),
      });
      downloadText(JSON.stringify(draft, null, 2), `director-verbose-chronology-script-${contentId}.json`, "application/json");
      setGeneratedChronology(true);
      setChronologyNotice([`Generated ${draft.lines.length} script lines.`, ...notices].join(" "));
    } catch (caught) { setChronologyError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setGeneratingChronology(false); }
  }

  function render(range: StoryRange | null) {
    return act(async () => {
      const key = JSON.stringify({ revision, allowPlaceholders, narration, range });
      const id = request?.key === key ? request.id : crypto.randomUUID();
      setRequest({ id, key });
      await api<{ job: Job }>(jobsPath, {
        method: "POST", body: JSON.stringify({ requestId: id, contentId, revision, allowPlaceholders, narration, range }),
      });
      setRequest(null);
      await jobs.reload();
    });
  }

  return <>
    {recordingId != null && <section className="director-operation" aria-labelledby={`director-chronology-${contentId}`}>
      <h3 id={`director-chronology-${contentId}`}>Verbose Chronology Script</h3>
      <p className="director-status-note">Generate from the current sources. The recording range sets the backbone and each transcript keeps its source order.</p>
      <div className="director-actions">
        <label>Backbone start (ms)
          <input type="number" min={0} value={recordingFrom} disabled={generatingChronology}
            onChange={(event) => setRecordingFrom(event.target.value)} />
        </label>
        <label>Backbone end (ms)
          <input type="number" min={0} value={recordingTo} placeholder="End of recording" disabled={generatingChronology}
            onChange={(event) => setRecordingTo(event.target.value)} />
        </label>
      </div>
      <div className="director-actions">
        <button type="button" className="button" disabled={generatingChronology || data.loading}
          onClick={() => void generateChronology()}>{generatingChronology ? "Generating chronology…"
            : generatedChronology ? "Regenerate and download chronology" : "Generate and download chronology"}</button>
      </div>
      {editingPrompt != null && <fieldset>
        <legend>Editing prompt</legend>
        <label>Editing instructions
          <textarea className="director-story-json" rows={9} value={editingPrompt} onChange={(event) => {
            setCustomPrompt(event.target.value);
            localStorage.setItem(promptStorageKey, event.target.value);
            setPromptCopyStatus("");
          }} />
        </label>
        <p className="director-status-note">Changes to the prompt are saved in this browser.</p>
        <div className="director-actions">
          <button type="button" className="button button--quiet" disabled={!editingPrompt.trim()} onClick={async () => {
            try {
              await copyText(editingPrompt);
              setPromptCopyStatus("Editing prompt copied.");
            } catch { setPromptCopyStatus("Select the editing instructions and copy them manually."); }
          }}>Copy editing prompt</button>
          {customPrompt != null && <button type="button" className="button button--quiet" onClick={() => {
            setCustomPrompt(null);
            localStorage.removeItem(promptStorageKey);
            setPromptCopyStatus("");
          }}>Reset to default prompt</button>}
          {promptCopyStatus && <span role="status">{promptCopyStatus}</span>}
        </div>
      </fieldset>}
      {chronologyNotice && <p role="status">{chronologyNotice}</p>}
      {chronologyError && <p role="alert" className="inline-error">{chronologyError}</p>}
    </section>}
    <div className="object-editor-grid">
      <label>Orientation <select value={settings.orientation} disabled={busy} onChange={(event) => {
        change("orientation", event.target.value === "portrait" ? "portrait" : "landscape");
      }}><option value="landscape">Landscape (3:2)</option><option value="portrait">Portrait (2:3)</option></select></label>
      <label>Music track <select value={settings.musicFileId ?? ""} disabled={busy} onChange={(event) =>
        { change("musicFileId", event.target.value ? Number(event.target.value) : null);
          change("musicLoop", event.target.value ? "whole" : null); change("musicDurationMs", null); }}>
        <option value="">No music</option>
        {settings.musicFileId && !audio.some(({ fileId }) => fileId === settings.musicFileId) &&
          <option value={settings.musicFileId}>Detached music file</option>}
        {audio.map(({ fileId, title, filename }) => <option key={fileId} value={fileId}>{title || filename || `Audio #${fileId}`}</option>)}
      </select></label>
      {settings.musicFileId && <StoryMusicLoop key={settings.musicFileId} fileId={settings.musicFileId}
        path={path} value={settings.musicLoop} onChange={(loop) => change("musicLoop", loop)} disabled={busy}
        measureDuration={selectedMusicFile?.durationMs == null && settings.musicDurationMs == null}
        onDuration={(fileId, durationMs) => setMeasuredMusic({ fileId, durationMs })} />}
      <label>Runtime <DirectorTimeInput milliseconds={settings.durationMs} minimum={500} disabled={busy}
        onChange={(value) => { if (value != null) change("durationMs", value); }} /></label>
      <label>Cover time in script (ms) <input type="number" min={0} max={Math.max(0, settings.durationMs - 34)} step={1}
        value={settings.coverMs} disabled={busy} onChange={(event) => change("coverMs", Number(event.target.value))} /></label>
      {lines.some(({ caption }) => caption === "narration-2" || caption === mentionCaption) && <DirectorColorInput label="Narration word highlight color"
        value={settings.narrationHighlightColor} disabled={busy} onChange={(color) => change("narrationHighlightColor", color)} />}
    </div>
    <fieldset>
      <legend>Cut pacing</legend>
      <div className="object-editor-grid">
        {pacingFields.map(({ key, label, min, max }) => <label key={key}>{label}
          <input type="number" min={min} max={max} step={1} value={pacing[key] || ""} disabled={busy}
            onChange={(event) => change("pacing", { ...pacing, [key]: Number(event.target.value) })} />
        </label>)}
      </div>
      <p className="director-status-note">Code Rain and Linux Terminal scroll at the fast rate. Highlighted rows and chat messages get the slow rate.</p>
      <p className="director-status-note">Static reading sets the time for interaction cards, opening titles, and credits. Cuts use the first music mark within 350 ms after the desired cut.</p>
      {!settings.pacing && lines.length > 0 && <p className="director-status-note">Recalculate cut times to apply these defaults to this script.</p>}
      <button type="button" className="button button--quiet" disabled={busy || !lines.length}
        onClick={() => void act(() => prepareEdit({ ...draft, coverMs: settings.coverMs }, true))}>
        Recalculate cut times
      </button>
    </fieldset>
    {lines.length > 0 && <fieldset>
      <legend>Concurrent channels</legend>
      {overlayChannels.length ? <>
        <p className="director-status-note">Check a channel to scroll its livestream comments over the main video.</p>
        <div className="director-concurrent-channels">
          {overlayChannels.map((id) => <label key={id}>
            <input type="checkbox" checked={settings.concurrentChannels.includes(id)} disabled={busy} onChange={(event) =>
              change("concurrentChannels", event.target.checked ? [...settings.concurrentChannels, id]
                : settings.concurrentChannels.filter((channel) => channel !== id))} />
            <span>{channels.get(id)}</span>
          </label>)}
        </div>
      </> : <p className="director-status-note">Choose the Livestream Chat caption on a scene to make its channel available here.</p>}
    </fieldset>}
    <fieldset>
      <legend>Import script</legend>
      <label>Complete script JSON
        <textarea value={editorJson} rows={4} disabled={busy} className="director-story-json" onChange={(event) => setEditorJson(event.target.value)} />
      </label>
      <button type="button" className="button button--quiet" disabled={busy || !editorJson.trim() || linesEdited}
        onClick={() => void act(async () => {
          await prepareEdit(parseStoryPaste(editorJson));
          setEditorJson("");
        })}>Prepare script</button>
      {linesEdited && <p className="director-status-note">Save or discard scene edits before importing another script.</p>}
    </fieldset>
    <label><input type="checkbox" checked={settings.alternating} disabled={busy}
      onChange={(event) => change("alternating", event.target.checked)} /> Show an interaction card before each message</label>
    <fieldset>
      <legend>Cast draft · {selectedCast.length} selected</legend>
      <p>Paste a cast list into the Agent and ask it to save the characters to the storytelling registry. Then refresh the cast here.</p>
      <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={busy} onClick={() => void data.reload()}>Refresh cast</button>
        <button type="button" className="button button--quiet"
          disabled={busy || linesEdited || !selectedCast.length} onClick={() => void draftCast()}>
          Generate cast draft
        </button>
      </div>
      <CastPicker cast={cast} selected={selectedCast} disabled={busy}
        onAdd={(id) => setCastIds((current) => current.includes(id) ? current : [...current, id])}
        onRemove={(id) => setCastIds((current) => current.filter((entry) => entry !== id))} />
    </fieldset>
    {selection && <fieldset disabled={busy || revision == null}>
      <legend>Scene editor</legend>
      <label>Scene <select value={Math.min(captionLine, lines.length - 1)}
        onChange={(event) => { setCaptionLine(Number(event.target.value)); setHighlightError(""); }}>
        {lines.map((line, index) => <option key={line.timestamp} value={index}>
          {formatDirectorTime(line.timestamp)} · {line.M.replace(/\s+/gu, " ").slice(0, 90)}
        </option>)}
      </select></label>
      <label>Scene text
        <textarea key={selection.timestamp} ref={sceneText} className="director-story-text" rows={8} value={selection.M} readOnly={usesCapturedTiming}
          onChange={(event) => changeScene({ ...selection, M: event.target.value })} />
      </label>
      {sceneSource && <p className="director-status-note">
        Source · {sourceFile?.title || sourceFile?.filename || `File #${sceneSource.fileId}`}
        {sceneSource.ms == null ? "" : ` · ${formatDirectorTime(sceneSource.ms)}`}
        {sceneSource.line == null ? "" : ` · Transcript line ${sceneSource.line}`}
      </p>}
      {usesCapturedTiming && <p className="director-status-note">Edit captured words in the source transcript to preserve their timing.</p>}
      <div className="director-actions">
        <button type="button" className="button button--quiet" onClick={() => highlightSelection(selection)}>Highlight selected text</button>
        {(selection.M.includes("⟦") || Boolean(selection.highlights?.length)) && <button type="button" className="button button--quiet"
          onClick={() => clearPassageHighlights(selection)}>Clear passage highlights</button>}
        <label><input type="checkbox" checked={Boolean(selection.highlight)} onChange={(event) =>
          changeScene({ ...selection, highlight: event.target.checked || undefined })} /> Editorial highlight</label>
      </div>
      {highlightError && <p role="alert" className="inline-error">{highlightError}</p>}
      <div className="director-actions">
        <label>Sender <select value={selection.X} onChange={(event) => changeScene({ ...selection, X: event.target.value })}>
          {registryOptions(data.data?.characters, selection.X)}
        </select></label>
        <label>Receiver <select value={selection.Y} onChange={(event) => changeScene({ ...selection, Y: event.target.value })}>
          {registryOptions(data.data?.characters, selection.Y)}
        </select></label>
        <label>Language <select value={selection.L} onChange={(event) => changeScene({ ...selection, L: event.target.value })}>
          {registryOptions(data.data?.languages, selection.L)}
        </select></label>
        <label>Sender label <input value={selection.senderLabel ?? ""} maxLength={150} placeholder="Use character name"
          onChange={(event) => changeScene({ ...selection, senderLabel: event.target.value.trim() ? event.target.value : undefined })} /></label>
        <label>Channel <select value={selection.C} onChange={(event) => changeScene({ ...selection, C: event.target.value })}>
          {[...channels].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>Caption style <select value={selection.caption ?? ""} disabled={selection.audioRanges !== undefined} onChange={(event) => {
          const caption = event.target.value || undefined;
          changeScene({ ...selection, caption, textPace: isScrollingStoryCaption(caption) ? selection.textPace : undefined });
        }}>
          <option value="">Infer from script</option>
          {Object.entries(captions).map(([id, label]) => <option key={id} value={id}
            disabled={id === mentionCaption && !hasSpeechRange}>{label}</option>)}
        </select></label>
        {isScrollingStoryCaption(selection.caption) && <label>Scrolling pace
          <select value={selection.textPace ?? "fast"} onChange={(event) =>
            changeScene({ ...selection, textPace: event.target.value === "slow" ? "slow" : undefined })}>
            <option value="fast">Fast with slow highlights</option>
            <option value="slow">Slow throughout</option>
          </select>
        </label>}
      </div>
      {selection.caption === mentionCaption && <p className="director-status-note">Narration 3 plays the original audio for this scene. Confirm character links in the review below.</p>}
      {selection.audioRanges !== undefined && <p className="director-status-note">This scene uses explicit audio excerpts from the source recording.</p>}
    </fieldset>}
    <DirectorStoryMentions id={mentionReviewId} scenes={mentionScenes} characters={data.data?.characters ?? []} disabled={busy}
      onChange={(timestamp, mentions) => changeScenes((line) => line.timestamp === timestamp ? { ...line, mentions } : line)} />
    <div className="director-actions">
      <button type="button" className="button button--quiet" disabled={busy || !dirty || !lines.length || revision == null} onClick={() => void save()}>
        Save and preview script
      </button>
      {dirty && <button type="button" className="button button--quiet" disabled={busy} onClick={() => {
        const script = data.data?.script;
        setDraft({ lines: script?.lines ?? [], evidence: script?.evidence ?? [] });
        setCaptionLine(0);
        setHighlightError("");
        setSettings(script ? storySettings(script) : defaults);
        setDirty(false);
        setLinesEdited(false);
        setFailure("");
      }}>Discard draft edits</button>}
      {(data.error != null || failure) && <button type="button" className="button button--quiet" disabled={busy || dirty} onClick={() => {
        void act(async () => {
          const refreshed = await api<StoryDetails>(path);
          const script = refreshed.script;
          data.setData(refreshed);
          setRevision(script?.revision ?? 0);
          setDraft({ lines: script?.lines ?? [], evidence: script?.evidence ?? [] });
          setCaptionLine(0);
          setHighlightError("");
          setSettings(script ? storySettings(script) : defaults);
          setPreview(null);
          setReviewing(Boolean(script));
        });
      }}>Reload saved script</button>}
    </div>
    {preview && !dirty && <StoryPreview key={revision} preview={preview} musicId={musicId ?? null} orientation={settings.orientation}
      highlightColor={settings.narrationHighlightColor} />}
    {preview && preview.missing.length > 0 && <fieldset>
        <legend>Cast details needed</legend>
        {preview.missing.map((character) => <CharacterDetails key={`${character.id}:${character.revision}`} path={path}
          character={character} onSaved={(description) => {
            const previousIntro = character.name + (character.description ? `. ${character.description.slice(0, 1800)}` : "");
            const oldIntro = escapeStoryMarkup(previousIntro);
            const newIntro = escapeStoryMarkup(character.name + (description ? `. ${description.slice(0, 1800)}` : ""));
            setNotice("Character saved to the registry.");
            const matchesIntro = (line: Line) => line.C === "introduction" && line.X === character.id && (line.M === oldIntro || line.M === previousIntro);
            if (newIntro !== oldIntro && lines.some(matchesIntro)) {
              changeScenes((line) => matchesIntro(line) ? { ...line, M: newIntro } : line);
              setNotice("Character saved. Save the updated script to include this description in the narration.");
            }
            setAllowPlaceholders(false);
            void data.reload();
          }} />)}
    </fieldset>}
    {preview && !dirty && <>
      <p className="director-status-note">Soundtrack for this render · {musicLabel(musicId)}</p>
      {preview.missing.length > 0 && <label>
        <input type="checkbox" checked={allowPlaceholders} onChange={(event) => setAllowPlaceholders(event.target.checked)} />
        Use placeholders for missing cast details
      </label>}
      <div className="director-actions">
        {mentionScenes.length > 0 && <button type="button" className="button button--quiet" onClick={() => {
          const review = document.getElementById(mentionReviewId);
          review?.scrollIntoView({ block: "start" });
          review?.focus({ preventScroll: true });
        }}>Review character mentions</button>}
        <label><input type="checkbox" checked={narration} onChange={(event) => { setNarration(event.target.checked); setRequest(null); }} />
          Generate spoken narration</label>
        <button type="button" className="button button--quiet" disabled={busy || Boolean(renderStatus)}
          aria-describedby={renderStatus ? renderStatusId : undefined} onClick={() => void render(null)}>Render story MP4</button>
      </div>
      <p id={renderStatusId} role="status" className="director-status-note" hidden={!renderStatus}>{renderStatus}</p>
      <fieldset>
        <legend>Render a time range</legend>
        <div className="director-actions">
          <label>Start (ms) <input type="number" min={0} max={playbackMs - 500} value={rangeStart}
            onChange={(event) => setRangeStart(event.target.value)} /></label>
          <label>End (ms) <input type="number" min={500} max={playbackMs} value={rangeEnd}
            onChange={(event) => setRangeEnd(event.target.value)} /></label>
          <button type="button" className="button button--quiet" disabled={busy || Boolean(renderBlocker) || pending(range)
            || range.startMs < 0 || range.endMs > playbackMs || range.endMs - range.startMs < 500}
            aria-describedby={renderBlocker ? renderStatusId : undefined} onClick={() => void render(range)}>Render time range</button>
        </div>
      </fieldset>
    </>}
    {notice && <p role="status">{notice}</p>}
    {(failure || data.error != null || jobs.error != null) && <p role="alert" className="inline-error">{failure || String(data.error ?? jobs.error)}</p>}
    {jobs.data?.jobs.length ? <ul className="director-analysis-options">
      {jobs.data.jobs.map(({ id, revision: renderedRevision, status, error, outputFileId, coverFileId, musicFileId, range: renderedRange }) => <li key={id}>
        <span>Script revision {renderedRevision} · {status}{renderedRange &&
          ` · ${formatDirectorTime(renderedRange.startMs)}–${formatDirectorTime(renderedRange.endMs)}`}</span>
        {musicFileId !== undefined && <span>Soundtrack · {musicLabel(musicFileId)}</span>}
        {outputFileId && <>
          <a href={`/api/files/${outputFileId}/download`}>Download MP4</a>
          <video aria-label="Play rendered story" controls preload="none" src={`/api/files/${outputFileId}/preview`} />
        </>}
        {coverFileId && <a href={`/api/files/${coverFileId}/download`}>Download cover</a>}
        {error && <span className="inline-error">{error}</span>}
      </li>)}
    </ul> : null}
  </>;
}

function StoryMusicLoop({ path, fileId, value, disabled, measureDuration, onChange, onDuration }: {
  path: string; fileId: number; value: MusicLoop | null; disabled: boolean; onChange: (loop: MusicLoop | null) => void;
  measureDuration: boolean; onDuration: (fileId: number, durationMs: number) => void;
}) {
  const { data, error, loading, reload } = useApi<{
    types: { id: string; name: string }[]; marks: { id: string; type: string; ms: number }[];
  }>(`${path}/marks/${fileId}`);
  useEffect(() => {
    const refresh = (event: Event) => { if ((event as CustomEvent<number>).detail === fileId) void reload(); };
    window.addEventListener("director-marks-saved", refresh);
    window.addEventListener("director-marks-deleted", refresh);
    return () => {
      window.removeEventListener("director-marks-saved", refresh);
      window.removeEventListener("director-marks-deleted", refresh);
    };
  }, [fileId, reload]);
  const marks = data?.marks ?? [];
  const first = marks[0]?.ms ?? 0;
  const last = marks.at(-1)?.ms ?? 0;
  const labels = new Map(data?.types.map(({ id, name }) => [id, name]));
  const range = value && value !== "whole" ? value : null;
  function markOptions(current: number) {
    const choices = marks.map(({ id, type, ms }) =>
      <option key={id} value={ms}>{formatDirectorTime(ms)} · {labels.get(type) ?? "Music mark"}</option>);
    if (!marks.some(({ ms }) => ms === current)) {
      choices.unshift(<option key="saved-loop-point" value={current}>{formatDirectorTime(current)} · Saved loop point</option>);
    }
    return choices;
  }
  return <fieldset disabled={disabled}>
    <legend>Music loop</legend>
    <label>Music playback <select value={value === "whole" ? "whole" : range ? "range" : "once"} onChange={(event) => {
      const mode = event.target.value;
      onChange(mode === "range" ? { startMs: first, endMs: last } : mode === "whole" ? "whole" : null);
    }}>
      <option value="whole">Repeat whole track</option>
      <option value="once">Play once</option>
      <option value="range" disabled={!range && last - first < 34}>Loop a marked section</option>
    </select></label>
    {value === "whole" && <p className="director-status-note">Plays from the start of the song and repeats it as needed until the video ends.</p>}
    {value === "whole" && measureDuration && <audio hidden preload="metadata" src={`/api/files/${fileId}/preview`}
      onLoadedMetadata={(event) => {
        const durationMs = Math.round(event.currentTarget.duration * 1000);
        if (Number.isSafeInteger(durationMs) && durationMs >= 34 && durationMs <= 86_400_000) onDuration(fileId, durationMs);
      }} />}
    {range && <div className="director-actions">
      <label>Loop starts at <select value={range.startMs} onChange={(event) => onChange({ ...range, startMs: Number(event.target.value) })}>
        {markOptions(range.startMs)}
      </select></label>
      <label>Loop ends at <select value={range.endMs} onChange={(event) => onChange({ ...range, endMs: Number(event.target.value) })}>
        {markOptions(range.endMs)}
      </select></label>
    </div>}
    {loading && <p role="status">Loading music marks…</p>}
    {error != null ? <p className="inline-error" role="alert">{String(error)}</p>
      : range && <p className="director-status-note">Only the section between these two marks plays and repeats.</p>}
  </fieldset>;
}

function MentionNarrationPreview({ narration, elapsedMs, highlightColor }: {
  narration: NonNullable<Scene["recordedNarration"]>; elapsedMs: number; highlightColor: string;
}) {
  const phrases = useMemo(() => narrationPhrases(narration.words.pieces, narration.words.timings), [narration.words]);
  const phrase = phrases.findLast(({ startMs }) => startMs != null && startMs <= elapsedMs) ?? phrases[0];
  const active = narration.mentions.map((mention) => ({
    ...mention, opacity: mentionPopupOpacity(elapsedMs - mention.atMs),
  })).filter(({ opacity }) => opacity > 0);
  return <>
    {phrase && <p className="director-mention-caption">{phrase.pieces.map(({ text, offset, cues }) => <span key={offset}
      style={{ color: cues.some(({ startMs, endMs }) => startMs <= elapsedMs && elapsedMs < endMs) ? highlightColor : undefined }}>
      {markedTextPieces(text, active, offset).map((part, index) =>
        part.marked ? <mark key={index} style={{ color: highlightColor }}>{part.text}</mark> : part.text)}
    </span>)}</p>}
    {active.length > 0 && <div className="director-mention-popups">
      {active.map(({ start, opacity, character }) => <div key={start} style={{ opacity }}>
        {character.iconFileId && <img src={`/api/files/${character.iconFileId}/download`} alt="" />}
        <span>{character.name}</span>
      </div>)}
    </div>}
  </>;
}

function StoryPreview({ preview, musicId, orientation, highlightColor }: {
  preview: Preview; musicId: number | null; orientation: Settings["orientation"]; highlightColor: string;
}) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const duration = preview.scenes.at(-1)?.endMs ?? 0;
  const current = preview.scenes.findLast(({ startMs }) => startMs <= time) ?? preview.scenes[0];
  const showCard = current && time < current.startMs + (current.cardMs ?? 0);
  const presentations = useMemo(() => new Map(preview.scenes.map(({ line, caption }) =>
    [line.timestamp, storyCaptionPresentation(line, caption)])), [preview.scenes]);
  const presentation = current && presentations.get(current.line.timestamp);
  const elapsedMs = current ? time - current.startMs - (current.cardMs ?? 0) : 0;
  const agentStream = !showCard && current?.caption === "agent-stream";
  const agentText = useRef<HTMLParagraphElement>(null);
  const streamText = presentation && current?.caption === "agent-stream" ? (() => {
    const chunks = presentation.message.match(/\s*\S+\s*/gu) ?? [];
    return chunks.slice(0, Math.floor(chunks.length * Math.max(0, elapsedMs) / storyAgentRevealMs(presentation.message)) + 1).join("");
  })() : presentation?.message;
  useLayoutEffect(() => {
    if (agentStream) {
      const panel = agentText.current;
      if (panel) panel.scrollTop = panel.scrollHeight;
    }
  }, [agentStream, streamText]);
  const activeChat = (preview.overlays ?? []).filter(({ startMs, endMs }) => startMs <= time && time < endMs);
  const loop = preview.musicLoop;
  const audioPosition = (ms: number) => {
    if (loop) return (loop.startMs + ms % (loop.endMs - loop.startMs)) / 1000;
    const seconds = ms / 1000;
    const trackDuration = audio.current?.duration;
    return preview.repeatWholeMusic && trackDuration && Number.isFinite(trackDuration) ? seconds % trackDuration : seconds;
  };

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let previous = performance.now();
    function tick(now: number) {
      const delta = now - previous;
      previous = now;
      setTime((current) => Math.min(duration, current + delta));
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [duration, playing]);

  useEffect(() => {
    if (time >= duration && playing) {
      setPlaying(false);
      audio.current?.pause();
    }
  }, [time, duration, playing]);

  useEffect(() => {
    const player = audio.current;
    if (!loop || !playing || !player || !Number.isFinite(player.duration)) return;
    const position = (loop.startMs + time % (loop.endMs - loop.startMs)) / 1000;
    if (Math.abs(player.currentTime - position) > .1 || player.currentTime < loop.startMs / 1000
      || player.currentTime >= loop.endMs / 1000) player.currentTime = position;
  }, [loop, time, playing]);

  function seek(ms: number) {
    setTime(ms);
    if (audio.current && Number.isFinite(audio.current.duration)) {
      audio.current.currentTime = Math.min(audioPosition(ms), audio.current.duration);
    }
  }

  return <section aria-label="Story preview">
    <div className={agentStream ? "director-story-preview director-story-preview--agent" : "director-story-preview"} style={{ aspectRatio: orientation === "portrait" ? "2 / 3" : "3 / 2",
      position: "relative", overflow: "hidden", containerType: "inline-size" }}>
      {current && <>
        <strong>{showCard ? "Interaction" : agentStream ? current.sender.name : captions[current.caption]}</strong>
        {(showCard || current.caption === "interaction" || current.line.C === "introduction") && <span>
          {current.line.C === "introduction" ? current.sender.name : `${current.sender.name} → ${current.receiver.name} · ${current.language.name} · ${current.channel.name}`}
        </span>}
        {!showCard && !agentStream && current.caption !== "interaction" && current.line.C !== "introduction" && current.line.senderLabel &&
          <span>{current.sender.name}</span>}
        {!showCard && current.recordedNarration && <MentionNarrationPreview narration={current.recordedNarration}
          elapsedMs={elapsedMs} highlightColor={highlightColor} />}
        {!showCard && !current.recordedNarration && presentation && current.caption !== "livestream-chat" && <p ref={agentStream ? agentText : undefined}>{markedTextPieces(streamText ?? "", presentation.highlights)
          .map((part, index) => part.marked ? <mark key={index}>{part.text}</mark> : part.text)}</p>}
      </>}
      {[...activeChat, ...(!showCard && current?.caption === "livestream-chat" && presentation ? [{
        lane: 2, timestamp: current.line.timestamp, name: current.sender.name, message: presentation.message,
        startMs: current.startMs + (current.cardMs ?? 0), endMs: current.endMs,
      }] : [])].map(({ startMs, endMs, message, name, lane, timestamp }) => {
        const fraction = Math.max(0, Math.min(1, (time - startMs) / (endMs - startMs)));
        return <span key={timestamp} style={{ position: "absolute", top: `${8 + lane * 9}%`, left: "100%", width: "max-content",
          maxWidth: "82%", overflowWrap: "anywhere", transform: `translateX(calc(${-100 * fraction}cqw - ${100 * fraction}%))`,
          padding: "0.2em 0.45em", borderRadius: "0.4em", background: "#0b1223e6", color: "#fff", fontSize: "clamp(10px, 2.8cqw, 24px)" }}>
          <strong style={{ color: "#82e6ff" }}>{name}</strong> {message}
        </span>;
      })}
    </div>
    {musicId && <audio ref={audio} loop={Boolean(loop || preview.repeatWholeMusic)} preload="metadata" src={`/api/files/${musicId}/preview`} />}
    <div className="director-actions">
      <button type="button" className="button button--quiet" onClick={() => {
        if (playing) audio.current?.pause();
        else {
          if (time >= duration) seek(0);
          else seek(time);
          if (audio.current && !audio.current.ended) void audio.current.play().catch(() => {});
        }
        setPlaying(!playing);
      }}>{playing ? "Pause preview" : "Play cut preview"}</button>
      <label>Position <input type="range" min={0} max={duration} value={Math.round(time)} onChange={(event) => seek(Number(event.target.value))} /></label>
      <output>{formatDirectorTime(Math.round(time))}</output>
    </div>
    <div className="director-operation">
      <h4>Cut times</h4>
      <ol className="director-mark-list">
        {preview.scenes.map(({ line, startMs, caption }) => <li key={line.timestamp}>
          <button type="button" className="button button--quiet" onClick={() => seek(startMs)}>{formatDirectorTime(startMs)}</button>
          <span>{line.highlight || presentations.get(line.timestamp)?.highlights.length ? "Highlight · " : ""}{captions[caption]} · {presentations.get(line.timestamp)?.message.slice(0, 90)}</span>
          {line.timestamp !== startMs && <small>Music mark · from {formatDirectorTime(line.timestamp)}</small>}
        </li>)}
      </ol>
    </div>
    {Boolean(preview.overlays?.length) && <div className="director-operation">
      <h4>Concurrent comments · {preview.overlays?.length}</h4>
      <ol className="director-mark-list">{preview.overlays?.map(({ timestamp, startMs, name, message }) => <li key={timestamp}>
        <button type="button" className="button button--quiet" onClick={() => seek(startMs)}>{formatDirectorTime(startMs)}</button>
        <span>{name} · {message.slice(0, 90)}</span>
      </li>)}</ol>
    </div>}
  </section>;
}

function CharacterDetails({ path, character, onSaved }: { path: string; character: Character; onSaved: (description: string) => void }) {
  const [description, setDescription] = useState(character.description ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [iconFileId, setIconFileId] = useState(character.iconFileId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  return <form className="director-story-character-editor" onSubmit={(event) => {
    event.preventDefault();
    setBusy(true);
    setFailure("");
    void (async () => {
      try {
        let icon = iconFileId;
        if (file) {
          const upload = await uploadDirectorSource(file, "icon", {
            onProgress: () => {}, signal: new AbortController().signal,
          });
          icon = upload.fileId;
          setIconFileId(icon);
        }
        await api(`${path}/registry`, {
          method: "PUT", body: JSON.stringify({
            kind: "characters", entries: [{ id: character.id, revision: character.revision, description, iconFileId: icon }],
          }),
        });
        onSaved(description.trim());
      } catch (caught) { setFailure(String(caught)); }
      finally { setBusy(false); }
    })();
  }}>
    <strong>{character.name}</strong>
    <label>Description <textarea rows={2} maxLength={2000} value={description} disabled={busy}
      onChange={(event) => setDescription(event.target.value)} /></label>
    <div className="director-actions">
      <label>Icon <input type="file" accept=".svg,.png,.jpg,.jpeg,.webp" disabled={busy}
        onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      <label>Existing icon file ID <input type="number" min={1} value={iconFileId ?? ""} disabled={busy} onChange={(event) => {
        setIconFileId(event.target.value ? Number(event.target.value) : null);
      }} /></label>
      <button type="submit" className="button button--quiet" disabled={busy}>{busy ? "Saving…" : "Save character"}</button>
    </div>
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </form>;
}

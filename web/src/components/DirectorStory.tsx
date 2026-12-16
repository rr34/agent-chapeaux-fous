import { escapeStoryMarkup, markedTextPieces, storyCaptionPresentation, type StoryAudioRange, type StoryHighlight } from "../../../video/src/session-remotion/story-emphasis.mjs";
import { defaultStoryPacing, isScrollingStoryCaption, storyAgentRevealMs, storyCaptionStyles } from "../../../video/src/session-remotion/story-caption-spec.mjs";
import { defaultNarrationHighlight } from "../../../video/src/session-remotion/narration-settings.mjs";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { copyText } from "../clipboard";
import { useApi } from "../hooks";
import { uploadDirectorSource } from "../r2-multipart";
import { formatDirectorTime } from "../director-time";
import type { TimelineFile } from "./DirectorCleanup";

type Character = {
  id: string; name: string; description: string | null; aliases: string[];
  iconFileId: number | null; revision: number; archived: boolean; system: boolean;
};
type Line = { timestamp: number; X: string; M: string; Y: string; L: string; C: string; senderLabel?: string;
  caption?: string; textPace?: "slow"; highlight?: boolean; highlights?: StoryHighlight[]; audioRanges?: StoryAudioRange[] };
type MusicLoop = { startMs: number; endMs: number };
type Settings = { durationMs: number; coverMs: number; orientation: "landscape" | "portrait"; musicFileId: number | null;
  musicLoop: MusicLoop | null; narrationHighlightColor: string; alternating: boolean; pacing: typeof defaultStoryPacing | null;
  concurrentChannels: string[] };
type Script = Settings & { lines: Line[]; revision: number; evidence?: unknown[] };
type StoryDetails = { script: Script | null; characters: Character[]; channels?: Character[]; editingPrompt: string };
type Scene = {
  cardMs?: number; startMs: number; endMs: number; caption: string; line: Line;
  sender: Character; receiver: Character; language: { name: string }; channel: { name: string };
};
type ChatOverlay = { timestamp: number; message: string; name: string; lane: number; startMs: number; endMs: number };
type Preview = { scenes: Scene[]; missing: Character[]; musicRevision: number | null; musicLoop: MusicLoop | null;
  durationMs?: number; overlays?: ChatOverlay[] };
type StoryRange = { startMs: number; endMs: number };
type Job = { range: StoryRange | null; id: number; revision: number; status: string; error: string | null;
  outputFileId: number | null; coverFileId: number | null; musicFileId?: number | null };

const defaults: Settings = { durationMs: 10000, coverMs: 0, orientation: "landscape", musicFileId: null, musicLoop: null,
  narrationHighlightColor: defaultNarrationHighlight, alternating: false, pacing: null, concurrentChannels: [] };
const captions = storyCaptionStyles;
const promptStorageKey = "director-story-editing-prompt";
const pacingFields = [
  { key: "minimumCutMs", label: "Minimum cut time (ms)", min: 500, max: 480000 },
  { key: "fastCps", label: "Fast visual text (characters per second)", min: 1, max: 2000 },
  { key: "slowCps", label: "Slow visual text (characters per second)", min: 1, max: 2000 },
  { key: "readingWpm", label: "Static reading (words per minute)", min: 30, max: 1200 },
] as const;

function storySettings(script: Script): Settings {
  return { orientation: script.orientation, durationMs: script.durationMs, coverMs: script.coverMs ?? 0,
    musicFileId: script.musicFileId, musicLoop: script.musicLoop ?? null, alternating: Boolean(script.alternating),
    pacing: script.pacing ? { ...defaultStoryPacing, ...script.pacing } : null,
    concurrentChannels: script.concurrentChannels ?? [],
    narrationHighlightColor: script.narrationHighlightColor ?? defaultNarrationHighlight };
}

export function DirectorStory({ contentId, files, recordingId }: { contentId: number; files: TimelineFile[]; recordingId: number | null }) {
  const path = `/api/content-items/${contentId}/story`;
  const jobsPath = "/api/director/stories";
  const data = useApi<StoryDetails>(path);
  const jobs = useApi<{ configured: boolean; jobs: Job[] }>(`${jobsPath}?contentId=${contentId}`, 5000);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [settings, setSettings] = useState(defaults);
  const [lines, setLines] = useState("[]");
  const [evidence, setEvidence] = useState("[]");
  const [revision, setRevision] = useState<number | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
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
  const renderStatusId = useId();
  const editingPrompt = customPrompt ?? data.data?.editingPrompt;
  const pacing = settings.pacing ?? defaultStoryPacing;
  const musicId = data.data?.script?.musicFileId;
  const audio = files.filter(({ mediaKind, role }) => mediaKind === "audio" && role !== "extracted_audio");
  const musicLabel = (id?: number | null) => {
    if (!id) return "No music";
    const file = audio.find(({ fileId }) => fileId === id);
    return file?.title || file?.filename || `File #${id}`;
  };
  const cast = data.data?.characters.filter(({ archived, system }) => !archived && !system) ?? [];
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
  let editableLines: Line[] = [];
  try {
    const parsed = JSON.parse(lines) as unknown;
    if (Array.isArray(parsed) && parsed.every((line) => line && typeof line.M === "string")) editableLines = parsed;
  } catch { /* Keep the JSON editor available during incomplete edits. */ }
  const selection = editableLines[Math.min(captionLine, editableLines.length - 1)];
  const channels = new Map((data.data?.channels ?? []).filter(({ archived }) => !archived).map(({ id, name }) => [id, name]));
  if (!channels.has("livestream_chat")) channels.set("livestream_chat", "Livestream chat");
  for (const line of editableLines) if (!channels.has(line.C)) channels.set(line.C, line.C);
  const isLegacyLivestream = (line: Line) => line.C !== "livestream_chat" &&
    (line.X === "livestream_chatters" || Boolean(line.caption === "message" && line.senderLabel?.startsWith("@")));


  useEffect(() => {
    if (!data.data || revision != null) return;
    const script = data.data.script;
    setRevision(script?.revision ?? 0);
    if (script) {
      setLines(JSON.stringify(script.lines, null, 2));
      setSettings(storySettings(script));
      setEvidence(JSON.stringify(script.evidence ?? [], null, 2));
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
      const parsed = JSON.parse(lines) as unknown;
      const { script } = await api<{ script: Script }>(path, {
        method: "PUT", body: JSON.stringify({ ...settings, lines: parsed, evidence: JSON.parse(evidence), revision }),
      });
      setRevision(script.revision);
      data.setData((current) => current && { ...current, script });
      setSettings(storySettings(script));
      setLines(JSON.stringify(script.lines, null, 2));
      setEvidence(JSON.stringify(script.evidence ?? [], null, 2));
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
        method: "POST", body: JSON.stringify({ excluded, musicFileId: settings.musicFileId, orientation: settings.orientation }),
      });
      setLines(JSON.stringify(draft.lines, null, 2));
      setSettings({ ...settings, durationMs: draft.durationMs, coverMs: draft.coverMs });
      setEvidence("[]");
      setDirty(true);
      setLinesEdited(true);
      setRequest(null);
    });
  }

  function loadDraft(draft: Script) {
    setLines(JSON.stringify(draft.lines, null, 2));
    setEvidence(JSON.stringify(draft.evidence ?? [], null, 2));
    setSettings(storySettings(draft));
    setCaptionLine(0);
    setDirty(true);
    setLinesEdited(true);
    setRequest(null);
  }

  async function prepareEdit(script: unknown, keepCover = false) {
    const { draft } = await api<{ draft: Script }>(`${path}/prepare-edit`, {
      method: "POST", body: JSON.stringify({ ...settings, pacing, script, keepCover }),
    });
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
      {editingPrompt != null && <details>
        <summary>Editing prompt</summary>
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
      </details>}
      {chronologyNotice && <p role="status">{chronologyNotice}</p>}
      {chronologyError && <p role="alert" className="inline-error">{chronologyError}</p>}
    </section>}
    <details className="director-story" data-story-content={contentId}>
    <summary>Storytelling</summary>
    <div className="object-editor-grid">
      <label>Orientation <select value={settings.orientation} disabled={busy} onChange={(event) => {
        change("orientation", event.target.value === "portrait" ? "portrait" : "landscape");
      }}><option value="landscape">Landscape (3:2)</option><option value="portrait">Portrait (2:3)</option></select></label>
      <label>Music track <select value={settings.musicFileId ?? ""} disabled={busy} onChange={(event) =>
        { change("musicFileId", event.target.value ? Number(event.target.value) : null); change("musicLoop", null); }}>
        <option value="">No music</option>
        {settings.musicFileId && !audio.some(({ fileId }) => fileId === settings.musicFileId) &&
          <option value={settings.musicFileId}>Detached music file</option>}
        {audio.map(({ fileId, title, filename }) => <option key={fileId} value={fileId}>{title || filename || `Audio #${fileId}`}</option>)}
      </select></label>
      {settings.musicFileId && <StoryMusicLoop key={settings.musicFileId} fileId={settings.musicFileId}
        path={path} value={settings.musicLoop} onChange={(loop) => change("musicLoop", loop)} disabled={busy} />}
      <label>Runtime (ms) <input type="number" min={500} step={1} value={settings.durationMs} disabled={busy}
        onChange={(event) => change("durationMs", Number(event.target.value))} /></label>
      <label>Cover time in script (ms) <input type="number" min={0} max={Math.max(0, settings.durationMs - 34)} step={1}
        value={settings.coverMs} disabled={busy} onChange={(event) => change("coverMs", Number(event.target.value))} /></label>
      {lines.includes('"narration-2"') && <label>Narration 2 word highlight color
        <input type="color" value={settings.narrationHighlightColor} disabled={busy}
          onChange={(event) => change("narrationHighlightColor", event.target.value)} />
      </label>}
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
      {!settings.pacing && editableLines.length > 0 && <p className="director-status-note">Recalculate cut times to apply these defaults to this script.</p>}
      <button type="button" className="button button--quiet" disabled={busy || !editableLines.length}
        onClick={() => void act(() => prepareEdit({ lines: JSON.parse(lines), evidence: JSON.parse(evidence), coverMs: settings.coverMs }, true))}>
        Recalculate cut times
      </button>
    </fieldset>
    {editableLines.length > 0 && <details>
      <summary>Concurrent channels</summary>
      <p className="director-status-note">Checked channels scroll over the main video as comments.</p>
      {[...new Set(editableLines.map(({ C }) => C))].map((id) => <label key={id} className="director-story-character">
        <input type="checkbox" checked={settings.concurrentChannels.includes(id)} disabled={busy} onChange={(event) =>
          change("concurrentChannels", event.target.checked ? [...settings.concurrentChannels, id]
            : settings.concurrentChannels.filter((channel) => channel !== id))} /> {channels.get(id)}
      </label>)}
      {editableLines.some(isLegacyLivestream) && <button type="button" className="button button--quiet" disabled={busy} onClick={() => {
        setLines(JSON.stringify(editableLines.map((line) => isLegacyLivestream(line)
          ? { ...line, C: "livestream_chat", caption: "livestream-chat", textPace: undefined } : line), null, 2));
        change("concurrentChannels", [...new Set([...settings.concurrentChannels, "livestream_chat"])]);
        setLinesEdited(true);
      }}>Overlay existing livestream comments</button>}
    </details>}
    {recordingId != null && <details className="director-story-cast">
      <summary>Load editor’s script</summary>
      <label>Editor’s script JSON
        <textarea value={editorJson} rows={4} className="director-story-json" onChange={(event) => setEditorJson(event.target.value)} />
      </label>
      <button type="button" className="button button--quiet" disabled={busy || !editorJson.trim() || linesEdited}
        onClick={() => void act(async () => {
          await prepareEdit(JSON.parse(editorJson));
          setEditorJson("");
        })}>Prepare edited script</button>
    </details>}
    <label><input type="checkbox" checked={settings.alternating} disabled={busy}
      onChange={(event) => change("alternating", event.target.checked)} /> Show an interaction card before each message</label>
    <details className="director-story-cast">
      <summary>Cast draft · {cast.length - cast.filter(({ id }) => excluded.includes(id)).length} selected</summary>
      <p>Paste a cast list into the Agent and ask it to save the characters to the storytelling registry. Then refresh the cast here.</p>
      <div className="director-actions">
        <button type="button" className="button button--quiet" disabled={busy} onClick={() => void data.reload()}>Refresh cast</button>
        <button type="button" className="button button--quiet"
          disabled={busy || linesEdited || !cast.some(({ id }) => !excluded.includes(id))} onClick={() => void draftCast()}>
          Generate cast draft
        </button>
      </div>
      {cast.map((character) => <label key={character.id} className="director-story-character">
        <input type="checkbox" checked={!excluded.includes(character.id)} onChange={(event) => {
          setExcluded((current) => event.target.checked ? current.filter((id) => id !== character.id) : [...current, character.id]);
        }} /> {character.name}
        {(!character.description || !character.iconFileId) && <small> {(character.description ? ["icon"] : character.iconFileId
          ? ["description"] : ["icon", "description"]).join(" and ")} needed</small>}
      </label>)}
    </details>
    <label>Script lines (JSON)
      <textarea className="director-story-json" spellCheck={false} rows={12} value={lines} disabled={busy || revision == null}
        onChange={(event) => { setLines(event.target.value); setDirty(true); setLinesEdited(true); setRequest(null); }} />
    </label>
    {selection && <div className="director-actions">
      <label>Script line <select value={Math.min(captionLine, editableLines.length - 1)} disabled={busy}
        onChange={(event) => setCaptionLine(Number(event.target.value))}>
        {editableLines.map((line, index) => <option key={index} value={index}>{line.M.slice(0, 70)}</option>)}
      </select></label>
      <label>Sender label <input value={selection.senderLabel ?? ""} maxLength={150} disabled={busy}
        placeholder="Use character name" onChange={(event) => {
          const value = event.target.value;
          const next = { ...selection };
          if (value.trim()) next.senderLabel = value;
          else delete next.senderLabel;
          setLines(JSON.stringify(editableLines.map((line) => line === selection ? next : line), null, 2));
          setDirty(true); setLinesEdited(true); setRequest(null);
        }} /></label>
      <label>Channel <select value={selection.C} disabled={busy} onChange={(event) => {
        const next = { ...selection, C: event.target.value };
        setLines(JSON.stringify(editableLines.map((line) => line === selection ? next : line), null, 2));
        setDirty(true); setLinesEdited(true); setRequest(null);
      }}>
        {[...channels].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Caption style <select value={selection.caption ?? ""} disabled={busy} onChange={(event) => {
        const next = { ...selection };
        if (event.target.value) next.caption = event.target.value;
        else delete next.caption;
        if (!isScrollingStoryCaption(next.caption)) delete next.textPace;
        setLines(JSON.stringify(editableLines.map((line) => line === selection ? next : line), null, 2));
        setDirty(true); setLinesEdited(true); setRequest(null);
      }}>
        <option value="">Infer from script</option>
        {Object.entries(captions).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      {isScrollingStoryCaption(selection.caption) && <label>Scrolling pace
        <select value={selection.textPace ?? "fast"} disabled={busy} onChange={(event) => {
          const next = { ...selection };
          if (event.target.value === "slow") next.textPace = "slow";
          else delete next.textPace;
          setLines(JSON.stringify(editableLines.map((line) => line === selection ? next : line), null, 2));
          setDirty(true); setLinesEdited(true); setRequest(null);
        }}>
          <option value="fast">Fast with slow highlights</option>
          <option value="slow">Slow throughout</option>
        </select>
      </label>}
      <label><input type="checkbox" checked={Boolean(selection.highlight)} disabled={busy} onChange={(event) => {
        const next = { ...selection };
        if (event.target.checked) next.highlight = true;
        else delete next.highlight;
        setLines(JSON.stringify(editableLines.map((line) => line === selection ? next : line), null, 2));
        setDirty(true); setLinesEdited(true); setRequest(null);
      }} /> Editorial highlight</label>
    </div>}
    <p>Each line has an elapsed millisecond timestamp, sender (X), message (M), receiver (Y), language (L), and channel (C).
      Put <code>⟦</code> and <code>⟧</code> around text inside <code>M</code>. Recorded speech plays the marked words.
      Code and other captions visually emphasize the marked text.</p>
    <details>
      <summary>Script evidence</summary>
      <p>For a recorded interaction, reference a script timestamp, a kind (observed, inferred, authored or hypothetical),
        and an optional source with a file ID and elapsed milliseconds.</p>
      <textarea aria-label="Script evidence JSON" className="director-story-json" spellCheck={false} rows={5} value={evidence}
        disabled={busy} onChange={(event) => { setEvidence(event.target.value); setDirty(true); setLinesEdited(true); }} />
    </details>
    <div className="director-actions">
      <button type="button" className="button button--quiet" disabled={busy || !dirty || revision == null} onClick={() => void save()}>
        Save and preview script
      </button>
      {dirty && <button type="button" className="button button--quiet" disabled={busy} onClick={() => {
        const script = data.data?.script;
        setLines(JSON.stringify(script?.lines ?? [], null, 2));
        setEvidence(JSON.stringify(script?.evidence ?? [], null, 2));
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
          setLines(JSON.stringify(script?.lines ?? [], null, 2));
          setEvidence(JSON.stringify(script?.evidence ?? [], null, 2));
          setSettings(script ? storySettings(script) : defaults);
          setPreview(null);
          setReviewing(Boolean(script));
        });
      }}>Reload saved script</button>}
    </div>
    {preview && !dirty && <StoryPreview key={revision} preview={preview} musicId={musicId ?? null} orientation={settings.orientation} />}
    {preview && preview.missing.length > 0 && <fieldset>
        <legend>Cast details needed</legend>
        {preview.missing.map((character) => <CharacterDetails key={`${character.id}:${character.revision}`} path={path}
          character={character} onSaved={(description) => {
            const previousIntro = character.name + (character.description ? `. ${character.description.slice(0, 1800)}` : "");
            const oldIntro = escapeStoryMarkup(previousIntro);
            const newIntro = escapeStoryMarkup(character.name + (description ? `. ${description.slice(0, 1800)}` : ""));
            setNotice("Character saved to the registry.");
            try {
              const draft = JSON.parse(lines) as Line[];
              const matchesIntro = (line: Line) => line?.C === "introduction" && line.X === character.id && (line.M === oldIntro || line.M === previousIntro);
              if (newIntro !== oldIntro && Array.isArray(draft) && draft.some(matchesIntro)) {
                setLines(JSON.stringify(draft.map((line) => matchesIntro(line) ? { ...line, M: newIntro } : line), null, 2));
                setDirty(true);
                setLinesEdited(true);
                setNotice("Character saved. Save the updated script to include this description in the narration.");
              }
            } catch { /* A partially edited script remains available to the author. */ }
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
        <label><input type="checkbox" checked={narration} onChange={(event) => { setNarration(event.target.checked); setRequest(null); }} />
          Generate spoken narration</label>
        <button type="button" className="button button--quiet" disabled={busy || Boolean(renderStatus)}
          aria-describedby={renderStatus ? renderStatusId : undefined} onClick={() => void render(null)}>Render story MP4</button>
      </div>
      <p id={renderStatusId} role="status" className="director-status-note" hidden={!renderStatus}>{renderStatus}</p>
      <details>
        <summary>Render a time range</summary>
        <div className="director-actions">
          <label>Start (ms) <input type="number" min={0} max={playbackMs - 500} value={rangeStart}
            onChange={(event) => setRangeStart(event.target.value)} /></label>
          <label>End (ms) <input type="number" min={500} max={playbackMs} value={rangeEnd}
            onChange={(event) => setRangeEnd(event.target.value)} /></label>
          <button type="button" className="button button--quiet" disabled={busy || Boolean(renderBlocker) || pending(range)
            || range.startMs < 0 || range.endMs > playbackMs || range.endMs - range.startMs < 500}
            aria-describedby={renderBlocker ? renderStatusId : undefined} onClick={() => void render(range)}>Render time range</button>
        </div>
      </details>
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
          <details><summary>Play video</summary><video controls preload="none" src={`/api/files/${outputFileId}/preview`} /></details>
        </>}
        {coverFileId && <a href={`/api/files/${coverFileId}/download`}>Download cover</a>}
        {error && <span className="inline-error">{error}</span>}
      </li>)}
    </ul> : null}
    </details>
  </>;
}

function StoryMusicLoop({ path, fileId, value, disabled, onChange }: {
  path: string; fileId: number; value: MusicLoop | null; disabled: boolean; onChange: (loop: MusicLoop | null) => void;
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
  function markOptions(current: number) {
    return <>
      {!marks.some(({ ms }) => ms === current) && <option value={current}>{formatDirectorTime(current)} · Saved loop point</option>}
      {marks.map(({ id, type, ms }) => <option key={id} value={ms}>{formatDirectorTime(ms)} · {labels.get(type) ?? "Music mark"}</option>)}
    </>;
  }
  return <fieldset disabled={disabled}>
    <legend>Music loop</legend>
    <label><input type="checkbox" checked={value != null} disabled={!value && last - first < 34}
      onChange={(event) => onChange(event.target.checked ? { startMs: first, endMs: last } : null)} /> Repeat between marks</label>
    {value && <div className="director-actions">
      <label>Loop starts at <select value={value.startMs} onChange={(event) => onChange({ ...value, startMs: Number(event.target.value) })}>
        {markOptions(value.startMs)}
      </select></label>
      <label>Loop ends at <select value={value.endMs} onChange={(event) => onChange({ ...value, endMs: Number(event.target.value) })}>
        {markOptions(value.endMs)}
      </select></label>
    </div>}
    {loading && <p role="status">Loading music marks…</p>}
    {error != null ? <p className="inline-error" role="alert">{String(error)}</p>
      : !loading && (value ? <p className="director-status-note">Choose matching beats at both ends of the loop.</p>
        : last - first < 34 && <p className="director-status-note">Save two music marks to choose a loop.</p>)}
  </fieldset>;
}

function StoryPreview({ preview, musicId, orientation }: {
  preview: Preview; musicId: number | null; orientation: Settings["orientation"];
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
  const streamText = presentation && current?.caption === "agent-stream" ? (() => {
    const chunks = presentation.message.match(/\s*\S+\s*/gu) ?? [];
    return chunks.slice(0, Math.floor(chunks.length * Math.max(0, elapsedMs) / storyAgentRevealMs(presentation.message)) + 1).join("");
  })() : presentation?.message;
  const activeChat = (preview.overlays ?? []).filter(({ startMs, endMs }) => startMs <= time && time < endMs);
  const loop = preview.musicLoop;
  const audioPosition = (ms: number) => (loop
    ? loop.startMs + ms % (loop.endMs - loop.startMs) : ms) / 1000;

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
    <div className="director-story-preview" style={{ aspectRatio: orientation === "portrait" ? "2 / 3" : "3 / 2",
      position: "relative", overflow: "hidden", containerType: "inline-size" }}>
      {current && <>
        <strong>{showCard ? "Interaction" : captions[current.caption]}</strong>
        {(showCard || current.caption === "interaction" || current.line.C === "introduction") && <span>
          {current.line.C === "introduction" ? current.sender.name : `${current.sender.name} → ${current.receiver.name} · ${current.language.name} · ${current.channel.name}`}
        </span>}
        {!showCard && current.caption !== "interaction" && current.line.C !== "introduction" && current.line.senderLabel &&
          <span>{current.sender.name}</span>}
        {!showCard && presentation && current.caption !== "livestream-chat" && <p>{markedTextPieces(streamText ?? "", presentation.highlights)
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
    {musicId && <audio ref={audio} loop={Boolean(loop)} preload="metadata" src={`/api/files/${musicId}/preview`} />}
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
    <details>
      <summary>Cut times</summary>
      <ol className="director-mark-list">
        {preview.scenes.map(({ line, startMs, caption }) => <li key={line.timestamp}>
          <button type="button" className="button button--quiet" onClick={() => seek(startMs)}>{formatDirectorTime(startMs)}</button>
          <span>{line.highlight || presentations.get(line.timestamp)?.highlights.length ? "Highlight · " : ""}{captions[caption]} · {presentations.get(line.timestamp)?.message.slice(0, 90)}</span>
          {line.timestamp !== startMs && <small>Music mark · from {formatDirectorTime(line.timestamp)}</small>}
        </li>)}
      </ol>
    </details>
    {Boolean(preview.overlays?.length) && <details>
      <summary>Concurrent comments · {preview.overlays?.length}</summary>
      <ol className="director-mark-list">{preview.overlays?.map(({ timestamp, startMs, name, message }) => <li key={timestamp}>
        <button type="button" className="button button--quiet" onClick={() => seek(startMs)}>{formatDirectorTime(startMs)}</button>
        <span>{name} · {message.slice(0, 90)}</span>
      </li>)}</ol>
    </details>}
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

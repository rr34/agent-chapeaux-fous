import { useEffect, useRef, useState, type PointerEvent } from "react";
import { keyboardClock, type Anchor } from "../../../src/director-keyboard-clock.mjs";
import { api } from "../api";
import { useApi } from "../hooks";
import { DirectorRow, type DirectorTrack } from "./DirectorMetadata";
import type { VideoActivity } from "./DirectorExtraction";
import { DirectorSpeechTranscript } from "./DirectorSpeechTranscript";
import { DirectorShort, type ShortRange } from "./DirectorShort";

type KeyboardAlignment = { trackId: number; recordingFileId: number; trackRevision?: number; first: Anchor; last: Anchor; intermediate?: Anchor[] };
type SyncPointInput = { id: string; keyboard: string; recording: string };
type Evidence = { trackId: number; trackRevision?: number; kind: string; method: "matched" | "inferred"; sourceUs: number };
type Placement = { line: number; endLine: number; excerpt?: string; sourceUs: number | null; evidence: Evidence | null; reviewed: boolean };
type Transcript = { trackId: number; revision: number; placements: Placement[] };
export type CleanupState = {
  keyboard?: KeyboardAlignment;
  cleanup?: { version: 1; recordingFileId: number; durationUs: number; transcripts: Transcript[] };
};
export type TimelineFile = {
  fileId: number; title?: string | null; filename: string | null; sourceOffsetMs: number | null; durationMs: number | null;
};
type Range = [number, number];
type Lane = { key: string; label: string; ranges: Range[]; aligned: boolean; coverage?: Range };
type Activity = {
  id: number; revision: number; ranges: Range[]; startUs: number | null; endUs: number | null; lastUs: number | null;
  recording: { fileId: number; audioStartMs: number } | null;
};
type TrackView = {
  activity: Activity; blocks: Pick<Placement, "line" | "endLine" | "excerpt">[];
};
type TapMatch = Anchor & { score: number };
type SyncJob = {
  id: number; status: string; error: string | null; trackId: number; trackRevision: number; sourceFileId: number;
  sourceDurationMs: number | null; matches: { first: TapMatch[]; last: TapMatch[]; checks?: TapMatch[] } | null;
};
const syncUrl = "/api/director/keyboard-sync";
const pendingStatus = new Set(["queued", "preparing", "rendering"]);
const usPerSecond = 1_000_000;
const anchorLabels = ["First tap in capture", "First tap in recording", "Last tap in capture", "Last tap in recording"];
const seconds = (value: number) => `${(value / usPerSecond).toFixed(3)} s`;
const failureMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

function anchorInputs(alignment?: KeyboardAlignment) {
  return alignment
    ? [alignment.first.keyboardUs, alignment.first.sourceUs, alignment.last.keyboardUs, alignment.last.sourceUs].map((time) => String(time / usPerSecond))
    : ["", "", "", ""];
}

function intermediateInputs(alignment?: KeyboardAlignment): SyncPointInput[] {
  return (alignment?.intermediate ?? []).map(({ keyboardUs, sourceUs }, index) => ({
    id: String(index), keyboard: String(keyboardUs / usPerSecond), recording: String(sourceUs / usPerSecond),
  }));
}

function sameSyncPoint(left: Anchor, right: Anchor) {
  return left.keyboardUs === right.keyboardUs && left.sourceUs === right.sourceUs;
}

export function DirectorCleanup({ contentId, recordingId, files, tracks, saved, syncEnabled, extractionEnabled, videoActivity, keyboardId, onKeyboardChange, busy, onSave, onReload, onTracksSaved, deletedTrackId }: {
  contentId: number; recordingId: number | null; files: TimelineFile[]; tracks: DirectorTrack[]; saved?: CleanupState;
  syncEnabled: boolean; extractionEnabled: boolean; keyboardId: number | null;
  videoActivity: VideoActivity | null;
  onKeyboardChange: (value: number | null) => void; busy: boolean; onSave: (values: CleanupState, scope: "keyboard" | "cleanup") => Promise<void>; onReload: () => void; onTracksSaved: () => Promise<void>; deletedTrackId: number | null;
}) {
  const alignment = saved?.keyboard?.recordingFileId === recordingId ? saved?.keyboard : undefined;
  const keyboardTracks = tracks.filter((track) => track.kind === "keyboard");
  const transcriptTracks = tracks.filter((track) => track.kind === "chat" || track.kind === "terminal");
  const keyboard = keyboardTracks.find((track) => track.id === keyboardId);
  const [anchors, setAnchors] = useState(anchorInputs(alignment));
  const [intermediate, setIntermediate] = useState(() => intermediateInputs(alignment));
  const [detectedDuration, setDetectedDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [shortRange, setShortRange] = useState<ShortRange>([null, null]);
  const [minimumStillSeconds, setMinimumStillSeconds] = useState("60");
  const [stillLimit, setStillLimit] = useState(20);
  const video = useRef<HTMLVideoElement>(null);
  const pendingSeek = useRef<number | null>(null);
  const previewEnd = useRef<number | null>(null);
  const [activities, setActivities] = useState<Record<number, Activity>>({});
  const [activityFailure, setActivityFailure] = useState("");
  const [transcriptId, setTranscriptId] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, Transcript>>({});
  const [failure, setFailure] = useState("");
  const [message, setMessage] = useState("");
  const [matching, setMatching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [syncFailure, setSyncFailure] = useState("");
  const requestId = useRef<{ key: string; id: string } | null>(null);
  const base = `/api/content-items/${contentId}/director-cleanup`;
  const syncInExtraction = syncEnabled && extractionEnabled;
  const jobList = useApi<{ configured: boolean; jobs: SyncJob[] }>(
    recordingId && keyboardTracks.length ? `${syncUrl}?contentId=${contentId}` : null, syncInExtraction ? 8000 : 0,
  );
  const latest = jobList.data?.jobs.find((job) => job.sourceFileId === recordingId && job.trackId === keyboardId
    && job.trackRevision === keyboard?.revision);
  const pending = jobList.data?.jobs.find((job) => pendingStatus.has(job.status));
  const pendingId = pending?.id;
  const updateJobs = jobList.setData;
  const transcript = transcriptTracks.find(({ id }) => id === transcriptId);
  const transcriptRevision = transcript?.revision;
  const view = useApi<TrackView>(transcript ? `${base}/${transcript.id}?revision=${transcriptRevision}` : null);
  const active = files.find((file) => file.fileId === recordingId);
  const videoScan = videoActivity?.sourceFileId === recordingId ? videoActivity : null;
  const duration = (active?.durationMs ?? (detectedDuration || latest?.sourceDurationMs || 0)) * 1000;
  const savedTranscripts: Transcript[] = saved?.cleanup && saved.cleanup.recordingFileId === recordingId ? saved.cleanup.transcripts : [];
  const stored = savedTranscripts.find(({ trackId, revision }) => trackId === transcriptId && revision === transcriptRevision);
  const draft = drafts[transcriptId]?.revision === transcriptRevision ? drafts[transcriptId] : stored;
  const activityKey = tracks.filter(({ kind }) => kind === "speech" || kind === "keyboard")
    .map(({ id, revision }) => `${id}:${revision}`).join(",");
  const [firstKeyboard, firstSource, lastKeyboard, lastSource] = anchors.map((time) => Math.round(Number(time) * usPerSecond));
  const intermediatePoints = intermediate.map(({ keyboard, recording }) => ({
    keyboardUs: keyboard.trim() ? Math.round(Number(keyboard) * usPerSecond) : NaN,
    sourceUs: recording.trim() ? Math.round(Number(recording) * usPerSecond) : NaN,
  })).sort((a, b) => a.keyboardUs - b.keyboardUs);
  const orderedIntermediate = intermediatePoints.every(({ keyboardUs, sourceUs }, index) =>
    Number.isSafeInteger(keyboardUs) && Number.isSafeInteger(sourceUs)
    && keyboardUs > (intermediatePoints[index - 1]?.keyboardUs ?? firstKeyboard) && keyboardUs < lastKeyboard
    && sourceUs > (intermediatePoints[index - 1]?.sourceUs ?? firstSource) && sourceUs < lastSource);
  const validAnchors = Boolean(keyboard && recordingId && anchors.every((time) => time.trim())
    && [firstKeyboard, firstSource, lastKeyboard, lastSource].every((time) => Number.isSafeInteger(time) && time >= 0)
    && lastKeyboard > firstKeyboard && lastSource > firstSource && (!duration || lastSource <= duration));
  const draftAlignment: KeyboardAlignment | undefined = validAnchors && orderedIntermediate && keyboard && recordingId ? {
    trackId: keyboard.id, trackRevision: keyboard.timingRevision ?? keyboard.revision, recordingFileId: recordingId,
    first: { keyboardUs: firstKeyboard, sourceUs: firstSource }, last: { keyboardUs: lastKeyboard, sourceUs: lastSource },
    ...(intermediatePoints.length > 0 && { intermediate: intermediatePoints }),
  } : undefined;
  const currentAlignment = alignment && (alignment.trackRevision == null
    || keyboardTracks.some((track) => track.id === alignment.trackId && (track.timingRevision ?? track.revision) === alignment.trackRevision)) ? alignment : undefined;
  const draftClock = draftAlignment && keyboardClock(draftAlignment);
  const savedClock = currentAlignment && keyboardClock(currentAlignment);
  const savedIntermediate = currentAlignment?.intermediate ?? [];
  const alignmentSaved = Boolean(draftAlignment && currentAlignment?.trackId === draftAlignment.trackId
    && sameSyncPoint(currentAlignment.first, draftAlignment.first) && sameSyncPoint(currentAlignment.last, draftAlignment.last)
    && intermediatePoints.length === savedIntermediate.length
    && intermediatePoints.every((point, index) => sameSyncPoint(point, savedIntermediate[index])));
  const keyboardActivity = keyboardId == null ? undefined : activities[keyboardId];
  const captureStart = draftClock && keyboardActivity?.startUs != null ? draftClock.at(keyboardActivity.startUs) : null;
  const captureEnd = draftClock && keyboardActivity?.endUs != null ? draftClock.at(keyboardActivity.endUs) : null;
  const drift = draftClock ? (draftClock.rate - 1) * 1e6 : null;

  useEffect(() => {
    if (keyboardTracks.some(({ id }) => id === keyboardId)) return;
    const next = keyboardTracks.find(({ id }) => id === alignment?.trackId)?.id ?? keyboardTracks[0]?.id ?? null;
    if (next === keyboardId) return;
    onKeyboardChange(next);
    const selectedAlignment = alignment?.trackId === next ? alignment : undefined;
    setAnchors(anchorInputs(selectedAlignment));
    setIntermediate(intermediateInputs(selectedAlignment));
  }, [alignment, keyboardId, keyboardTracks, onKeyboardChange]);

  useEffect(() => {
    if (deletedTrackId == null) return;
    setTranscriptId((selected) => selected === deletedTrackId ? 0 : selected);
    setDrafts((current) => Object.fromEntries(Object.values(current)
      .filter(({ trackId }) => trackId !== deletedTrackId)
      .map((track) => [track.trackId, { ...track, placements: track.placements.map((entry) =>
        entry.evidence?.trackId === deletedTrackId ? { ...entry, evidence: null, sourceUs: entry.reviewed ? entry.sourceUs : null } : entry,
      ) }])));
  }, [deletedTrackId]);
  useEffect(() => {
    if (!activityKey) return;
    const controller = new AbortController();
    // Limit simultaneous track reads while keeping each track's independent clock.
    const load = async () => {
      const ids = activityKey.split(",").map((entry) => entry.split(":")[0]);
      for (let index = 0; index < ids.length && !controller.signal.aborted; index += 6) {
        const batch = await Promise.allSettled(ids.slice(index, index + 6).map((id) =>
          api<TrackView>(`${base}/${id}`, { signal: controller.signal })));
        if (controller.signal.aborted) return;
        setActivities((previous) => ({ ...previous, ...Object.fromEntries(batch.flatMap((result) =>
          result.status === "fulfilled" ? [[result.value.activity.id, result.value.activity]] : [])) }));
        if (batch.some((result) => result.status === "rejected")) setActivityFailure("Some track activity could not be loaded.");
      }
    };
    setActivityFailure("");
    void load();
    return () => controller.abort();
  }, [activityKey, base]);

  useEffect(() => {
    if (!pendingId) return;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const { job } = await api<{ job: SyncJob }>(`${syncUrl}/${pendingId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        updateJobs((data) => data && { ...data, jobs: data.jobs.map((old) => old.id === job.id ? job : old) });
        if (!pendingStatus.has(job.status)) return;
      } catch (error) {
        if (controller.signal.aborted) return;
        setSyncFailure(failureMessage(error));
      }
      timer = window.setTimeout(() => void poll(), 6000);
    };
    timer = window.setTimeout(() => void poll(), 2500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pendingId, updateJobs]);

  function seek(us: number) {
    if (!video.current) return;
    previewEnd.current = null;
    const time = Math.max(0, duration > 0 ? Math.min(duration, us) : us) / usPerSecond;
    if (video.current.readyState > 0) video.current.currentTime = time;
    else { pendingSeek.current = time; video.current.load(); }
    setPosition(time * usPerSecond);
  }

  function seekForReview(us: number) {
    seek(us);
    const player = video.current;
    if (player) {
      const rect = player.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) player.scrollIntoView({ block: "center" });
    }
  }

  async function playShort(start: number, end: number) {
    const player = video.current;
    if (!player) throw new Error("The original recording is unavailable.");
    seekForReview(start);
    previewEnd.current = end;
    try { await player.play(); }
    catch (error) { previewEnd.current = null; throw error; }
  }

  async function detect() {
    if (!keyboard || !recordingId || pending || submitting) return;
    setSyncFailure("");
    setSubmitting(true);
    const key = `${recordingId}:${keyboard.id}:${keyboard.revision}`;
    if (requestId.current?.key !== key) requestId.current = { key, id: crypto.randomUUID() };
    try {
      const { job } = await api<{ job: SyncJob }>(syncUrl, {
        method: "POST", body: JSON.stringify({ requestId: requestId.current.id, contentId, sourceFileId: recordingId, trackId: keyboard.id }),
      });
      requestId.current = null;
      updateJobs((data) => data && { ...data, jobs: [job, ...data.jobs.filter(({ id }) => id !== job.id)] });
    } catch (error) { setSyncFailure(failureMessage(error)); }
    finally { setSubmitting(false); }
  }

  function addIntermediate(match?: Anchor) {
    const point = {
      id: crypto.randomUUID(),
      keyboard: match ? String(match.keyboardUs / usPerSecond) : "",
      recording: match ? String(match.sourceUs / usPerSecond) : "",
    };
    setIntermediate((values) => values.length < 32 ? [...values, point] : values);
  }

  function draftFor(blocks: TrackView["blocks"], previous = draft): Placement[] {
    return blocks.map((entry) => ({
      ...entry, sourceUs: null, evidence: null, reviewed: false,
      ...previous?.placements.find(({ line }) => line === entry.line),
    }));
  }

  const placements = view.data?.activity.id === transcriptId && view.data.activity.revision === transcriptRevision
    ? draftFor(view.data.blocks) : [];

  async function suggest(ai: boolean) {
    if (!transcript || !duration || matching) return;
    setFailure("");
    setMessage("");
    setMatching(true);
    try {
      const result = await api<{ revision: number; placements: Placement[] }>(`${base}/${transcript.id}`, {
        method: "POST", body: JSON.stringify({ ai, durationMs: Math.round(duration / 1000) }),
      });
      if (result.revision !== transcript.revision) throw new Error("The source text changed. Reload the track before matching.");
      const revised = result.placements.map((entry) => {
        const approved = draft?.placements.find(({ line, reviewed, evidence }) => line === entry.line && reviewed
          && (evidence?.trackRevision == null || tracks.some((track) => track.id === evidence.trackId && track.revision === evidence.trackRevision)));
        return approved ? { ...entry, ...approved } : entry;
      });
      let floor = 0;
      for (const [index, entry] of revised.entries()) {
        const ceiling = revised.slice(index + 1).find(({ reviewed }) => reviewed)?.sourceUs ?? duration;
        if (entry.sourceUs == null) continue;
        if (!entry.reviewed && (entry.sourceUs < floor || entry.sourceUs > ceiling)) {
          entry.sourceUs = null;
          entry.evidence = null;
        } else floor = entry.sourceUs;
      }
      setDrafts((current) => ({ ...current, [transcript.id]: { trackId: transcript.id, revision: result.revision, placements: revised } }));
      setMessage(`${revised.filter((entry) => entry.sourceUs != null).length} of ${revised.length} blocks placed. Review the suggested times before saving.`);
    } catch (error) { setFailure(failureMessage(error)); }
    finally { setMatching(false); }
  }

  function editPlacement(line: number, changes: Partial<Placement>) {
    if (!transcript) return;
    const updated = placements.map((entry) => entry.line === line ? { ...entry, ...changes } : entry);
    setDrafts((current) => ({ ...current, [transcript.id]: { trackId: transcript.id, revision: transcript.revision, placements: updated } }));
  }

  async function save(keyboardOnly: boolean) {
    if (!duration || !recordingId || busy) return;
    setFailure("");
    setMessage("");
    const current = Object.fromEntries(transcriptTracks.map(({ id, revision }) => [id, revision]));
    try {
      if (keyboardOnly) {
        await onSave({ keyboard: draftAlignment }, "keyboard");
        setMessage("Keyboard alignment saved.");
        return;
      }
      const transcripts = Object.values(shownTranscripts).filter(({ trackId, revision }) => current[trackId] === revision).map((track) => ({
        ...track, placements: track.placements.map(({ line, endLine, sourceUs, evidence, reviewed }) =>
          ({ line, endLine, sourceUs, evidence, reviewed })),
      }));
      await onSave({ cleanup: { version: 1, recordingFileId: recordingId, durationUs: duration, transcripts } }, "cleanup");
      setDrafts({});
      setMessage("Cleanup timeline saved.");
    } catch (error) { setFailure(failureMessage(error)); }
  }

  const lanes: Lane[] = files.map((file) => {
    const offset = file.fileId === recordingId ? 0 : file.sourceOffsetMs == null ? null : file.sourceOffsetMs * 1000;
    const length = file.fileId === recordingId ? duration : (file.durationMs ?? 0) * 1000;
    const displayName = file.title && file.title !== file.filename ? file.title : null;
    return { key: `file:${file.fileId}`, label: displayName ?? (file.fileId === recordingId ? "Main source video" : file.filename ?? `File #${file.fileId}`),
      ranges: offset != null && length > 0 ? [[offset, offset + length] as Range] : [], aligned: offset != null };
  });
  const stillRanges = videoScan?.stillRangesMs
    .filter(([start, end]) => end - start >= Math.max(5, Number(minimumStillSeconds) || 60) * 1000)
    .map(([start, end]): Range => [start * 1000, end * 1000]) ?? [];
  if (videoScan) lanes.push({ key: "video-activity", label: videoScan.crop ? "Little change in crop" : "Little change in full frame",
    ranges: stillRanges, aligned: true, coverage: [videoScan.coverageMs[0] * 1000, videoScan.coverageMs[1] * 1000] });
  const shownTranscripts: Record<number, Transcript> = { ...Object.fromEntries(savedTranscripts.map((track) => [track.trackId, track])), ...drafts };
  const speechTracks: { track: DirectorTrack; offsetMs: number }[] = [];
  for (const track of tracks) {
    const storedActivity = activities[track.id];
    const activity = storedActivity?.revision === track.revision ? storedActivity : undefined;
    const placements = shownTranscripts[track.id];
    let offset: ((time: number) => number) | null = null;
    let ranges: Range[] = [];
    let coverage: Range | undefined;
    if (track.kind === "keyboard") {
      if (draftAlignment?.trackId === track.id && draftClock) offset = draftClock.at;
      else if (currentAlignment?.trackId === track.id && savedClock) offset = savedClock.at;
    }
    const audio = files.find((file) => file.fileId === track.fileId);
    const provenance = storedActivity?.recording;
    const audioOffset = provenance
      ? (provenance.fileId === recordingId ? provenance.audioStartMs : null)
      : audio?.sourceOffsetMs;
    if (track.kind === "speech" && audioOffset != null) {
      offset = (time) => time + audioOffset * 1000;
      speechTracks.push({ track, offsetMs: audioOffset });
    }
    if (offset && activity) {
      const align = offset;
      ranges = activity.ranges.map(([start, end]) => [align(start), align(end)]);
      if (activity.startUs != null && activity.endUs != null) coverage = [align(activity.startUs), align(activity.endUs)];
    }
    if (placements?.revision === track.revision) {
      ranges = placements.placements.flatMap(({ sourceUs }) => sourceUs == null ? [] : [[sourceUs, sourceUs] as Range]);
    }
    lanes.push({ key: `track:${track.id}`, label: track.label, ranges, coverage, aligned: Boolean(offset || ranges.length) });
  }

  return <>
    {(keyboardTracks.length > 0 || syncEnabled) && <DirectorRow title="Keyboard synchronization">
      <label>Keyboard capture<select value={keyboardId || ""} onChange={(event) => {
        const id = Number(event.target.value);
        onKeyboardChange(id || null);
        const selectedAlignment = alignment?.trackId === id ? alignment : undefined;
        setAnchors(anchorInputs(selectedAlignment));
        setIntermediate(intermediateInputs(selectedAlignment));
        setSyncFailure("");
      }}>
        <option value="">Choose a keyboard capture</option>
        {keyboardTracks.map((track) => <option key={track.id} value={track.id}>{track.label}</option>)}
      </select></label>
      {!keyboardTracks.length && <p className="object-editor-note">Import a keyboard capture under Text sources or extract an attached keyboard log above.</p>}
      {keyboard && !recordingId && <p className="object-editor-note">Attach a video under Video sources to align this capture.</p>}
      {keyboard && recordingId && <div className="director-actions">
        {!syncInExtraction && <button className="button" type="button" disabled={jobList.data?.configured !== true || Boolean(pending) || submitting}
          onClick={() => void detect()}>{pending || submitting ? "Finding tap patterns…" : "Find tap patterns on RunPod"}</button>}
        {syncInExtraction && <span>{pending ? "Finding tap patterns…" : "Run media extraction above to find tap patterns in the same pass."}</span>}
        {jobList.data?.configured === false && !syncInExtraction && <span>RunPod is unavailable. Enter the tap times manually.</span>}
      </div>}
      {syncFailure && <p className="inline-error" role="alert">{syncFailure}</p>}
      {jobList.error != null && <p className="inline-error" role="alert">{String(jobList.error)}</p>}
      {latest?.error && <p className="inline-error" role="alert">{latest.error}</p>}
      {latest?.matches && (["first", "last"] as const).map((edge, index) => <div key={edge}>
        <strong>{index === 0 ? "Start" : "End"} candidates</strong>
        {!latest.matches?.[edge].length && <p>No match found. Enter the tap times manually.</p>}
        {latest.matches?.[edge].map((match) => <div className="director-actions" key={`${match.keyboardUs}:${match.sourceUs}`}>
          <button className="button button--quiet" type="button" onClick={() => seekForReview(match.sourceUs)}>Seek to {seconds(match.sourceUs)}</button>
          <button className="button button--quiet" type="button" onClick={() => setAnchors((values) =>
            values.map((value, slot) => slot === index * 2 ? String(match.keyboardUs / usPerSecond)
              : slot === index * 2 + 1 ? String(match.sourceUs / usPerSecond) : value))}>
            Use tap from {seconds(match.keyboardUs)} in capture (match score {Math.round(match.score * 100)}%)
          </button>
        </div>)}
      </div>)}
      {latest?.matches?.checks?.map((match) => <div className="director-actions" key={match.keyboardUs}>
        <button className="button button--quiet" type="button" onClick={() => seekForReview(match.sourceUs)}>
          Review intermediate candidate at {seconds(match.sourceUs)}
        </button>
        <button className="button button--quiet" type="button"
          disabled={intermediate.length >= 32 || intermediatePoints.some((point) => point.keyboardUs === match.keyboardUs)}
          onClick={() => addIntermediate(match)}>
          Include sync at {seconds(match.keyboardUs)} in capture
        </button>
        {draftClock && <small>Difference from fitted time {seconds(match.sourceUs - draftClock.at(match.keyboardUs))}</small>}
      </div>)}
      {keyboard && recordingId && <>
        <div className="object-editor-grid">{anchorLabels.map((label, index) => <div key={label}>
          <label>{label} (seconds)
            <input type="number" min="0" step="any" value={anchors[index]}
              onChange={(event) => setAnchors((values) => values.map((value, slot) => slot === index ? event.target.value : value))} />
          </label>
          {index % 2 === 1 && <button type="button" className="button button--quiet" disabled={!duration}
            onClick={() => setAnchors((values) => values.map((value, slot) => slot === index ? String(position / usPerSecond) : value))}>
            Use playhead for {index === 1 ? "first" : "last"} recording tap
          </button>}
        </div>)}</div>
        <fieldset>
          <legend>Intermediate sync points (optional)</legend>
          <p className="object-editor-note">Use the first and last taps alone, or add points between them to fit the clock correction across all selected taps.</p>
          {intermediate.map((point, index) => <div className="director-actions" key={point.id}>
            <label>Intermediate tap {index + 1} in capture (seconds)
              <input type="number" min="0" step="any" value={point.keyboard} onChange={(event) => {
                const keyboard = event.target.value;
                setIntermediate((values) => values.map((entry) => entry.id === point.id ? { ...entry, keyboard } : entry));
              }} />
            </label>
            <label>Intermediate tap {index + 1} in recording (seconds)
              <input type="number" min="0" step="any" value={point.recording} onChange={(event) => {
                const recording = event.target.value;
                setIntermediate((values) => values.map((entry) => entry.id === point.id ? { ...entry, recording } : entry));
              }} />
            </label>
            <button className="button button--quiet" type="button" disabled={!duration} onClick={() =>
              setIntermediate((values) => values.map((entry) => entry.id === point.id
                ? { ...entry, recording: String(position / usPerSecond) } : entry))}>Use playhead for intermediate tap {index + 1}</button>
            <button className="button button--quiet" type="button" onClick={() =>
              setIntermediate((values) => values.filter(({ id }) => id !== point.id))}>Remove intermediate tap {index + 1}</button>
          </div>)}
          <button className="button button--quiet" type="button" disabled={intermediate.length >= 32}
            onClick={() => addIntermediate()}>Add intermediate sync point</button>
          {intermediate.length > 0 && <button className="button button--quiet" type="button"
            onClick={() => setIntermediate([])}>Use first and last only</button>}
          {validAnchors && !orderedIntermediate &&
            <p className="inline-error">Intermediate taps must be between the first and last taps and follow the same order on both clocks.</p>}
        </fieldset>
        <div className="director-actions">
          {draftAlignment && <button className="button button--quiet" type="button" onClick={() => seekForReview((firstSource + lastSource) / 2)}>Review midpoint</button>}
          <button type="button" className="button" disabled={!draftAlignment || !duration || busy} onClick={() => void save(true)}>Save keyboard alignment</button>
        </div>
        {draftAlignment && <p role="status">
          {alignmentSaved ? "Saved alignment" : "Unsaved alignment preview"} using {intermediatePoints.length + 2} sync points.{" "}
          Capture starts {captureStart == null ? "at an unknown time" : `at ${seconds(captureStart)}`} and ends {captureEnd == null ? "without a stop marker" : `at ${seconds(captureEnd)}`} on the recording clock.
          {captureStart != null && captureStart > 0 ? " The recording starts before keyboard capture." : ""}
          {captureEnd != null && duration && captureEnd < duration ? " The recording ends after keyboard capture." : ""}
          {drift != null && ` Clock correction ${drift.toFixed(1)} ppm.`}
        </p>}
      </>}
    </DirectorRow>}
    {transcriptTracks.length > 0 && <DirectorRow title="Transcript placement">
      <label>Transcript<select value={transcriptId || ""} onChange={(event) => setTranscriptId(Number(event.target.value))}>
        <option value="">Choose a transcript</option>
        {transcriptTracks.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      {transcript && <>
        <div className="director-actions">
          <button type="button" className="button button--quiet" disabled={!duration || matching} onClick={() => void suggest(false)}>Match recording evidence</button>
          <button type="button" className="button button--quiet" disabled={!duration || matching} onClick={() => void suggest(true)}>Suggest placements with AI</button>
          {matching && <span role="status">Finding placements…</span>}
        </div>
        <p>Save keyboard alignment first to include typed text and submit keystrokes as evidence.</p>
        {view.error != null && <p className="inline-error" role="alert">{String(view.error)}</p>}
        {placements.map((entry) => <div key={entry.line} className="director-placement">
          <pre>{entry.excerpt}</pre>
          <div className="director-actions">
            <label>Recording time (seconds)<input type="number" step="0.001" min="0" max={duration / usPerSecond}
              value={entry.sourceUs == null ? "" : entry.sourceUs / usPerSecond} onChange={(event) => {
                const value = event.target.valueAsNumber;
                editPlacement(entry.line, { sourceUs: Number.isFinite(value) ? Math.round(value * usPerSecond) : null,
                  reviewed: false, evidence: null });
              }} /></label>
            <button type="button" className="button button--quiet" onClick={() =>
              editPlacement(entry.line, { sourceUs: Math.round(position), reviewed: true, evidence: null })}>Use playhead</button>
            {entry.sourceUs != null && <button type="button" className="button button--quiet" onClick={() => seekForReview(entry.sourceUs!)}>Seek</button>}
            <label className="object-editor-check"><input type="checkbox" checked={entry.reviewed} disabled={entry.sourceUs == null}
              onChange={(event) => editPlacement(entry.line, { reviewed: event.target.checked })} />Reviewed</label>
          </div>
          <small>{entry.sourceUs == null ? "Awaiting placement" : entry.evidence
            ? `Approximate · ${entry.evidence.method} from ${entry.evidence.kind} in track #${entry.evidence.trackId}`
            : "Manually placed"}</small>
        </div>)}
      </>}
    </DirectorRow>}
    <DirectorRow title="Cleanup timeline">
      {recordingId ? <>
        <video ref={video} controls preload="metadata" aria-label="Main source video" src={`/api/files/${recordingId}/preview`}
          onLoadedMetadata={(event) => {
            const player = event.currentTarget;
            if (Number.isFinite(player.duration)) setDetectedDuration(Math.round(player.duration * 1000));
            if (pendingSeek.current != null) {
              player.currentTime = Number.isFinite(player.duration) ? Math.min(player.duration, pendingSeek.current) : pendingSeek.current;
              pendingSeek.current = null;
            }
          }} onTimeUpdate={(event) => {
            const player = event.currentTarget;
            const time = Math.round(player.currentTime * usPerSecond);
            if (previewEnd.current != null && time >= previewEnd.current) {
              const end = previewEnd.current;
              player.pause();
              seek(end);
            } else setPosition(time);
          }} />
        {duration > 0 && <>
          <Timeline duration={duration} position={position} lanes={lanes} seek={seek} shortRange={shortRange} setShortRange={setShortRange} />
          <DirectorShort contentId={contentId} recordingId={recordingId} duration={duration} position={position}
            range={shortRange} setRange={setShortRange} play={playShort} onSaved={onTracksSaved}
            tracks={speechTracks.map(({ track }) => track).filter(({ id, revision }) =>
              activities[id]?.revision === revision && activities[id].recording?.fileId === recordingId)} />
        </>}
        {videoScan && <div className="director-operation">
          <label>Minimum time with little visual change (seconds)
            <input type="number" min={5} step={1} value={minimumStillSeconds} onChange={(event) => {
              setMinimumStillSeconds(event.target.value);
              setStillLimit(20);
            }} />
          </label>
          {videoScan.crop && <p className="object-editor-note">
            Analyzed crop {videoScan.crop.width} × {videoScan.crop.height} at {videoScan.crop.x}, {videoScan.crop.y}.
          </p>}
          {stillRanges.length ? <ul>{stillRanges.slice(0, stillLimit).map(([start, end]) => <li key={start}>
            <button className="button button--quiet" type="button" onClick={() => seekForReview(start)}>
              {seconds(start)} to {seconds(end)} · {seconds(end - start)} long
            </button>
          </li>)}</ul> : <p className="object-editor-note">No ranges meet this duration.</p>}
          {stillRanges.length > stillLimit && <button className="button button--quiet" type="button"
            onClick={() => setStillLimit((limit) => limit + 20)}>Show more ranges</button>}
        </div>}
        {speechTracks.length > 0 && <DirectorSpeechTranscript contentId={contentId} sources={speechTracks}
          player={video} seek={seek} onSaved={onTracksSaved} />}
        {speechTracks.length === 0 && tracks.some(({ id, kind }) => kind === "speech" && activities[id]) &&
          <p className="object-editor-note">Transcribe the recording’s extracted audio to review words in sync with the video.</p>}
        {activityFailure && <p className="object-editor-note" role="status">{activityFailure}</p>}
        <button type="button" className="button" disabled={busy || !duration || matching} onClick={() => void save(false)}>Save cleanup timeline</button>
      </> : <p>Attach a video source to establish the recording clock.</p>}
      {message && <p role="status">{message}</p>}
      {failure && <p className="inline-error" role="alert">{failure} <button className="button button--quiet" type="button"
        onClick={() => { onReload(); setFailure(""); }}>Reload saved timeline</button></p>}
    </DirectorRow>
  </>;
}

function Timeline({ duration, position, lanes, seek, shortRange, setShortRange }: {
  duration: number; position: number; lanes: Lane[];
  seek: (time: number) => void; shortRange: ShortRange; setShortRange: (value: ShortRange) => void;
}) {
  const [zoom, setZoom] = useState<Range | null>(null);
  const [selection, setSelection] = useState<Range | null>(null);
  const [rangeError, setRangeError] = useState("");
  const drag = useRef<{ id: number; x: number; time: number; selecting: boolean } | null>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const margin = Math.min(30 * usPerSecond, Math.max(usPerSecond, duration * 0.04));
  let earliest = 0;
  let latest = duration;
  for (const lane of lanes) {
    for (const [start, end] of lane.coverage ? [lane.coverage, ...lane.ranges] : lane.ranges) {
      earliest = Math.min(earliest, start);
      latest = Math.max(latest, end);
    }
  }
  const fullLeft = Math.max(-margin, earliest);
  const fullRight = Math.min(duration + margin, latest);
  const zoomLeft = Math.max(fullLeft, zoom?.[0] ?? fullLeft);
  const zoomRight = Math.min(fullRight, zoom?.[1] ?? fullRight);
  const zoomed = zoomLeft < zoomRight && (zoomLeft > fullLeft || zoomRight < fullRight);
  const left = zoomed ? zoomLeft : fullLeft;
  const right = zoomed ? zoomRight : fullRight;
  const percent = (time: number) => (time - left) / (right - left) * 100;
  const bandStyle = (start: number, end: number) => ({
    left: `${percent(Math.max(left, start))}%`,
    width: `${percent(Math.min(right, end)) - percent(Math.max(left, start))}%`,
  });
  const timeAtPointer = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    return fraction === 1 ? right : left + fraction * (right - left);
  };
  const rangeAtPointer = (event: PointerEvent<HTMLButtonElement>) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId) return null;
    const time = timeAtPointer(event);
    gesture.selecting ||= Math.abs(event.clientX - gesture.x) >= 6;
    return { time, range: [Math.min(gesture.time, time), Math.max(gesture.time, time)] as Range, selecting: gesture.selecting };
  };
  const clearDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setSelection(null);
  };
  const applyZoom = (range: Range | null) => {
    setZoom(range);
    setRangeError("");
  };
  const sliderMin = Math.max(0, Math.min(duration, left));
  const sliderMax = Math.max(0, Math.min(duration, right));
  const sliderValue = Math.min(sliderMax, Math.max(sliderMin, position));
  const [shortStart, shortEnd] = shortRange;

  function zoomAroundPlayhead(multiplier: number) {
    const span = Math.min(fullRight - fullLeft, Math.max(Math.min(usPerSecond, duration), (right - left) * multiplier));
    const center = position >= left && position <= right ? position : (left + right) / 2;
    const start = Math.max(fullLeft, Math.min(fullRight - span, center - span / 2));
    applyZoom([start, start + span]);
  }

  function setBoundFromPlayhead(field: HTMLInputElement | null) {
    if (!field) return;
    field.value = String(position / usPerSecond);
    setRangeError("");
  }

  return <div className="director-timeline">
    <div className="director-timeline-tools">
      <span className="object-editor-note">Click to seek. Drag across a lane to zoom all lanes.</span>
      <button className="button button--quiet" type="button" disabled={right - left <= usPerSecond}
        onClick={() => zoomAroundPlayhead(0.5)}>Zoom in</button>
      <button className="button button--quiet" type="button" disabled={!zoomed}
        onClick={() => zoomAroundPlayhead(2)}>Zoom out</button>
      {zoomed && <button className="button button--quiet" type="button" onClick={() => applyZoom(null)}>Full recording</button>}
      {zoomed && sliderMin < sliderMax && <button className="button button--quiet" type="button" onClick={() =>
        setShortRange([Math.ceil(sliderMin / 1000) * 1000, Math.floor(sliderMax / 1000) * 1000])}>Use zoom range for short</button>}
      {shortStart != null && shortEnd != null && shortStart >= 0 && shortEnd <= duration && shortStart < shortEnd &&
        (shortStart !== left || shortEnd !== right) && <button className="button button--quiet" type="button"
          onClick={() => applyZoom([shortStart, shortEnd])}>Zoom to short</button>}
    </div>
    <details>
      <summary>Set zoom range</summary>
      <form key={`${left}:${right}`} className="director-timeline-tools" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const start = Math.max(fullLeft, Number(fields.get("start")) * usPerSecond);
        const end = Math.min(fullRight, Number(fields.get("end")) * usPerSecond);
        if (start >= end) {
          setRangeError("Enter a forward range that overlaps the recording timeline.");
          return;
        }
        applyZoom([start, end]);
      }}>
        <div className="director-zoom-bound">
          <label>Start (seconds)<input ref={startInput} name="start" type="number" step="any" required defaultValue={left / usPerSecond} /></label>
          <button className="button button--quiet" type="button" onClick={() => setBoundFromPlayhead(startInput.current)}>Use current point as start</button>
        </div>
        <div className="director-zoom-bound">
          <label>End (seconds)<input ref={endInput} name="end" type="number" step="any" required defaultValue={right / usPerSecond} /></label>
          <button className="button button--quiet" type="button" onClick={() => setBoundFromPlayhead(endInput.current)}>Use current point as end</button>
        </div>
        <button className="button" type="submit">Zoom to range</button>
      </form>
      {rangeError && <p className="inline-error" role="alert">{rangeError}</p>}
    </details>
    <label>Recording playhead · {seconds(position)}
      <input type="range" min={sliderMin} max={sliderMax} step={sliderMax - sliderMin < 1000 ? "any" : 1000} value={sliderValue}
        aria-valuetext={seconds(sliderValue)} disabled={sliderMax <= sliderMin}
        onChange={(event) => seek(Number(event.target.value))} />
    </label>
    <div className="director-timeline-labels"><span>{seconds(left)}</span><span>{seconds(right)}</span></div>
    {lanes.map(({ key, label, ranges, aligned, coverage }) => <div className="director-timeline-lane" key={key}>
      <span title={label}>{label}{!aligned && <small>Awaiting alignment</small>}</span>
      <button type="button" className="director-timeline-bar" aria-label={`Seek in ${label}`}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          drag.current = { id: event.pointerId, x: event.clientX, time: timeAtPointer(event), selecting: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const target = rangeAtPointer(event);
          if (target?.selecting) setSelection(target.range);
        }}
        onPointerUp={(event) => {
          const target = rangeAtPointer(event);
          if (!target) return;
          clearDrag(event);
          if (!target.selecting) seek(target.time);
          else if (target.range[0] < target.range[1]) applyZoom(target.range);
        }}
        onPointerCancel={clearDrag}
        onLostPointerCapture={clearDrag}
        onClick={(event) => {
          if (event.detail === 0) {
            const firstVisible = ranges.find(([start, end]) => start <= right && end >= left);
            seek(Math.max(left, Math.min(right, firstVisible?.[0] ?? position)));
          }
        }}>
        {left < duration && right > 0 && <i className="director-timeline-source" style={bandStyle(0, duration)} />}
        {coverage && coverage[0] < right && coverage[1] > left &&
          <i className="director-timeline-coverage" style={bandStyle(...coverage)} />}
        {ranges.filter(([start, end]) => start <= right && end >= left).map(([start, end], index) => <i
          key={index} className="director-timeline-activity" style={bandStyle(start, end)} />)}
        {shortStart != null && shortEnd != null && shortStart < shortEnd && shortStart < right && shortEnd > left &&
          <i className="director-timeline-short" style={bandStyle(shortStart, shortEnd)} />}
        {selection && <i className="director-timeline-selection" style={bandStyle(...selection)} />}
        {position >= left && position <= right && <i className="director-timeline-position" style={{ left: `${percent(position)}%` }} />}
      </button>
    </div>)}
  </div>;
}

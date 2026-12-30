import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import { analyzers, type AnalysisJob } from "./DirectorShort";
import { harmonyEndpoint, type Harmony } from "./DirectorHarmony";
import { averageNoteFrames, noteFloorDb, pianoFirstMidi, pianoKeyCount, pianoNoteLevels, strongestNoteIndex, type NoteFrame } from "../director-harmony-notes";

type Tool = keyof typeof analyzers;
type Value = number | null;
type AudioWindow = {
  firstFrameMs: number; hopMs: number;
  measurements: { tool: Tool; columns: string[]; rows: Value[][] }[];
};
type Peaks = [number, number][];
type HarmonyWindow = { hopMs: number; rows: [number, number, number[], number[], Peaks][] };
type Track = { label: string; description: string; unit: string; min: number; max: number; multiplier?: number };
type TimedValues = { firstMs: number; hopMs: number; values: Value[] };
const historyMs = 10_000;
const pageMs = 12_000;
const plotWidth = 640;
const levels = { unit: "dBFS", min: -120, max: 0 };
const metrics: Record<string, Track> = {
  rmsDbfs: { label: "Average level (RMS)", description: "Signal strength over a short window. Sustained speech and music raise it.", ...levels },
  peakDbfs: { label: "Peak level", description: "Loudest sample in the window. Spikes can mark sharp sounds or accents.", ...levels },
  pitchHz: { label: "Estimated pitch", description: "Estimated fundamental frequency, such as the pitch of a voice or a held note.", unit: "Hz", min: 60, max: 520 },
  voicingProbability: { label: "Voicing probability", description: "How likely the sound has a detectable pitch. Vowels and sustained notes often score high.", unit: "%", min: 0, max: 1, multiplier: 100 },
  onsetStrength: { label: "Onset strength", description: "How abruptly the spectrum changes, often at a consonant, note attack, or beat.", unit: "", min: 0, max: 40 },
};

function trackInfo(column: string): Track {
  const band = /^(\d+)-(\d+)HzDb$/u.exec(column);
  if (band) {
    return { label: `${band[1]}–${band[2]} Hz energy`, description: "Signal energy in this frequency band. Watch which bands rise with voices, bass, or brighter sounds.",
      unit: "dB", min: -120, max: 0 };
  }
  return metrics[column] ?? { label: column, description: "Saved analyzer measurement. Plot scale follows the loaded samples.", unit: "", min: 0, max: 0 };
}

function usePlaybackClock(player: RefObject<HTMLMediaElement | null>) {
  const [playingMs, setPlayingMs] = useState<number | null>(null);
  useEffect(() => {
    const media = player.current;
    if (!media) return;
    const source = media;
    let frame = 0;
    let last = -Infinity;
    function tick(now: number) {
      if (now - last >= 30) {
        setPlayingMs(source.currentTime * 1000);
        last = now;
      }
      frame = requestAnimationFrame(tick);
    }
    function start() {
      cancelAnimationFrame(frame);
      last = -Infinity;
      frame = requestAnimationFrame(tick);
    }
    function stop() {
      cancelAnimationFrame(frame);
      setPlayingMs(null);
    }
    function move() {
      if (!source.paused && !source.ended) setPlayingMs(source.currentTime * 1000);
    }
    if (!media.paused && !media.ended) start();
    media.addEventListener("play", start);
    media.addEventListener("pause", stop);
    media.addEventListener("ended", stop);
    media.addEventListener("seeking", move);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("play", start);
      media.removeEventListener("pause", stop);
      media.removeEventListener("ended", stop);
      media.removeEventListener("seeking", move);
    };
  }, [player]);
  return playingMs;
}

function usePlaybackWindow<T>(path: string, time: number, warmupMs = 0) {
  const page = Math.floor(time / pageMs) * pageMs;
  const start = Math.max(0, page - historyMs - 1000);
  const end = page + pageMs + 3000;
  const [result, setResult] = useState<{ start: number; end: number; data: T }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError("");
    void api<T>(`${path}/window?startMs=${start}&endMs=${end}`, { signal: request.signal })
      .then((data) => { if (!request.signal.aborted) setResult({ start, end, data }); })
      .catch((failure) => { if (!request.signal.aborted) setError(String(failure)); });
    return () => request.abort();
  }, [path, start, end, retry]);
  const data = result && result.start <= Math.max(0, time - historyMs - warmupMs) && time <= result.end ? result.data : undefined;
  return { data, error, retry: () => setRetry((value) => value + 1) };
}

function timeX(ms: number, time: number) {
  return plotWidth * (1 - (time - ms) / historyMs);
}

function currentIndex(firstMs: number, hopMs: number, length: number, time: number) {
  const index = Math.floor((time - firstMs) / hopMs + .00001);
  return index >= 0 && index < length ? index : -1;
}

function AudioTrace({ track, series, time }: { track: Track; series: TimedValues; time: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { firstMs, hopMs, values } = series;
  const current = values[currentIndex(firstMs, hopMs, values.length, time)];
  const extent = useMemo(() => {
    if (track.max > track.min) return [track.min, track.max];
    const finite = values.filter((value): value is number => value != null);
    return [Math.min(0, ...finite), Math.max(1, ...finite)];
  }, [track, values]);

  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const height = context.canvas.height;
    context.clearRect(0, 0, plotWidth, height);
    context.strokeStyle = getComputedStyle(context.canvas).color;
    context.fillStyle = context.strokeStyle;
    context.lineWidth = 1.6;
    context.beginPath();
    const [min, max] = extent;
    const first = Math.max(0, Math.ceil((time - historyMs - hopMs - firstMs) / hopMs));
    const last = Math.min(values.length - 1, Math.floor((time - firstMs) / hopMs + .00001));
    let connected = false;
    for (let index = first; index <= last; index += 1) {
      const value = values[index];
      if (value == null) {
        connected = false;
        continue;
      }
      const x = Math.min(plotWidth - 1, timeX(firstMs + index * hopMs, time));
      const y = height - 3 - (height - 6) * Math.max(0, Math.min(1, (value - min) / (max - min)));
      if (connected) context.lineTo(x, y);
      else {
        context.moveTo(x, y);
        context.fillRect(x - 1, y - 1, 2, 2);
      }
      connected = true;
    }
    context.stroke();
  }, [extent, firstMs, hopMs, time, values]);

  return <MetricLane track={track.label} description={track.description}
    value={current == null ? "—" : `${(current * (track.multiplier ?? 1)).toFixed(1)}${track.unit ? ` ${track.unit}` : ""}`}>
    <canvas ref={canvas} width={plotWidth} height={32} aria-hidden="true" />
  </MetricLane>;
}

function MetricLane({ track, description, value, children }: {
  track: string; description: string; value?: string; children: ReactNode;
}) {
  return <div className="director-timeline-lane director-audio-lane">
    <div><strong>{track}</strong><small>{description}</small></div>
    <div className="director-audio-lane-plot">{children}{value != null && <span>{value}</span>}</div>
  </div>;
}

function WindowStatus({ data, error, retry }: { data: unknown; error: string; retry: () => void }) {
  if (error) return <p className="inline-error">{error} <button type="button" className="button button--quiet" onClick={retry}>Retry</button></p>;
  return data ? null : <p className="object-editor-note" role="status">Loading measurements…</p>;
}

function AnalyzerPlayback({ id, tools, time }: { id: number; tools: Tool[]; time: number }) {
  const view = usePlaybackWindow<AudioWindow>(`/api/director/audio-analysis/${id}`, time);
  const groups = useMemo(() => {
    if (!view.data) return;
    const { firstFrameMs, hopMs, measurements } = view.data;
    return measurements.filter(({ tool }) => tools.includes(tool)).map(({ tool, columns, rows }) => ({
      tool, lanes: columns.map((column, index) => ({ column, track: trackInfo(column), series: {
        firstMs: firstFrameMs, hopMs, values: rows.map((row) => row[index]),
      } })),
    }));
  }, [view.data, tools]);
  return <>
    <WindowStatus {...view} />
    {groups?.map(({ tool, lanes }) => <section className="director-audio-group" key={tool}>
      <h4>{analyzers[tool]}</h4>
      {lanes.map(({ column, track, series }) => <AudioTrace key={column} track={track} series={series} time={time} />)}
    </section>)}
  </>;
}

type Heatmap = { image: HTMLCanvasElement; firstMs: number; hopMs: number };

function buildHeatmap(width: number, height: number, firstMs: number, hopMs: number,
  paint: (set: (x: number, y: number, intensity: number) => void) => void): Heatmap | undefined {
  if (!width || !height) return;
  const image = document.createElement("canvas");
  image.width = width;
  image.height = height;
  const context = image.getContext("2d");
  if (!context) return;
  const pixels = context.createImageData(width, height);
  paint((x, y, intensity) => {
    const index = (y * width + x) * 4;
    pixels.data[index] = 25;
    pixels.data[index + 1] = 162;
    pixels.data[index + 2] = 138;
    pixels.data[index + 3] = Math.round(255 * Math.max(0, Math.min(1, intensity)));
  });
  context.putImageData(pixels, 0, 0);
  return { image, firstMs, hopMs };
}

function HeatmapLane({ map, time, track, description, value, rowLabels }: {
  map?: Heatmap; time: number; track: string; description: string; value: string; rowLabels?: string[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const height = context.canvas.height;
    context.clearRect(0, 0, plotWidth, height);
    if (!map) return;
    const right = Math.min(plotWidth, timeX(map.firstMs + map.image.width * map.hopMs, time));
    const left = timeX(map.firstMs, time);
    if (right <= Math.max(0, left)) return;
    context.imageSmoothingEnabled = false;
    const sourceWidth = Math.min(map.image.width, (right - left) * historyMs / (plotWidth * map.hopMs));
    context.drawImage(map.image, 0, 0, sourceWidth, map.image.height, left, 0, right - left, height);
  }, [map, time]);
  return <MetricLane track={track} description={description} value={value}>
    {rowLabels ? <div className="director-pitch-heatmap">
      <canvas ref={canvas} width={plotWidth} height={240} data-heatmap aria-hidden="true" />
      {(["history", "playhead"] as const).map((edge) => <div key={edge} data-edge={edge} aria-hidden="true">
        {rowLabels.map((note) => <span key={note}>{note}</span>)}
      </div>)}
    </div> : <canvas ref={canvas} width={plotWidth} height={80} data-heatmap aria-hidden="true" />}
  </MetricLane>;
}

const averagingOptions = [[0, "Instant"], [250, "0.25 s"], [500, "0.5 s"], [750, "0.75 s"], [1000, "1 s"]] as const;
const noteMarkers = { low: "Lowest", high: "Highest", peak: "Peak" } as const;
const emptyPiano: NoteFrame[] = [];
type NoteMarker = keyof typeof noteMarkers;

function NoteAverage({ label, value, onChange }: { label: string; value: number; onChange: (ms: number) => void }) {
  return <label>{label}<select value={value} onChange={(event) => onChange(Number(event.currentTarget.value))}>
    {averagingOptions.map(([ms, caption]) => <option key={ms} value={ms}>{caption}</option>)}
  </select></label>;
}

function tuningDescription({ tuningMethod, tuningCents, rejectedTuningCents, effectiveA4Hz }: NonNullable<Harmony["measurements"]>["cqt"]) {
  const cents = (value: number) => `${value > 0 ? "+" : ""}${value}¢`;
  const reference = effectiveA4Hz == null ? "" : ` · A4 ${effectiveA4Hz.toFixed(2)} Hz`;
  if (tuningMethod === "concert_pitch_fallback") {
    return `Concert pitch fallback · 0¢ applied${reference}${rejectedTuningCents == null
      ? " · No reliable estimate" : ` · ${cents(rejectedTuningCents)} estimate rejected`}`;
  }
  if (tuningCents == null) return "Tuning offset unavailable for this analysis";
  return `${tuningMethod === "manual" ? "Manual tuning" : "Estimated tuning"} · ${cents(tuningCents)} applied${reference}`;
}

function CqtWaterfall({ frames, firstMs, hopMs, time, cqt, pitchClasses }: {
  frames: NoteFrame[]; firstMs: number; hopMs: number; time: number;
  cqt: NonNullable<Harmony["measurements"]>["cqt"]; pitchClasses: string[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [waterfallMs, setWaterfallMs] = useState(0);
  const [markerMs, setMarkerMs] = useState({ low: 500, high: 500, peak: 250 });
  const [thresholds, setThresholds] = useState({ low: -36, high: -36 });
  const keys = useMemo(() => Array.from({ length: pianoKeyCount }, (_, index) => {
    const midi = pianoFirstMidi + index;
    const pitch = pitchClasses[midi % 12];
    return { note: `${pitch}${Math.floor(midi / 12) - 1}`, sharp: pitch.includes("#"), octave: midi % 12 === 0 };
  }), [pitchClasses]);
  const averages = useMemo(() => new Map(
    [...new Set([waterfallMs, markerMs.low, markerMs.high, markerMs.peak])].map((ms) =>
      [ms, averageNoteFrames(frames, Math.max(1, Math.round(ms / hopMs)))]),
  ), [frames, hopMs, markerMs, waterfallMs]);
  const map = useMemo(() => buildHeatmap(pianoKeyCount, frames.length, firstMs, hopMs, (set) => {
    averages.get(waterfallMs)?.forEach((frame, row) => frame.forEach((level, note) => {
      if (level != null) set(note, row, (level - noteFloorDb) / -noteFloorDb);
    }));
  }), [averages, firstMs, frames.length, hopMs, waterfallMs]);

  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const { width, height } = context.canvas;
    context.clearRect(0, 0, width, height);
    if (!map) return;
    const top = height * (1 - (time - map.firstMs) / historyMs);
    const pixelsPerFrame = height * map.hopMs / historyMs;
    const bottom = Math.min(height, top + map.image.height * pixelsPerFrame);
    if (bottom <= Math.max(0, top)) return;
    const first = Math.max(0, Math.floor(-top / pixelsPerFrame));
    const sourceHeight = Math.min(map.image.height, (bottom - top) / pixelsPerFrame) - first;
    context.imageSmoothingEnabled = false;
    context.drawImage(map.image, 0, first, map.image.width, sourceHeight,
      0, top + first * pixelsPerFrame, width, sourceHeight * pixelsPerFrame);
  }, [map, time]);

  const index = currentIndex(firstMs, hopMs, frames.length, time);
  const low = averages.get(markerMs.low)?.[index];
  const high = averages.get(markerMs.high)?.[index];
  const peak = averages.get(markerMs.peak)?.[index];
  const keyIndices: Record<NoteMarker, number> = {
    low: low?.findIndex((level) => level != null && level > thresholds.low) ?? -1,
    high: high?.findLastIndex((level) => level != null && level > thresholds.high) ?? -1,
    peak: peak ? strongestNoteIndex(peak) : -1,
  };
  const levelsByMarker = { low, high, peak };
  const markers = Object.keys(noteMarkers) as NoteMarker[];
  return <MetricLane track="Note-frequency energy (CQT)"
    description="Low notes on the left. New samples enter above the keys and scroll up over 10 seconds. 0 dB is the strongest band anywhere in the analyzed clip.">
    <canvas ref={canvas} width={plotWidth} height={240} className="director-cqt-waterfall" aria-hidden="true" />
    <div className="director-cqt-keys" aria-hidden="true">
      {keys.map(({ note, sharp, octave }, key) => <div key={note} title={note} data-sharp={sharp || undefined}
        data-unmeasured={frames[0]?.[key] === null || undefined} data-octave={octave || undefined}>{octave && <span>{note}</span>}</div>)}
      <div className="director-cqt-marker-strip">
        {markers.map((marker) => keyIndices[marker] >= 0 && <i key={marker} data-note-marker={marker}
          style={{ left: `${keyIndices[marker] * 100 / pianoKeyCount}%` }} />)}
      </div>
    </div>
    <p className="director-cqt-tuning">{tuningDescription(cqt)}</p>
    {cqt.binCount === 252 && <p className="object-editor-note">Earlier analysis covers C1–B7. Refresh harmony in stage 4 to measure all 88 keys.</p>}
    <div className="director-cqt-settings">
      <NoteAverage label="Waterfall average" value={waterfallMs} onChange={setWaterfallMs} />
      <div className="director-cqt-readouts">
        {markers.map((marker) => {
          const key = keyIndices[marker];
          const level = levelsByMarker[marker]?.[key];
          const label = noteMarkers[marker];
          return <fieldset key={marker} data-note-marker={marker}>
            <legend>{label}</legend>
            <strong>{level == null ? "—" : `${keys[key].note} · ${level.toFixed(1)} dB`}</strong>
            {marker !== "peak" && <label>{label} threshold · {thresholds[marker]} dB
              <input type="range" min={noteFloorDb} max={0} step={1} value={thresholds[marker]} aria-label={`${label} threshold`}
                onChange={(event) => setThresholds({ ...thresholds, [marker]: Number(event.currentTarget.value) })} />
            </label>}
            <NoteAverage label={`${label} average`} value={markerMs[marker]}
              onChange={(ms) => setMarkerMs({ ...markerMs, [marker]: ms })} />
          </fieldset>;
        })}
      </div>
    </div>
  </MetricLane>;
}

function HarmonyPlayback({ job, time }: { job: Harmony; time: number }) {
  const view = usePlaybackWindow<HarmonyWindow>(`${harmonyEndpoint}/${job.id}`, time, 1000);
  const cqt = job.measurements?.cqt;
  const plots = useMemo(() => {
    if (!view.data) return;
    const { rows, hopMs } = view.data;
    const firstMs = rows[0]?.[0] ?? 0;
    return {
      firstMs, hopMs, level: { firstMs, hopMs, values: rows.map((row) => row[1]) },
      chroma: buildHeatmap(rows.length, 12, firstMs, hopMs, (set) => {
        rows.forEach((row, x) => row[2].forEach((value, bin) => set(x, 11 - bin, value)));
      }),
      piano: cqt ? rows.map((row) => pianoNoteLevels(row[3], cqt)) : [],
      peaks: buildHeatmap(rows.length, 128, firstMs, hopMs, (set) => {
        rows.forEach((row, x) => row[4].forEach(([hz, db]) =>
          set(x, 127 - Math.round(127 * Math.log(hz / 27) / Math.log(11025 / 27)), (db + 100) / 106)));
      }),
    };
  }, [view.data, cqt]);
  const current = plots && view.data?.rows[currentIndex(plots.firstMs, plots.hopMs, view.data.rows.length, time)];
  const pitchClasses = job.measurements?.pitchClasses;
  const strongest = current && pitchClasses ? current[2].map((value, index) => ({ note: pitchClasses[index], value }))
    .filter(({ value }) => value >= .1).sort((a, b) => b.value - a.value).slice(0, 3)
    .map(({ note, value }) => `${note} ${Math.round(value * 100)}%`).join(" · ") : "";
  const chord = job.measurements?.chordSegments.find(({ startMs, endMs }) => startMs <= time && time < endMs);
  return <section className="director-audio-group">
    <h4>Music harmony</h4>
    <WindowStatus {...view} />
    {plots && <>
      <AudioTrace track={metrics.rmsDbfs} series={plots.level} time={time} />
      <HeatmapLane map={plots.chroma} time={time} track="Pitch-class energy"
        description="Brighter rows show stronger notes. The readout shows the strongest notes at the playhead."
        rowLabels={pitchClasses?.slice().reverse()} value={strongest || "—"} />
    </>}
    {job.measurements && <CqtWaterfall frames={plots?.piano ?? emptyPiano} firstMs={plots?.firstMs ?? 0} hopMs={plots?.hopMs ?? 1}
      time={time} cqt={job.measurements.cqt} pitchClasses={job.measurements.pitchClasses} />}
    {plots && <HeatmapLane map={plots.peaks} time={time} track="Spectral peaks"
        description="Up to eight prominent frequencies per frame. Higher frequencies appear higher and stronger peaks are brighter."
        value={current?.[4].length ? current[4].map(([hz, db]) => `${Math.round(hz)} Hz (${db.toFixed(1)} dBFS)`).join(", ") : "—"} />}
    <MetricLane track="Estimated chord" description="The best matching chord and its similarity score."
      value={chord ? `${chord.symbol}${chord.tentative ? " (tentative)" : ""} · ${Math.round(chord.score * 100)}%` : "—"}>
      <div className="director-audio-chords" aria-hidden="true">
        {job.measurements?.chordSegments.filter(({ startMs, endMs }) => endMs > time - historyMs && startMs < time)
          .map(({ symbol, startMs, endMs, tentative }) => {
            const left = Math.max(0, timeX(startMs, time)) * 100 / plotWidth;
            const right = Math.min(plotWidth, timeX(endMs, time)) * 100 / plotWidth;
            return <span key={startMs} data-tentative={tentative || undefined}
              style={{ left: `${left}%`, width: `${right - left}%` }}>{symbol}{tentative && "?"}</span>;
          })}
      </div>
    </MetricLane>
  </section>;
}

function PlaybackTracks({ player, positionMs, reports, harmony, audio }: {
  player: RefObject<HTMLMediaElement | null>; positionMs: number; reports: Map<number, Tool[]>; harmony?: Harmony;
  audio?: { fileId: number; offsetMs: number };
}) {
  const audioPlayer = useRef<HTMLAudioElement>(null);
  const [audioSelected, setAudioSelected] = useState(false);
  const [audioPosition, setAudioPosition] = useState(0);
  const videoTime = usePlaybackClock(player) ?? positionMs;
  const audioTime = usePlaybackClock(audioPlayer) ?? audioPosition;
  useEffect(() => {
    const video = player.current;
    function selectVideo() {
      audioPlayer.current?.pause();
      setAudioSelected(false);
    }
    video?.addEventListener("play", selectVideo);
    video?.addEventListener("seeking", selectVideo);
    return () => {
      video?.removeEventListener("play", selectVideo);
      video?.removeEventListener("seeking", selectVideo);
    };
  }, [player]);
  const time = Math.max(0, audio && audioSelected ? audioTime + audio.offsetMs : videoTime);
  return <div className="director-audio-tracks">
    {audio && <label className="director-audio-preview">Analyzed audio
      <audio ref={audioPlayer} controls preload="none" src={`/api/files/${audio.fileId}/preview`}
        onPlay={(event) => {
          player.current?.pause();
          setAudioPosition(event.currentTarget.currentTime * 1000);
          setAudioSelected(true);
        }}
        onSeeking={(event) => {
          player.current?.pause();
          setAudioPosition(event.currentTarget.currentTime * 1000);
          setAudioSelected(true);
        }}
        onTimeUpdate={(event) => setAudioPosition(event.currentTarget.currentTime * 1000)} />
    </label>}
    <div className="director-timeline-labels director-audio-times"><span>10 seconds ago</span><span>Playhead</span></div>
    {[...reports].map(([id, tools]) => <AnalyzerPlayback key={id} id={id} tools={tools} time={time} />)}
    {harmony && <HarmonyPlayback key={harmony.id} job={harmony} time={time} />}
  </div>;
}

export function DirectorAudioPlayback({ recordingId, player, positionMs, jobs, harmonies }: {
  recordingId: number; player: RefObject<HTMLMediaElement | null>; positionMs: number;
  jobs?: AnalysisJob[]; harmonies?: Harmony[];
}) {
  const [open, setOpen] = useState(false);
  const reports = useMemo(() => {
    const saved = jobs?.filter((job) => job.sourceFileId === recordingId && job.status === "complete") ?? [];
    const groups = new Map<number, Tool[]>();
    for (const tool of Object.keys(analyzers) as Tool[]) {
      const job = saved.find(({ artifacts }) => artifacts?.[tool]);
      if (job) groups.set(job.id, [...(groups.get(job.id) ?? []), tool]);
    }
    return groups;
  }, [jobs, recordingId]);
  const harmony = harmonies?.find((job) => job.sourceFileId === recordingId && job.status === "complete" && job.measurements);
  const preview = jobs?.find((job) => reports.has(job.id) && job.audioFileId != null && job.audioStartMs != null);
  const audio = preview?.audioFileId != null && preview.audioStartMs != null
    ? { fileId: preview.audioFileId, offsetMs: preview.audioStartMs } : undefined;
  if (!reports.size && !harmony) return null;
  return <details className="director-timeline-group director-audio-playback" open={open}
    onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Audio metrics playback</summary>
    {open && <PlaybackTracks key={audio?.fileId} player={player} positionMs={positionMs} reports={reports} harmony={harmony} audio={audio} />}
  </details>;
}

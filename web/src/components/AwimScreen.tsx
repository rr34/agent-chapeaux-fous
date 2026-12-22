import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { copyText } from "../clipboard";
import { uploadStoredSource } from "../r2-multipart";
import { AwimPhotoAngles } from "./AwimPhotoAngles";
import { CameraCalibration, type SavedCalibration } from "./CameraCalibration";
import { ClockAdmin, type ClockPhotoSelection } from "./ClockAdmin";
import "./AwimScreen.css";

type ShootName = { slug: string; name: string };
type Photo = {
  photoId: number;
  recordedAtUtc: string;
  cameraReference: { firstFrameId: string; lastFrameId: string };
  basename: string | null;
  uploadedFilename: string | null;
  selectedImage?: { fileId: number; filename: string } | null;
  calibrationId: number | null;
  locationId: number | null;
  distanceFromCenter: number | string | null;
  measurements: Record<string, string | number | null>;
};
type Shoot = ShootName & { calibrationId: number | null; photos: Photo[] };
type Center = { locationId: number; name: string | null; latitude: number; longitude: number };
type SavedFile = { fileId: number; originalFilename: string };
type Match = { status: "matched" | "ambiguous" | "unmatched"; candidates: Photo[] };
type Upload = {
  key: string; name: string; source?: File; fileId?: number; match?: Match; progress?: number;
  error?: string;
};

const numericFields = [
  ["Latitude", "Latitude"], ["Longitude", "Longitude"], ["TerrainElevation", "Terrain elevation (m)"],
  ["PhotoAGL", "Height above ground (m)"], ["PhotoMSL", "Elevation above sea level (m)"],
  ["Artifae", "Artifae (°)"],
] as const;
const textFields = [["SiteName", "Site name"], ["PointName", "Point name"], ["Description", "Description"],
  ["PhotoAGLDescription", "Height description"]] as const;
const service = <T,>(path: string, method = "GET", body?: object) =>
  api<T>(`/api/awim${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const frames = (photo: Photo) => {
  const { firstFrameId, lastFrameId } = photo.cameraReference;
  return `Frames ${firstFrameId === lastFrameId ? lastFrameId : `${firstFrameId}–${lastFrameId}`}`;
};
const fileIsImage = (name: string) => /\.(png|jpe?g)$/iu.test(name);

function PhotoEditor({ photo, busy, save, onDirty }: {
  photo: Photo; busy: boolean; save: (changes: Record<string, unknown>) => Promise<void>; onDirty: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(photo.measurements);
  const [copied, setCopied] = useState("");
  const [manualAzimuth, setManualAzimuth] = useState(false);
  const set = (key: string, value: string) => setDraft((previous) => ({ ...previous, [key]: value }));
  const disabled = busy || Boolean(photo.basename);
  const coordinatePair = draft.Latitude != null && draft.Longitude != null && String(draft.Latitude).trim()
    && String(draft.Longitude).trim() ? `${draft.Latitude}, ${draft.Longitude}` : "";
  const changes: Record<string, unknown> = {};
  for (const [key] of textFields) {
    const value = String(draft[key] ?? "").trim() || null;
    if (value !== (photo.measurements[key] ?? null)) changes[key] = value;
  }
  for (const [key] of numericFields) {
    const value = String(draft[key] ?? "").trim();
    const previous = photo.measurements[key];
    if ((value === "" ? null : Number(value)) !== (previous == null ? null : Number(previous))) {
      changes[key] = value === "" ? null : Number(value);
    }
  }
  if ("Artifae" in changes) changes.ArtSource = changes.Artifae === null ? null : "direct from user";
  if (manualAzimuth) {
    changes.Azimuth = Number(draft.Azimuth);
    changes.AzSource = "direct from user";
  }
  const dirty = Object.keys(changes).length > 0;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (dirty) void save(changes);
  };
  return <form className="awim-stack" onSubmit={submit}>
    <div className="awim-fields">
      {textFields.slice(0, 2).map(([key, label]) => <label key={key}>{label}
        <input maxLength={100} value={draft[key] ?? ""} disabled={disabled} onChange={(event) => set(key, event.target.value)} />
      </label>)}
      {numericFields.map(([key, label]) => <label key={key}>{label}
        <input type="number" step="any" value={draft[key] ?? ""} disabled={disabled}
          min={key === "Latitude" || key === "Artifae" ? -90 : key === "Longitude" ? -180 : -12000}
          max={key === "Latitude" || key === "Artifae" ? 90 : key === "Longitude" ? 180 : 12000}
          onChange={(event) => set(key, event.target.value)} />
      </label>)}
      <label>Distance from center (m)<output>{photo.distanceFromCenter ?? "—"}</output></label>
      <label>Azimuth (°)
        <input type="number" min={0} max={359.99} step="0.01" required={manualAzimuth}
          value={draft.Azimuth ?? ""} disabled={disabled || !manualAzimuth} onChange={(event) => set("Azimuth", event.target.value)} />
      </label>
    </div>
    <div className="awim-actions">
      <button type="button" disabled={!coordinatePair} onClick={() => {
        void copyText(coordinatePair).then(() => setCopied("Coordinates copied.")).catch((error) => setCopied(errorText(error)));
      }}>Copy coordinates</button>
      {!photo.basename && <label className="awim-check"><input type="checkbox" checked={manualAzimuth} disabled={busy}
        onChange={(event) => setManualAzimuth(event.target.checked)} /> Enter reviewed azimuth</label>}
      {!!copied && <span role="status">{copied}</span>}
    </div>
    {textFields.slice(2).map(([key, label]) => <label key={key}>{label}
      <textarea maxLength={10000} rows={2} value={draft[key] ?? ""} disabled={disabled} onChange={(event) => set(key, event.target.value)} />
    </label>)}
    {!photo.basename && <button className="awim-primary" disabled={busy || !dirty}>Save photo details</button>}
  </form>;
}

function ShootReview({ shoot: initial, centers, openClock, calibrations }: {
  shoot: Shoot; centers: Center[]; openClock?: (selection: ClockPhotoSelection) => void; calibrations: SavedCalibration[];
}) {
  const [shoot, setShoot] = useState(initial);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [uploadKey, setUploadKey] = useState("");
  const [photoId, setPhotoId] = useState<number | null>(initial.photos[0]?.photoId ?? null);
  const [reviewedTime, setReviewedTime] = useState("");
  const [calibrationId, setCalibrationId] = useState(String(initial.calibrationId ?? ""));
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [library, setLibrary] = useState<SavedFile[] | null>(null);
  const [fileSearch, setFileSearch] = useState("");
  const [fileId, setFileId] = useState("");
  const [detailsVersion, setDetailsVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const abort = useRef(new AbortController());
  const candidateImage = uploads.find((upload) => upload.key === uploadKey);
  const photo = shoot.photos.find((item) => item.photoId === photoId);
  const sharedLocations = new Set(shoot.photos.map((item) => item.locationId));
  const uniformCenter = sharedLocations.size > 1 ? "mixed" : String(shoot.photos[0]?.locationId ?? "");
  const [location, setLocation] = useState(uniformCenter);
  const path = `/shoots/${shoot.slug}`;
  const calibrationChanged = calibrationId !== String(shoot.calibrationId ?? "");
  const calibrationReady = shoot.calibrationId != null && !calibrationChanged;

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    return () => controller.abort();
  }, []);

  const run = async (operation: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setNotice("");
    setError("");
    try { await operation(); } catch (failure) { setError(errorText(failure)); }
    finally { lock.current = false; setWorking(false); }
  };
  const updateUpload = (key: string, changes: Partial<Upload>) =>
    setUploads((list) => list.map((item) => item.key === key ? { ...item, ...changes } : item));
  const updatePhoto = (updated: Photo) => setShoot((previous) => ({
    ...previous, photos: previous.photos.map((item) => item.photoId === updated.photoId ? updated : item),
  }));
  const stage = async (item: Upload) => {
    try {
      let storedId = item.fileId;
      if (!storedId && item.source) {
        const result = await uploadStoredSource(item.source, "awim-photo", {
          signal: abort.current.signal,
          onProgress: (sent, total) => updateUpload(item.key, { progress: Math.round(sent / total * 100) }),
        });
        storedId = result.fileId;
        updateUpload(item.key, { fileId: storedId, source: undefined, progress: 100 });
      }
      if (!storedId) throw new Error("Choose a stored image.");
      const match = await service<Match>(`${path}/match`, "POST", { fileId: storedId });
      updateUpload(item.key, { match, error: undefined });
    } catch (failure) {
      updateUpload(item.key, { error: errorText(failure) });
    }
  };
  const addFiles = (files: File[]) => void run(async () => {
    const queued = files.map((source): Upload => ({ key: crypto.randomUUID(), name: source.name, source }));
    if (!queued.length) return;
    setUploads((list) => [...list, ...queued]);
    setUploadKey(queued[0]!.key);
    for (const item of queued) {
      if (abort.current.signal.aborted) break;
      await stage(item);
    }
  });

  const refreshLibrary = () => run(async () => {
    const params = new URLSearchParams({ mediaKind: "image", limit: "100", query: fileSearch.trim() });
    const result = await api<{ files: Array<{ fileId: number; originalFilename: string | null }> }>(`/api/files?${params}`);
    setLibrary(result.files.flatMap(({ fileId, originalFilename }) => originalFilename && fileIsImage(originalFilename)
      ? [{ fileId, originalFilename }] : []));
  });
  const addStored = () => void run(async () => {
    const file = library?.find((item) => String(item.fileId) === fileId);
    if (!file) return;
    const existing = uploads.find((item) => item.fileId === file.fileId);
    if (existing) { setUploadKey(existing.key); return; }
    const item = { key: crypto.randomUUID(), fileId: file.fileId, name: file.originalFilename };
    setUploads((list) => [...list, item]);
    setUploadKey(item.key);
    await stage(item);
  });

  const selectImage = () => void run(async () => {
    if (!candidateImage?.fileId || !photo || photo.basename) return;
    const saved = await service<Photo>(`${path}/photos/${photo.photoId}/image`, "PUT", { fileId: candidateImage.fileId });
    updatePhoto(saved);
    setUploadKey("");
    setNotice(`Saved ${candidateImage.name} for ${frames(photo).toLowerCase()}.`);
  });
  const clearImage = () => void run(async () => {
    if (!photo?.selectedImage || photo.basename) return;
    updatePhoto(await service<Photo>(`${path}/photos/${photo.photoId}/image`, "DELETE"));
    setNotice(`Removed the image from ${frames(photo).toLowerCase()}.`);
  });
  const finalize = () => void run(async () => {
    if (!photo?.selectedImage || candidateImage || !calibrationReady || dirty) return;
    const result = await service<{ basename: string; uploadedFilename: string; calibrationId: number }>(
      `${path}/photos/${photo.photoId}/finalize`, "POST", {
        fileId: photo.selectedImage.fileId,
        calibrationId: shoot.calibrationId,
        ...(reviewedTime.trim() ? { cameraCaptureUtc: reviewedTime.trim() } : {}),
      },
    );
    updatePhoto({ ...photo, basename: result.basename, uploadedFilename: result.uploadedFilename, calibrationId: result.calibrationId });
    setNotice(`Finalized ${result.basename}.`);
  });

  return <section className="awim-panel awim-stack" aria-busy={working}>
    <h2>{shoot.name}</h2>
    <label>Recorded capture<select value={photoId ?? ""} disabled={working || !shoot.photos.length} onChange={(event) => {
      setPhotoId(event.target.value ? Number(event.target.value) : null);
      setReviewedTime("");
      setDirty(false);
      setError("");
      setNotice("");
    }}>
      <option value="">Select a recorded capture</option>
      {shoot.photos.map((item) => {
        const suggested = candidateImage?.match?.candidates.some((match) => match.photoId === item.photoId);
        return <option key={item.photoId} value={item.photoId}>
          {frames(item)}{item.measurements.PointName ? ` · ${item.measurements.PointName}` : ""}
          {item.basename ? " · Finalized" : item.selectedImage ? " · Image saved" : ""}
          {suggested ? " · Filename suggestion" : ""}
        </option>;
      })}
    </select></label>
    {!shoot.photos.length && <p className="awim-muted">Record a capture on the phone to start reviewing this batch.</p>}
    {photo && <>
      <div className="awim-stack">
        <h3>Photo image</h3>
        {photo.selectedImage && <div className="awim-stack">
          <p><strong>Saved image</strong> {photo.selectedImage.filename}</p>
          <AwimPhotoAngles key={`${photo.photoId}:${photo.selectedImage.fileId}:${shoot.calibrationId}:${detailsVersion}`}
            photoPath={`${path}/photos/${photo.photoId}`} file={photo.selectedImage}
            calibrationId={shoot.calibrationId} finalized={!!photo.basename}
            unavailable={dirty ? "Save the photo details to preview the updated angles."
              : calibrationReady ? "" : "Save the batch camera calibration to preview the angles."} />
          {!photo.basename && <div className="awim-actions"><button type="button" disabled={working} onClick={clearImage}>Remove image from capture</button></div>}
        </div>}
        {photo.basename && !photo.selectedImage && <p>{photo.uploadedFilename || photo.basename}</p>}
        {!photo.basename && <>
          <label>Upload finished PNG or JPEG images<input type="file" multiple disabled={working} accept=".png,.jpg,.jpeg,image/png,image/jpeg"
            onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; addFiles(files); }} /></label>
          <details className="awim-stack">
            <summary>Choose a stored image</summary>
            <form className="awim-actions" onSubmit={(event) => { event.preventDefault(); void refreshLibrary(); }}>
              <label>Search filenames<input disabled={working} value={fileSearch} onChange={(event) => setFileSearch(event.target.value)} /></label>
              <button disabled={working}>Find images</button>
            </form>
            {library && <div className="awim-actions">
              <label>Stored image<select value={fileId} disabled={working} onChange={(event) => setFileId(event.target.value)}>
                <option value="">{library.length ? "Select an image" : "No matching images"}</option>
                {library.map((file) => <option key={file.fileId} value={file.fileId}>{file.originalFilename} (#{file.fileId})</option>)}
              </select></label>
              <button type="button" disabled={working || !fileId} onClick={addStored}>Preview image</button>
            </div>}
          </details>
          {(uploads.length > 1 || (uploads.length > 0 && !candidateImage)) && <label>Images ready to review
            <select value={uploadKey} disabled={working} onChange={(event) => setUploadKey(event.target.value)}>
              <option value="">Choose an image</option>
              {uploads.map((item) => <option value={item.key} key={item.key}>{item.name}</option>)}
            </select>
          </label>}
          {candidateImage && <div className="awim-stack">
            <strong>{candidateImage.name}</strong>
            {candidateImage.fileId ? <img className="awim-preview" src={`/api/files/${candidateImage.fileId}/preview`} alt={candidateImage.name} />
              : working && <p role="status">Uploading image{candidateImage.progress != null ? ` (${candidateImage.progress}%)` : "…"}</p>}
            {candidateImage.error && <><p role="alert" className="awim-error">{candidateImage.error}</p>
              <button type="button" disabled={working} onClick={() => void run(async () => { await stage(candidateImage); })}>Retry image</button></>}
            {candidateImage.match?.status === "matched" && candidateImage.match.candidates[0] &&
              <p>Filename suggests {frames(candidateImage.match.candidates[0]).toLowerCase()}.</p>}
            {candidateImage.match?.status === "ambiguous" && <p>Several captures match the filename. Choose the capture you recognize.</p>}
            {candidateImage.match?.status === "unmatched" && <p>No filename match. You can still use this image for the selected capture.</p>}
            <div className="awim-actions">
              <button type="button" className="awim-primary" disabled={working || !candidateImage.fileId} onClick={selectImage}>
                Use this image for {frames(photo).toLowerCase()}
              </button>
              <button type="button" disabled={working} onClick={() => setUploadKey("")}>Cancel image selection</button>
            </div>
          </div>}
        </>}
      </div>
      {error && <p role="alert" className="awim-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <h3>Photo details</h3>
      <p className="awim-muted">Phone recorded {new Date(photo.recordedAtUtc).toLocaleString()}</p>
      <PhotoEditor key={`${photo.photoId}:${detailsVersion}`} photo={photo} busy={working} onDirty={setDirty}
        save={(changes) => run(async () => {
          updatePhoto(await service<Photo>(`${path}/photos/${photo.photoId}`, "PATCH", changes));
          setDetailsVersion((previous) => previous + 1);
          setNotice("Photo details saved.");
        })} />
      {photo.basename && openClock && <button type="button" disabled={working} onClick={() => openClock({
        photoId: photo.photoId,
        png: photo.selectedImage && /\.png$/iu.test(photo.selectedImage.filename)
          ? { fileId: photo.selectedImage.fileId, originalFilename: photo.selectedImage.filename } : undefined,
      })}>Open in Astronomical Clock</button>}
      {photo.calibrationId != null && <p>Camera calibration #{photo.calibrationId}</p>}
    </>}
    <details>
      <summary>Batch location</summary>
      <form className="awim-actions" onSubmit={(event) => { event.preventDefault(); void run(async () => {
        setShoot(await service<Shoot>(path, "PATCH", { locationId: location ? Number(location) : null }));
        setNotice("Batch location saved.");
      }); }}>
        <label>Astronomical location<select value={location} disabled={working || !shoot.photos.length} onChange={(event) => setLocation(event.target.value)}>
          {sharedLocations.size > 1 && <option value="mixed" disabled>Mixed locations</option>}
          <option value="">No town center selected</option>
          {centers.map((center) => <option key={center.locationId} value={center.locationId}>
            {center.name || `${center.latitude}, ${center.longitude}`}
          </option>)}
        </select></label>
        <button disabled={working || !shoot.photos.length || location === uniformCenter}>Apply to batch</button>
      </form>
    </details>
    <div className="awim-stack awim-finalize">
      <h3>AWIM tag</h3>
      <form className="awim-actions" onSubmit={(event) => { event.preventDefault(); void run(async () => {
        const updated = await service<Shoot>(path, "PATCH", { calibrationId: calibrationId ? Number(calibrationId) : null });
        setShoot(updated);
        setCalibrationId(String(updated.calibrationId ?? ""));
        setNotice(updated.calibrationId ? "Batch camera calibration saved." : "Batch camera calibration cleared.");
      }); }}>
        <label>Batch camera calibration
          <select value={calibrationId} disabled={working || !calibrations.length} onChange={(event) => setCalibrationId(event.target.value)}>
            <option value="">Choose a saved calibration</option>
            {calibrations.map((calibration) => <option key={calibration.calibrationId} value={calibration.calibrationId}>
              {calibration.cameraName} · {calibration.lensName} · {calibration.focalLengthMm} mm · {calibration.imageWidth} × {calibration.imageHeight} · #{calibration.calibrationId}
            </option>)}
          </select>
        </label>
        <button disabled={working || !calibrationChanged}>Save batch calibration</button>
      </form>
      {photo && !photo.basename && <>
        <label>Reviewed camera capture time (optional)
          <input disabled={working} value={reviewedTime} onChange={(event) => setReviewedTime(event.target.value)} placeholder="2026-12-18T21:04:12Z" />
        </label>
        {!photo.selectedImage && <p>Choose and save the image for this capture above.</p>}
        {photo.selectedImage && candidateImage && <p>Confirm or cancel the new image selection above.</p>}
        {!calibrationReady && <p>{calibrations.length ? "Choose and save the batch calibration to generate the AWIM tag."
          : "Create a camera calibration below, then select and save it for this batch."}</p>}
        {dirty && <p>Save the photo details before finalizing.</p>}
        <button type="button" className="awim-primary" disabled={working || !photo.selectedImage || !!candidateImage || !calibrationReady || dirty} onClick={finalize}>
          Finalize AWIM tag
        </button>
      </>}
    </div>
  </section>;
}

function AwimCapture({ openClock }: { openClock?: (selection: ClockPhotoSelection) => void }) {
  const [calibrations, setCalibrations] = useState<SavedCalibration[]>([]);
  const [calibrationListError, setCalibrationListError] = useState("");
  async function refreshCalibrations() {
    try {
      setCalibrations(await service<SavedCalibration[]>("/calibrations"));
      setCalibrationListError("");
    } catch (error) {
      setCalibrationListError(errorText(error));
    }
  }
  useEffect(() => { void refreshCalibrations(); }, []);
  const [shoots, setShoots] = useState<ShootName[]>([]);
  const [centers, setCenters] = useState<Center[]>([]);
  const [selected, setSelected] = useState("");
  const [shoot, setShoot] = useState<Shoot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void Promise.all([service<ShootName[]>("/shoots"), service<Center[]>("/locations")]).then(([available, locations]) => {
      if (!active) return;
      setShoots(available);
      setCenters(locations);
      setSelected((previous) => available.some((item) => item.slug === previous) ? previous : available[0]?.slug ?? "");
    }).catch((failure) => { if (active) setError(errorText(failure)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reload]);
  useEffect(() => {
    let active = true;
    setShoot(null);
    if (selected) void service<Shoot>(`/shoots/${selected}`).then((value) => { if (active) setShoot(value); })
      .catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [selected, reload]);
  return <div className="awim-stack">
    <div className="awim-actions">
      <label>Shoot<select value={selected} disabled={loading || !shoots.length} onChange={(event) => { setError(""); setSelected(event.target.value); }}>
        <option value="">{loading ? "Loading shoots…" : "Select a shoot"}</option>
        {shoots.map((item) => <option value={item.slug} key={item.slug}>{item.name}</option>)}
      </select></label>
      <button onClick={() => setReload((value) => value + 1)} disabled={loading}>Refresh shoots</button>
    </div>
    {error && <p role="alert" className="awim-error">{error}</p>}
    {!loading && !error && !shoots.length && <p>Start a shoot in AWIM on the phone.</p>}
    {selected && !shoot && !error && <p role="status">Opening shoot…</p>}
    {shoot && shoot.slug === selected && <ShootReview key={shoot.slug} shoot={shoot} centers={centers} openClock={openClock} calibrations={calibrations} />}
    <CameraCalibration calibrations={calibrations} onSaved={() => { void refreshCalibrations(); }} />
    {calibrationListError && <p role="status">Saved calibrations are unavailable. {calibrationListError}</p>}
  </div>;
}

export function AwimScreen({ captureEnabled, clockAdminEnabled }: { captureEnabled: boolean; clockAdminEnabled: boolean }) {
  const [view, setView] = useState<"capture" | "clock">("capture");
  const [clockOpened, setClockOpened] = useState(false);
  const [clockBusy, setClockBusy] = useState(false);
  const [selection, setSelection] = useState<ClockPhotoSelection | null>(null);
  const [selectionVersion, setSelectionVersion] = useState(0);
  const clockVisible = clockAdminEnabled && (!captureEnabled || view === "clock");
  const clockSection = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (clockVisible) clockSection.current?.focus();
  }, [clockVisible]);

  function openClock(photo?: ClockPhotoSelection) {
    if (photo) {
      setSelection(photo);
      setSelectionVersion((version) => version + 1);
    }
    setClockOpened(true);
    setView("clock");
  }

  return <div className="awim-screen">
    <header className="page-heading"><div className="page-heading-copy"><h1>AWIM / Astronomical Clock</h1></div></header>
    {captureEnabled && clockAdminEnabled && <div className="awim-actions" role="group" aria-label="AWIM and clock views">
      <button type="button" aria-pressed={!clockVisible} disabled={clockBusy} onClick={() => setView("capture")}>AWIM capture</button>
      <button type="button" aria-pressed={clockVisible} onClick={() => openClock()}>Astronomical Clock</button>
    </div>}
    {captureEnabled && <div hidden={clockVisible}><AwimCapture openClock={clockAdminEnabled ? openClock : undefined} /></div>}
    {clockAdminEnabled && (clockOpened || clockVisible) && <div ref={clockSection} tabIndex={-1} hidden={!clockVisible}>
      <ClockAdmin key={selectionVersion} initial={selection} onBusyChange={setClockBusy} />
    </div>}
  </div>;
}

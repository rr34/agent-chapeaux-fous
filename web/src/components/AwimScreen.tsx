import { azimuthChanges, isReferenceShape, readAzimuthDraft } from "../../../mobile/src/awimAzimuth";
import { AwimWebAzimuth } from "./AwimWebAzimuth";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { copyText } from "../clipboard";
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
  selectedImage?: { filename: string; storageKey?: string } | null;
  originalImages?: { originalId: number; filename: string }[];
  calibrationId: number | null;
  locationId: number | null;
  distanceFromCenter: number | string | null;
  measurements: Record<string, string | number | null>;
};
type Shoot = ShootName & { calibrationId: number | null; photos: Photo[] };
type Center = { locationId: number; name: string | null; latitude: number; longitude: number };
type ImageRole = "original" | "transparency";
type ScannedPhoto = Photo & {
  metadataScan: { captureTime: string | null; hasUtcOffset: boolean; replacedSourceMetadata: boolean };
};
const numericFields = [
  ["TerrainElevation", "Terrain elevation (m)"],
  ["PhotoAGL", "Height above ground (m)"], ["PhotoMSL", "Elevation above sea level (m)"],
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
const fileIsJpeg = (name: string) => /\.jpe?g$/iu.test(name);
const coordinateNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;

function parseCoordinates(input: string): { Latitude: number | null; Longitude: number | null } | null {
  if (!input.trim()) return { Latitude: null, Longitude: null };
  const parts = input.split(",").map((part) => part.trim());
  if (parts.length !== 2 || !parts.every((part) => coordinateNumber.test(part))) return null;
  const [Latitude, Longitude] = parts.map(Number);
  if (Math.abs(Latitude) > 90 || Math.abs(Longitude) > 180) return null;
  return { Latitude, Longitude };
}

const metadataNotice = ({ captureTime, hasUtcOffset, replacedSourceMetadata }: ScannedPhoto["metadataScan"]) => {
  const result = captureTime ? `Found capture time ${captureTime}${hasUtcOffset ? "" : " (local time, UTC offset needed)"}.`
    : "No capture time found.";
  return replacedSourceMetadata ? `${result} Saved metadata for this file updated.` : result;
};

function PhotoEditor({ photo, busy, save, onDirty }: {
  photo: Photo; busy: boolean; save: (changes: Record<string, unknown>) => Promise<void>; onDirty: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(photo.measurements);
  const [azimuth, setAzimuth] = useState(() => readAzimuthDraft(photo.measurements));
  const [copied, setCopied] = useState("");
  const { Latitude: savedLatitude, Longitude: savedLongitude } = photo.measurements;
  const savedCoordinates = savedLatitude != null || savedLongitude != null ? `${savedLatitude ?? ""}, ${savedLongitude ?? ""}` : "";
  const [coordinates, setCoordinates] = useState(savedCoordinates);
  const coordinatesHintId = useId();
  const set = (key: string, value: string) => setDraft((previous) => ({ ...previous, [key]: value }));
  const disabled = busy || Boolean(photo.basename);
  const parsedCoordinates = parseCoordinates(coordinates);
  const invalidCoordinates = coordinates !== savedCoordinates && parsedCoordinates === null;
  const coordinatePair = parsedCoordinates?.Latitude != null && parsedCoordinates.Longitude != null
    ? `${parsedCoordinates.Latitude}, ${parsedCoordinates.Longitude}` : "";
  const changes: Record<string, string | number | null> = {};
  if (parsedCoordinates && (
    parsedCoordinates.Latitude !== (savedLatitude == null ? null : Number(savedLatitude))
    || parsedCoordinates.Longitude !== (savedLongitude == null ? null : Number(savedLongitude))
  )) {
    Object.assign(changes, parsedCoordinates);
  }
  for (const [key] of textFields) {
    const value = String(draft[key] ?? "").trim() || null;
    if (value !== (photo.measurements[key] ?? null)) changes[key] = value;
  }
  for (const [key] of [...numericFields, ["Artifae"]] as const) {
    const value = String(draft[key] ?? "").trim();
    const previous = photo.measurements[key];
    if ((value === "" ? null : Number(value)) !== (previous == null ? null : Number(previous))) {
      changes[key] = value === "" ? null : Number(value);
    }
  }
  if ("Artifae" in changes) changes.ArtSource = changes.Artifae === null ? null : "direct from user";
  let azimuthError = "";
  try {
    Object.assign(changes, azimuthChanges(photo.measurements, azimuth));
  } catch (failure) {
    azimuthError = errorText(failure);
  }
  const dirty = invalidCoordinates || !!azimuthError || Object.keys(changes).length > 0;
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!disabled && dirty && !invalidCoordinates && !azimuthError) void save(changes);
  };
  return <form className="awim-stack" onSubmit={submit}>
    <div className="awim-fields">
      {textFields.slice(0, 2).map(([key, label]) => <label key={key}>{label}
        <input maxLength={100} value={draft[key] ?? ""} disabled={disabled} onChange={(event) => set(key, event.target.value)} />
      </label>)}
    </div>
    <div className="awim-coordinate-row">
      <div className="awim-stack">
        <label>Coordinates (latitude, longitude)
          <input value={coordinates} onChange={(event) => { setCoordinates(event.target.value); setCopied(""); }}
            disabled={disabled} placeholder="40.30327863292333, -83.0624692314013" spellCheck={false}
            aria-invalid={invalidCoordinates} aria-describedby={invalidCoordinates ? coordinatesHintId : undefined} />
          {invalidCoordinates && <span id={coordinatesHintId} className="awim-error">
            Enter latitude from −90 to 90 and longitude from −180 to 180, separated by a comma.
          </span>}
        </label>
        <div className="awim-actions">
          <button type="button" disabled={!coordinatePair} onClick={() => {
            void copyText(coordinatePair).then(() => setCopied("Coordinates copied.")).catch((error) => setCopied(errorText(error)));
          }}>Copy coordinates</button>
          {!!copied && <span role="status">{copied}</span>}
        </div>
      </div>
      <label>Distance from center (m)<output>{photo.distanceFromCenter ?? "—"}</output></label>
    </div>
    <div className="awim-elevation-row">
      {numericFields.map(([key, label]) => <label key={key}>{label}
        <input type="number" step="any" value={draft[key] ?? ""} disabled={disabled}
          min={-12000} max={12000} onChange={(event) => set(key, event.target.value)} />
      </label>)}
    </div>
    <div className="awim-angle-row">
      <div className="awim-stack">
        <AwimWebAzimuth draft={azimuth} update={setAzimuth} fields={{ ...photo.measurements, ...changes }} disabled={disabled} />
        {!!azimuthError && <p role="alert" className="awim-error">{azimuthError}</p>}
      </div>
      <section className="awim-stack">
        <h4>Artifae</h4>
        <label>Angle above or below level (°)
          <input type="number" step="any" min={-90} max={90} value={draft.Artifae ?? ""}
            disabled={disabled} onChange={(event) => set("Artifae", event.target.value)} />
        </label>
      </section>
    </div>
    {textFields.slice(2).map(([key, label]) => <label key={key}>{label}
      <textarea maxLength={10000} rows={2} value={draft[key] ?? ""} disabled={disabled} onChange={(event) => set(key, event.target.value)} />
    </label>)}
    {!photo.basename && <button className="awim-primary" disabled={busy || !dirty || invalidCoordinates || !!azimuthError}>Save photo details</button>}
  </form>;
}

function ReferenceOffsetForm({ photo, disabled, save }: {
  photo: Photo; disabled: boolean; save: (offset: number) => void;
}) {
  const [offset, setOffset] = useState("");
  const degrees = offset.trim() ? Number(offset) : NaN;
  const valid = Math.abs(degrees) < 360;
  const name = photo.measurements.AzRefObj_Name;
  return <form className="awim-stack" onSubmit={(event) => {
    event.preventDefault();
    if (valid && !disabled) save((degrees + 360) % 360);
  }}>
    <label>Offset (°)
      <input type="number" min={-360} max={360} step="any" value={offset}
        disabled={disabled} onChange={(event) => setOffset(event.target.value)} />
    </label>
    <button disabled={disabled || !valid}>{name ? `Resolve pending azimuths for ${name}` : "Resolve this photo’s azimuth"}</button>
  </form>;
}

function ShootReview({ shoot: initial, batchPicker, centers, openClock, calibrations }: {
  shoot: Shoot; batchPicker: ReactNode; centers: Center[];
  openClock?: (selection: ClockPhotoSelection) => void; calibrations: SavedCalibration[];
}) {
  const [shoot, setShoot] = useState(initial);
  const [photoId, setPhotoId] = useState<number | null>(initial.photos[0]?.photoId ?? null);
  const [reviewedTime, setReviewedTime] = useState("");
  const [calibrationId, setCalibrationId] = useState(String(initial.calibrationId ?? ""));
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [uploadingTransparency, setUploadingTransparency] = useState(false);
  const [originalUploading, setOriginalUploading] = useState(false);
  const [replaceSourceMetadata, setReplaceSourceMetadata] = useState(false);
  const [detailsVersion, setDetailsVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const abort = useRef(new AbortController());
  const photo = shoot.photos.find((item) => item.photoId === photoId);
  const needsOffset = photo && !photo.basename && readAzimuthDraft(photo.measurements).source === "pivot_from_ref_obj"
    && isReferenceShape(photo.measurements.AzRefObj_Shape) && photo.measurements.AzRefObj_GuessAz != null
    && photo.measurements.AzRefObj_OneSideActualAz == null && photo.measurements.AzRefObj_SnappedAz == null
    && photo.measurements.RefTripod_BeforePivot != null && photo.measurements.RefTripod_AfterPivot != null
    && (photo.measurements.RefTripodDirectionPivoted === "left" || photo.measurements.RefTripodDirectionPivoted === "right");
  const canAttach = !!photo && !photo.basename;
  const sharedLocations = new Set(shoot.photos.map((item) => item.locationId));
  const uniformCenter = sharedLocations.size > 1 ? "mixed" : String(shoot.photos[0]?.locationId ?? "");
  const [location, setLocation] = useState(uniformCenter);
  const locationChanged = shoot.photos.length > 0 && location !== "mixed" && location !== uniformCenter;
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
  const updatePhoto = (updated: Photo) => setShoot((previous) => ({
    ...previous, photos: previous.photos.map((item) => item.photoId === updated.photoId ? updated : item),
  }));

  const uploadImage = (source: File) => void run(async () => {
    if (!photo || photo.basename) return;
    const body = new FormData();
    body.set("image", source);
    setUploadingTransparency(true);
    try {
      const saved = await api<Photo>(`/api/awim${path}/photos/${photo.photoId}/transparency-upload`, {
        method: "PUT", body, signal: abort.current.signal,
      });
      updatePhoto(saved);
      setNotice("Clock transparency attached.");
    } finally {
      setUploadingTransparency(false);
    }
  });
  const uploadOriginal = (source: File) => void run(async () => {
    if (!photo || !fileIsJpeg(source.name)) throw new Error("Choose a JPEG for the original photo.");
    const body = new FormData();
    body.set("image", source);
    setOriginalUploading(true);
    try {
      const saved = await api<ScannedPhoto>(`/api/awim${path}/photos/${photo.photoId}/original-image-upload`, {
        method: "PUT", body, signal: abort.current.signal,
      });
      updatePhoto(saved);
      setNotice(`Original JPEG attached. ${metadataNotice(saved.metadataScan)}`);
    } finally {
      setOriginalUploading(false);
    }
  });
  const clearOriginal = (originalId: number) => void run(async () => {
    if (!photo) return;
    updatePhoto(await service<Photo>(`${path}/photos/${photo.photoId}/original-images/${originalId}`, "DELETE"));
    setNotice("Original JPEG removed.");
  });
  const scanMetadata = (originalId?: number) => void run(async () => {
    if (!photo) return;
    const photoPath = `${path}/photos/${photo.photoId}`;
    const saved = originalId !== undefined
      ? await service<ScannedPhoto>(`${photoPath}/original-images/${originalId}/metadata-scan`, "POST", { replaceSourceMetadata })
      : await service<ScannedPhoto>(`${photoPath}/transparency-scan`, "POST", { replaceSourceMetadata });
    updatePhoto(saved);
    setReplaceSourceMetadata(false);
    setNotice(metadataNotice(saved.metadataScan));
  });
  const clearImage = () => void run(async () => {
    if (!photo?.selectedImage || photo.basename) return;
    updatePhoto(await service<Photo>(`${path}/photos/${photo.photoId}/image`, "DELETE"));
    setNotice("Clock transparency removed.");
  });
  const finalize = () => void run(async () => {
    if (!photo?.selectedImage?.storageKey || !calibrationReady || dirty || needsOffset) return;
    const result = await service<{ basename: string; uploadedFilename: string; calibrationId: number }>(
      `${path}/photos/${photo.photoId}/transparency-finalize`, "POST", {
        calibrationId: shoot.calibrationId,
        ...(reviewedTime.trim() ? { cameraCaptureUtc: reviewedTime.trim() } : {}),
      },
    );
    updatePhoto({ ...photo, basename: result.basename, uploadedFilename: result.uploadedFilename, calibrationId: result.calibrationId });
    setNotice(`Finalized ${result.basename}.`);
  });

  return <section className="awim-panel awim-stack" aria-busy={working}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!locationChanged && !calibrationChanged) return;
      void run(async () => {
        const updated = await service<Shoot>(path, "PATCH", {
          ...(locationChanged ? { locationId: location ? Number(location) : null } : {}),
          ...(calibrationChanged ? { calibrationId: calibrationId ? Number(calibrationId) : null } : {}),
        });
        setShoot(updated);
        setCalibrationId(String(updated.calibrationId ?? ""));
        setNotice("Batch settings saved.");
      });
    }}>
      <fieldset className="awim-batch-row" aria-label="Batch settings" disabled={working}>
        {batchPicker}
        <label>Astronomical location<select value={location} disabled={!shoot.photos.length} onChange={(event) => setLocation(event.target.value)}>
          {sharedLocations.size > 1 && <option value="mixed" disabled>Mixed locations</option>}
          <option value="">No town center selected</option>
          {centers.map((center) => <option key={center.locationId} value={center.locationId}>
            {center.name || `${center.latitude}, ${center.longitude}`}
          </option>)}
        </select></label>
        <label>Batch camera calibration
          <select value={calibrationId} disabled={!calibrations.length} onChange={(event) => setCalibrationId(event.target.value)}>
            <option value="">Choose a saved calibration</option>
            {calibrations.map((calibration) => <option key={calibration.calibrationId} value={calibration.calibrationId}>
              {calibration.cameraName} · {calibration.lensName} · {calibration.focalLengthMm} mm · {calibration.imageWidth} × {calibration.imageHeight} · #{calibration.calibrationId}
            </option>)}
          </select>
        </label>
        <div className="awim-batch-save">
          <button disabled={!locationChanged && !calibrationChanged}>Save batch settings</button>
        </div>
      </fieldset>
    </form>
    <div className="awim-capture-pair">
      <div className="awim-capture-side">
        <label>Recorded capture<select value={photoId ?? ""} disabled={working || !shoot.photos.length} onChange={(event) => {
          setPhotoId(event.target.value ? Number(event.target.value) : null);
          setReviewedTime("");
          setReplaceSourceMetadata(false);
          setDirty(false);
          setError("");
          setNotice("");
        }}>
          <option value="">Select a recorded capture</option>
          {shoot.photos.map((item) => <option key={item.photoId} value={item.photoId}>
            {frames(item)}{item.measurements.PointName ? ` · ${item.measurements.PointName}` : ""}
            {item.basename ? " · Finalized" : ""}
          </option>)}
        </select></label>
        {photo && <p className="awim-muted">Phone recorded {new Date(photo.recordedAtUtc).toLocaleString()}</p>}
      </div>
      <div className="awim-capture-side" role="group" aria-label="Photos for this capture">
        <CaptureUpload role="original" enabled={!!photo && !working} upload={uploadOriginal} />
        {photo?.originalImages?.map((original) => <div className="awim-actions" key={original.originalId}>
          <span>{original.filename}</span>
          <button type="button" disabled={working} aria-label={`Re-scan metadata for ${original.filename}`}
            onClick={() => scanMetadata(original.originalId)}>Re-scan original metadata</button>
          <button type="button" disabled={working} aria-label={`Remove ${original.filename}`}
            onClick={() => clearOriginal(original.originalId)}>Remove original</button>
        </div>)}
        <CaptureUpload role="transparency" enabled={canAttach && !working} upload={uploadImage} />
        {photo && <div className="awim-actions">
          <p><strong>Clock transparency</strong> {photo.selectedImage?.filename ?? photo.uploadedFilename ?? "None"}</p>
          {photo.selectedImage?.storageKey && <button type="button" disabled={working} onClick={() => scanMetadata()}>Re-scan transparency metadata</button>}
          {canAttach && photo.selectedImage && <button type="button" disabled={working} onClick={clearImage}>Remove transparency</button>}
        </div>}
        {!!(photo?.originalImages?.length || photo?.selectedImage) && <label className="awim-check">
          <input type="checkbox" checked={replaceSourceMetadata} disabled={working}
            onChange={(event) => setReplaceSourceMetadata(event.target.checked)} />
          Replace saved metadata for the scanned file
        </label>}
        {originalUploading && <p role="status">Uploading and scanning original JPEG…</p>}
        {uploadingTransparency && <p role="status">Uploading clock transparency to AWIM…</p>}
      </div>
    </div>
    {!shoot.photos.length && <p className="awim-muted">Record a capture on the phone to start reviewing this batch.</p>}
    {error && <p role="alert" className="awim-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {photo?.selectedImage?.storageKey && <AwimPhotoAngles key={`${photo.photoId}:${photo.selectedImage.storageKey}:${shoot.calibrationId}:${detailsVersion}`}
      photoPath={`${path}/photos/${photo.photoId}`} file={photo.selectedImage}
      calibrationId={shoot.calibrationId} finalized={!!photo.basename}
      unavailable={needsOffset ? "Enter the reference offset to preview the angles."
        : dirty ? "Save the photo details to preview the updated angles."
        : calibrationReady ? "" : "Save the batch camera calibration to preview the angles."} />}
    {photo && <>
      <h3>Photo details</h3>
      <PhotoEditor key={`${photo.photoId}:${detailsVersion}`} photo={photo} busy={working} onDirty={setDirty}
        save={(changes) => run(async () => {
          updatePhoto(await service<Photo>(`${path}/photos/${photo.photoId}`, "PATCH", changes));
          setDetailsVersion((previous) => previous + 1);
          setNotice("Photo details saved.");
        })} />
      {needsOffset && <ReferenceOffsetForm key={photo.photoId} photo={photo} disabled={working || dirty}
        save={(offset) => void run(async () => {
          const result = await service<{ shoot: Shoot; updatedCount: number }>(
            `${path}/photos/${photo.photoId}/reference-offset`, "PATCH", { offset },
          );
          setShoot(result.shoot);
          setDetailsVersion((previous) => previous + 1);
          setNotice(result.updatedCount === 1 ? "Resolved azimuth for 1 photo."
            : result.updatedCount ? `Resolved azimuths for ${result.updatedCount} photos.` : "Reference offset already saved.");
        })} />}
      {openClock && <button type="button" disabled={working} onClick={() => openClock({
        photoId: photo.photoId,
        previewUrl: photo.selectedImage?.storageKey ? `/api/awim${path}/photos/${photo.photoId}/transparency` : undefined,
      })}>Open in Astronomical Clock</button>}
      {photo.calibrationId != null && <p>Camera calibration #{photo.calibrationId}</p>}
    </>}
    <div className="awim-stack awim-finalize">
      <h3>AWIM tag</h3>
      {photo && !photo.basename && <>
        <label>
          <span>Reviewed camera capture time (optional) · <code>2026-12-18T22:12:00Z</code> or <code>2026-12-18T17:12:00-05:00</code></span>
          <input disabled={working} value={reviewedTime} onChange={(event) => setReviewedTime(event.target.value)} />
        </label>
        {!calibrationReady && <p>{calibrations.length ? "Choose and save the batch calibration to generate the AWIM tag."
          : "Create a camera calibration below, then select and save it for this batch."}</p>}
        {dirty && <p>Save the photo details before finalizing.</p>}
        {needsOffset && <p>Resolve the reference offset before finalizing.</p>}
        <button type="button" className="awim-primary"
          disabled={working || !photo.selectedImage?.storageKey || !calibrationReady || dirty || !!needsOffset} onClick={finalize}>
          Finalize AWIM tag
        </button>
      </>}
    </div>
  </section>;
}

function CaptureUpload({ role, enabled, upload }: {
  role: ImageRole; enabled: boolean; upload: (file: File) => void;
}) {
  const original = role === "original";
  return <label>{original ? "Upload original JPG" : "Upload clock transparency"}
    <input type="file" disabled={!enabled} accept={original ? ".jpg,.jpeg,image/jpeg" : ".png,image/png"}
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) upload(file);
      }} />
  </label>;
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
  const batchPicker = <div className="awim-batch-picker">
    <label>Batch<select value={selected} disabled={loading || !shoots.length} onChange={(event) => {
      setError("");
      setSelected(event.target.value);
    }}>
      <option value="">{loading ? "Loading batches…" : "Select a batch"}</option>
      {shoots.map((item) => <option value={item.slug} key={item.slug}>{item.name}</option>)}
    </select></label>
    <button type="button" onClick={() => setReload((value) => value + 1)} disabled={loading}>Refresh batches</button>
  </div>;
  const activeShoot = shoot?.slug === selected ? shoot : null;
  return <div className="awim-stack">
    {activeShoot ? <ShootReview key={activeShoot.slug} shoot={activeShoot} batchPicker={batchPicker}
      centers={centers} openClock={openClock} calibrations={calibrations} /> : batchPicker}
    {error && <p role="alert" className="awim-error">{error}</p>}
    {!loading && !error && !shoots.length && <p>Start a batch in AWIM on the phone.</p>}
    {selected && !activeShoot && !error && <p role="status">Opening batch…</p>}
    <CameraCalibration calibrations={calibrations} onSaved={() => { void refreshCalibrations(); }} />
    {calibrationListError && <p role="status">Saved calibrations are unavailable. {calibrationListError}</p>}
  </div>;
}

export function AwimScreen({ captureEnabled, clockAdminEnabled }: { captureEnabled: boolean; clockAdminEnabled: boolean }) {
  const [view, setView] = useState<"capture" | "clock">("capture");
  const [clockOpened, setClockOpened] = useState(false);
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
      <button type="button" aria-pressed={!clockVisible} onClick={() => setView("capture")}>AWIM capture</button>
      <button type="button" aria-pressed={clockVisible} onClick={() => openClock()}>Astronomical Clock</button>
    </div>}
    {captureEnabled && <div hidden={clockVisible}><AwimCapture openClock={clockAdminEnabled ? openClock : undefined} /></div>}
    {clockAdminEnabled && (clockOpened || clockVisible) && <div ref={clockSection} tabIndex={-1} hidden={!clockVisible}>
      <ClockAdmin key={selectionVersion} initial={selection} />
    </div>}
  </div>;
}

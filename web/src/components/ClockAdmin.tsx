import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { uploadStoredSource } from "../r2-multipart";

type Group = { groupId: number; slug: string | null; name: string | null; type: string };
type Photo = {
  photoId: number;
  basename: string | null;
  uploadedFilename: string | null;
  siteName: string | null;
  description: string | null;
  capturedAtUtc: string | null;
  hasAwimTag: boolean;
  clockImageObjectKey: string | null;
  imageUrl: string | null;
  imageVariants?: { url: string; width: number; height: number }[];
};
type PhotoDetail = Photo & { groups: Group[] };
type Publication = {
  photoId: number; group: Group; clockImageObjectKey: string; imageUrl: string;
  width: number; height: number; byteSize: number;
};
type Page<T> = { items: T[]; nextAfterId: number | null };
type SavedPng = { fileId: number; originalFilename: string };
export type ClockPhotoSelection = { photoId: number; png?: SavedPng };

const clockApi = <T,>(path: string, options?: RequestInit) => api<T>(`/api/clock-admin${path}`, options);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const photoName = (photo: Photo) => photo.basename || photo.uploadedFilename || photo.siteName || `Photo #${photo.photoId}`;
const groupName = (group: Group) => `${group.name || group.slug || `Group #${group.groupId}`} (${group.type})`;
const pngFilename = (name: string | null): name is string => Boolean(name && /\.png$/iu.test(name));

function useClockPages<T>(path: string, refresh: number) {
  const [page, setPage] = useState<Page<T>>({ items: [], nextAfterId: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);

  function load(signal: AbortSignal, afterId: number | null) {
    setLoading(true);
    setError("");
    const separator = path.includes("?") ? "&" : "?";
    const target = afterId === null ? path : `${path}${separator}afterId=${afterId}`;
    void clockApi<Page<T>>(target, { signal }).then((result) => {
      if (!signal.aborted) setPage((previous) => ({
        items: afterId === null ? result.items : [...previous.items, ...result.items],
        nextAfterId: result.nextAfterId,
      }));
    }).catch((failure) => { if (!signal.aborted) setError(errorText(failure)); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
  }

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setPage({ items: [], nextAfterId: null });
    load(request.signal, null);
    return () => request.abort();
  }, [path, refresh]);

  return { ...page, loading, error, setPage, loadMore: () => {
    if (!loading && controller.current && page.nextAfterId !== null) load(controller.current.signal, page.nextAfterId);
  } };
}

function ClockPublication({ photo, groups, initialPng, busy, setBusy, onPublished }: {
  photo: PhotoDetail; groups: Group[]; initialPng?: SavedPng; busy: boolean;
  setBusy: (busy: boolean) => void; onPublished: (result: Publication) => void;
}) {
  const [groupId, setGroupId] = useState("");
  const [png, setPng] = useState<SavedPng | undefined>(initialPng);
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<SavedPng[] | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [receipt, setReceipt] = useState<Publication | null>(null);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const destination = groups.find((group) => String(group.groupId) === groupId);

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    return () => request.abort();
  }, []);

  async function run(label: string, work: (signal: AbortSignal) => Promise<void>) {
    const signal = controller.current?.signal;
    if (!signal || lock.current) return;
    lock.current = true;
    setBusy(true);
    setWorking(label);
    setError("");
    try { await work(signal); }
    catch (failure) { if (!signal.aborted) setError(errorText(failure)); }
    finally {
      lock.current = false;
      if (!signal.aborted) { setBusy(false); setWorking(""); setProgress(null); }
    }
  }

  function selectPng(file?: SavedPng) {
    setPng(file);
    setConfirmed(false);
    setReceipt(null);
  }

  function search() {
    void run("Finding PNGs…", async (signal) => {
      const params = new URLSearchParams({ mediaKind: "image", limit: "500", query: query.trim() });
      const result = await api<{ files: Array<{ fileId: number; originalFilename: string | null }> }>(`/api/files?${params}`, { signal });
      setFiles(result.files.flatMap(({ fileId, originalFilename }) => pngFilename(originalFilename)
        ? [{ fileId, originalFilename }] : []));
    });
  }

  function upload(source: File) {
    void run("Saving PNG to Files…", async (signal) => {
      if (!pngFilename(source.name)) throw new Error("Choose a PNG file.");
      if (!source.size) throw new Error("The PNG is empty.");
      if (source.size > 100_000_000) throw new Error("PNG exceeds 100 MB.");
      setProgress(0);
      selectPng(await uploadStoredSource(source, "awim-photo", {
        signal, onProgress: (sent, total) => setProgress(Math.round(sent / total * 100)),
      }));
    });
  }

  function publish() {
    if (!png || !destination || !confirmed) return;
    void run("Publishing to the clock…", async (signal) => {
      setReceipt(null);
      const result = await clockApi<Publication>(`/groups/${destination.groupId}/photos/${photo.photoId}`, {
        method: "PUT", body: JSON.stringify({ fileId: png.fileId }), signal,
      });
      setReceipt(result);
      setConfirmed(false);
      onPublished(result);
    });
  }

  if (!photo.hasAwimTag) return <p>Finalize the AWIM tag before publishing.</p>;
  return <div className="awim-stack awim-finalize">
    <h3>Publish a clock image</h3>
    {photo.clockImageObjectKey && <p>Use the same PNG to add this photo to another destination.</p>}
    <label>Destination<select value={groupId} disabled={busy || !groups.length} onChange={(event) => {
      setGroupId(event.target.value); setConfirmed(false); setReceipt(null);
    }}>
      <option value="">{groups.length ? "Select a clock or glockenspiel" : "No destinations loaded"}</option>
      {groups.map((group) => <option key={group.groupId} value={group.groupId}>{groupName(group)}
        {photo.groups.some((member) => member.groupId === group.groupId) ? " · Already linked" : ""}</option>)}
    </select></label>
    <form className="awim-actions" onSubmit={(event) => { event.preventDefault(); search(); }}>
      <label>Find a stored PNG<input value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} /></label>
      <button disabled={busy}>Search Files</button>
    </form>
    {files && <label>Stored PNG<select value={png?.fileId ?? ""} disabled={busy} onChange={(event) => {
      selectPng(files.find((file) => String(file.fileId) === event.target.value));
    }}>
      <option value="">{files.length ? "Select a PNG" : "No matching PNGs"}</option>
      {png && !files.some((file) => file.fileId === png.fileId) && <option value={png.fileId}>{png.originalFilename} (#{png.fileId})</option>}
      {files.map((file) => <option value={file.fileId} key={file.fileId}>{file.originalFilename} (#{file.fileId})</option>)}
    </select></label>}
    <label>Upload a finished PNG to Files<input type="file" accept=".png,image/png" disabled={busy} onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) upload(file);
    }} /></label>
    {png && <>
      <p>{png.originalFilename} (file #{png.fileId})</p>
      <img className="awim-preview clock-mask-preview" src={`/api/files/${png.fileId}/preview`} alt={`Sky mask preview for ${png.originalFilename}`} />
      <label className="awim-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
        I reviewed the sky mask and verified this PNG uses the full calibrated frame.
      </label>
    </>}
    <button type="button" className="awim-primary" disabled={busy || !destination || !png || !confirmed} onClick={publish}>Publish PNG</button>
    {working && <p role="status">{working}{progress === null ? "" : ` ${progress}%`}</p>}
    {error && <p role="alert" className="awim-error">{error}</p>}
    {receipt && <p role="status">Published to {groupName(receipt.group)}. {receipt.width} × {receipt.height} pixels, {receipt.byteSize.toLocaleString()} bytes. <a href={receipt.imageUrl} target="_blank" rel="noreferrer">Open published PNG</a></p>}
  </div>;
}

export function ClockAdmin({ initial, onBusyChange }: {
  initial: ClockPhotoSelection | null; onBusyChange: (busy: boolean) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [published, setPublished] = useState(0);
  const [photoRefresh, setPhotoRefresh] = useState(0);
  const [groupFilter, setGroupFilter] = useState<Group>();
  const [photoId, setPhotoId] = useState<number | null>(initial?.photoId ?? null);
  const [lookup, setLookup] = useState("");
  const [detail, setDetail] = useState<PhotoDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [busy, setBusy] = useState(false);
  const groups = useClockPages<Group>("/groups", refresh);
  const photos = useClockPages<Photo>(groupFilter ? `/photos?groupId=${groupFilter.groupId}` : "/photos", refresh + photoRefresh);

  useEffect(() => {
    if (!photoId) return;
    const request = new AbortController();
    setDetailLoading(true);
    setDetailError("");
    void clockApi<PhotoDetail>(`/photos/${photoId}`, { signal: request.signal }).then((photo) => {
      if (!request.signal.aborted) setDetail(photo);
    }).catch((failure) => { if (!request.signal.aborted) setDetailError(errorText(failure)); })
      .finally(() => { if (!request.signal.aborted) setDetailLoading(false); });
    return () => request.abort();
  }, [photoId, refresh, published]);

  function applyPublication(result: Publication) {
    const { group, clockImageObjectKey, imageUrl } = result;
    const image = { clockImageObjectKey, imageUrl };
    setDetail((photo) => photo?.photoId === result.photoId ? {
      ...photo, ...image, groups: [...photo.groups.filter((member) => member.groupId !== group.groupId), group]
        .sort((left, right) => left.groupId - right.groupId),
    } : photo);
    photos.setPage((page) => ({ ...page, items: page.items.map((photo) => photo.photoId === result.photoId ? { ...photo, ...image } : photo) }));
    if (groupFilter?.groupId === group.groupId && !photos.items.some((photo) => photo.photoId === result.photoId)) {
      setPhotoRefresh((version) => version + 1);
    }
    setPublished((version) => version + 1);
  }

  const photo = detail?.photoId === photoId ? detail : null;
  return <div className="awim-review" aria-busy={busy}>
    <section className="awim-panel awim-stack">
      <h2>Clock photo catalog</h2>
      <div className="awim-actions">
        <label>Filter by destination<select value={groupFilter?.groupId ?? ""} disabled={busy || !groups.items.length} onChange={(event) => {
          setGroupFilter(groups.items.find((group) => String(group.groupId) === event.target.value));
        }}>
          <option value="">All photos</option>
          {groupFilter && !groups.items.some((group) => group.groupId === groupFilter.groupId) &&
            <option value={groupFilter.groupId}>{groupName(groupFilter)}</option>}
          {groups.items.map((group) => <option key={group.groupId} value={group.groupId}>{groupName(group)}</option>)}
        </select></label>
        {groups.nextAfterId !== null && <button type="button" disabled={busy || groups.loading} onClick={groups.loadMore}>Load more destinations</button>}
        <button type="button" disabled={busy || groups.loading || photos.loading || detailLoading}
          onClick={() => setRefresh((value) => value + 1)}>Refresh catalog</button>
      </div>
      {groups.loading && <p role="status">Loading destinations…</p>}
      {groups.error && <p role="alert" className="awim-error">{groups.error}</p>}
      {!groups.loading && !groups.error && !groups.items.length && <p>No clock or glockenspiel destinations found.</p>}
    </section>
    <section className="awim-panel awim-stack">
      <h2>Photos</h2>
      <form className="awim-actions" onSubmit={(event) => { event.preventDefault(); setPhotoId(Number(lookup)); }}>
        <label>Photo ID<input type="number" min={1} max={2_147_483_647} step={1} required value={lookup} disabled={busy} onChange={(event) => setLookup(event.target.value)} /></label>
        <button disabled={busy}>Open photo</button>
      </form>
      {photos.loading && <p role="status">Loading photos…</p>}
      {photos.error && <p role="alert" className="awim-error">{photos.error}</p>}
      {!photos.loading && !photos.error && !photos.items.length && <p>No photos found.</p>}
      {!!photos.items.length && <ul className="awim-uploads clock-photo-list">{photos.items.map((item) => <li key={item.photoId}>
        <button type="button" aria-pressed={item.photoId === photoId} disabled={busy} onClick={() => setPhotoId(item.photoId)}>
          {photoName(item)} <small>#{item.photoId} · {item.clockImageObjectKey ? "Published" : item.hasAwimTag ? "Ready to publish" : "AWIM tag missing"}</small>
        </button>
      </li>)}</ul>}
      {photos.nextAfterId !== null && <button type="button" disabled={busy || photos.loading} onClick={photos.loadMore}>Load more photos</button>}
    </section>
    <section className="awim-panel awim-stack">
      <h2>Photo details</h2>
      {!photoId && <p>Choose a photo to see its details.</p>}
      {detailLoading && <p role="status">Opening photo…</p>}
      {detailError && <p role="alert" className="awim-error">{detailError}</p>}
      {photo && <>
        <h3>{photoName(photo)} <small>#{photo.photoId}</small></h3>
        {!!photo.description && <p>{photo.description}</p>}
        <dl className="clock-photo-details">
          {photo.siteName && <><dt>Site</dt><dd>{photo.siteName}</dd></>}
          {photo.uploadedFilename && <><dt>Uploaded filename</dt><dd>{photo.uploadedFilename}</dd></>}
          {photo.capturedAtUtc && <><dt>Captured</dt><dd>{new Date(photo.capturedAtUtc).toLocaleString()}</dd></>}
          <dt>AWIM tag</dt><dd>{photo.hasAwimTag ? "Finalized" : "Missing"}</dd>
          <dt>Groups</dt><dd>{photo.groups.length ? photo.groups.map(groupName).join(", ") : "None"}</dd>
          {photo.clockImageObjectKey && <><dt>Image key</dt><dd>{photo.clockImageObjectKey}</dd></>}
        </dl>
        {photo.imageUrl && <a href={photo.imageUrl} target="_blank" rel="noreferrer">
          <img className="awim-preview" src={photo.imageVariants?.[0]?.url ?? photo.imageUrl} alt={`Published image for ${photoName(photo)}`} />
          Open published image
        </a>}
        {photo.imageVariants?.length ? <div className="awim-actions">{photo.imageVariants.map((variant) =>
          <a key={variant.url} href={variant.url} target="_blank" rel="noreferrer">{variant.width} × {variant.height}</a>)}</div> : null}
        <ClockPublication key={photo.photoId} photo={photo} groups={groups.items}
          initialPng={photo.photoId === initial?.photoId ? initial.png : undefined}
          busy={busy || detailLoading} setBusy={(value) => { setBusy(value); onBusyChange(value); }} onPublished={applyPublication} />
      </>}
    </section>
  </div>;
}

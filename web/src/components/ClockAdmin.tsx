import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";

type GroupType = "clock" | "tag" | "glockenspiel";
type Group = { groupId: number; slug: string | null; name: string | null; type: GroupType };
type TownSquare = { locationId: number; name: string | null; latitude: number; longitude: number };
type Photo = {
  photoId: number;
  basename: string | null;
  uploadedFilename: string | null;
  siteName: string | null;
  description: string | null;
  capturedAtUtc: string | null;
  locationId: number | null;
  locationName: string | null;
  groups: Group[];
  imageUrl: string | null;
  imageVariants?: { url: string; width: number; height: number }[];
};
type Catalog = { photos: Photo[]; groups: Group[]; locations: TownSquare[] };
type Page<T> = { items: T[]; nextAfterId: number | null };
type CreateKind = "clock" | "tag" | "location";
export type ClockPhotoSelection = { photoId: number; fileId?: number };
type Edit = { selection: ClockPhotoSelection } | { kind: CreateKind };

const groupTypes = [["clock", "Clocks"], ["tag", "Tags"], ["glockenspiel", "Glockenspiels"]] as const;
const creationLabels = { clock: "New clock", tag: "New tag", location: "New town square" };
const clockApi = <T,>(path: string, options?: RequestInit) => api<T>(`/api/clock-admin${path}`, options);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const photoName = (photo: Photo) => photo.basename || photo.uploadedFilename || photo.siteName || `Photo #${photo.photoId}`;
const groupName = (group: Group) => group.name || group.slug || `Group #${group.groupId}`;
const locationName = (locationId: number | null, name: string | null) =>
  name || (locationId === null ? "No location" : `Location #${locationId}`);

async function readCatalogPages<T>(path: string, signal: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let afterId = 0;
  while (true) {
    const page = await clockApi<Page<T>>(`${path}?afterId=${afterId}&limit=100`, { signal });
    items.push(...page.items);
    if (page.nextAfterId === null) return items;
    if (page.nextAfterId <= afterId) throw new Error("The catalog cursor did not advance. Refresh to try again.");
    afterId = page.nextAfterId;
  }
}

function CatalogDialog({ title, onDismiss, busy, children }: {
  title: string; onDismiss: () => void; busy: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return <dialog ref={ref} className="awim-panel awim-clock-dialog" aria-labelledby="awim-clock-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onDismiss(); }}>
    <div className="awim-stack">
      <div className="awim-clock-dialog-header">
        <h2 id="awim-clock-dialog-title">{title}</h2>
        <button type="button" disabled={busy} onClick={onDismiss}>Close</button>
      </div>
      {children}
    </div>
  </dialog>;
}

function PhotoMembershipEditor({ selection, groups, locations, onDismiss, onSave }: {
  selection: ClockPhotoSelection; groups: Group[]; locations: TownSquare[];
  onDismiss: () => void; onSave: (photo: Photo) => void;
}) {
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [location, setLocation] = useState("");
  const [checked, setChecked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const request = new AbortController();
    void clockApi<Photo>(`/photos/${selection.photoId}`, { signal: request.signal }).then((value) => {
      if (!request.signal.aborted) {
        setPhoto(value);
        setLocation(String(value.locationId ?? ""));
        setChecked(value.groups.map((group) => group.groupId));
      }
    }).catch((failure) => { if (!request.signal.aborted) setError(errorText(failure)); });
    return () => request.abort();
  }, [selection.photoId]);

  const original = new Set(photo?.groups.map(({ groupId }) => groupId));
  const extraGroups = photo?.groups.filter((group) => !groups.some((item) => item.groupId === group.groupId)) ?? [];
  const choices = [...groups, ...extraGroups];
  const selected = new Set(checked);
  const addGroupIds = checked.filter((id) => !original.has(id));
  const removeGroupIds = Array.from(original).filter((id) => !selected.has(id));
  const locationId = location ? Number(location) : null;
  const moved = !!photo && photo.locationId !== locationId;
  const changed = moved || addGroupIds.length > 0 || removeGroupIds.length > 0;
  const previewUrl = photo?.imageVariants?.[0]?.url || photo?.imageUrl
    || (selection.fileId ? `/api/files/${selection.fileId}/preview` : null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!photo || !changed || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await clockApi<Photo>(`/photos/${photo.photoId}`, {
        method: "PATCH", body: JSON.stringify({ addGroupIds, removeGroupIds, ...(moved ? { locationId } : {}) }),
      });
      onSave(updated);
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }

  return <CatalogDialog title={photo ? `Edit ${photoName(photo)}` : `Edit photo #${selection.photoId}`}
    busy={busy} onDismiss={onDismiss}>
    {!photo && !error && <p role="status">Opening photo…</p>}
    {error && <p role="alert" className="awim-error">{error}</p>}
    {photo && <>
      {previewUrl && <img className="awim-preview" src={previewUrl} alt={photoName(photo)} />}
      {photo.description && <p>{photo.description}</p>}
      <form className="awim-stack" onSubmit={(event) => void save(event)}>
        <label>Astronomical location<select value={location} disabled={busy} onChange={(event) => setLocation(event.target.value)}>
          <option value="">No location</option>
          {photo.locationId !== null && !locations.some((place) => place.locationId === photo.locationId)
            && <option value={photo.locationId} disabled>{locationName(photo.locationId, photo.locationName)}</option>}
          {locations.map((place) => <option key={place.locationId} value={place.locationId}>
            {locationName(place.locationId, place.name)}
            {place.name && locations.some((other) => other.locationId !== place.locationId && other.name === place.name)
              ? ` (#${place.locationId})` : ""}
          </option>)}
        </select></label>
        <div className="awim-clock-memberships">
          {groupTypes.map(([type, label]) => {
            const options = choices.filter((group) => group.type === type);
            return <fieldset key={type} disabled={busy}>
              <legend>{label}</legend>
              {options.length === 0 && <p className="awim-muted">None configured</p>}
              {options.map((group) => <label key={group.groupId} className="awim-check">
                <input type="checkbox" checked={selected.has(group.groupId)} onChange={(event) => {
                  const include = event.currentTarget.checked;
                  setChecked((previous) => include ? [...previous, group.groupId] : previous.filter((id) => id !== group.groupId));
                }} />
                {groupName(group)}
                {options.some((other) => other.groupId !== group.groupId && groupName(other) === groupName(group))
                  ? ` (${group.slug || `#${group.groupId}`})` : ""}
              </label>)}
            </fieldset>;
          })}
        </div>
        <div className="awim-actions"><button className="awim-primary" disabled={busy || !changed}>
          {busy ? "Saving…" : "Save photo settings"}
        </button></div>
      </form>
    </>}
  </CatalogDialog>;
}

function CatalogCreator({ kind, onDismiss, onGroup, onLocation }: {
  kind: CreateKind; onDismiss: () => void; onGroup: (group: Group) => void; onLocation: (location: TownSquare) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get("name") ?? "").trim();
    if (!name) { setError("Enter a name."); return; }
    setBusy(true);
    setError("");
    try {
      if (kind === "location") {
        const latitude = Number(fields.get("latitude"));
        const longitude = Number(fields.get("longitude"));
        onLocation(await clockApi<TownSquare>("/locations", {
          method: "POST", body: JSON.stringify({ name, latitude, longitude }),
        }));
      } else {
        const slug = kind === "clock" ? String(fields.get("slug") ?? "").trim() : undefined;
        onGroup(await clockApi<Group>("/groups", {
          method: "POST", body: JSON.stringify({ type: kind, name, slug }),
        }));
      }
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }
  return <CatalogDialog title={creationLabels[kind]} busy={busy} onDismiss={onDismiss}>
    <form className="awim-stack" onSubmit={(event) => void save(event)}>
      <label>Name<input name="name" required maxLength={kind === "clock" ? 256 : 255} disabled={busy} /></label>
      {kind === "clock" && <label>Clock slug (optional)<input name="slug" maxLength={100} disabled={busy}
        placeholder="Derived from the name" pattern="[a-z0-9]+(-[a-z0-9]+)*" /></label>}
      {kind === "location" && <div className="awim-fields">
        <label>Latitude<input name="latitude" required type="number" min={-90} max={90} step="any" disabled={busy} /></label>
        <label>Longitude<input name="longitude" required type="number" min={-180} max={180} step="any" disabled={busy} /></label>
      </div>}
      {error && <p role="alert" className="awim-error">{error}</p>}
      <div className="awim-actions"><button className="awim-primary" disabled={busy}>{busy ? "Saving…" : "Create"}</button></div>
    </form>
  </CatalogDialog>;
}

export function ClockAdmin({ initial }: { initial: ClockPhotoSelection | null }) {
  const [catalog, setCatalog] = useState<Catalog>({ photos: [], groups: [], locations: [] });
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [edit, setEdit] = useState<Edit | null>(initial ? { selection: initial } : null);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setLoading(true);
    setError("");
    void Promise.all([
      readCatalogPages<Photo>("/photos", signal),
      readCatalogPages<Group>("/groups", signal),
      readCatalogPages<TownSquare>("/locations", signal),
    ]).then(([photos, groups, locations]) => {
      if (!signal.aborted) setCatalog({ photos, groups, locations });
    }).catch((failure) => { if (!signal.aborted) setError(errorText(failure)); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [refresh]);

  const sections = new Map<number | null, { name: string; photos: Photo[] }>();
  for (const photo of catalog.photos) {
    const section = sections.get(photo.locationId);
    if (section) section.photos.push(photo);
    else sections.set(photo.locationId, { name: locationName(photo.locationId, photo.locationName), photos: [photo] });
  }
  const rows = Array.from(sections.entries()).sort(([leftId, left], [rightId, right]) =>
    leftId === null ? 1 : rightId === null ? -1 : left.name.localeCompare(right.name));

  function close(message: string) {
    setEdit(null);
    setNotice(message);
  }

  return <section className="awim-panel awim-stack">
    <h2>Clock photo catalog</h2>
    <div className="awim-actions">
      {(["location", "clock", "tag"] as const).map((kind) => <button key={kind} type="button"
        disabled={loading} onClick={() => { setNotice(""); setEdit({ kind }); }}>{creationLabels[kind]}</button>)}
      <button type="button" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>Refresh catalog</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {loading && <p role="status">Loading clock photos…</p>}
    {error && <p role="alert" className="awim-error">{error}</p>}
    {!loading && !error && !rows.length && <p>No photos found.</p>}
    {rows.length > 0 && <div className="awim-clock-table-scroll">
      <table className="awim-clock-table" aria-label="Clock photos by location">
        <thead><tr>
          <th scope="col">Photo</th>
          {groupTypes.map(([type, label]) => <th key={type} scope="col">{label}</th>)}
          <th scope="col">Actions</th>
        </tr></thead>
        {rows.map(([id, section]) => <tbody key={id ?? "unassigned"}>
          <tr className="awim-clock-location"><th scope="rowgroup" colSpan={5}>{section.name}
            {id !== null && rows.some(([otherId, other]) => otherId !== id && other.name === section.name) ? ` (#${id})` : ""}
          </th></tr>
          {section.photos.map((photo) => <tr key={photo.photoId}>
            <th scope="row">{photoName(photo)} <small>#{photo.photoId}</small>
              {photo.capturedAtUtc && <small className="awim-clock-photo-date">{new Date(photo.capturedAtUtc).toLocaleString()}</small>}
            </th>
            {groupTypes.map(([type]) => <td key={type}>{photo.groups.filter((group) => group.type === type).map(groupName).join(", ") || "—"}</td>)}
            <td><button type="button" disabled={loading || !!error} aria-label={`Edit ${photoName(photo)}, photo ${photo.photoId}`}
              onClick={() => { setNotice(""); setEdit({ selection: { photoId: photo.photoId } }); }}>Edit</button></td>
          </tr>)}
        </tbody>)}
      </table>
    </div>}
    {edit && "selection" in edit && !loading && !error && <PhotoMembershipEditor key={edit.selection.photoId} selection={edit.selection}
      groups={catalog.groups} locations={catalog.locations} onDismiss={() => setEdit(null)} onSave={(photo) => {
        setCatalog((previous) => ({ ...previous,
          photos: previous.photos.map((item) => item.photoId === photo.photoId ? photo : item),
        }));
        close(`Saved ${photoName(photo)}.`);
      }} />}
    {edit && "kind" in edit && <CatalogCreator kind={edit.kind} onDismiss={() => setEdit(null)} onGroup={(group) => {
      setCatalog((previous) => ({ ...previous, groups: [...previous.groups.filter((item) => item.groupId !== group.groupId), group] }));
      close(`Saved ${groupName(group)}.`);
    }} onLocation={(location) => {
      setCatalog((previous) => ({ ...previous, locations: [...previous.locations.filter((item) => item.locationId !== location.locationId), location] }));
      close(`Saved ${locationName(location.locationId, location.name)}.`);
    }} />}
  </section>;
}

import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import {
  durationMinutes, formatDurationClock, parseDurationClock, updateEventTiming,
} from "../../../public/event-date-time.js";
import { ApiError, api } from "../api";
import { copyText } from "../clipboard";
import { formatDisplayDate } from "../date-format";
import { formatDirectorTime, normalizeDirectorTime, parseDirectorTime } from "../director-time";
import { useApi } from "../hooks";
import type { CalendarEvent, CalendarRoutine, Entity, LinkedTodo } from "../types";
import {
  ObjectSelectionControls, calendarEventIdentity, calendarRoutineIdentity, todoIdentity,
} from "./ObjectSelectionControls";
import {
  buildRecurrenceRule, RecurrenceEditor, recurrenceDraft, type RecurrenceDraft,
} from "./RecurrenceEditor";
import { CalendarEventCard, calendarEventCardObject } from "./object-cards/CalendarEventCard";
import { CalendarRoutineCard } from "./object-cards/CalendarRoutineCard";
import { TodoCard } from "./object-cards/TodoCard";
import { HandleInput } from "./HandleInput";

type Changed = () => void | Promise<void>;

export function EditorFrame({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return <div className="object-editor-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="object-editor" role="dialog" aria-modal="true" aria-label={title}>
      {children}
    </section>
  </div>;
}

function localDateTimeValue(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function localDateTimeIso(value: string) {
  return value ? new Date(value).toISOString() : null;
}

interface ContactMethodDraft {
  id?: number;
  kind: string;
  label: string;
  value: string;
  isPrimary: boolean;
  canReceive: boolean;
}

interface ContactDraft {
  kind: string;
  displayName: string;
  givenName: string;
  familyName: string;
  organizationName: string;
  status: string;
  birthDate: string;
  notes: string;
  methods: ContactMethodDraft[];
  tags: string[];
}

const contactMethodKindOrder = ["email", "phone", "postal_address", "url", "timev3_person", "other"];

function contactMethodDrafts(methods: Entity[]): ContactMethodDraft[] {
  const primaryKinds = new Set<string>();
  return methods.map((method) => {
    const kind = method.kind === "handle" ? "other" : String(method.kind || "other");
    const requestedPrimary = Boolean(method.isPrimary);
    const isPrimary = requestedPrimary && !primaryKinds.has(kind);
    if (isPrimary) primaryKinds.add(kind);
    return {
      ...(method.id == null ? {} : { id: Number(method.id) }),
      kind,
      label: String(method.label || ""),
      value: String(method.value || ""),
      isPrimary,
      canReceive: method.canReceive !== false,
    };
  });
}

function displayedContactMethods(methods: ContactMethodDraft[]) {
  return methods.map((method, index) => ({ method, index })).toSorted((left, right) => {
    const leftKind = contactMethodKindOrder.indexOf(left.method.kind);
    const rightKind = contactMethodKindOrder.indexOf(right.method.kind);
    const kindDifference = (leftKind < 0 ? contactMethodKindOrder.length : leftKind)
      - (rightKind < 0 ? contactMethodKindOrder.length : rightKind);
    if (kindDifference !== 0) return kindDifference;
    const primaryDifference = Number(right.method.isPrimary) - Number(left.method.isPrimary);
    return primaryDifference || left.index - right.index;
  });
}

function newContactDraft(): ContactDraft {
  return {
    kind: "person",
    displayName: "",
    givenName: "",
    familyName: "",
    organizationName: "",
    status: "active",
    birthDate: "",
    notes: "",
    methods: [],
    tags: [],
  };
}

function contactDraft(contact: Entity): ContactDraft {
  return {
    kind: String(contact.kind || "person"),
    displayName: String(contact.displayName || ""),
    givenName: String(contact.givenName || ""),
    familyName: String(contact.familyName || ""),
    organizationName: String(contact.organizationName || ""),
    status: String(contact.status || "active"),
    birthDate: String(contact.birthDate || ""),
    notes: String(contact.notes || ""),
    methods: contactMethodDrafts((contact.methods as Entity[] | undefined) || []),
    tags: ((contact.tags as string[] | undefined) || []).map(String),
  };
}

function ContactTagFields({ tags, managedPersonId, onChange }: {
  tags: string[];
  managedPersonId?: number | null;
  onChange: (tags: string[]) => void;
}) {
  const optionsId = useId();
  const parameters = new URLSearchParams({ scope: "all", limit: "10000" });
  if (managedPersonId) parameters.set("managedPersonId", String(managedPersonId));
  const { data, error } = useApi<{ contacts: Entity[] }>(`/api/contacts?${parameters}`);
  const knownTags = useMemo(() => [...new Set(
    data?.contacts.flatMap((contact) => (contact.tags as string[] | undefined) || []),
  )].sort((left, right) => left.localeCompare(right)), [data]);

  return <section className="contact-editor-section" aria-labelledby={`${optionsId}-heading`}>
    <div className="contact-editor-section-heading">
      <h3 id={`${optionsId}-heading`}>Tags</h3>
      <button className="button button--quiet" type="button" disabled={tags.length >= 50}
        onClick={() => onChange([...tags, ""])}>Add tag</button>
    </div>
    {!tags.length && <p className="contact-empty">No tags yet.</p>}
    {Boolean(error) && <p className="field-hint" role="status">Could not load existing tag suggestions.</p>}
    <datalist id={optionsId}>{knownTags.map((tag) => <option key={tag} value={tag} />)}</datalist>
    <div className="contact-editor-tags">{tags.map((tag, index) => <div key={index}>
      <input required maxLength={100} aria-label={`Tag ${index + 1}`} list={optionsId} autoComplete="off"
        value={tag} onChange={(event) => onChange(tags.map((current, tagIndex) =>
          tagIndex === index ? event.target.value : current))} />
      <button className="button button--quiet" type="button" aria-label={`Remove tag ${tag || index + 1}`}
        onClick={() => onChange(tags.filter((_, tagIndex) => tagIndex !== index))}>Remove</button>
    </div>)}</div>
  </section>;
}

export function ContactEditor({ contactId, managedPersonId, onClose, onChanged }: {
  contactId?: number;
  managedPersonId?: number | null;
  onClose: () => void;
  onChanged: Changed;
}) {
  const creating = contactId == null;
  const [contact, setContact] = useState<Entity | null>(null);
  const [draft, setDraft] = useState<ContactDraft | null>(() => creating ? newContactDraft() : null);
  const [loading, setLoading] = useState(!creating);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (contactId == null) return;
    let active = true;
    const query = managedPersonId ? `?managedPersonId=${managedPersonId}` : "";
    void api<{ contact: Entity }>(`/api/contacts/${contactId}${query}`).then(({ contact: current }) => {
      if (!active) return;
      setContact(current);
      setDraft(contactDraft(current));
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : String(caught));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [contactId, managedPersonId]);

  const updateMethod = (index: number, update: Partial<ContactMethodDraft>) => {
    if (!draft) return;
    const currentMethod = draft.methods[index];
    if (!currentMethod) return;
    const nextKind = update.kind ?? currentMethod.kind;
    const nextIsPrimary = update.isPrimary ?? currentMethod.isPrimary;
    setDraft({
      ...draft,
      methods: draft.methods.map((method, methodIndex) => {
        if (methodIndex === index) return { ...method, ...update };
        if (nextIsPrimary && method.kind === nextKind) return { ...method, isPrimary: false };
        return method;
      }),
    });
  };

  const save = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!draft || (!creating && !contact)) return;
    setSaving(true);
    setError("");
    try {
      await api(creating ? "/api/contacts" : `/api/contacts/${contactId}`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({ ...(!creating && contact ? { version: contact.version } : {}),
          ...(managedPersonId ? { managedPersonId } : {}), ...draft }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  return <EditorFrame title={creating ? "Add contact" : "Edit contact"} onClose={onClose}>
    <form onSubmit={(submitEvent) => void save(submitEvent)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Contacts</p><h2>{creating ? "Add contact" : "Edit contact"}</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
      {loading && <p className="object-editor-state">Loading current contact...</p>}
      {draft && <>
        <div className="object-editor-grid">
          <label>Name<input autoFocus required maxLength={500} value={draft.displayName} onChange={(change) => setDraft({ ...draft, displayName: change.target.value })} /></label>
          <label>Type<select value={draft.kind} onChange={(change) => setDraft({ ...draft, kind: change.target.value })}><option value="person">Person</option><option value="organization">Organization</option><option value="service">Service</option></select></label>
        </div>
        <div className="object-editor-grid">
          <label>Given name<input maxLength={500} value={draft.givenName} onChange={(change) => setDraft({ ...draft, givenName: change.target.value })} /></label>
          <label>Family name<input maxLength={500} value={draft.familyName} onChange={(change) => setDraft({ ...draft, familyName: change.target.value })} /></label>
        </div>
        <div className="object-editor-grid">
          <label>Organization<input maxLength={500} value={draft.organizationName} onChange={(change) => setDraft({ ...draft, organizationName: change.target.value })} /></label>
          <label>Birthday<input maxLength={10} placeholder="YYYY-MM-DD or --MM-DD" value={draft.birthDate} onChange={(change) => setDraft({ ...draft, birthDate: change.target.value })} /></label>
        </div>
        <section className="contact-editor-section" aria-labelledby="contact-methods-heading">
          <div className="contact-editor-section-heading"><h3 id="contact-methods-heading">Contact details</h3><button className="button button--quiet" type="button" disabled={draft.methods.length >= 100} onClick={() => setDraft({ ...draft, methods: [...draft.methods, { kind: "email", label: "", value: "", isPrimary: false, canReceive: true }] })}>Add detail</button></div>
          {!draft.methods.length && <p className="contact-empty">No contact details yet.</p>}
          {displayedContactMethods(draft.methods).map(({ method, index }) => <div className="contact-editor-method" key={method.id ?? `new-${index}`}>
            <label>Type<select value={method.kind} onChange={(change) => updateMethod(index, { kind: change.target.value })}><option value="email">Email</option><option value="phone">Phone</option><option value="postal_address">Postal address</option><option value="url">URL</option><option value="timev3_person">Time v3 handle</option><option value="other">Other</option></select></label>
            <label>Label<input maxLength={100} placeholder="Work, mobile…" value={method.label} onChange={(change) => updateMethod(index, { label: change.target.value })} /></label>
            <label className="contact-editor-method-value">Value{method.kind === "timev3_person"
              ? <HandleInput required maxLength={32} placeholder="timev3_handle" value={method.value.replace(/^@/u, "")} onValueChange={(value) => updateMethod(index, { value })} />
              : <input required maxLength={2000} value={method.value} onChange={(change) => updateMethod(index, { value: change.target.value })} />}</label>
            <label className="object-editor-check"><input type="checkbox" checked={method.isPrimary} onChange={(change) => updateMethod(index, { isPrimary: change.target.checked })} /><span>Primary</span></label>
            <label className="object-editor-check"><input type="checkbox" checked={method.canReceive} onChange={(change) => updateMethod(index, { canReceive: change.target.checked })} /><span>Can receive</span></label>
            <button className="button button--quiet contact-editor-remove" type="button" onClick={() => setDraft({ ...draft, methods: draft.methods.filter((_, methodIndex) => methodIndex !== index) })}>Remove</button>
          </div>)}
        </section>
        <ContactTagFields key={managedPersonId ?? "own"} tags={draft.tags} managedPersonId={managedPersonId}
          onChange={(tags) => setDraft({ ...draft, tags })} />
        <label>Notes<textarea rows={4} maxLength={10_000} value={draft.notes} onChange={(change) => setDraft({ ...draft, notes: change.target.value })} /></label>
        <label>Status<select value={draft.status} onChange={(change) => setDraft({ ...draft, status: change.target.value })}><option value="active">Active</option><option value="inactive">Inactive</option><option value="blocked">Blocked</option><option value="deceased">Deceased</option></select></label>
      </>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={!draft || saving}>{saving ? "Saving..." : creating ? "Add contact" : "Save contact"}</button></footer>
    </form>
  </EditorFrame>;
}

interface LibraryContentDraft {
  groupId: string;
  sequence: string;
  medium: string;
  videoDuration: string;
  tags: string[];
  title: string;
  transcript: string;
  description: string;
  publishedAt: string;
  contentHost: string;
  contentStatus: string;
  contentUrl: string;
}

function libraryContentDraft(
  content: Entity | undefined,
  groups: Entity[],
  initialGroupId?: number,
): LibraryContentDraft {
  const requestedGroupId = content?.groupId ?? initialGroupId;
  const groupId = groups.some((group) => String(group.id) === String(requestedGroupId))
    ? String(requestedGroupId)
    : String(groups[0]?.id ?? "");
  return {
    groupId,
    sequence: content?.sequence == null ? "" : String(content.sequence),
    medium: String(content?.medium || "video"),
    videoDuration: content?.videoDurationOverrideMs == null ? "" : formatDirectorTime(Number(content.videoDurationOverrideMs)),
    tags: Array.isArray(content?.tags) ? content.tags.map(String) : [],
    title: String(content?.title || ""),
    transcript: String(content?.transcript || ""),
    description: String(content?.description || ""),
    publishedAt: localDateTimeValue(String(content?.publishedAtUtc || new Date().toISOString())),
    contentHost: String(content?.contentHost || "youtube"),
    contentStatus: String(content?.contentStatus || "draft"),
    contentUrl: String(content?.contentUrl || ""),
  };
}

export type ContentSuggestions = { title: string | null; description: string | null };

function ContentSuggestion({ label, value, applyLabel, applied, onApply }: {
  label: string;
  value: string;
  applyLabel: string;
  applied: boolean;
  onApply: () => void;
}) {
  return <div className="object-editor-note content-editor-suggestion">
    <strong>Suggested {label}</strong>
    <p>{value}</p>
    <div className="director-actions">
      <button type="button" className="button button--quiet" disabled={applied} onClick={onApply}>{applyLabel}</button>
    </div>
  </div>;
}

function CopySavedContentField({ field, draft, saved }: {
  field: "title" | "description";
  draft: string;
  saved: string;
}) {
  const [status, setStatus] = useState<{ value: string; message: string }>();
  const canCopy = Boolean(saved) && draft === saved;

  async function copy() {
    try {
      await copyText(saved);
      setStatus({ value: saved, message: "Copied." });
    } catch {
      setStatus({ value: saved, message: "Select the saved text to copy it." });
    }
  }

  return <div className="content-editor-copy-action">
    <button className="button button--quiet" type="button" disabled={!canCopy} onClick={() => void copy()}>Copy {field}</button>
    <span role="status">{canCopy && status?.value === saved ? status.message : ""}</span>
  </div>;
}

export function LibraryContentEditor({ content, groups, initialGroupId, knownTags, suggestions, onClose, onChanged }: {
  content?: Entity;
  groups: Entity[];
  initialGroupId?: number;
  knownTags: string[];
  suggestions?: ContentSuggestions;
  onClose: () => void;
  onChanged: (content: Entity | null) => void | Promise<void>;
}) {
  const creating = content == null;
  const [draft, setDraft] = useState(() => libraryContentDraft(content, groups, initialGroupId));
  const [newTag, setNewTag] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState("");
  const savedTitle = content?.title ?? "";
  const savedDescription = content?.description ?? "";
  const hasUnsavedCopy = !creating && (draft.title !== savedTitle || draft.description !== savedDescription);
  const suggestedTitle = suggestions?.title;
  const suggestedDescription = suggestions?.description;
  const descriptionHasSuggestion = Boolean(suggestedDescription && (
    draft.description === suggestedDescription || draft.description.endsWith(`\n\n${suggestedDescription}`)
  ));
  const selectedGroup = groups.find((group) => String(group.id) === draft.groupId);
  const pendingTag = newTag.trim();
  const availableTags = knownTags.filter((tag) => !draft.tags.includes(tag));
  const addTag = (tag: string) => {
    if (!tag) return;
    setDraft((current) => current.tags.length >= 50 || current.tags.includes(tag)
      ? current : { ...current, tags: [...current.tags, tag] });
  };
  const addNewTag = () => {
    if (draft.tags.length >= 50) return;
    addTag(pendingTag);
    setNewTag("");
  };

  useEffect(() => {
    if (!groups.length || groups.some((group) => String(group.id) === draft.groupId)) return;
    setDraft((current) => ({ ...current, groupId: String(groups[0].id) }));
  }, [draft.groupId, groups]);

  const save = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (saving || deleting || confirmingDelete) return;
    setSaving(true);
    setError("");
    try {
      const duration = draft.medium === "video" && draft.videoDuration.trim() ? parseDirectorTime(draft.videoDuration) : null;
      if (duration != null && !(duration > 0)) throw new Error("Enter a positive video duration in minutes:seconds or plain seconds.");
      const tags = pendingTag && !draft.tags.includes(pendingTag) ? [...draft.tags, pendingTag] : draft.tags;
      if (tags.length > 50) throw new Error("An item can have up to 50 tags.");
      const payload = {
        ...(!creating ? { version: String(content.version || "") } : {}),
        groupId: Number(draft.groupId),
        sequence: draft.sequence ? Number(draft.sequence) : null,
        medium: draft.medium,
        videoDurationOverrideMs: duration,
        tags,
        title: draft.title,
        transcript: draft.transcript || null,
        description: draft.description || null,
        ...(creating || draft.publishedAt !== localDateTimeValue(String(content.publishedAtUtc || ""))
          ? { publishedAtUtc: localDateTimeIso(draft.publishedAt) } : {}),
        contentHost: draft.contentHost,
        contentStatus: draft.contentStatus,
        contentUrl: draft.contentUrl || null,
      };
      const result = await api<{ content: Entity }>(creating ? "/api/content-items" : `/api/content-items/${Number(content.id)}`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify(payload),
      });
      await onChanged(result.content);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const deleteContent = async () => {
    if (!content) return;
    setDeleting(true);
    setError("");
    try {
      await api(`/api/content-items/${Number(content.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ version: content.version }),
      });
      await onChanged(null);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setDeleting(false);
    }
  };

  const close = () => { if (!saving && !deleting) onClose(); };

  return <EditorFrame title={creating ? "Add content" : "Edit content"} onClose={close}>
    <form onSubmit={(submitEvent) => void save(submitEvent)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Library</p><h2>{creating ? "Add content" : "Edit content"}</h2></div></header>
      <fieldset className="content-editor-fields" disabled={saving || deleting}>
        <div className="content-editor-copy-field">
          <label>Title<input autoFocus required maxLength={10_000} value={draft.title} onChange={(change) => setDraft({ ...draft, title: change.target.value })} /></label>
          {!creating && <CopySavedContentField field="title" draft={draft.title} saved={savedTitle} />}
        </div>
        {suggestedTitle && <ContentSuggestion label="title" value={suggestedTitle} applyLabel="Use suggested title"
          applied={draft.title === suggestedTitle} onApply={() => setDraft((current) => ({ ...current, title: suggestedTitle }))} />}
        <div className="content-editor-copy-field">
          <label>Description<textarea rows={5} value={draft.description} onChange={(change) => setDraft({ ...draft, description: change.target.value })} /></label>
          {!creating && <CopySavedContentField field="description" draft={draft.description} saved={savedDescription} />}
        </div>
        {suggestedDescription && <ContentSuggestion label="description" value={suggestedDescription} applyLabel="Append to description"
          applied={descriptionHasSuggestion} onApply={() => setDraft((current) => ({
            ...current, description: [current.description, suggestedDescription].filter(Boolean).join("\n\n"),
          }))} />}
        <div className="object-editor-grid">
          <label>Group<select required value={draft.groupId} onChange={(change) => setDraft({ ...draft, groupId: change.target.value })}>
            {groups.map((group) => <option value={String(group.id)} key={String(group.id)}>{String(group.name || "Untitled group")}</option>)}
          </select></label>
          <label>Sequence<input type="number" min="1" step="1" value={draft.sequence} onChange={(change) => setDraft({ ...draft, sequence: change.target.value })} /><span className="field-hint">{selectedGroup?.usesSequence ? "Assigned the next unique number when left blank." : "Optional while automatic sequencing is disabled for this group."}</span></label>
          <label>Medium<select value={draft.medium} onChange={(change) => setDraft({ ...draft, medium: change.target.value })}>
            <option value="video">Video</option>
            <option value="audio">Audio</option>
            <option value="image">Image</option>
            <option value="other">Other</option>
          </select></label>
          {draft.medium === "video" && <label>Video length<input type="text" value={draft.videoDuration} placeholder="0:00.000"
            onChange={(event) => setDraft({ ...draft, videoDuration: event.target.value })}
            onBlur={(event) => setDraft({ ...draft, videoDuration: normalizeDirectorTime(event.target.value) })} />
            <span className="field-hint">{content?.videoDurationOverrideMs == null && content?.videoDurationMs != null
              ? `Recording length ${formatDirectorTime(Number(content.videoDurationMs))}` : "Leave blank to use the recording length when available."}</span></label>}
          <label>Status<select value={draft.contentStatus} onChange={(change) => setDraft({ ...draft, contentStatus: change.target.value })}>
            <option value="draft">Draft</option><option value="unlisted">Unlisted</option><option value="published">Published</option><option value="unused">Unused</option><option value="obsolete">Obsolete</option>
          </select></label>
          <label>Host<select value={draft.contentHost} onChange={(change) => setDraft({ ...draft, contentHost: change.target.value })}>
            <option value="youtube">YouTube</option><option value="vimeo">Vimeo</option><option value="spotify">Spotify</option><option value="mytlomdotcom">mytlom.com</option><option value="none">None</option>
          </select></label>
          <label>Published<input required type="datetime-local" step="60" value={draft.publishedAt} onChange={(change) => setDraft({ ...draft, publishedAt: change.target.value })} /></label>
        </div>
        <div className="director-actions">
          {knownTags.length > 0 && <label>Add existing tag<select aria-label="Add existing tag" value=""
            disabled={draft.tags.length >= 50 || !availableTags.length} onChange={(event) => addTag(event.target.value)}>
            <option value="">Choose a tag</option>
            {availableTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select></label>}
          <label>New tag<input value={newTag} maxLength={100} disabled={draft.tags.length >= 50 && !newTag}
            onChange={(event) => setNewTag(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); addNewTag(); }
            }} /></label>
          <button className="button button--quiet" type="button" disabled={!pendingTag || draft.tags.length >= 50} onClick={addNewTag}>Add new tag</button>
        </div>
        {draft.tags.length > 0 && <div className="contact-tag-list">
          {draft.tags.map((tag) => <button key={tag} className="button button--quiet" type="button" aria-label={`Remove tag ${tag}`}
            onClick={() => setDraft({ ...draft, tags: draft.tags.filter((entry) => entry !== tag) })}>{tag} ×</button>)}
        </div>}
        <label>URL<input type="url" maxLength={2048} placeholder="https://…" value={draft.contentUrl} onChange={(change) => setDraft({ ...draft, contentUrl: change.target.value })} /></label>
        <label>Transcript<textarea rows={10} value={draft.transcript} onChange={(change) => setDraft({ ...draft, transcript: change.target.value })} /></label>
      </fieldset>
      {!groups.length && <p className="inline-error" role="alert">Create a library group before adding content.</p>}
      {confirmingDelete && content && <section className="group-delete-confirmation" role="alertdialog" aria-label="Confirm content deletion"><p>Permanently delete {String(content.title || `content #${String(content.id)}`)}? This cannot be undone.</p><div><button className="button button--quiet" type="button" disabled={deleting} onClick={() => setConfirmingDelete(false)}>Cancel</button><button className="button button--danger" type="button" disabled={deleting} onClick={() => void deleteContent()}>{deleting ? "Deleting..." : "Delete permanently"}</button></div></section>}
      <footer className="content-editor-footer">
        {error && <p className="inline-error" role="alert">{error}</p>}
        {hasUnsavedCopy && <p className="field-hint" role="status">Save and reopen the editor to copy the updated text.</p>}
        <div className="object-editor-actions">
          {!creating && !confirmingDelete && <button className="button button--danger" type="button" disabled={saving || deleting}
            onClick={() => { setError(""); setConfirmingDelete(true); }}>Delete permanently</button>}
          <button className="button button--quiet" type="button" disabled={saving || deleting} onClick={close}>Cancel</button>
          <button className="button" disabled={saving || deleting || confirmingDelete || !groups.length}>{saving ? "Saving..." : creating ? "Add content" : "Save content"}</button>
        </div>
      </footer>
    </form>
  </EditorFrame>;
}

interface JournalTrackerDraft {
  name: string;
  unit: string;
  groupId: string;
  groupName: string;
}

export function JournalTrackerEditor({ groups, initialGroupId, onClose, onChanged }: {
  groups: Entity[];
  initialGroupId?: number;
  onClose: () => void;
  onChanged: Changed;
}) {
  const initialGroup = groups.some((group) => Number(group.id) === initialGroupId)
    ? String(initialGroupId)
    : groups.length ? String(groups[0].id) : "new";
  const [draft, setDraft] = useState<JournalTrackerDraft>({
    name: "", unit: "", groupId: initialGroup, groupName: groups.length ? "" : "General",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const creatingGroup = draft.groupId === "new";

  useEffect(() => {
    if (draft.groupId === "new" || groups.some((group) => String(group.id) === draft.groupId)) return;
    setDraft((current) => ({ ...current, groupId: groups.length ? String(groups[0].id) : "new" }));
  }, [draft.groupId, groups]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api("/api/journal-trackers", {
        method: "POST",
        body: JSON.stringify({
          name: draft.name.trim(),
          unit: draft.unit.trim(),
          groupId: creatingGroup ? null : Number(draft.groupId),
          groupName: creatingGroup ? draft.groupName.trim() : null,
        }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the tracker.");
    } finally {
      setSaving(false);
    }
  };

  return <EditorFrame title="Add journal tracker" onClose={onClose}>
    <form onSubmit={(event) => void save(event)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Journal</p><h2>Add tracker</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
      <label>Tracker name<input autoFocus required maxLength={200} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <div className="object-editor-grid">
        <label>Group<select required value={draft.groupId} onChange={(event) => setDraft({ ...draft, groupId: event.target.value })}>
          {groups.map((group) => <option value={String(group.id)} key={String(group.id)}>{String(group.name || "Untitled group")}</option>)}
          <option value="new">Create a new group…</option>
        </select></label>
        <label>Canonical unit<input required maxLength={100} placeholder="kg, reps, out of 10, occurrence…" value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} /><span className="field-hint">Used by every numeric entry in this tracker.</span></label>
      </div>
      {creatingGroup && <label>New group name<input required maxLength={200} value={draft.groupName} onChange={(event) => setDraft({ ...draft, groupName: event.target.value })} /></label>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={saving || !draft.name.trim() || !draft.unit.trim() || (creatingGroup && !draft.groupName.trim())}>{saving ? "Saving…" : "Add tracker"}</button></footer>
    </form>
  </EditorFrame>;
}

interface JournalEntryDraft {
  contentText: string;
  numberValue: string;
  occurredAt: string;
}

export function JournalEntryEditor({ entry, trackers = [], groups = [], initialTrackerId, onClose, onChanged }: {
  entry?: Entity;
  trackers?: Entity[];
  groups?: Entity[];
  initialTrackerId?: number;
  onClose: () => void;
  onChanged: Changed;
}) {
  const creating = entry == null;
  const defaultTracker = trackers.find((tracker) => Number(tracker.id) === initialTrackerId) || trackers[0];
  const [trackerId, setTrackerId] = useState(defaultTracker ? String(defaultTracker.id) : "new");
  const [trackerName, setTrackerName] = useState("");
  const [trackerUnit, setTrackerUnit] = useState("");
  const [groupName, setGroupName] = useState(String(groups[0]?.name || "General"));
  const [draft, setDraft] = useState<JournalEntryDraft>({
    contentText: String(entry?.contentText || ""),
    numberValue: entry?.numberValue == null ? "" : String(entry.numberValue),
    occurredAt: localDateTimeValue(String(entry?.occurredAtUtc || new Date().toISOString())),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selectedTracker = trackers.find((tracker) => String(tracker.id) === trackerId);
  const displayTrackerName = String(entry?.trackerName || selectedTracker?.name || trackerName || "Journal");

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const numberValue = draft.numberValue.trim() === "" ? null : Number(draft.numberValue);
    if (numberValue !== null && !Number.isFinite(numberValue)) {
      setError("Numeric value must be a finite number or left blank.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api(creating ? "/api/journal-entries" : `/api/journal-entries/${Number(entry.id)}`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify(creating ? {
          trackerId: trackerId === "new" ? null : Number(trackerId),
          trackerName: trackerId === "new" ? trackerName : null,
          groupName: trackerId === "new" ? groupName : null,
          trackerUnit: trackerId === "new" ? trackerUnit : null,
          contentText: draft.contentText.trim() || null,
          numberValue,
          occurredAtUtc: localDateTimeIso(draft.occurredAt),
        } : {
          version: String(entry.version || ""),
          contentText: draft.contentText.trim() || null,
          numberValue,
          occurredAtUtc: localDateTimeIso(draft.occurredAt),
        }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `Could not ${creating ? "create" : "update"} the journal entry.`);
    } finally {
      setSaving(false);
    }
  };

  return <EditorFrame title={creating ? "Add journal entry" : `Edit ${displayTrackerName} journal entry`} onClose={onClose}>
    <form onSubmit={(event) => void save(event)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Journal</p><h2>{creating ? "Add entry" : `Edit ${displayTrackerName} entry`}</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
      {creating && <>
        <label>Tracker<select value={trackerId} onChange={(event) => setTrackerId(event.target.value)}>
          {trackers.map((tracker) => <option value={String(tracker.id)} key={String(tracker.id)}>{String(tracker.name)} · {String(tracker.groupName || "General")}</option>)}
          <option value="new">Create a new tracker…</option>
        </select></label>
        {trackerId === "new" && <div className="object-editor-grid">
          <label>Tracker name<input required maxLength={200} value={trackerName} onChange={(event) => setTrackerName(event.target.value)} /></label>
          <label>Canonical unit<input required maxLength={100} placeholder="kg, reps, out of 10, occurrence…" value={trackerUnit} onChange={(event) => setTrackerUnit(event.target.value)} /></label>
          <label>Group<input required list="journal-entry-groups" maxLength={200} value={groupName} onChange={(event) => setGroupName(event.target.value)} /><datalist id="journal-entry-groups">{groups.map((group) => <option key={String(group.id)} value={String(group.name)} />)}</datalist></label>
        </div>}
      </>}
      <label>Entry <span className="field-hint">Optional when a numeric value is supplied</span><textarea autoFocus rows={6} maxLength={10_000} value={draft.contentText} onChange={(event) => setDraft({ ...draft, contentText: event.target.value })} /></label>
      <div className="object-editor-grid">
        <label>Occurred<input required type="datetime-local" step="1" value={draft.occurredAt} onChange={(event) => setDraft({ ...draft, occurredAt: event.target.value })} /></label>
        <label>Numeric value <span className="field-hint">Optional{(entry?.trackerUnit || selectedTracker?.unit) ? ` · ${String(entry?.trackerUnit || selectedTracker?.unit)}` : ""}</span><input type="number" step="any" value={draft.numberValue} onChange={(event) => setDraft({ ...draft, numberValue: event.target.value })} /></label>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={saving || (!draft.contentText.trim() && !draft.numberValue.trim()) || !draft.occurredAt || (creating && trackerId === "new" && (!trackerName.trim() || !trackerUnit.trim() || !groupName.trim()))}>{saving ? "Saving…" : creating ? "Add entry" : "Save entry"}</button></footer>
    </form>
  </EditorFrame>;
}

interface PhysicalItemDraft {
  groupId: string;
  name: string;
  description: string;
  personalNotes: string;
  quantity: string;
  location: string;
  condition: string;
  status: string;
  manufacturer: string;
  modelNumber: string;
  serialNumber: string;
  acquiredOn: string;
}

function physicalItemDraft(item: Entity | undefined, groups: Entity[], initialGroupId?: number): PhysicalItemDraft {
  const requestedGroupId = item?.groupId ?? initialGroupId;
  return {
    groupId: String(groups.some((group) => String(group.id) === String(requestedGroupId)) ? requestedGroupId : groups[0]?.id ?? ""),
    name: String(item?.name || ""),
    description: String(item?.description || ""),
    personalNotes: String(item?.personalNotes || ""),
    quantity: String(item?.quantity || 1),
    location: String(item?.location || ""),
    condition: String(item?.condition || "unknown"),
    status: String(item?.status || "active"),
    manufacturer: String(item?.manufacturer || ""),
    modelNumber: String(item?.modelNumber || ""),
    serialNumber: String(item?.serialNumber || ""),
    acquiredOn: String(item?.acquiredOn || "").slice(0, 10),
  };
}

export function PhysicalItemEditor({ item, groups, initialGroupId, onClose, onChanged }: {
  item?: Entity;
  groups: Entity[];
  initialGroupId?: number;
  onClose: () => void;
  onChanged: Changed;
}) {
  const creating = item == null;
  const [draft, setDraft] = useState(() => physicalItemDraft(item, groups, initialGroupId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!groups.length || groups.some((group) => String(group.id) === draft.groupId)) return;
    setDraft((current) => ({ ...current, groupId: String(groups[0].id) }));
  }, [draft.groupId, groups]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(creating ? "/api/physical-items" : `/api/physical-items/${Number(item.id)}`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({
          ...(!creating ? { version: Number(item.version) } : {}),
          groupId: Number(draft.groupId), name: draft.name, description: draft.description || null,
          personalNotes: draft.personalNotes || null, quantity: Number(draft.quantity),
          location: draft.location || null, condition: draft.condition, status: draft.status,
          manufacturer: draft.manufacturer || null, modelNumber: draft.modelNumber || null,
          serialNumber: draft.serialNumber || null, acquiredOn: draft.acquiredOn || null,
        }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };
  return <EditorFrame title={creating ? "Add thing" : "Edit thing"} onClose={onClose}>
    <form onSubmit={(event) => void save(event)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Things</p><h2>{creating ? "Add physical item" : "Edit physical item"}</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
      <label>Name<input autoFocus required maxLength={500} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <div className="object-editor-grid">
        <label>Group<select required value={draft.groupId} onChange={(event) => setDraft({ ...draft, groupId: event.target.value })}>{groups.map((group) => <option key={String(group.id)} value={String(group.id)}>{String(group.name || "Untitled group")}</option>)}</select></label>
        <label>Quantity<input required type="number" min="1" step="1" value={draft.quantity} onChange={(event) => setDraft({ ...draft, quantity: event.target.value })} /></label>
        <label>Condition<select value={draft.condition} onChange={(event) => setDraft({ ...draft, condition: event.target.value })}><option value="unknown">Unknown</option><option value="new">New</option><option value="good">Good</option><option value="fair">Fair</option><option value="poor">Poor</option><option value="broken">Broken</option></select></label>
        <label>Status<select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}><option value="active">Active</option><option value="loaned">Loaned</option><option value="lost">Lost</option><option value="disposed">Disposed</option><option value="archived">Archived</option></select></label>
        <label>Location<input maxLength={1000} value={draft.location} onChange={(event) => setDraft({ ...draft, location: event.target.value })} /></label>
        <label>Acquired<input type="date" value={draft.acquiredOn} onChange={(event) => setDraft({ ...draft, acquiredOn: event.target.value })} /></label>
        <label>Manufacturer<input maxLength={500} value={draft.manufacturer} onChange={(event) => setDraft({ ...draft, manufacturer: event.target.value })} /></label>
        <label>Model<input maxLength={500} value={draft.modelNumber} onChange={(event) => setDraft({ ...draft, modelNumber: event.target.value })} /></label>
      </div>
      <label>Serial number<input maxLength={1000} value={draft.serialNumber} onChange={(event) => setDraft({ ...draft, serialNumber: event.target.value })} /></label>
      <label>Description<textarea rows={4} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
      <label>Personal notes<textarea rows={5} value={draft.personalNotes} onChange={(event) => setDraft({ ...draft, personalNotes: event.target.value })} /></label>
      {!groups.length && <p className="inline-error" role="alert">Create a Things group before adding a physical item.</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={saving || !groups.length}>{saving ? "Saving..." : creating ? "Add thing" : "Save thing"}</button></footer>
    </form>
  </EditorFrame>;
}

interface CalendarDraft {
  title: string;
  description: string;
  location: string;
  startsAt: string;
  endsAt: string;
  duration: string;
  isPoint: boolean;
  isAllDay: boolean;
  status: string;
  timeZone: string;
  recurrence: RecurrenceDraft;
  milestoneMode: "" | "countdown" | "countup" | "automatic";
  milestoneAnchor: "start" | "end";
}

function calendarDraft(event: CalendarEvent): CalendarDraft {
  const startsAt = localDateTimeValue(event.startsAtUtc);
  const endsAt = localDateTimeValue(event.endsAtUtc);
  return {
    title: event.title,
    description: event.description || "",
    location: event.location || "",
    startsAt,
    endsAt,
    duration: formatDurationClock(durationMinutes(startsAt, endsAt)),
    isPoint: !event.isAllDay && !endsAt,
    isAllDay: event.isAllDay,
    status: event.status || "active",
    timeZone: event.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    recurrence: recurrenceDraft(event.recurrenceRule, localDateTimeValue(event.startsAtUtc).slice(0, 10)),
    milestoneMode: event.milestoneMode || "",
    milestoneAnchor: event.milestoneAnchor || "start",
  };
}

function newCalendarDraft(initialDate?: string): CalendarDraft {
  const localToday = localDateTimeValue(new Date().toISOString()).slice(0, 10);
  const date = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate)
    ? initialDate
    : localToday;
  return {
    title: "",
    description: "",
    location: "",
    startsAt: `${date}T09:00`,
    endsAt: "",
    duration: "",
    isPoint: true,
    isAllDay: false,
    status: "active",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    recurrence: recurrenceDraft(null, date),
    milestoneMode: "",
    milestoneAnchor: "start",
  };
}

export function CalendarEventEditor({ eventId, recurring = false, initialDate, onClose, onChanged }: {
  eventId?: number;
  recurring?: boolean;
  initialDate?: string;
  onClose: () => void;
  onChanged: Changed;
}) {
  const creating = eventId == null;
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [draft, setDraft] = useState<CalendarDraft | null>(() => creating ? newCalendarDraft(initialDate) : null);
  const [loading, setLoading] = useState(!creating);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [contacts, setContacts] = useState<Entity[]>([]);
  const [contactId, setContactId] = useState("");
  const [contactRole, setContactRole] = useState("attendee");
  const [selectedInviteContactIds, setSelectedInviteContactIds] = useState<number[]>([]);
  const [relationBusy, setRelationBusy] = useState(false);
  const [relationStatus, setRelationStatus] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  useEffect(() => {
    if (eventId == null) return;
    let active = true;
    void api<{ event: CalendarEvent }>(`/api/calendar-events/${eventId}`).then(({ event: current }) => {
      if (!active) return;
      setEvent(current);
      setDraft(calendarDraft(current));
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : String(caught));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [eventId]);
  useEffect(() => {
    if (creating) return;
    let active = true;
    void api<{ contacts: Entity[] }>("/api/contacts?scope=active&limit=10000").then(({ contacts: loaded }) => {
      if (!active) return;
      setContacts(loaded);
      setContactId(String(loaded[0]?.id || ""));
      setSelectedInviteContactIds((event?.linkedContacts || []).map(({ contactId: id }) => Number(id)));
    }).catch((caught) => {
      if (active) setRelationStatus(caught instanceof Error ? caught.message : String(caught));
    });
    return () => { active = false; };
  }, [creating, event?.linkedContacts]);

  const changeContactLink = async (selectedContactId: number, participantRole: string, linked: boolean) => {
    if (eventId == null) return;
    setRelationBusy(true);
    setRelationStatus("");
    try {
      const result = await api<{ event: CalendarEvent }>(`/api/calendar-events/${eventId}/contact-links`, {
        method: "PATCH",
        body: JSON.stringify({ contactId: selectedContactId, participantRole, linked }),
      });
      setEvent(result.event);
      setSelectedInviteContactIds((current) => linked
        ? [...new Set([...current, selectedContactId])]
        : current.filter((id) => id !== selectedContactId));
      setRelationStatus(linked ? "Contact linked." : "Contact unlinked.");
      await onChanged();
    } catch (caught) {
      setRelationStatus(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setRelationBusy(false);
    }
  };
  const createInviteDraft = async () => {
    if (eventId == null || !selectedInviteContactIds.length) return;
    setRelationBusy(true);
    setRelationStatus("");
    try {
      await api(`/api/calendar-events/${eventId}/invite-draft`, {
        method: "POST", body: JSON.stringify({ contactIds: selectedInviteContactIds }),
      });
      setRelationStatus("Fastmail invitation draft created.");
    } catch (caught) {
      setRelationStatus(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setRelationBusy(false);
    }
  };
  const deleteEvent = async () => {
    if (eventId == null || !event?.version) return;
    setRelationBusy(true);
    setRelationStatus("");
    try {
      await api(`/api/calendar-events/${eventId}`, { method: "DELETE", body: JSON.stringify({ version: event.version }) });
      await onChanged();
      onClose();
    } catch (caught) {
      setRelationStatus(caught instanceof Error ? caught.message : String(caught));
      setRelationBusy(false);
    }
  };

  const save = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!draft || (!creating && !event)) return;
    if (!draft.isAllDay && !draft.isPoint && !draft.endsAt) {
      setError("Enter an end time or choose Point in time.");
      return;
    }
    if (!draft.isAllDay && !draft.isPoint && draft.duration && parseDurationClock(draft.duration) === null) {
      setError("Use duration HH:MM, for example 01:30.");
      return;
    }
    const timedMinutes = !draft.isAllDay && !draft.isPoint && draft.endsAt
      ? durationMinutes(draft.startsAt, draft.endsAt)
      : null;
    if (timedMinutes !== null && timedMinutes <= 0) {
      setError("End must be after start.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api(creating ? "/api/calendar-events" : `/api/calendar-events/${eventId}`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({
          ...(!creating && event ? { version: event.version } : {}),
          title: draft.title,
          description: draft.description,
          location: draft.location,
          startsAtUtc: localDateTimeIso(draft.startsAt),
          endsAtUtc: !draft.isAllDay && draft.isPoint ? null : localDateTimeIso(draft.endsAt),
          isAllDay: draft.isAllDay,
          status: draft.status,
          timeZone: draft.timeZone,
          recurrenceRule: buildRecurrenceRule(draft.recurrence),
          milestoneMode: draft.milestoneMode || null,
          milestoneAnchor: draft.milestoneMode ? draft.milestoneAnchor : null,
        }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const isRecurring = recurring || Boolean(event?.recurrenceRule);
  return <EditorFrame title={creating ? "Add calendar event" : isRecurring ? "Edit recurring event series" : "Edit calendar event"} onClose={onClose}>
    <form onSubmit={(submitEvent) => void save(submitEvent)}>
      <header className="object-editor-heading">
        <div><p className="eyebrow">Calendar</p><h2>{creating ? "Add event" : isRecurring ? "Edit recurring series" : "Edit event"}</h2></div>
        <button className="button button--quiet" type="button" onClick={onClose}>Close</button>
      </header>
      {loading && <p className="object-editor-state">Loading current event...</p>}
      {draft && <>
        {isRecurring && !creating && <p className="object-editor-note">This occurrence belongs to a recurring series. Changes apply to the whole series.</p>}
        <label>Event title<input autoFocus required maxLength={500} value={draft.title} onChange={(change) => setDraft({ ...draft, title: change.target.value })} /></label>
        <div className="object-editor-checks">
          <label className="object-editor-check"><input type="checkbox" checked={draft.isAllDay} onChange={(change) => {
            const isAllDay = change.target.checked;
            const timing = !isAllDay
              ? updateEventTiming(draft, "start", draft.startsAt)
              : draft;
            setDraft({ ...draft, ...timing, isAllDay, isPoint: isAllDay ? false : !timing.endsAt });
          }} /><span>All day</span></label>
          {!draft.isAllDay && <label className="object-editor-check"><input type="checkbox" checked={draft.isPoint} onChange={(change) => {
            const isPoint = change.target.checked;
            if (isPoint) {
              setDraft({ ...draft, isPoint, endsAt: "", duration: "" });
              return;
            }
            const duration = draft.duration || "01:00";
            setDraft({
              ...draft,
              ...updateEventTiming({ ...draft, duration }, "start", draft.startsAt),
              isPoint,
            });
          }} /><span>Point in time <span className="field-hint">Start only</span></span></label>}
        </div>
        <div className={`object-editor-grid object-editor-timing${draft.isPoint ? " object-editor-timing--point" : draft.isAllDay ? " object-editor-timing--all-day" : ""}`}>
          <label>Starts<input required type={draft.isAllDay ? "date" : "datetime-local"} value={draft.isAllDay ? draft.startsAt.slice(0, 10) : draft.startsAt} onChange={(change) => {
            const startsAt = draft.isAllDay ? change.target.value + "T00:00" : change.target.value;
            const timing = draft.isAllDay
              ? { startsAt }
              : updateEventTiming(draft, "start", startsAt);
            setDraft({
              ...draft,
              ...timing,
              ...(!draft.recurrence.enabled ? { recurrence: recurrenceDraft(null, startsAt.slice(0, 10)) } : {}),
            });
          }} /></label>
          {!draft.isAllDay && !draft.isPoint && <label><span>Duration <span className="field-hint">HH:MM</span></span><input className="duration-input" type="text" inputMode="numeric" autoComplete="off" placeholder="01:00" pattern="\d{1,4}:[0-5]\d" maxLength={7} aria-label="Event duration in hours and minutes" value={draft.duration} onChange={(change) => setDraft({ ...draft, ...updateEventTiming(draft, "duration", change.target.value) })} /></label>}
          {!draft.isPoint && <label>Ends<input type={draft.isAllDay ? "date" : "datetime-local"} min={draft.isAllDay ? undefined : draft.startsAt} value={draft.isAllDay ? draft.endsAt.slice(0, 10) : draft.endsAt} onChange={(change) => {
            const endsAt = draft.isAllDay && change.target.value ? change.target.value + "T00:00" : change.target.value;
            setDraft(draft.isAllDay
              ? { ...draft, endsAt }
              : { ...draft, ...updateEventTiming(draft, "end", endsAt) });
          }} /></label>}
        </div>
        <label>Location<input maxLength={1000} value={draft.location} onChange={(change) => setDraft({ ...draft, location: change.target.value })} /></label>
        <label>Notes (optional)<textarea rows={4} value={draft.description} onChange={(change) => setDraft({ ...draft, description: change.target.value })} /></label>
        <RecurrenceEditor value={draft.recurrence} onChange={(recurrence) => setDraft({ ...draft, recurrence })} />
        <section className="object-editor-related milestone-editor" aria-labelledby="calendar-milestone-heading">
          <h3 id="calendar-milestone-heading">Milestone</h3>
          <label>Relative timer<select value={draft.milestoneMode} onChange={(change) => setDraft({ ...draft, milestoneMode: change.target.value as CalendarDraft["milestoneMode"] })}>
            <option value="">Off</option>
            <option value="automatic">Automatic · countdown, then count up</option>
            <option value="countdown">Countdown</option>
            <option value="countup">Count since</option>
          </select></label>
          {draft.milestoneMode && <label>Anchor<select value={draft.milestoneAnchor} onChange={(change) => setDraft({ ...draft, milestoneAnchor: change.target.value as CalendarDraft["milestoneAnchor"] })}>
            <option value="start">Event starts</option>
            <option value="end" disabled={!draft.endsAt}>Event ends</option>
          </select><span className="field-hint">Milestones appear above the Calendar grid.</span></label>}
        </section>
        <label>Status<select value={draft.status} onChange={(change) => setDraft({ ...draft, status: change.target.value })}><option value="active">Active</option><option value="archived">Archived</option></select></label>
        {!creating && !isRecurring && <section className="object-editor-related" aria-labelledby="calendar-contact-links-heading">
          <h3 id="calendar-contact-links-heading">Contacts and invitations</h3>
          {(event?.linkedContacts || []).map((link) => <div className="object-editor-related-row" key={`${link.contactId}-${link.participantRole}`}>
            <label><input type="checkbox" checked={selectedInviteContactIds.includes(Number(link.contactId))} onChange={(change) => setSelectedInviteContactIds((current) => change.target.checked ? [...new Set([...current, Number(link.contactId)])] : current.filter((id) => id !== Number(link.contactId)))} /> Invite</label>
            <span>{link.displayName} · {String(link.participantRole || "other").replaceAll("_", " ")}</span>
            <button className="button button--quiet" type="button" disabled={relationBusy} onClick={() => void changeContactLink(Number(link.contactId), String(link.participantRole || "other"), false)}>Remove</button>
          </div>)}
          <details><summary>Choose invitation recipients · {selectedInviteContactIds.length} selected</summary><div className="contact-editor-tags">{contacts.filter((contact) => !contact.isSelf && ((contact.methods as Entity[] | undefined) || []).some((method) => method.kind === "email" && method.canReceive !== false)).map((contact) => <label key={String(contact.id)}><input type="checkbox" checked={selectedInviteContactIds.includes(Number(contact.id))} onChange={(change) => setSelectedInviteContactIds((current) => change.target.checked ? [...new Set([...current, Number(contact.id)])] : current.filter((id) => id !== Number(contact.id)))} />{String(contact.displayName)}</label>)}</div></details>
          <div className="object-editor-related-add">
            <label>Contact<select value={contactId} onChange={(change) => setContactId(change.target.value)}>{contacts.map((contact) => <option key={String(contact.id)} value={String(contact.id)}>{String(contact.displayName)}</option>)}</select></label>
            <label>Role<select value={contactRole} onChange={(change) => setContactRole(change.target.value)}><option value="organizer">Organizer</option><option value="attendee">Attendee</option><option value="customer">Customer</option><option value="other">Other</option></select></label>
            <button className="button button--quiet" type="button" disabled={relationBusy || !contactId} onClick={() => void changeContactLink(Number(contactId), contactRole, true)}>Link contact</button>
            <button className="button button--quiet" type="button" disabled={relationBusy || !selectedInviteContactIds.length} onClick={() => void createInviteDraft()}>Create Fastmail draft</button>
          </div>
        </section>}
        {!creating && isRecurring && <p className="object-editor-note">Contact roles and invitation drafts are available on concrete, non-recurring events, not on the recurring series.</p>}
      </>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {relationStatus && <p className="account-tool-refresh-status" role="status">{relationStatus}</p>}
      {confirmingDelete && event && <section className="group-delete-confirmation" role="alertdialog" aria-label="Confirm calendar event deletion"><p>Permanently delete {event.title}? This cannot be undone.</p><div><button className="button button--quiet" type="button" onClick={() => setConfirmingDelete(false)}>Cancel</button><button className="button button--danger" type="button" onClick={() => void deleteEvent()}>Delete permanently</button></div></section>}
      <footer className="object-editor-actions">{!creating && !confirmingDelete && <button className="button button--danger" type="button" disabled={relationBusy} onClick={() => setConfirmingDelete(true)}>Delete permanently</button>}<button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={!draft || saving || confirmingDelete}>{saving ? "Saving..." : creating ? "Add event" : "Save event"}</button></footer>
    </form>
  </EditorFrame>;
}

interface CalendarRoutineDraft {
  title: string;
  description: string;
  location: string;
  anchorDate: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  isAllDay: boolean;
  recurrence: RecurrenceDraft;
}

function calendarRoutineDraft(routine: CalendarRoutine): CalendarRoutineDraft {
  const startsAt = localDateTimeValue(routine.startsAtUtc);
  const endsAt = localDateTimeValue(routine.endsAtUtc);
  return {
    title: routine.title,
    description: routine.description || "",
    location: routine.location || "",
    anchorDate: startsAt.slice(0, 10),
    startTime: startsAt.slice(11, 16) || "09:00",
    endTime: endsAt.slice(11, 16),
    timeZone: routine.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    isAllDay: routine.isAllDay,
    recurrence: recurrenceDraft(routine.recurrenceRule, startsAt.slice(0, 10), true),
  };
}

function newCalendarRoutineDraft(): CalendarRoutineDraft {
  const anchorDate = localDateTimeValue(new Date().toISOString()).slice(0, 10);
  return {
    title: "",
    description: "",
    location: "",
    anchorDate,
    startTime: "09:00",
    endTime: "10:00",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    isAllDay: false,
    recurrence: recurrenceDraft("FREQ=WEEKLY", anchorDate, true),
  };
}

function routineStartIso(draft: CalendarRoutineDraft) {
  return localDateTimeIso(`${draft.anchorDate}T${draft.isAllDay ? "00:00" : draft.startTime}`);
}

function routineEndIso(draft: CalendarRoutineDraft) {
  if (draft.isAllDay) {
    const end = new Date(`${draft.anchorDate}T00:00`);
    end.setDate(end.getDate() + 1);
    return end.toISOString();
  }
  if (!draft.endTime) return null;
  const end = new Date(`${draft.anchorDate}T${draft.endTime}`);
  if (draft.endTime <= draft.startTime) end.setDate(end.getDate() + 1);
  return end.toISOString();
}

export function CalendarRoutineEditor({ routineId, onClose, onChanged }: {
  routineId?: number;
  onClose: () => void;
  onChanged: Changed;
}) {
  const creating = routineId == null;
  const [routine, setRoutine] = useState<CalendarRoutine | null>(null);
  const [draft, setDraft] = useState<CalendarRoutineDraft | null>(() => creating ? newCalendarRoutineDraft() : null);
  const [loading, setLoading] = useState(!creating);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (routineId == null) return;
    let active = true;
    void api<{ routine: CalendarRoutine | null }>(`/api/calendar-routines/${routineId}`).then(({ routine: current }) => {
      if (!current) throw new Error("Calendar routine not found.");
      if (!active) return;
      setRoutine(current);
      setDraft(calendarRoutineDraft(current));
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : String(caught));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [routineId]);

  const save = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!draft || (!creating && !routine)) return;
    setSaving(true);
    setError("");
    try {
      await api(creating ? "/api/calendar-routines" : `/api/calendar-routines/${routineId}`, {
        method: creating ? "POST" : "PATCH",
        body: JSON.stringify({
          ...(!creating && routine ? { version: routine.version } : {}),
          title: draft.title,
          description: draft.description,
          location: draft.location,
          startsAtUtc: routineStartIso(draft),
          endsAtUtc: routineEndIso(draft),
          timeZone: draft.timeZone,
          isAllDay: draft.isAllDay,
          recurrenceRule: buildRecurrenceRule(draft.recurrence, true),
        }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const deleteRoutine = async () => {
    if (creating || routineId == null || !routine) return;
    if (!window.confirm(`Delete “${routine.title}” routine? Existing calendar events will stay, but no new events can be generated from this routine.`)) return;
    setDeleting(true);
    setError("");
    try {
      await api(`/api/calendar-routines/${routineId}`, {
        method: "PATCH",
        body: JSON.stringify({ version: routine.version, disabled: true }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setDeleting(false);
    }
  };

  return <EditorFrame title={creating ? "Add calendar routine" : "Edit calendar routine"} onClose={onClose}>
    <form onSubmit={(submitEvent) => void save(submitEvent)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Routine</p><h2>{creating ? "Add routine" : "Edit routine"}</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
      {loading && <p className="object-editor-state">Loading current routine...</p>}
      {draft && <>
        <p className="object-editor-note">{creating ? "Set the time and repeat pattern. You can generate calendar events after saving." : "Changes affect future generated events. Events already placed on the calendar stay unchanged."}</p>
        <label>Title<input autoFocus required maxLength={500} value={draft.title} onChange={(change) => setDraft({ ...draft, title: change.target.value })} /></label>
        <label className="object-editor-check"><input type="checkbox" checked={draft.isAllDay} onChange={(change) => setDraft({ ...draft, isAllDay: change.target.checked })} /><span>All day</span></label>
        {!draft.isAllDay && <div className="object-editor-grid">
          <label>Starts at<input required type="time" value={draft.startTime} onChange={(change) => setDraft({ ...draft, startTime: change.target.value })} /></label>
          <label>Ends at<input type="time" value={draft.endTime} onChange={(change) => setDraft({ ...draft, endTime: change.target.value })} /></label>
        </div>}
        <label>Time zone<input required maxLength={100} value={draft.timeZone} onChange={(change) => setDraft({ ...draft, timeZone: change.target.value })} /></label>
        <label>Location<input maxLength={1000} value={draft.location} onChange={(change) => setDraft({ ...draft, location: change.target.value })} /></label>
        <label>Description<textarea rows={4} maxLength={10_000} value={draft.description} onChange={(change) => setDraft({ ...draft, description: change.target.value })} /></label>
        <RecurrenceEditor required showEnding={false} value={draft.recurrence} onChange={(recurrence) => setDraft({ ...draft, recurrence })} />
      </>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer className="object-editor-actions">
        {!creating && <button className="button button--danger" type="button" disabled={!routine || saving || deleting} onClick={() => void deleteRoutine()}>{deleting ? "Deleting..." : "Delete routine"}</button>}
        <button className="button button--quiet" type="button" disabled={saving || deleting} onClick={onClose}>Cancel</button>
        <button className="button" disabled={!draft || saving || deleting}>{saving ? "Saving..." : creating ? "Add routine" : "Save routine"}</button>
      </footer>
    </form>
  </EditorFrame>;
}

export function CalendarRoutineItem({ routine, onChanged }: {
  routine: CalendarRoutine;
  onChanged?: Changed;
}) {
  const [editing, setEditing] = useState(false);
  const id = Number(routine.id);
  const editable = Boolean(onChanged && Number.isSafeInteger(id) && id > 0);
  return <>
    <CalendarRoutineCard
      routine={routine}
      mode="compact"
      object={{
        id, type: "calendar.routine", label: "Calendar routine", display: routine.title,
        body: routine.description,
        attributes: [
          ...(routine.location ? [{ label: "Where", value: routine.location }] : []),
          { label: "Repeats", value: routine.recurrenceRule },
        ],
        badges: [routine.disabledAtUtc ? "Disabled" : "Active"],
      }}
      onEdit={editable ? () => setEditing(true) : undefined}
      controls={<ObjectSelectionControls identity={calendarRoutineIdentity(routine)} subject={`calendar routine ${routine.title}`} />}
    />
    {editing && onChanged && <CalendarRoutineEditor routineId={id} onClose={() => setEditing(false)} onChanged={onChanged} />}
  </>;
}

export function CalendarEventItem({ event, timeZone, defaultExpanded = false, onChanged }: {
  event: CalendarEvent;
  timeZone: string;
  defaultExpanded?: boolean;
  onChanged?: Changed;
}) {
  const [editing, setEditing] = useState(false);
  const eventId = Number(event.seriesId ?? event.id);
  const generatedReadOnly = Boolean(event.readOnly && !event.seriesId);
  const editable = Boolean(onChanged && Number.isSafeInteger(eventId) && eventId > 0 && !generatedReadOnly);
  return <li>
    <CalendarEventCard
      event={event}
      timeZone={timeZone}
      mode="compact"
      defaultExpanded={defaultExpanded}
      object={calendarEventCardObject(event)}
      onEdit={editable ? () => setEditing(true) : undefined}
      controls={Number.isSafeInteger(eventId) && eventId > 0 ? <ObjectSelectionControls identity={calendarEventIdentity(event, timeZone)} subject={`calendar event ${event.title}`} /> : undefined}
    />
    {editing && onChanged && <CalendarEventEditor eventId={eventId} recurring={Boolean(event.seriesId)} onClose={() => setEditing(false)} onChanged={onChanged} />}
  </li>;
}

function todoId(todo: Entity | LinkedTodo) {
  return Number("todoId" in todo ? todo.todoId : todo.id);
}

function todoText(todo: Entity | LinkedTodo) {
  return String(("text" in todo && todo.text) || ("title" in todo && todo.title) || "Task");
}

function todoStatus(todo: Entity | LinkedTodo) {
  return String(todo.status || "todo");
}

export async function saveTodoStatus(id: number, status: string, version?: unknown) {
  const url = `/api/todos/${id}`;
  const currentVersion = version ?? (await api<{ todo: Entity }>(url)).todo.version;
  await api(url, {
    method: "PATCH",
    body: JSON.stringify({ version: currentVersion, status }),
  });
}

interface TodoDraft {
  text: string;
  groupId: string;
  sequence: string;
  status: string;
  relatedContactId: string;
}

export function TodoEditor({ todoId: id, suppliedGroups, initialGroupId, onClose, onChanged }: {
  todoId?: number;
  suppliedGroups?: Entity[];
  initialGroupId?: number;
  onClose: () => void;
  onChanged: Changed;
}) {
  const [todo, setTodo] = useState<Entity | null>(null);
  const [groups, setGroups] = useState<Entity[]>(suppliedGroups || []);
  const [contacts, setContacts] = useState<Entity[]>([]);
  const [draft, setDraft] = useState<TodoDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const groupRequest = suppliedGroups?.length
      ? Promise.resolve({ groups: suppliedGroups })
      : api<{ groups: Entity[] }>("/api/todo-groups");
    const todoRequest = id == null
      ? Promise.resolve({ todo: null })
      : api<{ todo: Entity }>(`/api/todos/${id}`);
    const contactRequest = api<{ contacts: Entity[] }>("/api/contacts?scope=all&limit=10000");
    void Promise.all([todoRequest, groupRequest, contactRequest]).then(([todoBody, groupBody, contactBody]) => {
      if (!active) return;
      const current = todoBody.todo;
      setTodo(current);
      setGroups(groupBody.groups);
      setContacts(contactBody.contacts);
      const selectedGroup = groupBody.groups.find((group) => Number(group.id) === initialGroupId)
        ?? groupBody.groups.find((group) => String(group.name).toLowerCase() === "inbox")
        ?? groupBody.groups[0];
      setDraft({
        text: String(current?.text || ""),
        groupId: String(current?.groupId || selectedGroup?.id || ""),
        sequence: current?.sequence == null ? "" : String(current.sequence),
        status: String(current?.status || "todo"),
        relatedContactId: current?.relatedContactId == null ? "" : String(current.relatedContactId),
      });
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : String(caught));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [id, initialGroupId, suppliedGroups]);

  const save = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!draft || (id != null && !todo)) return;
    setSaving(true);
    setError("");
    try {
      await api(id == null ? "/api/todos" : `/api/todos/${id}`, {
        method: id == null ? "POST" : "PATCH",
        body: JSON.stringify({
          ...(todo ? { version: todo.version } : {}),
          text: draft.text,
          groupId: Number(draft.groupId),
          sequence: draft.sequence ? Number(draft.sequence) : null,
          status: draft.status,
          relatedContactId: draft.relatedContactId ? Number(draft.relatedContactId) : null,
        }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSaving(false);
    }
  };

  const editorTitle = id == null ? "New to-do" : "Edit to-do";
  return <EditorFrame title={editorTitle} onClose={onClose}>
    <form onSubmit={(submitEvent) => void save(submitEvent)}>
      <header className="object-editor-heading"><div><p className="eyebrow">Personal to-do</p><h2>{editorTitle}</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
      {loading && <p className="object-editor-state">{id == null ? "Preparing new to-do..." : "Loading current to-do..."}</p>}
      {draft && <>
        <label>Task<textarea autoFocus required rows={8} maxLength={10_000} value={draft.text} onChange={(change) => setDraft({ ...draft, text: change.target.value })} /></label>
        <div className="object-editor-grid">
          <label>Group<select required value={draft.groupId} onChange={(change) => setDraft({ ...draft, groupId: change.target.value })}>{groups.map((group) => <option key={String(group.id)} value={String(group.id)}>{String(group.name)}</option>)}</select></label>
          <label>Sequence<input type="number" min={1} step={1} value={draft.sequence} onChange={(change) => setDraft({ ...draft, sequence: change.target.value })} /></label>
          <label>Related contact<select value={draft.relatedContactId} onChange={(change) => setDraft({ ...draft, relatedContactId: change.target.value })}><option value="">No related contact</option>{contacts.map((contact) => <option value={String(contact.id)} key={String(contact.id)}>{String(contact.displayName)}{contact.status && contact.status !== "active" ? ` (${String(contact.status)})` : ""}</option>)}</select></label>
        </div>
        <label>Status<select value={draft.status} onChange={(change) => setDraft({ ...draft, status: change.target.value })}><option value="todo">To do</option><option value="complete">Complete</option><option value="ignore">Ignore</option><option value="archive">Archive</option><option value="ai_suggested">AI suggested</option></select></label>
      </>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      <footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={!draft || saving}>{saving ? "Saving..." : id == null ? "Add to-do" : "Save to-do"}</button></footer>
    </form>
  </EditorFrame>;
}

export function TodoItem({
  todo, groups, cardControls, onChanged,
}: {
  todo: Entity | LinkedTodo;
  groups?: Entity[];
  cardControls?: ReactNode;
  onChanged?: Changed;
}) {
  const [editing, setEditing] = useState(false);
  const id = todoId(todo);
  const text = todoText(todo);
  const status = todoStatus(todo);
  const complete = status === "complete";
  const completedAtUtc = complete && typeof todo.completedAtUtc === "string" ? todo.completedAtUtc : null;
  const updatedAtUtc = "updatedAtUtc" in todo && typeof todo.updatedAtUtc === "string"
    ? todo.updatedAtUtc
    : null;
  const editable = Boolean(onChanged && Number.isSafeInteger(id) && id > 0);
  const sequence = todo.sequence != null ? String(todo.sequence) : null;
  const relatedContactName = "relatedContactName" in todo ? todo.relatedContactName : null;
  const linkedContact = "relatedContact" in todo ? todo.relatedContact : null;
  const linkedContactName = linkedContact && typeof linkedContact === "object" && "displayName" in linkedContact
    ? linkedContact.displayName : null;
  const contactName = relatedContactName ?? linkedContactName;
  const contactLabel = typeof contactName === "string" && contactName.trim() ? `For ${contactName}` : null;

  const saveStatus = async (nextStatus: string) => {
    try {
      await saveTodoStatus(id, nextStatus, "version" in todo ? todo.version : undefined);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) await onChanged?.();
      throw caught;
    }
    await onChanged?.();
  };

  const card = <TodoCard
    as="article"
    mode="full"
    className={contactLabel ? "todo-card--has-contact" : undefined}
    object={{
      id, type: "todos.personal_task", label: contactLabel ?? "To-do", display: text,
      attributes: [
        { label: "Status", value: status },
        ...(sequence ? [{ label: "Sequence", value: `#${sequence}` }] : []),
        ...(completedAtUtc ? [{ label: "Completed", value: formatDisplayDate(completedAtUtc) }] : []),
        ...(updatedAtUtc ? [{ label: "Last changed", value: formatDisplayDate(updatedAtUtc) }] : []),
      ],
    }}
    leading={!editable ? <span className={`paper-checkbox ${complete ? "is-complete" : ""}`} aria-hidden="true">{complete ? "✓" : ""}</span> : undefined}
    onSaveStatus={editable ? saveStatus : undefined}
    onEdit={editable ? () => setEditing(true) : undefined}
    controls={<><ObjectSelectionControls identity={todoIdentity(todo)} subject={`task ${text}`} />{cardControls}</>}
  />;
  return <>
    {card}
    {editing && onChanged && <TodoEditor todoId={id} suppliedGroups={groups} onClose={() => setEditing(false)} onChanged={onChanged} />}
  </>;
}

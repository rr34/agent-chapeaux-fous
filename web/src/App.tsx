import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, downloadAuthenticated, previewAuthenticated } from "./api";
import { useApi, localToday, useRequestFeed } from "./hooks";
import { CalendarGrid, DailyPaper, DayTimeline } from "./components/DailyPaper";
import { MilestoneTimer } from "./components/MilestoneTimer";
import { Empty, ErrorState, Loading } from "./components/State";
import { RoutineScreen } from "./components/RoutineCalendar";
import { ObjectMentionInput, ObjectMentionText } from "./components/ObjectMentionInput";
import { CalendarEventEditor, ContactEditor, JournalEntryEditor, JournalTrackerEditor, LibraryContentEditor, PhysicalItemEditor, TodoEditor, TodoItem } from "./components/EditableItems";
import { TrackerSchedule } from "./components/TrackerSchedule";
import { AccountScreen, CorrespondenceScreen, MusicScreen, useWebMusicPlayer } from "./components/AdditionalScreens";
import AuthApp from "./AuthApp";
import { SectionFilter } from "./components/SectionFilter";
import { CodingSessionEditor } from "./components/CodingSessionEditor";
import { Markdown } from "./components/Markdown";
import { ObjectSelectionProvider, objectSelectionKey, useObjectSelection } from "./components/ObjectSelectionContext";
import { ContactCard } from "./components/object-cards/ContactCard";
import { FileCard } from "./components/object-cards/FileCard";
import { InvoiceCard } from "./components/object-cards/InvoiceCard";
import { JournalEntryCard } from "./components/object-cards/JournalEntryCard";
import { JournalGroupCard } from "./components/object-cards/JournalGroupCard";
import { JournalTrackerCard } from "./components/object-cards/JournalTrackerCard";
import type { JournalTrackerValuePoint } from "./components/object-cards/JournalTrackerCard";
import { LibraryGroupCard } from "./components/object-cards/LibraryGroupCard";
import { LibraryItemCard } from "./components/object-cards/LibraryItemCard";
import { PhysicalItemCard } from "./components/object-cards/PhysicalItemCard";
import { PhysicalItemGroupCard } from "./components/object-cards/PhysicalItemGroupCard";
import { ObjectCard, type ObjectCardModel } from "./components/object-cards/ObjectCard";
import { TodoGroupCard } from "./components/object-cards/TodoGroupCard";
import {
  ObjectSelectionControls, contactIdentity, exchangeIdentity,
  contentGroupIdentity, genericEntityIdentity, invoiceIdentity, journalEntryIdentity,
  journalGroupIdentity, journalTrackerIdentity, todoGroupIdentity, todoIdentity,
  physicalItemGroupIdentity, physicalItemIdentity,
  type GenericObjectKind,
} from "./components/ObjectSelectionControls";
import {
  insertObjectMentions, maximumObjectReferences, type ComposerTextSelection,
} from "./object-references";
import { selectedObjectSummary } from "./object-selection-summary";
import { formatDisplayDate, formatLocalDate } from "./date-format";
import { matchesSearch } from "./search-filter";
import { compareSequenceValuesDescending } from "./sequence-order";
import {
  aiPricingStorageKey, aiUsageCost, loadAiPricing, normalizeAiPricing,
  type AiPricingBook, type AiUsageCostInput,
} from "./ai-usage";
import type {
  CalendarEvent, DailyPaperModel, Entity, RequestRecord,
  PersistedObjectCandidate, SelectedObjectCandidate, StoredFileBinding,
} from "./types";
import hatOutlineUrl from "./assets/logo-outline-hat.svg";

const navigation = [
  ["agent", "Agent"], ["search", "Search"], ["hats", "Hats"], ["routine", "Routine"], ["calendar", "Calendar"],
  ["journal", "Journal"], ["contacts", "Contacts"], ["correspondence", "Correspondence"], ["things", "Things"], ["todos", "To do"],
  ["files", "Files"], ["music", "Music"], ["content", "Content Library"], ["payments", "Payments"], ["account", "Account"],
] as const;

const calendarMonthOptions = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, "0"),
  label: new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2000, index, 1))),
}));

const libraryContentStatusLabels = [
  ["draft", "Draft"],
  ["unlisted", "Unlisted"],
  ["published", "Published"],
  ["unused", "Unused"],
  ["obsolete", "Obsolete"],
] as const;

function libraryGroupStatusAttributes(items: Entity[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const status = textKey(item, "contentStatus", "status");
    counts.set(status, (counts.get(status) || 0) + 1);
  }
  return [
    { label: "Items", value: String(items.length) },
    ...libraryContentStatusLabels.flatMap(([status, label]) => {
      const count = counts.get(status) || 0;
      return count ? [{ label, value: String(count) }] : [];
    }),
  ];
}

type NavigationItem = typeof navigation[number];

const navigationSvgIcons: Partial<Record<NavigationItem[0], ReactNode>> = {
  search: <>
    <circle cx="11" cy="11" r="7" />
    <path d="m16 16 5 5" />
  </>,
  routine: <>
    <rect x="3" y="3" width="14" height="14" rx="2" />
    <rect x="7" y="7" width="14" height="14" rx="2" />
    <path d="M11 5v4M17 5v4M7 11h14" />
  </>,
  journal: <>
    <rect x="4" y="3" width="16" height="18" rx="2" />
    <path d="M8 3v18M11 8h6M11 12h6" />
  </>,
  correspondence: <path d="M4 12h16M7 8l-4 4 4 4M17 8l4 4-4 4" />,
  things: <>
    <path d="m4 7 8-4 8 4-8 4-8-4Z" />
    <path d="M4 7v10l8 4 8-4V7M12 11v10" />
  </>,
  files: <path d="M3 7V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  music: <>
    <path d="M9 18V5l12-2v13M9 9l12-2" />
    <circle cx="6" cy="18" r="3" />
    <circle cx="18" cy="16" r="3" />
  </>,
  content: <>
    <path d="M3 11v2a2 2 0 0 0 2 2h3l8 4V5L8 9H5a2 2 0 0 0-2 2Z" />
    <path d="m7 15 1 6h3l-1-5M19 9a4 4 0 0 1 0 6" />
  </>,
  account: <>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.09a2 2 0 0 1 1 1.73v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.73l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
    <circle cx="12" cy="12" r="4" />
  </>,
};

function NavigationIcon({ id, label }: { id: NavigationItem[0]; label: NavigationItem[1] }) {
  if (id === "contacts") {
    return <span className="nav-icon nav-icon--contacts" aria-hidden="true">
      <span className="tlom-person-icon">
        <span className="tlom-person-icon-head" />
        <span className="tlom-person-icon-body" />
      </span>
    </span>;
  }
  if (id === "todos") {
    return <span className="nav-icon nav-icon--todos" aria-hidden="true">
      <span className="tlom-todo-icon"><span className="tlom-todo-icon-check" /></span>
    </span>;
  }
  if (id === "calendar") {
    return <span className="nav-icon nav-icon--calendar" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M8 3v4M16 3v4M3 10h18" />
        <path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01" />
      </svg>
    </span>;
  }
  if (id === "agent" || id === "hats") {
    return <span className="nav-icon nav-icon--hat-outline" aria-hidden="true">
      <img src={hatOutlineUrl} alt="" />
    </span>;
  }
  if (id === "payments") {
    return <span className="nav-icon nav-icon--symbol" aria-hidden="true">$</span>;
  }
  const svgIcon = navigationSvgIcons[id];
  if (svgIcon) {
    return <span className={`nav-icon nav-icon--svg${id === "account" ? " nav-icon--account" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 24 24">{svgIcon}</svg>
    </span>;
  }
  return <span className="nav-icon nav-icon--letter" aria-hidden="true">{label.slice(0, 1)}</span>;
}

function PaperPinIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 17v5M5 17h14M15 17v-5l-1-1V5h2V2H8v3h2v6l-1 1v5" />
  </svg>;
}

type TodoPriorityMovement = "top" | "up" | "down" | "bottom";

function TodoPriorityControls({ todoId, todoText, todoIndex, todoCount, busy, onMove }: {
  todoId: number;
  todoText: string;
  todoIndex: number;
  todoCount: number;
  busy: boolean;
  onMove: (todoId: number, movement: TodoPriorityMovement) => void;
}) {
  const atTop = todoIndex <= 0;
  const atBottom = todoIndex < 0 || todoIndex === todoCount - 1;
  const controls: { movement: TodoPriorityMovement; symbol: string; label: string; disabled: boolean }[] = [
    { movement: "top", symbol: "⇈", label: "to top priority", disabled: atTop },
    { movement: "up", symbol: "↑", label: "up one priority", disabled: atTop },
    { movement: "down", symbol: "↓", label: "down one priority", disabled: atBottom },
    { movement: "bottom", symbol: "⇊", label: "to bottom priority", disabled: atBottom },
  ];
  return <div className="todo-priority-controls" role="group" aria-label={`Change ${todoText} priority within its group`}>
    {controls.map(({ movement, symbol, label, disabled }) => <button
      className="todo-priority-button"
      type="button"
      title={`Move ${label}`}
      aria-label={`Move ${todoText} ${label} within its group`}
      disabled={busy || disabled}
      onClick={() => onMove(todoId, movement)}
      key={movement}
    >{symbol}</button>)}
  </div>;
}

function readKey(entity: Entity, ...keys: string[]) {
  for (const key of keys) if (entity[key] != null && entity[key] !== "") return entity[key];
  return null;
}

function textKey(entity: Entity, ...keys: string[]) {
  const value = readKey(entity, ...keys);
  return value == null ? "" : String(value);
}

function journalTrackerValues(tracker: Entity): JournalTrackerValuePoint[] {
  const history = readKey(tracker, "numericHistory");
  if (!Array.isArray(history)) return [];
  return history.flatMap((point) => {
    if (typeof point !== "object" || point === null) return [];
    const occurredAtUtc = "occurredAtUtc" in point ? String(point.occurredAtUtc || "") : "";
    const value = "value" in point ? Number(point.value) : Number.NaN;
    const contentText = "contentText" in point && typeof point.contentText === "string" && point.contentText.trim()
      ? point.contentText
      : null;
    return occurredAtUtc && Number.isFinite(value) ? [{ occurredAtUtc, value, contentText }] : [];
  });
}

function journalTrackerLoggedDates(tracker: Entity): string[] {
  const dates = readKey(tracker, "loggedDates");
  return Array.isArray(dates) ? dates.filter((date): date is string => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) : [];
}

function cardAttribute(label: string, value: unknown) {
  const normalized = value == null ? "" : String(value).trim();
  return normalized ? { label, value: normalized } : null;
}

function objectCardData({
  id, type, label, display, body = null, attributes = [], badges = [], links = [],
}: ObjectCardModel): ObjectCardModel {
  return {
    id, type, label, display, body,
    attributes: attributes.filter((attribute): attribute is { label: string; value: string } => Boolean(attribute)),
    badges: badges.filter(Boolean),
    links,
  };
}

function todoCompletionTime(todo: Entity) {
  const value = readKey(todo, "completedAtUtc");
  const timestamp = value == null ? Number.NaN : new Date(String(value)).getTime();
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

function compareTodoDisplayOrder(left: Entity, right: Entity) {
  const leftGroupId = readKey(left, "groupId");
  const rightGroupId = readKey(right, "groupId");
  if (leftGroupId == null || rightGroupId == null || String(leftGroupId) !== String(rightGroupId)) return 0;
  const sequenceDifference = compareSequenceValuesDescending(
    readKey(left, "sequence"), readKey(right, "sequence"),
  );
  if (sequenceDifference !== 0) return sequenceDifference;
  const leftComplete = left.status === "complete";
  const rightComplete = right.status === "complete";
  if (leftComplete !== rightComplete) return leftComplete ? -1 : 1;
  if (!leftComplete) return 0;
  const leftCompletedAt = todoCompletionTime(left);
  const rightCompletedAt = todoCompletionTime(right);
  return leftCompletedAt === rightCompletedAt ? 0 : rightCompletedAt > leftCompletedAt ? 1 : -1;
}

function PageHeading({ eyebrow, title, detail, groupFilter, actions }: {
  eyebrow?: string; title: string; detail?: string; groupFilter?: ReactNode; actions?: ReactNode;
}) {
  return <header className={`page-heading${groupFilter ? " page-heading--grouped" : ""}`}>
    <div className="page-heading-copy">{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{detail && <p>{detail}</p>}</div>
    {groupFilter && <div className="heading-group-yard">{groupFilter}</div>}
    {actions && <div className="heading-actions">{actions}</div>}
  </header>;
}

type GroupFilterOption = { value: string; label: string; count: number };

function GroupButtonFilter({ value, onChange, options, totalCount, disabled = false }: {
  value: string;
  onChange: (value: string) => void;
  options: GroupFilterOption[];
  totalCount: number;
  disabled?: boolean;
}) {
  const buttons = [{ value: "all", label: "All groups", count: totalCount }, ...options];
  return <div className="heading-group-filter" role="group" aria-label="Filter by group">
    {buttons.map((option) => <button
      className={`heading-group-button${option.value === value ? " is-active" : ""}`}
      type="button"
      aria-pressed={option.value === value}
      disabled={disabled}
      onClick={() => onChange(option.value)}
      key={option.value}
    >{option.label} ({option.count})</button>)}
  </div>;
}

function SectionSelectFilter({ label, value, onChange, disabled = false, children }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return <label className="section-select-filter">
    <span>{label}</span>
    <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>{children}</select>
  </label>;
}

type GlobalSearchHit = {
  provider: string;
  kind: string;
  id: string;
  ref: string | null;
  objectType: string | null;
  source: string | null;
  title: string;
  snippet: string | null;
  matchedFields: string[];
  occurredAtUtc: string | null;
  actionRef?: { occurrence_starts_at_utc?: string };
};

type GlobalSearchResult = {
  query: string;
  count: number;
  partial: boolean;
  hasMore: boolean;
  hits: GlobalSearchHit[];
  providers: Array<{
    scope: string; status: string; count: number; exhaustive: boolean;
    warnings: string[]; error?: string;
  }>;
};

function GlobalSearchScreen() {
  const [query, setQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [searchPreset, setSearchPreset] = useState("all");
  const searchUrl = !serverQuery ? null : searchPreset === "request"
    ? `/api/global-search?q=${encodeURIComponent(serverQuery)}&preset=request`
    : `/api/global-search?q=${encodeURIComponent(serverQuery)}&mode=terms&limit=100`;
  const { data, error, loading, reload } = useApi<GlobalSearchResult>(searchUrl);
  const search = () => {
    const next = query.trim();
    if (next === serverQuery) {
      if (next) void reload();
    } else setServerQuery(next);
  };
  return <>
    <PageHeading
      eyebrow="One search across native data"
      title="Search"
      detail="Find matching records across every connected native search provider. Results retain their owning domain and stable reference."
    />
    <SectionFilter query={query} onChange={setQuery} onSearch={search} searching={loading} count={data?.count ?? 0} noun="result" />
    <SectionSelectFilter label="Search mode" value={searchPreset} onChange={setSearchPreset}>
      <option value="all">All records</option>
      <option value="request">Agent request lookup</option>
    </SectionSelectFilter>
    {loading && <Loading label="Searching native data" />}
    {error && <ErrorState error={error} retry={reload} />}
    {data?.partial && <section className="entity-card" role="status">
      <h2>Partial search</h2>
      {data.providers.filter(({ status, exhaustive, warnings }) => status !== "complete" || !exhaustive || warnings.length)
        .map((provider) => <p key={provider.scope}><strong>{provider.scope}</strong>: {provider.error || provider.warnings.join(" ") || "More matches are available."}</p>)}
    </section>}
    {serverQuery && !loading && !error && !data?.hits.length && <Empty>No native data matches this search.</Empty>}
    <div className="card-grid">{data?.hits.map((hit) => {
      const numericId = Number(hit.id);
      const occurrenceStartsAtUtc = hit.actionRef?.occurrence_starts_at_utc;
      const selectable = hit.ref && hit.objectType && hit.source
        && Number.isSafeInteger(numericId) && numericId > 0
        && hit.objectType !== "agent.exchange";
      const identity = selectable ? {
        mention: `@${hit.title}`,
        type: hit.objectType!,
        source: hit.source!,
        id: numericId,
        ref: hit.ref!,
        display: hit.title,
        label: hit.kind.replaceAll("_", " "),
        detail: hit.snippet || "",
        ...(occurrenceStartsAtUtc ? { occurrenceStartsAtUtc } : {}),
      } : null;
      return <ObjectCard
        key={`${hit.provider}:${hit.kind}:${hit.id}:${occurrenceStartsAtUtc ?? ""}`}
        object={objectCardData({
          id: hit.id,
          type: hit.objectType || `search.${hit.kind}`,
          label: hit.kind.replaceAll("_", " "),
          display: hit.title,
          body: hit.snippet,
          attributes: [
            { label: "Source", value: hit.provider },
            ...(hit.matchedFields.length ? [{ label: "Matched", value: hit.matchedFields.join(", ") }] : []),
            ...(hit.occurredAtUtc ? [{ label: "When", value: formatDisplayDate(hit.occurredAtUtc) }] : []),
          ],
        })}
        controls={identity ? <ObjectSelectionControls identity={identity} subject={hit.title} /> : undefined}
      />;
    })}</div>
  </>;
}

type EditableGroup = {
  id: number;
  name: string;
  resource: "todo-groups" | "content-groups" | "journal-groups" | "physical-item-groups";
  nameEditable?: boolean;
  usesSequence?: boolean;
};

type GroupDeleteAction = {
  label: string;
  description?: string;
  confirmation: string;
  execute: () => Promise<void>;
};

type GroupSequenceAction = {
  enableConfirmation?: string;
  execute: (usesSequence: boolean) => Promise<void>;
};

function NewGroupEditor({ resource, label, onClose, onChanged }: {
  resource: EditableGroup["resource"];
  label: string;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError("");
    try {
      await api(`/api/${resource}`, { method: "POST", body: JSON.stringify({ name: name.trim() }) });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the group.");
    } finally { setSaving(false); }
  };
  return <div className="object-editor-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="object-editor" role="dialog" aria-modal="true" aria-labelledby="new-group-editor-title">
      <form onSubmit={(event) => void save(event)}>
        <header className="object-editor-heading"><div><p className="eyebrow">Group</p><h2 id="new-group-editor-title">Add {label} group</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
        <label>Group name<input autoFocus required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={saving || !name.trim()}>{saving ? "Saving…" : "Add group"}</button></footer>
      </form>
    </section>
  </div>;
}

function GroupEditor({ group, onClose, onChanged, deleteAction, sequenceAction }: {
  group: EditableGroup;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
  deleteAction?: GroupDeleteAction;
  sequenceAction?: GroupSequenceAction;
}) {
  const [name, setName] = useState(group.name);
  const [usesSequence, setUsesSequence] = useState(group.usesSequence ?? false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [changingSequence, setChangingSequence] = useState(false);
  const [confirmingSequence, setConfirmingSequence] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName) return;
    if (nextName === group.name) { onClose(); return; }
    setSaving(true);
    setError("");
    try {
      await api(`/api/${group.resource}/${group.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: nextName }),
      });
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rename the group.");
    } finally {
      setSaving(false);
    }
  };
  const deleteGroup = async () => {
    if (!deleteAction) return;
    setDeleting(true);
    setError("");
    try {
      await deleteAction.execute();
      await onChanged();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete the group.");
    } finally {
      setDeleting(false);
    }
  };
  const changeSequence = async (nextUsesSequence: boolean) => {
    if (!sequenceAction) return;
    setChangingSequence(true);
    setError("");
    try {
      await sequenceAction.execute(nextUsesSequence);
      setUsesSequence(nextUsesSequence);
      setConfirmingSequence(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change the sequence setting.");
    } finally {
      setChangingSequence(false);
    }
  };
  return <div className="object-editor-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="object-editor" role="dialog" aria-modal="true" aria-labelledby="group-editor-title">
      <form onSubmit={(event) => void save(event)}>
        <header className="object-editor-heading"><div><p className="eyebrow">Group</p><h2 id="group-editor-title">Edit {group.name}</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header>
        <label>Group name<input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} required autoFocus disabled={group.nameEditable === false} /></label>
        {sequenceAction && <div>
          <p className="field-hint">Automatic sequencing assigns the next group-local number to unnumbered items.</p>
          <button className="button button--quiet" type="button" disabled={changingSequence || confirmingSequence} onClick={() => {
            if (!usesSequence && sequenceAction.enableConfirmation) setConfirmingSequence(true);
            else void changeSequence(!usesSequence);
          }}>{changingSequence ? "Changing…" : usesSequence ? "Stop auto sequence" : "Enable sequence"}</button>
        </div>}
        {sequenceAction && confirmingSequence && <section className="group-delete-confirmation" role="alertdialog" aria-label="Confirm automatic sequencing">
          <p>{sequenceAction.enableConfirmation}</p>
          <div><button className="button button--quiet" type="button" disabled={changingSequence} onClick={() => setConfirmingSequence(false)}>Cancel</button><button className="button" type="button" disabled={changingSequence} onClick={() => void changeSequence(true)}>{changingSequence ? "Enabling…" : "Enable sequence"}</button></div>
        </section>}
        {deleteAction?.description && <p className="field-hint">{deleteAction.description}</p>}
        {deleteAction && confirmingDelete && <section className="group-delete-confirmation" role="alertdialog" aria-label="Confirm group deletion">
          <p>{deleteAction.confirmation}</p>
          <div><button className="button button--quiet" type="button" disabled={deleting} onClick={() => setConfirmingDelete(false)}>Keep group</button><button className="button button--danger" type="button" disabled={deleting} onClick={() => void deleteGroup()}>{deleting ? "Deleting…" : `Yes, ${deleteAction.label.toLowerCase()}`}</button></div>
        </section>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <footer className="object-editor-actions">{deleteAction && !confirmingDelete && <button className="button button--danger" type="button" onClick={() => { setError(""); setConfirmingDelete(true); }} disabled={saving || deleting}>{deleteAction.label}</button>}<button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" type="submit" disabled={saving || deleting || changingSequence || confirmingDelete || confirmingSequence || !name.trim()}>{saving ? "Saving…" : "Save changes"}</button></footer>
      </form>
    </section>
  </div>;
}


function shiftLocalDate(value: string, days: number) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function calendarMonthAnchor(year: string | number, month: string | number) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

function mondayOnOrBeforeForPreview(localDate: string) {
  const [year, month, day] = localDate.split("-").map(Number);
  const instant = new Date(Date.UTC(year, month - 1, day));
  const offset = (instant.getUTCDay() + 6) % 7;
  instant.setUTCDate(instant.getUTCDate() - offset);
  return instant.toISOString().slice(0, 10);
}

function AccessGate({ children }: { children: ReactNode }) {
  const [sessionReady, setSessionReady] = useState(false);
  useEffect(() => {
    void fetch("/api/auth/session", { cache: "no-store" }).then(async (session) => {
      if (!session.ok) { location.replace("/api/auth/start"); return; }
      setSessionReady(true);
    }).catch(() => location.replace("/api/auth/start"));
  }, []);
  if (!sessionReady) {
    return <main className="token-gate"><section className="token-card"><p>Opening Time v3 Agent…</p></section></main>;
  }
  return <>{children}</>;
}

interface TraceEvent extends Entity {
  type?: string;
  status?: string;
  phase?: string;
  payload?: Entity;
}

interface RequestTrace {
  requestId: string;
  events: TraceEvent[];
}

function CopyRequestIdButton({ requestId, label = "Copy request ID", className = "button button--quiet" }: {
  requestId: string;
  label?: string;
  className?: string;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const copyRequestId = async () => {
    try {
      await navigator.clipboard.writeText(requestId);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
    window.setTimeout(() => setCopyState("idle"), 1600);
  };
  const visibleLabel = copyState === "copied" ? "Copied" : copyState === "error" ? "Copy failed" : label;
  return <button
    className={className}
    type="button"
    title={`Copy full request ID ${requestId}`}
    aria-label={`Copy full request ID ${requestId}`}
    onClick={() => void copyRequestId()}
  >{visibleLabel}</button>;
}

function traceLabel(event: TraceEvent, index: number) {
  const labels: Record<string, string> = {
    "request.received": "User request",
    "agent.step": "Agent step",
    "orientation.core": "Accepted common-sense core",
    "orientation.validation": "Core validation",
    "turn.brief": "Accepted plan (legacy)",
    "turn.brief.approval_required": "Plan review required",
    "turn.brief.approved": "Plan continued",
    "turn.brief.cancelled": "Plan cancelled",
    "conversation.state": "Brief conversation state",
    "context.sent": "Context sent",
    "tools.sent": "Tools available",
    "model.request": "Model request",
    "model.call": "LLM call",
    "model.response": "Model response",
    "model.usage": "Model usage",
    "tool.call": "Tool call",
    "tool.result": "Tool result",
    "completion.evidence.resolved": "Completion evidence resolved",
    "search.shadow": "Shadow search",
    "assistant.response": "Final response",
  };
  const type = String(event.type || "event");
  const workflowStep = event.payload?.workflowStepLabel || event.payload?.workflowStep;
  const tokenUsage = event.payload?.tokenUsage;
  const tokens = tokenUsage && typeof tokenUsage === "object"
    ? Number((tokenUsage as Entity).totalTokens)
    : Number.NaN;
  const searchCount = type === "search.shadow" && typeof event.payload?.count === "number"
    ? `${event.payload.count} matches` : null;
  const searchTime = type === "search.shadow" && typeof event.payload?.elapsedMs === "number"
    ? `${event.payload.elapsedMs.toLocaleString()} ms` : null;
  const details = [
    event.status || event.phase, workflowStep,
    Number.isFinite(tokens) ? `${tokens.toLocaleString()} tokens` : null,
    searchCount, searchTime,
  ].filter(Boolean);
  return `${index + 1}. ${labels[type] || type.replaceAll(".", " ")}${details.length ? ` · ${details.join(" · ")}` : ""}`;
}

function TracePanel({ requestId, trace, error, onClose, onRefresh }: {
  requestId: string;
  trace: RequestTrace | null;
  error: unknown;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const [copyLabel, setCopyLabel] = useState("Copy trace");
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  const copyTrace = async () => {
    if (!trace) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(trace, null, 2));
      setCopyLabel("Copied");
    } catch {
      setCopyLabel("Copy failed");
    }
    window.setTimeout(() => setCopyLabel("Copy trace"), 1600);
  };
  return <div className="trace-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="trace-panel" role="dialog" aria-modal="true" aria-labelledby="trace-heading">
      <header className="trace-heading">
        <div><p className="eyebrow">Literal exchange</p><h2 id="trace-heading">Trace {requestId.slice(0, 8)}</h2></div>
        <div className="trace-actions">
          <CopyRequestIdButton requestId={requestId} />
          <button className="button button--quiet" type="button" onClick={onRefresh}>Refresh</button>
          <button className="button button--quiet" type="button" onClick={() => void copyTrace()} disabled={!trace}>{copyLabel}</button>
          <button className="button button--quiet" type="button" onClick={onClose}>Close</button>
        </div>
      </header>
      <div className="trace-events">
        {!trace && !error && <Loading label="Loading the whole trace" />}
        {Boolean(error) && <ErrorState error={error} />}
        {trace?.events.map((event, index) => <details className="trace-event" key={String(event.id || event.seq || index)}>
          <summary>{traceLabel(event, index)}</summary>
          <pre>{JSON.stringify(event, null, 2)}</pre>
        </details>)}
      </div>
    </section>
  </div>;
}


type RecordingPhase = "idle" | "requesting" | "recording" | "saving" | "cancelling";

type RunLimits = {
  maxToolCalls: number | null;
  timeoutMs: number | null;
  promptForTurnBrief: boolean;
};

type PendingRequestAttachment = {
  file: File;
  storedFileId: number | null;
};

const requestAttachmentAccept = [
  ".mp3", ".pdf", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".csv", ".tsv", ".json", ".jsonl", ".vcf", ".txt",
  "audio/mpeg", "audio/mp3",
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif", "text/csv",
  "text/tab-separated-values", "application/json", "application/x-ndjson", "text/vcard", "text/x-vcard", "text/plain",
].join(",");

function requestAttachmentMimeType(file: File) {
  if (file.type) return file.type;
  const extension = file.name.toLowerCase().split(".").pop();
  return ({
    mp3: "audio/mpeg", pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
    webp: "image/webp", gif: "image/gif", csv: "text/csv", tsv: "text/tab-separated-values",
    json: "application/json", jsonl: "application/x-ndjson", vcf: "text/vcard", txt: "text/plain",
  } as Record<string, string>)[extension ?? ""] || "application/octet-stream";
}

function attachmentSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRecordingClock(milliseconds: number) {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

function runLimitsText(runLimits: RunLimits) {
  const calls = runLimits.maxToolCalls === null ? "unlimited calls" : `${runLimits.maxToolCalls} calls`;
  const time = runLimits.timeoutMs === null ? "no deadline" : `${Math.round(runLimits.timeoutMs / 60_000)} min`;
  return `${calls} · ${time}${runLimits.promptForTurnBrief ? " · plan review" : ""}`;
}

function AgentComposer({
  text, setText, selections, setSelections, selectionNotice, clearSelectionNotice,
  cursorRequest, onSelectionChange, onSubmitted,
}: {
  text: string;
  setText: (value: string) => void;
  selections: SelectedObjectCandidate[];
  setSelections: (selections: SelectedObjectCandidate[]) => void;
  selectionNotice: string | null;
  clearSelectionNotice: () => void;
  cursorRequest: { position: number; revision: number } | null;
  onSelectionChange: (selection: ComposerTextSelection) => void;
  onSubmitted: (request: RequestRecord) => void;
}) {
  const composer = useRef<HTMLFormElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const recordMeter = useRef<HTMLSpanElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const recordingStream = useRef<MediaStream | null>(null);
  const recordingChunks = useRef<Blob[]>([]);
  const recordingStartedAt = useRef<number | null>(null);
  const recordingTimer = useRef<number | null>(null);
  const recordingCancelled = useRef(false);
  const recordingAudioContext = useRef<AudioContext | null>(null);
  const recordingAudioSource = useRef<MediaStreamAudioSourceNode | null>(null);
  const recordingAnalyser = useRef<AnalyserNode | null>(null);
  const recordingLevelData = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const recordingMeterFrame = useRef<number | null>(null);
  const recordingLevel = useRef(0);
  const mounted = useRef(true);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<Error | null>(null);
  const [recordingPhase, setRecordingPhase] = useState<RecordingPhase>("idle");
  const [recordingElapsedMs, setRecordingElapsedMs] = useState(0);
  const [recordingStatus, setRecordingStatus] = useState("");
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [pendingRunLimits, setPendingRunLimits] = useState<RunLimits | null>(null);
  const [attachments, setAttachments] = useState<PendingRequestAttachment[]>([]);
  const [attachmentStatus, setAttachmentStatus] = useState("");
  const [runLimitsOpen, setRunLimitsOpen] = useState(false);
  const [resettingConversation, setResettingConversation] = useState(false);
  const [confirmingConversationReset, setConfirmingConversationReset] = useState(false);
  const [conversationResetMessage, setConversationResetMessage] = useState("");
  const [toolCallLimit, setToolCallLimit] = useState(256);
  const [toolCallsUnlimited, setToolCallsUnlimited] = useState(false);
  const [timeLimitMinutes, setTimeLimitMinutes] = useState(60);
  const [timeUnlimited, setTimeUnlimited] = useState(false);
  const [promptForTurnBrief, setPromptForTurnBrief] = useState(false);
  const recordingSupported = typeof navigator !== "undefined"
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && typeof MediaRecorder !== "undefined";
  const isRecording = recordingPhase === "recording";

  useEffect(() => {
    const element = composer.current;
    const shell = element?.closest<HTMLElement>(".app-shell");
    if (!element || !shell || typeof ResizeObserver === "undefined") return;
    const updateComposerHeight = () => {
      shell.style.setProperty("--agent-composer-height", `${Math.ceil(element.getBoundingClientRect().height)}px`);
    };
    updateComposerHeight();
    const observer = new ResizeObserver(updateComposerHeight);
    observer.observe(element);
    return () => {
      observer.disconnect();
      shell.style.removeProperty("--agent-composer-height");
    };
  }, []);

  useEffect(() => {
    if (!cursorRequest) return;
    const position = Math.max(0, Math.min(text.length, cursorRequest.position));
    textArea.current?.focus();
    textArea.current?.setSelectionRange(position, position);
    onSelectionChange({ start: position, end: position });
  }, [cursorRequest, onSelectionChange]);

  const clearRecordingTimer = () => {
    if (recordingTimer.current !== null) window.clearInterval(recordingTimer.current);
    recordingTimer.current = null;
  };

  const stopRecordingMeter = () => {
    if (recordingMeterFrame.current !== null) cancelAnimationFrame(recordingMeterFrame.current);
    recordingMeterFrame.current = null;
    recordingAudioSource.current?.disconnect();
    recordingAudioSource.current = null;
    recordingAnalyser.current = null;
    recordingLevelData.current = null;
    recordingLevel.current = 0;
    for (const bar of Array.from(recordMeter.current?.children || [])) {
      (bar as HTMLElement).style.removeProperty("transform");
    }
    const audioContext = recordingAudioContext.current;
    recordingAudioContext.current = null;
    if (audioContext && audioContext.state !== "closed") void audioContext.close().catch(() => {});
  };

  const updateRecordingMeter = () => {
    const analyser = recordingAnalyser.current;
    const levelData = recordingLevelData.current;
    if (!analyser || !levelData || recorder.current?.state !== "recording") return;
    analyser.getByteTimeDomainData(levelData);
    let sumOfSquares = 0;
    for (const sample of levelData) {
      const centered = (sample - 128) / 128;
      sumOfSquares += centered * centered;
    }
    const rms = Math.sqrt(sumOfSquares / levelData.length);
    const measuredLevel = Math.min(1, Math.max(0, (rms - .01) * 9));
    recordingLevel.current = Math.max(measuredLevel, recordingLevel.current * .78);
    const barWeights = [.58, .82, 1, .76, .52];
    Array.from(recordMeter.current?.children || []).forEach((bar, index) => {
      const height = Math.max(.14, Math.min(1, recordingLevel.current * barWeights[index]));
      (bar as HTMLElement).style.transform = `scaleY(${height.toFixed(2)})`;
    });
    recordingMeterFrame.current = requestAnimationFrame(updateRecordingMeter);
  };

  const startRecordingMeter = (stream: MediaStream) => {
    stopRecordingMeter();
    const AudioContextConstructor = window.AudioContext
      || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) return;
    try {
      const audioContext = new AudioContextConstructor();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = .65;
      const levelData = new Uint8Array(analyser.fftSize);
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      recordingAudioContext.current = audioContext;
      recordingAnalyser.current = analyser;
      recordingLevelData.current = levelData;
      recordingAudioSource.current = source;
      if (audioContext.state === "suspended") void audioContext.resume().catch(() => {});
      updateRecordingMeter();
    } catch {
      stopRecordingMeter();
    }
  };

  const stopRecordingStream = () => {
    recordingStream.current?.getTracks().forEach((track) => track.stop());
    recordingStream.current = null;
  };

  const resetRecording = () => {
    recorder.current = null;
    recordingChunks.current = [];
    recordingStartedAt.current = null;
    recordingCancelled.current = false;
    if (!mounted.current) return;
    setRecordingPhase("idle");
    setRecordingElapsedMs(0);
  };

  const handleRecordingStopped = async (activeRecorder: MediaRecorder) => {
    clearRecordingTimer();
    stopRecordingMeter();
    stopRecordingStream();
    if (!mounted.current) return;
    if (recordingCancelled.current) {
      resetRecording();
      setRecordingStatus("Recording cancelled.");
      return;
    }
    const blob = new Blob(recordingChunks.current, { type: activeRecorder.mimeType || "audio/webm" });
    recordingChunks.current = [];
    setRecordingStatus("Uploading voice request…");
    try {
      const runLimitsQuery = pendingRunLimits === null
        ? ""
        : `?runLimits=${encodeURIComponent(JSON.stringify(pendingRunLimits))}`;
      const created = await api<{ requestId: string; fileId: number }>(`/api/voice${runLimitsQuery}`, {
        method: "POST",
        headers: { "Content-Type": blob.type },
        body: blob,
      });
      setPendingRunLimits(null);
      setRecordingStatus("Voice request queued.");
      onSubmitted({
        requestId: created.requestId,
        request: "Voice request",
        status: "queued",
        submittedAtMs: Date.now(),
        progress: {
          label: "Queued",
          startedAtMs: Date.now(),
          lastActivityAtMs: Date.now(),
          modelCalls: 0,
          toolCalls: 0,
        },
      });
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught : new Error(String(caught)));
      setRecordingStatus("");
    } finally {
      resetRecording();
    }
  };

  const startRecording = async () => {
    if (!recordingSupported || recordingPhase !== "idle" || selections.length > 0 || attachments.length > 0) return;
    setSubmitError(null);
    setRecordingStatus("Requesting microphone access…");
    setRecordingPhase("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!mounted.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const activeRecorder = new MediaRecorder(stream);
      recordingStream.current = stream;
      recordingChunks.current = [];
      recordingCancelled.current = false;
      recorder.current = activeRecorder;
      activeRecorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) recordingChunks.current.push(event.data);
      });
      activeRecorder.addEventListener("stop", () => void handleRecordingStopped(activeRecorder), { once: true });
      activeRecorder.start(1000);
      recordingStartedAt.current = Date.now();
      setRecordingElapsedMs(0);
      setRecordingPhase("recording");
      setRecordingStatus("");
      startRecordingMeter(stream);
      recordingTimer.current = window.setInterval(() => {
        if (recordingStartedAt.current !== null) {
          setRecordingElapsedMs(Date.now() - recordingStartedAt.current);
        }
      }, 250);
    } catch (caught) {
      stopRecordingStream();
      stopRecordingMeter();
      recorder.current = null;
      recordingCancelled.current = false;
      setRecordingPhase("idle");
      setRecordingStatus("");
      setSubmitError(caught instanceof Error ? caught : new Error(String(caught)));
    }
  };

  const sendRecording = () => {
    if (recorder.current?.state !== "recording") return;
    clearRecordingTimer();
    stopRecordingMeter();
    setRecordingPhase("saving");
    setRecordingStatus("Saving recording…");
    recorder.current.stop();
  };

  const cancelRecording = () => {
    if (recorder.current?.state !== "recording") return;
    recordingCancelled.current = true;
    clearRecordingTimer();
    stopRecordingMeter();
    setRecordingPhase("cancelling");
    setRecordingStatus("Cancelling recording…");
    recorder.current.stop();
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      recordingCancelled.current = true;
      clearRecordingTimer();
      stopRecordingMeter();
      if (recorder.current?.state === "recording") recorder.current.stop();
      stopRecordingStream();
    };
  }, []);

  useEffect(() => {
    if (!composerExpanded) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const collapseOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || runLimitsOpen) return;
      setComposerExpanded(false);
      window.requestAnimationFrame(() => textArea.current?.focus());
    };
    window.addEventListener("keydown", collapseOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", collapseOnEscape);
    };
  }, [composerExpanded, runLimitsOpen]);

  const toggleComposerExpanded = () => {
    setComposerExpanded((expanded) => !expanded);
    window.requestAnimationFrame(() => textArea.current?.focus());
  };

  const openRunLimits = () => {
    setToolCallsUnlimited(pendingRunLimits?.maxToolCalls === null && pendingRunLimits !== null);
    setTimeUnlimited(pendingRunLimits?.timeoutMs === null && pendingRunLimits !== null);
    setToolCallLimit(pendingRunLimits?.maxToolCalls ?? 256);
    setTimeLimitMinutes(pendingRunLimits?.timeoutMs == null
      ? 60
      : Math.max(1, Math.round(pendingRunLimits.timeoutMs / 60_000)));
    setPromptForTurnBrief(pendingRunLimits?.promptForTurnBrief === true);
    setRunLimitsOpen(true);
  };

  const resetConversation = async () => {
    setResettingConversation(true);
    setConversationResetMessage("");
    try {
      await api("/api/conversation/reset", { method: "POST" });
      setConfirmingConversationReset(false);
      setConversationResetMessage("New conversation ready. Your next request will start without the earlier conversation context.");
    } catch (caught) {
      setConversationResetMessage(caught instanceof Error ? caught.message : "Could not start a new conversation.");
    } finally {
      setResettingConversation(false);
    }
  };

  const applyRunLimits = (event: FormEvent) => {
    event.preventDefault();
    setPendingRunLimits({
      maxToolCalls: toolCallsUnlimited ? null : toolCallLimit,
      timeoutMs: timeUnlimited ? null : timeLimitMinutes * 60_000,
      promptForTurnBrief,
    });
    setRunLimitsOpen(false);
  };

  const useDefaultRunLimits = () => {
    setPendingRunLimits(null);
    setRunLimitsOpen(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (recordingPhase === "recording") {
      sendRecording();
      return;
    }
    if (!text.trim() || sending || recordingPhase !== "idle") return;
    setSubmitError(null);
    setRecordingStatus("");
    clearSelectionNotice();
    setSending(true);
    try {
      const referencedRequestIds = [...new Set(selections.flatMap(
        ({ referencedRequestId }) => referencedRequestId ? [referencedRequestId] : [],
      ))].slice(0, 8);
      const selectedObjectCandidates = selections.flatMap(
        ({ label: _label, detail: _detail, referencedRequestId, selectionOrigin: _selectionOrigin, ...selection }) =>
          referencedRequestId ? [] : [selection],
      );
      let resolvedAttachments = attachments;
      const pendingUploads = attachments.filter(({ storedFileId }) => storedFileId === null);
      if (pendingUploads.length) {
        setAttachmentStatus(`Uploading ${pendingUploads.length} ${pendingUploads.length === 1 ? "file" : "files"}…`);
        const uploaded = await Promise.all(pendingUploads.map(async ({ file }) => ({
          file,
          result: await api<{ fileId: number }>(
            `/api/request-files?filename=${encodeURIComponent(file.name)}`,
            {
              method: "POST",
              headers: { "Content-Type": requestAttachmentMimeType(file) },
              body: file,
            },
          ),
        })));
        const uploadedByFile = new Map(uploaded.map(({ file, result }) => [file, result.fileId]));
        resolvedAttachments = attachments.map((entry) => ({
          ...entry,
          storedFileId: entry.storedFileId ?? uploadedByFile.get(entry.file) ?? null,
        }));
        setAttachments(resolvedAttachments);
        setAttachmentStatus(`Uploaded ${attachments.length} ${attachments.length === 1 ? "file" : "files"}. Submitting request…`);
      }
      const attachmentFileIds = resolvedAttachments.map(({ storedFileId }) => storedFileId).filter((fileId): fileId is number => fileId !== null);
      const primaryFileId = attachmentFileIds[0] ?? null;
      const created = await api<{ requestId: string }>("/api/requests", { method: "POST", body: JSON.stringify({
        text,
        primaryFileId,
        attachmentFileIds,
        referencedRequestIds,
        selectedObjectCandidates,
        runLimits: pendingRunLimits,
      }) });
      setPendingRunLimits(null);
      setText("");
      setSelections([]);
      setAttachments([]);
      setAttachmentStatus("");
      if (fileInput.current) fileInput.current.value = "";
      setComposerExpanded(false);
      const submittedAtMs = Date.now();
      onSubmitted({
        requestId: created.requestId,
        request: text.trim(),
        status: "queued",
        submittedAtMs,
        attachedObjectCount: selections.length,
        selectedObjectCandidates,
        progress: {
          label: "Queued",
          startedAtMs: submittedAtMs,
          lastActivityAtMs: submittedAtMs,
          modelCalls: 0,
          toolCalls: 0,
        },
      });
    } catch (caught) { setSubmitError(caught instanceof Error ? caught : new Error(String(caught))); }
    finally { setSending(false); }
  };

  const recorderTitle = selections.length > 0 || attachments.length > 0
    ? "Send or clear the selected objects and file before recording a voice request"
    : !recordingSupported
    ? "Audio recording is not supported by this browser"
    : recordingPhase === "requesting"
      ? "Requesting microphone access"
      : recordingPhase === "recording"
        ? "Microphone input level"
        : recordingPhase === "saving"
          ? "Saving recording"
          : recordingPhase === "cancelling"
            ? "Cancelling recording"
            : "Record a voice request";

  const clearObjectSelections = () => {
    const mentions = selections.filter(({ selectionOrigin }) => selectionOrigin === "mention").map(({ mention }) => mention);
    if (mentions.length) {
      setText(mentions.reduce((current, mention) => current.replaceAll(mention, ""), text).replace(/ {2,}/gu, " ").trimStart());
    }
    setSelections([]);
    clearSelectionNotice();
  };

  const chooseAttachments = (files: FileList | null) => {
    const selected = Array.from(files ?? []);
    const allMp3 = selected.every((file) => file.name.toLowerCase().endsWith(".mp3"));
    const allPdf = selected.every((file) => file.name.toLowerCase().endsWith(".pdf"));
    const allPdfImages = selected.every((file) => /\.(?:jpe?g|png)$/iu.test(file.name));
    if (selected.length > 100) {
      setSubmitError(new Error("Choose no more than 100 files at once."));
      return;
    }
    if (selected.length > 1 && !allMp3 && !allPdf && !allPdfImages) {
      setSubmitError(new Error("Multiple attachments must be all MP3 files, all PDFs, or all JPEG/PNG images."));
      return;
    }
    setAttachments(selected.map((file) => ({ file, storedFileId: null })));
    setAttachmentStatus("");
    setSubmitError(null);
  };

  const removeAttachments = () => {
    setAttachments([]);
    setAttachmentStatus("");
    if (fileInput.current) fileInput.current.value = "";
  };
  return <><form ref={composer} className={`composer${isRecording ? " recording" : ""}${composerExpanded ? " expanded" : ""}`} onSubmit={submit}>
    {selectionNotice && <div className="composer-feedback" role="status">{selectionNotice}</div>}
    {recordingStatus && <div className="composer-feedback recording-status" role="status">{recordingStatus}</div>}
    {attachmentStatus && <div className="composer-feedback" role="status">{attachmentStatus}</div>}
    {conversationResetMessage && <div className="composer-feedback" role="status">{conversationResetMessage}</div>}
    {submitError && <ErrorState error={submitError} dismiss={() => setSubmitError(null)} />}
    {selections.length > 0 && <div className="composer-selection-summary">
      <span role="status">{selectedObjectSummary(selections)}</span>
      <button className="button button--quiet" type="button" onClick={clearObjectSelections}>Clear</button>
    </div>}
    {!isRecording && confirmingConversationReset && <section className="composer-conversation-reset-confirmation" role="alertdialog" aria-labelledby="conversation-reset-title" aria-describedby="conversation-reset-detail">
      <div><strong id="conversation-reset-title">Start a new conversation?</strong><p id="conversation-reset-detail">Time v3 Agent will stop carrying the current conversation context into your next request.</p></div>
      <div className="composer-conversation-reset-actions"><button className="button" type="button" onClick={() => void resetConversation()} disabled={resettingConversation}>{resettingConversation ? "Starting…" : "Start new conversation"}</button><button className="button button--quiet" type="button" onClick={() => setConfirmingConversationReset(false)} disabled={resettingConversation}>Cancel</button></div>
    </section>}
    {!isRecording && <div className="composer-toolbar">
      <div className="composer-run-limits">
        <div className="composer-toolbar-actions">
          <button className={`button button--quiet run-limits-button${pendingRunLimits ? " ready" : ""}`} type="button" onClick={openRunLimits}>Increase limits</button>
          <button className="button button--quiet run-limits-button" type="button" onClick={() => { setConversationResetMessage(""); setConfirmingConversationReset(true); }} disabled={resettingConversation || confirmingConversationReset}>
            {resettingConversation ? "Starting…" : "New conversation"}
          </button>
        </div>
        {pendingRunLimits && <span className="run-limits-summary" role="status">Next interaction: {runLimitsText(pendingRunLimits)}</span>}
      </div>
      <button
        className="button button--quiet composer-size-button"
        type="button"
        onClick={toggleComposerExpanded}
        aria-expanded={composerExpanded}
        aria-label={composerExpanded ? "Collapse request editor" : "Expand request editor to fill the screen"}
        title={composerExpanded ? "Collapse request editor (Escape)" : "Expand request editor"}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          {composerExpanded
            ? <path d="M9 3v6H3M15 21v-6h6M3 9l6-6M21 15l-6 6" />
            : <path d="M9 3H3v6M15 21h6v-6M3 3l6 6M21 21l-6-6" />}
        </svg>
        <span>{composerExpanded ? "Collapse" : "Expand"}</span>
      </button>
    </div>}
    {!isRecording && attachments.length > 0 && <div className="composer-attachment-summary" role="status">
      <span title={attachments.map(({ file }) => file.name).join("\n")}><strong>{attachments.length === 1 ? attachments[0].file.name : `${attachments.length} MP3 files`}</strong> · {attachmentSize(attachments.reduce((total, { file }) => total + file.size, 0))}</span>
      <button className="button button--quiet" type="button" disabled={sending} onClick={removeAttachments} aria-label="Remove attached files">Remove</button>
    </div>}
    <div className="composer-input-row">
      {isRecording && <button className="button button--quiet cancel-recording" type="button" onClick={cancelRecording} aria-label="Cancel recording" title="Cancel recording"><span aria-hidden="true">×</span><span>Cancel</span></button>}
      {!isRecording && <>
        <button
          className={`composer-attachment-button${attachments.length ? " selected" : ""}`}
          type="button"
          disabled={sending || recordingPhase !== "idle"}
          onClick={() => fileInput.current?.click()}
          aria-label={attachments.length ? "Replace attached files" : "Attach files"}
          title={attachments.length ? "Replace attached files" : "Attach files"}
        >
          <svg className="composer-attachment-icon" aria-hidden="true" viewBox="0 0 24 24">
            <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
        <input
          ref={fileInput}
          className="visually-hidden"
          type="file"
          accept={requestAttachmentAccept}
          multiple
          disabled={sending}
          onChange={(event) => chooseAttachments(event.currentTarget.files)}
        />
      </>}
      {!isRecording && <ObjectMentionInput
        value={text}
        onChange={(value) => { setText(value); clearSelectionNotice(); setRecordingStatus(""); setSubmitError(null); }}
        selections={selections}
        onSelectionsChange={setSelections}
        onSelectionChange={onSelectionChange}
        textareaRef={textArea}
      />}
      <div className="voice-recorder">
        <button
          className={`record-button ${isRecording ? "recording" : ""}`}
          type="button"
          onClick={() => void startRecording()}
          disabled={!recordingSupported || selections.length > 0 || attachments.length > 0 || !["idle", "recording"].includes(recordingPhase)}
          aria-label={isRecording ? "Microphone input level" : "Start recording"}
          title={recorderTitle}
        >
          <svg className="record-microphone" aria-hidden="true" viewBox="0 0 24 24">
            <path d="M12 15.25a4 4 0 0 0 4-4v-4a4 4 0 1 0-8 0v4a4 4 0 0 0 4 4Zm-7-4a7 7 0 0 0 6 6.92V21H8.5a1 1 0 0 0 0 2h7a1 1 0 0 0 0-2H13v-2.83a7 7 0 0 0 6-6.92 1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0Z" />
          </svg>
          <span ref={recordMeter} className="record-meter" aria-hidden="true">
            <span /><span /><span /><span /><span />
          </span>
        </button>
        {isRecording && <span className="recording-readout" aria-live="polite">
          <span className="record-label">Recording</span>
          <span className="record-timer">{formatRecordingClock(recordingElapsedMs)}</span>
        </span>}
      </div>
      <button
        className="button composer-send"
        disabled={sending || ["requesting", "saving", "cancelling"].includes(recordingPhase) || (recordingPhase === "idle" && !text.trim())}
      >{sending ? "Sending…" : recordingPhase === "saving" ? "Saving…" : "Send"}</button>
    </div>
  </form>
  {runLimitsOpen && <div className="run-limits-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setRunLimitsOpen(false); }}>
    <section className="run-limits-dialog" role="dialog" aria-modal="true" aria-labelledby="run-limits-heading">
      <form onSubmit={applyRunLimits}>
        <header className="run-limits-heading">
          <div><p className="eyebrow">Next interaction only</p><h2 id="run-limits-heading">Increase limits</h2></div>
          <button className="button button--quiet" type="button" onClick={() => setRunLimitsOpen(false)}>Close</button>
        </header>
        <p className="run-limits-intro">Override the normal limits for the next submitted interaction. These settings reset after it queues successfully.</p>
        <fieldset className="run-limit-fieldset">
          <legend>Tool calls</legend>
          <label>Maximum tool calls<input type="number" min="1" max="10000" step="1" value={toolCallLimit} disabled={toolCallsUnlimited} onChange={(event) => setToolCallLimit(Number(event.target.value))} required /></label>
          <label className="run-limit-check"><input type="checkbox" checked={toolCallsUnlimited} onChange={(event) => setToolCallsUnlimited(event.target.checked)} /><span>Unlimited tool calls</span></label>
        </fieldset>
        <fieldset className="run-limit-fieldset">
          <legend>Run time</legend>
          <label>Maximum minutes<input type="number" min="1" max="1440" step="1" value={timeLimitMinutes} disabled={timeUnlimited} onChange={(event) => setTimeLimitMinutes(Number(event.target.value))} required /></label>
          <label className="run-limit-check"><input type="checkbox" checked={timeUnlimited} onChange={(event) => setTimeUnlimited(event.target.checked)} /><span>No run deadline</span></label>
        </fieldset>
        <fieldset className="run-limit-fieldset run-limit-supervision">
          <legend>Supervision</legend>
          <label className="run-limit-check"><input type="checkbox" checked={promptForTurnBrief} onChange={(event) => setPromptForTurnBrief(event.target.checked)} /><span>Pause for plan review before execution</span></label>
        </fieldset>
        <footer className="run-limits-actions">
          <button className="button button--quiet" type="button" onClick={useDefaultRunLimits}>Use defaults</button>
          <button className="button" type="submit">Apply to next interaction</button>
        </footer>
      </form>
    </section>
  </div>}
  </>;
}

function formatRequestDuration(milliseconds: number) {
  const seconds = Number(milliseconds) / 1000;
  return Number.isFinite(seconds) ? Math.max(.1, seconds).toFixed(1) + " s" : "-";
}

function callCountLabel(count: number, noun: "LLM call" | "tool call") {
  return count.toLocaleString() + " " + noun + (count === 1 ? "" : "s");
}

function attachedObjectCountLabel(count: number) {
  return `${count.toLocaleString()} attached ${count === 1 ? "object" : "objects"}`;
}

function RequestProgressIndicator({ progress, attachedObjectCount }: {
  progress: NonNullable<RequestRecord["progress"]>;
  attachedObjectCount: number;
}) {
  const [, advanceClock] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => advanceClock((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsedMs = Math.max(0, Date.now() - Number(progress.startedAtMs || Date.now()));
  const quietMs = Math.max(0, Date.now() - Number(progress.lastActivityAtMs || progress.startedAtMs || Date.now()));
  return <div className="request-progress" role="status" aria-live="polite">
    <span className="progress-spinner" aria-hidden="true" />
    <div className="progress-copy">
      <strong>{elapsedMs >= 120_000 ? "Still working: " + progress.label : progress.label}</strong>
      <div className="progress-metrics">
        <span>{formatRequestDuration(elapsedMs)} elapsed</span>
        <span>{callCountLabel(progress.modelCalls, "LLM call")}</span>
        <span>{callCountLabel(progress.toolCalls, "tool call")}</span>
        {attachedObjectCount > 0 && <span>{attachedObjectCountLabel(attachedObjectCount)}</span>}
        {quietMs >= 60_000 && <span>{formatRequestDuration(quietMs)} since last activity</span>}
      </div>
    </div>
  </div>;
}

function RequestInteractionMetrics({ request }: { request: RequestRecord }) {
  const attachedObjectCount = Number.isSafeInteger(request.attachedObjectCount)
    ? Math.max(0, request.attachedObjectCount!)
    : 0;
  if (request.progress) return <RequestProgressIndicator
    progress={request.progress}
    attachedObjectCount={attachedObjectCount}
  />;
  const modelCalls = Number.isSafeInteger(request.usage?.modelCallCount) ? request.usage!.modelCallCount : 0;
  const toolCalls = Number.isSafeInteger(request.usage?.toolCallCount) ? request.usage!.toolCallCount : 0;
  const tokens = Number(request.usage?.tokenUsage?.totalTokens);
  return <div className="interaction-metrics" aria-label="Interaction metrics">
    <span className="interaction-metrics-label">Interaction</span>
    {Number.isFinite(request.elapsedMs) && <span>{formatRequestDuration(request.elapsedMs!)} elapsed</span>}
    <span>{callCountLabel(modelCalls, "LLM call")}</span>
    <span>{callCountLabel(toolCalls, "tool call")}</span>
    {Number.isFinite(tokens) && <span>{tokens.toLocaleString()} tokens</span>}
    {attachedObjectCount > 0 && <span>{attachedObjectCountLabel(attachedObjectCount)}</span>}
  </div>;
}

function AgentScreen({
  onShowTrace, onReuseObjectMention, refreshKey, optimisticRequests, onRequestsObserved,
}: {
  onShowTrace: (requestId: string) => void;
  onReuseObjectMention: (selection: PersistedObjectCandidate) => void;
  refreshKey: number;
  optimisticRequests: RequestRecord[];
  onRequestsObserved: (requestIds: string[]) => void;
}) {
  const { data, error, loading, reload } = useRequestFeed(25, 3000);
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const requestSearchUrl = serverQuery
    ? `/api/requests?limit=200&q=${encodeURIComponent(serverQuery)}`
    : null;
  const {
    data: searchData, error: searchError, loading: searchLoading, reload: reloadSearch,
  } = useApi<{ requests: RequestRecord[] }>(requestSearchUrl);
  const initialScrollPending = useRef(true);
  useEffect(() => { if (refreshKey > 0) void reload(); }, [refreshKey, reload]);
  useEffect(() => {
    if (!data || optimisticRequests.length === 0) return;
    const serverRequestIds = new Set(data.requests.map(({ requestId }) => requestId));
    const observed = optimisticRequests
      .filter(({ requestId }) => serverRequestIds.has(requestId))
      .map(({ requestId }) => requestId);
    if (observed.length) onRequestsObserved(observed);
  }, [data, onRequestsObserved, optimisticRequests]);
  useEffect(() => {
    if (loading || error || !data || !initialScrollPending.current) return;
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo({
        top: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
        behavior: "auto",
      });
      initialScrollPending.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [data, error, loading]);
  const decide = async (request: RequestRecord, decision: "continue" | "cancel") => {
    if (!request.turnBriefApproval?.approvalId) return;
    await api(`/api/requests/${request.requestId}/turn-brief/${decision}`, { method: "POST", body: JSON.stringify({ approvalId: request.turnBriefApproval.approvalId }) });
    await reload();
  };
  const serverRequests = serverQuery ? searchData?.requests || [] : data?.requests || [];
  const serverRequestIds = new Set(serverRequests.map(({ requestId }) => requestId));
  const requests = [
    ...optimisticRequests.filter(({ requestId }) => !serverRequestIds.has(requestId)),
    ...serverRequests,
  ];
  const visibleRequests = requests.filter((request) => matchesSearch(request, filterQuery));
  const searchRequests = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) {
      if (nextQuery) void reloadSearch();
      else void reload();
    } else setServerQuery(nextQuery);
  };
  return <>
    <PageHeading eyebrow="Your operating desk" title="Agent" detail="Ask in ordinary language. Time v3 Agent orients, shows its brief, then acts with visible tools." />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchRequests} searching={loading || searchLoading} count={visibleRequests.length} noun="exchange" />
    <section className="conversation">
      {(loading || searchLoading) && <Loading label="Loading requests" />}{(serverQuery ? searchError : error) ? <ErrorState error={(serverQuery ? searchError : error)!} retry={serverQuery ? reloadSearch : reload} /> : null}
      {visibleRequests.length ? [...visibleRequests].reverse().map((request) => <article className="request-card" key={request.requestId}>
        <div className="request-question"><span>You</span><p><ObjectMentionText value={request.request} selections={request.selectedObjectCandidates || []} onSelect={onReuseObjectMention} /></p></div>
        {request.turnBriefApproval?.approvalId && <div className="turn-brief">
          <p className="eyebrow">Turn brief</p><strong>{request.turnBriefApproval.objective || request.turnBriefApproval.summary}</strong><p>{request.turnBriefApproval.summary}</p>
          <div><button className="button" onClick={() => void decide(request, "continue")}>Continue</button><button className="button button--quiet" onClick={() => void decide(request, "cancel")}>Cancel</button></div>
        </div>}
        {request.response && <div className="request-response"><span>Time v3 Agent</span><Markdown className="request-response-markdown" source={request.response} copyableFragments />{request.smsDraft && <div className="sms-draft-actions"><button className="button button--quiet" onClick={() => void navigator.clipboard.writeText(request.smsDraft!.body)}>Copy SMS</button><a className="button" href={`sms:${encodeURIComponent(request.smsDraft.address)}?body=${encodeURIComponent(request.smsDraft.body)}`}>Open SMS app</a><small>Prepared for {request.smsDraft.contact_name}; not sent.</small></div>}</div>}
        {request.error && <p className="inline-error">{request.error}</p>}
        <RequestInteractionMetrics request={request} />
        <footer><span className={`status-dot status-${request.status}`} />{request.status.replaceAll("_", " ")}<CopyRequestIdButton requestId={request.requestId} label={request.requestId.slice(0, 8)} className="trace-button request-id-button" /><button className="trace-button" type="button" onClick={() => onShowTrace(request.requestId)}>Show trace</button>{["complete", "error"].includes(request.status) && <ObjectSelectionControls identity={exchangeIdentity(request)} subject={`exchange ${request.requestId.slice(0, 8)}`} />}</footer>
      </article>) : !loading && <Empty>{filterQuery.trim() ? "No exchanges match the filter." : "No requests yet. Start with what is on your mind."}</Empty>}
    </section>
  </>;
}

function MilestoneStrip({ events, onEdit }: { events: CalendarEvent[]; onEdit: (event: CalendarEvent) => void }) {
  if (!events.length) return null;
  return <div className="milestone-list calendar-heading-milestones" aria-label="Calendar milestones">{events.map((event) => <article className="milestone-card" key={`${event.id}-${event.effectiveAnchorUtc}`}>
      <div><h3>{event.title}</h3><MilestoneTimer event={event} /></div>
      <button className="button button--quiet" type="button" onClick={() => onEdit(event)}>Edit</button>
    </article>)}</div>;
}

function CalendarScreen({ generationNotice, dismissGenerationNotice }: {
  generationNotice?: string | null;
  dismissGenerationNotice?: () => void;
}) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = localToday(timeZone);
  const [selectedDate, setSelectedDate] = useState(date);
  const [displayDate, setDisplayDate] = useState(date);
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [includeArchivedSearch, setIncludeArchivedSearch] = useState(false);
  const displayYear = displayDate.slice(0, 4);
  const displayMonth = displayDate.slice(5, 7);
  const calendarYearOptions = useMemo(() => {
    const currentYear = Number(date.slice(0, 4));
    return Array.from({ length: 201 }, (_, index) => currentYear - 100 + index);
  }, [date]);
  const requestParameters = new URLSearchParams({ date: selectedDate, rangeDate: displayDate, timeZone, paperSize: "letter" });
  const { data, error, loading, reload } = useApi<DailyPaperModel>(`/api/daily-paper?${requestParameters}`);
  const { data: milestoneData, error: milestoneError, reload: reloadMilestones } = useApi<{ events: CalendarEvent[] }>("/api/calendar-milestones");
  const calendarSearchUrl = serverQuery
    ? `/api/calendar-events/search?q=${encodeURIComponent(serverQuery)}&limit=200&includeArchived=${includeArchivedSearch}`
    : null;
  const {
    data: calendarSearchData, error: calendarSearchError, loading: calendarSearchLoading, reload: reloadCalendarSearch,
  } = useApi<{ events: DailyPaperModel["todayEvents"] }>(calendarSearchUrl);
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<unknown>(null);
  const [addingEvent, setAddingEvent] = useState(false);
  const [editingMilestone, setEditingMilestone] = useState<CalendarEvent | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => void reloadMilestones(), 60_000);
    return () => window.clearInterval(timer);
  }, [reloadMilestones]);
  const selectedDay = data?.calendarDays.find((day) => day.localDate === selectedDate);
  const selectedEvents = useMemo(
    () => [...(selectedDay?.events || data?.todayEvents || [])].sort((left, right) => left.startsAtUtc.localeCompare(right.startsAtUtc)),
    [data?.todayEvents, selectedDay],
  );
  const previewModel = useMemo<DailyPaperModel | null>(() => {
    if (!data) return null;
    const weekStartDate = mondayOnOrBeforeForPreview(selectedDate);
    const weekEndDate = shiftLocalDate(weekStartDate, 6);
    const printEndDate = shiftLocalDate(weekStartDate, 13);
    const printCalendarDays = data.calendarDays.filter((day) => (
      day.localDate >= weekStartDate && day.localDate <= printEndDate
    ));
    return {
      ...data,
      date: selectedDate,
      weekStartDate,
      weekEndDate,
      printCalendarDays: printCalendarDays.length === 14 ? printCalendarDays : data.printCalendarDays,
      calendarDays: data.calendarDays.map((day) => ({
        ...day,
        isToday: day.localDate === selectedDate,
      })),
      todayEvents: selectedEvents,
      weather: data.date === selectedDate ? data.weather : null,
    };
  }, [data, selectedDate, selectedEvents]);
  const visibleCalendarSearchEvents = (calendarSearchData?.events || [])
    .filter((event) => matchesSearch(event, filterQuery));
  const matchingEventCount = serverQuery ? visibleCalendarSearchEvents.length : (data?.calendarDays || [])
    .flatMap((day) => day.events)
    .filter((event) => matchesSearch(event, filterQuery)).length;
  const searchCalendar = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) {
      if (nextQuery) void reloadCalendarSearch();
      else void reload();
    } else setServerQuery(nextQuery);
  };
  const generate = async () => {
    setGenerationError(null);
    setGenerating(true);
    try {
      const result = await api<{ file: StoredFileBinding }>("/api/daily-paper/pdf", { method: "POST", body: JSON.stringify({ date: selectedDate, timeZone, paperSize: "letter" }) });
      await downloadAuthenticated(result.file.downloadUrl, result.file.originalFilename || `cf-weekly-planner-${mondayOnOrBeforeForPreview(selectedDate)}.pdf`);
    } catch (caught) { setGenerationError(caught); }
    finally { setGenerating(false); }
  };
  return <>
    <header className="page-heading calendar-page-heading">
      <div className="page-heading-copy"><h1>Calendar</h1></div>
      <MilestoneStrip events={milestoneData?.events || []} onEdit={setEditingMilestone} />
      <div className="heading-actions"><button className="button" type="button" onClick={() => setAddingEvent(true)}>Add calendar event</button><button className="button button--quiet" onClick={() => void generate()} disabled={generating || !data}>{generating ? "Making PDF…" : "Download weekly PDF"}</button></div>
    </header>
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchCalendar} searching={loading || calendarSearchLoading} count={matchingEventCount} noun="event" controls={<>
      <SectionSelectFilter label="Year" value={displayYear} onChange={(year) => setDisplayDate(calendarMonthAnchor(year, displayMonth))} disabled={loading}>
        {calendarYearOptions.map((year) => <option value={year} key={year}>{year}</option>)}
      </SectionSelectFilter>
      <SectionSelectFilter label="Month" value={displayMonth} onChange={(month) => setDisplayDate(calendarMonthAnchor(displayYear, month))} disabled={loading}>
        {calendarMonthOptions.map((month) => <option value={month.value} key={month.value}>{month.label}</option>)}
      </SectionSelectFilter>
      <label className="todo-completed-filter"><input type="checkbox" checked={includeArchivedSearch} onChange={(event) => setIncludeArchivedSearch(event.target.checked)} />Include archived search results</label>
    </>} />
    {generationNotice && <div className="calendar-generation-notice surface" role="status"><span>{generationNotice}</span>{dismissGenerationNotice && <button className="button button--quiet" onClick={dismissGenerationNotice}>Dismiss</button>}</div>}
    {generationError && <ErrorState
      error={generationError}
      retry={() => void generate()}
      dismiss={() => setGenerationError(null)}
    />}
    {loading && <Loading label="Composing your day" />}{error && <ErrorState error={error} retry={reload} />}
    {calendarSearchError && <ErrorState error={calendarSearchError} retry={reloadCalendarSearch} />}
    {milestoneError && <ErrorState error={milestoneError} retry={reloadMilestones} />}
    {serverQuery && !calendarSearchLoading && !calendarSearchError && <section className="surface calendar-search-results">
      <div className="section-title"><div><p className="eyebrow">Server search</p><h2>Matching calendar events</h2></div><span>{visibleCalendarSearchEvents.length} {visibleCalendarSearchEvents.length === 1 ? "event" : "events"}</span></div>
      {visibleCalendarSearchEvents.length
        ? <DayTimeline events={visibleCalendarSearchEvents} timeZone={timeZone} defaultExpanded onChanged={reloadCalendarSearch} />
        : <Empty>No calendar events match the search.</Empty>}
    </section>}
    {data && <div className="calendar-screen">
      <section className="surface calendar-overview">
        <div className="section-title"><div><p className="eyebrow">Two weeks</p><h2>{data.rangeHeading}</h2></div><div className="calendar-overview-actions"><button className="button button--quiet" type="button" onClick={() => { setSelectedDate(date); setDisplayDate(date); }}>Today</button><button className="button button--quiet" type="button" onClick={() => window.print()}>Print browser view</button></div></div>
        <button className="calendar-range-arrow" type="button" aria-label="Previous week" aria-controls="calendar-grid" title="Previous week" onClick={() => setDisplayDate((current) => shiftLocalDate(current, -7))}>▲</button>
        <CalendarGrid id="calendar-grid" days={data.calendarDays} selectedDate={selectedDate} onSelect={setSelectedDate} searchQuery={filterQuery} timeZone={data.timeZone} />
        <button className="calendar-range-arrow" type="button" aria-label="Next week" aria-controls="calendar-grid" title="Next week" onClick={() => setDisplayDate((current) => shiftLocalDate(current, 7))}>▼</button>
      </section>
      <section className="surface calendar-day-plan"><p className="eyebrow">{formatLocalDate(selectedDate)}</p><h2>Selected day’s plan</h2><p className="calendar-day-plan-intro">Events are expanded by default so notes and contacts are visible.</p><DayTimeline events={selectedEvents} timeZone={data.timeZone} defaultExpanded onChanged={reload} /></section>
      <details className="paper-preview surface">
        <summary>Preview and edit the printed week</summary>
        <p className="paper-preview-hint">The preview is an editable print copy. Changes here are temporary; use Print browser view to print them.</p>
        {previewModel ? <DailyPaper model={previewModel} preview /> : <Loading label="Refreshing preview" />}
      </details>
    </div>}
    {addingEvent && <CalendarEventEditor initialDate={selectedDate} onClose={() => setAddingEvent(false)} onChanged={reload} />}
    {editingMilestone && <CalendarEventEditor eventId={Number(editingMilestone.seriesId ?? editingMilestone.id)} recurring={Boolean(editingMilestone.seriesId || editingMilestone.recurrenceRule)} onClose={() => setEditingMilestone(null)} onChanged={async () => { await Promise.all([reload(), reloadMilestones()]); }} />}
  </>;
}

function TodoScreen() {
  const [showCompleted, setShowCompleted] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState("all");
  const [selectedContactId, setSelectedContactId] = useState("all");
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const scope = showCompleted ? "all" : "active";
  const todoParameters = new URLSearchParams({ scope, limit: serverQuery ? "10000" : "1000" });
  if (serverQuery) todoParameters.set("q", serverQuery);
  const { data, error, loading, reload } = useApi<{ todos: Entity[] }>(`/api/todos?${todoParameters}`);
  const { data: groupData, error: groupError, loading: groupsLoading, reload: reloadGroups } = useApi<{ groups: Entity[] }>("/api/todo-groups");
  const { data: contactData } = useApi<{ contacts: Entity[] }>("/api/contacts?scope=all&limit=10000");
  const [addingTodo, setAddingTodo] = useState(false);
  const [addingGroup, setAddingGroup] = useState(false);
  const [editingGroup, setEditingGroup] = useState<EditableGroup | null>(null);
  const [reorderingTodoId, setReorderingTodoId] = useState<number | null>(null);
  const [reorderError, setReorderError] = useState("");
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<unknown>(null);
  const statusTodos = (data?.todos || []).filter((todo) =>
    (todo.status === "todo" || todo.status === "ai_suggested" || (showCompleted && todo.status === "complete"))
    && (selectedContactId === "all" || String(todo.relatedContactId ?? "none") === selectedContactId),
  );
  const todoGroupCounts = new Map<string, number>();
  for (const todo of statusTodos) {
    const groupId = String(readKey(todo, "groupId") ?? "");
    todoGroupCounts.set(groupId, (todoGroupCounts.get(groupId) || 0) + 1);
  }
  const todoGroupOptions = (groupData?.groups || []).map((group) => ({
    value: String(group.id),
    label: textKey(group, "name") || "Untitled group",
    count: todoGroupCounts.get(String(group.id)) || 0,
  }));
  const groupTodos = selectedGroupId === "all"
    ? statusTodos
    : statusTodos.filter((todo) => String(readKey(todo, "groupId")) === selectedGroupId);
  const filteredTodos = groupTodos.filter((todo) => matchesSearch(todo, filterQuery));
  const todos = [...filteredTodos].sort(compareTodoDisplayOrder);
  const setDailyPaperPinned = async (groupId: number, dailyPaperPinned: boolean) => {
    await api(`/api/todo-groups/${groupId}/daily-paper-pin`, {
      method: "POST",
      body: JSON.stringify({ dailyPaperPinned }),
    });
    await reloadGroups();
  };
  const reorderGroups = async (groupId: number, movement: TodoPriorityMovement) => {
    const ids = (groupData?.groups || []).map((group) => Number(group.id));
    const currentIndex = ids.indexOf(groupId);
    const targetIndex = movement === "top" ? 0 : movement === "bottom" ? ids.length - 1 : currentIndex + (movement === "up" ? -1 : 1);
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= ids.length || targetIndex === currentIndex) return;
    ids.splice(currentIndex, 1); ids.splice(targetIndex, 0, groupId);
    setReorderError("");
    try {
      await api("/api/todo-groups/reorder", { method: "POST", body: JSON.stringify({ orderedGroupIds: ids }) });
      await reloadGroups();
    } catch (caught) {
      setReorderError(caught instanceof Error ? caught.message : "Could not reorder the to-do groups.");
    }
  };
  const setGroupSequence = async (groupId: number, usesSequence: boolean) => {
    setReorderError("");
    try {
      await api(`/api/todo-groups/${groupId}/sequence`, { method: "POST", body: JSON.stringify({ usesSequence }) });
      await Promise.all([reload(), reloadGroups()]);
    } catch (caught) {
      setReorderError(caught instanceof Error ? caught.message : "Could not change the to-do sequence setting.");
      throw caught;
    }
  };
  const moveTodo = async (groupId: number, orderedTodoIds: number[], todoId: number, movement: TodoPriorityMovement) => {
    const currentIndex = orderedTodoIds.indexOf(todoId);
    const targetIndex = movement === "top"
      ? 0
      : movement === "bottom"
        ? orderedTodoIds.length - 1
        : currentIndex + (movement === "up" ? -1 : 1);
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= orderedTodoIds.length || targetIndex === currentIndex) return;
    const nextTodoIds = [...orderedTodoIds];
    nextTodoIds.splice(currentIndex, 1);
    nextTodoIds.splice(targetIndex, 0, todoId);
    setReorderError("");
    setReorderingTodoId(todoId);
    try {
      await api(`/api/todo-groups/${groupId}/reorder`, {
        method: "POST",
        body: JSON.stringify({ orderedTodoIds: nextTodoIds }),
      });
      await reload();
    } catch (caught) {
      setReorderError(caught instanceof Error ? caught.message : "Could not change the to-do priority.");
    } finally {
      setReorderingTodoId(null);
    }
  };
  const groups = useMemo(() => {
    const grouped = new Map<string, {
      id: string; groupId: number | null; name: string; dailyPaperPinned: boolean; usesSequence: boolean; todos: Entity[];
    }>();
    for (const group of groupData?.groups || []) {
      const groupId = Number(group.id);
      if (selectedGroupId !== "all" && String(groupId) !== selectedGroupId) continue;
      if (filterQuery.trim() && !matchesSearch(group, filterQuery)) continue;
      grouped.set(`id:${groupId}`, {
        id: `id:${groupId}`,
        groupId,
        name: textKey(group, "name") || "Untitled group",
        dailyPaperPinned: Boolean(group.dailyPaperPinned),
        usesSequence: Boolean(group.usesSequence),
        todos: [],
      });
    }
    for (const todo of todos) {
      const name = textKey(todo, "groupName") || "Inbox";
      const groupId = readKey(todo, "groupId");
      const id = groupId == null ? `name:${name}` : `id:${String(groupId)}`;
      const group = grouped.get(id) || {
        id,
        groupId: groupId == null ? null : Number(groupId),
        name,
        dailyPaperPinned: false,
        usesSequence: false,
        todos: [],
      };
      group.todos.push(todo);
      grouped.set(id, group);
    }
    return [...grouped.values()];
  }, [filterQuery, groupData?.groups, selectedGroupId, todos]);
  const generatePdf = async () => {
    setPdfError(null);
    setGeneratingPdf(true);
    const selectedGroupName = selectedGroupId === "all"
      ? "All groups"
      : textKey((groupData?.groups || []).find((group) => String(group.id) === selectedGroupId) || {}, "name") || "Selected group";
    try {
      const result = await api<{ file: StoredFileBinding }>("/api/todos/pdf", {
        method: "POST",
        body: JSON.stringify({
          filters: {
            group: selectedGroupName,
            completion: showCompleted ? "Open and completed" : "Open",
            search: filterQuery.trim() || null,
          },
          groups: groups.map((group) => ({
            name: group.name,
            todos: group.todos.map((todo) => ({
              id: Number(todo.id),
              text: textKey(todo, "text", "title") || "Task",
              status: textKey(todo, "status"),
              sequence: readKey(todo, "sequence"),
              billableAmountMinor: readKey(todo, "billableAmountMinor"),
              billableCurrency: readKey(todo, "billableCurrency"),
            })),
          })),
        }),
      });
      await downloadAuthenticated(result.file.downloadUrl, result.file.originalFilename || "todo-checklist.pdf");
    } catch (caught) {
      setPdfError(caught);
    } finally {
      setGeneratingPdf(false);
    }
  };
  const searchTodos = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) void reload();
    else setServerQuery(nextQuery);
  };
  return <><PageHeading eyebrow="Unscheduled work" title="To do" detail={`${todos.length} ${showCompleted ? "open and completed" : "open"} ${todos.length === 1 ? "item" : "items"} across ${groups.length} ${groups.length === 1 ? "list" : "lists"}.`} groupFilter={<GroupButtonFilter value={selectedGroupId} onChange={setSelectedGroupId} options={todoGroupOptions} totalCount={statusTodos.length} disabled={groupsLoading} />} actions={<><button className="button button--quiet" type="button" onClick={() => setAddingGroup(true)}>Add group</button><button className="button" type="button" onClick={() => setAddingTodo(true)}>Add to-do</button><button className="button button--quiet" type="button" onClick={() => void generatePdf()} disabled={generatingPdf || loading || groupsLoading || Boolean(error || groupError)}>{generatingPdf ? "Making PDF…" : "Print PDF"}</button></>} />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchTodos} searching={loading} count={todos.length} noun="to-do" controls={<><SectionSelectFilter label="Contact" value={selectedContactId} onChange={setSelectedContactId}><option value="all">All contacts</option><option value="none">No related contact</option>{(contactData?.contacts || []).map((contact) => <option value={String(contact.id)} key={String(contact.id)}>{String(contact.displayName)}</option>)}</SectionSelectFilter><label className="todo-completed-filter"><input type="checkbox" checked={showCompleted} onChange={(event) => setShowCompleted(event.target.checked)} />Show completed</label></>} />
    {loading && <Loading />}{error && <ErrorState error={error} retry={reload} />}{groupError && <ErrorState error={groupError} retry={reloadGroups} />}{pdfError && <ErrorState error={pdfError} retry={() => void generatePdf()} dismiss={() => setPdfError(null)} />}{reorderError && <p className="inline-error" role="alert">{reorderError}</p>}{!loading && !error && !groups.length && <Empty>{filterQuery.trim() ? "No to-do groups or items match the filter." : showCompleted ? "No to-do groups yet." : "No to-do groups yet."}</Empty>}<div className="group-list">{groups.map((group) => {
      const orderedTodoIds = group.todos.map((todo) => Number(todo.id));
      return <section className="todo-group" key={group.id} aria-label={`${group.name} to-do group`}>
        {group.groupId != null ? <TodoGroupCard
          object={{ id: group.groupId, type: "todos.todo_group", label: "To-do group", display: group.name, attributes: [{ label: "Items", value: String(group.todos.length) }], badges: [group.dailyPaperPinned ? "Pinned to paper" : "Active"] }}
          controls={<ObjectSelectionControls identity={todoGroupIdentity({ id: group.groupId, name: group.name })} subject={`to-do group ${group.name}`} />}
          details={<div className="todo-group-management"><TodoPriorityControls todoId={group.groupId} todoText={`${group.name} group`} todoIndex={(groupData?.groups || []).findIndex((candidate) => Number(candidate.id) === group.groupId)} todoCount={(groupData?.groups || []).length} busy={false} onMove={(_, movement) => void reorderGroups(group.groupId!, movement)} /><button className="button button--quiet group-edit-button" type="button" aria-label={`Edit ${group.name} group`} onClick={() => setEditingGroup({ id: group.groupId!, name: group.name, resource: "todo-groups", nameEditable: group.name.toLowerCase() !== "inbox", usesSequence: group.usesSequence })}>Edit</button><button className={`button button--quiet todo-group-pin${group.dailyPaperPinned ? " is-pinned" : ""}`} type="button" aria-pressed={group.dailyPaperPinned} onClick={() => void setDailyPaperPinned(group.groupId!, !group.dailyPaperPinned)}><PaperPinIcon />{group.dailyPaperPinned ? "Pinned to paper" : "Pin to paper"}</button></div>}
        /> : <header className="todo-group-heading"><h2>{group.name}</h2></header>}
        <div className="todo-group-items">{group.todos.map((todo, todoIndex) => <TodoItem
          todo={todo}
          groups={groupData?.groups || []}
          onChanged={reload}
          cardControls={group.groupId != null ? <TodoPriorityControls
            todoId={Number(todo.id)}
            todoText={textKey(todo, "text", "title") || "Task"}
            todoIndex={todoIndex}
            todoCount={group.todos.length}
            busy={reorderingTodoId != null}
            onMove={(todoId, movement) => void moveTodo(group.groupId!, orderedTodoIds, todoId, movement)}
          /> : undefined}
          key={String(todo.id)}
        />)}</div>
      </section>;
    })}</div>
    {addingTodo && <TodoEditor
      suppliedGroups={groupData?.groups}
      initialGroupId={selectedGroupId === "all" ? undefined : Number(selectedGroupId)}
      onClose={() => setAddingTodo(false)}
      onChanged={reload}
    />}
    {addingGroup && <NewGroupEditor resource="todo-groups" label="To-do" onClose={() => setAddingGroup(false)} onChanged={reloadGroups} />}
    {editingGroup && <GroupEditor
      group={editingGroup}
      onClose={() => setEditingGroup(null)}
      onChanged={async () => { await Promise.all([reload(), reloadGroups()]); }}
      sequenceAction={{ execute: (usesSequence) => setGroupSequence(editingGroup.id, usesSequence) }}
      deleteAction={editingGroup.nameEditable === false ? undefined : {
        label: "Delete group",
        description: "Delete is available after every active task has been moved, completed, ignored, or archived. Terminal tasks retain the historical group name.",
        confirmation: `Delete the ${editingGroup.name} group? Terminal tasks will retain this historical group.`,
        execute: async () => {
          await api(`/api/todo-groups/${editingGroup.id}/archive`, { method: "POST" });
          if (selectedGroupId === String(editingGroup.id)) setSelectedGroupId("all");
        },
      }}
    />}
  </>;
}

function ContactDuplicateGroup({ group, contacts, busy, onMerge }: { group: Entity; contacts: Entity[]; busy: boolean; onMerge: (keepId: number, mergeIds: number[]) => void }) {
  const candidates = ((group.contactIds as number[] | undefined) || []).map((id) => contacts.find((contact) => Number(contact.id) === Number(id))).filter((contact): contact is Entity => Boolean(contact));
  const defaultKeeper = [...candidates].sort((left, right) => (
    (((right.methods as Entity[] | undefined) || []).length + ((right.tags as string[] | undefined) || []).length)
    - (((left.methods as Entity[] | undefined) || []).length + ((left.tags as string[] | undefined) || []).length)
  ))[0];
  const [keepId, setKeepId] = useState(() => Number(defaultKeeper?.id || 0));
  const [confirming, setConfirming] = useState(false);
  if (candidates.length < 2) return null;
  const keeper = candidates.find((contact) => Number(contact.id) === keepId);
  const mergeIds = candidates.filter((contact) => Number(contact.id) !== keepId).map((contact) => Number(contact.id));
  return <article className="duplicate-group"><p><strong>{candidates.length} possible matches</strong> · {((group.evidence as string[] | undefined) || []).join(" · ")}</p><label>Keep<select value={keepId} onChange={(event) => { setKeepId(Number(event.target.value)); setConfirming(false); }}>{candidates.map((contact) => <option value={Number(contact.id)} key={String(contact.id)}>{String(contact.displayName)}</option>)}</select></label>{confirming ? <section className="group-delete-confirmation" role="alertdialog" aria-label="Confirm contact merge"><p>Merge the other {mergeIds.length} {mergeIds.length === 1 ? "contact" : "contacts"} into {String(keeper?.displayName || "the selected contact")}? Source records remain as inactive history.</p><div><button className="button button--quiet" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button><button className="button button--danger" disabled={busy} onClick={() => onMerge(keepId, mergeIds)}>Merge contacts</button></div></section> : <button className="button button--quiet" disabled={busy} onClick={() => setConfirming(true)}>Merge into selected contact</button>}</article>;
}

function ContactsScreen() {
  const objectSelection = useObjectSelection();
  const [addingContact, setAddingContact] = useState(false);
  const [editingContactId, setEditingContactId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [selectedKind, setSelectedKind] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("active");
  const [selectedTag, setSelectedTag] = useState("all");
  const [bulkTag, setBulkTag] = useState("");
  const [confirmingContactDelete, setConfirmingContactDelete] = useState(false);
  const [renamingTag, setRenamingTag] = useState(false);
  const [renameCurrentTag, setRenameCurrentTag] = useState("");
  const [renameNextTag, setRenameNextTag] = useState("");
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [contactAction, setContactAction] = useState("");
  const [contactStatus, setContactStatus] = useState("");
  const [managedPersonId, setManagedPersonId] = useState(() => {
    const requested = new URLSearchParams(location.search).get("managedPersonId") || "";
    return /^\d+$/u.test(requested) ? requested : "";
  });
  const [copyContactId, setCopyContactId] = useState("");
  const { data: provisionedData } = useApi<{ people: Array<{ person: {
    personId: number; displayName: string; handle: string | null; contactPolicy: string;
  } }> }>("/api/account/provisioned");
  const contactParameters = new URLSearchParams({ scope: "all", limit: "10000" });
  if (serverQuery) contactParameters.set("q", serverQuery);
  if (managedPersonId) contactParameters.set("managedPersonId", managedPersonId);
  const { data, error, loading, reload } = useApi<{ contacts: Entity[] }>(`/api/contacts?${contactParameters}`);
  const duplicateParameters = new URLSearchParams({ limit: "200" });
  if (managedPersonId) duplicateParameters.set("managedPersonId", managedPersonId);
  const { data: duplicateData, reload: reloadDuplicates } = useApi<{ groups: Entity[]; groupCount?: number }>(`/api/contacts/duplicates?${duplicateParameters}`);
  const { data: ownContactData } = useApi<{ contacts: Entity[] }>(managedPersonId ? "/api/contacts?scope=active&limit=10000" : null);
  const contacts = data?.contacts || [];
  const selectedObjectKeys = new Set((objectSelection?.selections || []).map(objectSelectionKey));
  const selectedContactIds = new Set(contacts
    .filter((contact) => selectedObjectKeys.has(objectSelectionKey(contactIdentity(contact))))
    .map((contact) => Number(contact.id)));
  const contactTags = useMemo(() => [...new Set(contacts.flatMap((contact) => (contact.tags as string[] | undefined) || []))].sort((left, right) => left.localeCompare(right)), [contacts]);
  const visibleContacts = contacts.filter((contact) =>
    (selectedKind === "all" || textKey(contact, "kind") === selectedKind)
    && (selectedStatus === "all" || textKey(contact, "status") === selectedStatus)
    && (selectedTag === "all" || ((contact.tags as string[] | undefined) || []).includes(selectedTag))
    && matchesSearch(contact, query),
  );
  const contactGroups = useMemo(() => {
    const labels: Record<string, string> = { person: "People", organization: "Organizations", service: "Services" };
    const grouped = new Map(Object.entries(labels).map(([id, name]) => [id, { id, name, contacts: [] as Entity[] }]));
    for (const contact of visibleContacts) {
      const id = textKey(contact, "kind") || "other";
      const group = grouped.get(id) || { id, name: `${id.replaceAll("_", " ")} contacts`, contacts: [] };
      group.contacts.push(contact);
      grouped.set(id, group);
    }
    return [...grouped.values()].filter((group) => group.contacts.length);
  }, [visibleContacts]);
  const contactsFiltered = query.trim() || selectedKind !== "all" || selectedStatus !== "active" || selectedTag !== "all";
  const searchContacts = () => {
    const nextQuery = query.trim();
    if (nextQuery === serverQuery) void reload();
    else setServerQuery(nextQuery);
  };
  const selectedContacts = contacts.filter((contact) => selectedContactIds.has(Number(contact.id)));
  const bulkContacts = async (action: "add_tag" | "delete") => {
    if (!selectedContacts.length || (action === "add_tag" && !bulkTag.trim())) return;
    setContactAction(action); setContactStatus("");
    try {
      await api("/api/contacts/bulk", { method: "POST", body: JSON.stringify({ action, ...(managedPersonId ? { managedPersonId: Number(managedPersonId) } : {}), ...(action === "add_tag" ? { tag: bulkTag } : {}), contacts: selectedContacts.map((contact) => ({ id: Number(contact.id), expectedVersion: contact.version })) }) });
      objectSelection?.changeSelections(selectedContacts.map(contactIdentity), false); setBulkTag(""); setConfirmingContactDelete(false); setContactStatus(action === "delete" ? "Selected contacts deleted." : "Tag added to selected contacts.");
      await Promise.all([reload(), reloadDuplicates()]);
    } catch (caught) { setContactStatus(caught instanceof Error ? caught.message : String(caught)); }
    finally { setContactAction(""); }
  };
  const renameTag = async () => {
    const currentTag = renameCurrentTag.trim();
    if (!currentTag) return;
    const newTag = renameNextTag.trim();
    if (!newTag || newTag === currentTag) return;
    setContactAction("rename");
    try { await api("/api/contacts/tags/rename", { method: "POST", body: JSON.stringify({ currentTag, newTag, ...(managedPersonId ? { managedPersonId: Number(managedPersonId) } : {}) }) }); setContactStatus(`Renamed ${currentTag} to ${newTag}.`); setRenamingTag(false); await reload(); }
    catch (caught) { setContactStatus(caught instanceof Error ? caught.message : String(caught)); }
    finally { setContactAction(""); }
  };
  const mergeDuplicates = async (keepContactId: number, mergeContactIds: number[]) => {
    const candidates = contacts.filter((contact) => keepContactId === Number(contact.id) || mergeContactIds.includes(Number(contact.id)));
    setContactAction("merge"); setContactStatus("");
    try {
      await api("/api/contacts/merge", { method: "POST", body: JSON.stringify({ keepContactId, mergeContactIds, ...(managedPersonId ? { managedPersonId: Number(managedPersonId) } : {}), versions: Object.fromEntries(candidates.map((contact) => [String(contact.id), contact.version])) }) });
      setContactStatus("Duplicate contacts merged."); await Promise.all([reload(), reloadDuplicates()]);
    } catch (caught) { setContactStatus(caught instanceof Error ? caught.message : String(caught)); }
    finally { setContactAction(""); }
  };
  const copyableContacts = (ownContactData?.contacts || []).filter((contact) => ((contact.methods as Entity[] | undefined) || []).some((method) => method.kind === "timev3_person" && method.canReceive !== false));
  const copyTimeV3Contact = async () => {
    if (!managedPersonId || !copyContactId) return;
    setContactAction("copy"); setContactStatus("");
    try {
      await api("/api/contacts/copy-timev3", { method: "POST", body: JSON.stringify({
        managedPersonId: Number(managedPersonId), sourceContactId: Number(copyContactId),
      }) });
      setCopyContactId(""); setContactStatus("Time v3 contact copied into the managed account."); await reload();
    } catch (caught) { setContactStatus(caught instanceof Error ? caught.message : String(caught)); }
    finally { setContactAction(""); }
  };
  const managedPeople = (provisionedData?.people || []).filter(({ person }) => person.contactPolicy === "manager_managed");
  return <><PageHeading title="Contacts" actions={<div className="section-heading-actions">
    <button className="button button--quiet" type="button" disabled={!contactTags.length || Boolean(contactAction)} onClick={() => { const current = selectedTag === "all" ? contactTags[0] : selectedTag; setRenameCurrentTag(current || ""); setRenameNextTag(current || ""); setRenamingTag(true); }}>Rename tag</button>
    <button className="button button--quiet" type="button" disabled={!duplicateData?.groups?.length} onClick={() => setShowDuplicates((current) => !current)}>Review duplicates · {duplicateData?.groups?.length || 0}</button>
    <button className="button" type="button" onClick={() => setAddingContact(true)}>Add contact</button>
  </div>} />
    {managedPeople.length > 0 && <section className="surface"><label>Contact list<select value={managedPersonId} onChange={(event) => { setManagedPersonId(event.target.value); setEditingContactId(null); setAddingContact(false); }}><option value="">My contacts</option>{managedPeople.map(({ person }) => <option key={person.personId} value={person.personId}>Manage {person.displayName}{person.handle ? ` (${person.handle})` : ""}</option>)}</select></label>
      {managedPersonId && <div className="integration-add-form"><label>Copy one of my Time v3 contacts<select value={copyContactId} onChange={(event) => setCopyContactId(event.target.value)}><option value="">Choose contact</option>{copyableContacts.map((contact) => <option key={String(contact.id)} value={String(contact.id)}>{String(contact.displayName)}</option>)}</select></label><button className="button button--quiet" type="button" disabled={!copyContactId || Boolean(contactAction)} onClick={() => void copyTimeV3Contact()}>Copy contact</button></div>}
    </section>}
    {loading && <Loading />}{error && <ErrorState error={error} retry={reload} />}
    {!loading && !error && <>
      <SectionFilter query={query} onChange={setQuery} onSearch={searchContacts} searching={loading} count={visibleContacts.length} noun="contact" controls={<>
        <label className="todo-completed-filter"><input type="checkbox" aria-label="Select all visible contacts" checked={visibleContacts.length > 0 && visibleContacts.every((contact) => selectedContactIds.has(Number(contact.id)))} onChange={(event) => objectSelection?.changeSelections(visibleContacts.map(contactIdentity), event.target.checked)} />Select visible</label>
        <SectionSelectFilter label="Group" value={selectedKind} onChange={setSelectedKind}>
          <option value="all">All groups</option><option value="person">People</option><option value="organization">Organizations</option><option value="service">Services</option>
        </SectionSelectFilter>
        <SectionSelectFilter label="Status" value={selectedStatus} onChange={setSelectedStatus}>
          <option value="active">Active</option><option value="all">All records</option><option value="inactive">Inactive</option><option value="blocked">Blocked</option><option value="deceased">Deceased</option>
        </SectionSelectFilter>
        <SectionSelectFilter label="Tag" value={selectedTag} onChange={setSelectedTag} disabled={!contactTags.length}>
          <option value="all">All tags</option>{contactTags.map((tag) => <option value={tag} key={tag}>{tag}</option>)}
        </SectionSelectFilter>
      </>} />
      {selectedContacts.length > 0 && <section className="surface contact-bulk-actions"><strong>{selectedContacts.length} selected</strong><input aria-label="Tag selected contacts" placeholder="Tag" list="contact-bulk-tag-options" autoComplete="off" value={bulkTag} onChange={(event) => setBulkTag(event.target.value)} /><datalist id="contact-bulk-tag-options">{contactTags.map((tag) => <option value={tag} key={tag} />)}</datalist><button className="button button--quiet" disabled={Boolean(contactAction) || !bulkTag.trim()} onClick={() => void bulkContacts("add_tag")}>Add tag</button><button className="button button--danger" disabled={Boolean(contactAction)} onClick={() => setConfirmingContactDelete(true)}>Delete selected</button></section>}
      {confirmingContactDelete && <section className="group-delete-confirmation" role="alertdialog" aria-label="Confirm contact deletion"><p>Permanently delete {selectedContacts.length} selected contacts? This cannot be undone.</p><div><button className="button button--quiet" onClick={() => setConfirmingContactDelete(false)}>Cancel</button><button className="button button--danger" onClick={() => void bulkContacts("delete")}>Delete permanently</button></div></section>}
      {renamingTag && <section className="surface integration-add-form" role="dialog" aria-label="Rename contact tag"><h2>Rename or merge tag</h2><label>Current tag<select value={renameCurrentTag} onChange={(event) => { setRenameCurrentTag(event.target.value); setRenameNextTag(event.target.value); }}>{contactTags.map((tag) => <option key={tag}>{tag}</option>)}</select></label><label>New tag<input value={renameNextTag} onChange={(event) => setRenameNextTag(event.target.value)} /></label><p className="field-hint">If the new tag already exists, assignments are merged into it.</p><div><button className="button button--quiet" onClick={() => setRenamingTag(false)}>Cancel</button><button className="button" disabled={!renameNextTag.trim() || renameNextTag.trim() === renameCurrentTag} onClick={() => void renameTag()}>Rename tag</button></div></section>}
      {showDuplicates && <section className="surface duplicate-review"><div className="section-title"><h2>Possible duplicate contacts</h2><button className="button button--quiet" onClick={() => setShowDuplicates(false)}>Close</button></div>{(duplicateData?.groups || []).map((group, index) => <ContactDuplicateGroup key={((group.contactIds as number[] | undefined) || [index]).join("-")} group={group} contacts={contacts} busy={Boolean(contactAction)} onMerge={(keepId, mergeIds) => void mergeDuplicates(keepId, mergeIds)} />)}</section>}
      {contactStatus && <p className="account-tool-refresh-status" role="status">{contactStatus}</p>}
      {!visibleContacts.length ? <Empty>{contactsFiltered ? "No contacts match the filters." : "No contacts yet."}</Empty> : <div className="library-groups">
        {contactGroups.map((group) => <section className="library-group" key={group.id} aria-labelledby={`contact-group-${group.id}`}>
          <header className="library-group-heading">
            <h2 id={`contact-group-${group.id}`}>{group.name}</h2>
            <span>{group.contacts.length} {group.contacts.length === 1 ? "contact" : "contacts"}</span>
          </header>
          <ul className="library-list grouped-contact-list">
          {group.contacts.map((contact) => {
          const name = textKey(contact, "displayName", "name");
          const status = textKey(contact, "status") || "active";
          const notes = textKey(contact, "notes");
          const methods = (contact.methods as Entity[] | undefined) || [];
          const tags = (contact.tags as string[] | undefined) || [];
          const contactDetails = methods.map((method) => cardAttribute(
            textKey(method, "label") || (method.kind === "timev3_person" ? "Time v3 handle" : method.kind === "handle" ? "Other" : String(method.kind).replaceAll("_", " ")),
            method.value,
          )).filter((attribute): attribute is { label: string; value: string } => Boolean(attribute));
          const links = [
            ...methods.flatMap((method) => {
              const kind = String(method.kind);
              const value = String(method.value || "");
              const href = kind === "phone" ? `tel:${value}` : kind === "email" ? `mailto:${value}` : kind === "url" ? value : null;
              return href ? [{ label: kind === "phone" ? "Call" : kind === "email" ? "Email" : "Open", href }] : [];
            }),
            ...methods.filter((method) => method.kind === "phone").map((method) => ({ label: "Text", href: `sms:${String(method.value || "")}` })),
          ];
          return <ContactCard
            as="li"
            key={String(contact.id)}
            object={objectCardData({
              id: Number(contact.id), type: "contacts.contact", label: "Contact", display: name,
              body: textKey(contact, "organizationName") || null,
              attributes: [...contactDetails, { label: "Status", value: status }],
              badges: [...tags, ...(status !== "active" ? [status] : [])],
              links,
            })}
            details={notes ? <section className="contact-card-notes"><h4>Notes</h4><p>{notes}</p></section> : undefined}
            detailsInContent
            onEdit={() => setEditingContactId(Number(contact.id))}
            controls={<ObjectSelectionControls identity={contactIdentity(contact)} subject={`contact ${name}`} />}
          />;
          })}
          </ul>
        </section>)}
      </div>}
    </>}
    {addingContact && <ContactEditor managedPersonId={managedPersonId ? Number(managedPersonId) : null} onClose={() => setAddingContact(false)} onChanged={reload} />}
    {editingContactId != null && <ContactEditor contactId={editingContactId} managedPersonId={managedPersonId ? Number(managedPersonId) : null} onClose={() => setEditingContactId(null)} onChanged={reload} />}
  </>;
}

const genericScreens: Record<Exclude<GenericObjectKind, "video-scripts">, { eyebrow: string; title: string; detail: string; url: string; key: string }> = {
  content: { eyebrow: "Reference shelf", title: "Content Library", detail: "Reusable material and published content.", url: "/api/content-items?limit=1000", key: "content" },
  files: { eyebrow: "Durable artifacts", title: "Files", detail: "Uploads, generated documents, and their source evidence.", url: "/api/files?limit=200", key: "files" },
};

function ThingsScreen() {
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("current");
  const [addingItem, setAddingItem] = useState(false);
  const [addingGroup, setAddingGroup] = useState(false);
  const [editingItem, setEditingItem] = useState<Entity | null>(null);
  const [editingGroup, setEditingGroup] = useState<EditableGroup | null>(null);
  const parameters = new URLSearchParams({ limit: serverQuery ? "5000" : "1000" });
  if (serverQuery) parameters.set("q", serverQuery);
  if (selectedStatus !== "current") parameters.set("status", selectedStatus);
  const { data, error, loading, reload } = useApi<{ items: Entity[] }>(`/api/physical-items?${parameters}`);
  const { data: groupData, error: groupError, loading: groupsLoading, reload: reloadGroups } = useApi<{ groups: Entity[] }>("/api/physical-item-groups");
  const items = data?.items || [];
  const thingGroupCounts = new Map<string, number>();
  for (const item of items) {
    const groupId = String(readKey(item, "groupId") ?? "");
    thingGroupCounts.set(groupId, (thingGroupCounts.get(groupId) || 0) + 1);
  }
  const thingGroupOptions = (groupData?.groups || []).map((group) => ({
    value: String(group.id),
    label: textKey(group, "name") || "Untitled group",
    count: thingGroupCounts.get(String(group.id)) || 0,
  }));
  const visibleItems = items.filter((item) =>
    (selectedGroupId === "all" || String(item.groupId) === selectedGroupId)
    && matchesSearch(item, filterQuery),
  );
  const groups = useMemo(() => {
    const grouped = new Map<string, { id: number; name: string; items: Entity[] }>();
    for (const group of groupData?.groups || []) {
      if (selectedGroupId !== "all" && String(group.id) !== selectedGroupId) continue;
      grouped.set(String(group.id), { id: Number(group.id), name: textKey(group, "name") || "Untitled group", items: [] });
    }
    for (const item of visibleItems) {
      const groupId = Number(item.groupId);
      const group = grouped.get(String(groupId)) || { id: groupId, name: textKey(item, "groupName") || "Things", items: [] };
      group.items.push(item);
      grouped.set(String(groupId), group);
    }
    const result = [...grouped.values()];
    return filterQuery.trim() ? result.filter((group) => group.items.length) : result;
  }, [filterQuery, groupData?.groups, selectedGroupId, visibleItems]);
  const reloadThings = async () => { await Promise.all([reload(), reloadGroups()]); };
  const search = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) void reload();
    else setServerQuery(nextQuery);
  };
  return <>
    <PageHeading eyebrow="Physical possessions" title="Things" detail="The physical items you own, use, store, lend, or maintain." groupFilter={<GroupButtonFilter value={selectedGroupId} onChange={setSelectedGroupId} options={thingGroupOptions} totalCount={items.length} disabled={groupsLoading} />} actions={<><button className="button button--quiet" type="button" onClick={() => setAddingGroup(true)}>Add group</button><button className="button" type="button" disabled={!groupData?.groups?.length} onClick={() => setAddingItem(true)}>Add thing</button></>} />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={search} searching={loading} count={visibleItems.length} noun="thing" controls={<SectionSelectFilter label="Status" value={selectedStatus} onChange={setSelectedStatus}><option value="current">Current</option><option value="active">Active</option><option value="loaned">Loaned</option><option value="lost">Lost</option><option value="disposed">Disposed</option><option value="archived">Archived</option></SectionSelectFilter>} />
    {(loading || groupsLoading) && <Loading />}
    {error && <ErrorState error={error} retry={reloadThings} />}
    {groupError && <ErrorState error={groupError} retry={reloadThings} />}
    {!loading && !groupsLoading && !error && !groupError && !groups.length && <Empty>{groupData?.groups?.length ? "No physical items match the filter." : "Create a group to start recording your things."}</Empty>}
    {!loading && !groupsLoading && !error && !groupError && Boolean(groups.length) && <div className="library-groups">
      {groups.map((group) => <section className="library-group" key={group.id} aria-label={`${group.name} Things group`}>
        <PhysicalItemGroupCard
          object={{ id: group.id, type: "things.physical_item_group", label: "Things group", display: group.name, attributes: [{ label: "Items", value: String(group.items.length) }] }}
          controls={<ObjectSelectionControls identity={physicalItemGroupIdentity({ id: group.id, name: group.name })} subject={`Things group ${group.name}`} />}
          onEdit={() => setEditingGroup({ id: group.id, name: group.name, resource: "physical-item-groups" })}
        />
        {group.items.length ? <ul className="library-list">{group.items.map((item) => {
          const name = textKey(item, "name") || `Physical item ${String(item.id)}`;
          return <PhysicalItemCard
            as="li" key={String(item.id)}
            object={objectCardData({
              id: Number(item.id), type: "things.physical_item", label: "Physical item", display: name,
              body: textKey(item, "description", "personalNotes") || null,
              attributes: [
                ...(Number(item.quantity) !== 1 ? [{ label: "Quantity", value: String(item.quantity) }] : []),
                ...(textKey(item, "location") ? [{ label: "Location", value: textKey(item, "location") }] : []),
                ...(textKey(item, "manufacturer") ? [{ label: "Manufacturer", value: textKey(item, "manufacturer") }] : []),
                ...(textKey(item, "modelNumber") ? [{ label: "Model", value: textKey(item, "modelNumber") }] : []),
              ],
              badges: [textKey(item, "condition"), textKey(item, "status")],
            })}
            controls={<ObjectSelectionControls identity={physicalItemIdentity(item)} subject={`physical item ${name}`} />}
            onEdit={() => setEditingItem(item)}
          />;
        })}</ul> : <p className="library-group-empty">No physical items in this group.</p>}
      </section>)}
    </div>}
    {addingItem && <PhysicalItemEditor groups={groupData?.groups || []} initialGroupId={selectedGroupId === "all" ? undefined : Number(selectedGroupId)} onClose={() => setAddingItem(false)} onChanged={reloadThings} />}
    {editingItem && <PhysicalItemEditor item={editingItem} groups={groupData?.groups || []} onClose={() => setEditingItem(null)} onChanged={reloadThings} />}
    {editingGroup && <GroupEditor group={editingGroup} onClose={() => setEditingGroup(null)} onChanged={reloadThings} />}
    {addingGroup && <NewGroupEditor resource="physical-item-groups" label="Things" onClose={() => setAddingGroup(false)} onChanged={reloadThings} />}
  </>;
}

function LibraryScreen() {
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("all");
  const [addingContent, setAddingContent] = useState(false);
  const [editingCodingSession, setEditingCodingSession] = useState(false);
  const [uploadContent, setUploadContent] = useState<Entity | null>(null);
  const [addingGroup, setAddingGroup] = useState(false);
  const [editingContent, setEditingContent] = useState<Entity | null>(null);
  const [editingGroup, setEditingGroup] = useState<EditableGroup | null>(null);
  const [sequenceError, setSequenceError] = useState("");
  const contentParameters = new URLSearchParams({ limit: serverQuery ? "5000" : "1000" });
  if (serverQuery) contentParameters.set("q", serverQuery);
  const { data, error, loading, reload } = useApi<{ content: Entity[] }>(`/api/content-items?${contentParameters}`);
  const { data: groupData, error: groupError, loading: groupsLoading, reload: reloadGroups } = useApi<{ groups: Entity[] }>("/api/content-groups");
  const content = data?.content || [];
  const libraryGroupCounts = new Map<string, number>();
  for (const item of content) {
    const groupId = String(readKey(item, "groupId") ?? "");
    libraryGroupCounts.set(groupId, (libraryGroupCounts.get(groupId) || 0) + 1);
  }
  const libraryGroupOptions = (groupData?.groups || []).map((group) => ({
    value: String(group.id),
    label: textKey(group, "name") || "Untitled group",
    count: libraryGroupCounts.get(String(group.id)) || 0,
  }));
  const visibleContent = content.filter((entity) =>
    (selectedGroupId === "all" || String(readKey(entity, "groupId")) === selectedGroupId)
    && matchesSearch(entity, filterQuery),
  );
  const groups = useMemo(() => {
    const grouped = new Map<string, { id: string; name: string; editable: boolean; usesSequence: boolean; items: Entity[] }>();
    for (const group of groupData?.groups || []) {
      if (selectedGroupId !== "all" && String(group.id) !== selectedGroupId) continue;
      grouped.set(String(group.id), {
        id: String(group.id),
        name: textKey(group, "name") || "Untitled group",
        editable: Number(group.id) !== 1,
        usesSequence: Boolean(group.usesSequence),
        items: [],
      });
    }
    for (const item of visibleContent) {
      const groupId = String(readKey(item, "groupId") ?? `name:${textKey(item, "groupName") || "Library"}`);
      const group = grouped.get(groupId) || {
        id: groupId,
        name: textKey(item, "groupName") || "Library",
        editable: false,
        usesSequence: false,
        items: [],
      };
      group.items.push(item);
      grouped.set(groupId, group);
    }
    const allGroups = [...grouped.values()];
    for (const group of allGroups) {
      group.items.sort((left, right) => compareSequenceValuesDescending(
        readKey(left, "sequence"), readKey(right, "sequence"),
      ));
    }
    return filterQuery.trim() ? allGroups.filter((group) => group.items.length) : allGroups;
  }, [filterQuery, groupData?.groups, selectedGroupId, visibleContent]);
  const reloadLibrary = async () => { await Promise.all([reload(), reloadGroups()]); };
  const setContentGroupSequenceMode = async (groupId: number, usesSequence: boolean) => {
    setSequenceError("");
    try {
      await api(`/api/content-groups/${groupId}/sequence`, {
        method: "POST", body: JSON.stringify({ usesSequence }),
      });
      await reloadLibrary();
    } catch (caught) {
      setSequenceError(caught instanceof Error ? caught.message : "Could not change the Library sequence setting.");
      throw caught;
    }
  };
  const moveContentGroup = async (groupId: number, movement: TodoPriorityMovement) => {
    const ids = (groupData?.groups || []).map((group) => Number(group.id));
    const currentIndex = ids.indexOf(groupId);
    const targetIndex = movement === "top" ? 0 : movement === "bottom" ? ids.length - 1 : currentIndex + (movement === "up" ? -1 : 1);
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= ids.length || targetIndex === currentIndex) return;
    ids.splice(currentIndex, 1); ids.splice(targetIndex, 0, groupId);
    setSequenceError("");
    try {
      await api("/api/content-groups/reorder", { method: "POST", body: JSON.stringify({ orderedGroupIds: ids }) });
      await reloadGroups();
    } catch (caught) {
      setSequenceError(caught instanceof Error ? caught.message : "Could not reorder the Library groups.");
    }
  };
  const searchLibrary = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) void reload();
    else setServerQuery(nextQuery);
  };
  return <>
    <PageHeading eyebrow="Reference shelf" title="Content Library" detail="Reusable material and published content." groupFilter={<GroupButtonFilter value={selectedGroupId} onChange={setSelectedGroupId} options={libraryGroupOptions} totalCount={content.length} disabled={groupsLoading} />} actions={<>
      <button className="button button--quiet" type="button" onClick={() => setAddingGroup(true)}>Add group</button>
      <div className="library-content-actions">
        <button className="button button--quiet" type="button" onClick={() => { setUploadContent(null); setEditingCodingSession(true); }}>Agent Director</button>
        <button className="button" type="button" onClick={() => setAddingContent(true)}>Add content</button>
      </div>
    </>} />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchLibrary} searching={loading} count={visibleContent.length} noun="item" />
    {(loading || groupsLoading) && <Loading />}
    {error && <ErrorState error={error} retry={reloadLibrary} />}
    {groupError && <ErrorState error={groupError} retry={reloadLibrary} />}
    {sequenceError && <p className="inline-error" role="alert">{sequenceError}</p>}
    {!loading && !groupsLoading && !error && !groupError && !groups.length && <Empty>{filterQuery.trim() ? "No library items match the filter." : "Nothing here yet."}</Empty>}
    {!loading && !groupsLoading && !error && !groupError && Boolean(groups.length) && <div className="library-groups">
      {groups.map((group) => <section className="library-group" key={group.id} aria-label={`${group.name} library group`}>
        {Number.isSafeInteger(Number(group.id)) && Number(group.id) > 0 ? <LibraryGroupCard
          object={{ id: Number(group.id), type: "video.content_group", label: "Library group", display: group.name, attributes: libraryGroupStatusAttributes(group.items), badges: [group.usesSequence ? "Auto sequence" : "Manual numbering"] }}
          controls={<ObjectSelectionControls identity={contentGroupIdentity({ id: Number(group.id), name: group.name })} subject={`library group ${group.name}`} />}
          actions={[
            { key: "top", label: "Move group to top", onClick: () => void moveContentGroup(Number(group.id), "top") },
            { key: "up", label: "Move group up", onClick: () => void moveContentGroup(Number(group.id), "up") },
            { key: "down", label: "Move group down", onClick: () => void moveContentGroup(Number(group.id), "down") },
            { key: "bottom", label: "Move group to bottom", onClick: () => void moveContentGroup(Number(group.id), "bottom") },
            { key: "edit", label: "Edit", onClick: () => setEditingGroup({ id: Number(group.id), name: group.name, resource: "content-groups", nameEditable: group.editable, usesSequence: group.usesSequence }) },
          ]}
        /> : <header className="library-group-heading"><h2 id={`library-group-${group.id}`}>{group.name}</h2><span>{group.items.length} {group.items.length === 1 ? "item" : "items"}</span></header>}
        {group.items.length ? <ul className="library-list">
          {group.items.map((entity, index) => {
            const entityId = entity.id || index;
            const title = textKey(entity, "title", "name") || `Item ${entityId}`;
            const isVideo = textKey(entity, "contentType").startsWith("video_");
            const fileId = Number(entity.primaryFileId);
            const transcript = textKey(entity, "transcript");
            return <LibraryItemCard
              as="li"
              key={entityId}
              object={objectCardData({
                id: Number(entity.id), type: "video.content_item", label: "Library item", display: title,
                body: textKey(entity, "description", "summary", "contentText") || null,
                attributes: [
                  ...(readKey(entity, "sequence") != null ? [{ label: "Sequence", value: `#${String(entity.sequence)}` }] : []),
                  ...(textKey(entity, "groupName") ? [{ label: "Group", value: textKey(entity, "groupName") }] : []),
                  ...(textKey(entity, "contentHost") ? [{ label: "Host", value: textKey(entity, "contentHost") }] : []),
                  ...(textKey(entity, "publishedAtUtc") ? [{ label: "Published", value: formatDisplayDate(textKey(entity, "publishedAtUtc")) }] : []),
                ],
                links: [
                  ...(textKey(entity, "contentUrl") ? [{ label: "Open content", href: textKey(entity, "contentUrl") }] : []),
                  ...(isVideo && fileId > 0 ? [{ label: "Download recording", href: `/api/files/${fileId}/download` }] : []),
                ],
                badges: [textKey(entity, "contentType").replaceAll("_", " "), textKey(entity, "contentStatus", "status").replaceAll("_", " ")],
              })}
              onEdit={() => setEditingContent(entity)}
              actions={isVideo ? [{ key: "upload-content", label: "Upload content",
                onClick: () => { setUploadContent(entity); setEditingCodingSession(true); } }] : undefined}
              details={transcript ? <details className="library-transcript"><summary>Transcript</summary><p>{transcript}</p></details> : undefined}
              controls={<ObjectSelectionControls identity={genericEntityIdentity("content", entity)} subject={`library ${title}`} />}
            />;
          })}
        </ul> : <p className="library-group-empty">No items in this group.</p>}
      </section>)}
    </div>}
    <CodingSessionEditor
      key={uploadContent?.id ?? "director"}
      open={editingCodingSession}
      groups={libraryGroupOptions}
      selectedGroupId={selectedGroupId}
      content={uploadContent ? { id: Number(uploadContent.id), title: textKey(uploadContent, "title"),
        groupId: String(uploadContent.groupId), primaryFileId: Number(uploadContent.primaryFileId) || null } : undefined}
      onRecordingAttached={reloadLibrary}
      onClose={() => setEditingCodingSession(false)}
    />
    {addingContent && <LibraryContentEditor
      groups={groupData?.groups || []}
      initialGroupId={selectedGroupId === "all" ? undefined : Number(selectedGroupId)}
      onClose={() => setAddingContent(false)}
      onChanged={reloadLibrary}
    />}
    {addingGroup && <NewGroupEditor resource="content-groups" label="Library" onClose={() => setAddingGroup(false)} onChanged={reloadLibrary} />}
    {editingContent && <LibraryContentEditor content={editingContent} groups={groupData?.groups || []} onClose={() => setEditingContent(null)} onChanged={reloadLibrary} />}
    {editingGroup && <GroupEditor group={editingGroup} onClose={() => setEditingGroup(null)} onChanged={reloadLibrary} sequenceAction={{ enableConfirmation: `Enable automatic sequence numbers for ${editingGroup.name}? Existing unnumbered items will be numbered.`, execute: (usesSequence) => setContentGroupSequenceMode(editingGroup.id, usesSequence) }} deleteAction={editingGroup.nameEditable === false ? undefined : { label: "Archive group", description: "Only empty Library groups can be archived.", confirmation: `Archive the empty ${editingGroup.name} group?`, execute: async () => { await api(`/api/content-groups/${editingGroup.id}/archive`, { method: "POST" }); if (selectedGroupId === String(editingGroup.id)) setSelectedGroupId("all"); } }} />}
  </>;
}

function FileMetadataEditor({ file, onClose, onChanged }: { file: Entity; onClose: () => void; onChanged: () => void | Promise<void> }) {
  const fileId = Number(file.fileId || file.id);
  const [title, setTitle] = useState(textKey(file, "title"));
  const [description, setDescription] = useState(textKey(file, "description"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError("");
    try { await api(`/api/files/${fileId}`, { method: "PATCH", body: JSON.stringify({ title, description }) }); await onChanged(); onClose(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setSaving(false); }
  };
  return <div className="object-editor-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="object-editor" role="dialog" aria-modal="true" aria-label="Edit file metadata"><form onSubmit={(event) => void save(event)}><header className="object-editor-heading"><div><p className="eyebrow">File #{fileId}</p><h2>Edit file details</h2></div><button className="button button--quiet" type="button" onClick={onClose}>Close</button></header><label>Title<input autoFocus required value={title} onChange={(event) => setTitle(event.target.value)} /></label><label>Description<textarea rows={6} value={description} onChange={(event) => setDescription(event.target.value)} /></label>{error && <p className="inline-error" role="alert">{error}</p>}<footer className="object-editor-actions"><button className="button button--quiet" type="button" onClick={onClose}>Cancel</button><button className="button" disabled={saving || !title.trim()}>{saving ? "Saving…" : "Save file details"}</button></footer></form></section></div>;
}

function FilesScreen() {
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const fileParameters = new URLSearchParams({ limit: serverQuery ? "500" : "200" });
  if (serverQuery) fileParameters.set("query", serverQuery);
  const { data, error, loading, reload } = useApi<{ files: Entity[] }>(`/api/files?${fileParameters}`);
  const [selectedMediaKind, setSelectedMediaKind] = useState("all");
  const [editingFile, setEditingFile] = useState<Entity | null>(null);
  const files = data?.files || [];
  const fileGroupLabels: Record<string, string> = { document: "Documents", image: "Images", video: "Videos", audio: "Audio" };
  const fileGroupOrder = ["document", "image", "video", "audio"];
  const fileGroupOptions = useMemo(() => [...new Set(files.map((file) => textKey(file, "mediaKind") || "other"))]
    .sort((left, right) => {
      const leftIndex = fileGroupOrder.indexOf(left);
      const rightIndex = fileGroupOrder.indexOf(right);
      return (leftIndex < 0 ? fileGroupOrder.length : leftIndex) - (rightIndex < 0 ? fileGroupOrder.length : rightIndex);
    }), [files]);
  const fileGroupButtons = fileGroupOptions.map((kind) => ({
    value: kind,
    label: fileGroupLabels[kind] || `${kind.replaceAll("_", " ")} files`,
    count: files.filter((file) => (textKey(file, "mediaKind") || "other") === kind).length,
  }));
  const visibleFiles = files.filter((file) =>
    (selectedMediaKind === "all" || textKey(file, "mediaKind") === selectedMediaKind)
    && matchesSearch(file, filterQuery),
  );
  const groups = useMemo(() => {
    const grouped = new Map<string, { id: string; name: string; files: Entity[] }>();
    for (const file of visibleFiles) {
      const id = textKey(file, "mediaKind") || "other";
      const group = grouped.get(id) || { id, name: fileGroupLabels[id] || `${id.replaceAll("_", " ")} files`, files: [] };
      group.files.push(file);
      grouped.set(id, group);
    }
    return [...grouped.values()].sort((left, right) => {
      const leftIndex = fileGroupOrder.indexOf(left.id);
      const rightIndex = fileGroupOrder.indexOf(right.id);
      return (leftIndex < 0 ? fileGroupOrder.length : leftIndex) - (rightIndex < 0 ? fileGroupOrder.length : rightIndex);
    });
  }, [visibleFiles]);
  const searchFiles = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) void reload();
    else setServerQuery(nextQuery);
  };
  return <>
    <PageHeading eyebrow="Durable artifacts" title="Files" detail="Uploads, generated documents, and their source evidence." groupFilter={<GroupButtonFilter value={selectedMediaKind} onChange={setSelectedMediaKind} options={fileGroupButtons} totalCount={files.length} disabled={loading} />} />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchFiles} searching={loading} count={visibleFiles.length} noun="file" />
    {loading && <Loading />}
    {error && <ErrorState error={error} retry={reload} />}
    {!loading && !error && !groups.length && <Empty>{filterQuery.trim() ? "No files match the filter." : "Nothing here yet."}</Empty>}
    {!loading && !error && Boolean(groups.length) && <div className="library-groups">
      {groups.map((group) => <section className="library-group" key={group.id} aria-labelledby={`file-group-${group.id}`}>
        <header className="library-group-heading">
          <h2 id={`file-group-${group.id}`}>{group.name}</h2>
          <span>{group.files.length} {group.files.length === 1 ? "file" : "files"}</span>
        </header>
        <ul className="library-list">
          {group.files.map((file, index) => {
            const fileId = file.fileId || file.id || index;
            const title = textKey(file, "title", "originalFilename") || `File ${fileId}`;
            return <FileCard
              as="li"
              key={fileId}
              object={objectCardData({
                id: Number(fileId), type: "files.file", label: "File", display: title,
                body: textKey(file, "description") || textKey(file, "originalFilename") || null,
                attributes: [{ label: "ID", value: `#${String(fileId)}` }],
                badges: [textKey(file, "mimeType")],
              })}
              controls={<ObjectSelectionControls identity={genericEntityIdentity("files", file)} subject={`file ${title}`} />}
              onDownload={() => void downloadAuthenticated(`/api/files/${fileId}/download`, textKey(file, "originalFilename") || `file-${fileId}`)}
              actions={[{ key: "edit", label: "Edit details", onClick: () => setEditingFile(file) }]}
            />;
          })}
        </ul>
      </section>)}
    </div>}
    {editingFile && <FileMetadataEditor file={editingFile} onClose={() => setEditingFile(null)} onChanged={reload} />}
  </>;
}

function GenericScreen({ kind }: { kind: keyof typeof genericScreens }) {
  const config = genericScreens[kind];
  const { data, error, loading, reload } = useApi<Record<string, unknown>>(config.url);
  const [filterQuery, setFilterQuery] = useState("");
  const entities = ((data?.[config.key] as Entity[] | undefined) || []);
  const visibleEntities = entities.filter((entity) => matchesSearch(entity, filterQuery));
  return <><PageHeading eyebrow={config.eyebrow} title={config.title} detail={config.detail} /><SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={() => void reload()} searching={loading} count={visibleEntities.length} noun="item" />{loading && <Loading />}{error && <ErrorState error={error} retry={reload} />}{!loading && !visibleEntities.length && <Empty>{filterQuery.trim() ? `No ${config.title.toLowerCase()} items match the filter.` : "Nothing here yet."}</Empty>}<div className="card-grid">{visibleEntities.map((entity, index) => {
    const entityId = entity.id || entity.fileId;
    const title = textKey(entity, "title", "name", "originalFilename") || `Item ${entityId || index + 1}`;
    const type = kind === "content" ? "video.content_item" : "files.file";
    return <ObjectCard
      key={entityId || index}
      object={objectCardData({
        id: Number(entityId), type, label: kind === "content" ? "Library item" : "File",
        display: title, body: textKey(entity, "description", "summary", "contentText") || null,
        attributes: readKey(entity, "sequence") != null ? [{ label: "Sequence", value: `#${String(entity.sequence)}` }] : [],
        badges: [textKey(entity, "status", "contentStatus", "mediaKind") || config.title],
      })}
      controls={<ObjectSelectionControls identity={genericEntityIdentity(kind, entity)} subject={`${config.title.toLowerCase()} ${title}`} />}
      actions={kind === "files" && entityId ? [{ key: "download", label: "Download", onClick: () => void downloadAuthenticated(`/api/files/${entityId}/download`, textKey(entity, "originalFilename") || `file-${entityId}`) }] : []}
    />;
  })}</div></>;
}

function HatsScreen() {
  const { data, error, loading, reload } = useApi<Record<string, unknown>>("/api/hats");
  const [filterQuery, setFilterQuery] = useState("");
  const hats = ((data?.hats as Entity[] | undefined) || (data?.catalog as Entity[] | undefined) || []);
  const visibleHats = hats.filter((hat) => matchesSearch(hat, filterQuery));
  return <><PageHeading eyebrow="Ways of working" title="Hats" detail={String(data?.introduction || "Name a hat when you want a particular working stance.")} /><SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={() => void reload()} searching={loading} count={visibleHats.length} noun="hat" />{loading && <Loading />}{error && <ErrorState error={error} retry={reload} />}{!loading && !visibleHats.length && <Empty>{filterQuery.trim() ? "No hats match the filter." : "No hats are available."}</Empty>}<div className="hat-grid">{visibleHats.map((hat, index) => <article className="hat-card" key={hat.id || index}><img className="hat-shape" src="/logo-outline-hat.svg" alt="" aria-hidden="true" /><h2>{textKey(hat, "title", "label", "name")}</h2><p>{textKey(hat, "description", "summary")}</p></article>)}</div></>;
}

function JournalScreen() {
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState("all");
  const [addingTracker, setAddingTracker] = useState(false);
  const [addingEntryTarget, setAddingEntryTarget] = useState<number | null>(null);
  const [editingEntry, setEditingEntry] = useState<Entity | null>(null);
  const [editingGroup, setEditingGroup] = useState<EditableGroup | null>(null);
  const journalTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const journalParameters = new URLSearchParams({ limit: "500", timeZone: journalTimeZone, localDate: localToday(journalTimeZone) });
  if (serverQuery) journalParameters.set("q", serverQuery);
  const { data: trackers, error, loading, reload } = useApi<{ trackers: Entity[] }>(`/api/journal-trackers?${journalParameters}`);
  const { data: entries, error: entryError, loading: entriesLoading, reload: reloadEntries } = useApi<{ entries: Entity[] }>(`/api/journal-entries?${journalParameters}`);
  const { data: groupData, error: groupError, loading: groupsLoading, reload: reloadGroups } = useApi<{ groups: Entity[] }>("/api/journal-groups");
  const journalTrackers = trackers?.trackers || [];
  const journalEntries = entries?.entries || [];
  const journalGroupOptions = useMemo(() => {
    const groups = new Map<string, { name: string; count: number }>();
    for (const item of [...journalTrackers, ...journalEntries]) {
      const id = String(readKey(item, "groupId") ?? `name:${textKey(item, "groupName") || "Journal"}`);
      const group = groups.get(id) || { name: textKey(item, "groupName") || "Journal", count: 0 };
      group.count += 1;
      groups.set(id, group);
    }
    return [...groups].map(([value, group]) => ({ value, label: group.name, count: group.count }));
  }, [journalEntries, journalTrackers]);
  const visibleTrackers = journalTrackers.filter((tracker) =>
    (selectedGroupId === "all" || String(readKey(tracker, "groupId") ?? `name:${textKey(tracker, "groupName") || "Journal"}`) === selectedGroupId)
    && matchesSearch(tracker, filterQuery),
  );
  const visibleEntries = journalEntries.filter((entry) =>
    (selectedGroupId === "all" || String(readKey(entry, "groupId") ?? `name:${textKey(entry, "groupName") || "Journal"}`) === selectedGroupId)
    && matchesSearch(entry, filterQuery),
  );
  const visibleCount = visibleTrackers.length + visibleEntries.length;
  const groups = useMemo(() => {
    const grouped = new Map<string, { id: string; name: string; groupId: number | null; trackers: Entity[]; entries: Entity[] }>();
    for (const tracker of visibleTrackers) {
      const id = String(readKey(tracker, "groupId") ?? `name:${textKey(tracker, "groupName") || "Journal"}`);
      const rawGroupId = readKey(tracker, "groupId");
      const group = grouped.get(id) || { id, name: textKey(tracker, "groupName") || "Journal", groupId: rawGroupId == null ? null : Number(rawGroupId), trackers: [], entries: [] };
      group.trackers.push(tracker);
      grouped.set(id, group);
    }
    for (const entry of visibleEntries) {
      const id = String(readKey(entry, "groupId") ?? `name:${textKey(entry, "groupName") || "Journal"}`);
      const rawGroupId = readKey(entry, "groupId");
      const group = grouped.get(id) || { id, name: textKey(entry, "groupName") || "Journal", groupId: rawGroupId == null ? null : Number(rawGroupId), trackers: [], entries: [] };
      group.entries.push(entry);
      grouped.set(id, group);
    }
    return [...grouped.values()];
  }, [visibleEntries, visibleTrackers]);
  const reloadJournal = async () => { await Promise.all([reload(), reloadEntries(), reloadGroups()]); };
  const searchJournal = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) reloadJournal();
    else setServerQuery(nextQuery);
  };
  return <>
    <PageHeading eyebrow="A record of lived time" title="Journal" groupFilter={<GroupButtonFilter value={selectedGroupId} onChange={setSelectedGroupId} options={journalGroupOptions} totalCount={journalTrackers.length + journalEntries.length} disabled={loading || entriesLoading} />} actions={<button className="button button--quiet" type="button" disabled={groupsLoading || Boolean(groupError)} onClick={() => setAddingTracker(true)}>Add tracker</button>} />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchJournal} searching={loading || entriesLoading} count={visibleCount} noun="result" />
    {(loading || entriesLoading) && <Loading />}
    {error && <ErrorState error={error} retry={reloadJournal} />}
    {entryError && <ErrorState error={entryError} retry={reloadJournal} />}
    {groupError && <ErrorState error={groupError} retry={reloadJournal} />}
    {!loading && !entriesLoading && !error && !entryError && !visibleCount && <Empty>{filterQuery.trim() ? "No journal items match the filter." : "No journal items yet."}</Empty>}
    {!loading && !entriesLoading && !error && !entryError && Boolean(groups.length) && <div className="library-groups">
      {groups.map((group) => {
        const count = group.trackers.length + group.entries.length;
        return <section className="library-group" key={group.id} aria-label={`${group.name} journal group`}>
          {group.groupId != null ? <JournalGroupCard
            object={{ id: group.groupId, type: "journal.group", label: "Journal group", display: group.name, attributes: [{ label: "Items", value: String(count) }] }}
            controls={<ObjectSelectionControls identity={journalGroupIdentity({ id: group.groupId, name: group.name })} subject={`journal group ${group.name}`} />}
            actions={group.name.toLowerCase() !== "general" ? [{ key: "edit", label: "Edit", onClick: () => setEditingGroup({ id: group.groupId!, name: group.name, resource: "journal-groups" }) }] : []}
          /> : <header className="library-group-heading"><h2>{group.name}</h2><span>{count} {count === 1 ? "item" : "items"}</span></header>}
          <ul className="library-list">
            {group.trackers.map((tracker) => {
              const name = textKey(tracker, "name", "title");
              return <JournalTrackerCard
                as="li"
                key={`tracker-${tracker.id}`}
                values={journalTrackerValues(tracker)}
                loggedDates={journalTrackerLoggedDates(tracker)}
                currentStreak={Number(readKey(tracker, "currentStreak") || 0)}
                longestStreak={Number(readKey(tracker, "longestStreak") || 0)}
                onAddEntry={() => setAddingEntryTarget(Number(tracker.id))}
                object={objectCardData({
                  id: Number(tracker.id), type: "journal.tracker", label: "Journal tracker", display: name,
                  attributes: [
                    ...(textKey(tracker, "unit") ? [{ label: "Unit", value: textKey(tracker, "unit") }] : []),
                    { label: "Entries", value: String(Number(readKey(tracker, "entryCount") || 0)) },
                    { label: "Group", value: group.name },
                  ],
                })}
                controls={<ObjectSelectionControls identity={journalTrackerIdentity(tracker)} subject={`journal tracker ${name}`} />}
                details={<TrackerSchedule tracker={tracker} onChanged={reloadJournal} />}
              />;
            })}
            {group.entries.map((entry, index) => <JournalEntryCard
              as="li"
              mode="compact"
              key={`entry-${entry.id || index}`}
              object={objectCardData({
                id: Number(entry.id), type: "journal.entry", label: "Journal entry",
                display: textKey(entry, "trackerName", "title") || "Journal entry",
                body: textKey(entry, "contentText", "text") || (entry.numberValue == null ? null : String(entry.numberValue)),
                attributes: [{ label: "Occurred", value: formatDisplayDate(textKey(entry, "occurredAtUtc", "createdAtUtc")) }],
              })}
              controls={<ObjectSelectionControls identity={journalEntryIdentity(entry)} subject={`journal entry ${entry.id}`} />}
              onEdit={() => setEditingEntry(entry)}
            />)}
          </ul>
        </section>;
      })}
    </div>}
    {addingTracker && <JournalTrackerEditor
      groups={groupData?.groups || []}
      initialGroupId={selectedGroupId === "all" ? undefined : Number(selectedGroupId)}
      onClose={() => setAddingTracker(false)}
      onChanged={reloadJournal}
    />}
    {addingEntryTarget !== null && <JournalEntryEditor
      trackers={journalTrackers}
      groups={groupData?.groups || []}
      initialTrackerId={addingEntryTarget}
      onClose={() => setAddingEntryTarget(null)}
      onChanged={reloadJournal}
    />}
    {editingEntry && <JournalEntryEditor entry={editingEntry} onClose={() => setEditingEntry(null)} onChanged={reloadJournal} />}
    {editingGroup && <GroupEditor group={editingGroup} onClose={() => setEditingGroup(null)} onChanged={reloadJournal} />}
  </>;
}

type AiUsageCall = AiUsageCostInput & {
  eventSeq: number;
  callIndex: number | null;
  requestId: string | null;
  occurredAtUtc: string;
  model: string | null;
  transport: string | null;
  workflowStep: string | null;
  reasoningEffort: string | null;
  status: string | null;
  elapsedMs: number | null;
  modelCallCount: number | null;
  reasoningOutputTokens: number;
  totalTokens: number;
};

type AiUsageEntry = Omit<AiUsageCall, "callIndex" | "serviceTier" | "status"> & {
  usageByServiceTier?: AiUsageCostInput["usageByServiceTier"];
  calls?: Array<Omit<AiUsageCall, "eventSeq" | "requestId" | "occurredAtUtc" | "transport" | "workflowStep" | "reasoningEffort" | "modelCallCount">>;
};

const defaultAiPricingTiers = ["default", "incentivized-tier", "unrecorded"];

function aiUsageCalls(entries: AiUsageEntry[]) {
  return entries.flatMap<AiUsageCall>((entry) => entry.calls?.length
    ? [...entry.calls].reverse().map((call) => ({
      ...call,
      eventSeq: entry.eventSeq,
      requestId: entry.requestId,
      occurredAtUtc: entry.occurredAtUtc,
      transport: entry.transport,
      workflowStep: entry.workflowStep,
      reasoningEffort: entry.reasoningEffort,
      modelCallCount: 1,
    }))
    : [{ ...entry, callIndex: null, serviceTier: null, status: null }]);
}

function aiPricingTierLabel(tier: string) {
  if (tier === "default") return "Default";
  if (tier === "incentivized-tier") return "Incentivized";
  if (tier === "unrecorded") return "Older records · tier unrecorded";
  return tier;
}

function formatAiUsd(value: number) {
  const digits = value > 0 && value < 0.01 ? 4 : 2;
  return new Intl.NumberFormat(undefined, {
    style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(value);
}

function formatAiCallDuration(value: number | null) {
  if (value == null) return "—";
  const elapsed = Number(value);
  if (!Number.isFinite(elapsed)) return "—";
  return elapsed < 1000 ? `${elapsed} ms` : `${(elapsed / 1000).toFixed(elapsed < 10_000 ? 1 : 0)} s`;
}

function UsageScreen() {
  const [filterQuery, setFilterQuery] = useState("");
  const [serverQuery, setServerQuery] = useState("");
  const [limit, setLimit] = useState(100);
  const [pricing, setPricing] = useState<AiPricingBook>(loadAiPricing);
  const [selectedTier, setSelectedTier] = useState("default");
  const [pricingDraft, setPricingDraft] = useState({ inputPerMillion: "", cachedInputPerMillion: "", cacheWritePerMillion: "", outputPerMillion: "" });
  const [pricingMessage, setPricingMessage] = useState("");
  const usageParameters = new URLSearchParams({ limit: "10000" });
  if (serverQuery) usageParameters.set("q", serverQuery);
  const { data, error, loading, reload } = useApi<{ entries: AiUsageEntry[]; current: Entity }>(`/api/ai-usage?${usageParameters}`);
  const allCalls = useMemo(() => aiUsageCalls(data?.entries || []), [data]);
  const calls = useMemo(() => allCalls.slice(0, limit), [allCalls, limit]);
  const visibleCalls = useMemo(() => calls.filter((call) => matchesSearch(call, filterQuery)), [calls, filterQuery]);
  const summaryCalls = useMemo(() => allCalls.filter((call) => matchesSearch(call, filterQuery)), [allCalls, filterQuery]);
  const pricingTiers = useMemo(() => {
    const observed = allCalls.flatMap((call) => [
      call.serviceTier,
      ...(call.usageByServiceTier || []).map((part) => part.serviceTier),
    ]).filter((tier): tier is string => Boolean(tier));
    return [...new Set([...defaultAiPricingTiers, ...Object.keys(pricing), ...observed])];
  }, [allCalls, pricing]);
  const totals = useMemo(() => {
    const costs = summaryCalls.map((call) => aiUsageCost(call, pricing));
    return summaryCalls.reduce((result, call, index) => ({
      calls: result.calls + (Number.isSafeInteger(call.modelCallCount) ? Number(call.modelCallCount) : 0),
      input: result.input + Number(call.inputTokens || 0),
      output: result.output + Number(call.outputTokens || 0),
      cost: result.cost == null || !Number.isFinite(costs[index]) ? null : result.cost + Number(costs[index]),
    }), { calls: 0, input: 0, output: 0, cost: summaryCalls.length ? 0 as number | null : null });
  }, [summaryCalls, pricing]);
  useEffect(() => {
    const selected = pricing[selectedTier];
    setPricingDraft({
      inputPerMillion: selected == null ? "" : String(selected.inputPerMillion),
      cachedInputPerMillion: selected == null ? "" : String(selected.cachedInputPerMillion),
      cacheWritePerMillion: selected == null ? "" : String(selected.cacheWritePerMillion),
      outputPerMillion: selected == null ? "" : String(selected.outputPerMillion),
    });
  }, [pricing, selectedTier]);
  useEffect(() => {
    const syncPricing = (event: StorageEvent) => {
      if (event.key === aiPricingStorageKey || event.key == null) setPricing(loadAiPricing());
    };
    window.addEventListener("storage", syncPricing);
    return () => window.removeEventListener("storage", syncPricing);
  }, []);
  const searchUsage = () => {
    const nextQuery = filterQuery.trim();
    if (nextQuery === serverQuery) void reload();
    else setServerQuery(nextQuery);
  };
  const savePricing = (next: AiPricingBook, message: string) => {
    try {
      if (Object.keys(next).length) localStorage.setItem(aiPricingStorageKey, JSON.stringify(next));
      else localStorage.removeItem(aiPricingStorageKey);
      setPricing(next);
      setPricingMessage(message);
    } catch {
      setPricingMessage("This browser could not save the prices.");
    }
  };
  const submitPricing = (event: FormEvent) => {
    event.preventDefault();
    const selected = normalizeAiPricing(pricingDraft);
    if (!selected) {
      setPricingMessage("Enter all four prices as zero or greater.");
      return;
    }
    savePricing({ ...pricing, [selectedTier]: selected }, `Saved ${aiPricingTierLabel(selectedTier)} prices in this browser.`);
  };
  const clearSelectedPricing = () => {
    const next = { ...pricing };
    delete next[selectedTier];
    savePricing(next, `Cleared ${aiPricingTierLabel(selectedTier)} prices.`);
  };
  return <><PageHeading eyebrow="Metered model work" title="AI Usage" detail={`${textKey(data?.current || {}, "transport")} · ${textKey(data?.current || {}, "model")}`} />
    <SectionFilter query={filterQuery} onChange={setFilterQuery} onSearch={searchUsage} searching={loading} count={visibleCalls.length} noun="call" />
    {loading && <Loading />}{error && <ErrorState error={error} retry={reload} />}
    <div className="metric-grid usage-summary"><article><span>LLM calls</span><strong>{totals.calls.toLocaleString()}</strong></article><article><span>Input tokens</span><strong>{totals.input.toLocaleString()}</strong></article><article><span>Output tokens</span><strong>{totals.output.toLocaleString()}</strong></article><article><span>Estimated cost</span><strong>{totals.cost == null ? "Set prices" : formatAiUsd(totals.cost)}</strong></article></div>
    <p className="usage-summary-note">Consolidated totals cover up to 10,000 recent usage records; the call table below shows the selected recent-call limit.</p>
    <section className="surface usage-pricing" aria-labelledby="usage-pricing-heading">
      <header className="usage-section-heading"><div><p className="eyebrow">Cost calculator</p><h2 id="usage-pricing-heading">Prices per one million tokens</h2><p>Rates are entered by you on this screen and saved only in this browser. Provider responses supply the token counts and service tiers; no provider, server, environment, or built-in prices are substituted.</p></div></header>
      <form className="usage-pricing-form" onSubmit={submitPricing}>
        <label>Service tier<select value={selectedTier} onChange={(event) => { setSelectedTier(event.target.value); setPricingMessage(""); }}>{pricingTiers.map((tier) => <option value={tier} key={tier}>{aiPricingTierLabel(tier)}</option>)}</select></label>
        <label>Input USD<input type="number" min="0" step="0.0001" required value={pricingDraft.inputPerMillion} onChange={(event) => setPricingDraft({ ...pricingDraft, inputPerMillion: event.target.value })} /></label>
        <label>Cached input USD<input type="number" min="0" step="0.0001" required value={pricingDraft.cachedInputPerMillion} onChange={(event) => setPricingDraft({ ...pricingDraft, cachedInputPerMillion: event.target.value })} /></label>
        <label>Cache write USD<input type="number" min="0" step="0.0001" required value={pricingDraft.cacheWritePerMillion} onChange={(event) => setPricingDraft({ ...pricingDraft, cacheWritePerMillion: event.target.value })} /></label>
        <label>Output USD<input type="number" min="0" step="0.0001" required value={pricingDraft.outputPerMillion} onChange={(event) => setPricingDraft({ ...pricingDraft, outputPerMillion: event.target.value })} /></label>
        <div className="usage-pricing-actions"><button className="button" type="submit">Save prices</button><button className="button button--quiet" type="button" disabled={!pricing[selectedTier]} onClick={clearSelectedPricing}>Clear tier</button></div>
      </form>
      {pricingMessage && <p className="usage-pricing-message" role="status">{pricingMessage}</p>}
      <div className="usage-table-scroll"><table className="usage-table usage-rate-table"><thead><tr><th>Service tier</th><th>Input</th><th>Cached input</th><th>Cache write</th><th>Output</th><th>Source</th></tr></thead><tbody>{pricingTiers.map((tier) => { const rate = pricing[tier]; return <tr key={tier}><td>{aiPricingTierLabel(tier)}</td><td>{rate ? formatAiUsd(rate.inputPerMillion) : "Not set"}</td><td>{rate ? formatAiUsd(rate.cachedInputPerMillion) : "Not set"}</td><td>{rate ? formatAiUsd(rate.cacheWritePerMillion) : "Not set"}</td><td>{rate ? formatAiUsd(rate.outputPerMillion) : "Not set"}</td><td>{rate ? "Entered here · this browser" : "No price source"}</td></tr>; })}</tbody></table></div>
    </section>
    <section className="surface usage-history" aria-labelledby="usage-history-heading">
      <header className="usage-section-heading"><div><p className="eyebrow">Provider round trips</p><h2 id="usage-history-heading">Recent model calls</h2><p>Individual provider calls are shown when their metrics were recorded. An older aggregate row can represent more than one LLM call.</p></div><label>Show<select value={limit} onChange={(event) => setLimit(Number(event.target.value))}><option value={25}>25 calls</option><option value={100}>100 calls</option><option value={250}>250 calls</option><option value={1000}>1,000 calls</option></select></label></header>
      {!loading && !error && !visibleCalls.length ? <Empty>No metered model calls found.</Empty> : <div className="usage-table-scroll"><table className="usage-table"><thead><tr><th>When</th><th>Model / step</th><th>Tier</th><th>Calls</th><th>Duration</th><th>Input</th><th>Cached</th><th>Cache write</th><th>Output</th><th>Reasoning</th><th>Total</th><th>Estimated cost</th></tr></thead><tbody>{visibleCalls.map((call) => { const cost = aiUsageCost(call, pricing); return <tr key={`${call.eventSeq}:${call.callIndex ?? "aggregate"}`}><td>{formatDisplayDate(call.occurredAtUtc)}</td><td><strong>{call.model || call.transport || "Unknown"}</strong><small>{[call.workflowStep, call.reasoningEffort].filter(Boolean).join(" · ") || "Step unrecorded"}</small></td><td>{call.serviceTier || call.usageByServiceTier?.map((part) => part.serviceTier || "Unrecorded").join(", ") || "Unrecorded"}</td><td>{Number.isSafeInteger(call.modelCallCount) ? Number(call.modelCallCount).toLocaleString() : "—"}</td><td>{formatAiCallDuration(call.elapsedMs)}</td><td>{Number(call.inputTokens || 0).toLocaleString()}</td><td>{Number(call.cachedInputTokens || 0).toLocaleString()}</td><td>{Number(call.cacheWriteTokens || 0).toLocaleString()}</td><td>{Number(call.outputTokens || 0).toLocaleString()}</td><td>{Number(call.reasoningOutputTokens || 0).toLocaleString()}</td><td>{Number(call.totalTokens || 0).toLocaleString()}</td><td>{cost == null ? "Price not set" : formatAiUsd(cost)}</td></tr>; })}</tbody></table></div>}
    </section>
  </>;
}

interface StripeConnectionStatus {
  configured: boolean;
  connected: boolean;
  accountId: string | null;
  status: string | null;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted?: boolean;
  currentlyDue?: string[];
  disabledReason?: string | null;
  reason?: string | null;
}

type InvoiceLineDraft = {
  position: number;
  lineSource: string;
  personalTaskId: number | null;
  description: string;
  amount: string;
  receiptFileId: string;
  isNew: boolean;
};

type InvoiceCreateManualLine = {
  key: number;
  description: string;
  amount: string;
};

type InvoiceCreateTodoLine = {
  personalTaskId: number;
  description: string;
  amount: string;
};

function invoiceCurrencyDigits(currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency })
      .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    throw new Error("Invoice currency is not a valid three-letter currency code.");
  }
}

function invoiceAmountDraft(amountMinor: unknown, currency: string) {
  const digits = invoiceCurrencyDigits(currency);
  const divisor = 10 ** digits;
  const amount = Number(amountMinor);
  return Number.isSafeInteger(amount) && amount >= 0 ? (amount / divisor).toFixed(digits) : "";
}

function invoiceAmountMinor(amount: string, currency: string) {
  const digits = invoiceCurrencyDigits(currency);
  const pattern = digits > 0
    ? new RegExp(`^(?:0|[1-9]\\d*)(?:\\.(\\d{1,${digits}}))?$`)
    : /^(?:0|[1-9]\d*)$/;
  const match = pattern.exec(amount.trim());
  if (!match) throw new Error(`Every line amount must be zero or greater with at most ${digits} decimal places.`);
  const whole = Number(amount.trim().split(".")[0] ?? "0");
  const fraction = digits > 0 ? (match[1] || "").padEnd(digits, "0") : "";
  const minor = whole * (10 ** digits) + Number(fraction || 0);
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error("Every line amount must be zero or greater.");
  return minor;
}

function invoiceDraftAmountMinor(amount: string, currency: string) {
  return amount.trim() ? invoiceAmountMinor(amount, currency) : 0;
}

function formatInvoiceMoney(amountMinor: number, currency: string) {
  const divisor = 10 ** invoiceCurrencyDigits(currency);
  return new Intl.NumberFormat(undefined, { style: "currency", currency })
    .format(amountMinor / divisor);
}

function invoicePaymentMethodLabel(policy: string) {
  if (policy === "card_only") return "Credit card only";
  if (policy === "card_and_ach") return "Credit card and bank account";
  return "Bank account only (no credit cards)";
}

function invoicePaymentStatusLabel(invoice: Entity) {
  return textKey(invoice, "paymentStatus") === "paid" || textKey(invoice, "status") === "paid"
    ? "Paid" : "Unpaid";
}

function invoiceContactEmail(contact: Entity) {
  const methods = Array.isArray(contact.methods)
    ? contact.methods.filter((method): method is Entity => Boolean(method && typeof method === "object" && !Array.isArray(method)))
    : [];
  return textKey(methods.find((method) => textKey(method, "kind") === "email" && Boolean(method.canReceive)) || {}, "value");
}

function invoiceDueDateWarning(dueOn: string) {
  if (!dueOn) return "";
  const today = localToday();
  if (dueOn < today) return "This payment due date is in the past. You can still save this draft.";
  const distant = new Date(`${today}T12:00:00.000Z`);
  distant.setUTCFullYear(distant.getUTCFullYear() + 2);
  if (dueOn > distant.toISOString().slice(0, 10)) {
    return "This payment due date is more than two years away. You can still save this draft.";
  }
  return "";
}

function CreateInvoiceEditor({ contacts, todos, unavailableTodoIds, loading, loadError, onClose, onCreated }: {
  contacts: Entity[];
  todos: Entity[];
  unavailableTodoIds: Set<number>;
  loading: boolean;
  loadError: unknown;
  onClose: () => void;
  onCreated: (invoice: Entity) => void | Promise<void>;
}) {
  const [contactId, setContactId] = useState("");
  const [contactQuery, setContactQuery] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [paymentMethodPolicy, setPaymentMethodPolicy] = useState("ach_only");
  const [description, setDescription] = useState("");
  const [todoQuery, setTodoQuery] = useState("");
  const [todoLines, setTodoLines] = useState<InvoiceCreateTodoLine[]>([]);
  const [manualLines, setManualLines] = useState<InvoiceCreateManualLine[]>([{
    key: 1,
    description: "",
    amount: "",
  }]);
  const [showTodoPicker, setShowTodoPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selectedContact = contacts.find((contact) => String(contact.id) === contactId) ?? null;
  const contactMatches = contactQuery.trim() && !selectedContact
    ? contacts.filter((contact) => matchesSearch(contact, contactQuery)).slice(0, 20)
    : [];
  const normalizedCurrency = currency.trim().toUpperCase();
  const selectedTodoIds = new Set(todoLines.map((line) => line.personalTaskId));
  const todoMatches = todoQuery.trim()
    ? todos.filter((todo) => matchesSearch(todo, todoQuery)).slice(0, 30)
    : [];
  const startedManualLines = manualLines.filter((line) => line.description.trim() || line.amount.trim());
  const hasLineSource = todoLines.length > 0 || startedManualLines.length > 0;
  const dueDateWarning = invoiceDueDateWarning(dueOn);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !saving) onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, saving]);
  const selectContact = (contact: Entity) => {
    setError("");
    setContactId(String(contact.id));
    setContactQuery(`${textKey(contact, "displayName")} — ${invoiceContactEmail(contact)}`);
  };
  const addTodoLine = (todo: Entity) => {
    const todoId = Number(todo.id);
    if (!Number.isSafeInteger(todoId) || todoId <= 0 || selectedTodoIds.has(todoId) || unavailableTodoIds.has(todoId)) return;
    const savedAmount = Number(readKey(todo, "billableAmountMinor"));
    const savedCurrency = textKey(todo, "billableCurrency").toUpperCase();
    setError("");
    setTodoLines((current) => [...current, {
      personalTaskId: todoId,
      description: textKey(todo, "text"),
      amount: savedAmount > 0 && savedCurrency === normalizedCurrency
        ? invoiceAmountDraft(savedAmount, normalizedCurrency)
        : "",
    }]);
    setTodoQuery("");
  };
  const addManualLine = () => setManualLines((current) => [...current, {
    key: current.reduce((maximum, line) => Math.max(maximum, line.key), 0) + 1,
    description: "",
    amount: "",
  }]);
  const updateManualLine = (key: number, changes: Partial<InvoiceCreateManualLine>) => {
    setManualLines((current) => current.map((line) => line.key === key ? { ...line, ...changes } : line));
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      setError("Currency must be a three-letter code such as USD.");
      return;
    }
    if (!hasLineSource) {
      setError("Add an invoice line or connect a to-do.");
      return;
    }
    if (todoLines.length + startedManualLines.length > 100) {
      setError("An invoice can contain at most 100 lines.");
      return;
    }
    let preparedTodoLines;
    let preparedManualLines;
    try {
      preparedTodoLines = todoLines.map((line) => ({
        personal_task_id: line.personalTaskId,
        amount_minor: invoiceDraftAmountMinor(line.amount, normalizedCurrency),
        currency: normalizedCurrency,
      }));
      preparedManualLines = startedManualLines.map((line, index) => {
        if (!line.description.trim()) {
          throw new Error(`Manual line ${index + 1} needs a description.`);
        }
        return {
          description: line.description.trim(),
          amount_minor: invoiceDraftAmountMinor(line.amount, normalizedCurrency),
          currency: normalizedCurrency,
        };
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Check the manual invoice lines.");
      return;
    }
    setSaving(true);
    try {
      const result = await api<{ invoice: Entity }>("/api/payment-invoices/prepare", {
        method: "POST",
        body: JSON.stringify({
          ...(contactId ? { contact_id: Number(contactId) } : {}),
          ...(dueOn ? { due_on: dueOn } : {}),
          currency: normalizedCurrency,
          payment_method_policy: paymentMethodPolicy,
          description: description.trim() || null,
          ...(preparedTodoLines.length ? { todo_lines: preparedTodoLines } : {}),
          ...(preparedManualLines.length ? { manual_lines: preparedManualLines } : {}),
        }),
      });
      await onCreated(result.invoice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not prepare the invoice.");
    } finally {
      setSaving(false);
    }
  };
  return <div className="object-editor-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
    <section className="object-editor invoice-editor invoice-create-editor" role="dialog" aria-modal="true" aria-labelledby="invoice-create-title">
      <form onSubmit={(event) => void create(event)}>
        <header className="object-editor-heading"><div><p className="eyebrow">Payments</p><h2 id="invoice-create-title">Create invoice</h2></div><button className="button button--quiet" type="button" disabled={saving} onClick={onClose}>Close</button></header>
        <div className="invoice-create-grid">
          <div className="invoice-create-picker"><label htmlFor="invoice-payer-search">Payer <span className="field-hint">Optional</span></label><input id="invoice-payer-search" type="search" role="combobox" aria-expanded={Boolean(contactMatches.length)} aria-controls="invoice-payer-results" autoComplete="off" value={contactQuery} disabled={saving || loading} onChange={(event) => { setContactQuery(event.target.value); setContactId(""); setError(""); }} placeholder="Type a name or email" />
            {selectedContact && <div className="invoice-create-selection"><span><strong>{textKey(selectedContact, "displayName")}</strong><small>{invoiceContactEmail(selectedContact) || "No receivable email yet"}</small></span><button type="button" disabled={saving} onClick={() => { setContactId(""); setContactQuery(""); }}>Change</button></div>}
            {!selectedContact && contactQuery.trim() && <div className="invoice-create-results" id="invoice-payer-results" role="listbox">{contactMatches.map((contact) => <button type="button" role="option" aria-selected="false" key={String(contact.id)} onClick={() => selectContact(contact)}><strong>{textKey(contact, "displayName")}</strong><small>{invoiceContactEmail(contact) || "No receivable email yet"}</small></button>)}{!contactMatches.length && <p>No contacts match.</p>}</div>}
          </div>
          <label>Payment due date <span className="field-hint">Optional · when the customer should pay</span><input type="date" value={dueOn} disabled={saving} onChange={(event) => setDueOn(event.target.value)} />{dueDateWarning && <span className="invoice-date-warning" role="status">{dueDateWarning}</span>}</label>
          <label>Currency<input value={currency} maxLength={3} required disabled={saving} onChange={(event) => { setCurrency(event.target.value.toUpperCase()); setTodoLines((current) => current.map((line) => ({ ...line, amount: "" }))); }} /></label>
          <label>Payment methods<select value={paymentMethodPolicy} disabled={saving} onChange={(event) => setPaymentMethodPolicy(event.target.value)}><option value="ach_only">Bank account only (no credit cards)</option><option value="card_and_ach">Credit card and bank account</option><option value="card_only">Credit card only</option></select></label>
        </div>
        <label>Invoice description (Optional)<input value={description} maxLength={1000} disabled={saving} onChange={(event) => setDescription(event.target.value)} placeholder="What this invoice covers" /></label>
        <section className="invoice-create-source">
          <header><div><p className="eyebrow">Work</p><h3>Invoice lines</h3></div><div className="invoice-create-line-actions"><button className="button button--quiet" type="button" disabled={saving || todoLines.length + manualLines.length >= 100} onClick={addManualLine}>Add line</button><button className="button button--quiet" type="button" aria-expanded={showTodoPicker} disabled={saving || loading || todoLines.length + manualLines.length >= 100} onClick={() => setShowTodoPicker((current) => !current)}>Add from to-do</button></div></header>
          <div className="invoice-create-manual-lines">{manualLines.map((line, index) => <div key={line.key}><label>Description<input value={line.description} maxLength={1000} disabled={saving} onChange={(event) => updateManualLine(line.key, { description: event.target.value })} placeholder={`Manual line ${index + 1}`} /></label><label>Amount ({normalizedCurrency})<input value={line.amount} inputMode="decimal" disabled={saving} onChange={(event) => updateManualLine(line.key, { amount: event.target.value })} placeholder="0.00" /></label><button type="button" disabled={saving} onClick={() => setManualLines((current) => current.filter((candidate) => candidate.key !== line.key))}>Remove</button></div>)}</div>
          {todoLines.length > 0 && <div className="invoice-create-selected-todos">{todoLines.map((line) => <div key={line.personalTaskId}><span><strong>{line.description}</strong><small>Connected to-do #{line.personalTaskId}</small></span><label>Amount ({normalizedCurrency}) <span className="field-hint">Optional</span><input value={line.amount} inputMode="decimal" disabled={saving} onChange={(event) => setTodoLines((current) => current.map((candidate) => candidate.personalTaskId === line.personalTaskId ? { ...candidate, amount: event.target.value } : candidate))} placeholder="Leave blank" /></label><button type="button" disabled={saving} onClick={() => setTodoLines((current) => current.filter((candidate) => candidate.personalTaskId !== line.personalTaskId))}>Remove</button></div>)}</div>}
          {showTodoPicker && <div className="invoice-create-todo-picker"><label htmlFor="invoice-todo-search">Connect a to-do</label><input id="invoice-todo-search" autoFocus type="search" role="combobox" aria-expanded={Boolean(todoMatches.length)} aria-controls="invoice-todo-results" autoComplete="off" value={todoQuery} disabled={saving} onChange={(event) => setTodoQuery(event.target.value)} placeholder="Type to search all to-dos" /><div className="invoice-create-todos" id="invoice-todo-results">
            {todoQuery.trim() && todoMatches.map((todo) => {
              const todoId = Number(todo.id);
              const unavailable = unavailableTodoIds.has(todoId);
              const selected = selectedTodoIds.has(todoId);
              const savedAmount = Number(readKey(todo, "billableAmountMinor"));
              const savedCurrency = textKey(todo, "billableCurrency").toUpperCase();
              return <button className={unavailable ? "is-unavailable" : ""} type="button" role="option" aria-selected={selected} key={todoId} disabled={saving || unavailable || selected} onClick={() => addTodoLine(todo)}><span><strong>{textKey(todo, "text")}</strong><small>{textKey(todo, "groupName")} · {textKey(todo, "status")}{unavailable ? " · Already invoiced" : selected ? " · Added" : ""}</small></span><b>{savedAmount > 0 && savedCurrency ? `Saved price ${formatInvoiceMoney(savedAmount, savedCurrency)}` : "No saved price"}</b></button>;
            })}
            {!todoQuery.trim() && <p>Start typing to find a to-do by its text, group, status, or other details.</p>}
            {todoQuery.trim() && !todoMatches.length && <p>No to-dos match that search.</p>}
          </div></div>}
        </section>
        {loading && <p className="object-editor-state">Loading contacts and to-dos…</p>}
        <p className="object-editor-note">You only need one line to start. Payer, payment due date, and prices can be filled in later.</p>
      {Boolean(loadError) && <p className="form-error" role="alert">{loadError instanceof Error ? loadError.message : "Could not load invoice sources."}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <footer className="object-editor-actions"><button className="button button--quiet" type="button" disabled={saving} onClick={onClose}>Cancel</button><button className="button" type="submit" disabled={saving || loading || !hasLineSource}>{saving ? "Creating…" : "Create draft"}</button></footer>
      </form>
    </section>
  </div>;
}

function InvoiceEditor({ invoice, contacts, files, onClose, onChanged }: {
  invoice: Entity;
  contacts: Entity[];
  files: Entity[];
  onClose: () => void;
  onChanged: (invoice: Entity) => void | Promise<void>;
}) {
  const currency = textKey(invoice, "currency").toUpperCase();
  const invoiceId = Number(readKey(invoice, "invoiceId"));
  const sourceLines = Array.isArray(invoice.lines)
    ? invoice.lines.filter((line): line is Entity => Boolean(line && typeof line === "object" && !Array.isArray(line)))
    : [];
  const [lines, setLines] = useState<InvoiceLineDraft[]>(() => sourceLines.map((line, index) => ({
    position: Number(readKey(line, "position")) || index + 1,
    lineSource: textKey(line, "lineSource"),
    personalTaskId: readKey(line, "personalTaskId") == null ? null : Number(readKey(line, "personalTaskId")),
    description: textKey(line, "description"),
    amount: invoiceAmountDraft(readKey(line, "amountMinor"), currency),
    receiptFileId: line.receipt && typeof line.receipt === "object" && !Array.isArray(line.receipt)
      ? String(readKey(line.receipt as Entity, "fileId")) : "",
    isNew: false,
  })));
  const receiptFiles = files.filter((file) => ["application/pdf", "image/jpeg", "image/png"]
    .includes(textKey(file, "mimeType").toLowerCase()));
  const [paymentMethodPolicy, setPaymentMethodPolicy] = useState(textKey(invoice, "paymentMethodPolicy") || "ach_only");
  const [contactId, setContactId] = useState(readKey(invoice, "payerContactId") == null ? "" : String(readKey(invoice, "payerContactId")));
  const [dueOn, setDueOn] = useState(textKey(invoice, "dueOn"));
  const [description, setDescription] = useState(textKey(invoice, "description"));
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [openingPdf, setOpeningPdf] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [confirmingSend, setConfirmingSend] = useState(false);
  const [receiptPickerPosition, setReceiptPickerPosition] = useState<number | null>(null);
  const [error, setError] = useState("");
  const status = textKey(invoice, "status");
  const expired = Date.parse(textKey(invoice, "preparationExpiresAtUtc")) <= Date.now();
  const editable = status === "prepared" && !invoice.stripeInvoiceId;
  const payerEditable = editable || (status === "paid" && !invoice.stripeInvoiceId);
  const payerOnlyCorrection = payerEditable && !editable;
  const originalContactId = readKey(invoice, "payerContactId") == null ? "" : String(readKey(invoice, "payerContactId"));
  const selectedContact = contacts.find((contact) => String(contact.id) === contactId) ?? null;
  const payerEmail = contactId === originalContactId
    ? textKey(invoice, "payerEmail")
    : selectedContact ? invoiceContactEmail(selectedContact) : "";
  const busy = saving || sending || openingPdf || downloadingPdf;
  const editingLocked = busy || confirmingSend;
  const draftTotal = useMemo(() => {
    try { return lines.reduce((sum, line) => sum + invoiceDraftAmountMinor(line.amount, currency), 0); }
    catch { return null; }
  }, [currency, lines]);
  const sendReady = Boolean(contactId && payerEmail && dueOn && draftTotal != null && draftTotal > 0);
  const sendable = ["prepared", "failed", "sending"].includes(status)
    && sendReady && (!expired || Boolean(invoice.stripeInvoiceId));
  const hasChanges = contactId !== originalContactId
    || dueOn !== textKey(invoice, "dueOn")
    || paymentMethodPolicy !== textKey(invoice, "paymentMethodPolicy")
    || description.trim() !== textKey(invoice, "description").trim()
    || lines.some((line) => {
    const source = sourceLines.find((candidate) => Number(readKey(candidate, "position")) === line.position);
    if (!source || textKey(source, "description") !== line.description.trim()) return true;
    const sourceReceiptFileId = source.receipt && typeof source.receipt === "object" && !Array.isArray(source.receipt)
      ? String(readKey(source.receipt as Entity, "fileId")) : "";
    if (sourceReceiptFileId !== line.receiptFileId) return true;
    try { return Number(readKey(source, "amountMinor")) !== invoiceDraftAmountMinor(line.amount, currency); }
    catch { return true; }
  });
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [busy, onClose]);
  const updateLine = (index: number, changes: Partial<InvoiceLineDraft>) => {
    setLines((current) => current.map((line, lineIndex) => (
      lineIndex === index ? { ...line, ...changes } : line
    )));
  };
  const addLine = () => {
    setError("");
    setLines((current) => {
      if (current.length >= 100) return current;
      const nextPosition = current.reduce((maximum, line) => Math.max(maximum, line.position), 0) + 1;
      return [...current, {
        position: nextPosition,
        lineSource: "manual",
        personalTaskId: null,
        description: "",
        amount: "",
        receiptFileId: "",
        isNew: true,
      }];
    });
  };
  const removeNewLine = (position: number) => {
    setError("");
    setReceiptPickerPosition((current) => current === position ? null : current);
    setLines((current) => {
      const persisted = current.filter((line) => !line.isNew);
      const maximumPersistedPosition = persisted.reduce(
        (maximum, line) => Math.max(maximum, line.position),
        0,
      );
      return [
        ...persisted,
        ...current.filter((line) => line.isNew && line.position !== position)
          .map((line, index) => ({ ...line, position: maximumPersistedPosition + index + 1 })),
      ];
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!payerEditable || editingLocked) return;
    setSaving(true);
    setError("");
    try {
      const serializedLines = lines.map((line) => ({
        position: line.position,
        description: line.description.trim(),
        amountMinor: invoiceDraftAmountMinor(line.amount, currency),
      }));
      const update = payerOnlyCorrection ? {
        previewDigest: textKey(invoice, "previewDigest"),
        contactId: contactId ? Number(contactId) : null,
        paymentMethodPolicy,
        lines: serializedLines,
      } : {
        previewDigest: textKey(invoice, "previewDigest"),
        contactId: contactId ? Number(contactId) : null,
        dueOn: dueOn || null,
        paymentMethodPolicy,
        description: description.trim() || null,
        lines: serializedLines,
        receiptUpdates: lines.map((line) => ({
          position: line.position,
          fileId: line.receiptFileId ? Number(line.receiptFileId) : null,
        })),
      };
      const result = await api<{ invoice: Entity }>(`/api/payment-invoices/${invoiceId}`, {
        method: "PATCH",
        body: JSON.stringify(update),
      });
      await onChanged(result.invoice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the invoice preview.");
    } finally {
      setSaving(false);
    }
  };
  const send = async () => {
    if (!sendable || hasChanges || busy) return;
    setSending(true);
    setError("");
    try {
      const result = await api<{ invoice: Entity }>(`/api/payment-invoices/${invoiceId}/send`, {
        method: "POST",
        body: JSON.stringify({ previewDigest: textKey(invoice, "previewDigest") }),
      });
      setConfirmingSend(false);
      await onChanged(result.invoice);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send the invoice.");
    } finally {
      setSending(false);
    }
  };
  const openStripePdf = async () => {
    if (!invoice.stripeInvoiceId || busy) return;
    const pdfWindow = window.open("about:blank", "_blank");
    if (!pdfWindow) {
      setError("Allow pop-ups for this site to open the invoice PDF.");
      return;
    }
    pdfWindow.opener = null;
    setOpeningPdf(true);
    setError("");
    try {
      const result = await api<{ url: string }>(`/api/payment-invoices/${invoiceId}/pdf`);
      pdfWindow.location.replace(result.url);
    } catch (caught) {
      pdfWindow.close();
      setError(caught instanceof Error ? caught.message : "Could not open the invoice PDF.");
    } finally {
      setOpeningPdf(false);
    }
  };
  const previewPdf = async () => {
    if (busy || hasChanges) return;
    setOpeningPdf(true);
    setError("");
    try {
      await previewAuthenticated(`/api/payment-invoices/${invoiceId}/preview-pdf`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not preview the invoice PDF.");
    } finally {
      setOpeningPdf(false);
    }
  };
  const downloadPdf = async () => {
    if (busy || hasChanges) return;
    setDownloadingPdf(true);
    setError("");
    try {
      await downloadAuthenticated(`/api/payment-invoices/${invoiceId}/preview-pdf?download=true`, `invoice-${invoiceId}.pdf`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not download the invoice PDF.");
    } finally {
      setDownloadingPdf(false);
    }
  };
  const sendLabel = status === "failed" ? "Retry sending" : status === "sending" ? "Resume sending" : "Send invoice";
  return <div className="object-editor-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
    <section className="object-editor invoice-editor" role="dialog" aria-modal="true" aria-labelledby="invoice-editor-title">
      <form onSubmit={(event) => void save(event)}>
        <header className="object-editor-heading"><div><p className="eyebrow">Invoice #{invoiceId}</p><h2 id="invoice-editor-title">{textKey(invoice, "payerName") || "Invoice draft"}</h2></div><button className="button button--quiet" type="button" disabled={busy} onClick={onClose}>Close</button></header>
        <div className="invoice-create-grid">
          <label>Payer <span className="field-hint">{payerOnlyCorrection ? "Correctable on this local paid invoice" : "Optional until sending"}</span><select value={contactId} disabled={!payerEditable || editingLocked} onChange={(event) => setContactId(event.target.value)}><option value="">No payer selected</option>{contacts.map((contact) => <option value={String(contact.id)} key={String(contact.id)}>{textKey(contact, "displayName")}{invoiceContactEmail(contact) ? ` — ${invoiceContactEmail(contact)}` : " — no receivable email"}</option>)}</select></label>
          <label>Payment due date <span className="field-hint">Optional until sending · when the customer should pay</span><input type="date" value={dueOn} disabled={!editable || editingLocked} onChange={(event) => setDueOn(event.target.value)} />{invoiceDueDateWarning(dueOn) && <span className="invoice-date-warning" role="status">{invoiceDueDateWarning(dueOn)}</span>}</label>
        </div>
        <div className="invoice-editor-summary">
          <div><span>Email</span><strong>{payerEmail || "Not set"}</strong></div>
          <div><span>Due</span><strong>{dueOn ? formatLocalDate(dueOn) : "Not set"}</strong></div>
          <div><span>Payment status</span><strong>{invoicePaymentStatusLabel(invoice)}</strong></div>
          <div><span>Total</span><strong>{draftTotal == null ? "Invalid total" : formatInvoiceMoney(draftTotal, currency)}</strong></div>
        </div>
        <label className="invoice-editor-description"><span>Invoice description (Optional)</span><textarea value={description} maxLength={1000} readOnly={!editable || editingLocked} onChange={(event) => setDescription(event.target.value)} placeholder="What this invoice covers" /></label>
        <label className="invoice-payment-methods"><span>Payment methods</span><select value={paymentMethodPolicy} disabled={!editable || editingLocked} onChange={(event) => setPaymentMethodPolicy(event.target.value)}>
          <option value="ach_only">Bank account only (no credit cards)</option>
          <option value="card_and_ach">Credit card and bank account</option>
          <option value="card_only">Credit card only</option>
        </select><span>{editable ? "Choose which payment methods Stripe will offer on this invoice." : invoicePaymentMethodLabel(paymentMethodPolicy)}</span></label>
        <div className="invoice-line-list">
          {lines.map((line, index) => {
            const receiptFile = receiptFiles.find((file) => String(readKey(file, "fileId")) === line.receiptFileId);
            const sourceLine = sourceLines.find((candidate) => Number(readKey(candidate, "position")) === line.position);
            const sourceReceipt = sourceLine?.receipt && typeof sourceLine.receipt === "object" && !Array.isArray(sourceLine.receipt)
              ? sourceLine.receipt as Entity : null;
            const receiptName = receiptFile
              ? textKey(receiptFile, "title") || textKey(receiptFile, "originalFilename")
              : sourceReceipt ? textKey(sourceReceipt, "displayName") : "";
            const choosingReceipt = editable && receiptPickerPosition === line.position;
            return <article className="invoice-line-editor" key={line.position}>
              <div className="invoice-line-heading"><span>Line {line.position}</span><div className="invoice-line-heading-actions"><strong>{line.isNew ? "New manual line" : line.lineSource === "todo" && line.personalTaskId != null ? `To-do #${line.personalTaskId}` : "Manual line"}</strong>{editable && !line.receiptFileId && !choosingReceipt && <button className="invoice-line-receipt-add" type="button" disabled={editingLocked || !receiptFiles.length} onClick={() => setReceiptPickerPosition(line.position)}>+ Receipt</button>}{line.isNew && <button type="button" disabled={editingLocked} onClick={() => removeNewLine(line.position)}>Remove</button>}</div></div>
              <label className="invoice-line-description">Description<textarea value={line.description} maxLength={1000} required readOnly={!editable || editingLocked} onChange={(event) => updateLine(index, { description: event.target.value })} /></label>
              <label className="invoice-line-amount">Amount ({currency}) <span className="field-hint">Use 0.00 for no charge</span><input type="text" inputMode="decimal" value={line.amount} readOnly={!editable || editingLocked} onChange={(event) => updateLine(index, { amount: event.target.value })} placeholder="0.00" /></label>
              {(choosingReceipt || line.receiptFileId) && <div className="invoice-line-receipt">
                {choosingReceipt
                  ? <div className="invoice-line-receipt-picker">
                    <select autoFocus defaultValue="" aria-label={`Choose receipt for line ${line.position}`} disabled={editingLocked} onChange={(event) => {
                      updateLine(index, { receiptFileId: event.target.value });
                      setReceiptPickerPosition(null);
                    }}>
                      <option value="" disabled>Choose a receipt…</option>
                      {receiptFiles.map((file) => <option key={String(readKey(file, "fileId"))} value={String(readKey(file, "fileId"))}>{textKey(file, "title") || textKey(file, "originalFilename") || `File #${String(readKey(file, "fileId"))}`}</option>)}
                    </select>
                    <button className="button button--quiet" type="button" disabled={editingLocked} onClick={() => setReceiptPickerPosition(null)}>Cancel</button>
                  </div>
                  : line.receiptFileId
                    ? <div className="invoice-line-receipt-summary">
                      <span><strong>Receipt</strong>{receiptName || `File #${line.receiptFileId}`}</span>
                      {editable && <div><button className="button button--quiet" type="button" disabled={editingLocked || !receiptFiles.length} onClick={() => setReceiptPickerPosition(line.position)}>Change</button><button className="button button--quiet" type="button" disabled={editingLocked} onClick={() => updateLine(index, { receiptFileId: "" })}>Remove</button></div>}
                    </div>
                    : null}
              </div>}
            </article>;
          })}
        </div>
        {editable && <div className="invoice-line-toolbar"><span>{lines.length} of 100 lines</span><button className="button button--quiet" type="button" disabled={editingLocked || lines.length >= 100} onClick={addLine}>Add line</button></div>}
        {editable
          ? <p className="object-editor-note">Payer, payment due date, and a positive invoice total are required only when you send. Individual lines may be $0.00. Saving creates a new preview digest and expiry, invalidating any earlier send confirmation.</p>
          : payerOnlyCorrection
            ? <p className="object-editor-note">This local paid invoice is read-only except for correcting its payer contact.</p>
            : <p className="object-editor-state">This invoice has left local preview status, so its details and line snapshots are read-only.</p>}
        {editable && !sendReady && <p className="object-editor-state">This draft is saved. Add a payer with a receivable email, a due date, and a positive invoice total before sending. Zero-dollar lines are allowed.</p>}
        {sendable && hasChanges && <p className="object-editor-state">Save your line changes before previewing, downloading, or sending this invoice.</p>}
        {confirmingSend && <section className="invoice-send-confirmation" aria-label="Confirm invoice send">
          <p>Send <strong>{formatInvoiceMoney(Number(readKey(invoice, "amountMinor")), currency)}</strong> to <strong>{selectedContact ? textKey(selectedContact, "displayName") : textKey(invoice, "payerName")}</strong> at <strong>{payerEmail}</strong>, due {formatLocalDate(dueOn)}, accepting <strong>{invoicePaymentMethodLabel(paymentMethodPolicy).toLowerCase()}</strong>?</p>
          <div><button className="button button--quiet" type="button" disabled={sending} onClick={() => setConfirmingSend(false)}>Not yet</button><button className="button" type="button" disabled={sending} onClick={() => void send()}>{sending ? "Sending…" : "Yes, send invoice"}</button></div>
        </section>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <footer className="object-editor-actions"><div className="invoice-pdf-actions"><button className="button button--quiet" type="button" disabled={busy || confirmingSend || hasChanges} onClick={() => void previewPdf()}>{openingPdf ? "Opening preview…" : "Preview PDF"}</button><button className="button button--quiet" type="button" disabled={busy || confirmingSend || hasChanges} onClick={() => void downloadPdf()}>{downloadingPdf ? "Downloading…" : "Download PDF"}</button>{Boolean(invoice.stripeInvoiceId) && <button className="button button--quiet" type="button" disabled={busy || confirmingSend} onClick={() => void openStripePdf()}>{openingPdf ? "Opening PDF…" : "Open Stripe PDF"}</button>}</div><button className="button button--quiet" type="button" disabled={busy} onClick={onClose}>{payerEditable ? "Cancel" : "Close"}</button>{payerEditable && <button className="button button--quiet" type="submit" disabled={editingLocked || !lines.length || !hasChanges}>{saving ? "Saving…" : payerOnlyCorrection ? "Save payer" : "Save changes"}</button>}{sendable && !confirmingSend && <button className="button" type="button" disabled={busy || hasChanges} onClick={() => { setError(""); setConfirmingSend(true); }}>{sendLabel}</button>}</footer>
      </form>
    </section>
  </div>;
}

function PaymentsScreen() {
  const { data: statusData, error: statusError, loading: statusLoading, reload: reloadStatus } = useApi<{ stripe: StripeConnectionStatus }>("/api/payments/stripe/status");
  const { data: invoiceData, error: invoiceError, loading: invoicesLoading, reload: reloadInvoices } = useApi<{ count: number; invoices: Entity[] }>("/api/payment-invoices?limit=100");
  const { data: contactData, error: contactError, loading: contactsLoading } = useApi<{ contacts: Entity[] }>("/api/contacts?scope=active&limit=10000");
  const { data: todoData, error: todoError, loading: todosLoading } = useApi<{ todos: Entity[] }>("/api/todos?scope=all&limit=10000");
  const { data: fileData } = useApi<{ files: Entity[] }>("/api/files?limit=500");
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<Entity | null>(null);
  const stripe = statusData?.stripe;
  const invoices = useMemo(() => [...(invoiceData?.invoices ?? [])].sort((left, right) => {
    const leftCreated = Date.parse(textKey(left, "createdAtUtc"));
    const rightCreated = Date.parse(textKey(right, "createdAtUtc"));
    if (Number.isFinite(leftCreated) && Number.isFinite(rightCreated) && leftCreated !== rightCreated) {
      return rightCreated - leftCreated;
    }
    return Number(readKey(right, "invoiceId")) - Number(readKey(left, "invoiceId"));
  }), [invoiceData?.invoices]);
  const unavailableTodoIds = useMemo(() => {
    const result = new Set<number>();
    const activeStatuses = new Set(["prepared", "sending", "open", "processing", "paid", "failed"]);
    for (const invoice of invoices) {
      const status = textKey(invoice, "status");
      if (!activeStatuses.has(status)) continue;
      const localPreviewExpired = ["prepared", "sending", "failed"].includes(status)
        && !invoice.stripeInvoiceId
        && Date.parse(textKey(invoice, "preparationExpiresAtUtc")) <= Date.now();
      if (localPreviewExpired) continue;
      if (!Array.isArray(invoice.lines)) continue;
      for (const line of invoice.lines) {
        if (!line || typeof line !== "object" || Array.isArray(line)) continue;
        const todoId = Number(readKey(line as Entity, "personalTaskId"));
        if (Number.isSafeInteger(todoId) && todoId > 0) result.add(todoId);
      }
    }
    return result;
  }, [invoices]);
  const connect = async () => {
    setConnecting(true);
    setConnectError("");
    try {
      const result = await api<{ url: string }>("/api/payments/stripe/oauth/start", { method: "POST" });
      window.location.assign(result.url);
    } catch (caught) {
      setConnectError(caught instanceof Error ? caught.message : "Could not start Stripe Connect.");
      setConnecting(false);
    }
  };
  const refresh = () => { void reloadStatus(); void reloadInvoices(); };
  return <>
    <PageHeading eyebrow="Money received through your work" title="Payments" detail="Create, review, and send invoices through your connected Stripe account." actions={<><button className="button" type="button" onClick={() => setCreatingInvoice(true)}>Create invoice</button><button className="button button--quiet" type="button" onClick={refresh}>Refresh</button></>} />
    {statusLoading && <Loading label="Checking Stripe" />}
    {statusError && <ErrorState error={statusError} retry={reloadStatus} />}
    {stripe && <section className="entity-card">
      <div className="entity-meta"><span className="pill">Stripe Connect</span><span>{stripe.status || (stripe.configured ? "Not connected" : "Needs platform settings")}</span></div>
      <h2>{stripe.connected ? "Receiving account connected" : "Connect a receiving account"}</h2>
      <p>{stripe.connected
        ? `${stripe.accountId || "Stripe account"} · Charges ${stripe.chargesEnabled ? "enabled" : "not enabled"} · Payouts ${stripe.payoutsEnabled ? "enabled" : "not enabled"}`
        : stripe.reason || "Finish the Time v3 Stripe platform configuration, then connect the account that should receive payments."}</p>
      {stripe.disabledReason && <p className="form-error">Stripe restriction: {stripe.disabledReason}</p>}
      {Boolean(stripe.currentlyDue?.length) && <p>Still required by Stripe: {stripe.currentlyDue!.join(", ")}</p>}
      {!stripe.connected && <button className="button" type="button" disabled={!stripe.configured || connecting} onClick={() => void connect()}>{connecting ? "Opening Stripe…" : "Connect Stripe account"}</button>}
      {connectError && <p className="form-error" role="alert">{connectError}</p>}
    </section>}
    <section className="page-heading"><div><p className="eyebrow">Invoice history</p><h2>Invoices</h2></div><span className="invoice-sort-label">Newest first</span></section>
    {invoicesLoading && <Loading label="Loading invoices" />}
    {invoiceError && <ErrorState error={invoiceError} retry={reloadInvoices} />}
    {!invoicesLoading && !invoiceError && !invoiceData?.invoices?.length && <Empty>No invoices yet. Create one here or ask the Agent to prepare one.</Empty>}
    <div className="invoice-history-list">{invoices.map((invoice) => <InvoiceCard
      key={String(invoice.invoiceId)}
      object={objectCardData({
        id: Number(invoice.invoiceId), type: "payments.invoice", label: "Payment invoice",
        display: textKey(invoice, "payerName") || `Invoice #${String(invoice.invoiceId)}`,
        body: textKey(invoice, "description") || textKey(invoice, "payerEmail") || `${Array.isArray(invoice.lines) ? invoice.lines.length : 0} invoice line(s)`,
        attributes: [
          { label: "Amount", value: formatInvoiceMoney(Number(readKey(invoice, "amountMinor")), textKey(invoice, "currency")) },
          { label: "Due", value: textKey(invoice, "dueOn") ? formatLocalDate(textKey(invoice, "dueOn")) : "Not set" },
          { label: "Created", value: formatDisplayDate(textKey(invoice, "createdAtUtc")) },
          { label: "ID", value: `#${String(invoice.invoiceId)}` },
        ],
        badges: [invoicePaymentStatusLabel(invoice)],
      })}
      onEdit={() => setSelectedInvoice(invoice)}
      controls={<ObjectSelectionControls identity={invoiceIdentity(invoice)} subject={`invoice ${String(invoice.invoiceId)}`} />}
      actions={Boolean(invoice.hostedInvoiceUrl) ? [{ key: "stripe", label: "Open Stripe", href: String(invoice.hostedInvoiceUrl), external: true }] : []}
    />)}</div>
    {selectedInvoice && <InvoiceEditor
      key={`${String(selectedInvoice.invoiceId)}:${textKey(selectedInvoice, "previewDigest")}`}
      invoice={selectedInvoice}
      contacts={contactData?.contacts ?? []}
      files={fileData?.files ?? []}
      onClose={() => setSelectedInvoice(null)}
      onChanged={async (updated) => { setSelectedInvoice(updated); await reloadInvoices(); }}
    />}
    {creatingInvoice && <CreateInvoiceEditor
      contacts={contactData?.contacts ?? []}
      todos={todoData?.todos ?? []}
      unavailableTodoIds={unavailableTodoIds}
      loading={contactsLoading || todosLoading}
      loadError={contactError || todoError}
      onClose={() => setCreatingInvoice(false)}
      onCreated={(invoice) => { setCreatingInvoice(false); setSelectedInvoice(invoice); void reloadInvoices(); }}
    />}
  </>;
}

function DailyPaperRoute() {
  const parameters = new URLSearchParams(location.search);
  const timeZone = parameters.get("timeZone") || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const query = parameters.get("snapshot")
    ? new URLSearchParams({ snapshot: parameters.get("snapshot")! })
    : new URLSearchParams({ date: parameters.get("date") || localToday(timeZone), timeZone, paperSize: parameters.get("paperSize") || "letter" });
  const { data, error, loading } = useApi<DailyPaperModel>(`/api/daily-paper?${query}`);
  useEffect(() => { if (!data) return; void document.fonts.ready.then(() => { window.__DAILY_PAPER_READY__ = true; }); }, [data]);
  if (loading) return <Loading label="Laying out weekly paper" />;
  if (error) return <ErrorState error={error} />;
  return data ? <DailyPaper model={data} /> : null;
}

function Workspace() {
  const fromHash = location.hash.slice(1);
  const [view, setView] = useState(navigation.some(([id]) => id === fromHash) ? fromHash : "agent");
  const [experience, setExperience] = useState<"full" | "light" | null>(null);
  const musicPlayer = useWebMusicPlayer(view === "music");
  const [calendarGenerationNotice, setCalendarGenerationNotice] = useState<string | null>(null);
  const [agentDraft, setAgentDraft] = useState("");
  const [agentObjectSelections, setAgentObjectSelections] = useState<SelectedObjectCandidate[]>([]);
  const [agentSelectionNotice, setAgentSelectionNotice] = useState<string | null>(null);
  const [agentComposerSelection, setAgentComposerSelection] = useState<ComposerTextSelection | null>(null);
  const [agentComposerCursorRequest, setAgentComposerCursorRequest] = useState<{ position: number; revision: number } | null>(null);
  const [requestRefreshKey, setRequestRefreshKey] = useState(0);
  const [optimisticRequests, setOptimisticRequests] = useState<RequestRecord[]>([]);
  const [traceRequestId, setTraceRequestId] = useState<string | null>(null);
  const [requestTrace, setRequestTrace] = useState<RequestTrace | null>(null);
  const [traceError, setTraceError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    void fetch("/api/auth/session", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error("Token mode");
      return response.json() as Promise<{ person?: { experience?: "full" | "light" } }>;
    }).then((session) => { if (active) setExperience(session.person?.experience || "full"); })
      .catch(() => { if (active) setExperience("full"); });
    return () => { active = false; };
  }, []);
  const visibleNavigation = experience === "light"
    ? navigation.filter(([id]) => id === "contacts" || id === "correspondence" || id === "account")
    : navigation;
  useEffect(() => {
    if (experience === "light" && !visibleNavigation.some(([id]) => id === view)) {
      setView("correspondence"); history.replaceState(null, "", "#correspondence");
    }
  }, [experience, view, visibleNavigation]);
  const go = (next: string) => {
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.delete("managedPersonId");
    nextUrl.hash = next;
    history.replaceState(null, "", `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
    setView(next);
  };
  const changeObjectSelections = (identities: SelectedObjectCandidate[], selected: boolean) => {
    const identityKeys = new Set(identities.map(objectSelectionKey));
    if (!selected) {
      const removedMentions = agentObjectSelections
        .filter((candidate) => identityKeys.has(objectSelectionKey(candidate)) && candidate.selectionOrigin === "mention")
        .map(({ mention }) => mention);
      setAgentObjectSelections((current) => current.filter((candidate) => !identityKeys.has(objectSelectionKey(candidate))));
      if (removedMentions.length) {
        setAgentDraft((current) => removedMentions.reduce((draft, mention) => draft.replaceAll(mention, ""), current).replace(/ {2,}/gu, " ").trimStart());
      }
      setAgentSelectionNotice(null);
      return;
    }
    const existingKeys = new Set(agentObjectSelections.map(objectSelectionKey));
    const additions = identities.filter((identity, index) => {
      const key = objectSelectionKey(identity);
      return !existingKeys.has(key) && identities.findIndex((candidate) => objectSelectionKey(candidate) === key) === index;
    });
    if (agentObjectSelections.length + additions.length > maximumObjectReferences) {
      setAgentSelectionNotice(`A request can reference at most ${maximumObjectReferences} objects. Nothing was selected or truncated.`);
      return;
    }
    setAgentSelectionNotice(null);
    setAgentObjectSelections((current) => [...current, ...additions.map((identity) => ({ ...identity, selectionOrigin: "card" as const }))]);
  };
  const toggleObjectSelection = (identity: SelectedObjectCandidate) => {
    const selected = agentObjectSelections.some((candidate) => objectSelectionKey(candidate) === objectSelectionKey(identity));
    changeObjectSelections([identity], !selected);
  };
  const reuseObjectMention = (selection: PersistedObjectCandidate) => {
    const selectionKey = objectSelectionKey(selection);
    const existingSelection = agentObjectSelections.find((candidate) => objectSelectionKey(candidate) === selectionKey);
    const existingMentionStart = agentDraft.indexOf(selection.mention);
    if (!existingSelection && agentObjectSelections.length >= maximumObjectReferences) {
      setAgentSelectionNotice(`A request can reference at most ${maximumObjectReferences} objects. Nothing was selected or truncated.`);
      return;
    }
    const idSuffix = ` #${String(selection.id)}`;
    const labelStart = selection.mention.lastIndexOf(" — ");
    const labelEnd = selection.mention.endsWith(idSuffix)
      ? selection.mention.length - idSuffix.length
      : -1;
    const label = labelStart >= 0 && labelEnd > labelStart + 3
      ? selection.mention.slice(labelStart + 3, labelEnd)
      : "Object";
    const stagedSelection: SelectedObjectCandidate = {
      ...selection,
      label,
      selectionOrigin: "mention",
    };
    let cursor = existingMentionStart < 0 ? null : existingMentionStart + selection.mention.length;
    if (existingMentionStart < 0) {
      const inserted = insertObjectMentions(agentDraft, [selection.mention], agentComposerSelection);
      setAgentDraft(inserted.value);
      cursor = inserted.cursor;
    }
    setAgentObjectSelections((current) => [
      ...current.filter((candidate) => objectSelectionKey(candidate) !== selectionKey),
      stagedSelection,
    ]);
    setAgentSelectionNotice(existingMentionStart < 0
      ? `${selection.display} was added to the next request.`
      : `${selection.display} is already in the next request.`);
    setAgentComposerSelection({ start: cursor!, end: cursor! });
    setAgentComposerCursorRequest((current) => ({
      position: cursor!,
      revision: (current?.revision ?? 0) + 1,
    }));
  };
  const showTrace = async (requestId: string) => {
    setTraceRequestId(requestId);
    setRequestTrace(null);
    setTraceError(null);
    try { setRequestTrace(await api<RequestTrace>(`/api/requests/${encodeURIComponent(requestId)}/trace`)); }
    catch (caught) { setTraceError(caught); }
  };
  let screen: ReactNode;
  if (view === "agent") screen = <AgentScreen
    onShowTrace={(requestId) => void showTrace(requestId)}
    onReuseObjectMention={reuseObjectMention}
    refreshKey={requestRefreshKey}
    optimisticRequests={optimisticRequests}
    onRequestsObserved={(requestIds) => {
      const observed = new Set(requestIds);
      setOptimisticRequests((current) => current.filter(({ requestId }) => !observed.has(requestId)));
    }}
  />;
  else if (view === "search") screen = <GlobalSearchScreen />;
  else if (view === "calendar") screen = <CalendarScreen generationNotice={calendarGenerationNotice} dismissGenerationNotice={() => setCalendarGenerationNotice(null)} />;
  else if (view === "todos") screen = <TodoScreen />;
  else if (view === "things") screen = <ThingsScreen />;
  else if (view === "contacts") screen = <ContactsScreen />;
  else if (view === "hats") screen = <HatsScreen />;
  else if (view === "routine") screen = <RoutineScreen onGenerated={(message) => { setCalendarGenerationNotice(message); go("calendar"); }} />;
  else if (view === "journal") screen = <JournalScreen />;
  else if (view === "payments") screen = <PaymentsScreen />;
  else if (view === "account") screen = <AccountScreen usage={<UsageScreen />} />;
  else if (view === "content") screen = <LibraryScreen />;
  else if (view === "files") screen = <FilesScreen />;
  else if (view === "music") screen = <MusicScreen player={musicPlayer} />;
  else if (view === "correspondence") screen = <CorrespondenceScreen />;
  else screen = <GenericScreen kind={view as keyof typeof genericScreens} />;
  return <ObjectSelectionProvider selections={agentObjectSelections} toggleSelection={toggleObjectSelection} changeSelections={changeObjectSelections}><div className={`app-shell${musicPlayer.queue.length ? " has-music-player" : ""}`}><aside className="sidebar"><a className="brand" href="/app"><img src="/brand/icon-192-opaque.png" alt="" /><span>Time v3<br />Agent</span></a><nav>{visibleNavigation.map(([id, label]) => <button className={view === id ? "active" : ""} onClick={() => go(id)} key={id}><NavigationIcon id={id} label={label} />{label}</button>)}</nav></aside><main className="workspace">{screen}</main>{musicPlayer.element}{experience !== "light" && <AgentComposer
    text={agentDraft}
    setText={setAgentDraft}
    selections={agentObjectSelections}
    setSelections={setAgentObjectSelections}
    selectionNotice={agentSelectionNotice}
    clearSelectionNotice={() => setAgentSelectionNotice(null)}
    cursorRequest={agentComposerCursorRequest}
    onSelectionChange={setAgentComposerSelection}
    onSubmitted={(request) => {
      setAgentComposerSelection(null);
      setAgentComposerCursorRequest(null);
      setOptimisticRequests((current) => [request, ...current.filter(({ requestId }) => requestId !== request.requestId)]);
      setRequestRefreshKey((current) => current + 1);
    }}
  />}{traceRequestId && <TracePanel requestId={traceRequestId} trace={requestTrace} error={traceError}
    onRefresh={() => void showTrace(traceRequestId)} onClose={() => setTraceRequestId(null)} />}</div></ObjectSelectionProvider>;
}

export default function App() {
  if (["/login", "/register", "/verify", "/forgot-password", "/reset-password"].includes(location.pathname)) {
    return <AuthApp />;
  }
  const isPaper = new URLSearchParams(location.search).get("paper") === "daily";
  if (isPaper) return <DailyPaperRoute />;
  return <AccessGate><Workspace /></AccessGate>;
}

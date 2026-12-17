import {
  type ChangeEvent, type KeyboardEvent, type RefObject,
  useCallback, useEffect, useMemo, useRef, useState,
} from "react";
import { matchingObjectTitles } from "../../../src/search/object-title-matching.mjs";
import { mentionSequence, sequencedTitle } from "../../../src/sequence-title.mjs";
import { api } from "../api";
import type {
  ObjectSearchCandidate, PersistedObjectCandidate, SelectedObjectCandidate,
} from "../types";
import { descriptiveObjectMention, maximumObjectReferences } from "../object-references";
import { objectSelectionKey } from "./ObjectSelectionContext";

export const objectReferenceDragType = "application/x-agent-object-reference";

const groupOrder = [
  ["Contacts", ["contacts."]],
  ["Events", ["calendar.event"]],
  ["To-dos", ["todos."]],
  ["Routines", ["calendar.routine"]],
  ["Files", ["files."]],
  ["Journal", ["journal."]],
  ["Correspondence", ["correspondence."]],
  ["Library and video", ["video."]],
  ["Profile", ["profile."]],
] as const;

type ObjectTitle = Omit<ObjectSearchCandidate, "matchedOn"> & { groupName?: string };
type ObjectTitleList = { objects: ObjectTitle[]; complete: boolean };
type TitleLookup = { query: string; objects?: ObjectTitle[]; error?: string };

const titleResultLimit = 48;
const recentTitleLimit = 96;
const titleCatalogRefreshMs = 60_000;

function mergeTitles(newer: ObjectTitle[], older: ObjectTitle[]) {
  const existing = new Set(newer.map(({ ref }) => ref));
  return [...newer, ...older.filter(({ ref }) => !existing.has(ref))];
}

interface ActiveMention {
  start: number;
  end: number;
  query: string;
}

type MentionSelection = Pick<SelectedObjectCandidate, "mention" | "ref" | "display">;

interface MentionSegment<T extends MentionSelection = MentionSelection> {
  start: number;
  end: number;
  text: string;
  selection?: T;
}

interface MentionPopover {
  selection: SelectedObjectCandidate;
  left: number;
  bottom: number;
}

function groupFor(type: string) {
  return groupOrder.find(([, prefixes]) => prefixes.some((prefix) => type.startsWith(prefix)))?.[0]
    || "Other";
}

function mentionAtCursor(value: string, cursor: number, selections: SelectedObjectCandidate[]) {
  const prefix = value.slice(0, cursor);
  const match = /(^|[\s([{])@([^@\n]{0,100})$/u.exec(prefix);
  if (!match || /[,;:!?()[\]{}]/u.test(match[2])) return null;
  const start = match.index + match[1].length;
  const fragment = match[2];
  const exactSelection = selections.find(({ mention }) => mention === `@${fragment}`);
  if (exactSelection) return null;
  const selectedPrefix = selections.find(({ display, mention }) =>
    fragment.startsWith(`${display} `) || prefix.startsWith(`${mention} `, start),
  );
  if (selectedPrefix) return null;
  return { start, end: cursor, query: fragment.trimStart() } satisfies ActiveMention;
}

function sequenceLabel(candidate: ObjectTitle) {
  return candidate.sequence == null ? undefined : `${candidate.groupName || candidate.label} · #${candidate.sequence}`;
}

function submissionCandidate(candidate: ObjectTitle): SelectedObjectCandidate {
  return {
    mention: descriptiveObjectMention({
      display: sequencedTitle(candidate.title, candidate.sequence), label: candidate.label, id: candidate.id,
    }),
    type: candidate.domainType,
    source: candidate.source,
    id: candidate.id,
    ref: candidate.ref,
    display: candidate.title,
    label: candidate.label,
    detail: sequenceLabel(candidate) ?? candidate.detail,
    selectionOrigin: "mention",
  };
}

function mentionSegments<T extends MentionSelection>(
  value: string,
  selections: T[],
) {
  const matches: MentionSegment<T>[] = [];
  for (const selection of selections) {
    let offset = 0;
    while (offset < value.length) {
      const start = value.indexOf(selection.mention, offset);
      if (start < 0) break;
      const end = start + selection.mention.length;
      const before = value[start - 1] ?? "";
      const after = value[end] ?? "";
      if ((!before || /[\s([{]/u.test(before))
          && (!after || /[\s,.;:!?()[\]{}]/u.test(after))) {
        matches.push({ start, end, text: selection.mention, selection });
      }
      offset = end;
    }
  }
  matches.sort((left, right) => left.start - right.start || right.end - left.end);
  const segments: MentionSegment<T>[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    if (match.start > cursor) {
      segments.push({ start: cursor, end: match.start, text: value.slice(cursor, match.start) });
    }
    segments.push(match);
    cursor = match.end;
  }
  if (cursor < value.length) segments.push({ start: cursor, end: value.length, text: value.slice(cursor) });
  return segments;
}

function unmentionedSelections<T extends PersistedObjectCandidate>(segments: MentionSegment<T>[], selections: T[]) {
  const inline = new Set(segments.flatMap(({ selection }) => selection ? [objectSelectionKey(selection)] : []));
  return selections.filter((selection) => !inline.has(objectSelectionKey(selection)));
}

function objectReferenceName(selection: PersistedObjectCandidate) {
  return selection.occurrenceStartsAtUtc
    ? `${selection.mention} (${new Date(selection.occurrenceStartsAtUtc).toLocaleString()})`
    : selection.mention;
}

export function ObjectMentionText({
  value, selections, onSelect,
}: {
  value: string;
  selections: PersistedObjectCandidate[];
  onSelect: (selection: PersistedObjectCandidate) => void;
}) {
  const segments = mentionSegments(value, selections);
  const referenceButton = (selection: PersistedObjectCandidate, name: string) => (
    <button
      type="button"
      className="mention-inline-token request-object-reference"
      title={`Use ${name} in the next request`}
      aria-label={`Use ${name} in the next Agent request`}
      onClick={() => onSelect(selection)}
    >
      {name}
    </button>
  );
  return <>
    {segments.map(({ selection, start, text }) => <span key={start}>
      {selection ? referenceButton(selection, text) : text}
    </span>)}
    {unmentionedSelections(segments, selections).map((selection) => (
      <span key={objectSelectionKey(selection)}> {referenceButton(selection, objectReferenceName(selection))}</span>
    ))}
  </>;
}

export function UnmentionedObjectReferences<T extends PersistedObjectCandidate>({
  value, selections, onSelect,
}: {
  value: string;
  selections: T[];
  onSelect: (selection: T) => void;
}) {
  const attached = unmentionedSelections(mentionSegments(value, selections), selections);
  if (!attached.length) return null;

  return <ul className="attached-object-references" aria-label="Attached objects">
    {attached.map((selection) => {
      const key = objectSelectionKey(selection);
      const name = objectReferenceName(selection);
      return <li key={key}><button
        className="mention-inline-token request-object-reference"
        type="button"
        draggable
        title="Drag into the request or click to insert at the cursor"
        aria-label={`Insert ${name} at the cursor`}
        onClick={() => onSelect(selection)}
        onDragStart={(event) => {
          event.dataTransfer.setData(objectReferenceDragType, key);
          event.dataTransfer.effectAllowed = "copy";
        }}
      >{name}</button></li>;
    })}
  </ul>;
}

export function removeObjectMentions(
  value: string, selections: SelectedObjectCandidate[], keys?: Set<string>,
) {
  const segments = mentionSegments(value, selections);
  const keep = ({ selection }: MentionSegment<SelectedObjectCandidate>) =>
    !selection || (keys !== undefined && !keys.has(objectSelectionKey(selection)));
  const retained = segments.filter(keep);
  if (retained.length === segments.length) return value;
  return retained.map(({ text }) => text).join("")
    .replace(/ {2,}/gu, " ").trimStart();
}

export function ObjectMentionInput({
  value, onChange, selections, onSelectionsChange, onSelectionChange, onObjectDrop, textareaRef,
}: {
  value: string;
  onChange: (value: string) => void;
  selections: SelectedObjectCandidate[];
  onSelectionsChange: (selections: SelectedObjectCandidate[]) => void;
  onSelectionChange: (selection: { start: number; end: number }) => void;
  onObjectDrop: (key: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [activeMention, setActiveMention] = useState<ActiveMention | null>(null);
  const [catalog, setCatalog] = useState<ObjectTitleList>({ objects: [], complete: false });
  const [recentTitles, setRecentTitles] = useState<ObjectTitle[]>([]);
  const [lookup, setLookup] = useState<TitleLookup | null>(null);
  const [activeRef, setActiveRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [popover, setPopover] = useState<MentionPopover | null>(null);
  const catalogRequest = useRef<AbortController | null>(null);
  const catalogRequestedAt = useRef<number | null>(null);
  const query = activeMention?.query.trim() || "";
  const open = activeMention !== null;

  const loadCatalog = useCallback(() => {
    if (catalogRequest.current || (catalogRequestedAt.current != null
      && Date.now() - catalogRequestedAt.current < titleCatalogRefreshMs)) return;
    const controller = new AbortController();
    catalogRequest.current = controller;
    catalogRequestedAt.current = Date.now();
    void api<ObjectTitleList>("/api/native-objects/search?titles=1", { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        setCatalog(response);
        setRecentTitles([]);
      })
      .catch(() => {
        // The debounced title lookup is still available when preloading fails.
      })
      .finally(() => {
        if (catalogRequest.current === controller) catalogRequest.current = null;
      });
  }, []);

  useEffect(() => () => {
    catalogRequest.current?.abort();
    catalogRequest.current = null;
    catalogRequestedAt.current = null;
  }, []);

  useEffect(() => {
    if (open) loadCatalog();
  }, [open, loadCatalog]);

  useEffect(() => {
    if (!query || catalog.complete) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { objects } = await api<ObjectTitleList>(
          `/api/native-objects/search?titles=1&q=${encodeURIComponent(query)}&limit=${titleResultLimit}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setLookup({ query, objects });
        setRecentTitles((current) => mergeTitles(objects, current).slice(0, recentTitleLimit));
      } catch (caught) {
        if (!controller.signal.aborted) {
          setLookup({ query, error: caught instanceof Error ? caught.message : String(caught) });
        }
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, catalog.complete]);

  const currentLookup = !catalog.complete && lookup?.query === query ? lookup : null;
  const loading = Boolean(query && !catalog.complete && !currentLookup);
  const results = useMemo(() => currentLookup?.objects ?? matchingObjectTitles(
    mergeTitles(recentTitles, catalog.objects), query, titleResultLimit,
  ), [catalog.objects, currentLookup, query, recentTitles]);
  const grouped = useMemo(() => {
    const groups = new Map<string, ObjectTitle[]>();
    for (const candidate of results) {
      const group = groupFor(candidate.domainType);
      const entries = groups.get(group) || [];
      entries.push(candidate);
      groups.set(group, entries);
    }
    const names = [...groupOrder.map(([name]) => name), "Other"];
    return names.flatMap((name) => groups.has(name) ? [[name, groups.get(name)!] as const] : []);
  }, [results]);
  const orderedResults = grouped.flatMap(([, candidates]) => candidates);
  const activeIndex = Math.max(0, orderedResults.findIndex(({ ref }) => ref === activeRef));
  const highlightedSegments = useMemo(() => mentionSegments(value, selections), [value, selections]);

  const update = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.target.value;
    const cursor = event.target.selectionStart ?? next.length;
    const selectionEnd = event.target.selectionEnd ?? cursor;
    onChange(next);
    setActiveRef(null);
    setError(null);
    onSelectionChange({ start: cursor, end: selectionEnd });
    onSelectionsChange(selections.filter(({ mention, selectionOrigin }) => (
      selectionOrigin === "card" || next.includes(mention)
    )));
    setActiveMention(mentionAtCursor(next, cursor, selections));
  };

  const refreshAtCursor = () => {
    const field = textareaRef.current;
    if (!field) return;
    const start = field.selectionStart ?? value.length;
    const end = field.selectionEnd ?? start;
    onSelectionChange({ start, end });
    setActiveMention(mentionAtCursor(value, start, selections));
  };

  const choose = (candidate: ObjectTitle) => {
    if (!activeMention) return;
    const selected = submissionCandidate(candidate);
    const existing = selections.find((selection) => objectSelectionKey(selection) === selected.ref);
    if (!existing && selections.length >= maximumObjectReferences) {
      setError(`A request can reference up to ${maximumObjectReferences} objects.`);
      return;
    }
    setError(null);
    const reference = existing?.selectionOrigin === "card" ? existing : selected;
    const suffix = value.slice(activeMention.end);
    const spacer = suffix.startsWith(" ") ? "" : " ";
    const next = value.slice(0, activeMention.start) + reference.mention + spacer + suffix;
    const cursor = activeMention.start + reference.mention.length + spacer.length;
    onChange(next);
    onSelectionsChange([
      ...selections.filter((selection) => objectSelectionKey(selection) !== selected.ref),
      reference,
    ]);
    setActiveMention(null);
    setActiveRef(null);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(cursor, cursor);
      onSelectionChange({ start: cursor, end: cursor });
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) {
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.currentTarget.form?.requestSubmit();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setActiveMention(null);
      return;
    }
    if (!orderedResults.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next = (activeIndex + direction + orderedResults.length) % orderedResults.length;
      setActiveRef(orderedResults[next].ref);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      choose(orderedResults[Math.min(activeIndex, orderedResults.length - 1)]);
    }
  };

  const selectMention = (start: number, end: number) => {
    const field = textareaRef.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(start, end);
    onSelectionChange({ start, end });
  };

  const showMentionDetails = (target: HTMLElement, selection: SelectedObjectCandidate) => {
    const composer = target.closest(".mention-composer");
    if (!composer) return;
    const composerBounds = composer.getBoundingClientRect();
    const tokenBounds = target.getBoundingClientRect();
    const maximumWidth = Math.min(360, composerBounds.width - 24);
    setPopover({
      selection,
      left: Math.max(12, Math.min(
        tokenBounds.left - composerBounds.left,
        composerBounds.width - maximumWidth - 12,
      )),
      bottom: composerBounds.bottom - tokenBounds.top + 8,
    });
  };

  return <div className="mention-composer">
    <div className="mention-input-shell"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(objectReferenceDragType)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        const key = event.dataTransfer.getData(objectReferenceDragType);
        if (!key) return;
        event.preventDefault();
        onObjectDrop(key);
      }}
    >
      <div className="mention-highlight-layer" aria-label="Selected object references">
        <div className="mention-highlight-content" style={{ transform: `translate(${-scroll.left}px, ${-scroll.top}px)` }}>
          {highlightedSegments.map((segment) => segment.selection
            ? <span
              className="mention-inline-token"
              key={`${segment.selection.ref}-${segment.start}`}
              tabIndex={0}
              aria-describedby="mention-object-detail"
              onMouseEnter={(event) => showMentionDetails(event.currentTarget, segment.selection!)}
              onMouseLeave={() => setPopover(null)}
              onFocus={(event) => showMentionDetails(event.currentTarget, segment.selection!)}
              onBlur={() => setPopover(null)}
              onMouseDown={(event) => { event.preventDefault(); selectMention(segment.start, segment.end); }}
            >
              {segment.text}
            </span>
            : <span aria-hidden="true" key={`text-${segment.start}`}>{segment.text}</span>)}
        </div>
      </div>
      <textarea
        ref={textareaRef}
        value={value}
        onChange={update}
        onFocus={loadCatalog}
        onClick={refreshAtCursor}
        onSelect={(event) => onSelectionChange({
          start: event.currentTarget.selectionStart ?? value.length,
          end: event.currentTarget.selectionEnd ?? event.currentTarget.selectionStart ?? value.length,
        })}
        onScroll={(event) => setScroll({ left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop })}
        onKeyUp={(event) => { if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) refreshAtCursor(); }}
        onBlur={(event) => {
          onSelectionChange({
            start: event.currentTarget.selectionStart ?? value.length,
            end: event.currentTarget.selectionEnd ?? event.currentTarget.selectionStart ?? value.length,
          });
          if (!event.currentTarget.parentElement?.parentElement?.contains(event.relatedTarget as Node | null)) setActiveMention(null);
        }}
        onKeyDown={onKeyDown}
        placeholder="What would you like Time v3 Agent to do? Type @ to reference an object."
        rows={3}
        aria-label="Agent request"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls="object-mention-listbox"
        aria-activedescendant={open && orderedResults[activeIndex] ? `object-mention-${orderedResults[activeIndex].type}-${orderedResults[activeIndex].id}` : undefined}
      />
    </div>
    {popover && <div className="mention-object-popover" role="tooltip" id="mention-object-detail" style={{ left: popover.left, bottom: popover.bottom }}>
      <strong>{sequencedTitle(popover.selection.display, mentionSequence(popover.selection.mention))}</strong>
      <span>{popover.selection.label}</span>
      {popover.selection.detail && <small>{popover.selection.detail}</small>}
      <small>{popover.selection.selectionOrigin === "card"
        ? "This object is attached to the request."
        : "Delete the highlighted text to remove this reference."}</small>
    </div>}
    {open && <div className="mention-picker" id="object-mention-listbox" role="listbox" aria-label="Objects">
      {!activeMention.query.trim() && <p className="mention-picker-state">Type after @ to find an object.</p>}
      {loading && !orderedResults.length && <p className="mention-picker-state">Searching objects…</p>}
      {(error || currentLookup?.error) && <p className="mention-picker-state mention-picker-error">{error || currentLookup?.error}</p>}
      {!loading && query && !error && !currentLookup?.error && !orderedResults.length && <p className="mention-picker-state">No matching objects.</p>}
      {grouped.map(([name, candidates]) => <section className="mention-group" role="group" aria-label={name} key={name}>
        <h3>{name}</h3>
        {candidates.map((candidate) => {
          const index = orderedResults.indexOf(candidate);
          const selected = index === activeIndex;
          return <button
            id={`object-mention-${candidate.type}-${candidate.id}`}
            className={selected ? "active" : ""}
            type="button"
            role="option"
            aria-selected={selected}
            key={candidate.ref}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActiveRef(candidate.ref)}
            onClick={() => choose(candidate)}
          >
            <strong>{sequencedTitle(candidate.title, candidate.sequence)}</strong>
            <span>{candidate.groupName || candidate.label}</span>
          </button>;
        })}
      </section>)}
    </div>}
  </div>;
}

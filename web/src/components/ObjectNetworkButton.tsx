import { useEffect, useMemo, useState } from "react";
import { sequencedTitle } from "../../../src/sequence-title.mjs";
import { api, downloadAuthenticated } from "../api";
import type {
  NetworkObject, ObjectNetworkGraph, ObjectSearchCandidate, SelectedObjectCandidate,
} from "../types";
import {
  CalendarEventEditor, CalendarRoutineEditor, ContactEditor, TodoEditor, toggleTodoCompletion,
} from "./EditableItems";
import { ObjectCard, type ObjectCardModel } from "./object-cards/ObjectCard";
import { ObjectCardNetworkButton, ObjectCardSelectionCheckbox } from "./object-cards/ObjectCardButtons";
import { useObjectSelection } from "./ObjectSelectionContext";

const supportedTypes = new Set([
  "contacts.contact", "todos.todo_group", "todos.personal_task",
  "journal.group", "journal.tracker", "journal.entry", "calendar.event", "calendar.routine",
  "files.file", "profile.fact", "correspondence.item", "video.script", "video.content_group",
  "video.content_item", "things.physical_item_group", "things.physical_item",
]);
const editableTypes = new Set([
  "contacts.contact", "todos.personal_task", "calendar.event", "calendar.routine",
]);

function identityOf(object: NetworkObject | SelectedObjectCandidate) {
  return { type: object.type, source: object.source, id: object.id, ref: object.ref };
}

function graphUrl(object: NetworkObject | SelectedObjectCandidate) {
  const query = new URLSearchParams({
    type: object.type,
    source: object.source,
    id: String(object.id),
    ref: object.ref,
  });
  return `/api/object-network?${query}`;
}

function selectionOf(object: NetworkObject): SelectedObjectCandidate {
  return {
    mention: `@${sequencedTitle(object.display, attributeValue(object, "Sequence"))}`,
    type: object.type,
    source: object.source,
    id: object.id,
    ref: object.ref,
    display: object.display,
    label: object.label,
  };
}

function previewOf(object: NetworkObject | SelectedObjectCandidate): NetworkObject {
  if ("attributes" in object) return object;
  return {
    type: object.type,
    source: object.source,
    id: Number(object.id),
    ref: object.ref,
    display: object.display,
    label: object.label,
    respondable: true,
    body: object.detail || null,
    attributes: [],
  };
}

function attributeValue(object: NetworkObject, label: string) {
  return object.attributes.find((attribute) => attribute.label === label)?.value;
}

function NetworkObjectControls({ object, onNetwork }: {
  object: NetworkObject | SelectedObjectCandidate;
  onNetwork?: () => void;
}) {
  const selection = useObjectSelection();
  const selected = selection?.selections.some(({ ref }) => ref === object.ref) ?? false;
  return <span className="object-card-controls">
    <ObjectCardNetworkButton label={`Open network for ${object.display}`} onClick={onNetwork} />
    <ObjectCardSelectionCheckbox
      label={`${selected ? "Remove" : "Select"} ${object.display} ${selected ? "from" : "for"} the next Agent request`}
      checked={selected}
      onChange={selection ? () => selection.toggleSelection(
        "mention" in object ? object : selectionOf(object),
      ) : undefined}
    />
  </span>;
}

function NetworkCard({
  object, focus = false, onToggleComplete, onEdit, onDownload,
  onOpen, onDisconnect, busy,
}: {
  object: NetworkObject;
  focus?: boolean;
  onToggleComplete?: () => void;
  onEdit?: () => void;
  onDownload?: () => void;
  onOpen?: () => void;
  onDisconnect?: () => void;
  busy?: boolean;
}) {
  return <div className="network-object-slot">
    <ObjectCard
      object={object as ObjectCardModel}
      mode="compact"
      focus={focus}
      controls={<NetworkObjectControls object={object} onNetwork={onOpen} />}
      onToggleComplete={onToggleComplete}
      onEdit={onEdit}
      onDownload={onDownload}
      busy={busy}
    />
    {onDisconnect && <button
      className="first-class-object-action first-class-object-action--danger network-disconnect-button"
      type="button"
      onClick={onDisconnect}
      disabled={busy}
    >Disconnect</button>}
  </div>;
}

function NetworkObjectEditor({ object, onClose, onChanged }: {
  object: NetworkObject;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  if (object.type === "contacts.contact") {
    return <ContactEditor contactId={object.id} onClose={onClose} onChanged={onChanged} />;
  }
  if (object.type === "todos.personal_task") {
    return <TodoEditor todoId={object.id} onClose={onClose} onChanged={onChanged} />;
  }
  if (object.type === "calendar.event") {
    return <CalendarEventEditor eventId={object.id} recurring={false} onClose={onClose} onChanged={onChanged} />;
  }
  if (object.type === "calendar.routine") {
    return <CalendarRoutineEditor routineId={object.id} onClose={onClose} onChanged={onChanged} />;
  }
  return null;
}

function candidateIdentity(candidate: ObjectSearchCandidate): SelectedObjectCandidate {
  return {
    mention: `@${sequencedTitle(candidate.title, candidate.sequence)}`,
    type: candidate.domainType,
    source: candidate.source,
    id: candidate.id,
    ref: candidate.ref,
    display: candidate.title,
    label: candidate.label,
  };
}

function ObjectNetworkExplorer({ initial, onClose }: {
  initial: SelectedObjectCandidate;
  onClose: () => void;
}) {
  const [graph, setGraph] = useState<ObjectNetworkGraph | null>(null);
  const [previewFocus, setPreviewFocus] = useState<NetworkObject>(() => previewOf(initial));
  const [history, setHistory] = useState<NetworkObject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [linking, setLinking] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ObjectSearchCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [changingRef, setChangingRef] = useState("");
  const [editingObject, setEditingObject] = useState<NetworkObject | null>(null);

  const load = async (object: NetworkObject | SelectedObjectCandidate) => {
    setLoading(true);
    setError("");
    setPreviewFocus(previewOf(object));
    setGraph(null);
    try {
      setGraph(await api<ObjectNetworkGraph>(graphUrl(object)));
      setLinking(false);
      setQuery("");
      setResults([]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setHistory([]);
    void load(initial);
  }, [initial.ref]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !editingObject) onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [editingObject, onClose]);
  useEffect(() => {
    const text = query.trim();
    if (!linking || text.length < 2 || !graph) {
      setResults([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const parameters = new URLSearchParams({ q: text, limit: "48" });
        graph.connectableTypes.forEach((domainType) => parameters.append("domainType", domainType));
        const response = await api<{ objects: ObjectSearchCandidate[] }>(
          `/api/native-objects/search?${parameters}`,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setResults(response.objects || []);
      } catch (caught) {
        if ((caught as Error).name !== "AbortError") setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 140);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, linking, graph?.focus.ref]);

  const connectedRefs = useMemo(() => new Set([
    graph?.focus.ref,
    ...(graph?.connections.map(({ object }) => object.ref) || []),
  ]), [graph]);
  const choices = results.filter((candidate) => graph?.connectableTypes.includes(candidate.domainType)
    && !connectedRefs.has(candidate.ref));

  const refreshGraph = async () => {
    if (!graph) return;
    setGraph(await api<ObjectNetworkGraph>(graphUrl(graph.focus)));
  };

  const toggleTodo = async (object: NetworkObject) => {
    if (changingRef) return;
    setChangingRef(object.ref);
    setError("");
    try {
      await toggleTodoCompletion(object.id);
      await refreshGraph();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setChangingRef("");
    }
  };

  const downloadFile = (object: NetworkObject) => {
    const filename = attributeValue(object, "Filename") || object.display || `file-${object.id}`;
    void downloadAuthenticated(`/api/files/${object.id}/download`, filename);
  };

  const changeConnection = async (target: NetworkObject | SelectedObjectCandidate, linked: boolean) => {
    if (!graph || changingRef) return;
    setChangingRef(target.ref);
    setError("");
    try {
      setGraph(await api<ObjectNetworkGraph>("/api/object-network/connections", {
        method: "POST",
        body: JSON.stringify({
          from: identityOf(graph.focus),
          to: identityOf(target),
          linked,
        }),
      }));
      setLinking(false);
      setQuery("");
      setResults([]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setChangingRef("");
    }
  };

  const openObject = (object: NetworkObject | SelectedObjectCandidate) => {
    if (!graph || changingRef) return;
    setHistory((current) => [...current, graph.focus]);
    void load(object);
  };
  const goBack = () => {
    const previous = history.at(-1);
    if (!previous || changingRef) return;
    setHistory((current) => current.slice(0, -1));
    void load(previous);
  };

  return <div className="object-editor-backdrop network-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="object-editor object-network" role="dialog" aria-label="Object connections">
      <header className="network-heading">
        <div className="network-heading-object">
          {history.length > 0 && <button className="network-back-button" type="button" onClick={goBack} disabled={Boolean(changingRef)} aria-label="Back">←</button>}
          <NetworkCard
            object={graph?.focus ?? previewFocus}
            focus
            onToggleComplete={graph?.focus.type === "todos.personal_task" && graph ? () => void toggleTodo(graph.focus) : undefined}
            onEdit={graph && editableTypes.has(graph.focus.type) ? () => setEditingObject(graph.focus) : undefined}
            onDownload={graph?.focus.type === "files.file" && graph ? () => downloadFile(graph.focus) : undefined}
            busy={loading || changingRef === (graph?.focus.ref ?? previewFocus.ref)}
          />
        </div>
        <button className="button button--quiet" type="button" onClick={onClose}>Close</button>
      </header>
      {loading && !graph && <p className="object-editor-state">Loading connections…</p>}
      {error && !linking && <p className="inline-error" role="alert">{error}</p>}
      {graph && <>
        <div className="network-rail" aria-label="Connected objects">
          {graph.connections.map(({ object, removable }) => <NetworkCard
            key={object.ref}
            object={object}
            onToggleComplete={object.type === "todos.personal_task" ? () => void toggleTodo(object) : undefined}
            onEdit={editableTypes.has(object.type) ? () => setEditingObject(object) : undefined}
            onDownload={object.type === "files.file" ? () => downloadFile(object) : undefined}
            onOpen={() => openObject(object)}
            onDisconnect={removable ? () => void changeConnection(object, false) : undefined}
            busy={changingRef === object.ref}
          />)}
          {graph.connections.length === 0 && <p className="network-empty">No connected objects.</p>}
        </div>
        {graph.truncated && <p className="object-editor-note">Showing the first 100 connected objects.</p>}
        {graph.connectableTypes.length > 0 && <div className="network-linker">
          {!linking
            ? <button className="button button--quiet" type="button" onClick={() => setLinking(true)}>Connect</button>
            : <>
              <div className="network-search-row">
                <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find an object" aria-label="Find an object to connect" />
                <button className="button button--quiet" type="button" disabled={Boolean(changingRef)} onClick={() => { setLinking(false); setQuery(""); setError(""); }}>Cancel</button>
              </div>
              {error && <p className="inline-error" role="alert">{error}</p>}
              {searching && <small>Searching…</small>}
              {query.trim().length >= 2 && !searching && choices.length === 0 && <small>No available objects match.</small>}
              {choices.length > 0 && <div className="network-search-results">{choices.map((candidate) => {
                const identity = candidateIdentity(candidate);
                const candidateObject: ObjectCardModel = {
                  id: candidate.id,
                  type: candidate.domainType,
                  label: candidate.label,
                  display: candidate.title,
                  body: candidate.detail,
                  attributes: candidate.sequence != null ? [{ label: "Sequence", value: String(candidate.sequence) }] : [],
                };
                return <ObjectCard
                  key={candidate.ref}
                  object={candidateObject}
                  mode="compact"
                  controls={<>
                    <NetworkObjectControls object={identity} onNetwork={() => openObject(identity)} />
                    <button
                      className="first-class-object-action"
                      type="button"
                      aria-label={`Connect to ${identity.display}`}
                      disabled={Boolean(changingRef)}
                      onClick={() => void changeConnection(identity, true)}
                    >{changingRef === identity.ref ? "Connecting…" : "Connect"}</button>
                  </>}
                />;
              })}</div>}
            </>}
        </div>}
      </>}
      {editingObject && <NetworkObjectEditor
        object={editingObject}
        onClose={() => setEditingObject(null)}
        onChanged={refreshGraph}
      />}
    </section>
  </div>;
}

export function ObjectNetworkButton({ identity, subject }: {
  identity: SelectedObjectCandidate;
  subject: string;
}) {
  const [open, setOpen] = useState(false);
  if (!supportedTypes.has(identity.type)) return null;
  const label = `Show connections for ${subject}`;
  return <>
    <ObjectCardNetworkButton label={label} onClick={() => setOpen(true)} />
    {open && <ObjectNetworkExplorer initial={identity} onClose={() => setOpen(false)} />}
  </>;
}

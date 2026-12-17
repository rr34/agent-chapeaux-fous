import { createHash, randomUUID } from "node:crypto";
import { activeDeferredActionReferences } from "./deferred-actions.mjs";
import { safeJson } from "./redaction.mjs";
import { requestCallCounts } from "./request-metrics.mjs";
import { parseMusicMetadataDescription } from "./music-metadata.mjs";
import { llmCallCountForUsage } from "../public/ai-usage.js";
import {
  mergeObjectReferenceGroups,
  normalizeObjectReferenceGroups,
} from "./object-references.mjs";
import { mergeReferenceSets } from "./reference-sets.mjs";

function publicEvent(row) {
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload_json || "{}"); } catch { payload = { parseError: true }; }
  return {
    eventSeq: Number(row.event_seq),
    eventId: row.event_id,
    occurredAtMs: Number(row.occurred_at_ms),
    occurredAtUtc: row.occurred_at_utc,
    type: row.event_type,
    phase: row.event_phase,
    status: row.status,
    actorType: row.actor_type,
    actorName: row.actor_name,
    source: row.source,
    channel: row.channel,
    sessionId: row.session_id,
    turnId: row.turn_id,
    traceId: row.trace_id,
    operationId: row.operation_id,
    name: row.name,
    content: row.content_text,
    payload,
    primaryFileId: row.primary_file_id == null ? null : Number(row.primary_file_id),
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    error: row.error_text,
  };
}

function publicFile(row) {
  if (!row) return null;
  return {
    fileId: Number(row.file_id),
    title: row.title || row.original_filename || `File ${row.file_id}`,
    description: row.description ?? null,
    titleSource: row.title_source ?? "original_filename",
    originalFilename: row.original_filename ?? null,
    mediaKind: row.media_kind,
    mimeType: row.mime_type ?? null,
    sha256: row.sha256 ?? null,
    byteSize: row.byte_size == null ? null : Number(row.byte_size),
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    sourceEventId: row.source_event_id ?? null,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc ?? null,
  };
}

function searchPatterns(value) {
  const query = String(value ?? "").trim();
  if (!query) return [];
  if (query.length > 500) throw new Error("Search query cannot exceed 500 characters");
  return [...new Set(query.match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 12).map((term) =>
    `%${term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`);
}

function individualModelCalls(responsePayload, fallbackModel) {
  const completed = Array.isArray(responsePayload?.protocolEvents)
    ? responsePayload.protocolEvents.filter((event) => event?.type === "response.completed")
    : [];
  if (!completed.length || completed.some((event) => !event.usage || typeof event.usage !== "object")) return [];
  return completed.map((event, index) => ({
    callIndex: index + 1,
    model: event.model ?? fallbackModel ?? null,
    serviceTier: event.serviceTier ?? null,
    status: event.status ?? null,
    elapsedMs: event.elapsedMs != null && Number.isFinite(Number(event.elapsedMs))
      ? Number(event.elapsedMs)
      : null,
    inputTokens: Number(event.usage.inputTokens ?? 0),
    cachedInputTokens: Number(event.usage.cachedInputTokens ?? 0),
    cacheWriteTokens: Number(event.usage.cacheWriteTokens ?? 0),
    outputTokens: Number(event.usage.outputTokens ?? 0),
    reasoningOutputTokens: Number(event.usage.reasoningOutputTokens ?? 0),
    totalTokens: Number(event.usage.totalTokens ?? 0),
  }));
}

const receivedEventTypes = ["request.received", "voice.request.received"];
const responseEventTypes = ["assistant.response", "agent.turn.end"];
const conversationTextEventTypes = [
  ...receivedEventTypes,
  ...responseEventTypes,
  "transcription.complete",
  "voice.transcription.end",
];
const terminalEventTypes = [
  "request.complete",
  "request.error",
  "request.cancelled",
  "agent.turn.end",
  "agent.turn.error",
  "voice.request.interrupted",
  "voice.transcription.error",
];
const requestFeedEventTypes = [...new Set([
  ...responseEventTypes,
  ...terminalEventTypes,
  "request.processing",
  "agent.turn.start",
  "conversation.started",
  "transcription.start",
  "transcription.complete",
  "voice.transcription.start",
  "voice.transcription.end",
  "video.source.transcription.start",
  "video.source.transcription.complete",
  "agent.step",
  "context.sent",
  "tools.sent",
  "model.request",
  "model.call",
  "model.response",
  "model.usage",
  "tool.call",
  "tool.result",
  "turn.brief.approval_required",
  "turn.brief.approved",
  "turn.brief.cancelled",
])];

const objectIdentityFields = [
  ["personal_task_id", "personal_task"],
  ["todo_group_id", "todo_group"],
  ["contact_id", "contact"],
  ["calendar_event_id", "calendar_event"],
  ["journal_entry_id", "journal_entry"],
  ["tracker_id", "journal_tracker"],
  ["journal_group_id", "journal_group"],
  ["file_id", "file"],
  ["account_id", "account"],
  ["transaction_id", "transaction"],
  ["property_id", "property"],
  ["building_id", "building"],
  ["project_id", "project"],
  ["content_item_id", "content_item"],
  ["content_group_id", "content_group"],
];

const objectTitleFields = [
  "display_name", "formatted_name", "name", "title", "text", "content_text",
  "summary", "subject", "address", "original_filename", "description",
];

const canonicalSubjectTypes = new Map([
  ["tracker", "journal_tracker"],
]);

function compactObjectText(record, fields, maximum = 180) {
  for (const field of fields) {
    const value = record?.[field];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, maximum);
  }
  return null;
}

function objectAction(value) {
  const normalized = String(value ?? "").toLowerCase();
  if (/(?:^|[._])(?:create|created|add|added|record|recorded|import|imported)(?:$|[._])/.test(normalized)) {
    return { action: "created", symbol: "+" };
  }
  if (/(?:^|[._])(?:delete|deleted|remove|removed|archive|archived)(?:$|[._])/.test(normalized)) {
    return { action: "removed", symbol: "−" };
  }
  if (/(?:^|[._])(?:update|updated|set|rename|renamed|merge|merged|move|moved|repositioned|complete|completed)(?:$|[._])/.test(normalized)) {
    return { action: "changed", symbol: "↻" };
  }
  return { action: "used", symbol: "↗" };
}

function objectIdentity(record, hint = null) {
  for (const [field, type] of objectIdentityFields) {
    if (record?.[field] != null && String(record[field]).trim()) {
      return { type, id: String(record[field]) };
    }
  }
  const genericId = record?.id;
  const genericType = String(hint ?? "").replace(/s$/u, "").replace(/[^a-z0-9_]+/giu, "_");
  if (genericId != null && genericType && !["result", "item", "data"].includes(genericType)) {
    return { type: genericType, id: String(genericId) };
  }
  if (typeof record?.url === "string" && record.url.trim()) return { type: hint || "web_page", id: record.url.trim() };
  return null;
}

function objectFromRecord(record, { hint = null, tool = null, eventSeq = null, action = null } = {}) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const identity = objectIdentity(record, hint);
  if (!identity) return null;
  const title = compactObjectText(record, objectTitleFields)
    ?? `${identity.type.replaceAll("_", " ")} ${identity.id}`;
  const context = compactObjectText(record, [
    "group_name", "tracker_name", "property_name", "building_name", "project_name",
    "account_name", "unit", "status", "email", "location",
  ], 120);
  const operation = action ?? objectAction(tool);
  return {
    ...identity,
    title,
    ...(context && context !== title ? { context } : {}),
    action: operation.action,
    symbol: operation.symbol,
    tool,
    eventSeq,
  };
}

function resultObjects(value, options, output, seenNodes, depth = 0, hint = null) {
  if (value == null || depth > 6 || seenNodes.remaining <= 0 || output.length >= 24) return;
  seenNodes.remaining -= 1;
  if (Array.isArray(value)) {
    for (const item of value) resultObjects(item, options, output, seenNodes, depth + 1, hint);
    return;
  }
  if (typeof value !== "object") return;
  const object = objectFromRecord(value, { ...options, hint });
  if (object) output.push(object);
  for (const [key, child] of Object.entries(value)) {
    if (["before", "schema", "inputSchema", "outputSchema", "arguments"].includes(key)) continue;
    const childHint = Array.isArray(child) ? key.replace(/s$/u, "") : key;
    resultObjects(child, options, output, seenNodes, depth + 1, childHint);
  }
}

export function interactionObjectActivity(events, maximumItems = 12) {
  const selected = [];
  const byIdentity = new Map();
  const add = (object) => {
    if (!object || selected.length >= maximumItems) return;
    const key = `${object.type}:${object.id}`;
    const priorIndex = byIdentity.get(key);
    if (priorIndex != null) {
      const prior = selected[priorIndex];
      if (prior.action === "used" && object.action !== "used") selected[priorIndex] = object;
      else if (!prior.context && object.context) selected[priorIndex] = { ...prior, context: object.context };
      return;
    }
    byIdentity.set(key, selected.length);
    selected.push(object);
  };
  for (const event of events ?? []) {
    if (event?.status !== "complete") continue;
    for (const group of normalizeObjectReferenceGroups(event.payload?.objectReferences ?? [])) {
      for (const object of group.objects) add({
        type: group.type,
        id: String(object.id),
        title: object.display,
        context: object.ref,
        action: objectAction(event.type).action,
        symbol: objectAction(event.type).symbol,
        tool: event.payload?.tool ?? event.actorName ?? null,
        eventSeq: event.eventSeq ?? null,
      });
    }
    if (event.type !== "tool.result" && event.actorType === "tool" && event.subjectType
      && event.subjectId && !event.subjectType.endsWith("_batch")) {
      const operation = objectAction(event.type || event.name);
      add({
        type: canonicalSubjectTypes.get(event.subjectType) ?? event.subjectType,
        id: String(event.subjectId),
        title: String(event.content || event.name || `${event.subjectType} ${event.subjectId}`).slice(0, 180),
        action: operation.action,
        symbol: operation.symbol,
        tool: event.actorName || null,
        eventSeq: event.eventSeq ?? null,
      });
    }
    if (event.type !== "tool.result") continue;
    const objects = [];
    resultObjects(
      event.payload?.result,
      { tool: event.name ?? null, eventSeq: event.eventSeq ?? null, action: objectAction(event.name) },
      objects,
      { remaining: 300 },
    );
    for (const object of objects) add(object);
  }
  return selected;
}

export function interactionObjectReferences(events) {
  const selectedGroups = [];
  const observedGroups = [];
  for (const event of events ?? []) {
    if (event?.status !== "complete") continue;
    if (event.type === "orientation.core") {
      selectedGroups.push(...(event.payload?.objectReferences ?? []));
    } else if (event.type === "turn.brief") {
      // Compatibility for exchanges recorded before the common-sense core.
      selectedGroups.push(...(event.payload?.brief?.objectReferences ?? []));
    } else if (event.type === "object.references.observed") {
      observedGroups.push(...(event.payload?.objectReferences ?? []));
    }
  }
  if (selectedGroups.length || observedGroups.length) {
    // Only canonical binding producers contribute. Validation, context, and
    // schema-refresh events may carry copies for traceability, but copies are
    // not new identity evidence. Preserve every distinct exact binding here;
    // exchange outcome policy decides whether later requests may reuse them.
    return mergeObjectReferenceGroups([...selectedGroups, ...observedGroups]);
  }

  // Compatibility for exchanges recorded before canonical object-reference
  // events existed. These retain the exact row ID and human display from the
  // old activity projection, but are visibly legacy-scoped because the older
  // trace did not preserve the provider's domain-qualified stable reference.
  return mergeObjectReferenceGroups(interactionObjectActivity(events, 100).map((object) => ({
    mention: `${object.type} used by the completed exchange`,
    type: object.type.includes(".") ? object.type : `legacy.${object.type}`,
    source: `legacy:${object.tool ?? "ledger"}`,
    objects: [{ id: object.id, ref: `${object.type}:${object.id}`, display: object.title }],
    sourceEventSeqs: Number.isSafeInteger(object.eventSeq) ? [object.eventSeq] : [],
  })));
}

export function interactionReferenceSets(events) {
  return mergeReferenceSets((events ?? []).flatMap((event) => (
    event?.status === "complete" && event.type === "orientation.core"
      ? event.payload?.referenceSets ?? []
      : event?.status === "complete" && event.type === "reference.sets.observed"
        ? event.payload?.referenceSets ?? []
      : []
  )));
}

function observedInteractionReferenceSets(events) {
  return mergeReferenceSets((events ?? []).flatMap((event) => (
    event?.status === "complete" && event.type === "reference.sets.observed"
      ? event.payload?.referenceSets ?? []
      : []
  )));
}

function observedInteractionObjectReferences(events) {
  const observedGroups = [];
  for (const event of events ?? []) {
    if (event?.status !== "complete" || event.type !== "object.references.observed") continue;
    observedGroups.push(...(event.payload?.objectReferences ?? []));
  }
  return mergeObjectReferenceGroups(observedGroups);
}

export function interactionTaskOutcome(events) {
  const ordered = [...(events ?? [])].sort(
    (left, right) => Number(left?.eventSeq ?? 0) - Number(right?.eventSeq ?? 0),
  );
  const terminal = [...ordered].reverse().find((event) => terminalEventTypes.includes(event?.type));
  if (terminal && terminal.status !== "complete") return "incomplete";

  const decisiveFailure = [...ordered].reverse().find((event) => (
    ["tool.retry.blocked", "completion.guard", "confirmation.required"].includes(event?.type)
    || (event?.type === "tool.result"
      && event?.payload?.toolFailure?.terminalForCurrentRequest === true)
    || (event?.type === "tool.result" && event?.status === "error"
      && /tool-call budget exhausted/iu.test(String(event?.error ?? event?.content ?? "")))
  ));
  const audit = [...ordered].reverse().find((event) => (
    event?.type === "agent.step"
    && event?.status === "complete"
    && event?.payload?.workflowStep === "audit"
    && event?.payload?.result?.outcome
  ));
  if (decisiveFailure && (!audit || decisiveFailure.eventSeq > audit.eventSeq)) return "incomplete";
  if (audit) {
    if (audit.payload.result.outcome === "complete") return "complete";
    if (audit.payload.result.outcome === "repair_needed") {
      const repaired = ordered.some((event) => (
        event?.type === "agent.step"
        && event?.status === "complete"
        && event?.payload?.workflowStep === "repair"
        && event.eventSeq > audit.eventSeq
      ));
      return repaired ? "complete" : "incomplete";
    }
    return "incomplete";
  }
  const skippedAudit = ordered.some((event) => (
    event?.type === "agent.step"
    && event?.status === "complete"
    && event?.payload?.workflowStep === "audit"
    && event?.payload?.skipped === true
  ));
  return skippedAudit ? "complete" : "unknown";
}

export function reusableInteractionObjectReferences(events) {
  if (interactionTaskOutcome(events) !== "incomplete") {
    return interactionObjectReferences(events);
  }
  // Request completion and identity evidence are independent. An incomplete
  // objective may still contain successful reads or mutations whose exact
  // returned bindings remain valid. Retain only canonical observations from
  // completed application operations; an orientation selection is not itself a
  // fresh observation and therefore cannot survive on its own.
  return observedInteractionObjectReferences(events);
}

export function reusableInteractionReferenceSets(events) {
  return interactionTaskOutcome(events) === "incomplete"
    ? observedInteractionReferenceSets(events)
    : interactionReferenceSets(events);
}

function placeholders(values) {
  return values.map(() => "?").join(", ");
}

function escapedLike(value) {
  return `%${value.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

function receiptEnvelope(resultEvent, callPayload = {}) {
  return {
    receiptEventSeq: resultEvent.eventSeq,
    requestId: resultEvent.turnId,
    occurredAtUtc: resultEvent.occurredAtUtc,
    tool: resultEvent.name,
    call: {
      callId: callPayload.callId ?? resultEvent.operationId,
      arguments: callPayload.arguments ?? {},
    },
    outcome: {
      ok: resultEvent.status === "complete",
      status: resultEvent.status,
      result: resultEvent.payload?.result ?? null,
      error: resultEvent.error ?? null,
      toolFailure: resultEvent.payload?.toolFailure ?? null,
    },
  };
}

function edgeBoundedBlocks(blocks, maximumCharacters) {
  if (!blocks.length) return { blocks: [], omitted: 0 };
  const selectedIndexes = new Set();
  let used = 0;
  const tryAdd = (index) => {
    if (selectedIndexes.has(index)) return true;
    const additional = blocks[index].length + (selectedIndexes.size ? 2 : 0);
    if (selectedIndexes.size && used + additional > maximumCharacters) return false;
    selectedIndexes.add(index);
    used += additional;
    return true;
  };
  for (let index = 0; index < Math.min(4, blocks.length); index += 1) {
    if (!tryAdd(index)) break;
  }
  for (let index = blocks.length - 1; index >= 4; index -= 1) {
    if (!tryAdd(index)) break;
  }
  const selected = [...selectedIndexes].sort((left, right) => left - right).map((index) => blocks[index]);
  return { blocks: selected, omitted: blocks.length - selected.length };
}

function historyTopic(query) {
  if (query == null) return { query: null, terms: [] };
  if (typeof query !== "string" || !query.trim()) {
    throw new Error("History topic query must be a non-empty string or null");
  }
  const normalized = query.trim();
  if (normalized.length > 500) throw new Error("History topic query cannot exceed 500 characters");
  const terms = [...new Set(
    (normalized.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || [])
      .map((term) => term.toLowerCase()),
  )];
  if (terms.length === 0) throw new Error("History topic query must contain searchable text");
  if (terms.length > 12) throw new Error("History topic query must contain no more than 12 terms");
  return { query: normalized, terms };
}

function requestChannel(request) {
  if (request.type === "voice.request.received") {
    return request.payload?.inputKind === "voice" ? "voice" : "web";
  }
  return request.channel;
}

function operationFinished(events, start, terminalTypes) {
  return events.some((event) => (
    event.eventSeq > start.eventSeq
    && terminalTypes.includes(event.type)
    && (!start.operationId || event.operationId === start.operationId)
  ));
}

function activeOperation(events, startType, terminalTypes) {
  return [...events].reverse().find((event) => (
    event.type === startType
    && event.phase === "start"
    && !operationFinished(events, event, terminalTypes)
  ));
}

export function requestProgress(events, startedAtMs) {
  const counts = requestCallCounts(events);
  const last = events.at(-1);
  const tool = activeOperation(events, "tool.call", ["tool.result"]);
  const transcription = activeOperation(events, "transcription.start", ["transcription.complete", "request.error"]);
  const videoTranscription = activeOperation(events, "video.source.transcription.start", ["video.source.transcription.complete", "request.error"]);
  const model = activeOperation(events, "model.request", ["model.response", "request.error"]);
  let label = "Queued";
  const activeStep = activeOperation(events, "agent.step", ["agent.step"]);
  if (last?.type === "turn.brief.approval_required") label = "Waiting for you to review the plan";
  else if (tool) label = `Running ${tool.name || tool.actorName || "tool"}`;
  else if (videoTranscription) label = "Timing video captions";
  else if (transcription) label = "Transcribing";
  else if (model) label = model.payload?.workflowStep
    ? `${model.payload.workflowStepLabel || model.payload.workflowStep} · waiting for model`
    : "Waiting for model";
  else if (activeStep) label = activeStep.name || "Processing request step";
  else if (last?.type === "tools.sent" || last?.type === "context.sent") label = "Building model request";
  else if (last?.type === "model.response" || last?.type === "model.usage" || last?.type === "assistant.response") label = "Finishing response";
  else if (last?.type === "request.processing") label = "Preparing request";
  else if (last?.type !== "request.received" && last?.type !== "voice.request.received") label = "Processing request";
  return {
    label,
    startedAtMs,
    lastActivityAtMs: last?.occurredAtMs ?? startedAtMs,
    modelCalls: counts.modelCallCount,
    toolCalls: counts.toolCallCount,
  };
}

function emptyTokenUsage() {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
  };
}

function addTokenUsage(total, usage) {
  for (const key of Object.keys(total)) total[key] += Number(usage?.[key] ?? 0);
  return total;
}

function combinedTierUsage(usageEvents) {
  const totals = new Map();
  for (const event of usageEvents) {
    for (const entry of event.payload?.usageByServiceTier ?? []) {
      if (!entry || typeof entry.serviceTier !== "string" || !entry.tokenUsage) continue;
      if (!totals.has(entry.serviceTier)) {
        totals.set(entry.serviceTier, { modelCallCount: 0, tokenUsage: emptyTokenUsage() });
      }
      const total = totals.get(entry.serviceTier);
      total.modelCallCount += Number(entry.modelCallCount ?? 0);
      addTokenUsage(total.tokenUsage, entry.tokenUsage);
    }
  }
  return [...totals].map(([serviceTier, usage]) => ({ serviceTier, ...usage }));
}

function requestUsage(events) {
  const usageEvents = events.filter((event) => event.type === "model.usage");
  const counts = requestCallCounts(events);
  if (!usageEvents.length) return counts.modelCallCount || counts.toolCallCount ? counts : null;
  const tokenUsage = usageEvents.reduce(
    (total, event) => addTokenUsage(total, event.payload?.tokenUsage),
    emptyTokenUsage(),
  );
  const usageByServiceTier = combinedTierUsage(usageEvents);
  // Historical estimates remain in the literal trace, but aren't pricing inputs.
  const { estimatedCostUsd: _oldCost, pricing: _oldPricing, ...latest } = usageEvents.at(-1)?.payload ?? {};
  return {
    ...latest,
    tokenUsage,
    ...(usageByServiceTier.length ? { usageByServiceTier } : {}),
    ...counts,
  };
}

function workflowSteps(events) {
  const starts = events.filter((event) => event.type === "agent.step" && event.phase === "start");
  return starts.map((start) => {
    const terminal = events.find((event) => (
      event.type === "agent.step"
      && event.eventSeq > start.eventSeq
      && event.operationId === start.operationId
      && ["end", "error"].includes(event.phase)
    ));
    const usageEvents = events.filter((event) => (
      event.type === "model.usage"
      && event.payload?.workflowStep === start.payload?.workflowStep
      && event.eventSeq > start.eventSeq
      && (!terminal || event.eventSeq < terminal.eventSeq)
    ));
    const tokenUsage = usageEvents.reduce(
      (total, event) => addTokenUsage(total, event.payload?.tokenUsage),
      emptyTokenUsage(),
    );
    return {
      step: start.payload?.workflowStep ?? start.name ?? "step",
      label: start.name ?? start.payload?.workflowStep ?? "Step",
      status: terminal?.status ?? "processing",
      effort: start.payload?.reasoningEffort ?? null,
      elapsedMs: terminal ? Math.max(0, terminal.occurredAtMs - start.occurredAtMs) : null,
      modelCalls: requestCallCounts(events.filter(event => event.eventSeq > start.eventSeq
        && (!terminal || event.eventSeq < terminal.eventSeq))).modelCallCount,
      tokenUsage,
      summary: terminal?.content ?? null,
    };
  });
}

export class Ledger {
  constructor(store) {
    this.store = store;
  }

  append({
    type, phase = "point", status = null, actorType = "service", actorName = "Agent Slayer",
    source = "agent-slayer", channel = "web", sessionId = "main", turnId = null,
    traceId = turnId, operationId = null, name = null, content = null, payload = {},
    primaryFileId = null, subjectType = null, subjectId = null, error = null,
  }) {
    const database = this.store.requireReady();
    const eventId = randomUUID();
    database.prepare(`
      INSERT INTO activity_events (
        event_id, event_type, event_phase, status, actor_type, actor_name,
        source, channel, session_id, turn_id, trace_id, operation_id,
        name, content_text, payload_json, primary_file_id, subject_type, subject_id, error_text
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      eventId, type, phase, status, actorType, actorName, source, channel,
      sessionId, turnId, traceId, operationId, name, content, safeJson(payload),
      primaryFileId, subjectType, subjectId, error,
    );
    return eventId;
  }

  eventSequence(eventId) {
    const row = this.store.requireReady().prepare(`
      SELECT event_seq FROM activity_events WHERE event_id = ?
    `).get(eventId);
    return row ? Number(row.event_seq) : null;
  }

  createRequest({
    text = null, channel = "web", primaryFileId = null, attachmentFileIds = [], runLimits = null, metadata = {},
  }) {
    const orderedFileIds = [...new Set([
      ...(primaryFileId == null ? [] : [primaryFileId]),
      ...(Array.isArray(attachmentFileIds) ? attachmentFileIds : []),
    ])];
    if (orderedFileIds.length > 100 || orderedFileIds.some((fileId) => !Number.isSafeInteger(fileId) || fileId < 1)) {
      throw new Error("Request attachment file IDs must contain at most 100 positive integers");
    }
    const requestId = randomUUID();
    const database = this.store.requireReady();
    database.exec("START TRANSACTION");
    try {
      const eventId = this.append({
        type: "request.received",
        status: "queued",
        actorType: "user",
        actorName: "User",
        source: channel === "voice" ? "voice_recorder" : "web_client",
        channel,
        turnId: requestId,
        name: "User request",
        content: text,
        payload: { ...metadata, ...(runLimits === null ? {} : { runLimits }) },
        primaryFileId,
      });
      const link = database.prepare(`
        INSERT INTO activity_event_files_join (event_id, file_id, file_role, ordinal)
        VALUES (?, ?, 'attachment', ?)
      `);
      const source = database.prepare(`
        UPDATE files
        SET source_event_id = COALESCE(source_event_id, ?)
        WHERE file_id = ?
      `);
      for (const [ordinal, fileId] of orderedFileIds.entries()) {
        link.run(eventId, fileId, ordinal);
        source.run(eventId, fileId);
      }
      database.exec("COMMIT");
      return { requestId, eventId };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  nextQueuedRequest() {
    // Find the oldest eligible sequence using the event-type index before
    // fetching its payload. MariaDB can otherwise use an ordered primary-key
    // scan over the entire activity ledger, even when the queue is empty.
    const row = this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE event_seq = (
        SELECT MIN(received.event_seq)
        FROM activity_events AS received
        WHERE received.event_type = 'request.received'
          AND NOT EXISTS (
            SELECT 1 FROM activity_events AS terminal
            WHERE terminal.turn_id = received.turn_id
              AND terminal.event_type IN ('request.complete', 'request.error', 'request.cancelled')
          )
      )
    `).get();
    return publicEvent(row);
  }

  markProcessing(request) {
    this.append({
      type: "request.processing", phase: "start", status: "processing",
      channel: request.channel, turnId: request.turnId, name: "Request processing",
      primaryFileId: request.primaryFileId,
    });
  }

  finish(request, responseText) {
    this.append({
      type: "assistant.response", status: "complete", actorType: "model", actorName: "Slayer",
      channel: request.channel, turnId: request.turnId, name: "Assistant response", content: responseText,
    });
    this.append({
      type: "request.complete", phase: "end", status: "complete",
      channel: request.channel, turnId: request.turnId, name: "Request complete",
    });
  }

  fail(request, error) {
    const message = error instanceof Error ? error.message : String(error);
    this.append({
      type: "request.error", phase: "error", status: "error",
      channel: request.channel, turnId: request.turnId, name: "Request failed",
      content: message, error: message,
    });
  }

  cancel(request) {
    this.append({
      type: "request.cancelled", phase: "end", status: "cancelled",
      actorType: "user", actorName: "User",
      channel: request.channel, turnId: request.turnId, name: "Request cancelled",
      content: "Cancelled before execution",
    });
  }

  trace(requestId) {
    return this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE turn_id = ? ORDER BY event_seq
    `).all(requestId).map(publicEvent);
  }

  requestFeedEvents(requestId) {
    return this.store.requireReady().prepare(`
      SELECT
        event_seq, event_id, occurred_at_ms, occurred_at_utc,
        event_type, event_phase, status, actor_type, actor_name,
        source, channel, session_id, turn_id, trace_id, operation_id, name,
        CASE
          WHEN event_type IN (
            'assistant.response', 'agent.turn.end',
            'transcription.complete', 'voice.transcription.end',
            'request.error', 'request.cancelled', 'agent.turn.error',
            'voice.request.interrupted', 'voice.transcription.error'
          ) THEN content_text
          ELSE NULL
        END AS content_text,
        CASE
          WHEN event_type IN ('model.usage', 'turn.brief.approval_required') THEN payload_json
          WHEN event_type IN ('model.request', 'agent.step') THEN JSON_OBJECT(
            'workflowStep', JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.workflowStep')),
            'workflowStepLabel', JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.workflowStepLabel')),
            'reasoningEffort', JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.reasoningEffort'))
          )
          ELSE '{}'
        END AS payload_json,
        NULL AS primary_file_id, subject_type, subject_id, error_text
      FROM activity_events
      WHERE turn_id = ?
        AND event_type IN (${placeholders(requestFeedEventTypes)})
      ORDER BY event_seq
    `).all(requestId, ...requestFeedEventTypes).map(publicEvent);
  }

  resolveRequestId(requestIdOrPrefix) {
    const candidate = String(requestIdOrPrefix || "").toLowerCase();
    if (!/^[0-9a-f][0-9a-f-]{7,35}$/.test(candidate)) return { status: "invalid", requestId: null };
    const rows = this.store.requireReady().prepare(`
      SELECT DISTINCT turn_id
      FROM activity_events
      WHERE turn_id LIKE ?
      ORDER BY turn_id
      LIMIT 2
    `).all(`${candidate}%`);
    if (rows.length === 0) return { status: "missing", requestId: null };
    if (rows.length > 1) return { status: "ambiguous", requestId: null };
    return { status: "resolved", requestId: rows[0].turn_id };
  }

  #requestDetails(request, {
    includeVideo = true,
    recentVideoRequests = null,
    events: projectedEvents = null,
    includeAttachment = true,
    includePresentation = true,
    includeSteps = true,
    includeObjectActivity = true,
  } = {}) {
    const events = projectedEvents ?? this.trace(request.turnId);
    const terminal = [...events].reverse().find((event) => terminalEventTypes.includes(event.type));
    const response = [...events].reverse().find((event) => responseEventTypes.includes(event.type));
    const smsDraftResult = [...events].reverse().find((event) => (
      event.type === "tool.result"
      && event.status === "complete"
      && (event.name === "sms_draft_create" || event.payload?.name === "sms_draft_create")
      && event.payload?.result?.status === "ready"
      && event.payload?.result?.draft
    ))?.payload?.result?.draft ?? null;
    const transcript = events.find((event) => ["transcription.complete", "voice.transcription.end"].includes(event.type));
    const usage = requestUsage(events);
    const compiled = includePresentation
      ? [...events].reverse().find((event) => (
          event.type === "context.sent"
          && Array.isArray(event.payload?.capabilitySelection?.explicitHats)
        ))
      : null;
    const explicitHats = compiled?.payload.capabilitySelection.explicitHats ?? [];
    const capabilities = Array.isArray(compiled?.payload?.capabilitySelection?.capabilities)
      ? compiled.payload.capabilitySelection.capabilities
      : [];
    const approvalRequired = [...events].reverse().find((event) => (
      event.type === "turn.brief.approval_required"
    ));
    const approvalResolved = approvalRequired && events.some((event) => (
      event.eventSeq > approvalRequired.eventSeq
      && [
        "turn.brief.approved",
        "turn.brief.cancelled",
        "request.cancelled",
        "request.processing",
      ].includes(event.type)
    ));
    const turnBriefApproval = approvalRequired && !approvalResolved && !terminal
      ? approvalRequired.payload
      : null;
    const selectedObjectCandidates = Array.isArray(request.payload?.selectedObjectCandidates)
      ? request.payload.selectedObjectCandidates.map(({
        mention, type, source, id, ref, display, occurrenceStartsAtUtc,
      }) => ({ mention, type, source, id, ref, display,
        ...(occurrenceStartsAtUtc ? { occurrenceStartsAtUtc } : {}),
      }))
      : [];
    const referencedRequestIds = Array.isArray(request.payload?.referencedRequestIds)
      ? [...new Set(request.payload.referencedRequestIds)]
      : [];
    const attachedObjectCount = selectedObjectCandidates.length + referencedRequestIds.length;
    const status = terminal?.status || (events.some((event) => ["request.processing", "agent.turn.start", "voice.transcription.start"].includes(event.type)) ? "processing" : "queued");
    const requestKind = request.payload?.requestKind ?? null;
    const sourceFile = !includeAttachment || request.primaryFileId == null
      ? null
      : this.file(request.primaryFileId);
    const sourceInteractionSelectable = terminal?.status === "complete"
      && Boolean(response?.content)
      && requestKind == null;
    const ownRenderedVideo = requestKind === "interaction_video"
      ? [...events].reverse().find((event) => event.type === "video.render.completed")
      : null;
    const ownVideoFileId = ownRenderedVideo?.primaryFileId ?? ownRenderedVideo?.payload?.fileId ?? null;
    const video = requestKind === "interaction_video" && ownVideoFileId != null
      ? {
          requestId: request.turnId,
          status: "complete",
          fileId: ownVideoFileId,
          downloadUrl: `/api/videos/${ownVideoFileId}/download`,
          error: null,
        }
      : includeVideo && requestKind !== "interaction_video"
        ? this.videoForSourceRequest(request.turnId, recentVideoRequests)
        : null;
    return {
      requestId: request.turnId,
      channel: requestChannel(request),
      submittedAtMs: request.occurredAtMs,
      elapsedMs: terminal ? Math.max(0, terminal.occurredAtMs - request.occurredAtMs) : null,
      status,
      request: request.content || transcript?.content || "Voice request",
      response: response?.content || null,
      error: terminal?.error || (terminal?.status === "error" ? terminal.content : null),
      usage,
      attachedObjectCount,
      ...(selectedObjectCandidates.length ? { selectedObjectCandidates } : {}),
      ...(referencedRequestIds.length ? { referencedRequestIds } : {}),
      ...(includeSteps ? { steps: workflowSteps(events) } : {}),
      ...(includeObjectActivity ? { objectActivity: interactionObjectActivity(events) } : {}),
      eventCount: events.length,
      ...(sourceFile ? { attachment: publicFile(sourceFile) } : {}),
      ...(explicitHats.length ? { explicitHats } : {}),
      ...(capabilities.length ? { capabilities } : {}),
      ...(turnBriefApproval ? { turnBriefApproval } : {}),
      ...(requestKind ? { requestKind } : {}),
      ...(request.payload?.sourceRequestId ? { sourceRequestId: request.payload.sourceRequestId } : {}),
      ...(sourceInteractionSelectable ? {
        scriptSelectable: true,
      } : {}),
      ...(video ? { video } : {}),
      ...(smsDraftResult ? { smsDraft: smsDraftResult } : {}),
      ...(events.some((event) => event.type === "conversation.started")
        ? { conversationStarted: true }
        : {}),
      ...(!terminal ? { progress: requestProgress(events, request.occurredAtMs) } : {}),
    };
  }

  unfinishedRequestCount() {
    const row = this.store.requireReady().prepare(`
      SELECT COUNT(*) AS count
      FROM activity_events AS received
      WHERE received.event_type IN (${placeholders(receivedEventTypes)})
        AND NOT EXISTS (
          SELECT 1 FROM activity_events AS terminal
          WHERE terminal.turn_id = received.turn_id
            AND terminal.event_type IN (${placeholders(terminalEventTypes)})
        )
    `).get(...receivedEventTypes, ...terminalEventTypes);
    return Number(row?.count ?? 0);
  }

  currentModelConversation() {
    const marker = this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE event_type IN ('conversation.started', 'conversation.reset')
      ORDER BY event_seq DESC
      LIMIT 1
    `).get();
    const event = publicEvent(marker);
    if (!event || event.type === "conversation.reset") {
      return {
        conversationId: null,
        markerEventSeq: event?.eventSeq ?? 0,
        toolFingerprint: null,
        capabilities: [],
        reset: Boolean(event),
      };
    }
    const conversationId = typeof event.payload?.conversationId === "string"
      ? event.payload.conversationId
      : null;
    const recordedFingerprint = typeof event.payload?.toolFingerprint === "string"
      ? event.payload.toolFingerprint
      : null;
    const conversationStartEventSeq = Number.isSafeInteger(event.payload?.conversationStartEventSeq)
      ? event.payload.conversationStartEventSeq
      : event.eventSeq;
    return {
      conversationId,
      markerEventSeq: conversationStartEventSeq,
      toolFingerprint: recordedFingerprint,
      capabilities: Array.isArray(event.payload?.capabilities)
        ? event.payload.capabilities.filter((value) => typeof value === "string")
        : [],
      reset: false,
    };
  }

  activeModelConversation(toolFingerprint) {
    const state = this.currentModelConversation();
    if (state.reset || (!state.conversationId && !state.toolFingerprint)) {
      return { conversationId: null, markerEventSeq: state.markerEventSeq, reason: "new" };
    }
    const conversationId = state.conversationId;
    const recordedFingerprint = state.toolFingerprint;
    if (!conversationId || !recordedFingerprint || recordedFingerprint !== toolFingerprint) {
      return { conversationId: null, markerEventSeq: state.markerEventSeq, reason: "tools_changed" };
    }
    return { conversationId, markerEventSeq: state.markerEventSeq, reason: "continue" };
  }

  markConversationStarted({ conversationId, toolFingerprint, capabilities = [], requestId, channel = "web" }) {
    if (typeof conversationId !== "string" || !conversationId.trim()) {
      throw new Error("A model conversation ID is required");
    }
    if (typeof toolFingerprint !== "string" || !toolFingerprint.trim()) {
      throw new Error("A callable-tool fingerprint is required");
    }
    const requestStart = this.store.requireReady().prepare(`
      SELECT MIN(event_seq) AS event_seq
      FROM activity_events
      WHERE turn_id = ? AND event_type IN (${placeholders(receivedEventTypes)})
    `).get(requestId, ...receivedEventTypes);
    const conversationStartEventSeq = Math.max(0, Number(requestStart?.event_seq ?? 1) - 1);
    return this.append({
      type: "conversation.started", status: "complete", actorType: "service",
      actorName: "Conversation manager", channel, turnId: requestId,
      name: "New model conversation", content: "Started a new model conversation",
      payload: { conversationId, toolFingerprint, capabilities, conversationStartEventSeq },
      subjectType: "model_conversation", subjectId: conversationId,
    });
  }

  resetModelConversation({ channel = "web" } = {}) {
    return this.append({
      type: "conversation.reset", status: "complete", actorType: "user",
      actorName: "User", channel, name: "New conversation requested",
      content: "Start the next request in a new model conversation",
    });
  }

  conversationBoundaryEventSeq() {
    const row = this.store.requireReady().prepare(`
      SELECT event_seq FROM activity_events
      WHERE event_type = 'conversation.reset'
      ORDER BY event_seq DESC
      LIMIT 1
    `).get();
    return Math.max(0, Number(row?.event_seq ?? 0));
  }

  latestConversationState({ afterEventSeq = 0 } = {}) {
    const row = this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE event_type = 'conversation.state'
        AND event_seq > ?
      ORDER BY event_seq DESC
      LIMIT 1
    `).get(Math.max(0, Number(afterEventSeq) || 0));
    const event = publicEvent(row);
    return event?.payload?.state ?? null;
  }

  activeDeferredActionReferences({ afterEventSeq = 0 } = {}) {
    const rows = this.store.requireReady().prepare(`
      SELECT result.*, tool_call.payload_json AS call_payload_json
      FROM activity_events AS result
      LEFT JOIN activity_events AS tool_call
        ON tool_call.operation_id = result.operation_id
       AND tool_call.event_type = 'tool.call'
       AND tool_call.name = result.name
      WHERE result.event_type = 'tool.result'
        AND result.event_seq > ?
      ORDER BY result.event_seq
    `).all(Math.max(0, Number(afterEventSeq) || 0));
    const receipts = rows.map((row) => {
      const event = publicEvent(row);
      let callPayload = {};
      try { callPayload = JSON.parse(row.call_payload_json || "{}"); } catch {}
      return {
        receiptEventSeq: event.eventSeq,
        requestId: event.turnId,
        tool: event.name,
        arguments: callPayload.arguments ?? {},
        result: event.payload?.result ?? null,
        deferredActionReference: event.payload?.deferredActionReference ?? null,
        ok: event.status === "complete",
      };
    });
    return activeDeferredActionReferences(receipts);
  }

  latestModelContextUsage({ afterEventSeq = 0 } = {}) {
    const row = this.store.requireReady().prepare(`
      SELECT usage.*, response.payload_json AS response_payload_json
      FROM activity_events AS usage
      LEFT JOIN activity_events AS response
        ON response.operation_id = usage.operation_id
       AND response.event_type = 'model.response'
      WHERE usage.event_type = 'model.usage'
        AND usage.event_seq > ?
      ORDER BY usage.event_seq DESC
      LIMIT 1
    `).get(Math.max(0, Number(afterEventSeq) || 0));
    const event = publicEvent(row);
    if (!event) return null;
    const tokenUsage = event.payload?.tokenUsage ?? {};
    const inputTokens = Number(event.payload?.contextInputTokens ?? tokenUsage.inputTokens);
    let contextWindowTokens = Number(event.payload?.contextWindowTokens);
    if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) {
      const matches = [...String(row.response_payload_json ?? "").matchAll(/"modelContextWindow":(\d+)/gu)];
      contextWindowTokens = Number(matches.at(-1)?.[1]);
    }
    if (!Number.isFinite(inputTokens) || inputTokens < 0) return null;
    return {
      eventSeq: event.eventSeq,
      requestId: event.turnId,
      occurredAtUtc: event.occurredAtUtc,
      inputTokens,
      cachedInputTokens: Number(tokenUsage.cachedInputTokens ?? 0),
      contextWindowTokens: Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
        ? contextWindowTokens
        : null,
      usedPercent: Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
        ? (inputTokens / contextWindowTokens) * 100
        : null,
    };
  }

  modelUsage({ limit = 1000, query = null } = {}) {
    const selectedLimit = Math.max(1, Math.min(10_000, Number.parseInt(String(limit), 10) || 1000));
    const conditions = ["usage_event.event_type = 'model.usage'"];
    const values = [];
    for (const pattern of searchPatterns(query)) {
      conditions.push(`(
        usage_event.turn_id LIKE ? ESCAPE '\\\\'
        OR usage_event.payload_json LIKE ? ESCAPE '\\\\'
        OR response.actor_name LIKE ? ESCAPE '\\\\'
        OR response.payload_json LIKE ? ESCAPE '\\\\'
      )`);
      values.push(pattern, pattern, pattern, pattern);
    }
    const rows = this.store.requireReady().prepare(`
      SELECT usage_event.*, response.actor_name AS response_model,
             response.payload_json AS response_payload_json
      FROM activity_events AS usage_event
      LEFT JOIN activity_events AS response
        ON response.operation_id = usage_event.operation_id
       AND response.event_type = 'model.response'
       AND response.event_seq = (
         SELECT MAX(candidate.event_seq)
         FROM activity_events AS candidate
         WHERE candidate.operation_id = usage_event.operation_id
           AND candidate.turn_id <=> usage_event.turn_id
           AND candidate.event_type = 'model.response'
           AND candidate.event_seq < usage_event.event_seq
       )
      WHERE ${conditions.join(" AND ")}
      ORDER BY usage_event.event_seq DESC
      LIMIT ?
    `).all(...values, selectedLimit);
    return rows.map((row) => {
      const event = publicEvent(row);
      let responsePayload = {};
      try { responsePayload = JSON.parse(row.response_payload_json || "{}"); } catch {}
      const tokenUsage = event.payload?.tokenUsage ?? {};
      return {
        eventSeq: event.eventSeq,
        requestId: event.turnId,
        occurredAtUtc: event.occurredAtUtc,
        model: row.response_model ?? null,
        transport: responsePayload.transport ?? event.payload?.provider ?? null,
        workflowStep: event.payload?.workflowStep ?? null,
        reasoningEffort: event.payload?.reasoningEffort ?? null,
        modelCallCount: llmCallCountForUsage(event.payload, responsePayload),
        calls: individualModelCalls(responsePayload, row.response_model),
        usageByServiceTier: event.payload?.usageByServiceTier ?? null,
        inputTokens: Number(tokenUsage.inputTokens ?? 0),
        cachedInputTokens: Number(tokenUsage.cachedInputTokens ?? 0),
        cacheWriteTokens: Number(tokenUsage.cacheWriteTokens ?? 0),
        outputTokens: Number(tokenUsage.outputTokens ?? 0),
        reasoningOutputTokens: Number(tokenUsage.reasoningOutputTokens ?? 0),
        totalTokens: Number(tokenUsage.totalTokens ?? 0),
        recordedEstimatedCostUsd: Number.isFinite(Number(event.payload?.estimatedCostUsd))
          ? Number(event.payload.estimatedCostUsd)
          : null,
      };
    });
  }

  rollingModelTokens({ days = 7 } = {}) {
    const selectedDays = Number(days);
    if (!Number.isSafeInteger(selectedDays) || selectedDays < 1 || selectedDays > 31) {
      throw new Error("Rolling model-token days must be an integer from 1 to 31");
    }
    const row = this.store.requireReady().prepare(`
      SELECT COALESCE(SUM(CAST(COALESCE(
        JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.tokenUsage.totalTokens')), '0'
      ) AS UNSIGNED)), 0) AS total_tokens
      FROM activity_events
      WHERE event_type = 'model.usage'
        AND occurred_at_utc >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? DAY)
    `).get(selectedDays);
    const total = Number(row?.total_tokens ?? 0);
    return Number.isSafeInteger(total) && total >= 0 ? total : Number.MAX_SAFE_INTEGER;
  }

  conversationCheckpoint({ afterEventSeq = 0, beforeRequestId = null, maximumCharacters = 48 * 1024 } = {}) {
    const database = this.store.requireReady();
    const maximum = Number(maximumCharacters);
    if (!Number.isSafeInteger(maximum) || maximum < 4_000 || maximum > 256 * 1024) {
      throw new Error("Conversation checkpoint maximumCharacters must be an integer from 4000 to 262144");
    }
    const before = beforeRequestId
      ? database.prepare(`
          SELECT event_seq FROM activity_events
          WHERE turn_id = ? AND event_type IN (${placeholders(receivedEventTypes)})
          ORDER BY event_seq LIMIT 1
        `).get(beforeRequestId, ...receivedEventTypes)?.event_seq
      : null;
    const conversation = database.prepare(`
      SELECT * FROM activity_events
      WHERE event_type IN (${placeholders([...receivedEventTypes, ...responseEventTypes])})
        AND event_seq > ?
        AND (? IS NULL OR event_seq < ?)
      ORDER BY event_seq
    `).all(
      ...receivedEventTypes,
      ...responseEventTypes,
      Math.max(0, Number(afterEventSeq) || 0),
      before ?? null,
      before ?? null,
    ).map(publicEvent).filter((event) => event.content);
    const carriedCheckpoint = database.prepare(`
      SELECT content_text
      FROM activity_events
      WHERE event_type = 'conversation.checkpoint'
        AND event_seq > ?
        AND (? IS NULL OR event_seq < ?)
      ORDER BY event_seq DESC
      LIMIT 1
    `).get(
      Math.max(0, Number(afterEventSeq) || 0),
      before ?? null,
      before ?? null,
    )?.content_text ?? null;
    const receiptCount = Number(database.prepare(`
      SELECT COUNT(*) AS count
      FROM activity_events
      WHERE event_type = 'tool.result'
        AND event_seq > ?
        AND (? IS NULL OR event_seq < ?)
    `).get(
      Math.max(0, Number(afterEventSeq) || 0),
      before ?? null,
      before ?? null,
    )?.count ?? 0);
    const receipts = database.prepare(`
      SELECT event_seq, occurred_at_utc, turn_id, name, status, error_text,
             length(payload_json) AS payload_characters
      FROM activity_events
      WHERE event_type = 'tool.result'
        AND event_seq > ?
        AND (? IS NULL OR event_seq < ?)
      ORDER BY event_seq DESC
      LIMIT 100
    `).all(
      Math.max(0, Number(afterEventSeq) || 0),
      before ?? null,
      before ?? null,
    );
    const receiptLines = receipts.slice(0, 100).map((receipt) => (
      `- receipt_event_seq=${receipt.event_seq} | request_id=${receipt.turn_id ?? "none"} | tool=${receipt.name ?? "unknown"} | status=${receipt.status ?? "unknown"} | stored_characters=${receipt.payload_characters ?? 0}`
    ));
    const header = [
      "# Conversation checkpoint",
      "This checkpoint preserves user/assistant intent across a native model-thread replacement. Raw tool payloads are intentionally omitted; exact tool calls and results remain in the durable receipt ledger and can be paged with the receipt tools.",
    ].join("\n");
    const carriedBudget = Math.min(12 * 1024, Math.floor(maximum * 0.25));
    const carriedText = carriedCheckpoint
      ? `# Carried checkpoint from the preceding model thread\n${String(carriedCheckpoint).slice(0, carriedBudget)}`
      : "";
    const receiptBudget = Math.min(12 * 1024, Math.floor(maximum * 0.25));
    const boundedReceipts = edgeBoundedBlocks(receiptLines, receiptBudget);
    const receiptText = receiptLines.length
      ? [
          "# Durable tool receipt index",
          ...(boundedReceipts.omitted ? [`[${boundedReceipts.omitted} older receipt entries omitted from this checkpoint]`] : []),
          ...boundedReceipts.blocks,
        ].join("\n")
      : "# Durable tool receipt index\nNo tool receipts were recorded in this conversation range.";
    const conversationBudget = Math.max(
      1_000,
      maximum - header.length - carriedText.length - receiptText.length - 10,
    );
    const conversationBlocks = conversation.map((event) => {
      const role = receivedEventTypes.includes(event.type) ? "USER" : "ASSISTANT";
      const attachmentReference = event.primaryFileId == null
        ? ""
        : ` primary_file_id=${event.primaryFileId}`;
      return `${role} [request_id=${event.turnId ?? "none"} at=${event.occurredAtUtc}${attachmentReference}]: ${event.content}`;
    });
    const boundedConversation = edgeBoundedBlocks(conversationBlocks, conversationBudget);
    const conversationText = [
      "# User and assistant exchange history",
      ...(boundedConversation.omitted ? [`[${boundedConversation.omitted} middle exchange entries omitted]`] : []),
      ...boundedConversation.blocks,
    ].join("\n\n");
    const text = [header, carriedText, conversationText, receiptText].filter(Boolean).join("\n\n").slice(0, maximum);
    return {
      text,
      afterEventSeq: Math.max(0, Number(afterEventSeq) || 0),
      beforeEventSeq: before ?? null,
      exchangeEntryCount: conversationBlocks.length,
      includedExchangeEntryCount: boundedConversation.blocks.length,
      omittedExchangeEntryCount: boundedConversation.omitted,
      receiptCount,
      includedReceiptCount: boundedReceipts.blocks.length,
      olderReceiptsOmitted: receiptCount > receipts.length || boundedReceipts.omitted > 0,
      carriedCheckpointCharacters: carriedText.length,
      sentCharacters: text.length,
    };
  }

  recentRequests(limit = 100, query = null) {
    const bounded = Math.min(200, Math.max(1, Number(limit) || 100));
    const conditions = [`event_type IN (${placeholders(receivedEventTypes)})`];
    const values = [...receivedEventTypes];
    for (const pattern of searchPatterns(query)) {
      conditions.push(`(
        activity_events.content_text LIKE ? ESCAPE '\\\\'
        OR activity_events.turn_id LIKE ? ESCAPE '\\\\'
        OR EXISTS (
          SELECT 1 FROM activity_events AS related
          WHERE related.turn_id = activity_events.turn_id
            AND related.event_type IN (${placeholders(responseEventTypes)})
            AND related.content_text LIKE ? ESCAPE '\\\\'
        )
      )`);
      values.push(pattern, pattern, ...responseEventTypes, pattern);
    }
    const received = this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE ${conditions.join(" AND ")}
      ORDER BY event_seq DESC LIMIT ?
    `).all(...values, bounded).map(publicEvent);
    const recentVideoRequests = this.#recentVideoRequests();
    return received.map((request) => this.#requestDetails(request, { recentVideoRequests }));
  }

  recentRequestChanges(limit = 25, afterEventSeq = 0) {
    const bounded = Math.min(200, Math.max(1, Number(limit) || 25));
    const after = Number(afterEventSeq);
    if (!Number.isSafeInteger(after) || after < 0) {
      throw new Error("Request-feed cursor must be a non-negative integer");
    }
    const database = this.store.requireReady();
    const cursor = Number(database.prepare(`
      SELECT COALESCE(MAX(event_seq), 0) AS event_seq
      FROM activity_events
    `).get()?.event_seq ?? 0);
    const received = database.prepare(`
      SELECT * FROM activity_events
      WHERE event_type IN (${placeholders(receivedEventTypes)})
        AND event_seq <= ?
      ORDER BY event_seq DESC LIMIT ?
    `).all(...receivedEventTypes, cursor, bounded).map(publicEvent);
    const requestIds = received.map(({ turnId }) => turnId);
    if (requestIds.length === 0 || after >= cursor) {
      return { cursor, requestIds, requests: [] };
    }
    const changedRows = after === 0
      ? requestIds.map((turn_id) => ({ turn_id }))
      : database.prepare(`
      SELECT DISTINCT turn_id
      FROM activity_events
      WHERE event_seq > ?
        AND event_seq <= ?
        AND turn_id IN (${placeholders(requestIds)})
    `).all(after, cursor, ...requestIds);
    const changedRequestIds = new Set(changedRows.map(({ turn_id: requestId }) => requestId));
    const changedRequests = received.filter(({ turnId }) => changedRequestIds.has(turnId));
    return {
      cursor,
      requestIds,
      requests: changedRequests.map((request) => this.#requestDetails(request, {
        includeVideo: false,
        events: this.requestFeedEvents(request.turnId),
        includeAttachment: false,
        includePresentation: false,
        includeSteps: false,
        includeObjectActivity: false,
      })),
    };
  }

  interactionReplaySource(requestId) {
    const source = this.exchangeReference(requestId);
    const events = this.trace(requestId);
    const request = events.find((event) => receivedEventTypes.includes(event.type));
    const candidateAudioFile = request?.primaryFileId == null ? null : this.file(request.primaryFileId);
    const audioFile = candidateAudioFile?.media_kind === "audio" ? candidateAudioFile : null;
    return {
      requestId,
      requestEventId: source.requestEventId,
      submittedAtMs: source.submittedAtMs,
      rawTranscript: source.request,
      response: source.response,
      status: source.status,
      error: source.error,
      requestKind: request?.payload?.requestKind ?? null,
      audioFile,
      events,
    };
  }

  exchangeReference(requestId) {
    const requestRow = this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE turn_id = ? AND event_type IN (${placeholders(receivedEventTypes)})
      ORDER BY event_seq LIMIT 1
    `).get(requestId, ...receivedEventTypes);
    const request = publicEvent(requestRow);
    if (!request) throw Object.assign(new Error("Referenced exchange was not found"), { statusCode: 404 });
    const events = this.trace(requestId);
    const terminal = [...events].reverse().find((event) => terminalEventTypes.includes(event.type));
    if (!terminal) throw Object.assign(new Error("Wait for the referenced exchange to finish"), { statusCode: 409 });
    const transcript = events.find((event) => ["transcription.complete", "voice.transcription.end"].includes(event.type));
    const response = [...events].reverse().find((event) => responseEventTypes.includes(event.type));
    const taskOutcome = interactionTaskOutcome(events);
    const allObjectReferences = interactionObjectReferences(events);
    const objectReferences = reusableInteractionObjectReferences(events);
    const allReferenceSets = interactionReferenceSets(events);
    const referenceSets = reusableInteractionReferenceSets(events);
    const allObjectReferenceCount = allObjectReferences.reduce(
      (count, group) => count + group.objects.length, 0,
    );
    const objectReferenceCount = objectReferences.reduce(
      (count, group) => count + group.objects.length, 0,
    );
    const objectReferencesReusable = taskOutcome !== "incomplete" || objectReferenceCount > 0;
    return {
      requestId,
      requestEventId: request.eventId,
      requestEventSeq: request.eventSeq,
      submittedAtMs: request.occurredAtMs,
      submittedAtUtc: request.occurredAtUtc,
      requestSourceEventSeq: transcript?.eventSeq ?? request.eventSeq,
      request: transcript?.content || request.content || "",
      responseEventSeq: response?.eventSeq ?? terminal.eventSeq,
      response: response?.content || terminal.content || terminal.error || "",
      taskOutcome,
      objectReferencePolicy: objectReferencesReusable ? "reusable" : "fresh_read_required",
      objectReferences,
      referenceSets,
      withheldReferenceSetCount: Math.max(0, allReferenceSets.length - referenceSets.length),
      withheldObjectReferenceCount: Math.max(0, allObjectReferenceCount - objectReferenceCount),
      status: terminal.status,
      error: terminal.status === "error" ? (terminal.error || terminal.content || null) : null,
    };
  }

  referencedExchangesForRequest(requestId, { limit = 8 } = {}) {
    const requestRow = this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE turn_id = ? AND event_type IN (${placeholders(receivedEventTypes)})
      ORDER BY event_seq LIMIT 1
    `).get(requestId, ...receivedEventTypes);
    const request = publicEvent(requestRow);
    if (!request) return [];
    const requestIds = Array.isArray(request.payload?.referencedRequestIds)
      ? request.payload.referencedRequestIds
      : [];
    return [...new Set(requestIds)]
      .slice(0, Math.min(8, Math.max(0, Number(limit) || 0)))
      .map((referencedRequestId) => this.exchangeReference(referencedRequestId));
  }

  interactionVideoSource(requestId) {
    const source = this.interactionReplaySource(requestId);
    if (!source.audioFile) {
      throw Object.assign(new Error("A video requires a voice interaction with saved source audio"), { statusCode: 409 });
    }
    return source;
  }

  #recentVideoRequests() {
    return this.store.requireReady().prepare(`
      SELECT turn_id, payload_json
      FROM activity_events
      WHERE event_type = 'request.received'
      ORDER BY event_seq DESC
      LIMIT 1000
    `).all().map(publicEvent);
  }

  videoForSourceRequest(sourceRequestId, recentVideoRequests = null) {
    const rows = recentVideoRequests ?? this.#recentVideoRequests();
    const videoRequest = rows.find((event) => (
      event.payload?.requestKind === "interaction_video"
      && event.payload?.sourceRequestId === sourceRequestId
    ));
    if (!videoRequest) return null;
    const events = this.trace(videoRequest.turnId);
    const terminal = [...events].reverse().find((event) => terminalEventTypes.includes(event.type));
    const status = terminal?.status || (events.some((event) => [
      "request.processing", "agent.turn.start", "voice.transcription.start",
    ].includes(event.type)) ? "processing" : "queued");
    const error = terminal?.error || (terminal?.status === "error" ? terminal.content : null);
    const rendered = [...events].reverse().find((event) => event.type === "video.render.completed");
    const fileId = rendered?.primaryFileId ?? rendered?.payload?.fileId ?? null;
    return {
      requestId: videoRequest.turnId,
      status: status === "complete" && !fileId ? "error" : status,
      fileId,
      downloadUrl: fileId == null ? null : `/api/videos/${fileId}/download`,
      error: error || (status === "complete" && !fileId ? "Video request completed without producing an MP4" : null),
    };
  }

  conversationRange({
    startAtUtc, endAtUtc, query = null, afterRequestId = null, limit = 50, excludeRequestId = null,
  }) {
    const start = new Date(startAtUtc);
    const end = new Date(endAtUtc);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
      throw new Error("History range boundaries must be valid ISO-8601 date-times");
    }
    if (start >= end) throw new Error("History range endAtUtc must be later than startAtUtc");
    const topic = historyTopic(query);
    const bounded = Math.min(100, Math.max(1, Number(limit) || 50));
    const database = this.store.requireReady();
    let afterEventSeq = 0;
    if (afterRequestId) {
      const cursor = database.prepare(`
        SELECT event_seq FROM activity_events
        WHERE turn_id = ? AND event_type IN (${placeholders(receivedEventTypes)})
        ORDER BY event_seq LIMIT 1
      `).get(afterRequestId, ...receivedEventTypes);
      if (!cursor) throw new Error("History range cursor request was not found");
      afterEventSeq = Number(cursor.event_seq);
    }
    const topicParameters = [];
    const topicClauses = topic.terms.map((term) => {
      topicParameters.push(...conversationTextEventTypes, escapedLike(term));
      return `AND EXISTS (
        SELECT 1 FROM activity_events AS topic_event
        WHERE topic_event.turn_id = received.turn_id
          AND topic_event.event_type IN (${placeholders(conversationTextEventTypes)})
          AND topic_event.content_text LIKE ? ESCAPE '\\\\'
      )`;
    }).join("\n");
    const rows = database.prepare(`
      SELECT received.* FROM activity_events AS received
      WHERE received.event_type IN (${placeholders(receivedEventTypes)})
        AND received.occurred_at_ms >= ?
        AND received.occurred_at_ms < ?
        AND received.event_seq > ?
        AND (? IS NULL OR received.turn_id <> ?)
        ${topicClauses}
      ORDER BY received.event_seq
      LIMIT ?
    `).all(
      ...receivedEventTypes,
      start.getTime(),
      end.getTime(),
      afterEventSeq,
      excludeRequestId,
      excludeRequestId,
      ...topicParameters,
      bounded + 1,
    ).map(publicEvent);
    const hasMore = rows.length > bounded;
    const selected = rows.slice(0, bounded);
    const entries = selected.map((request) => {
      const details = this.#requestDetails(request);
      return {
        requestId: details.requestId,
        channel: details.channel,
        submittedAtUtc: request.occurredAtUtc,
        status: details.status,
        request: details.request,
        response: details.response,
        error: details.error,
      };
    });
    return {
      range: { startAtUtc: start.toISOString(), endAtUtc: end.toISOString() },
      topic: { query: topic.query, terms: topic.terms },
      count: entries.length,
      hasMore,
      nextAfterRequestId: hasMore ? entries.at(-1)?.requestId ?? null : null,
      entries,
    };
  }

  recentConversation({ beforeRequestId = null, afterEventSeq = 0, limit = 4 } = {}) {
    const database = this.store.requireReady();
    const before = beforeRequestId
      ? database.prepare(`
          SELECT event_seq FROM activity_events
          WHERE turn_id = ? AND event_type IN (${placeholders(receivedEventTypes)})
          ORDER BY event_seq LIMIT 1
        `).get(beforeRequestId, ...receivedEventTypes)?.event_seq
      : null;
    const rows = database.prepare(`
      SELECT * FROM activity_events
      WHERE event_type IN (${placeholders([...receivedEventTypes, ...responseEventTypes])})
        AND event_seq > ?
        AND (? IS NULL OR event_seq < ?)
      ORDER BY event_seq DESC LIMIT ?
    `).all(
      ...receivedEventTypes,
      ...responseEventTypes,
      Math.max(0, Number(afterEventSeq) || 0),
      before ?? null,
      before ?? null,
      Math.min(40, Math.max(2, limit * 2)),
    ).map(publicEvent).reverse();
    const referencesByRequest = new Map();
    const setsByRequest = new Map();
    const objectReferences = (requestId) => {
      if (!referencesByRequest.has(requestId)) {
        referencesByRequest.set(requestId, reusableInteractionObjectReferences(this.trace(requestId)));
      }
      return referencesByRequest.get(requestId);
    };
    const referenceSets = (requestId) => {
      if (!setsByRequest.has(requestId)) {
        setsByRequest.set(requestId, reusableInteractionReferenceSets(this.trace(requestId)));
      }
      return setsByRequest.get(requestId);
    };
    return rows.map((event) => ({
      eventSeq: event.eventSeq,
      role: receivedEventTypes.includes(event.type) ? "user" : "assistant",
      content: event.content,
      requestId: event.turnId,
      occurredAtUtc: event.occurredAtUtc,
      ...(receivedEventTypes.includes(event.type)
        ? {}
        : {
            objectReferences: objectReferences(event.turnId),
            referenceSets: referenceSets(event.turnId),
          }),
    })).filter((entry) => entry.content);
  }

  searchHistory(query, limit = 20) {
    const bounded = Math.min(100, Math.max(1, Number(limit) || 20));
    const escaped = escapedLike(String(query));
    return this.store.requireReady().prepare(`
      SELECT * FROM activity_events
      WHERE event_type IN (${placeholders([...receivedEventTypes, ...responseEventTypes])})
        AND content_text LIKE ? ESCAPE '\\\\'
      ORDER BY event_seq DESC LIMIT ?
    `).all(...receivedEventTypes, ...responseEventTypes, escaped, bounded).map(publicEvent);
  }

  toolReceiptList({ requestId = null, beforeEventSeq = null, limit = 20 } = {}) {
    const bounded = Number(limit);
    if (!Number.isSafeInteger(bounded) || bounded < 1 || bounded > 100) {
      throw new Error("Tool receipt limit must be an integer from 1 to 100");
    }
    const before = beforeEventSeq == null ? null : Number(beforeEventSeq);
    if (before !== null && (!Number.isSafeInteger(before) || before < 1)) {
      throw new Error("Tool receipt beforeEventSeq must be a positive integer or null");
    }
    if (requestId !== null && (typeof requestId !== "string" || !requestId.trim())) {
      throw new Error("Tool receipt requestId must be a non-empty string or null");
    }
    const rows = this.store.requireReady().prepare(`
      SELECT result.*, tool_call.payload_json AS call_payload_json
      FROM activity_events AS result
      LEFT JOIN activity_events AS tool_call
        ON tool_call.operation_id = result.operation_id
       AND tool_call.event_type = 'tool.call'
       AND tool_call.name = result.name
      WHERE result.event_type = 'tool.result'
        AND (? IS NULL OR result.turn_id = ?)
        AND (? IS NULL OR result.event_seq < ?)
      ORDER BY result.event_seq DESC
      LIMIT ?
    `).all(requestId, requestId, before, before, bounded + 1);
    const hasMore = rows.length > bounded;
    const receipts = rows.slice(0, bounded).map((row) => {
      const event = publicEvent(row);
      let callPayload = {};
      try { callPayload = JSON.parse(row.call_payload_json || "{}"); } catch {}
      const resultText = JSON.stringify(event.payload?.result ?? null);
      const argumentsText = JSON.stringify(callPayload.arguments ?? {});
      return {
        receiptEventSeq: event.eventSeq,
        requestId: event.turnId,
        occurredAtUtc: event.occurredAtUtc,
        tool: event.name,
        status: event.status,
        ok: event.status === "complete",
        resultCharacters: resultText.length,
        argumentCharacters: argumentsText.length,
        error: event.error,
      };
    });
    return {
      count: receipts.length,
      hasMore,
      nextBeforeEventSeq: hasMore ? receipts.at(-1)?.receiptEventSeq ?? null : null,
      receipts,
    };
  }

  toolReceiptRead({ receiptEventSeq, offset = 0, maxCharacters = 16 * 1024 }) {
    const eventSeq = Number(receiptEventSeq);
    const boundedOffset = Number(offset);
    const boundedMaximum = Number(maxCharacters);
    if (!Number.isSafeInteger(eventSeq) || eventSeq < 1) {
      throw new Error("receiptEventSeq must be a positive integer");
    }
    if (!Number.isSafeInteger(boundedOffset) || boundedOffset < 0 || boundedOffset > 10_000_000) {
      throw new Error("offset must be an integer from 0 to 10000000");
    }
    if (!Number.isSafeInteger(boundedMaximum) || boundedMaximum < 1 || boundedMaximum > 32 * 1024) {
      throw new Error("maxCharacters must be an integer from 1 to 32768");
    }
    const row = this.store.requireReady().prepare(`
      SELECT result.*, tool_call.payload_json AS call_payload_json
      FROM activity_events AS result
      LEFT JOIN activity_events AS tool_call
        ON tool_call.operation_id = result.operation_id
       AND tool_call.event_type = 'tool.call'
       AND tool_call.name = result.name
      WHERE result.event_type = 'tool.result'
        AND result.event_seq = ?
      LIMIT 1
    `).get(eventSeq);
    if (!row) throw new Error(`Tool receipt event ${eventSeq} was not found`);
    const event = publicEvent(row);
    let callPayload = {};
    try { callPayload = JSON.parse(row.call_payload_json || "{}"); } catch {}
    const serialized = JSON.stringify(receiptEnvelope(event, callPayload));
    if (boundedOffset > serialized.length) {
      throw new Error(`offset exceeds the receipt length of ${serialized.length} characters`);
    }
    const chunk = serialized.slice(boundedOffset, boundedOffset + boundedMaximum);
    const nextOffset = boundedOffset + chunk.length < serialized.length
      ? boundedOffset + chunk.length
      : null;
    return {
      receiptEventSeq: eventSeq,
      tool: event.name,
      requestId: event.turnId,
      totalCharacters: serialized.length,
      offset: boundedOffset,
      count: chunk.length,
      hasMore: nextOffset !== null,
      nextOffset,
      chunk,
    };
  }

  recentSuccessfulToolRequestIds(toolNames, limit = 5) {
    const names = [...new Set(toolNames ?? [])].filter((name) => typeof name === "string" && name);
    if (names.length === 0) return [];
    const bounded = Math.min(100, Math.max(1, Number(limit) || 5));
    const rows = this.store.requireReady().prepare(`
      SELECT turn_id FROM activity_events
      WHERE event_type = 'tool.result'
        AND status = 'complete'
        AND name IN (${placeholders(names)})
      ORDER BY event_seq DESC
      LIMIT 1000
    `).all(...names);
    const turnIds = [];
    for (const row of rows) {
      if (!row.turn_id || turnIds.includes(row.turn_id)) continue;
      turnIds.push(row.turn_id);
      if (turnIds.length >= bounded) break;
    }
    return turnIds;
  }

  registerFile({
    storagePath, originalFilename, mimeType, sha256, byteSize, mediaKind = "audio",
    durationMs = null, width = null, height = null, title = originalFilename, titleSource = "original_filename", description = null,
    storageProvider = "local", storageBucket = null,
  }) {
    const database = this.store.requireReady();
    const existing = database.prepare("SELECT * FROM files WHERE sha256 = ? AND byte_size = ? ORDER BY file_id LIMIT 1").get(sha256, byteSize);
    if (existing) return { ...publicFile(existing), duplicate: true, storagePath: existing.storage_path };
    const row = database.prepare(`
      INSERT INTO files (
        storage_path, original_filename, title, description, title_source, media_kind, mime_type,
        sha256, byte_size, duration_ms, width, height, storage_provider, storage_bucket
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *
    `).get(
      storagePath, originalFilename, String(title || originalFilename || "Stored file").trim(),
      description == null ? null : String(description).trim(), titleSource, mediaKind, mimeType,
      sha256, byteSize, durationMs, width, height, storageProvider, storageBucket,
    );
    return { ...publicFile(row), duplicate: false, storagePath };
  }

  registerFileWithIdFilename({
    storagePath, filenamePrefix, filenameExtension, mimeType, sha256, byteSize,
    mediaKind = "audio", durationMs = null, width = null, height = null,
    title = null, description = null,
    storageProvider = "local", storageBucket = null,
  }) {
    const prefix = String(filenamePrefix ?? "").trim();
    const extension = String(filenameExtension ?? "").trim();
    if (!prefix) throw new Error("Numbered filename prefix is required");
    if (!/^\.[A-Za-z0-9]+$/u.test(extension)) {
      throw new Error("Numbered filename extension must start with a dot and contain only letters or numbers");
    }
    const database = this.store.requireReady();
    database.exec("START TRANSACTION");
    try {
      const existing = database.prepare(
        "SELECT * FROM files WHERE sha256 = ? AND byte_size = ? ORDER BY file_id LIMIT 1",
      ).get(sha256, byteSize);
      if (existing) {
        const originalFilename = `${prefix}${existing.file_id}${extension}`;
        const row = existing.original_filename === originalFilename
          ? existing
          : database.prepare(`
              UPDATE files SET original_filename = ?, updated_at_utc = ?
              WHERE file_id = ? RETURNING *
            `).get(originalFilename, new Date().toISOString(), existing.file_id);
        database.exec("COMMIT");
        return { ...publicFile(row), duplicate: true, storagePath: existing.storage_path };
      }
      const inserted = database.prepare(`
        INSERT INTO files (
          storage_path, original_filename, title, description, title_source, media_kind, mime_type,
          sha256, byte_size, duration_ms, width, height, storage_provider, storage_bucket
        ) VALUES (?, NULL, ?, ?, 'original_filename', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING *
      `).get(
        storagePath, String(title || "Stored file").trim(),
        description == null ? null : String(description).trim(), mediaKind, mimeType,
        sha256, byteSize, durationMs, width, height, storageProvider, storageBucket,
      );
      const originalFilename = `${prefix}${inserted.file_id}${extension}`;
      const row = database.prepare(`
        UPDATE files
        SET original_filename = ?,
            title = CASE WHEN ? IS NULL THEN ? ELSE title END,
            updated_at_utc = ?
        WHERE file_id = ? RETURNING *
      `).get(
        originalFilename, title, originalFilename, new Date().toISOString(), inserted.file_id,
      );
      database.exec("COMMIT");
      return { ...publicFile(row), duplicate: false, storagePath };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  r2FileByKey(bucket, key) {
    return publicFile(this.store.requireReady().prepare(`
      SELECT * FROM files WHERE storage_provider = 'r2' AND storage_bucket = ?
        AND storage_path_hash = UNHEX(SHA2(?, 256)) AND BINARY storage_path = BINARY ?
    `).get(bucket, key, key));
  }

  registerDirectR2File({ storagePath, storageBucket, filename, mimeType, mediaKind, byteSize }) {
    const database = this.store.requireReady();
    const existing = this.r2FileByKey(storageBucket, storagePath);
    if (existing) return existing;
    database.exec("START TRANSACTION");
    try {
      const file = this.registerFile({
        storagePath, storageProvider: "r2", storageBucket, originalFilename: filename,
        sha256: null, mimeType, mediaKind, byteSize,
      });
      const eventId = this.append({
        type: "file.uploaded", status: "complete", actorType: "user", actorName: "web",
        name: `Uploaded ${filename}`, subjectType: "file", subjectId: String(file.fileId),
        primaryFileId: file.fileId, payload: { fileId: file.fileId, byteSize },
      });
      database.prepare("UPDATE files SET source_event_id = ? WHERE file_id = ?").run(eventId, file.fileId);
      database.exec("COMMIT");
      return { ...file, sourceEventId: eventId };
    } catch (error) {
      database.exec("ROLLBACK");
      const replay = this.r2FileByKey(storageBucket, storagePath);
      if (replay) return replay;
      throw error;
    }
  }

  file(fileId) {
    return this.store.requireReady().prepare("SELECT * FROM files WHERE file_id = ?").get(fileId);
  }

  fileDetails(fileId) {
    const row = this.file(fileId);
    if (!row) return null;
    const origins = this.store.requireReady().prepare(`
      SELECT event_seq, event_id, turn_id, content_text, occurred_at_utc
      FROM activity_events
      WHERE primary_file_id = ?
        AND event_type IN ('request.received', 'voice.request.received')
      ORDER BY event_seq
      LIMIT 20
    `).all(fileId).map((origin) => ({
      eventSeq: Number(origin.event_seq),
      eventId: origin.event_id,
      requestId: origin.turn_id,
      request: origin.content_text,
      occurredAtUtc: origin.occurred_at_utc,
    }));
    return { ...publicFile(row), origins };
  }

  listFiles({ query = null, limit = 100, mediaKind = null, musicMetadataOnly = false } = {}) {
    const bounded = Number(limit);
    if (!Number.isSafeInteger(bounded) || bounded < 1 || bounded > 500) {
      throw new Error("File list limit must be an integer from 1 to 500");
    }
    const selectedQuery = String(query ?? "").trim();
    const conditions = ["file.purged_at_utc IS NULL"];
    const values = [];
    if (mediaKind != null) {
      const selectedMediaKind = String(mediaKind);
      if (!["audio", "video", "image", "document", "archive", "other"].includes(selectedMediaKind)) {
        throw new Error("File media kind is invalid");
      }
      conditions.push("file.media_kind = ?");
      values.push(selectedMediaKind);
    }
    for (const pattern of searchPatterns(selectedQuery)) {
      conditions.push(`(
        file.title LIKE ? ESCAPE '\\\\'
        OR file.description LIKE ? ESCAPE '\\\\'
        OR file.original_filename LIKE ? ESCAPE '\\\\'
        OR CAST(file.file_id AS CHAR) LIKE ? ESCAPE '\\\\'
      )`);
      values.push(pattern, pattern, pattern, pattern);
    }
    const database = this.store.requireReady();
    const sql = `
      SELECT file.*
      FROM files AS file
      WHERE ${conditions.join(" AND ")}
      ORDER BY file.created_at_utc DESC, file.file_id DESC
      LIMIT ?${musicMetadataOnly ? " OFFSET ?" : ""}
    `;
    if (!musicMetadataOnly) {
      const rows = database.prepare(sql).all(...values, bounded).map(publicFile);
      return { query: selectedQuery || null, mediaKind, musicMetadataOnly, count: rows.length, files: rows };
    }
    const statement = database.prepare(sql);
    const rows = [];
    const pageSize = 500;
    let offset = 0;
    while (rows.length < bounded) {
      const page = statement.all(...values, pageSize, offset).map(publicFile);
      for (const file of page) {
        if (parseMusicMetadataDescription(file.description).metadata) rows.push(file);
        if (rows.length === bounded) break;
      }
      offset += page.length;
      if (page.length < pageSize) break;
    }
    return { query: selectedQuery || null, mediaKind, musicMetadataOnly, count: rows.length, files: rows };
  }

  updateFiles(updates, { titleSource = "user" } = {}) {
    if (!Array.isArray(updates) || updates.length < 1 || updates.length > 100) {
      throw new Error("File metadata updates must contain 1 to 100 files");
    }
    if (!["ai", "user"].includes(titleSource)) throw new Error("File title source must be ai or user");
    const normalized = updates.map(({ fileId, title, description }) => {
      if (!Number.isSafeInteger(fileId) || fileId < 1) throw new Error("File ID must be a positive integer");
      const selectedTitle = String(title ?? "").trim();
      const selectedDescription = description === undefined ? undefined : description === null ? null : String(description).trim() || null;
      if (!selectedTitle || selectedTitle.length > 200) throw new Error("File title must contain 1 to 200 characters");
      if (selectedDescription && Buffer.byteLength(selectedDescription, "utf8") > 60_000) {
        throw new Error("File description cannot exceed 60,000 UTF-8 bytes");
      }
      return { fileId, title: selectedTitle, description: selectedDescription };
    });
    if (new Set(normalized.map(({ fileId }) => fileId)).size !== normalized.length) {
      throw new Error("File metadata updates cannot contain duplicate file IDs");
    }
    const database = this.store.requireReady();
    database.exec("START TRANSACTION");
    try {
      const existingStatement = database.prepare("SELECT title_source FROM files WHERE file_id = ?");
      for (const { fileId } of normalized) {
        const existing = existingStatement.get(fileId);
        if (!existing) throw new Error(`File ${fileId} does not exist`);
        if (titleSource === "ai" && existing.title_source === "user") {
          throw new Error(`File ${fileId} has a user-edited title and cannot be overwritten by AI`);
        }
      }
      const updateStatement = database.prepare(`
        UPDATE files
        SET title = ?, description = CASE WHEN ? THEN description ELSE ? END, title_source = ?, updated_at_utc = ?
        WHERE file_id = ?
        RETURNING *
      `);
      const now = new Date().toISOString();
      const files = normalized.map(({ fileId, title, description }) => publicFile(
        updateStatement.get(title, description === undefined ? 1 : 0, description ?? null, titleSource, now, fileId),
      ));
      database.exec("COMMIT");
      return files;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  updateFile(fileId, { title, description, titleSource = "user" }) {
    return this.updateFiles([{ fileId, title, description }], { titleSource })[0];
  }

  cacheAudioDuration(fileId, sha256, durationMs) {
    if (!Number.isSafeInteger(fileId) || fileId < 1) throw new Error("File ID must be a positive integer");
    if (!/^[0-9a-f]{64}$/u.test(String(sha256 ?? ""))) throw new Error("File SHA-256 must be lowercase hexadecimal");
    if (!Number.isSafeInteger(durationMs) || durationMs < 1) throw new Error("Audio duration must be a positive integer");
    const row = this.store.requireReady().prepare(`
      UPDATE files
      SET duration_ms = ?
      WHERE file_id = ? AND sha256 = ?
      RETURNING *
    `).get(durationMs, fileId, sha256);
    if (!row) throw new Error(`File ${fileId} changed while its audio duration was measured`);
    return publicFile(row);
  }

  requestHash(text) {
    return createHash("sha256").update(text).digest("hex");
  }
}

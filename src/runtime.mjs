import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { attachModelInputAttachments, modelInputAttachments } from "./model-input-attachments.mjs";
import { canonicalizeAgentName } from "./agent-name.mjs";
import { referencedExchangeContext } from "./context.mjs";
import { formatUserFacingDates } from "../public/presentation-format.js";
import {
  completionReceiptFindings,
  deferredActionContractProblem,
  deferredActionArgumentProblem,
  directPreparedActionReference,
  extractDeferredActionReference,
  incompleteReceiptResponse,
  pendingConfirmationFindings,
  pendingConfirmationResponse,
  preparedApprovalMetadataKey,
} from "./deferred-actions.mjs";
import {
  requestCapabilityCatalog,
  capabilityForTool,
  requestScopedTools,
} from "./request-compiler.mjs";
import {
  readResultFilterSchema,
  ResultFilterBoundary,
  splitReadResultFilter,
} from "./search/result-filter.mjs";
import { mcpResultDetails } from "./tools/mcp-tools.mjs";
import { schemaProblem } from "./tools/registry.mjs";
import {
  availableCoreObjectRefs,
  auditContext,
  auditInstructions,
  commonSenseContext,
  commonSenseCoreSchema,
  commonSenseExecutionInstructions,
  commonSenseInstructions,
  completionAuditSchema,
  connectCoreIntent,
  coreTargetRefs,
  intentContinuityProblem,
  normalizeCompletionAudit,
  parseStructuredModelOutput,
  toolSelectionContext,
  toolSelectionInstructions,
  toolSelectionSchema,
} from "./common-sense-core.mjs";
import {
  intentCreateEffects,
  intentOutcomeFindings,
  intentPreflightProblems,
  matchIntentOutcomes,
} from "./intent-continuity.mjs";
import {
  createIntentState,
  observeIntentState,
  reconcileIntentState,
} from "./intent-state.mjs";
import { outcomeEvidenceReferences } from "./outcome-evidence-bindings.mjs";
import {
  temporalConsistencyFindings,
  temporalRepairContext,
} from "./temporal-consistency.mjs";
import {
  currentRequestAttachmentObjectReferences,
  explicitReferenceObjectCatalog,
  flatObjectReferences,
  modelObjectIdentity,
  mergeObjectReferenceGroups,
  objectReferenceGroupsFromToolResult,
  objectReferenceProtectedFields,
  projectModelFacingObjectFields,
  relevantObjectReferenceCatalog,
  unresolvedSelectedObjectCandidates,
} from "./object-references.mjs";
import {
  objectInputBindingProblem,
} from "./object-input-bindings.mjs";
import {
  mergeReferenceSets,
  objectReferenceSets,
  orientationReferenceSetProblem,
  recordedReferenceSets,
  referenceSetObjectRefs,
  selectedReferenceSets,
} from "./reference-sets.mjs";

function argumentsObject(value) {
  if (value == null) return {};
  if (typeof value === "string") return JSON.parse(value || "{}");
  if (typeof value === "object" && !Array.isArray(value)) return value;
  throw new Error("Tool arguments must be a JSON object");
}

function callableToolsFingerprint(tools) {
  return createHash("sha256").update(JSON.stringify(tools)).digest("hex");
}

function selectedObjectCapability(selection) {
  const source = String(selection?.source ?? "");
  if (source.startsWith("mcp:")) return `integration:${source.slice(4)}`;
  if (!source.startsWith("native:")) return null;
  const owner = source.slice("native:".length);
  return ({
    calendar: "calendar",
    contacts: "contacts",
    todos: "todos",
    journal: "journal",
    files: "files",
    profile: "profile",
  })[owner] ?? owner;
}

function objectReferenceGroupsForRefs(groups, refs) {
  const selected = new Set(refs);
  return (groups ?? []).flatMap((group) => {
    const objects = (group.objects ?? []).filter(({ ref }) => selected.has(ref));
    return objects.length ? [{ ...group, role: group.role ?? "subject", objects }] : [];
  });
}

function selectedObjectCandidateGroups(candidates, sourceEventSeq) {
  const byIdentityDomain = new Map();
  for (const candidate of candidates ?? []) {
    if (!candidate?.ref || candidate.id == null || !candidate.type || !candidate.source) continue;
    const key = JSON.stringify([candidate.type, candidate.source]);
    const group = byIdentityDomain.get(key) ?? {
      mention: "Explicit composer selections",
      role: "subject",
      type: candidate.type,
      source: candidate.source,
      objects: [],
      sourceEventSeqs: Number.isSafeInteger(sourceEventSeq) ? [sourceEventSeq] : [],
    };
    group.objects.push({ id: candidate.id, ref: candidate.ref, display: candidate.display });
    byIdentityDomain.set(key, group);
  }
  return mergeObjectReferenceGroups([...byIdentityDomain.values()]);
}

const explicitOperationalContinuationCue = /(?:^\s*you\s+can\b|\b(?:again|approve|confirm|continue|go\s+ahead|proceed|resume)\b|\b(?:earlier|previous(?:ly)?|prior)\s+(?:action|attempt|import|interaction|operation|request|response|result|search|tool|work)\b|\b(?:the\s+same|same\s+one|as\s+before)\b)/iu;
const leadingOperationalReferenceCue = /^\s*(?:(?:can|could|would|will)\s+you\s+|please\s+)?(?:that|this|it|those|them|what\s+happened|tell\s+me\s+more|why\s+(?:did|was|is)|how\s+about|what\s+about)\b/iu;
const actionOperationalReferenceCue = /\b(?:apply|archive|approve|change|connect|continue|delete|do|email|find|forward|move|open|read|remove|reply\s+to|restore|resume|send|show|trash|update|use)\s+(?:that|this|it|those|them)\b/iu;
const definiteObjectContinuationCue = /\b(?:the|this|that)\s+(?:(?:current|recent|updated)\s+)?(?:(?:description|details?|status|text)\s+(?:of|for)\s+(?:the|this|that)\s+)?(?:appointment|contact|event|file|group|item|job|record|routine|task|to[ -]?do)\b/iu;
const journalBatchContinuationCue = /\b(?:(?:those|these)\s+(two|three|four|five|\d+)|both(?:\s+(?:of\s+)?(?:those|these))?)\s+(?:journal\s+)?(?:logs|entries)\b/iu;
const localCalendarCue = /(?:\b(?:today|tomorrow|yesterday|tonight|morning|afternoon|evening|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|\b(?:this|next|last)\s+(?:day|week|month|year|weekend)\b|\b\d{4}-\d{2}-\d{2}\b)/iu;

export function needsPriorOperationalEvidence(requestText, selectedObjectCandidates, referencedExchanges) {
  if ((referencedExchanges ?? []).length) return false;
  // A current composer selection establishes what words such as "this" mean;
  // it does not make separately named targets or prior exact relationship sets
  // irrelevant. Mixed requests commonly select one endpoint and refer to the
  // other endpoint through the immediately preceding result.
  const text = String(requestText ?? "");
  return explicitOperationalContinuationCue.test(text)
    || leadingOperationalReferenceCue.test(text)
    || actionOperationalReferenceCue.test(text)
    // Definite singular object phrases are ordinary follow-up references even
    // when they are embedded in a sentence rather than led by "it" or "that".
    // The relevance filter still decides which exact recent binding, if any,
    // has literal support in the active conversation.
    || definiteObjectContinuationCue.test(text)
    || journalBatchContinuationCue.test(text);
}

function priorJournalBatchRefs(text, recentConversation, receipts) {
  const match = journalBatchContinuationCue.exec(text);
  if (!match) return [];
  const numberWord = match[1]?.toLowerCase() ?? "two";
  const count = ({ two: 2, three: 3, four: 4, five: 5 })[numberWord] ?? Number(numberWord);
  if (!Number.isSafeInteger(count) || count < 2 || count > 20) return [];
  const prior = recentConversation.at(-1);
  if (prior?.role !== "assistant") return [];
  const receiptSeqs = new Set(receipts.filter(({ requestId, ok, tool }) => (
    requestId === prior.requestId && ok && /^journal_(?:add|update|list)$/u.test(tool)
  )).map(({ receiptEventSeq }) => receiptEventSeq));
  const refs = new Set((prior.objectReferences ?? []).flatMap((group) => (
    group.type === "journal.entry" && group.source === "native:journal"
      && group.sourceEventSeqs?.some((seq) => receiptSeqs.has(seq))
      ? group.objects.map(({ ref }) => ref) : []
  )));
  return refs.size === count ? [...refs] : [];
}

function needsLocalCalendar(requestText) {
  return localCalendarCue.test(String(requestText ?? ""));
}

function missingMutationEvidence(core, receipts, registry) {
  if (core.mode !== "act" || !core.actions.length || receipts.some((receipt) => (
    receipt.ok && registry.get(receipt.tool)?.annotations?.readOnlyHint === false
  ))) return null;
  return {
    code: "MUTATION_RECEIPT_REQUIRED",
    message: "There is no successful tool receipt verifying that a requested change was made.",
  };
}

function exceptionalAuditReasons({ core, receipts, registry, findings, requestText }) {
  const reasons = [...findings.map(({ code, message }) => ({ code, message }))];
  if ((core.actions ?? []).some(({ mappings = [] }) => mappings.length > 0)) {
    reasons.push({
      code: "SEMANTIC_MAPPING_REQUIRES_REVIEW",
      message: "The accepted intent contains an explicit collection mapping; verify its coverage, correspondence shape, count equality, and member-boundary preservation against the literal receipts.",
    });
  }
  if (receipts.some(({ tool, ok }) => tool === "reference_set_record" && !ok)) {
    reasons.push({
      code: "REFERENCE_SET_RECORD_FAILED",
      message: "Execution attempted but failed to preserve an exact object or relationship set needed for later reference.",
    });
  }
  const domainReceipts = receipts.filter(({ tool }) => (
    !["request_capabilities", "request_tools", "reference_set_record"].includes(tool)
  ));
  const successful = domainReceipts.filter(({ ok }) => ok);
  const failed = domainReceipts.filter(({ ok }) => !ok);
  if (failed.length) {
    reasons.push({
      code: "TOOL_FAILURE_REQUIRES_SEMANTIC_REVIEW",
      message: "At least one domain tool failed; determine whether later receipts recovered the requested outcome.",
    });
  }
  if (core.mode === "act" && core.actions.length > 0 && successful.length === 0) {
    reasons.push({
      code: "ACTION_WITHOUT_SUCCESSFUL_RECEIPT",
      message: "The accepted action has no successful domain-tool receipt.",
    });
  }
  if (core.mode === "act" && core.actions.length > 0 && successful.length > 0
    && !successful.some(({ tool }) => registry.get(tool)?.annotations?.readOnlyHint === false)) {
    reasons.push({
      code: "ACTION_WITHOUT_MUTATION_RECEIPT",
      message: "The accepted action has successful reads but no tool receipt declaring a mutation.",
    });
  }
  for (const receipt of successful) {
    const annotations = registry.get(receipt.tool)?.annotations;
    if (annotations?.destructiveHint === true) {
      reasons.push({
        code: "DESTRUCTIVE_TOOL_RECEIPT",
        message: `${receipt.tool} declares destructive effects.`,
      });
    } else if (annotations?.readOnlyHint !== true && annotations?.readOnlyHint !== false) {
      reasons.push({
        code: "UNKNOWN_TOOL_EFFECTS",
        message: `${receipt.tool} does not declare whether it is read-only.`,
      });
    }
  }
  const destructiveLanguage = [requestText, ...core.actions.map(({ instruction }) => instruction)]
    .join("\n");
  if (/\b(?:delete|destroy|erase|purge)\b/iu.test(destructiveLanguage)) {
    reasons.push({
      code: "DESTRUCTIVE_INTENT_SEMANTICS",
      message: "The request uses destructive language; verify that the tool outcome has the same domain meaning.",
    });
  }
  return [...new Map(reasons.map((reason) => [reason.code, reason])).values()];
}

function callableToolCatalog(tools) {
  return tools
    .filter(({ name }) => !["request_capabilities", "request_tools"].includes(name))
    .map(({ name, title, description, source, upstreamName, capabilityId, capability, annotations }) => {
      const resourceLifecycle = (capability?.resources ?? []).flatMap((resource) => (
        Object.entries(resource.operations ?? {})
          .filter(([, operation]) => operation.available === true && operation.tool === name)
          .map(([operationName, operation]) => ({
            resource: resource.id,
            kind: resource.kind,
            management: resource.management,
            operation: operationName,
            batch: operation.batch,
            ...(operation.note ? { note: operation.note } : {}),
          }))
      ));
      return {
        name,
        title: title ?? null,
        description,
        source,
        upstreamName: upstreamName ?? null,
        capabilityId: capabilityId ?? null,
        annotations: annotations ?? null,
        ...(resourceLifecycle.length ? { resourceLifecycle } : {}),
      };
    });
}

function serializedBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function canonicalToolArguments(value) {
  if (Array.isArray(value)) return value.map(canonicalToolArguments);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonicalToolArguments(value[key])]),
    );
  }
  return value;
}

function connectionReferenceSets(requestId, result, sourceEventSeq) {
  if (!Number.isSafeInteger(sourceEventSeq) || !Array.isArray(result?.results)) return [];
  const definitions = new Map();
  const objectGroups = new Map();
  const relation = (left, right) => {
    const types = new Set([left.type, right.type]);
    if (types.has("todos.personal_task") && types.has("video.content_item")) {
      const from = left.type === "todos.personal_task" ? left : right;
      const to = left.type === "video.content_item" ? left : right;
      return { relationshipType: "todo_content_link", from, to };
    }
    if (types.has("todos.personal_task") && types.has("contacts.contact")) {
      const from = left.type === "todos.personal_task" ? left : right;
      const to = left.type === "contacts.contact" ? left : right;
      return { relationshipType: "todo_related_contact", from, to };
    }
    if (types.has("calendar.event") && types.has("todos.personal_task")) {
      const from = left.type === "calendar.event" ? left : right;
      const to = left.type === "todos.personal_task" ? left : right;
      return { relationshipType: "calendar_todo_context", from, to };
    }
    if (types.has("calendar.event") && types.has("contacts.contact")) {
      const from = left.type === "calendar.event" ? left : right;
      const to = left.type === "contacts.contact" ? left : right;
      return { relationshipType: "calendar_contact_other", from, to };
    }
    return null;
  };
  for (const resultItem of result.results.filter(({ linked }) => linked === true)) {
    const selected = relation(resultItem.from, resultItem.to);
    if (!selected) continue;
    for (const object of [selected.from, selected.to]) {
      const key = JSON.stringify([object.type, object.source]);
      const group = objectGroups.get(key) ?? {
        mention: "Objects in a completed direct connection",
        role: "relationship_endpoint",
        type: object.type,
        source: object.source,
        objects: [],
        sourceEventSeqs: [sourceEventSeq],
      };
      if (!group.objects.some(({ ref }) => ref === object.ref)) {
        group.objects.push({ id: object.id, ref: object.ref, display: object.display });
      }
      objectGroups.set(key, group);
    }
    const key = `${selected.relationshipType}\u0000${selected.from.type}\u0000${selected.to.type}`;
    const definition = definitions.get(key) ?? {
      display: `Completed ${selected.relationshipType} connections`,
      relationshipType: selected.relationshipType,
      fromType: selected.from.type,
      toType: selected.to.type,
      edges: [],
    };
    definition.edges.push({ fromRef: selected.from.ref, toRef: selected.to.ref });
    definitions.set(key, definition);
  }
  if (!definitions.size) return [];
  return recordedReferenceSets({
    requestId,
    relationshipSets: [...definitions.values()],
    availableObjectReferences: [...objectGroups.values()],
  });
}

function toolAttemptKey(name, args) {
  return `${name}\n${JSON.stringify(canonicalToolArguments(args))}`;
}

function receiptAttemptKey(receipt) {
  const argumentsObject = receipt?.resultFilter
    ? { ...(receipt.arguments ?? {}), result_filter: receipt.resultFilter }
    : receipt?.arguments;
  return toolAttemptKey(receipt?.tool, argumentsObject);
}

function failedCallLedger(receipts, maximumCharacters = 8_000) {
  const failed = receipts.filter((receipt) => (
    receipt?.ok === false && receipt.preExecutionRejection !== true
  ));
  if (!failed.length) return "";
  const entries = failed.map((receipt) => {
    const attemptKey = receiptAttemptKey(receipt);
    const exactArguments = receipt?.resultFilter
      ? { ...(receipt.arguments ?? {}), result_filter: receipt.resultFilter }
      : receipt.arguments;
    const entry = {
      tool: receipt.tool,
      argumentsFingerprint: createHash("sha256").update(attemptKey).digest("hex"),
      arguments: structuralEvidenceSummary(exactArguments, "/arguments"),
      error: receipt.error ?? "Tool call failed",
      retryRule: "Do not submit these same canonical arguments again. A retry must be materially different and supported by the tool contract and receipts.",
    };
    const serialized = JSON.stringify(entry);
    return serialized.length <= 4_000 ? entry : {
      tool: entry.tool,
      argumentsFingerprint: entry.argumentsFingerprint,
      error: entry.error,
      argumentsStoredInDurableReceipt: true,
      retryRule: entry.retryRule,
    };
  });
  const prefix = "Failed-call ledger (runtime-enforced across execution and repair): ";
  const serialized = JSON.stringify(entries);
  if (prefix.length + serialized.length <= maximumCharacters) return `${prefix}${serialized}`;
  const selected = [];
  for (const { tool, argumentsFingerprint, error, retryRule } of [...entries].reverse()) {
    const candidate = [{ tool, argumentsFingerprint, error, retryRule }, ...selected];
    if (prefix.length + JSON.stringify(candidate).length > maximumCharacters) continue;
    selected.unshift(candidate[0]);
  }
  return selected.length ? `${prefix}${JSON.stringify(selected)}` : "";
}

function regexEscape(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function responseWithCreatedTodoSequences(response, receipts) {
  const text = String(response ?? "").trim();
  const sequencedTasks = new Map();
  for (const receipt of receipts ?? []) {
    if (receipt?.tool !== "todo_add" || receipt.ok !== true) continue;
    const task = receipt.result?.task;
    const sequence = String(task?.sequence ?? "").trim();
    if (!/^\d+$/u.test(sequence)) continue;
    const groupName = String(task?.group_name ?? "").trim();
    const key = `${groupName}\n${sequence}`;
    sequencedTasks.set(key, { groupName, sequence });
  }
  const missing = [...sequencedTasks.values()].filter(({ sequence }) => {
    const number = regexEscape(sequence);
    return !new RegExp(`(?:#\\s*${number}\\b|\\bsequence(?:\\s+number)?\\s*(?:is|:|#)?\\s*${number}\\b)`, "iu").test(text);
  });
  if (missing.length === 0) return text;
  const references = missing.map(({ groupName, sequence }) => (
    `**${groupName ? `${groupName} ` : ""}#${sequence}**`
  ));
  const sequenceNotice = missing.length === 1
    ? `Sequence number: ${references[0]}.`
    : ["Sequence numbers:", ...references.map((reference) => `- ${reference}`)].join("\n");
  return text ? `${text}\n\n${sequenceNotice}` : sequenceNotice;
}

function recentToolReceiptIndex(ledger, recentConversation, maximumReceipts = 16) {
  if (typeof ledger?.toolReceiptList !== "function") return [];
  const requestIds = [...new Set(
    [...recentConversation].reverse().map(({ requestId }) => requestId).filter(Boolean),
  )];
  const receipts = [];
  for (const requestId of requestIds) {
    const page = ledger.toolReceiptList({ requestId, limit: Math.min(6, maximumReceipts) });
    for (const receipt of page.receipts ?? []) {
      receipts.push({
        receiptEventSeq: receipt.receiptEventSeq,
        requestId: receipt.requestId,
        occurredAtUtc: receipt.occurredAtUtc,
        tool: receipt.tool,
        status: receipt.status,
        ok: receipt.ok,
      });
      if (receipts.length >= maximumReceipts) return receipts;
    }
  }
  return receipts;
}

function priorReceiptInstructions(receipts) {
  if (!receipts.length) return "";
  return [
    "# Recent durable receipt index",
    "This compact index is execution evidence for conversational continuations. It does not contain arguments or results. Use tool_receipt_read only when the current request actually needs an opaque value or exact prior outcome; do not treat the index itself as proof and do not repeat the original action to recover evidence.",
    JSON.stringify(receipts, null, 2),
  ].join("\n");
}

const toolFailureKinds = new Set([
  "authentication_failure",
  "contract_mismatch",
  "provider_rejection",
  "provider_state_conflict",
  "transient_provider_failure",
  "transport_failure",
]);

function boundedFailureString(value, maximumLength = 2048) {
  return typeof value === "string" && value.length > 0 && value.length <= maximumLength
    ? value
    : null;
}

function normalizedToolFailure(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.contractVersion !== 1
    || !toolFailureKinds.has(value.kind)
    || !/^[A-Z][A-Z0-9_]{2,127}$/.test(value.code ?? "")
    || typeof value.terminalForCurrentRequest !== "boolean") {
    return null;
  }
  const requiredStrings = [
    "retry", "serverName", "capabilityId", "transportId", "contractFingerprint", "step",
  ];
  if (requiredStrings.some((field) => boundedFailureString(value[field]) === null)) return null;
  if (!/^[0-9a-f]{64}$/.test(value.contractFingerprint)) return null;
  const method = value.method == null ? null : boundedFailureString(value.method, 32);
  const requestPath = value.path == null ? null : boundedFailureString(value.path);
  const httpStatus = value.httpStatus == null ? null : Number(value.httpStatus);
  if ((value.method != null && method === null)
    || (value.path != null && requestPath === null)
    || (httpStatus !== null && (!Number.isSafeInteger(httpStatus) || httpStatus < 100 || httpStatus > 599))) {
    return null;
  }
  return {
    contractVersion: 1,
    kind: value.kind,
    code: value.code,
    terminalForCurrentRequest: value.terminalForCurrentRequest,
    retry: value.retry,
    serverName: value.serverName,
    capabilityId: value.capabilityId,
    transportId: value.transportId,
    contractFingerprint: value.contractFingerprint,
    step: value.step,
    method,
    path: requestPath,
    httpStatus,
  };
}

export function terminalToolFailureFindings(receipts) {
  return receipts.flatMap((receipt) => {
    const toolFailure = normalizedToolFailure(receipt?.toolFailure);
    if (!toolFailure?.terminalForCurrentRequest) return [];
    return [{
      code: "TERMINAL_TOOL_CONTRACT_FAILURE",
      tool: receipt.tool,
      message: `${receipt.tool} encountered ${toolFailure.code}; the unchanged operation is terminal for this request.`,
      repairInstruction: "Do not retry this operation or substitute another transport. Preserve earlier receipts and report the MCP or connection change required before retrying.",
      terminalForCurrentRequest: true,
      toolFailure,
    }];
  });
}

function repeatedToolFailure(receipts, name, message, definition, toolArguments) {
  const readOnly = definition?.annotations?.readOnlyHint === true;
  const attemptKey = toolAttemptKey(name, toolArguments);
  // A different read argument may correct an invalid identifier; repeated write errors stay terminal.
  if (!receipts.some((receipt) => receipt.tool === name && !receipt.ok && receipt.error === message
    && (!readOnly || toolAttemptKey(name, receipt.arguments) === attemptKey))) return null;
  const serverName = definition?.source?.replace(/^mcp:/u, "") || "Application tool";
  return {
    contractVersion: 1, kind: "provider_rejection", code: "REPEATED_TOOL_ERROR",
    terminalForCurrentRequest: true, retry: "after_underlying_error_is_corrected_in_a_new_request",
    serverName, capabilityId: definition?.capabilityId || "native",
    transportId: name, contractFingerprint: createHash("sha256").update(message).digest("hex"),
    step: "repeated_tool_error", method: null, path: null, httpStatus: null,
  };
}

function terminalToolFailureNotice(findings) {
  const failure = findings[0]?.toolFailure;
  if (!failure) return "";
  if (failure.step === "provider_configuration") {
    return `${failure.serverName} is not configured, so its dependent work remains incomplete and will not enter audit or repair. Configure the provider, then retry in a new request. Any earlier successful steps remain recorded.`;
  }
  if (failure.step === "tool_result_validation") {
    return `${failure.serverName} returned a result that failed its tool's output contract. The operation was attempted; this error does not prove whether it changed data. Use the verification results above for the observed state. Further attempts are blocked until the provider is corrected and its tools are rediscovered.`;
  }
  if (failure.step === "repeated_tool_error") {
    return `${failure.serverName} repeatedly failed with the same error. Automatic retries have stopped. The requested work remains incomplete unless confirmed by successful receipts; the underlying error needs correction before another attempt.`;
  }
  if (failure.step === "final_confirmation_handoff") {
    return `${failure.serverName} finished the preview but did not return a usable final yes-or-no step. Nothing was changed, and Agent Slayer saved the result instead of retrying. Refresh the integration after ${failure.serverName} is corrected, then try again.`;
  }
  const operation = [failure.method, failure.path].filter(Boolean).join(" ");
  const status = failure.httpStatus == null ? failure.code : `HTTP ${failure.httpStatus}`;
  return [
    `Transfer status: ${failure.serverName} did not honor its advertised artifact-transfer contract`,
    operation ? ` for ${operation}` : "",
    ` (${status}). The unchanged transfer will not be retried until the integration is refreshed after the MCP changes. Earlier successful steps remain recorded.`,
  ].join("");
}

const internalBlockedResponseNarration = /\b(?:the user|the executor|the (?:executor|proposed|repaired) response|(?:completion|post-repair|semantic) audit|audit (?:outcome|result|summary)|(?:execution|mutation|repaired|tool) receipts?|repair(?:ed)? (?:attempt|outcome|response))\b/iu;

function protectedReadResultFields(toolDefinition, toolDefinitions) {
  return [...new Set([
    ...objectReferenceProtectedFields(toolDefinition, toolDefinitions),
    ...(toolDefinition?.readResultProtectedFields ?? []),
  ])];
}

function auditedUserResponse(audit, proposedResponse) {
  if (audit.responseCorrection) {
    const replacement = audit.responseCorrection.replacement.trim();
    if (audit.responseCorrection.reason.trim() && replacement) return replacement;
  } else if (proposedResponse?.trim()) {
    return proposedResponse;
  }
  const summary = String(audit?.summary ?? "").trim();
  if (summary && !internalBlockedResponseNarration.test(summary)) return summary;
  const satisfied = audit?.satisfied ?? audit?.satisfiedCriteria;
  const remainingActions = audit?.remaining ?? audit?.remainingActions;
  const partial = Array.isArray(satisfied) && satisfied.length > 0;
  const opening = partial
    ? "I completed part of the request, but I couldn't complete everything requested."
    : "I couldn't complete the request.";
  const remaining = Array.isArray(remainingActions)
    ? remainingActions.map((action) => String(action).trim()).filter(Boolean)
    : [];
  return remaining.length
    ? [opening, "", "Still incomplete:", ...remaining.map((action) => `- ${action}`)].join("\n")
    : opening;
}

function finalConfirmationHandoffFailure(toolName, toolDefinition) {
  const source = String(toolDefinition?.source ?? "mcp:unknown");
  const native = source === "local";
  const serverName = source.startsWith("mcp:") ? source.slice(4) : source;
  const contractFingerprint = createHash("sha256").update(JSON.stringify(canonicalToolArguments({
    source,
    upstreamName: toolDefinition?.upstreamName ?? null,
    parameters: toolDefinition?.parameters ?? null,
    outputSchema: toolDefinition?.outputSchema ?? null,
  }))).digest("hex");
  return {
    contractVersion: 1,
    kind: "contract_mismatch",
    code: native ? "NATIVE_FINAL_CONFIRMATION_INVALID" : "MCP_FINAL_CONFIRMATION_INVALID",
    terminalForCurrentRequest: true,
    retry: native
      ? "after_native_contract_correction_and_application_restart"
      : "after_provider_contract_correction_and_integration_refresh",
    serverName,
    capabilityId: toolDefinition?.capabilityId ?? `integration:${serverName}`,
    transportId: native ? "native-tool-registry" : "mcp-control-plane",
    contractFingerprint,
    step: "final_confirmation_handoff",
    method: null,
    path: null,
    httpStatus: null,
    sourceTool: toolName,
  };
}

function joinedInstructions(...sections) {
  return sections.map((section) => String(section ?? "").trim()).filter(Boolean).join("\n\n");
}

function compactWorkingContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const fields = [
    "active_frontdoor_id", "active_item_id", "active_task_id", "current_project_id",
    "ActiveContextVersion", "context_version", "active_scope", "breadcrumb",
  ];
  return Object.fromEntries(fields.filter((name) => Object.hasOwn(value, name)).map((name) => [name, value[name]]));
}

function continuationEvidence(value) {
  if (Array.isArray(value)) return value.map(continuationEvidence);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).flatMap(([name, child]) => {
    // Old receipts may contain retired schema attachments; keep them out of continuation context.
    if (["schema_contexts", "schemaProjection", "result_filter"].includes(name)) return [];
    if (name === "working_context") return [[name, compactWorkingContext(child)]];
    return [[name, continuationEvidence(child)]];
  }));
}

function continuationReceipt(receipt) {
  const compact = {
    receiptEventSeq: receipt.receiptEventSeq ?? null,
    tool: receipt.tool,
    status: receipt.ok ? "complete" : "error",
    arguments: receipt.arguments,
    ...(Object.hasOwn(receipt, "result") ? { evidence: continuationEvidence(receipt.result) } : {}),
    ...(receipt.error ? { error: receipt.error } : {}),
    ...(receipt.toolFailure ? { toolFailure: receipt.toolFailure } : {}),
    ...(receipt.deferredActionReference ? { deferredActionReference: receipt.deferredActionReference } : {}),
    ...(receipt.modelInputAttachments?.length
      ? { modelInputAttachments: receipt.modelInputAttachments }
      : {}),
    ...(receipt.intentOutcomeRefs?.length ? { intentOutcomeRefs: receipt.intentOutcomeRefs } : {}),
    ...(receipt.intentOutcomeBindings?.length
      ? { intentOutcomeBindings: receipt.intentOutcomeBindings }
      : {}),
  };
  return compact;
}

function compactModelInputAttachmentEvidence(value) {
  return modelInputAttachments(value).map((attachment) => ({
    mediaKind: attachment.mediaKind ?? null,
    filename: attachment.filename ?? null,
    mimeType: attachment.mimeType ?? null,
    byteSize: attachment.byteSize ?? null,
    sha256: attachment.sha256 ?? null,
    source: attachment.source ?? null,
    transportId: attachment.transportId ?? null,
    cache: attachment.cache ?? null,
    availableInModelChain: true,
  }));
}

function structuralEvidenceSummary(value, pointer = "", depth = 0, budget = { nodes: 1500 }) {
  const stored = () => ({
    storedAt: pointer || "/", type: Array.isArray(value) ? "array" : typeof value,
    ...(typeof value === "string" ? { characters: value.length }
      : Array.isArray(value) ? { items: value.length } : {}),
  });
  // Summarize whole values with exact source paths; never cut prose or a JSON
  // record into a prefix, and never manufacture a semantic interpretation.
  if (--budget.nodes < 0 || depth > 10 || (typeof value === "string" && value.length > 512)) return stored();
  if (Array.isArray(value)) return value.map((child, index) => structuralEvidenceSummary(child, `${pointer}/${index}`, depth + 1, budget));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key, structuralEvidenceSummary(child, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, depth + 1, budget),
  ]));
  return value;
}

export function sameRequestReceiptInstructions(receipts, maximumCharacters = 24_000) {
  if (!receipts.length) return "";
  const header = [
    "# Earlier execution evidence from this same user request",
    "Each source-referenced entry below is the compact canonical continuation projection of one durable tool receipt. Treat successful entries as completed actions, continue from their evidence, and do not repeat them unless the user explicitly asked for repetition.",
    "Failed calls remain failed across execution, audit, and repair. The failed-call ledger names runtime-enforced argument fingerprints. Never resubmit one of those exact calls; use a materially corrected argument object supported by the error and receipts, or report the blocker.",
    "Entries marked evidenceStoredInDurableReceipt are structural summaries, not complete results. storedAt identifies a whole value retained in the durable receipt projection; no text prefix or inferred meaning replaces it. Read missing evidence only when needed. The receipt index preserves every source and outcome even when its detail does not fit. Never repeat an action to recover evidence.",
  ].join("\n");
  const index = {};
  for (const receipt of receipts) {
    const key = `${receipt.tool}:${receipt.ok ? "complete" : "error"}`;
    (index[key] ??= []).push(receipt.receiptEventSeq ?? null);
  }
  const sourceIndex = `Receipt index (tool:outcome → source event numbers): ${JSON.stringify(index)}`;
  const failureLedger = failedCallLedger(receipts, Math.min(8_000, Math.max(0, maximumCharacters - header.length - sourceIndex.length - 4)));
  // Reserve room for references before admitting any large result. Spend the
  // remaining space on recent evidence first, then render in original order.
  // An early schema discovery must not displace later records or write receipts.
  const blocks = [];
  let characters = header.length + sourceIndex.length + failureLedger.length + (failureLedger ? 4 : 2);
  if (characters > maximumCharacters) return "";
  for (let index = receipts.length - 1; index >= 0; index -= 1) {
    const receipt = receipts[index];
    const reference = JSON.stringify({
      receiptEventSeq: receipt.receiptEventSeq ?? null,
      tool: receipt.tool,
      status: receipt.ok ? "complete" : "error",
      evidenceStoredInDurableReceipt: true,
    });
    if (characters + reference.length + 2 > maximumCharacters) continue;
    blocks.push({ index, text: reference });
    characters += reference.length + 2;
  }
  for (const block of blocks) {
    const projection = continuationReceipt(receipts[block.index]);
    const summary = JSON.stringify({ ...structuralEvidenceSummary(projection), evidenceStoredInDurableReceipt: true });
    if (characters + summary.length - block.text.length <= maximumCharacters) {
      characters += summary.length - block.text.length;
      block.text = summary;
    }
  }
  for (const block of blocks) {
    const exact = JSON.stringify(continuationReceipt(receipts[block.index]));
    const additionalCharacters = exact.length - block.text.length;
    if (characters + additionalCharacters > maximumCharacters) continue;
    block.text = exact;
    characters += additionalCharacters;
  }
  return [
    header, sourceIndex, ...(failureLedger ? [failureLedger] : []),
    ...blocks.reverse().map(({ text }) => text),
  ].join("\n\n");
}

function inlineToolResult(toolResult, { tool, receiptEventSeq, maximumCharacters }) {
  const serialized = JSON.stringify(toolResult ?? null);
  if (serialized.length <= maximumCharacters || !Number.isSafeInteger(receiptEventSeq)) {
    return { deliveredResult: toolResult, fullResultCharacters: serialized.length, paged: false };
  }
  return {
    deliveredResult: {
      full_result_stored_in_receipt: true,
      receipt_event_seq: receiptEventSeq,
      tool,
      full_result_characters: serialized.length,
      continuation: "Call tool_receipt_read with this receipt_event_seq starting at offset 0 to page the exact call arguments, result, and status. No arbitrary JSON prefix was included because it could split a value or record. Do not repeat the original tool action.",
    },
    fullResultCharacters: serialized.length,
    paged: true,
  };
}

function providerToolError(tool, result) {
  const serialized = JSON.stringify(result ?? null);
  const detail = serialized.length > 2 && serialized.length <= 2_000 ? `: ${serialized}` : "";
  return `${tool} returned an MCP error result${detail}`;
}

const returnToOrientationTool = {
  name: "return_to_orientation",
  description: "Run normal orientation and tool selection again when a new tool receipt materially changes the understanding of the user's request or reveals an essential input the original orientation did not know about. Cite that receipt. Ordinary execution results, retries, and missing exact tools within accepted capabilities use the existing execution workflow.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      receipt_event_seq: { type: "integer", minimum: 1 },
      reason: { type: "string", minLength: 1, maxLength: 500 },
    },
    required: ["receipt_event_seq", "reason"],
  },
  strict: true,
};

export class SlayerRuntime {
  constructor({
    modelTransport, registry, contextBuilder, requestCompiler = null, ledger, config,
    resultFilter = new ResultFilterBoundary(),
    objectReferenceFilter = (groups) => groups,
    shadowRequestSearch = null,
    assembleRequestInputs = null,
  }) {
    this.modelTransport = modelTransport;
    this.registry = registry;
    this.contextBuilder = contextBuilder;
    this.requestCompiler = requestCompiler;
    this.ledger = ledger;
    this.config = config;
    this.resultFilter = resultFilter;
    this.objectReferenceFilter = objectReferenceFilter;
    this.shadowRequestSearch = shadowRequestSearch;
    this.assembleRequestInputs = assembleRequestInputs;
    this.systemPrompt = null;
  }

  async loadSystemPrompt() {
    if (this.systemPrompt == null) this.systemPrompt = await fs.readFile(this.config.systemPromptPath, "utf8");
    return this.systemPrompt;
  }

  async #runStructuredStep({
    requestId,
    channel,
    step,
    label,
    stepIndex,
    model,
    effort,
    input,
    developerInstructions,
    requestAttachmentInput = null,
    outputSchema,
    acceptValue = null,
    runTimeoutMs = null,
    cycle = "",
  }) {
    const operationId = `${this.modelTransport.id}:${requestId}:${step}${cycle}`;
    this.ledger.append({
      type: "agent.step", phase: "start", status: "processing", actorType: "service",
      actorName: "Structured turn workflow", channel, turnId: requestId, operationId,
      name: label, content: `Started ${label.toLowerCase()}`,
      payload: { workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort },
    });
    const filteredContext = this.resultFilter.filterContext(developerInstructions, {
      requestId,
      interactionId: operationId,
      source: `${step}.developer_context`,
      maximumCharacters: this.config.maxFilteredContextCharacters ?? 256 * 1024,
    });
    developerInstructions = filteredContext.text;
    this.ledger.append({
      type: "search.filter", status: "complete", actorType: "service",
      actorName: "Search result filter", channel, turnId: requestId, operationId,
      name: `${label} context filter`, content: filteredContext.receipt.status,
      payload: filteredContext.receipt,
    });
    const turnRequest = {
      model,
      effort,
      conversationId: null,
      baseInstructions: step.startsWith("orientation")
        ? commonSenseInstructions
        : step === "tool_selection"
          ? toolSelectionInstructions
          : auditInstructions,
      developerInstructions,
      input,
      requestAttachmentInput,
      tools: [],
      outputSchema,
      maxToolCalls: 0,
      runTimeoutMs,
    };
    const providerRequest = this.modelTransport.describeRequest(turnRequest);
    this.ledger.append({
      type: "context.sent", status: "complete", actorType: "system", actorName: "Context builder",
      channel, turnId: requestId, name: `${label} context sent`, content: developerInstructions,
      payload: {
        workflowStep: step, workflowStepLabel: label, stepIndex,
        structuredOutputSchema: providerRequest.outputSchema
          ?? providerRequest.structuredOutput
          ?? outputSchema,
        boundedContextCharacters: developerInstructions.length,
      },
    });
    this.ledger.append({
      type: "tools.sent", status: "complete", actorType: "system", actorName: "Tool registry",
      channel, turnId: requestId, name: `No tools callable during ${label.toLowerCase()}`,
      payload: {
        workflowStep: step, workflowStepLabel: label, stepIndex,
        count: 0, availableCount: this.registry.toolDefinitions().length, tools: [],
      },
    });
    this.ledger.append({
      type: "model.request", phase: "start", status: "processing", actorType: "service",
      actorName: `${this.modelTransport.displayName} transport`, channel, turnId: requestId,
      operationId, name: `${label} model request`,
      payload: {
        ...providerRequest,
        workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort,
      },
    });
    let responseRecorded = false;
    try {
      const result = await this.modelTransport.runTurn({
        ...turnRequest,
        onEvent: (event) => {
          if (event.type !== "request.started") return;
          this.ledger.append({
            type: "model.call", phase: "start", status: "processing", actorType: "service",
            actorName: model, channel, turnId: requestId, operationId, name: "LLM call",
            payload: { ...event, workflowStep: step, workflowStepLabel: label, stepIndex },
          });
        },
        onToolCall: async ({ tool }) => {
          throw new Error(`${tool} is not callable during ${label.toLowerCase()}`);
        },
      });
      this.ledger.append({
        type: "model.response", phase: "end", status: "complete", actorType: "model",
        actorName: model, channel, turnId: requestId, operationId, name: `${label} model response`,
        content: result.text,
        payload: {
          workflowStep: step, workflowStepLabel: label, stepIndex,
          transport: this.modelTransport.id,
          conversationId: result.conversationId ?? result.threadId ?? null,
          providerTurnId: result.providerTurnId ?? result.turnId ?? null,
          status: result.status,
          messages: result.messages,
          protocolEvents: result.events,
        },
      });
      this.ledger.append({
        type: "model.usage", status: "complete", actorType: "service",
        actorName: `${this.modelTransport.displayName} usage`, channel, turnId: requestId,
        operationId, name: `${label} model usage`,
        payload: {
          ...result.usage,
          workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort,
        },
      });
      responseRecorded = true;
      const parsedValue = parseStructuredModelOutput(result.text, outputSchema, label);
      const normalizedValue = outputSchema === completionAuditSchema
        ? normalizeCompletionAudit(parsedValue)
        : parsedValue;
      const value = acceptValue ? acceptValue(normalizedValue) : normalizedValue;
      this.ledger.append({
        type: "agent.step", phase: "end", status: "complete", actorType: "service",
        actorName: "Structured turn workflow", channel, turnId: requestId, operationId,
        name: label, content: value.summary ?? `Completed ${label.toLowerCase()}`,
        payload: { workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort, result: value },
      });
      return { value, structuredValue: normalizedValue, result };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const diagnostics = error?.data && typeof error.data === "object" && !Array.isArray(error.data)
        ? error.data
        : {};
      if (!responseRecorded) {
        this.ledger.append({
          type: "model.response", phase: "error", status: "error", actorType: "external",
          actorName: this.modelTransport.displayName, channel, turnId: requestId,
          operationId, name: `${label} model response failed`, payload: diagnostics, error: message,
        });
        if (diagnostics.usage) {
          this.ledger.append({
            type: "model.usage", status: "complete", actorType: "service",
            actorName: `${this.modelTransport.displayName} usage`, channel, turnId: requestId,
            operationId, name: `${label} model usage before failure`,
            payload: {
              ...diagnostics.usage,
              workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort,
              responseFailed: true,
            },
          });
        }
      }
      this.ledger.append({
        type: "agent.step", phase: "error", status: "error", actorType: "service",
        actorName: "Structured turn workflow", channel, turnId: requestId, operationId,
        name: label, content: message, error: message,
        payload: { workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort },
      });
      throw error;
    }
  }

  async #runExecutorStep(args, { step, label, stepIndex, effort, initialReceipts = [] }) {
    const operationId = `${this.modelTransport.id}:${args.requestId}:${step}${args.cycle ?? ""}`;
    this.ledger.append({
      type: "agent.step", phase: "start", status: "processing", actorType: "service",
      actorName: "Structured turn workflow", channel: args.channel ?? "web", turnId: args.requestId,
      operationId, name: label, content: `Started ${label.toLowerCase()}`,
      payload: { workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort },
    });
    try {
      const execution = await this.#runExecutor({
        ...args,
        effort,
        workflowStep: step,
        workflowStepLabel: label,
        stepIndex,
        isolatedConversation: true,
        conversationStartEventSeq: typeof this.ledger.conversationBoundaryEventSeq === "function"
          ? this.ledger.conversationBoundaryEventSeq()
          : 0,
        initialReceipts,
      });
      this.ledger.append({
        type: "agent.step", phase: "end", status: "complete", actorType: "service",
        actorName: "Structured turn workflow", channel: args.channel ?? "web", turnId: args.requestId,
        operationId, name: label, content: execution.text,
        payload: {
          workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort,
          toolCallCount: execution.toolCallCount,
        },
      });
      return execution;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ledger.append({
        type: "agent.step", phase: "error", status: "error", actorType: "service",
        actorName: "Structured turn workflow", channel: args.channel ?? "web", turnId: args.requestId,
        operationId, name: label, content: message, error: message,
        payload: { workflowStep: step, workflowStepLabel: label, stepIndex, reasoningEffort: effort },
      });
      throw error;
    }
  }

  async #runCommonSenseWorkflow(args, continuation = null) {
    const channel = args.channel ?? "web";
    const cycle = continuation ? ":resumed" : "";
    const runStructuredStep = (options) => this.#runStructuredStep({ ...options, cycle });
    const workflowStartedAt = Date.now();
    let pausedDurationMs = 0;
    const configuredTimeoutMs = args.runLimits?.timeoutMs ?? null;
    const configuredMaxToolCalls = args.runLimits == null
      ? this.config.maxToolCalls
      : args.runLimits.maxToolCalls;
    const remainingTimeoutMs = () => {
      if (configuredTimeoutMs === null) return null;
      const remaining = configuredTimeoutMs - (Date.now() - workflowStartedAt - pausedDurationMs);
      if (remaining <= 0) throw new Error(`Turn workflow timed out after ${configuredTimeoutMs}ms`);
      return remaining;
    };

    const registeredTools = this.registry.toolDefinitions();
    const allowedToolNames = Array.isArray(args.allowedToolNames)
      ? new Set(args.allowedToolNames)
      : null;
    const authorizedTools = allowedToolNames
      ? registeredTools.filter(({ name }) => allowedToolNames.has(name))
      : registeredTools;
    if (allowedToolNames && authorizedTools.length !== allowedToolNames.size) {
      const availableNames = new Set(authorizedTools.map(({ name }) => name));
      const unavailable = [...allowedToolNames].filter((name) => !availableNames.has(name));
      throw new Error(`Authorized request tool is unavailable: ${unavailable.join(", ")}`);
    }
    const availableTools = requestScopedTools(authorizedTools, args.text);
    const timeout = remainingTimeoutMs();
    const assembledInputs = continuation?.assembledInputs ?? await this.assembleRequestInputs?.({
      text: args.text,
      selectedObjectCandidates: args.selectedObjectCandidates,
      tools: availableTools,
      requestId: args.requestId,
      channel,
      signal: timeout === null ? undefined : AbortSignal.timeout(timeout),
    }) ?? [];
    const assembledInputContext = assembledInputs.length ? joinedInstructions(
      "# Resolved inputs for the current request",
      "These exact linked work items and their verified evidence are part of the current request. Use their facts to interpret the user's request within its original scope.",
      JSON.stringify(assembledInputs.map(({ sourceRef, summary, providerEvidenceFiles, attachments }) => ({
        sourceRef, summary, files: providerEvidenceFiles.map(({ ref, originalFilename, mimeType, byteSize }) => ({
          ref, originalFilename, mimeType, byteSize,
        })),
        attachments: attachments.map(({ filename, mimeType, byteSize }) => ({ filename, mimeType, byteSize })),
      })), null, 2),
    ) : "";
    const inputObjectReferences = assembledInputs.flatMap(({
      source, objects, providerEvidenceFiles, sourceEventSeq,
    }) => objectReferenceGroupsFromToolResult({
      toolDefinition: { name: "request assembly", source },
      toolDefinitions: availableTools,
      result: { objects, providerEvidenceFiles },
      sourceEventSeq,
    }));
    const priorExecutionReceipts = continuation?.receipts ?? [];
    const reorientationContext = continuation ? joinedInstructions(
      "# Resume the original request with newly discovered evidence",
      `Receipt ${continuation.trigger.receipt_event_seq}: ${continuation.trigger.reason}`,
      sameRequestReceiptInstructions(priorExecutionReceipts),
    ) : "";
    if (!continuation && this.shadowRequestSearch && allowedToolNames === null && args.text?.trim()) {
      void this.#recordShadowRequestSearch(args, channel);
    }

    const boundaryEventSeq = typeof this.ledger.conversationBoundaryEventSeq === "function"
      ? this.ledger.conversationBoundaryEventSeq()
      : 0;
    const recentConversation = typeof this.ledger.recentConversation === "function"
      ? this.ledger.recentConversation({
          beforeRequestId: args.requestId,
          afterEventSeq: boundaryEventSeq,
          limit: 3,
        })
      : [];
    const previousState = typeof this.ledger.latestConversationState === "function"
      ? this.ledger.latestConversationState({ afterEventSeq: boundaryEventSeq })
      : null;
    const catalog = requestCapabilityCatalog(availableTools);
    const routing = await this.requestCompiler.compile({
      tools: availableTools,
      text: args.text,
      attachment: args.attachment,
      recentConversation,
      previousCapabilities: [],
    });
    const directlyRoutedCapabilities = routing.capabilities.filter((capability) => (
      routing.reasons.some((reason) => (
        reason === `${capability}:request`
        || reason === `${capability}:declared-alias`
        || reason.startsWith(`${capability}:explicit-hat:`)
      ))
    ));
    const activeActionReferences = typeof this.ledger.activeDeferredActionReferences === "function"
      ? this.ledger.activeDeferredActionReferences({ afterEventSeq: boundaryEventSeq })
      : [];
    const referencedExchanges = typeof this.ledger.referencedExchangesForRequest === "function"
      ? this.ledger.referencedExchangesForRequest(args.requestId, { limit: 8 })
      : [];
    const includePriorOperationalEvidence = needsPriorOperationalEvidence(
      args.text,
      args.selectedObjectCandidates,
      referencedExchanges,
    );
    // Orientation always receives the bounded recent exchange. It decides how
    // much that conversation matters; a keyword gate cannot reliably classify
    // ordinary continuations such as "You can connect ...". Exact operational
    // evidence remains gated so unrelated old bindings, receipts, and deferred
    // actions do not become current action targets.
    const relevantConversation = recentConversation;
    const relevantActionReferences = includePriorOperationalEvidence ? activeActionReferences : [];
    const recentToolReceipts = recentToolReceiptIndex(this.ledger, [
      ...(includePriorOperationalEvidence ? relevantConversation : []),
      ...referencedExchanges.map(({ requestId }) => ({ requestId })),
    ]);
    const reusableReferencedExchanges = referencedExchanges.filter((exchange) => (
      exchange.objectReferencePolicy == null
        ? exchange.taskOutcome !== "incomplete" && exchange.status !== "error"
        : exchange.objectReferencePolicy !== "fresh_read_required"
    ));
    const reusableReferencedObjectReferences = this.objectReferenceFilter(
      reusableReferencedExchanges.flatMap(({ objectReferences = [] }) => objectReferences),
    );
    const requestEventSeq = typeof this.ledger.eventSequence === "function"
      ? this.ledger.eventSequence(args.requestEventId)
      : null;
    const currentAttachmentReferences = currentRequestAttachmentObjectReferences(
      args.attachment,
      requestEventSeq,
    );
    const recentEvidenceText = [
      args.text,
      ...(referencedExchanges.length ? [] : relevantConversation.map(({ content }) => content)),
    ].filter(Boolean).join("\n");
    const inheritedReferenceSets = mergeReferenceSets([
      ...(includePriorOperationalEvidence
        ? relevantConversation.flatMap(({ referenceSets = [] }) => referenceSets)
        : []),
      ...reusableReferencedExchanges.flatMap(({ referenceSets = [] }) => referenceSets),
      ...priorExecutionReceipts.flatMap(({ referenceSets = [] }) => referenceSets),
    ]);
    const inheritedSetObjectRefs = referenceSetObjectRefs(inheritedReferenceSets);
    const priorBatchRefs = includePriorOperationalEvidence && !args.selectedObjectCandidates?.length
      ? priorJournalBatchRefs(args.text, relevantConversation, recentToolReceipts) : [];
    // An explicit exchange reference is the user's subject switch. Keep that
    // exchange's exact bindings below, and admit a recent-conversation binding
    // only when the current request independently names its human display.
    // Do not make the referenced exchange a gateway to every recent binding.
    const relevantRecentObjectReferences = relevantObjectReferenceCatalog(
      this.objectReferenceFilter((includePriorOperationalEvidence || referencedExchanges.length)
        ? relevantConversation.flatMap(({ objectReferences = [] }) => objectReferences)
        : []),
      {
        evidenceText: recentEvidenceText,
        alwaysRefs: [...inheritedSetObjectRefs, ...priorBatchRefs],
        // Orientation is the semantic selection point. Do not truncate a
        // relevant prior batch before the model can select its members or its
        // compact generated set.
        maximumObjects: Math.max(500, inheritedSetObjectRefs.length),
      },
    );
    const availableObjectReferences = explicitReferenceObjectCatalog(
      relevantRecentObjectReferences,
      this.objectReferenceFilter([
        ...reusableReferencedObjectReferences,
        ...currentAttachmentReferences,
        ...inputObjectReferences,
        ...priorExecutionReceipts.flatMap(({ objectReferences = [] }) => objectReferences),
      ]),
    );
    const selectedObjectCandidates = args.selectedObjectCandidates ?? [];
    const orientationObjectReferences = mergeObjectReferenceGroups([
      ...availableObjectReferences,
      ...selectedObjectCandidateGroups(selectedObjectCandidates, requestEventSeq),
    ]);
    const availableReferenceSets = mergeReferenceSets([
      ...inheritedReferenceSets,
      ...objectReferenceSets(orientationObjectReferences),
    ]);
    const orientationBaseContext = await this.contextBuilder.build(args.requestId, args.text, {
      attachment: args.attachment,
      nativeConversation: false,
      continuingConversation: false,
      conversationStartEventSeq: boundaryEventSeq,
      capabilities: [],
      conversationCheckpoint: null,
      includeRecentExchanges: false,
      includeReferencedObjectReferences: false,
    });
    const schema = commonSenseCoreSchema({
      capabilities: catalog.map(({ capability }) => capability),
      contextViewIds: catalog.flatMap(({ contextViews = [] }) => contextViews.map(({ id }) => id)),
      actionReferenceIds: relevantActionReferences.map(({ referenceId }) => referenceId),
      objectRefs: availableCoreObjectRefs(orientationObjectReferences, selectedObjectCandidates),
      objectSetRefs: availableReferenceSets
        .filter(({ kind }) => kind === "object_set").map(({ ref }) => ref),
      relationshipSetRefs: availableReferenceSets
        .filter(({ kind }) => kind === "relationship_set").map(({ ref }) => ref),
      objectTypes: flatObjectReferences(orientationObjectReferences).map(({ type }) => type),
      requestId: args.requestId,
    });
    const priorConversationSummary = JSON.stringify({
      priorObjective: previousState?.activeObjective ?? null,
      openQuestions: previousState?.unresolvedQuestions ?? [],
      recent: relevantConversation.map(({ eventSeq, role, content }) => ({ eventSeq, role, content })),
    }, null, 2);
    const orientationDeveloperInstructions = joinedInstructions(
      commonSenseContext({
        requestId: args.requestId,
        requestEventSeq,
        requestText: args.text,
        recentConversation: relevantConversation,
        conversationSummary: priorConversationSummary,
        capabilityCatalog: catalog,
        selectedObjectCandidates,
        availableObjectReferences,
        availableReferenceSets,
        deferredActionReferences: relevantActionReferences,
        explicitHats: routing.explicitHats,
        localCalendar: needsLocalCalendar(args.text)
          ? orientationBaseContext.localCalendar ?? null
          : null,
      }),
      referencedExchangeContext(referencedExchanges, 8_000, false),
      assembledInputContext,
      reorientationContext,
      args.supplementalInstructions,
    );
    const withCoreReadCapabilities = (value) => ({
      ...value,
      capabilities: [...new Set([
        ...value.capabilities,
        ...routing.capabilities.filter((capability) => (
          capability === "database"
          && (
            directlyRoutedCapabilities.includes("database")
            || !directlyRoutedCapabilities.includes("relationships")
          )
        )),
      ])],
    });
    const acceptedCore = (value) => {
      const accepted = connectCoreIntent(withCoreReadCapabilities(value));
      const continuityProblem = intentContinuityProblem(accepted);
      if (continuityProblem) {
        throw new Error(`Common-sense intent continuity is invalid: ${continuityProblem}`);
      }
      const problem = orientationReferenceSetProblem(accepted, {
        requestId: args.requestId,
        availableSets: availableReferenceSets,
        availableObjectReferences: orientationObjectReferences,
      });
      if (problem) throw new Error(`Common-sense reference selection is invalid: ${problem}`);
      return accepted;
    };
    let orientation = await runStructuredStep({
      requestId: args.requestId,
      channel,
      step: "orientation",
      label: "Understand request",
      stepIndex: 1,
      model: args.model || this.config.model,
      effort: this.config.orientationReasoningEffort ?? "medium",
      input: args.text,
      developerInstructions: orientationDeveloperInstructions,
      requestAttachmentInput: orientationBaseContext.orientationAttachmentInput
        ?? orientationBaseContext.requestAttachmentInput
        ?? null,
      outputSchema: schema,
      acceptValue: acceptedCore,
      runTimeoutMs: remainingTimeoutMs(),
    });
    let orientationSelectedCapabilities = [...orientation.structuredValue.capabilities];
    let core = orientation.value;
    let temporalFindings = temporalConsistencyFindings(core, {
      requestText: args.text,
      requestEventSeq,
    });
    this.ledger.append({
      type: "orientation.validation",
      phase: temporalFindings.length ? "error" : "end",
      status: temporalFindings.length ? "error" : "complete",
      actorType: "service",
      actorName: "Common-sense core validator",
      channel,
      turnId: args.requestId,
      name: temporalFindings.length ? "Orientation validation failed" : "Orientation validation passed",
      content: temporalFindings.length
        ? temporalFindings.map(({ message }) => message).join("; ")
        : "Common-sense core validation passed",
      payload: { findings: temporalFindings, temporalResolutions: core.temporalResolutions },
      ...(temporalFindings.length ? { error: temporalFindings.map(({ message }) => message).join("; ") } : {}),
    });
    if (temporalFindings.length) {
      orientation = await runStructuredStep({
        requestId: args.requestId,
        channel,
        step: "orientation_correction",
        label: "Correct date interpretation",
        stepIndex: 1,
        model: args.model || this.config.model,
        effort: this.config.orientationReasoningEffort ?? "medium",
        input: args.text,
        developerInstructions: joinedInstructions(
          orientationDeveloperInstructions,
          temporalRepairContext(orientation.structuredValue, temporalFindings),
        ),
        requestAttachmentInput: orientationBaseContext.orientationAttachmentInput
          ?? orientationBaseContext.requestAttachmentInput
          ?? null,
        outputSchema: schema,
        acceptValue: acceptedCore,
        runTimeoutMs: remainingTimeoutMs(),
      });
      orientationSelectedCapabilities = [...orientation.structuredValue.capabilities];
      core = orientation.value;
      temporalFindings = temporalConsistencyFindings(core, {
        requestText: args.text,
        requestEventSeq,
      });
      if (temporalFindings.length) {
        throw new Error(`Date interpretation remained inconsistent after correction: ${temporalFindings.map(({ message }) => message).join("; ")}`);
      }
    }

    const applicationReadCapabilities = core.capabilities.filter((capability) => (
      !orientationSelectedCapabilities.includes(capability)
    ));
    if (applicationReadCapabilities.length) {
      this.ledger.append({
        type: "capability.selection", status: "complete", actorType: "system",
        actorName: "Capability selector", channel, turnId: args.requestId,
        name: "Required read-only core capabilities added",
        content: applicationReadCapabilities.join(", "),
        payload: {
          selectedByOrientation: orientationSelectedCapabilities,
          addedReadOnlyCoreCapabilities: applicationReadCapabilities,
          acceptedCapabilities: core.capabilities,
        },
      });
    }

    const contextRequests = [...new Set([
      ...core.contextRequests,
      ...(selectedObjectCandidates.length ? ["search.native_object_candidates"] : []),
    ])];
    const contextOperationId = `${this.modelTransport.id}:${args.requestId}:context_preparation${cycle}`;
    this.ledger.append({
      type: "agent.step", phase: "start", status: "processing", actorType: "service",
      actorName: "Structured turn workflow", channel, turnId: args.requestId,
      operationId: contextOperationId, name: "Prepare execution context",
      content: "Started preparing bounded execution context",
      payload: {
        workflowStep: "context_preparation", workflowStepLabel: "Prepare execution context",
        stepIndex: 2, reasoningEffort: null, requests: contextRequests,
      },
    });
    let preparedCapabilityContext;
    let preparedObjectReferences;
    try {
      preparedCapabilityContext = await this.registry.prepareContext(contextRequests, {
        requestId: args.requestId,
        requestEventId: args.requestEventId,
        requestText: args.text,
        selectedObjectCandidates,
        channel,
      });
      const contextEventId = this.ledger.append({
        type: "context.prepared", status: "complete", actorType: "service",
        actorName: "Capability context", channel, turnId: args.requestId,
        operationId: contextOperationId, name: "Execution context prepared",
        content: preparedCapabilityContext.length
          ? preparedCapabilityContext.map(({ title, view }) => `${title} (${view})`).join(", ")
          : "No capability context requested",
        payload: { requests: contextRequests, sections: preparedCapabilityContext },
      });
      const contextEventSeq = typeof this.ledger.eventSequence === "function"
        ? this.ledger.eventSequence(contextEventId)
        : null;
      preparedObjectReferences = mergeObjectReferenceGroups(preparedCapabilityContext.flatMap(
        (section) => objectReferenceGroupsFromToolResult({
          toolDefinition: {
            name: `context:${section.view}`,
            source: "local",
            capabilityId: section.capability,
          },
          result: section.data ?? section,
          sourceEventSeq: contextEventSeq,
        }),
      ));
      const unresolvedSelections = unresolvedSelectedObjectCandidates(
        selectedObjectCandidates,
        preparedObjectReferences,
      );
      if (unresolvedSelections.length) {
        const missing = unresolvedSelections.flatMap((selection) => {
          const identity = modelObjectIdentity(selection);
          return identity ? [{ object_type: selection.type, source: selection.source, ...identity }] : [];
        });
        throw new Error(`Every selected object must be verified before execution. Missing or unavailable selections: ${JSON.stringify(missing)}`);
      }
      if (preparedObjectReferences.length) {
        this.ledger.append({
          type: "object.references.observed", status: "complete", actorType: "service",
          actorName: "Object reference binder", channel, turnId: args.requestId,
          operationId: contextOperationId, name: "Verified context object references observed",
          content: `${preparedObjectReferences.reduce((count, group) => count + group.objects.length, 0)} verified object references from prepared context`,
          payload: { sourceContextEventSeq: contextEventSeq, objectReferences: preparedObjectReferences },
        });
      }
      this.ledger.append({
        type: "agent.step", phase: "end", status: "complete", actorType: "service",
        actorName: "Structured turn workflow", channel, turnId: args.requestId,
        operationId: contextOperationId, name: "Prepare execution context",
        content: preparedCapabilityContext.length
          ? `Prepared ${preparedCapabilityContext.length} bounded context view(s)`
          : "No execution context was needed",
        payload: {
          workflowStep: "context_preparation", workflowStepLabel: "Prepare execution context",
          stepIndex: 2, reasoningEffort: null, requests: contextRequests,
          preparedCount: preparedCapabilityContext.length,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ledger.append({
        type: "agent.step", phase: "error", status: "error", actorType: "service",
        actorName: "Structured turn workflow", channel, turnId: args.requestId,
        operationId: contextOperationId, name: "Prepare execution context",
        content: message, error: message,
        payload: {
          workflowStep: "context_preparation", workflowStepLabel: "Prepare execution context",
          stepIndex: 2, reasoningEffort: null, requests: contextRequests,
        },
      });
      throw error;
    }

    const hydratedObjectReferenceCatalog = mergeObjectReferenceGroups([
      ...availableObjectReferences,
      ...preparedObjectReferences,
    ]);
    const acceptedReferenceSets = selectedReferenceSets(core, {
      requestId: args.requestId,
      requestEventSeq,
      availableSets: availableReferenceSets,
      availableObjectReferences: hydratedObjectReferenceCatalog,
    });
    const selectedRefs = [...new Set([
      ...coreTargetRefs(core, acceptedReferenceSets),
      ...selectedObjectCandidates.map(({ ref }) => ref).filter(Boolean),
    ])];
    const selectedObjectReferences = mergeObjectReferenceGroups(objectReferenceGroupsForRefs(
      hydratedObjectReferenceCatalog,
      selectedRefs,
    ));
    const completeObjectReferences = mergeObjectReferenceGroups(objectReferenceGroupsForRefs(
      hydratedObjectReferenceCatalog,
      selectedObjectCandidates.map(({ ref }) => ref).filter(Boolean),
    ));
    const executionObjectReferences = mergeObjectReferenceGroups([
      ...selectedObjectReferences,
      ...preparedObjectReferences,
      ...inputObjectReferences,
    ]);
    const confirmedActionReferences = relevantActionReferences
      .filter(({ referenceId }) => core.confirmedActionReferenceIds.includes(referenceId))
      .map((reference) => ({ ...reference, state: "confirmed" }));
    const directlyConfirmedAction = directPreparedActionReference({
      requestText: args.text, core, confirmedActionReferences,
    });
    if (directlyConfirmedAction
      && availableTools.some(({ name }) => name === directlyConfirmedAction.targetTool)) {
      const removedOutcomeCount = core.actions.reduce(
        (count, action) => count + (action.outcomes?.length ?? 0), 0,
      );
      if (removedOutcomeCount > 0) {
        core = {
          ...core,
          actions: core.actions.map((action) => ({ ...action, outcomes: [] })),
        };
        this.ledger.append({
          type: "orientation.normalized", status: "complete", actorType: "system",
          actorName: "Common-sense core validator", channel, turnId: args.requestId,
          name: "Confirmed prepared-change effect normalized",
          content: "Kept the exact confirmed action and removed a redundant effect outcome",
          payload: {
            referenceId: directlyConfirmedAction.referenceId,
            targetTool: directlyConfirmedAction.targetTool,
            removedOutcomeCount,
          },
        });
      }
    }
    const confirmedReferenceIds = new Set(
      confirmedActionReferences.map(({ referenceId }) => referenceId),
    );
    const confirmedTargetTools = new Set(
      confirmedActionReferences.map(({ targetTool }) => targetTool),
    );
    const pendingTargetTools = new Set(relevantActionReferences
      .filter(({ referenceId }) => !confirmedReferenceIds.has(referenceId))
      .filter(({ targetTool }) => !confirmedTargetTools.has(targetTool))
      .map(({ targetTool }) => targetTool));

    this.ledger.append({
      type: "orientation.core", status: "complete", actorType: "service",
      actorName: "Common-sense orienter", channel, turnId: args.requestId,
      name: "Accepted common-sense core", content: core.conversationSummary,
      payload: {
        core,
        objectReferences: selectedObjectReferences,
        referenceSets: acceptedReferenceSets,
        sourceRequestId: args.requestId,
      },
      subjectType: "orientation_core", subjectId: args.requestId,
    });
    const sourceEventSeqsForState = Number.isSafeInteger(requestEventSeq) ? [requestEventSeq] : [];
    const conversationState = {
      activeObjective: core.objective,
      openCommitments: core.mode === "act"
        ? core.actions.map(({ instruction }) => ({ text: instruction, sourceEventSeqs: sourceEventSeqsForState }))
        : [],
      durableConstraints: core.constraints.map((constraint) => ({
        text: constraint,
        sourceEventSeqs: sourceEventSeqsForState,
      })),
      unresolvedQuestions: core.questions,
      relevantRequestIds: [args.requestId],
    };
    this.ledger.append({
      type: "conversation.state", status: "complete", actorType: "service",
      actorName: "Common-sense orienter", channel, turnId: args.requestId,
      name: "Brief conversation state", content: core.conversationSummary,
      payload: {
        state: conversationState,
        sourceOrientationCore: core,
        sourceRequestId: args.requestId,
      },
      subjectType: "conversation_state", subjectId: "main",
    });

    let intentState = createIntentState({ requestId: args.requestId, core });
    const persistIntentState = (stage) => this.ledger.append({
      type: "intent.state", status: "complete", actorType: "service",
      actorName: "Intent state reconciler", channel, turnId: args.requestId,
      name: `Intent state: ${stage}`,
      content: `${intentState.remaining.status}; ${intentState.remaining.items.length} remaining item(s)`,
      payload: { stage, state: intentState, sourceRequestId: args.requestId },
      subjectType: "intent_state", subjectId: args.requestId,
    });
    persistIntentState("orientation");

    const explicitHatCapabilities = routing.explicitHats
      .filter(({ available }) => available)
      .map(({ capability }) => capability);
    const selectedObjectCapabilities = selectedObjectCandidates
      .map(selectedObjectCapability)
      .filter(Boolean);
    const selectedReferenceCapabilities = flatObjectReferences(selectedObjectReferences)
      .map(selectedObjectCapability)
      .filter(Boolean);
    const confirmedToolCapabilities = confirmedActionReferences
      .map(({ targetTool }) => availableTools.find(({ name }) => name === targetTool))
      .filter(Boolean)
      .map(capabilityForTool);
    const primaryExecutionCapabilities = [...new Set([
      ...core.capabilities,
      ...directlyRoutedCapabilities,
      ...explicitHatCapabilities,
      ...selectedObjectCapabilities,
      ...selectedReferenceCapabilities,
      ...confirmedToolCapabilities,
    ])];
    const receiptReader = recentToolReceipts.length
      ? availableTools.find(({ name }) => name === "tool_receipt_read")
      : null;
    const supportTools = [receiptReader].filter(Boolean);
    const executionCapabilities = [...new Set([
      ...primaryExecutionCapabilities,
      ...supportTools.map(capabilityForTool),
    ])];
    const acceptedToolCompilation = executionCapabilities.length
      ? await this.requestCompiler.compile({
          tools: availableTools,
          text: args.text,
          attachment: args.attachment,
          recentConversation,
          previousCapabilities: [],
          capabilityOverride: executionCapabilities,
          allowCapabilityExpansion: false,
        })
      : { tools: [], dependentTools: [], instructions: "" };
    const infrastructureToolNames = new Set([
      "request_capabilities", "request_tools", "reference_set_record",
    ]);
    const candidateTools = acceptedToolCompilation.tools.filter(({ name }) => (
      !infrastructureToolNames.has(name) && !pendingTargetTools.has(name)
    ));
    const compactCandidateCatalog = requestCapabilityCatalog(candidateTools).map((entry) => ({
      capability: entry.capability,
      title: entry.title,
      summary: entry.summary,
      tools: entry.tools,
    }));
    const selectableToolNames = compactCandidateCatalog.flatMap(({ tools = [] }) => (
      tools.filter(({ descriptionStatus }) => descriptionStatus == null).map(({ name }) => name)
    ));
    const compatibilityToolNames = compactCandidateCatalog.flatMap(({ tools = [] }) => (
      tools.filter(({ descriptionStatus }) => descriptionStatus != null).map(({ name }) => name)
    ));
    const requiredToolNames = [...new Set([
      ...(acceptedToolCompilation.dependentTools ?? []),
      ...supportTools.map(({ name }) => name),
      ...confirmedActionReferences.map(({ targetTool }) => targetTool),
    ])].filter((name) => candidateTools.some((tool) => tool.name === name));
    let toolSelectionBrief = {
      version: 1,
      summary: candidateTools.length
        ? "Use the exact tools whose provider metadata is available for this accepted request."
        : "No application tool is needed for this request.",
      selectedTools: [],
    };
    const bypassToolSelection = Boolean(
      directlyConfirmedAction
      && requiredToolNames.includes(directlyConfirmedAction.targetTool),
    );
    if (bypassToolSelection) {
      toolSelectionBrief = {
        version: 1,
        summary: "Execute the exact provider-prepared change already confirmed by the user.",
        selectedTools: [directlyConfirmedAction.targetTool],
      };
      this.ledger.append({
        type: "tool.selection.determined", status: "complete", actorType: "system",
        actorName: "Tool selector", channel, turnId: args.requestId,
        name: "Confirmed prepared-change tool selected",
        content: directlyConfirmedAction.targetTool,
        payload: {
          referenceId: directlyConfirmedAction.referenceId,
          targetTool: directlyConfirmedAction.targetTool,
          reason: "The provider-prepared change already fixes the exact tool and arguments.",
        },
      });
    } else if (selectableToolNames.length) {
      const selection = await runStructuredStep({
        requestId: args.requestId,
        channel,
        step: "tool_selection",
        label: "Select tools",
        stepIndex: 3,
        model: args.model || this.config.model,
        effort: this.config.toolSelectionReasoningEffort ?? "medium",
        input: args.text,
        developerInstructions: joinedInstructions(assembledInputContext, reorientationContext, toolSelectionContext({
          requestText: args.text,
          core,
          capabilityCatalog: compactCandidateCatalog.map((entry) => ({
            ...entry,
            tools: entry.tools.filter(({ descriptionStatus }) => descriptionStatus == null),
          })).filter(({ tools }) => tools.length),
          objectReferences: executionObjectReferences,
          referenceSets: acceptedReferenceSets,
          confirmedActionReferences,
          preparedCapabilityContext,
          recentToolReceipts,
          capabilityGuidance: acceptedToolCompilation.instructions,
          intentState,
        })),
        outputSchema: toolSelectionSchema({ toolNames: selectableToolNames }),
        runTimeoutMs: remainingTimeoutMs(),
      });
      toolSelectionBrief = selection.value;
    }
    const selectedToolNameSet = new Set([
      ...toolSelectionBrief.selectedTools,
      ...compatibilityToolNames,
      ...requiredToolNames,
    ]);
    const executionToolNames = candidateTools
      .map(({ name }) => name)
      .filter((name) => selectedToolNameSet.has(name));
    const executionSupplementalInstructions = (state) => joinedInstructions(
      args.supplementalInstructions,
      assembledInputContext,
      commonSenseExecutionInstructions(
        core,
        executionObjectReferences,
        confirmedActionReferences,
        acceptedReferenceSets,
        selectedObjectCandidates,
        state,
      ),
      [
        "# Tool-selection brief",
        "This is a schema-free operational starting point, not an argument plan. Refine it from the exact callable contracts and actual results; request another exact tool from the accepted capability families if the current set cannot finish the accepted intent.",
        JSON.stringify({
          summary: toolSelectionBrief.summary,
          selectedTools: executionToolNames,
        }, null, 2),
      ].join("\n"),
      priorReceiptInstructions(recentToolReceipts),
    );
    const executorArgs = {
      ...args,
      capabilityOverride: executionCapabilities.length ? executionCapabilities : null,
      selectedToolNames: executionCapabilities.length ? executionToolNames : null,
      runLimits: {
        maxToolCalls: configuredMaxToolCalls,
        timeoutMs: remainingTimeoutMs(),
      },
      supplementalInstructions: executionSupplementalInstructions(intentState),
      activeActionReferences: relevantActionReferences,
      confirmedActionReferences,
      preparedCapabilityContext,
      temporalResolutions: core.temporalResolutions,
      objectReferences: selectedObjectReferences,
      completeObjectReferences,
      exactSubjectGroups: core.actions.every(({ unresolvedTargets }) => !unresolvedTargets?.length)
        ? selectedObjectReferences : [],
      initialObjectReferences: mergeObjectReferenceGroups([
        ...executionObjectReferences,
        ...reusableReferencedObjectReferences,
      ]),
      intentCore: core,
      cycle,
      allowReturnToOrientation: !continuation && !directlyConfirmedAction,
      assembledAttachments: continuation?.attachments ?? assembledInputs.flatMap(({ attachments }) => attachments),
    };

    if (typeof args.awaitTurnBriefApproval === "function") {
      const capabilityById = new Map(catalog.map((entry) => [entry.capability, entry]));
      const toolByName = new Map(catalog.flatMap(({ tools = [] }) => (
        tools.map((tool) => [tool.name, tool])
      )));
      const contextViewById = new Map(catalog.flatMap(({ capability, contextViews = [] }) => (
        contextViews.map((view) => [view.id, { ...view, capability }])
      )));
      const approvalStartedAt = Date.now();
      try {
        await args.awaitTurnBriefApproval({
          objective: core.objective,
          summary: core.conversationSummary,
          capabilities: executionCapabilities.map((capability) => {
            const entry = capabilityById.get(capability);
            return {
              capability,
              title: entry?.title ?? capability,
              summary: entry?.summary ?? null,
            };
          }),
          tools: executionToolNames.map((name) => {
            const entry = toolByName.get(name);
            return {
              name,
              title: entry?.title ?? null,
              summary: entry?.summary ?? null,
            };
          }),
          contextViews: contextRequests.map((id) => {
            const entry = contextViewById.get(id);
            return {
              id,
              title: entry?.title ?? id,
              description: entry?.description ?? null,
              capability: entry?.capability ?? null,
            };
          }),
        });
      } finally {
        pausedDurationMs += Date.now() - approvalStartedAt;
      }
    }

    const execution = await this.#runExecutorStep(executorArgs, {
      step: "execution", label: "Execute request", stepIndex: 4,
      effort: args.effort || this.config.reasoningEffort,
      initialReceipts: priorExecutionReceipts,
    });
    const returnToOrientation = (result, spentToolCalls) => this.#runCommonSenseWorkflow({
      ...args,
      runLimits: {
        timeoutMs: remainingTimeoutMs(),
        maxToolCalls: configuredMaxToolCalls === null
          ? null
          : Math.max(0, configuredMaxToolCalls - spentToolCalls),
      },
    }, {
      assembledInputs, attachments: result.attachments, receipts: result.receipts, trigger: result.reorientation,
    });
    if (execution.reorientation) return returnToOrientation(execution, execution.toolCallCount);
    const receiptFindings = completionReceiptFindings({
      receipts: execution.receipts,
      confirmedActionReferences,
    });
    const missingMutation = missingMutationEvidence(core, execution.receipts, this.registry);
    if (missingMutation) receiptFindings.push(missingMutation);
    const intentFindings = intentOutcomeFindings({
      core,
      receipts: execution.receipts,
      registry: this.registry,
    });
    receiptFindings.push(...intentFindings.filter(({ auditOnly }) => !auditOnly));
    const confirmationFindings = pendingConfirmationFindings(
      execution.receipts,
      confirmedActionReferences,
    );
    const finishPendingConfirmation = (stage, { text, receipts }, findings) => {
      const reference = findings.length === 1 && core.actions.length === 1
        ? receipts.find((receipt) => receipt.ok
          && receipt.deferredActionReference?.referenceId === findings[0].referenceId)?.deferredActionReference
        : null;
      const response = reference?.confirmationInstruction ?? pendingConfirmationResponse(text);
      intentState = reconcileIntentState(intentState, {
        stage, outcome: "needs_information", remaining: findings.map(({ message }) => message),
      });
      persistIntentState("awaiting_confirmation");
      this.ledger.append({
        type: "confirmation.required", phase: "end", status: "complete", actorType: "service",
        actorName: "Confirmation gate", channel, turnId: args.requestId,
        name: "Waiting for user confirmation", content: response, payload: { findings },
      });
      return response;
    };
    const terminalFindings = terminalToolFailureFindings(execution.receipts);
    intentState = observeIntentState(intentState, {
      stage: "execution",
      receipts: execution.receipts,
      findings: [...receiptFindings, ...confirmationFindings, ...terminalFindings],
    });
    persistIntentState("execution");

    if (terminalFindings.length > 0) {
      const notice = terminalToolFailureNotice(terminalFindings);
      intentState = reconcileIntentState(intentState, {
        stage: "execution",
        outcome: "blocked",
        remaining: terminalFindings.map(({ message }) => message),
      });
      persistIntentState("execution_blocked");
      this.ledger.append({
        type: "tool.retry.blocked", phase: "error", status: "error", actorType: "service",
        actorName: "Tool contract guard", channel, turnId: args.requestId,
        name: "Repair retry blocked", content: notice,
        payload: { findings: terminalFindings },
        error: terminalFindings.map(({ toolFailure }) => toolFailure.code).join(", "),
      });
      return terminalFindings.some(({ toolFailure }) => toolFailure.step === "final_confirmation_handoff")
        ? notice
        : joinedInstructions(execution.text, notice);
    }
    if (confirmationFindings.length > 0) {
      return finishPendingConfirmation("execution", execution, confirmationFindings);
    }

    const executionFindings = [...receiptFindings];
    const auditOnlyIntentFindings = intentFindings.filter(({ auditOnly }) => auditOnly);
    const auditReasons = exceptionalAuditReasons({
      core,
      receipts: execution.receipts,
      registry: this.registry,
      findings: [
        ...executionFindings,
        ...auditOnlyIntentFindings,
      ],
      requestText: args.text,
    });
    if (auditReasons.length === 0) {
      const operationId = `${this.modelTransport.id}:${args.requestId}:audit${cycle}`;
      const auditPayload = {
        workflowStep: "audit", workflowStepLabel: "Audit completion", stepIndex: 5,
        reasoningEffort: null, skipped: true,
        reason: "Typed tool receipts were sufficient; no exceptional semantic audit was needed.",
      };
      this.ledger.append({
        type: "agent.step", phase: "start", status: "processing", actorType: "service",
        actorName: "Structured turn workflow", channel, turnId: args.requestId, operationId,
        name: "Audit completion", content: "Evaluating whether an exceptional audit is required", payload: auditPayload,
      });
      this.ledger.append({
        type: "agent.step", phase: "end", status: "complete", actorType: "service",
        actorName: "Structured turn workflow", channel, turnId: args.requestId, operationId,
        name: "Audit skipped", content: auditPayload.reason, payload: auditPayload,
      });
      intentState = reconcileIntentState(intentState, {
        stage: "audit_skipped",
        outcome: "complete",
      });
      persistIntentState("complete");
      return execution.text;
    }

    const audit = await runStructuredStep({
      requestId: args.requestId,
      channel,
      step: "audit",
      label: "Audit exceptional outcome",
      stepIndex: 5,
      model: args.model || this.config.model,
      effort: this.config.auditReasoningEffort ?? "low",
      input: `Audit completion of request ${args.requestId}.`,
      developerInstructions: auditContext({
        core,
        receipts: execution.receipts,
        executorResponse: execution.text,
        deterministicFindings: executionFindings,
        reasons: auditReasons,
        callableTools: execution.callableToolCatalog,
        selectedObjectCandidates,
        intentState,
      }),
      outputSchema: completionAuditSchema,
      acceptValue: (value) => missingMutation && value.outcome === "complete" ? {
        ...value, outcome: "repair_needed", summary: missingMutation.message,
        remaining: [missingMutation.message],
      } : value,
      runTimeoutMs: remainingTimeoutMs(),
    });
    intentState = reconcileIntentState(intentState, {
      stage: "audit",
      outcome: audit.value.outcome,
      remaining: audit.value.remaining,
      causes: audit.value.outcome === "complete" ? [] : auditReasons,
    });
    persistIntentState("audit");
    if (audit.value.outcome === "needs_information" || audit.value.outcome === "blocked") {
      return auditedUserResponse(audit.value, execution.text);
    }
    if (audit.value.outcome !== "repair_needed" && executionFindings.length === 0) {
      if (auditOnlyIntentFindings.length) {
        this.ledger.append({
          type: "completion.evidence.resolved", phase: "end", status: "complete",
          actorType: "service", actorName: "Completion audit", channel,
          turnId: args.requestId, name: "Outcome evidence resolved",
          content: audit.value.summary,
          payload: {
            findingCodes: auditOnlyIntentFindings.map(({ code }) => code),
            outcome: audit.value.outcome,
            summary: audit.value.summary,
          },
        });
      }
      return auditedUserResponse(audit.value, execution.text);
    }

    const remainingToolCalls = configuredMaxToolCalls === null
      ? null
      : Math.max(0, configuredMaxToolCalls - execution.toolCallCount);
    const repairArgs = {
      ...executorArgs,
      assembledAttachments: execution.attachments,
      selectedToolNames: execution.selectedToolNames,
      runLimits: {
        maxToolCalls: remainingToolCalls,
        timeoutMs: remainingTimeoutMs(),
      },
      supplementalInstructions: joinedInstructions(
        executionSupplementalInstructions(intentState),
        "# Exceptional audit requires correction",
        JSON.stringify(audit.value, null, 2),
        "# Deterministic receipt findings",
        JSON.stringify(executionFindings, null, 2),
        "Perform only the remaining work. Do not repeat successful actions. Return one coherent response to the original request without narrating internal audit or repair stages.",
      ),
    };
    const repair = await this.#runExecutorStep(repairArgs, {
      step: "repair", label: "Repair completion", stepIndex: 6,
      effort: this.config.repairReasoningEffort ?? args.effort ?? this.config.reasoningEffort,
      initialReceipts: execution.receipts,
    });
    if (repair.reorientation) {
      return returnToOrientation(repair, execution.toolCallCount + repair.toolCallCount);
    }
    const repairTerminalFindings = terminalToolFailureFindings(repair.receipts);
    if (repairTerminalFindings.length) {
      intentState = observeIntentState(intentState, {
        stage: "repair",
        receipts: repair.receipts,
        findings: repairTerminalFindings,
      });
      intentState = reconcileIntentState(intentState, {
        stage: "repair",
        outcome: "blocked",
        remaining: repairTerminalFindings.map(({ message }) => message),
      });
      persistIntentState("repair_blocked");
      return joinedInstructions(repair.text, terminalToolFailureNotice(repairTerminalFindings));
    }
    const finalFindings = completionReceiptFindings({
      receipts: repair.receipts,
      confirmedActionReferences,
    });
    const missingRepairMutation = missingMutationEvidence(core, repair.receipts, this.registry);
    if (missingRepairMutation) finalFindings.push(missingRepairMutation);
    const repairIntentFindings = intentOutcomeFindings({
      core,
      receipts: repair.receipts,
      registry: this.registry,
    });
    finalFindings.push(...repairIntentFindings.filter(({ auditOnly }) => !auditOnly));
    intentState = observeIntentState(intentState, {
      stage: "repair",
      receipts: repair.receipts,
      findings: finalFindings,
    });
    persistIntentState("repair");
    const repairConfirmations = pendingConfirmationFindings(repair.receipts, confirmedActionReferences);
    if (repairConfirmations.length > 0) return finishPendingConfirmation("repair", repair, repairConfirmations);
    if (finalFindings.length) {
      const response = incompleteReceiptResponse(finalFindings);
      intentState = reconcileIntentState(intentState, {
        stage: "repair",
        outcome: "repair_needed",
        remaining: finalFindings.map(({ message }) => message),
      });
      persistIntentState("repair_incomplete");
      this.ledger.append({
        type: "completion.guard", phase: "error", status: "error", actorType: "service",
        actorName: "Receipt contract", channel, turnId: args.requestId,
        name: "Completion claim blocked", content: response,
        payload: { findings: finalFindings },
        error: finalFindings.map(({ code }) => code).join(", "),
      });
      return response;
    }
    const repairAudit = await runStructuredStep({
      requestId: args.requestId,
      channel,
      step: "audit",
      label: "Audit repaired outcome",
      stepIndex: 7,
      model: args.model || this.config.model,
      effort: this.config.auditReasoningEffort ?? "low",
      input: `Verify the repaired completion of request ${args.requestId}.`,
      developerInstructions: auditContext({
        core,
        receipts: repair.receipts,
        executorResponse: repair.text,
        deterministicFindings: repairIntentFindings.filter(({ auditOnly }) => auditOnly),
        reasons: [
          {
            code: "post_repair_verification",
            message: "A prior exceptional audit required repair; independently verify the repaired receipts before accepting completion.",
          },
          ...repairIntentFindings
            .filter(({ auditOnly }) => auditOnly)
            .map(({ code, message }) => ({ code, message })),
        ],
        callableTools: repair.callableToolCatalog,
        selectedObjectCandidates,
        intentState,
      }),
      outputSchema: completionAuditSchema,
      runTimeoutMs: remainingTimeoutMs(),
    });
    intentState = reconcileIntentState(intentState, {
      stage: "repair_audit",
      outcome: repairAudit.value.outcome,
      remaining: repairAudit.value.remaining,
      causes: repairAudit.value.outcome === "complete"
        ? []
        : [{ code: "POST_REPAIR_AUDIT", message: repairAudit.value.summary }],
    });
    persistIntentState("repair_audit");
    return auditedUserResponse(repairAudit.value, repair.text);
  }

  async #recordShadowRequestSearch({ requestId, text }, channel) {
    const startedAt = Date.now();
    const startedAtUtc = new Date(startedAt).toISOString();
    const query = text.trim().slice(0, 400);
    let result;
    try {
      result = await this.shadowRequestSearch.search({ query, nowUtc: startedAtUtc });
    } catch {
      result = { unavailable: "The request search could not start." };
    }
    try {
      this.ledger.append({
        type: "search.shadow", actorType: "service", actorName: "Request search",
        status: result.unavailable ? "error" : result.skipped ? "skipped" : "complete",
        channel, turnId: requestId, name: "Shadow search",
        payload: { query, startedAtUtc, elapsedMs: Date.now() - startedAt, ...result },
      });
    } catch {
      console.error("[agent-slayer] Could not record shadow search in the request trace.");
    }
  }

  async run(args) {
    let rawResponse;
    if (
      this.config.turnWorkflowEnabled !== false
      && this.requestCompiler
      && !Array.isArray(args.capabilityOverride)
    ) {
      rawResponse = await this.#runCommonSenseWorkflow(args);
    } else {
      const execution = await this.#runExecutor(args);
      rawResponse = execution.text;
    }
    const presentedResponse = formatUserFacingDates(rawResponse);
    if (presentedResponse !== rawResponse) {
      this.ledger.append({
        type: "response.presentation", phase: "point", status: "complete",
        actorType: "service", actorName: "Presentation formatter",
        channel: args.channel ?? "web", turnId: args.requestId,
        name: "User-facing dates formatted",
        content: "Formatted explicit prose dates as Mon, 31 Aug 2026",
        payload: { dateStyle: "EEE, d MMM yyyy" },
      });
    }
    return canonicalizeAgentName(presentedResponse);
  }

  async #runExecutor({
    requestId, requestEventId, text, channel = "web", attachment = null, runLimits = null,
    model = null, effort = null, supplementalInstructions = "",
    capabilityOverride = null, workflowStep = null, workflowStepLabel = null, stepIndex = null,
    selectedToolNames: initiallySelectedToolNames = null,
    allowedToolNames: allowedToolNameList = null,
    isolatedConversation = false, conversationStartEventSeq = 0, initialReceipts = [],
    activeActionReferences = [], confirmedActionReferences = [],
    preparedCapabilityContext = null, temporalResolutions = [], objectReferences = [],
    completeObjectReferences = [], initialObjectReferences = [], exactSubjectGroups = [],
    intentCore = null, cycle = "", allowReturnToOrientation = false, assembledAttachments = [],
  }) {
    const registeredTools = this.registry.toolDefinitions();
    const allowedToolNames = Array.isArray(allowedToolNameList)
      ? new Set(allowedToolNameList)
      : null;
    const authorizedTools = allowedToolNames
      ? registeredTools.filter(({ name }) => allowedToolNames.has(name))
      : registeredTools;
    if (allowedToolNames && authorizedTools.length !== allowedToolNames.size) {
      const availableNames = new Set(authorizedTools.map(({ name }) => name));
      const unavailable = [...allowedToolNames].filter((name) => !availableNames.has(name));
      throw new Error(`Authorized request tool is unavailable: ${unavailable.join(", ")}`);
    }
    const availableTools = requestScopedTools(authorizedTools, text);
    const priorConversation = !isolatedConversation && typeof this.ledger.currentModelConversation === "function"
      ? this.ledger.currentModelConversation()
      : { conversationId: null, markerEventSeq: conversationStartEventSeq, capabilities: [] };
    const recentConversation = this.requestCompiler
      && priorConversation.conversationId
      && typeof this.ledger.recentConversation === "function"
      ? this.ledger.recentConversation({
          beforeRequestId: requestId,
          afterEventSeq: priorConversation.markerEventSeq,
          limit: 10,
        })
      : [];
    let compilation = this.requestCompiler
      ? await this.requestCompiler.compile({
          tools: availableTools,
          text,
          attachment,
          recentConversation,
          previousCapabilities: priorConversation.capabilities,
          capabilityOverride,
          selectedToolNames: initiallySelectedToolNames,
          allowCapabilityExpansion: true,
          allowToolExpansion: Array.isArray(initiallySelectedToolNames),
        })
      : {
          tools: availableTools,
          capabilities: ["all"],
          reasons: ["compiler:disabled"],
          fallbackAll: true,
          followsPriorTurn: false,
          availableToolCount: availableTools.length,
          instructions: "",
          explicitHats: [],
          instructionCapabilities: [],
          deferredCapabilities: [],
          capabilityCatalog: [],
        };
    const initialToolFingerprint = callableToolsFingerprint(compilation.tools);
    let conversation = !isolatedConversation && typeof this.ledger.activeModelConversation === "function"
      ? this.ledger.activeModelConversation(initialToolFingerprint)
      : {
          conversationId: null,
          markerEventSeq: conversationStartEventSeq,
          reason: isolatedConversation ? "turn_brief" : "new",
        };
    const priorContextUsage = priorConversation.conversationId
      && typeof this.ledger.latestModelContextUsage === "function"
      ? this.ledger.latestModelContextUsage({ afterEventSeq: priorConversation.markerEventSeq })
      : null;
    const contextRolloverPercent = this.config.contextRolloverPercent ?? 65;
    if (
      conversation.conversationId
      && priorContextUsage?.usedPercent != null
      && priorContextUsage.usedPercent >= contextRolloverPercent
    ) {
      conversation = { ...conversation, conversationId: null, reason: "context_rollover" };
    }
    const baseInstructions = await this.loadSystemPrompt();
    const maxToolCalls = runLimits === null ? this.config.maxToolCalls : runLimits.maxToolCalls;
    const configuredRunTimeoutMs = runLimits?.timeoutMs ?? null;
    const executorStartedAt = Date.now();
    const selectedModel = model || this.config.model;
    const selectedEffort = effort || this.config.reasoningEffort;
    let conversationId = conversation.conversationId;
    const executionStartedNewConversation = !conversationId;
    let totalToolCallCount = 0;
    // Orientation normally supplies the right capability families. Execution
    // may still discover one evidenced owning-domain dependency after a read;
    // permit exactly one bounded expansion instead of converting that ordinary
    // discovery into a terminal dead end.
    const maximumCapabilityExpansionRounds = 1;
    let capabilityExpansionRounds = 0;
    const maximumToolExpansionRounds = Array.isArray(initiallySelectedToolNames)
      ? Math.max(0, this.config.maxToolExpansionRounds ?? 2)
      : 0;
    let toolExpansionRounds = 0;
    const activeToolNames = new Set(initiallySelectedToolNames ?? []);
    let attempt = 0;
    let result;
    let reorientation = null;
    let reorientationToolReady = false;
    const sameRequestReceipts = [...initialReceipts];
    const observedAttachments = [...assembledAttachments];
    const successfulMutationAttempts = new Set(initialReceipts.flatMap((receipt) => {
      if (!receipt?.ok) return [];
      const definition = this.registry.get(receipt.tool);
      if (definition?.annotations?.readOnlyHint === true) return [];
      return [toolAttemptKey(receipt.tool, receipt.arguments)];
    }));
    let observedObjectReferences = mergeObjectReferenceGroups([
      ...initialObjectReferences,
      ...initialReceipts.flatMap((receipt) => receipt.objectReferences ?? []),
    ]);
    const generatedActionReferences = [];
    let conversationCheckpoint = null;
    const failedToolAttempts = new Set(initialReceipts.filter((receipt) => (
      !receipt.ok && receipt.preExecutionRejection !== true
    ))
      .map(receiptAttemptKey));
    while (true) {
      attempt += 1;
      const runTimeoutMs = configuredRunTimeoutMs === null
        ? null
        : attempt === 1
          ? configuredRunTimeoutMs
          : configuredRunTimeoutMs - (Date.now() - executorStartedAt);
      if (runTimeoutMs !== null && runTimeoutMs <= 0) {
        throw new Error(`Model execution timed out after ${configuredRunTimeoutMs}ms`);
      }
      // Callable schemas remain the exact owning provider contracts. Verified
      // bindings are identity evidence at the call boundary; they never rewrite
      // a provider schema into a historical ID allow-list.
      const tools = reorientationToolReady
        ? [...compilation.tools, returnToOrientationTool]
        : compilation.tools;
      const callableToolNames = new Set(tools.map(({ name }) => name));
      const callableToolDefinitions = new Map(tools.map((tool) => [tool.name, tool]));
      if (
        !conversationId
        && priorConversation.conversationId
        && conversationCheckpoint === null
        && typeof this.ledger.conversationCheckpoint === "function"
      ) {
        conversationCheckpoint = this.ledger.conversationCheckpoint({
          afterEventSeq: priorConversation.markerEventSeq,
          beforeRequestId: requestId,
          maximumCharacters: this.config.conversationCheckpointCharacters ?? 48 * 1024,
        });
        this.ledger.append({
          type: "conversation.checkpoint", status: "complete", actorType: "service",
          actorName: "Conversation manager", channel, turnId: requestId,
          name: "Bounded conversation checkpoint", content: conversationCheckpoint.text,
          payload: {
            reason: conversation.reason,
            priorConversationId: priorConversation.conversationId,
            ...Object.fromEntries(
              Object.entries(conversationCheckpoint).filter(([key]) => key !== "text"),
            ),
          },
          subjectType: "model_conversation", subjectId: priorConversation.conversationId,
        });
      }
      const context = await this.contextBuilder.build(requestId, text, {
        attachment,
        nativeConversation: conversationId
          ? true
          : attempt === 1 && conversation.reason === "new" && !conversationCheckpoint,
        continuingConversation: Boolean(conversationId),
        conversationStartEventSeq: conversation.markerEventSeq,
        capabilities: compilation.capabilities,
        ...(preparedCapabilityContext === null ? {} : { preparedCapabilityContext }),
        conversationCheckpoint: conversationId ? null : conversationCheckpoint,
        ...(workflowStep ? { includeRecentExchanges: false } : {}),
      });
      const continuingAfterExpansion = attempt > 1
        ? "Execution context has been refreshed. Continue and finish the original user request using the exact newly callable schemas and earlier receipts. Do not ask the user to repeat it, and do not repeat completed actions."
        : "";
      const developerInstructions = joinedInstructions(
        compilation.instructions,
        context.developerInstructions ?? context.text,
        supplementalInstructions,
        attempt > 1 || initialReceipts.length
          ? sameRequestReceiptInstructions(sameRequestReceipts)
          : "",
        continuingAfterExpansion,
      );
      const contextFilterOperationId = `${this.modelTransport.id}:${requestId}:${workflowStep ?? "model"}${cycle}:${attempt}:context-filter`;
      const filteredContext = this.resultFilter.filterContext(developerInstructions, {
        requestId,
        interactionId: contextFilterOperationId,
        source: `${workflowStep ?? "model"}.developer_context`,
        maximumCharacters: this.config.maxFilteredContextCharacters ?? 256 * 1024,
      });
      const modelDeveloperInstructions = filteredContext.text;
      this.ledger.append({
        type: "search.filter", status: "complete", actorType: "service",
        actorName: "Search result filter", channel, turnId: requestId,
        operationId: contextFilterOperationId, name: "LLM context filter",
        content: filteredContext.receipt.status, payload: filteredContext.receipt,
      });
      const remainingToolCalls = maxToolCalls === null
        ? null
        : Math.max(0, maxToolCalls - totalToolCallCount);
      const attemptInput = attempt === 1
        ? text
        : `Continue the original user request now that the requested capabilities are callable.\n\nOriginal user request:\n${text}`;
      const turnRequest = {
        model: selectedModel,
        effort: selectedEffort,
        conversationId,
        baseInstructions,
        developerInstructions: modelDeveloperInstructions,
        input: attemptInput,
        requestAttachmentInput: context.requestAttachmentInput ?? null,
        assembledAttachments: attempt === 1 || !conversationId ? observedAttachments : [],
        tools,
        maxToolCalls: remainingToolCalls,
        terminalFailureObserved: terminalToolFailureFindings(sameRequestReceipts).length > 0,
        runTimeoutMs,
      };
      const providerRequest = this.modelTransport.describeRequest(turnRequest);
      const providerCallableTools = providerRequest.callableTools
        ?? providerRequest.dynamicTools
        ?? providerRequest.tools
        ?? tools;

      this.ledger.append({
        type: "context.sent", status: "complete", actorType: "system", actorName: "Context builder",
        channel, turnId: requestId, name: "Compiled context sent", content: modelDeveloperInstructions,
        payload: {
          workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
          attempt,
          profileFacts: context.profileFacts,
          activeTrackers: context.activeTrackers ?? [],
          activeProfileFactCount: context.activeProfileFactCount,
          relevantProfileTypes: context.relevantProfileTypes,
          relevantProfileQuestions: context.relevantProfileQuestions,
          localCalendar: context.localCalendar ?? null,
          referencedExchanges: context.referencedExchanges ?? [],
          conversationCheckpoint: context.conversationCheckpoint ?? null,
          history: context.history,
          contextBudget: context.contextBudget,
          attachment: context.attachment,
          nativeConversation: context.nativeConversation,
          runLimits: { maxToolCalls, timeoutMs: runTimeoutMs },
          remainingToolCalls,
          conversationTransition: {
            reason: conversationId ? "continue" : conversation.reason,
            rolloverThresholdPercent: contextRolloverPercent,
            priorContextUsage,
            checkpointInjected: Boolean(context.conversationCheckpoint),
          },
          capabilitySelection: {
            explicitHats: compilation.explicitHats ?? [],
            capabilities: compilation.capabilities,
            deferredCapabilities: compilation.deferredCapabilities ?? [],
            capabilityCatalog: compilation.capabilityCatalog ?? [],
            instructionCapabilities: compilation.instructionCapabilities,
            dependentTools: compilation.dependentTools ?? [],
            reasons: compilation.reasons,
            fallbackAll: compilation.fallbackAll,
            followsPriorTurn: compilation.followsPriorTurn,
            availableToolCount: compilation.availableToolCount,
            callableToolCount: tools.length,
            baseInstructionCharacters: baseInstructions.length,
            capabilityInstructionCharacters: compilation.instructions.length,
            boundedContextCharacters: (context.developerInstructions ?? context.text ?? "").length,
            totalDeveloperInstructionCharacters: modelDeveloperInstructions.length,
          },
        },
      });
      const schemasSentThisCall = providerRequest.toolDelivery === "sent in every Responses API call";
      const toolDelivery = schemasSentThisCall || !conversationId ? "sent" : "retained";
      this.ledger.append({
        type: "tools.sent", status: "complete", actorType: "system", actorName: "Tool registry",
        channel, turnId: requestId,
        name: toolDelivery === "retained"
          ? `${tools.length} callable tools available on resumed conversation`
          : `${tools.length} callable tools sent with new conversation`,
        payload: {
          workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
          attempt,
          count: tools.length,
          availableCount: availableTools.length,
          schemaBytes: serializedBytes(providerCallableTools),
          delivery: toolDelivery,
          protocolDelivery: providerRequest.toolDelivery ?? null,
          capabilities: compilation.capabilities,
          explicitHats: compilation.explicitHats ?? [],
          deferredCapabilities: compilation.deferredCapabilities ?? [],
          deferredTools: compilation.deferredTools ?? [],
          capabilityCatalog: compilation.capabilityCatalog ?? [],
          dependentTools: compilation.dependentTools ?? [],
          selectionReasons: compilation.reasons,
          tools: providerCallableTools,
        },
      });
      const operationId = `${this.modelTransport.id}:${requestId}:${workflowStep ?? "model"}${cycle}:${attempt}`;
      this.ledger.append({
        type: "model.request", phase: "start", status: "processing", actorType: "service",
        actorName: `${this.modelTransport.displayName} transport`, channel, turnId: requestId, operationId,
        name: attempt === 1 ? "Model request" : "Model request after execution refresh",
        payload: {
          ...providerRequest,
          workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
        },
      });

      const requestedCapabilities = new Set();
      const requestedTools = new Set();
      let expansionRequested = false;
      try {
        result = await this.modelTransport.runTurn({
          ...turnRequest,
          onEvent: (event) => {
            if (event.type === "model_input.attachment") {
              this.ledger.append({
                type: "model.input.attachment", status: "complete", actorType: "service",
                actorName: `${this.modelTransport.displayName} transport`, channel,
                turnId: requestId, operationId,
                name: `Attached ${event.attachment?.filename ?? "provider document"} to model input`,
                content: event.delivery,
                payload: {
                  workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
                  attempt, modelCallIndex: event.modelCallIndex,
                  delivery: event.delivery,
                  attachment: event.attachment,
                },
              });
              return;
            }
            if (event.type === "tools.refreshed") {
              this.ledger.append({
                type: "tools.sent", status: "complete", actorType: "system",
                actorName: "Structured turn workflow", channel, turnId: requestId,
                operationId, name: `${event.toolSchemaCount} callable tools refreshed in the same model exchange`,
                content: event.reason === "reorientation_available"
                  ? "Returning to understand the request is available after the first successful tool result."
                  : "Coalesced newly verified object bindings after all sibling tool calls",
                payload: {
                  workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
                  attempt, reason: event.reason, count: event.toolSchemaCount,
                  delivery: "same_exchange_refresh",
                  tools: event.providerTools ?? event.tools ?? [],
                },
              });
              return;
            }
            if (event.type === "hosted_tool.call") {
              totalToolCallCount += 1;
              this.ledger.append({
                type: "tool.call", phase: "start", status: "processing", actorType: "model",
                actorName: selectedModel, channel, turnId: requestId, operationId: event.callId,
                name: event.name,
                payload: {
                  callId: event.callId, name: event.name, arguments: event.arguments,
                  provider: "openai-responses", hosted: true,
                },
              });
              return;
            }
            if (event.type === "hosted_tool.result") {
              const complete = event.status === "completed";
              const resultEventId = this.ledger.append({
                type: "tool.result", phase: complete ? "end" : "error",
                status: complete ? "complete" : "error", actorType: "tool",
                actorName: "OpenAI web search", channel, turnId: requestId,
                operationId: event.callId, name: event.name,
                payload: {
                  callId: event.callId, name: event.name, result: event.result,
                  provider: "openai-responses", hosted: true,
                },
                ...(complete ? {} : { error: `Hosted web search ended with status ${event.status ?? "unknown"}` }),
              });
              sameRequestReceipts.push({
                tool: event.name,
                arguments: event.result?.action ? { action: event.result.action } : {},
                ok: complete,
                result: event.result,
                receiptEventSeq: this.ledger.eventSequence?.(resultEventId) ?? null,
                ...(complete ? {} : { error: `Hosted web search ended with status ${event.status ?? "unknown"}` }),
              });
              return;
            }
            if (event.type !== "request.started") return;
            if (reorientationToolReady) callableToolNames.add(returnToOrientationTool.name);
            this.ledger.append({
              type: "model.call", phase: "start", status: "processing", actorType: "service",
              actorName: selectedModel, channel, turnId: requestId, operationId, name: "LLM call",
              payload: { ...event, workflowStep, workflowStepLabel, stepIndex },
            });
          },
          onToolCallBatch: async ({ calls }) => {
            if (!intentCore) return [];
            const normalizedCalls = calls.flatMap((call) => {
              try {
                return [{
                  callId: call.callId,
                  tool: call.tool,
                  arguments: argumentsObject(call.arguments),
                }];
              } catch {
                return [];
              }
            });
            const problems = intentPreflightProblems({
              core: intentCore,
              calls: normalizedCalls,
              toolDefinitions: callableToolDefinitions,
              receipts: sameRequestReceipts,
            });
            if (problems.length) {
              this.ledger.append({
                type: "intent.preflight.rejected", phase: "error", status: "error",
                actorType: "service", actorName: "Intent continuity guard",
                channel, turnId: requestId, operationId,
                name: "Tool-call batch conflicts with accepted outcome",
                content: problems[0].message,
                payload: { problems },
                error: problems.map(({ code }) => code).join(", "),
              });
            }
            return problems;
          },
          onToolCall: async (call) => {
            totalToolCallCount += 1;
            const callId = call.callId;
            const name = call.tool;
            let args;
            try {
              args = argumentsObject(call.arguments);
            } catch (error) {
              const message = `Invalid JSON tool arguments: ${error.message}`;
              this.ledger.append({
                type: "tool.call", phase: "error", status: "error", actorType: "model",
                actorName: selectedModel, channel, turnId: requestId, operationId: callId,
                name, payload: { callId, name, rawArguments: call.arguments }, error: message,
              });
              return { ok: false, error: message };
            }
            this.ledger.append({
              type: "tool.call", phase: "start", status: "processing", actorType: "model",
              actorName: selectedModel, channel, turnId: requestId, operationId: callId,
              name, payload: { callId, name, arguments: args },
            });
            if (maxToolCalls !== null && totalToolCallCount > maxToolCalls) {
              const message = `Tool-call budget exhausted after ${maxToolCalls} calls. Return a final answer now without calling another tool; state clearly which requested actions remain incomplete.`;
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name }, error: message,
              });
              return { ok: false, error: message };
            }
            if (!callableToolNames.has(name)) {
              const message = `${name} is not callable for this request`;
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name }, error: message,
              });
              return { ok: false, error: message };
            }
            if (name === returnToOrientationTool.name) {
              const problem = schemaProblem(args, returnToOrientationTool.inputSchema, "arguments");
              const receipt = sameRequestReceipts.find(({ ok, receiptEventSeq }) => (
                ok && receiptEventSeq === args.receipt_event_seq
              ));
              const error = problem ?? (!receipt || !args.reason.trim()
                ? "Cite a successful receipt from this request and describe what materially changed."
                : terminalToolFailureFindings(sameRequestReceipts).length
                  || pendingConfirmationFindings(sameRequestReceipts, confirmedActionReferences).length
                  ? "Resolve the pending confirmation or report the terminal failure."
                  : null);
              if (!error) reorientation = args;
              this.ledger.append({
                type: "tool.result", phase: error ? "error" : "end", status: error ? "error" : "complete",
                actorType: "tool", actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, ...(error ? {} : { result: { receiptEventSeq: args.receipt_event_seq } }) },
                ...(error ? { error } : {}),
              });
              if (error) return { ok: false, error };
              this.ledger.append({
                type: "orientation.return", phase: "point", status: "complete",
                actorType: "service", actorName: "Structured turn workflow", channel, turnId: requestId,
                name: "Return to understand request", content: args.reason,
                payload: { receiptEventSeq: args.receipt_event_seq },
              });
              return { ok: true, controlTransfer: { type: "return_to_orientation" } };
            }
            // Expansion adds schemas on the next exchange. Tools whose schemas
            // were already sent remain callable for this response's other calls.
            const registeredTool = this.registry.get(name);
            const readOnly = registeredTool?.annotations?.readOnlyHint === true;
            const usesReadResultFilter = readOnly && registeredTool?.selfBoundedReadResult !== true;
            const { toolArguments, filterRequest } = splitReadResultFilter(args, usesReadResultFilter);
            const attemptKey = toolAttemptKey(name, args);
            if (call.preflightError) {
              const message = call.preflightError.message;
              const receipt = {
                tool: name,
                arguments: toolArguments,
                ...(filterRequest ? { resultFilter: filterRequest } : {}),
                ok: false,
                error: message,
                preExecutionRejection: true,
                intentOutcomeRefs: call.preflightError.outcomeRefs ?? [],
              };
              sameRequestReceipts.push(receipt);
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: {
                  callId, name, preExecutionRejection: true,
                  intentOutcomeRefs: receipt.intentOutcomeRefs,
                },
                error: message,
              });
              return { ok: false, error: message, preExecutionRejection: true };
            }
            if (failedToolAttempts.has(attemptKey)) {
              const message = `An identical ${name} call with the same arguments already failed during this request. Do not repeat it; make a material correction or report the blocker.`;
              sameRequestReceipts.push({
                tool: name, arguments: toolArguments,
                ...(filterRequest ? { resultFilter: filterRequest } : {}),
                ok: false, error: message,
              });
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, duplicateFailure: true }, error: message,
              });
              return { ok: false, error: message, stopToolLoop: true };
            }
            if (usesReadResultFilter) {
              const problem = schemaProblem(filterRequest, readResultFilterSchema, "result_filter");
              if (problem) {
                const message = `Read tool ${name} requires a valid result_filter: ${problem}`;
                failedToolAttempts.add(toolAttemptKey(name, args));
                sameRequestReceipts.push({
                  tool: name, arguments: toolArguments, resultFilter: filterRequest,
                  ok: false, error: message,
                });
                this.ledger.append({
                  type: "search.filter", phase: "error", status: "error", actorType: "service",
                  actorName: "Search result filter", channel, turnId: requestId,
                  operationId: callId, name: `${name} result filter rejected`,
                  payload: {
                    protocol: "agent-slayer.search-data", version: 1,
                    requestId, interactionId: callId, source: { tool: name },
                    status: "error", filter: filterRequest ?? null,
                  },
                  error: message,
                });
                this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name }, error: message,
                });
                return { ok: false, error: message };
              }
            }
            {
              const referenceProblem = deferredActionArgumentProblem(
                name,
                toolArguments,
                confirmedActionReferences,
                [
                  ...activeActionReferences,
                  ...sameRequestReceipts.flatMap((receipt) => (
                    receipt?.deferredActionReference ? [receipt.deferredActionReference] : []
                  )),
                  ...generatedActionReferences,
                ],
                registeredTool?.requiresPreparedApproval === true
                  || registeredTool?.metadata?.[preparedApprovalMetadataKey] === true,
              );
              if (referenceProblem) {
                failedToolAttempts.add(attemptKey);
                sameRequestReceipts.push({ tool: name, arguments: toolArguments, ok: false, error: referenceProblem });
                this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name }, error: referenceProblem,
                });
                return { ok: false, error: referenceProblem };
              }
            }
            if (name === "request_tools") {
              if (toolExpansionRounds >= maximumToolExpansionRounds || expansionRequested) {
                const message = maximumToolExpansionRounds === 0
                  ? "Tool expansion is not available for this execution"
                  : "The bounded tool-expansion rounds are exhausted or one expansion is already pending; finish with the callable tools or report the evidenced blocker";
                this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name }, error: message,
                });
                return { ok: false, error: message };
              }
              const allowed = new Set((compilation.deferredTools ?? []).map(({ name: toolName }) => toolName));
              const requested = Array.isArray(args.tools)
                ? [...new Set(args.tools.filter((toolName) => allowed.has(toolName)))]
                : [];
              if (requested.length === 0) {
                const message = "request_tools requires at least one tool from the visible deferred tool catalog";
                this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name }, error: message,
                });
                return { ok: false, error: message };
              }
              expansionRequested = true;
              for (const toolName of requested) requestedTools.add(toolName);
              const toolResult = {
                requested_tools: requested,
                continuation: "Agent Slayer will continue this same execution with the exact requested tool schemas and earlier receipts. Do not claim the user's task is complete yet.",
              };
              this.ledger.append({
                type: "tools.expansion.requested", status: "complete", actorType: "model",
                actorName: selectedModel, channel, turnId: requestId, operationId: callId,
                name: "Additional exact tools requested", content: requested.join(", "),
                payload: { callId, tools: requested, capabilities: compilation.capabilities },
              });
              this.ledger.append({
                type: "tool.result", phase: "end", status: "complete", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, result: toolResult },
              });
              return { ok: true, result: toolResult };
            }
            if (name === "request_capabilities") {
              if (capabilityExpansionRounds >= maximumCapabilityExpansionRounds || expansionRequested) {
                const message = maximumCapabilityExpansionRounds === 0
                  ? "Capability expansion is unavailable during structured execution; orientation already selected the accepted common-sense capability families and their declared dependent tools"
                  : "The single capability-expansion round is already used or pending; finish with the callable tools or report the evidenced blocker";
                this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name }, error: message,
                });
                return { ok: false, error: message };
              }
              const allowed = new Set(compilation.deferredCapabilities ?? []);
              const requested = Array.isArray(args.capabilities)
                ? [...new Set(args.capabilities.filter((capability) => allowed.has(capability)))]
                : [];
              if (requested.length === 0) {
                const message = "request_capabilities requires at least one capability from the visible deferred catalog";
                this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name }, error: message,
                });
                return { ok: false, error: message };
              }
              expansionRequested = true;
              for (const capability of requested) requestedCapabilities.add(capability);
              const toolResult = {
                requested_capabilities: requested,
                continuation: "Agent Slayer will continue this same user request with the exact requested tool schemas loaded. Do not claim the user's task is complete yet.",
              };
              this.ledger.append({
                type: "tools.expansion.requested", status: "complete", actorType: "model",
                actorName: selectedModel, channel, turnId: requestId, operationId: callId,
                name: "Additional tools requested", content: requested.join(", "),
                payload: { callId, capabilities: requested },
              });
              this.ledger.append({
                type: "tool.result", phase: "end", status: "complete", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, result: toolResult },
              });
              return { ok: true, result: toolResult };
            }
            if (!readOnly && successfulMutationAttempts.has(attemptKey)) {
              const message = `An identical successful ${name} mutation with the same arguments already has a receipt in this request. It will not be executed again; use the existing receipt and verify state with a read if needed.`;
              sameRequestReceipts.push({
                tool: name, arguments: toolArguments, ok: false, error: message,
              });
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, duplicateSuccessfulMutation: true }, error: message,
              });
              return { ok: false, error: message, stopToolLoop: true };
            }
            // A successful mutation can make an explicitly selected object no
            // longer model-visible (for example, contact_merge deactivates its
            // source contact). Reapply the owning domain's visibility rules at
            // every call boundary so a later batch mutation is complete with
            // respect to the current objects, not the stale pre-mutation set.
            const currentObjectReferences = this.objectReferenceFilter(objectReferences);
            const currentObservedObjectReferences = this.objectReferenceFilter(observedObjectReferences);
            const currentCompleteObjectReferences = this.objectReferenceFilter(completeObjectReferences);
            const objectBindingProblem = objectInputBindingProblem({
              toolDefinition: registeredTool ?? callableToolDefinitions.get(name),
              argumentsObject: toolArguments,
              selectedGroups: currentObjectReferences,
              observedGroups: currentObservedObjectReferences,
              completeGroups: currentCompleteObjectReferences,
              exactSubjectGroups,
            });
            if (objectBindingProblem) {
              sameRequestReceipts.push({
                tool: name,
                arguments: toolArguments,
                ok: false,
                error: objectBindingProblem,
                preExecutionRejection: true,
              });
              this.ledger.append({
                type: "object.binding.rejected", phase: "error", status: "error",
                actorType: "service", actorName: "Object binding guard", channel,
                turnId: requestId, operationId: callId, name: `${name} object binding rejected`,
                content: objectBindingProblem,
                payload: {
                  callId,
                  name,
                  arguments: toolArguments,
                  preExecutionRejection: true,
                },
                error: objectBindingProblem,
              });
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, preExecutionRejection: true }, error: objectBindingProblem,
              });
              return { ok: false, error: objectBindingProblem };
            }
            const blocked = sameRequestReceipts.find((receipt) => (receipt.tool === name || !readOnly)
              && normalizedToolFailure(receipt.toolFailure)?.terminalForCurrentRequest);
            if (blocked) {
              const error = `${name} is blocked after ${blocked.toolFailure.code}. Do not retry it; use a separate read for verification if needed and report the blocker.`;
              this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, toolFailure: blocked.toolFailure }, error,
              });
              return { ok: false, error, toolFailure: blocked.toolFailure };
            }
            try {
              const toolResult = await this.registry.execute(name, toolArguments, {
                requestId, requestEventId, callId, channel, attachment, temporalResolutions,
                verifiedObjectReferences: mergeObjectReferenceGroups([
                  ...objectReferences,
                  ...observedObjectReferences,
                ]),
              });
              const toolDefinition = this.registry.get(name);
              const providerResult = mcpResultDetails(toolResult);
              const inputAttachmentEvidence = compactModelInputAttachmentEvidence(toolResult);
              const resolveProviderTool = (targetName) => toolDefinition?.source === "local"
                ? this.registry.get(targetName)
                : this.registry.resolveUpstreamTool(toolDefinition?.source, targetName);
              const deferredActionReference = providerResult?.isError ? null : extractDeferredActionReference({
                tool: name,
                toolDefinition,
                result: toolResult,
                requestId,
                resolveProviderTool,
              });
              const actionContractProblem = providerResult?.isError ? null : deferredActionContractProblem({
                toolDefinition,
                result: toolResult,
                resolveProviderTool,
              });
              if (actionContractProblem) {
                const message = `${name} did not return a usable final confirmation step: ${actionContractProblem}`;
                const toolFailure = finalConfirmationHandoffFailure(name, toolDefinition);
                failedToolAttempts.add(attemptKey);
                const resultEventId = this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: {
                    callId, name, result: toolResult,
                    ...(providerResult ? { providerResult } : {}),
                    toolFailure,
                  },
                  error: message,
                });
                const receiptEventSeq = typeof this.ledger.eventSequence === "function"
                  ? this.ledger.eventSequence(resultEventId)
                  : null;
                const inline = inlineToolResult(toolResult, {
                  tool: name,
                  receiptEventSeq,
                  maximumCharacters: this.config.maxInlineToolResultCharacters ?? 32 * 1024,
                });
                sameRequestReceipts.push({
                  tool: name,
                  arguments: toolArguments,
                  ok: false,
                  result: inline.deliveredResult,
                  error: message,
                  toolFailure,
                  receiptEventSeq,
                });
                return { ok: false, error: message, result: inline.deliveredResult, toolFailure };
              }
              if (providerResult?.isError) {
                const message = providerToolError(name, toolResult);
                const toolFailure = repeatedToolFailure(
                  sameRequestReceipts, name, message, toolDefinition, toolArguments,
                );
                failedToolAttempts.add(attemptKey);
                const resultEventId = this.ledger.append({
                  type: "tool.result", phase: "error", status: "error", actorType: "tool",
                  actorName: name, channel, turnId: requestId, operationId: callId, name,
                  payload: { callId, name, result: toolResult, providerResult, ...(toolFailure ? { toolFailure } : {}) }, error: message,
                });
                const receiptEventSeq = typeof this.ledger.eventSequence === "function"
                  ? this.ledger.eventSequence(resultEventId)
                  : null;
                const filteredError = usesReadResultFilter
                  ? this.resultFilter.filterReadResult(toolResult, {
                      requestId,
                      interactionId: callId,
                      tool: name,
                      source: registeredTool?.source ?? callableToolDefinitions.get(name)?.source,
                      filterRequest,
                      receiptEventSeq,
                      protectedFields: protectedReadResultFields(
                        registeredTool ?? callableToolDefinitions.get(name),
                        this.registry.toolDefinitions(),
                      ),
                    })
                  : null;
                if (filteredError) {
                  this.ledger.append({
                    type: "search.filter",
                    phase: filteredError.ok ? "end" : "error",
                    status: filteredError.ok ? "complete" : "error",
                    actorType: "service", actorName: "Search result filter",
                    channel, turnId: requestId, operationId: callId,
                    name: `${name} error result filtered`, content: filteredError.receipt.status,
                    payload: filteredError.receipt,
                    ...(filteredError.ok ? {} : { error: filteredError.error }),
                  });
                }
                const deliveredErrorResult = filteredError?.deliveredResult ?? toolResult;
                sameRequestReceipts.push({
                  tool: name, arguments: toolArguments,
                  ...(filterRequest ? { resultFilter: filterRequest } : {}),
                  ok: false, result: deliveredErrorResult, error: message, receiptEventSeq,
                  ...(toolFailure ? { toolFailure } : {}),
                });
                return { ok: false, error: message, result: deliveredErrorResult, ...(toolFailure ? { toolFailure } : {}) };
              }
              const resultEventId = this.ledger.append({
                type: "tool.result", phase: "end", status: "complete", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: {
                  callId, name, result: toolResult,
                  ...(providerResult ? { providerResult } : {}),
                  ...(inputAttachmentEvidence.length
                    ? { modelInputAttachments: inputAttachmentEvidence }
                    : {}),
                  ...(deferredActionReference ? { deferredActionReference } : {}),
                },
              });
              const receiptEventSeq = typeof this.ledger.eventSequence === "function"
                ? this.ledger.eventSequence(resultEventId)
                : null;
              const sourcedActionReference = deferredActionReference ? {
                ...deferredActionReference,
                sourceReceiptEventSeq: receiptEventSeq,
              } : null;
              const recordedSets = name === "reference_set_record"
                ? mergeReferenceSets(toolResult?.referenceSets ?? [])
                : name === "object_connection_set"
                  ? connectionReferenceSets(requestId, toolResult, receiptEventSeq)
                  : [];
              if (
                sourcedActionReference
                && !generatedActionReferences.some(({ referenceId }) => (
                  referenceId === sourcedActionReference.referenceId
                ))
              ) {
                generatedActionReferences.push(sourcedActionReference);
              }
              const filtered = usesReadResultFilter
                ? this.resultFilter.filterReadResult(toolResult, {
                    requestId,
                    interactionId: callId,
                    tool: name,
                    source: registeredTool?.source ?? callableToolDefinitions.get(name)?.source,
                    filterRequest,
                    receiptEventSeq,
                    protectedFields: protectedReadResultFields(
                      registeredTool ?? callableToolDefinitions.get(name),
                      this.registry.toolDefinitions(),
                    ),
                  })
                : null;
              if (filtered) {
                this.ledger.append({
                  type: "search.filter",
                  phase: filtered.ok ? "end" : "error",
                  status: filtered.ok ? "complete" : "error",
                  actorType: "service", actorName: "Search result filter",
                  channel, turnId: requestId, operationId: callId,
                  name: `${name} result filtered`, content: filtered.receipt.status,
                  payload: filtered.receipt,
                  ...(filtered.ok ? {} : { error: filtered.error }),
                });
              }
              if (filtered && !filtered.ok) {
                failedToolAttempts.add(attemptKey);
                sameRequestReceipts.push({
                  tool: name, arguments: toolArguments, resultFilter: filterRequest,
                  ok: false, result: filtered.deliveredResult, error: filtered.error,
                  receiptEventSeq,
                });
                return { ok: false, error: filtered.error, result: filtered.deliveredResult };
              }
              if (recordedSets.length) {
                this.ledger.append({
                  type: "reference.sets.observed", status: "complete", actorType: "service",
                  actorName: "Reference set recorder", channel, turnId: requestId,
                  operationId: callId, name: "Exact reference sets recorded",
                  content: `${recordedSets.length} exact reference set${recordedSets.length === 1 ? "" : "s"} recorded`,
                  payload: {
                    tool: name,
                    sourceReceiptEventSeq: receiptEventSeq,
                    referenceSets: recordedSets,
                  },
                });
              }
              const inline = filtered ?? inlineToolResult(toolResult, {
                tool: name,
                receiptEventSeq,
                maximumCharacters: name === "tool_receipt_read"
                  ? Number.MAX_SAFE_INTEGER
                  : this.config.maxInlineToolResultCharacters ?? 32 * 1024,
              });
              const modelDeliveredResult = projectModelFacingObjectFields(
                registeredTool ?? callableToolDefinitions.get(name),
                this.registry.toolDefinitions(),
                inline.deliveredResult,
              );
              const newObjectReferences = objectReferenceGroupsFromToolResult({
                toolDefinition: registeredTool ?? callableToolDefinitions.get(name),
                toolDefinitions: this.registry.toolDefinitions(),
                // Read filtering defines what may enter model context, so read
                // bindings come only from the delivered projection. Mutation
                // results are already authorized receipts; derive their
                // bounded canonical identities before inline paging can hide
                // per-item evidence needed for deterministic continuity.
                result: readOnly ? modelDeliveredResult : toolResult,
                sourceEventSeq: receiptEventSeq,
              });
              const outcomeEvidence = !readOnly
                ? outcomeEvidenceReferences({
                    toolDefinition: registeredTool ?? callableToolDefinitions.get(name),
                    toolDefinitions: this.registry.toolDefinitions(),
                    result: toolResult,
                    sourceEventSeq: receiptEventSeq,
                  })
                : null;
              const intentMatch = intentCore && !readOnly
                ? matchIntentOutcomes(
                    intentCore,
                    newObjectReferences,
                    callableToolDefinitions.get(name),
                    outcomeEvidence?.groups ?? null,
                    sameRequestReceipts.flatMap((receipt) => receipt.intentOutcomeBindings ?? []),
                  )
                : { outcomeRefs: [], bindings: [] };
              const intentOutcomeRefs = intentMatch.outcomeRefs;
              const createEffects = !readOnly
                ? intentCreateEffects(callableToolDefinitions.get(name))
                : [];
              observedObjectReferences = mergeObjectReferenceGroups([
                ...observedObjectReferences, ...newObjectReferences,
              ]);
              if (newObjectReferences.length) {
                const objectCount = newObjectReferences.reduce(
                  (count, group) => count + group.objects.length, 0,
                );
                this.ledger.append({
                  type: "object.references.observed", status: "complete", actorType: "service",
                  actorName: "Object reference binder", channel, turnId: requestId,
                  operationId: callId, name: "Verified object references observed",
                  content: `${objectCount} verified object reference${objectCount === 1 ? "" : "s"} from ${name}`,
                  payload: {
                    tool: name, sourceReceiptEventSeq: receiptEventSeq,
                    objectReferences: newObjectReferences,
                  },
                });
              }
              if (intentOutcomeRefs.length) {
                this.ledger.append({
                  type: "intent.outcomes.observed", status: "complete", actorType: "service",
                  actorName: "Intent continuity guard", channel, turnId: requestId,
                  operationId: callId, name: "Tool evidence connected to accepted outcome",
                  content: intentOutcomeRefs.join(", "),
                  payload: {
                    tool: name,
                    sourceReceiptEventSeq: receiptEventSeq,
                    intentOutcomeRefs,
                    intentOutcomeBindings: intentMatch.bindings,
                  },
                });
              }
              sameRequestReceipts.push({
                tool: name,
                arguments: toolArguments,
                ...(filterRequest ? { resultFilter: filterRequest } : {}),
                ok: true,
                result: modelDeliveredResult,
                receiptEventSeq,
                ...(newObjectReferences.length ? { objectReferences: newObjectReferences } : {}),
                ...(intentOutcomeRefs.length ? { intentOutcomeRefs } : {}),
                ...(intentMatch.bindings.length
                  ? { intentOutcomeBindings: intentMatch.bindings }
                  : {}),
                ...(outcomeEvidence ? { outcomeEvidence: outcomeEvidence.evidence } : {}),
                ...(createEffects.length ? { intentCreateEffects: createEffects } : {}),
                ...(recordedSets.length ? { referenceSets: recordedSets } : {}),
                ...(sourcedActionReference ? { deferredActionReference: sourcedActionReference } : {}),
                ...(inputAttachmentEvidence.length
                  ? { modelInputAttachments: inputAttachmentEvidence }
                  : {}),
              });
              if (!readOnly) successfulMutationAttempts.add(attemptKey);
              if (inline.paged) {
                this.ledger.append({
                  type: "tool.result.paged", status: "complete", actorType: "service",
                  actorName: "Tool result pager", channel, turnId: requestId,
                  operationId: callId, name,
                  payload: {
                    receiptEventSeq,
                    fullResultCharacters: inline.fullResultCharacters
                      ?? filtered?.receipt.summary.inputCharacters,
                    inlineCharacters: filterRequest?.max_characters
                      ?? this.config.maxInlineToolResultCharacters ?? 32 * 1024,
                  },
                });
              }
              const offerReorientation = allowReturnToOrientation && !reorientationToolReady
                && Number.isSafeInteger(receiptEventSeq);
              if (offerReorientation) reorientationToolReady = true;
              const resultAttachments = modelInputAttachments(toolResult);
              observedAttachments.push(...resultAttachments);
              return attachModelInputAttachments({
                ok: true,
                result: modelDeliveredResult,
                ...(allowReturnToOrientation && Number.isSafeInteger(receiptEventSeq) ? { receiptEventSeq } : {}),
                ...(offerReorientation ? {
                  controlTransfer: { type: "reorientation_available", tools: [...tools, returnToOrientationTool] },
                } : {}),
                ...(providerResult?.attachmentFailures?.length
                  ? { attachmentFailures: providerResult.attachmentFailures }
                  : {}),
                ...(newObjectReferences.length ? { objectReferences: newObjectReferences } : {}),
              }, resultAttachments);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              const toolFailure = normalizedToolFailure(error?.toolFailure)
                ?? repeatedToolFailure(sameRequestReceipts, name, message, registeredTool, toolArguments);
              failedToolAttempts.add(attemptKey);
              const errorEventId = this.ledger.append({
                type: "tool.result", phase: "error", status: "error", actorType: "tool",
                actorName: name, channel, turnId: requestId, operationId: callId, name,
                payload: { callId, name, ...(toolFailure ? { toolFailure } : {}) }, error: message,
              });
              sameRequestReceipts.push({
                tool: name, arguments: toolArguments,
                ...(filterRequest ? { resultFilter: filterRequest } : {}),
                ok: false, error: message,
                receiptEventSeq: this.ledger.eventSequence?.(errorEventId) ?? null,
                ...(toolFailure ? { toolFailure } : {}),
              });
              return { ok: false, error: message, ...(toolFailure ? { toolFailure } : {}) };
            }
          },
        });
      } catch (error) {
        const diagnostics = error?.data && typeof error.data === "object" && !Array.isArray(error.data)
          ? error.data
          : {};
        this.ledger.append({
          type: "model.response", phase: "error", status: "error", actorType: "external",
          actorName: this.modelTransport.displayName, channel, turnId: requestId, operationId,
          name: "Model response failed", payload: diagnostics,
          error: error instanceof Error ? error.message : String(error),
        });
        if (diagnostics.usage) {
          this.ledger.append({
            type: "model.usage", status: "complete", actorType: "service",
            actorName: `${this.modelTransport.displayName} usage`, channel, turnId: requestId,
            operationId, name: "Model usage before failure",
            payload: {
              ...diagnostics.usage,
              workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
              attempt,
              responseFailed: true,
            },
          });
        }
        throw error;
      }

      this.ledger.append({
        type: "model.response", phase: "end", status: "complete", actorType: "model",
        actorName: selectedModel, channel, turnId: requestId, operationId,
        name: requestedCapabilities.size > 0 || requestedTools.size > 0
          ? "Model requested additional tools"
          : "Model response",
        payload: {
          workflowStep, workflowStepLabel, stepIndex,
          attempt,
          transport: this.modelTransport.id,
          conversationId: result.conversationId ?? result.threadId ?? null,
          providerTurnId: result.providerTurnId ?? result.turnId ?? null,
          status: result.status,
          messages: result.messages,
          protocolEvents: result.events,
        },
      });
      this.ledger.append({
        type: "model.usage", status: "complete", actorType: "service",
        actorName: `${this.modelTransport.displayName} usage`, channel, turnId: requestId,
        operationId, name: "Model usage after request",
        payload: {
          ...result.usage,
          workflowStep, workflowStepLabel, stepIndex, reasoningEffort: selectedEffort,
        },
      });

      if (reorientation || (requestedCapabilities.size === 0 && requestedTools.size === 0)) break;
      if (!this.requestCompiler) throw new Error("Tool expansion requires the request compiler");
      conversationId = result.conversationId ?? result.threadId ?? conversationId;
      if (requestedTools.size > 0) {
        toolExpansionRounds += 1;
        for (const toolName of requestedTools) activeToolNames.add(toolName);
        compilation = await this.requestCompiler.compile({
          tools: availableTools,
          text,
          attachment,
          recentConversation,
          previousCapabilities: priorConversation.capabilities,
          capabilityOverride: compilation.capabilities,
          selectedToolNames: [...activeToolNames],
          allowCapabilityExpansion: false,
          allowToolExpansion: toolExpansionRounds < maximumToolExpansionRounds,
        });
      } else {
        capabilityExpansionRounds += 1;
        compilation = await this.requestCompiler.compile({
          tools: availableTools,
          text,
          attachment,
          recentConversation,
          previousCapabilities: priorConversation.capabilities,
          capabilityOverride: [...new Set([...compilation.capabilities, ...requestedCapabilities])],
          allowCapabilityExpansion: capabilityExpansionRounds < maximumCapabilityExpansionRounds,
        });
      }
    }

    const finalConversationId = result.conversationId ?? result.threadId;
    const finalToolFingerprint = callableToolsFingerprint(compilation.tools);
    if (
      !isolatedConversation
      && (executionStartedNewConversation || toolExpansionRounds > 0 || capabilityExpansionRounds > 0)
      && typeof this.ledger.markConversationStarted === "function"
    ) {
      this.ledger.markConversationStarted({
        conversationId: finalConversationId,
        toolFingerprint: finalToolFingerprint,
        capabilities: compilation.capabilities,
        requestId,
        channel,
      });
    }
    return {
      text: responseWithCreatedTodoSequences(result.text, sameRequestReceipts),
      result,
      receipts: sameRequestReceipts,
      actionReferences: generatedActionReferences,
      toolCallCount: totalToolCallCount,
      capabilities: compilation.capabilities,
      selectedToolNames: [...activeToolNames],
      callableToolCatalog: callableToolCatalog(compilation.tools),
      conversationId: finalConversationId,
      reorientation,
      attachments: observedAttachments,
    };
  }
}

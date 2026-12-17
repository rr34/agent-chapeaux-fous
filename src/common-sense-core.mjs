import { schemaProblem } from "./tools/registry.mjs";
import {
  compactObjectReferenceContext, flatObjectReferences, modelObjectIdentity,
} from "./object-references.mjs";
import { compactReferenceSets, referenceSetObjectRefs } from "./reference-sets.mjs";

export const commonSenseCoreVersion = 4;
export const orientationOutputVersion = 5;

const targetBuckets = {
  object: ["targetRefs", 500],
  object_set: ["targetSetRefs", 100],
  relationship_set: ["relationshipSetRefs", 100],
  unresolved: ["unresolvedTargets", 20],
};

const text = (maximum = 2_000) => ({ type: "string", minLength: 1, maxLength: maximum });
const textList = (maximumItems = 12, maximumText = 1_000) => ({
  type: "array",
  maxItems: maximumItems,
  items: text(maximumText),
});
const sourceEventSeqs = {
  type: "array",
  minItems: 1,
  maxItems: 20,
  uniqueItems: true,
  items: { type: "integer", minimum: 1 },
};
const temporalResolution = {
  type: "object",
  additionalProperties: false,
  properties: {
    sourceText: text(500),
    sourceEventSeqs,
    weekday: {
      type: "string",
      enum: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    },
    localDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
    timeZone: text(200),
    role: { type: "string", enum: ["target", "reference"] },
    appliesTo: { type: "string", enum: ["calendar_start", "other"] },
  },
  required: [
    "sourceText", "sourceEventSeqs", "weekday", "localDate", "timeZone", "role", "appliesTo",
  ],
};

function enumArray(values, maximumItems = values.length) {
  const allowed = [...new Set(values)].sort();
  return {
    type: "array",
    maxItems: Math.max(0, Math.min(maximumItems, allowed.length)),
    uniqueItems: true,
    items: allowed.length ? { type: "string", enum: allowed } : { type: "string" },
  };
}

export function commonSenseCoreSchema({
  capabilities = [], contextViewIds = [], actionReferenceIds = [], objectRefs = [],
  objectSetRefs = [], relationshipSetRefs = [], objectTypes = [], requestId = "request",
} = {}) {
  const allowedCapabilities = [...new Set(capabilities)].sort();
  const allowedContextViews = [...new Set(contextViewIds)].sort();
  const allowedActionReferences = [...new Set(actionReferenceIds)].sort();
  const allowedObjectRefs = [...new Set(objectRefs)].sort();
  const objectRefValue = allowedObjectRefs.length
    ? { type: "string", enum: allowedObjectRefs }
    : { type: "string" };
  const allowedObjectTypes = [...new Set(objectTypes)].sort();
  const objectTypeValue = allowedObjectTypes.length
    ? { type: "string", enum: allowedObjectTypes }
    : text(200);
  const allowedObjectSetRefs = [...new Set(objectSetRefs)].sort();
  const allowedRelationshipSetRefs = [...new Set(relationshipSetRefs)].sort();
  const localObjectSetPattern = `^agent-slayer://requests/${encodeURIComponent(requestId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/object-sets/[A-Za-z0-9._~-]+$`;
  const localRelationshipSetPattern = `^agent-slayer://requests/${encodeURIComponent(requestId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/relationship-sets/[A-Za-z0-9._~-]+$`;
  const selectableSetRef = (availableRefs, localPattern) => (
    availableRefs.length
      ? { anyOf: [{ type: "string", enum: availableRefs }, { type: "string", pattern: localPattern }] }
      : { type: "string", pattern: localPattern }
  );
  const exactTarget = (kind, ref) => ({
    type: "object",
    additionalProperties: false,
    properties: { kind: { type: "string", enum: [kind] }, ref },
    required: ["kind", "ref"],
  });
  const unresolvedTarget = {
    type: "object",
    additionalProperties: false,
    properties: {
      kind: { type: "string", enum: ["unresolved"] },
      slot: { type: "string", pattern: "^[a-z][a-z0-9_]{0,79}$" },
      description: text(1_000),
      semanticType: {
        ...text(200),
        description: "Ordinary-language kind of target to resolve, not a capability resource type or storage representation.",
      },
      role: text(200),
      cardinality: { type: "string", enum: ["one", "many"] },
    },
    required: ["kind", "slot", "description", "semanticType", "role", "cardinality"],
  };
  const semanticRoleName = { type: "string", pattern: "^[a-z][a-z0-9_]{0,79}$" };
  const semanticMultiplicity = {
    type: "string",
    enum: ["one", "many", "zero_or_one", "one_or_more", "zero_or_more", "unknown"],
    description: "The number of semantic entities in this role as established by the request. Use many for definitely plural, one_or_more when wording such as item(s) deliberately permits singular or plural, and unknown when a required read must establish even the range.",
  };
  const semanticParticipantFields = {
    role: semanticRoleName,
    description: {
      ...text(500),
      description: "Ordinary-language participant in the action. Name semantic subjects, containers, or members without choosing a capability resource type or storage representation.",
    },
    multiplicity: semanticMultiplicity,
  };
  const semanticRole = {
    type: "object",
    additionalProperties: false,
    properties: {
      ...semanticParticipantFields,
      container: {
        anyOf: [{ $ref: "#/$defs/semanticRole" }, { type: "null" }],
        description: "The complete immediate containing role, which recursively names its own container. Use null only for an outermost participant. This participant belongs inside the role named here. Reuse the same role name when each member belongs to one instance of a role that is plural across the action.",
      },
    },
    required: ["role", "description", "multiplicity", "container"],
  };
  const semanticMapping = {
    type: "object",
    additionalProperties: false,
    properties: {
      sourceRole: {
        $ref: "#/$defs/semanticRole",
      },
      destinationRole: {
        $ref: "#/$defs/semanticRole",
      },
      shape: {
        type: "string",
        enum: ["one_to_one", "one_to_many", "many_to_one", "many_to_many"],
      },
      coverage: {
        type: "string",
        enum: ["all", "selected"],
        description: "Whether the mapping covers every member of the source role or only explicitly selected members.",
      },
      preserveMemberBoundaries: {
        type: "boolean",
        description: "True when separate source members must remain separate destination members rather than being merged into one aggregate.",
      },
    },
    required: ["sourceRole", "destinationRole", "shape", "coverage", "preserveMemberBoundaries"],
  };
  const outcomeScope = {
    type: "object",
    additionalProperties: false,
    properties: {
      description: {
        ...text(1_000),
        description: "One distinct requested result in ordinary language. Keep tags, relationships, field changes, and lifecycle effects in the instruction.",
      },
      targetRefs: {
        ...enumArray(allowedObjectRefs, 500),
        description: "Supplied existing objects that fill this result role. Leave empty for new or unresolved results.",
      },
      cardinality: {
        type: "object",
        additionalProperties: false,
        properties: {
          minimum: { type: "integer", minimum: 0, maximum: 10000 },
          maximum: { type: ["integer", "null"], minimum: 0, maximum: 10000 },
          basis: {
            type: "string",
            enum: ["request", "inferred"],
            description: "Use request when the user or exact selected set establishes the count. Inferred counts are advisory.",
          },
        },
        required: ["minimum", "maximum", "basis"],
      },
    },
    required: ["description", "targetRefs", "cardinality"],
  };
  return {
    type: "object",
    additionalProperties: false,
    $defs: { semanticRole },
    properties: {
      version: { type: "integer", enum: [orientationOutputVersion] },
      mode: {
        type: "string",
        enum: ["act", "answer", "clarify"],
        description: "Use act only when the requested end state requires an application mutation; use answer for read-only retrieval, analysis, explanation, or writing; use clarify only for a genuinely blocking ambiguity.",
      },
      objective: {
        ...text(2_000),
        description: "The ordinary-language end state the user wants, without tool or protocol terminology.",
      },
      conversationSummary: {
        ...text(1_000),
        description: "Only the small amount of conversational context needed to understand this request.",
      },
      actions: {
        type: "array",
        maxItems: 30,
        description: "The requested work. One action may target many objects; do not split a batch into one action per object. The application assigns each accepted action a stable identity. Orientation names semantic outcome roles only when the request itself already establishes their meaning and bound independently of later resource and tool selection.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            instruction: text(1_500),
            targets: {
              type: "array",
              maxItems: Object.values(targetBuckets).reduce((sum, [, limit]) => sum + limit, 0),
              uniqueItems: true,
              description: "Only targets of this action. An exact set selects every member or directed edge. Use unresolved for a target that needs an owning read and preserve any literal locator in its description.",
              items: {
                anyOf: [
                  ...(allowedObjectRefs.length ? [exactTarget("object", objectRefValue)] : []),
                  exactTarget("object_set", selectableSetRef(allowedObjectSetRefs, localObjectSetPattern)),
                  exactTarget("relationship_set", selectableSetRef(allowedRelationshipSetRefs, localRelationshipSetPattern)),
                  unresolvedTarget,
                ],
              },
            },
            scope: {
              type: "array",
              maxItems: 60,
              description: "Machine-checkable scope only when it matters to execution or verification. Use a role for number or containment, a mapping for member correspondence, or a cardinality rule for a distinct result. A mapping already defines its endpoint roles. Leave empty when the request and targets suffice.",
              items: {
                anyOf: [
                  { $ref: "#/$defs/semanticRole" },
                  semanticMapping,
                  outcomeScope,
                ],
              },
            },
          },
          required: ["instruction", "targets", "scope"],
        },
      },
      objectSets: {
        type: "array",
        maxItems: 50,
        description: "Request-local named sets assembled only from supplied exact object references.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            ref: { type: "string", pattern: localObjectSetPattern },
            display: text(500),
            memberRefs: { ...enumArray(allowedObjectRefs, 500), minItems: 1 },
          },
          required: ["ref", "display", "memberRefs"],
        },
      },
      relationshipSets: {
        type: "array",
        maxItems: 50,
        description: "Request-local exact directed edge sets assembled only from supplied object references.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            ref: { type: "string", pattern: localRelationshipSetPattern },
            display: text(500),
            relationshipType: { type: "string", pattern: "^[a-z][a-z0-9_.:-]{0,199}$" },
            fromType: {
              ...objectTypeValue,
              description: "Exact domain type required at every directed edge's fromRef endpoint.",
            },
            toType: {
              ...objectTypeValue,
              description: "Exact domain type required at every directed edge's toRef endpoint.",
            },
            edges: {
              type: "array", minItems: 1, maxItems: 500,
              items: {
                type: "object", additionalProperties: false,
                properties: {
                  fromRef: objectRefValue,
                  toRef: objectRefValue,
                },
                required: ["fromRef", "toRef"],
              },
            },
          },
          required: ["ref", "display", "relationshipType", "fromType", "toType", "edges"],
        },
      },
      constraints: {
        ...textList(12, 1_000),
        description: "Only constraints stated by the user or essential to preserving the requested meaning. Do not invent generic guard prose.",
      },
      questions: {
        ...textList(6, 1_000),
        description: "Only genuine ambiguities that prevent a correct answer or action.",
      },
      capabilities: {
        ...enumArray(allowedCapabilities, 12),
        description: "The smallest connected capability-family set that could carry out the understood request. Do not select exact tools.",
      },
      contextRequests: {
        ...enumArray(allowedContextViews, 12),
        description: "Optional bounded read-only context that materially helps execution. Explicit composer selections are verified automatically and are not requested here.",
      },
      confirmedActionReferenceIds: {
        ...enumArray(allowedActionReferences, 20),
        description: "Exact prepared changes clearly confirmed by this request.",
      },
      temporalResolutions: {
        type: "array",
        maxItems: 20,
        description: "Literal local-date resolutions needed for time-relative execution.",
        items: temporalResolution,
      },
    },
    required: [
      "version", "mode", "objective", "conversationSummary", "actions", "objectSets",
      "relationshipSets", "constraints",
      "questions", "capabilities", "contextRequests", "confirmedActionReferenceIds",
      "temporalResolutions",
    ],
  };
}

export const completionAuditSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    version: { type: "integer", enum: [1] },
    outcome: {
      type: "string",
      enum: ["complete", "needs_information", "repair_needed", "blocked"],
      description: "Use complete only when receipts prove the requested end state. Use needs_information when a material user-controlled choice or value is still required; callable tools do not resolve that missing intent. Use repair_needed only when the remaining work can proceed now from existing authorization and evidence without another user answer. Use blocked only for a terminal operational or authorization barrier that repair cannot resolve in this request.",
    },
    requiresUserInput: {
      type: "boolean",
      description: "True when correct continuation requires the user to supply or choose material information that is not established by the request, context, or receipts. Tool availability is irrelevant to this value.",
    },
    missingInformation: {
      ...textList(12, 1_000),
      description: "Exact material questions or choices only the user can resolve. When nonempty, requiresUserInput must be true and the outcome is needs_information.",
    },
    summary: text(2_000),
    satisfied: textList(30),
    remaining: textList(30),
    responseCorrection: {
      description: "Null keeps the proposed reply. Supply a correction only for a specific material error or omission in the reply itself, or when the reply is missing. This is independent of the work outcome.",
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          properties: {
            reason: { ...text(1_000), description: "The concrete defect in the proposed reply that requires replacement." },
            replacement: { ...text(12_000), description: "The full user-facing reply, correcting that defect while preserving accurate, useful details." },
          },
          required: ["reason", "replacement"],
        },
      ],
    },
    repairInstructions: {
      ...textList(30),
      description: "Application work that can execute immediately without new user input. Keep empty for complete and needs_information outcomes; asking the user is not a repair instruction.",
    },
  },
  required: [
    "version", "outcome", "requiresUserInput", "missingInformation", "summary", "satisfied",
    "remaining", "responseCorrection", "repairInstructions",
  ],
};

export function normalizeCompletionAudit(value) {
  const requiresUserInput = value.requiresUserInput === true
    || value.outcome === "needs_information"
    || value.missingInformation.length > 0;
  if (!requiresUserInput) return value;
  return {
    ...value,
    outcome: "needs_information",
    requiresUserInput: true,
    repairInstructions: [],
  };
}

export function parseStructuredModelOutput(value, schema, label) {
  let parsed;
  try {
    parsed = JSON.parse(String(value ?? ""));
  } catch (error) {
    throw new Error(`${label} was not valid JSON: ${error.message}`);
  }
  const problem = schemaProblem(parsed, schema, label);
  if (problem) throw new Error(`${label} did not match its contract: ${problem}`);
  return parsed;
}

function sourceEntry(entry) {
  return {
    eventSeq: entry.eventSeq,
    requestId: entry.requestId,
    role: entry.role,
    content: entry.content,
  };
}

function matchedCapabilityAliases(entry, requestText) {
  const text = String(requestText ?? "").normalize("NFKC").replaceAll(/[_-]+/g, " ");
  return (entry.aliases ?? []).filter((alias) => {
    const normalized = String(alias).normalize("NFKC").replaceAll(/[_-]+/g, " ");
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "iu").test(text);
  });
}

function compactCapabilityCatalog(catalog, requestText) {
  if (!catalog.length) return "No connected capability families are currently available.";
  return catalog.map((entry) => {
    const matchedAliases = matchedCapabilityAliases(entry, requestText);
    const views = (entry.contextViews ?? []).map((view) => (
      `  context:${view.id} — ${view.description ?? view.title ?? view.id}`
    ));
    const operationNames = (operations = {}) => Object.entries(operations)
      .map(([name, operation]) => operation.available === true
        ? name.toLocaleUpperCase("en-US")
        : `${name.toLocaleUpperCase("en-US")}=UNAVAILABLE`)
      .join("/");
    const resources = [
      ...(entry.objectTypes ?? []).map((resource) => ({
        ...resource, catalogKind: "object",
      })),
      ...(entry.relationships ?? [])
        .filter(({ management }) => management === "user")
        .map((resource) => ({ ...resource, catalogKind: "relationship" })),
    ].filter(({ operations }) => operations).map((resource) => (
      `  ${resource.catalogKind}:${resource.id} [${operationNames(resource.operations)}]`
    ));
    return [
      `- ${entry.capability}${entry.title ? ` (${entry.title})` : ""}: ${entry.summary}`,
      ...(matchedAliases.length
        ? [`  matched request vocabulary: ${matchedAliases.map((alias) => JSON.stringify(alias)).join(", ")} (declared capability alias)`]
        : []),
      ...resources,
      ...views,
    ].join("\n");
  }).join("\n");
}

function selectedObjects(selectedObjectCandidates) {
  return selectedObjectCandidates.map(({
    mention, type, source, id, ref, display, occurrenceStartsAtUtc,
  }) => {
    const identity = modelObjectIdentity({ type, id, ref, display });
    return {
      mention,
      object_type: type,
      source,
      ...(identity ?? {}),
      ...(occurrenceStartsAtUtc ? { occurrence_starts_at_utc: occurrenceStartsAtUtc } : {}),
    };
  });
}

function selectedCalendarOccurrenceScopes(selectedObjectCandidates) {
  return selectedObjectCandidates.flatMap(({
    type, id, ref, display, occurrenceStartsAtUtc,
  }) => {
    if (!occurrenceStartsAtUtc) return [];
    const identity = modelObjectIdentity({ type, id, ref, display });
    return identity ? [{
      object_type: type,
      ...identity,
      occurrence_starts_at_utc: occurrenceStartsAtUtc,
    }] : [];
  });
}

export function commonSenseContext({
  requestId,
  requestEventSeq,
  requestText,
  recentConversation,
  conversationSummary = null,
  capabilityCatalog,
  selectedObjectCandidates = [],
  availableObjectReferences = [],
  availableReferenceSets = [],
  deferredActionReferences = [],
  explicitHats = [],
  localCalendar = null,
}) {
  const selected = selectedObjects(selectedObjectCandidates);
  const priorObjects = compactObjectReferenceContext(availableObjectReferences);
  const calendarText = typeof localCalendar === "string"
    ? localCalendar
    : JSON.stringify(localCalendar, null, 2);
  return [
    "# Common-sense orientation",
    "Understand the request as an ordinary conversation before thinking about execution. The current request and explicit composer selections outrank older conversational context. Produce the smallest useful intent core; do not invent safeguards, repeat generic cautions, choose exact tools, or perform the work.",
    "",
    "## Exact current request",
    JSON.stringify({ requestId, requestEventSeq, text: requestText }, null, 2),
    "",
    ...(selected.length ? [
      "## Explicit composer selections",
      "These objects were explicitly selected with the request. Treat words such as this, that, these, those, it, and them as referring to these selections when ordinary language supports it. The application will verify their exact identities after orientation. For a calendar selection, occurrenceStartsAtUtc identifies the exact computed occurrence the user checked; it establishes one-occurrence rather than whole-series scope, and multiple qualified selections from the same event remain distinct.",
      JSON.stringify(selected, null, 2),
      "",
    ] : []),
    "## Brief relevant conversation",
    conversationSummary || (recentConversation.length
      ? JSON.stringify(recentConversation.map(sourceEntry), null, 2)
      : "No earlier conversation is needed to understand this request."),
    "",
    ...(priorObjects.length ? [
      "## Exact previously verified object references",
      "These are available identity evidence, not a target list. Use an object target only when the user intends that individual object to be affected. Select individual members from a binding group; never copy the whole group merely because one or some members are relevant. Names without these bindings remain ordinary search text.",
      JSON.stringify(priorObjects, null, 2),
      "",
    ] : []),
    ...(availableReferenceSets.length ? [
      "## Exact selectable sets",
      "An object set preserves exact membership. A relationship set preserves exact directed pairs, relationship type, and the required domain type at each endpoint; it is not equivalent to two object sets. Select a whole set only when the user's request applies to every member or every listed edge.",
      JSON.stringify(compactReferenceSets(availableReferenceSets), null, 2),
      "",
    ] : []),
    ...(deferredActionReferences.length ? [
      "## Prepared changes awaiting confirmation",
      "Select an exact reference only when the user is clearly confirming that prepared change.",
      JSON.stringify(deferredActionReferences, null, 2),
      "",
    ] : []),
    ...(localCalendar ? [
      "## Local calendar for relative dates",
      calendarText,
      "",
    ] : []),
    ...(explicitHats.length ? [
      "## Explicitly invoked roles",
      JSON.stringify(explicitHats, null, 2),
      "",
    ] : []),
    "## Connected capability families",
    compactCapabilityCatalog(capabilityCatalog, requestText),
    "Select capability families, not tools. Exact matched request vocabulary is strong routing evidence for the relevant part of the request when a generic noun could otherwise fit another family; prefer the declared alias unless the request explicitly names a different owner. Catalog resources explain family scope, but orientation must not choose a resource type or tool representation for a semantic outcome; execution binds representation from owning contracts and receipts. Catalog relationships describe edges and must never be recast as outcomes. You may point directly to supplied objects and supplied sets. You may also define a request-local object set or relationship set from supplied object refs, then select that set from an action. For every relationship set, declare the actual fromType and toType and preserve that direction in every edge. Use an unresolved target for an owning read to resolve. Keep a requested relationship, tag assignment, field change, or other non-object final state in the ordinary-language action and constraints; do not invent an outcome object for it.",
  ].join("\n");
}

export function toolSelectionSchema({ toolNames = [] } = {}) {
  const allowed = [...new Set(toolNames)].sort();
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      version: { type: "integer", enum: [1] },
      summary: {
        ...text(1_200),
        description: "A short operational approach connected to the accepted intent. State what the selected tools are expected to accomplish, without predicting arguments, result shapes, or tool order.",
      },
      selectedTools: {
        type: "array",
        maxItems: Math.min(32, allowed.length),
        uniqueItems: true,
        items: allowed.length ? { type: "string", enum: allowed } : { type: "string" },
        description: "The smallest exact initial tool set needed to begin carrying out the accepted intent. An empty list is valid when no tool is needed.",
      },
    },
    required: ["version", "summary", "selectedTools"],
  };
}

export function toolSelectionContext({
  requestText,
  core,
  capabilityCatalog,
  objectReferences = [],
  referenceSets = [],
  confirmedActionReferences = [],
  preparedCapabilityContext = [],
  recentToolReceipts = [],
  capabilityGuidance = "",
  intentState = null,
}) {
  return [
    "# Schema-free tool selection",
    "Choose the smallest exact initial tool set that can begin carrying out the accepted intent. The catalog contains provider-published routing summaries, not callable schemas. Do not invent arguments, required fields, result shapes, tool order, safeguards, or missing facts. Execution will receive the selected exact schemas, may refine this approach from those contracts and results, and may request another tool from the accepted capability families when evidence shows it is needed.",
    "",
    "## Exact current request",
    requestText,
    "",
    "## Accepted common-sense core",
    JSON.stringify(core, null, 2),
    "",
    ...(intentState ? [
      "## Persistent intent state",
      JSON.stringify(intentState, null, 2),
      "",
    ] : []),
    "## Verified object bindings",
    JSON.stringify(compactObjectReferenceContext(objectReferences), null, 2),
    "",
    "## Verified object and relationship sets",
    JSON.stringify(compactReferenceSets(referenceSets), null, 2),
    "",
    "## Confirmed prepared changes",
    JSON.stringify(confirmedActionReferences, null, 2),
    "",
    ...(preparedCapabilityContext.length ? [
      "## Prepared bounded context",
      JSON.stringify(preparedCapabilityContext, null, 2),
      "",
    ] : []),
    ...(recentToolReceipts.length ? [
      "## Relevant earlier receipts",
      JSON.stringify(recentToolReceipts, null, 2),
      "",
    ] : []),
    ...(capabilityGuidance ? [
      "## Accepted capability guidance",
      capabilityGuidance,
      "",
    ] : []),
    "## Available exact tools (compact routing metadata only)",
    JSON.stringify(capabilityCatalog, null, 2),
  ].join("\n");
}

export function commonSenseExecutionInstructions(
  core, objectReferences, confirmedActionReferences = [], referenceSets = [],
  selectedObjectCandidates = [], intentState = null,
) {
  const selectedOccurrences = selectedCalendarOccurrenceScopes(selectedObjectCandidates);
  return [
    "# Accepted common-sense core",
    "Carry out the ordinary-language objective below. The requested outcome, exact bound targets, semanticRoles, mappings, and explicit constraints remain authoritative. One overall outcome or one container never limits the number of member objects required by a role or mapping. Preserve member boundaries and mapping coverage exactly. Tool results are authoritative for current facts. When current evidence contradicts a factual premise in the request, explain the discrepancy and use the evidenced current scope; never fabricate missing records or silently replace an exact bound set or explicitly requested historical snapshot. Handle each action completely and use bulk tools for batch targets when available. A successful owning-domain read is sufficient evidence for facts it returned: do not use generic database, schema, or receipt tools to rediscover, validate, recount, or reinterpret those same facts. Use those generic reads only for a specific required fact absent from the current owning result. For non-completeness-sensitive bulk analysis, project read results to the needed fields with result_filter, including nested dot paths, and retain the correlation and pagination fields needed to judge completeness.",
    JSON.stringify(core, null, 2),
    "",
    ...(intentState ? [
      "# Persistent intent state",
      "The five buckets keep the accepted request distinct from evidence and unfinished work. Preserve requested; update conclusions only from observed receipts and authoritative current facts.",
      JSON.stringify(intentState, null, 2),
      "",
    ] : []),
    "# Verified object bindings",
    "These are the exact application-verified identities relevant to the request. Use their IDs directly. Do not rediscover an explicitly selected object by searching its display name. A singleton tool must not silently choose one object from a batch; use a bulk-shaped operation or clearly report the limitation.",
    JSON.stringify(compactObjectReferenceContext(objectReferences), null, 2),
    "",
    ...(selectedOccurrences.length ? [
      "# Exact selected calendar occurrences",
      "Each entry is a separate composer-selected occurrence, even when several entries share one recurring-master ref. Use the master ID with the exact occurrenceStartsAtUtc as the original occurrence identity. This selection establishes occurrence scope; do not ask whether the user meant the whole series.",
      JSON.stringify(selectedOccurrences, null, 2),
      "",
    ] : []),
    "# Verified object and relationship sets",
    "Object sets are exact membership snapshots. Relationship sets are exact typed directed edge snapshots: preserve each fromRef → toRef pair and its fromType → toType contract; never infer a Cartesian product or collapse multiple targets to one endpoint.",
    JSON.stringify(compactReferenceSets(referenceSets), null, 2),
    "",
    "# Confirmed prepared changes",
    "Only these exact provider-owned prepared changes are confirmed. Copy their opaque values exactly.",
    JSON.stringify(confirmedActionReferences, null, 2),
    "",
    "Tool schemas own domain validation, atomicity, partial-success behavior, and provider workflow semantics. Use those contracts directly. Ask one concise question only when the accepted core or a tool result proves that necessary information is missing.",
  ].join("\n");
}

export function auditContext({
  core, receipts, executorResponse, deterministicFindings = [], reasons = [], callableTools = [],
  selectedObjectCandidates = [], intentState = null,
}) {
  const selectedOccurrences = selectedCalendarOccurrenceScopes(selectedObjectCandidates);
  return [
    "# Exceptional completion audit",
    "This request triggered a semantic audit because deterministic receipt checks were insufficient. Compare the accepted common-sense objective with literal receipts and the proposed response. The requested outcome and exact bound scope remain authoritative, while receipts are authoritative for current facts. Mechanically correlated object references are one evidence channel: fewer correlated references than an orientation outcome names is an evidence gap, not proof that fewer objects were affected. Inspect exact bound mutation arguments, literal per-item or aggregate results, owning contracts, and successful reads together. An explicitly reconciled factual premise is not an omitted target; never demand nonexistent current records unless the request identifies an exact bound set or historical snapshot. Do not treat cancellation, archival, deletion, creation, or update as interchangeable unless the owning tool contract or receipt explicitly establishes that meaning.",
    "",
    "## Audit reasons",
    JSON.stringify(reasons, null, 2),
    "",
    "## Accepted common-sense core",
    JSON.stringify(core, null, 2),
    "",
    ...(intentState ? [
      "## Persistent intent state",
      "Reconcile observed and current against requested. Put every proven gap in remaining and only evidence-supported explanations in cause.",
      JSON.stringify(intentState, null, 2),
      "",
    ] : []),
    ...(selectedOccurrences.length ? [
      "## Exact selected calendar occurrences",
      JSON.stringify(selectedOccurrences, null, 2),
      "",
    ] : []),
    "## Tool receipts",
    JSON.stringify(receipts, null, 2),
    "",
    "## Deterministic findings",
    JSON.stringify(deterministicFindings, null, 2),
    "",
    "## Callable tools",
    JSON.stringify(callableTools, null, 2),
    "",
    "## Proposed response",
    executorResponse,
  ].join("\n");
}

export const commonSenseInstructions = [
  "In common-sense orientation, return only the structured intent core. Describe the requested end state in ordinary language and select the relevant capability families. Leave exact tools and implementation to later calls.",
  "Prioritize the current request and explicit composer selections. Use history only to resolve references or continuations. Preserve exact scope and constraints. Ask only when a material ambiguity blocks progress and only the user can resolve it.",
  "Check each action for materially different counts or shapes. One destination or preview can contain many members. Treat deliberate forms like item(s) as evidence for one_or_more.",
  "Preserve separate members when copying, moving, transferring, migrating, or converting a collection. Use a one-to-one mapping covering every source member when each must have its own result. Combine members only when requested.",
  "Count outcomes by the distinct results the user requested. Lookup values alone do not establish how many distinct objects exist. Use inferred bounds sparingly.",
  "Include removal when the user plainly rejects an object the agent just created by mistake. For a bare confirmation of one prepared change, record its exact reference without adding an outcome that restates the confirmed effect.",
].join("\n");

export const toolSelectionInstructions = [
  "You are the schema-free tool-selection phase of Time v3 Agent. Produce only the schema-constrained selection brief.",
  "Preserve the accepted common-sense intent. Select exact tools only from the supplied compact provider-published catalog.",
  "Choose the smallest useful initial set. Do not infer fields from schemas, because no callable schemas are present; do not predict arguments, results, call order, or implementation details.",
  "The summary is a short operational bridge from intent to execution, not a plan that constrains execution. Execution may refine it after reading exact contracts and tool results.",
].join("\n");

export const auditInstructions = [
  "You are the exceptional completion-audit phase of Time v3 Agent. Produce only the schema-constrained audit result.",
  "Judge the ordinary-language end state from tool receipts and tool contracts, not from confidence in the proposed response.",
  "Honor semanticRoles and mappings as the accepted machine-checkable number and shape of the request. Preserving all source text inside one aggregate does not satisfy a boundary-preserving one-to-one collection mapping.",
  "Treat missing or partial mechanical outcome-reference correlation as an evidence question, never as proof that zero or fewer objects were affected. Exact bound mutation arguments and literal successful results may prove the requested effect even when a tool does not repeat every unchanged object binding in its output.",
  "Distinguish the requested outcome and exact bound scope from factual premises about current data. When authoritative receipts contradict a premise and the proposed response explicitly reconciles the discrepancy while covering the evidenced current scope, do not demand nonexistent records; preserve exact bound sets and explicitly requested historical snapshots.",
  "Interpret ordinary delete, remove, and archive language through the owning resourceLifecycle supplied with callable tools. When that lifecycle declares delete as archival, disabling, cancellation, or another inactive retained state, a successful receipt proving that state satisfies an ordinary delete request. Require the response to state the literal retained-state effect; never claim permanent erasure. Demand physical erasure only when the user explicitly distinguishes it from the published lifecycle or that lifecycle itself declares permanent deletion.",
  "Apply the ordinary meaning of qualitative filters such as morning when every evidenced candidate is clearly inside or outside the term; do not invent a missing numeric boundary. If a genuinely borderline candidate would materially change the action, use needs_information for that user-controlled boundary, never repair_needed for another pass over the same evidence.",
  "When correct continuation requires a material choice or value that only the user can supply, set requiresUserInput=true, list the exact missingInformation, and use outcome=needs_information. The existence of callable read or mutation tools does not make an unknown user preference repairable. Asking the user is not repair work.",
  "Use repair_needed only when every input needed for the remaining application work is already established and that work can proceed immediately without another user answer.",
  "Assess the proposed reply separately from the work outcome. Keep it verbatim by setting responseCorrection to null when it accurately conveys the verified state and what the user needs next, even if the work is blocked, partial, or needs information. An incomplete outcome or ordinary wording differences alone do not justify rewriting the reply.",
  "If the proposed reply is missing, makes an unsupported claim, or omits a material fact or next action, identify the specific defect in responseCorrection.reason and supply a complete user-facing responseCorrection.replacement. Preserve accurate, useful details from the proposed reply and receipts, including concrete blockers, their references, successful partial effects, and any supported next action. Do not narrate the audit or the draft in the replacement.",
  "Unresolved target identity is not proof that a capability is unavailable. When a callable owning read can resolve the target and a callable mutation contract states the requested effect, require repair rather than reporting a terminal block.",
].join("\n");

export function coreTargetRefs(core, referenceSets = []) {
  return [...new Set([
    ...(core.actions ?? []).flatMap(({ targetRefs = [] }) => targetRefs),
    ...referenceSetObjectRefs(referenceSets),
  ])];
}

export function intentContinuityProblem(core) {
  const actionIds = new Set();
  for (const action of core.actions ?? []) {
    if (actionIds.has(action.actionId)) return `duplicate actionId ${action.actionId}`;
    actionIds.add(action.actionId);
    const roleNames = new Set();
    for (const role of action.semanticRoles ?? []) {
      if (roleNames.has(role.role)) return `duplicate semantic role ${role.role} in action ${action.actionId}`;
      roleNames.add(role.role);
    }
    for (const role of action.semanticRoles ?? []) {
      for (const [field, referencedRole] of [
        ["containerRole", role.containerRole], ["sameCountAs", role.sameCountAs],
      ]) {
        if (referencedRole === null || referencedRole === undefined) continue;
        if (referencedRole === role.role) {
          return `semantic role ${action.actionId}.${role.role} cannot reference itself through ${field}`;
        }
        if (!roleNames.has(referencedRole)) {
          return `semantic role ${action.actionId}.${role.role} references unknown ${field} ${referencedRole}`;
        }
      }
    }
    const mappingKeys = new Set();
    for (const mapping of action.mappings ?? []) {
      if (!roleNames.has(mapping.fromRole) || !roleNames.has(mapping.toRole)) {
        return `semantic mapping ${action.actionId}.${mapping.fromRole}->${mapping.toRole} references an unknown role`;
      }
      const key = `${mapping.fromRole}\n${mapping.toRole}`;
      if (mappingKeys.has(key)) {
        return `duplicate semantic mapping ${action.actionId}.${mapping.fromRole}->${mapping.toRole}`;
      }
      mappingKeys.add(key);
    }
    const outcomeIds = new Set();
    for (const outcome of action.outcomes ?? action.outcomeObjects ?? []) {
      if (outcomeIds.has(outcome.outcomeId)) {
        return `duplicate outcomeId ${outcome.outcomeId} in action ${action.actionId}`;
      }
      outcomeIds.add(outcome.outcomeId);
      const { minimum, maximum } = outcome.cardinality ?? {};
      if (maximum !== null && maximum < minimum) {
        return `outcome ${action.actionId}.${outcome.outcomeId} has maximum below minimum`;
      }
    }
  }
  return null;
}

function unpackOrientationAction({ instruction, targets, scope }) {
  const action = {
    instruction, targetRefs: [], targetSetRefs: [], relationshipSetRefs: [], unresolvedTargets: [],
    semanticRoles: [], mappings: [], outcomes: [],
  };
  for (const { kind, ...target } of targets) {
    const [field, limit] = targetBuckets[kind];
    const value = kind === "unresolved" ? target : target.ref;
    if (kind !== "unresolved" && action[field].includes(value)) {
      throw new Error(`Orientation action repeats a ${kind} target`);
    }
    if (action[field].length === limit) {
      throw new Error(`Orientation action has more than ${limit} ${kind} targets`);
    }
    action[field].push(value);
  }
  for (const rule of scope) {
    const bucket = rule.sourceRole ? action.mappings
      : rule.cardinality ? action.outcomes : action.semanticRoles;
    if (bucket.length === 20) throw new Error("Orientation action has too many scope rules of one type");
    bucket.push(rule);
  }
  return action;
}

export function connectCoreIntent(core) {
  const fromOrientation = core.version === orientationOutputVersion;
  return {
    ...core,
    ...(fromOrientation ? { version: commonSenseCoreVersion } : {}),
    actions: (core.actions ?? []).map((rawAction, actionIndex) => {
      const action = fromOrientation ? unpackOrientationAction(rawAction) : rawAction;
      const { outcomeObjects: legacyOutcomes, ...semanticAction } = action;
      const semanticRoles = [];
      const actionParticipants = fromOrientation ? [
        ...action.semanticRoles,
        ...action.mappings.flatMap(({ sourceRole, destinationRole }) => [sourceRole, destinationRole]),
      ] : [];
      const addRole = (role) => {
        const compatible = semanticRoles.find((candidate) => (
          candidate.role === role.role
          && candidate.multiplicity === role.multiplicity
          && candidate.containerRole === role.containerRole
        ));
        if (!compatible) {
          semanticRoles.push(role);
          return;
        }
        if (!compatible.sameCountAs && role.sameCountAs) {
          compatible.sameCountAs = role.sameCountAs;
          return;
        }
        if (role.sameCountAs && compatible.sameCountAs !== role.sameCountAs) {
          semanticRoles.push(role);
        }
      };
      const addParticipant = (participant, sameCountAs = null) => {
        if (!Object.hasOwn(participant, "container")) {
          addRole(participant);
          return;
        }
        const ancestry = [];
        let current = participant;
        while (current) {
          if (ancestry.length >= 11) {
            throw new Error(`semantic role ${participant.role} exceeds 10 containing roles`);
          }
          ancestry.push(current);
          current = current.container;
        }
        let containerRole = null;
        for (const nested of ancestry.reverse()) {
          const isEndpoint = nested === participant;
          // One owner of an individual member can belong to a plural action-wide role.
          const actionRole = !isEndpoint && nested.multiplicity === "one"
            ? actionParticipants.find((candidate) => (
              candidate.role === nested.role
              && (candidate.container?.role ?? null) === containerRole
            ))
            : null;
          const { container: _container, ...role } = actionRole ?? nested;
          addRole({ ...role, containerRole, sameCountAs: isEndpoint ? sameCountAs : null });
          containerRole = nested.role;
        }
      };
      for (const role of action.semanticRoles ?? []) addParticipant(role);
      const mappings = (action.mappings ?? []).map((mapping) => {
        if (!mapping.sourceRole || !mapping.destinationRole) return mapping;
        const { sourceRole, destinationRole, ...shape } = mapping;
        addParticipant(sourceRole);
        addParticipant(
          destinationRole,
          shape.shape === "one_to_one" && shape.coverage === "all"
            ? sourceRole.role
            : null,
        );
        return {
          fromRole: sourceRole.role,
          toRole: destinationRole.role,
          ...shape,
        };
      });
      return {
        ...semanticAction,
        actionId: `action_${actionIndex + 1}`,
        semanticRoles,
        mappings,
        outcomes: (action.outcomes ?? legacyOutcomes ?? []).map((outcome, outcomeIndex) => ({
          ...outcome,
          outcomeId: `outcome_${outcomeIndex + 1}`,
        })),
      };
    }),
  };
}

export function availableCoreObjectRefs(groups, selectedObjectCandidates = []) {
  return [...new Set([
    ...flatObjectReferences(groups).map(({ ref }) => ref),
    ...selectedObjectCandidates.map(({ ref }) => ref).filter(Boolean),
  ])];
}

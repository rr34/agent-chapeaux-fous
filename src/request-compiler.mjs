import {
  catalogToolDescription, defineToolDescription, toolDescriptionMetadataKey,
} from "./tool-description.mjs";
import { objectDescriptionMetadataKey } from "./object-description.mjs";
import { nativeCapabilityManifest } from "./native-capabilities.mjs";

const localCapabilityMatchers = [
  ["web", (tool) => ["web_page_read", "web_search"].includes(tool.name)],
  ["calendar", (tool) => tool.name.startsWith("calendar_")],
  ["contacts", (tool) => tool.name.startsWith("contact_")],
  ["relationships", (tool) => tool.name === "object_connection_set"],
  ["todos", (tool) => tool.name.startsWith("todo_")],
  ["things", (tool) => tool.name.startsWith("physical_item_")],
  ["journal", (tool) => tool.name.startsWith("journal_") || tool.name.startsWith("tracker_")],
  ["profile", (tool) => tool.name.startsWith("profile_fact_")],
  ["files", (tool) => tool.name.startsWith("file_")],
  ["database-write", (tool) => tool.name === "database_write"],
  ["database", (tool) => [
    "database_schema", "database_read", "database_aggregate", "tool_receipt_list", "tool_receipt_read",
  ].includes(tool.name)],
  ["history", (tool) => tool.name.startsWith("history_")],
  ["email", (tool) => tool.name.startsWith("email_")],
  ["video", (tool) => tool.name.startsWith("video_")],
  ["search", (tool) => tool.name === "global_search"],
  ["orchestration", (tool) => tool.name === "request_capabilities"],
];

const capabilityPatterns = new Map([
  ["self", /\bhow (?:do|did) you.{0,50}\b(?:make|create|generate|produce|render)(?:d|s|ing)?\b.{0,40}\bvideos?\b|\bhow (?:is|are|was|were).{0,40}\bvideos?\b.{0,30}\b(?:made|created|generated|produced|rendered)\b|\b(?:is it|is this).{0,30}\beasy\b.{0,40}\b(?:create|make|generate)(?:d|s|ing)?\b.{0,20}\bvideos?\b|\bhow (?:long|many clicks).{0,50}\b(?:create|make|generate)(?:d|s|ing)?\b.{0,20}\bvideos?\b/iu],
  ["web", /https?:\/\/|\b(?:web ?page|website|url|link|web search|search (?:the )?web|search online|look up online|look .{0,50} up (?:on|using) (?:the )?web|use (?:the )?(?:web|internet)(?=\s+(?:search|to|for|as)\b|[.!?,;:]|$))\b/iu],
  ["calendar", /\b(?:calendar|schedule|agenda|appointment|meeting|event|birthday|invite|routines?|habits?|deadline|due date|work window)\b/iu],
  ["contacts", /\b(?:contacts?|address book|phone number|email address|vcard|vcf|dedupe|deduplicate|deduplication|duplicate people|contact tag)\b|\b(?:add|change|correct|set|update)\b(?![^\n]{0,60}\bmy\s+(?:home\s+|work\s+|mailing\s+|postal\s+|street\s+)?address\b)[^\n]{0,60}\baddress\b|\b(?:change|clear|correct|remove|set|update)\b[^\n]{0,80}\b(?:birthday|birth date|date of birth)\b/iu],
  ["relationships", /\b(?:connect(?:ed|ing|ion)?|disconnect(?:ed|ing|ion)?|link(?:ed|ing)?|unlink(?:ed|ing)?|associate(?:d|ing|ion)?)\b.{0,100}\b(?:to|with|object|item|task|content|contact|event|job)\b/iu],
  ["todos", /\b(?:to[ -]?do|todo|task|remind(?:er)?|chore|watch jobs?)\b/iu],
  ["things", /\b(?:physical items?|possessions?|belongings?|inventory|equipment|my stuff|things (?:I|we) (?:own|have|store|keep))\b/iu],
  ["journal", /\b(?:personal journals?|journal entr(?:y|ies)|(?:my|the) journals?|food journal|tracker|track my|weight|weigh-in|mood|symptom|workout|exercise|slept|sleep|blood pressure|i ate|my meal)\b/iu],
  ["profile", /\b(?:remember that|remember my|keep on file|profile fact|forget (?:that|my)|my preference|i prefer|i am allergic|my address|my phone|my vehicle|my car|my time ?zone|my\b.{0,80}\b(?:is|are|changed))\b/iu],
  ["files", /\b(?:file\s*#?\s*\d+|file id|uploaded file|previous upload|past upload|attachment|document|csv|tsv|tab[ -]separated|json lines?|jsonl|delimited (?:text|file)|original filename)\b/iu],
  ["database", /\b(?:database|db|mariadb|schema|table|ledger|audit trail|tool receipts?|activity events?|stored row|content item|content group|video job|correspondence)\b/iu],
  ["database-write", /(?:\b(?:write|insert|update|delete|remove|import|save|create|change)\b.{0,60}\b(?:database|db|mariadb|table|rows?|content items?|content groups?|video jobs?)\b)|(?:\b(?:database|db|mariadb|table|rows?|content items?|content groups?|video jobs?)\b.{0,60}\b(?:write|insert|update|delete|remove|import|save|create|change)\b)/iu],
  ["history", /\b(?:what did we|what have we|talked about|discussed|previous conversation|prior conversation|conversation history|earlier today|last time|yesterday we|recent exchange)\b/iu],
  ["email", /\b(?:e-?mail|inbox|mailbox|sender|subject line|email thread|draft|compose|send (?:it|this|that|an?|the|a message)|message .{0,40}(?:to|on)|reply to|forward (?:it|this|that|the)|spam|trash folder|invite .{0,40}(?:to|for))\b|(?:^|\n)\s*(?:from|to|cc|bcc|subject|date|message-id)\s*:[^\n]+/iu],
  ["video", /\b(?:make|create|generate|produce).{0,40}\bvideo(?: script)?\b|\bvideo.{0,40}(?:script|interaction|request|response)\b|\b(?:add|put|save|move).{0,40}\bvideo\b.{0,50}\bcontent(?: library| sequence)?\b|\b(?:content|promo) library\b/iu],
  ["search", /\b(?:global|unified|cross[ -]?domain|everywhere)\s+search\b|\b(?:find|search|look for)\b.{0,80}\b(?:everything|anything|across (?:all|my)|everywhere|all (?:my|available) (?:data|records?|information))\b/iu],
]);

const transcriptDiscoveryPattern = /\b(?:find|search|look for|look through|show me|where|which)\b.{0,110}\b(?:livestreams?|(?:video|timed|speech) transcripts?|video recordings?|video clips?|clip candidates)\b/iu;

const explicitWebSearchPattern = /\b(?:web search|search (?:the )?(?:web|internet)|search online|research (?:the )?(?:web|internet)|research online|look up online|look .{0,50} up (?:on|using) (?:the )?(?:web|internet)|browse (?:the )?(?:web|internet)|use (?:the )?(?:web|internet)(?=\s+(?:search|to|for|as)\b|[.!?,;:]|$))\b/iu;

export function explicitWebSearchRequested(text) {
  return explicitWebSearchPattern.test(normalizedText(text));
}

export function requestScopedTools(tools, text) {
  if (explicitWebSearchRequested(text)) return tools;
  return tools.filter(({ name }) => name !== "web_search");
}

const followupPattern = /^(?:\s)*(?:yes|yeah|yep|okay|ok|sure|correct|right|sounds good|go ahead|do it|proceed|continue|make it so|that one|those|please do|you can)(?:\b|[.!,:])/iu;
const leadingContinuationReferencePattern = /^\s*(?:(?:can|could|would|will)\s+you\s+|please\s+)?(?:that|this|it|those|them|the same|again|what happened|tell me more|why did|why was|why is|how about|what about)\b/iu;
const actionContinuationReferencePattern = /\b(?:do|use|send|email|reply to|forward|delete|remove|update|change|apply|open|read|show|list|find|move|archive|trash|restore)\s+(?:that|this|it|those|them)\b/iu;
const questionContinuationReferencePattern = /\b(?:what|why|how)\b.{0,40}\b(?:that|this|it|those|them)\b/iu;
const compactFollowupPattern = /^\s*(?:why|how so|and then|anything else|more)\s*[?.!]*\s*$/iu;
const toolFreePattern = /\b(?:explain|define|brainstorm|rewrite|proofread|translate|tell me a joke|write a story|what do you think|help me think|your opinion|how does .+ work|compare the ideas)\b/iu;
const greetingPattern = /^\s*(?:hello|hi|hey|good (?:morning|afternoon|evening)|thanks|thank you)[.!\s]*$/iu;
const personalActionPattern = /\b(?:my|mine|current|latest|today|now|look up|find|show|list|add|create|update|change|delete|remove|send|save|record|import|apply|go ahead|do it|proceed)\b/iu;

const capabilitySummaries = new Map([
  ["web", "Search the public web and read specific public pages with bounded source URLs."],
  ["calendar", "Read and manage calendar events, deadlines, reusable routines, generated events, and event-to-do links."],
  ["contacts", "Search, import, update, tag, and merge contacts."],
  ["relationships", "Connect or disconnect exact first-class objects through the domain operations that own their relationships."],
  ["todos", "Read and manage non-temporal native personal to-dos and their content-library links."],
  ["things", "Record and manage physical possessions and their links to exact to-dos, content, files, and contacts."],
  ["journal", "Read, record, and correct journal entries and trackers."],
  ["profile", "Read and maintain durable profile facts."],
  ["files", "Find, inspect, enrich, and safely transform durable uploads, including bounded music metadata batches."],
  ["database", "Inspect schema and read, count, or compare supported native application data, including relationship presence and the durable activity ledger."],
  ["database-write", "Write supported native application data; read-only database access is already callable."],
  ["history", "Search prior Agent Slayer conversations."],
  ["email", "Read, draft, send, organize, and clean up email."],
  ["video", "Manage Content Library groups, items, and tag briefs, find timed transcript passages, and create source-grounded video scripts and Agent-interface MP4 productions."],
  ["search", "Search across native data, including Library items and timed speech transcripts, with compact normalized results."],
]);

// Transitional native writes must be selected from explicit request intent or
// an accepted common-sense core. They are never a fallback for a missing domain-owned
// mutation tool, especially one owned by an MCP.
const explicitSelectionOnlyCapabilities = new Set(["database-write"]);
const executionInfrastructureToolNames = new Set(["reference_set_record"]);
const artifactUploadMetadataKey = "agent-slayer/artifactUpload";
const jsonLinesMediaTypes = new Set([
  "application/x-ndjson", "application/ndjson", "application/jsonl", "text/x-jsonl",
]);

function isExecutionInfrastructureTool(tool) {
  return executionInfrastructureToolNames.has(tool.name)
    || (tool.name === "global_search" && Boolean(tool.inputSchema?.properties?.exact_objects));
}

export function capabilityForTool(tool) {
  if (typeof tool.capabilityId === "string" && tool.capabilityId) return tool.capabilityId;
  if (typeof tool.source === "string" && tool.source.startsWith("mcp:")) {
    return `integration:${tool.source.slice(4)}`;
  }
  return localCapabilityMatchers.find(([, matches]) => matches(tool))?.[0] ?? "unclassified";
}

function normalizedText(value) {
  return String(value ?? "").normalize("NFKC");
}

function singularRoutingWord(word) {
  if (word.length < 4 || /(?:ss|us|is)$/iu.test(word)) return word;
  if (/ies$/iu.test(word)) return `${word.slice(0, -3)}y`;
  if (/(?:ches|shes|xes|zes|sses)$/iu.test(word)) return word.slice(0, -2);
  if (/s$/iu.test(word)) return word.slice(0, -1);
  return word;
}

function enrichedRoutingText(value) {
  const text = normalizedText(value);
  const singularized = text.replace(/[\p{L}\p{N}]+/gu, singularRoutingWord);
  return singularized === text ? text : `${text}\n${singularized}`;
}

function referencesPriorTurn(text) {
  return leadingContinuationReferencePattern.test(text)
    || actionContinuationReferencePattern.test(text)
    || questionContinuationReferencePattern.test(text);
}

function recentRoutingText(entries) {
  return entries.slice(-12).map(({ role, content }) => `${role}: ${content}`).join("\n");
}

function attachmentHintMatches(hint, { filename, mimeType, preview }) {
  const extensionMatches = (hint.extensions ?? []).some((extension) => filename.endsWith(extension));
  const mimeMatches = (hint.mimeIncludes ?? []).some((part) => mimeType.includes(part));
  if ((hint.extensions?.length || hint.mimeIncludes?.length) && !extensionMatches && !mimeMatches) return false;
  if (hint.headerTerms?.length && !hint.headerTerms.some((term) => preview.includes(String(term).toLowerCase()))) return false;
  return true;
}

function attachmentCapabilities(attachment, grouped = new Map()) {
  if (!attachment) return { capabilities: [], uncertain: false };
  const filename = normalizedText(attachment.filename).toLowerCase();
  const mimeType = normalizedText(attachment.mimeType).toLowerCase();
  const preview = normalizedText(attachment.text).slice(0, 8000).toLowerCase();
  const declared = [...grouped.entries()].flatMap(([capability, tools]) => {
    const hints = tools.find(({ capability: manifest }) => manifest)?.capability?.attachmentHints ?? [];
    return hints.some((hint) => attachmentHintMatches(hint, { filename, mimeType, preview }))
      ? [capability]
      : [];
  });
  if (declared.length) return { capabilities: ["files", ...new Set(declared)], uncertain: false };
  if (filename.endsWith(".vcf") || filename.endsWith(".vcard") || mimeType.includes("vcard")) {
    return { capabilities: ["files", "contacts"], uncertain: false };
  }
  if (filename.endsWith(".csv") || filename.endsWith(".tsv") || mimeType.includes("csv") || mimeType.includes("tab-separated")) {
    if (/\b(?:email|phone|given_name|family_name|display_name|categories)\b/u.test(preview)) {
      return { capabilities: ["files", "contacts"], uncertain: false };
    }
    if (/\b(?:tracker|occurred_at|number_value|content_text|unit)\b/u.test(preview)) {
      return { capabilities: ["files", "journal"], uncertain: false };
    }
    if (/\b(?:content_type|content_status|content_url|published_at|relationship_to_user)\b/u.test(preview)) {
      return { capabilities: ["files", "database", "database-write"], uncertain: false };
    }
    return { capabilities: ["files"], uncertain: true };
  }
  return { capabilities: ["files"], uncertain: true };
}

function integrationAliases(provider) {
  const normalized = provider.replaceAll(/[_-]+/g, " ");
  return new RegExp(`\\b${normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "iu");
}

function capabilityAliasMatches(tools, routingText) {
  const aliases = tools.find(({ capability }) => capability)?.capability?.aliases ?? [];
  const normalizedRoutingText = routingText.replaceAll(/[_-]+/g, " ");
  return aliases.some((alias) => integrationAliases(String(alias)).test(normalizedRoutingText));
}

export function selectRequestCapabilities({
  tools, text, attachment = null, recentConversation = [], previousCapabilities = [], explicitHats = [],
}) {
  tools = requestScopedTools(tools, text);
  const grouped = new Map();
  for (const tool of tools) {
    const capability = capabilityForTool(tool);
    const list = grouped.get(capability) ?? [];
    list.push(tool);
    grouped.set(capability, list);
  }

  const currentText = normalizedText(text);
  const followsPriorTurn = recentConversation.length > 0 && (
    followupPattern.test(currentText)
    || compactFollowupPattern.test(currentText)
    || (
      !attachment
      && !/https?:\/\//iu.test(currentText)
      && referencesPriorTurn(currentText)
    )
  );
  const routingText = followsPriorTurn
    ? enrichedRoutingText(`${recentRoutingText(recentConversation)}\nuser: ${currentText}`)
    : enrichedRoutingText(currentText);
  const selected = new Set([
    ...(grouped.has("profile") ? ["profile"] : []),
    ...(grouped.has("files") ? ["files"] : []),
    ...(grouped.has("database") ? ["database"] : []),
  ]);
  const reasons = [];

  for (const hat of explicitHats) {
    if (grouped.has(hat.capability)) {
      selected.add(hat.capability);
      reasons.push(`${hat.capability}:explicit-hat:${hat.id}`);
    } else {
      reasons.push(`${hat.capability}:explicit-hat-unavailable:${hat.id}`);
    }
  }

  for (const [capability, pattern] of capabilityPatterns) {
    const transcriptDiscovery = (capability === "video" || capability === "search")
      && transcriptDiscoveryPattern.test(routingText);
    if (grouped.has(capability) && (pattern.test(routingText) || transcriptDiscovery)) {
      selected.add(capability);
      reasons.push(`${capability}:request`);
    }
  }

  for (const [capability, entries] of grouped) {
    if (selected.has(capability) || !capabilityAliasMatches(entries, routingText)) continue;
    selected.add(capability);
    reasons.push(`${capability}:declared-alias`);
  }

  for (const capability of grouped.keys()) {
    if (!capability.startsWith("integration:")) continue;
    const provider = capability.slice("integration:".length);
    if (integrationAliases(provider).test(routingText) || capabilityAliasMatches(grouped.get(capability) ?? [], routingText)) {
      selected.add(capability);
      reasons.push(`${capability}:request`);
    }
  }

  const explicitlySelectedIntegration = [...selected].some((capability) => capability.startsWith("integration:"));
  const clearlyToolFreeCurrentRequest = greetingPattern.test(currentText)
    || (toolFreePattern.test(currentText) && !personalActionPattern.test(currentText));
  if (recentConversation.length > 0 && !explicitlySelectedIntegration && !clearlyToolFreeCurrentRequest) {
    for (const capability of previousCapabilities) {
      if (!capability.startsWith("integration:") || !grouped.has(capability)) continue;
      selected.add(capability);
      reasons.push(`${capability}:active-scope`);
    }
  }

  const attachmentRoute = attachmentCapabilities(attachment, grouped);
  for (const capability of attachmentRoute.capabilities) {
    if (grouped.has(capability)) selected.add(capability);
    reasons.push(`${capability}:attachment`);
  }

  if (followsPriorTurn) {
    for (const capability of previousCapabilities) {
      if (grouped.has(capability)) selected.add(capability);
    }
    if (previousCapabilities.length) reasons.push("prior-capabilities:continuation");
  }

  const meaningfulSelections = [...selected]
    .filter((capability) => !["profile", "files", "database"].includes(capability));
  const clearlyToolFree = clearlyToolFreeCurrentRequest;
  const fallbackAll = grouped.has("unclassified");

  if (fallbackAll) {
    for (const capability of grouped.keys()) selected.add(capability);
    reasons.push("fallback:unclassified-tools");
  } else if (attachmentRoute.uncertain) {
    reasons.push("catalog:uncertain-attachment");
  } else if (meaningfulSelections.length === 0 && explicitHats.length > 0) {
    reasons.push("catalog:explicit-hat-unavailable");
  } else if (meaningfulSelections.length === 0 && !clearlyToolFree) {
    reasons.push("catalog:ambiguous-request");
  } else if (meaningfulSelections.length === 0) {
    reasons.push("core:tool-free-request");
  }

  const dependentToolNames = new Set();
  for (const capability of selected) {
    const manifest = grouped.get(capability)?.find(({ capability: item }) => item)?.capability;
    for (const toolName of manifest?.dependentTools ?? []) dependentToolNames.add(toolName);
  }
  if (selected.has("email") && !grouped.get("email")?.some(({ capability }) => capability)) {
    dependentToolNames.add("contact_lookup_batch");
  }
  const selectedTools = tools.filter((tool) => (
    selected.has(capabilityForTool(tool))
    || dependentToolNames.has(tool.name)
    || isExecutionInfrastructureTool(tool)
  ));
  return {
    tools: selectedTools,
    capabilities: [...selected].sort(),
    reasons,
    dependentTools: [...dependentToolNames].filter((name) => selectedTools.some((tool) => tool.name === name)),
    fallbackAll,
    followsPriorTurn,
    availableToolCount: tools.length,
  };
}

function capabilitySummary(capability, tools) {
  if (capability === "web" && !tools.some(({ name }) => name === "web_search")) {
    return "Read specific user-supplied public pages; public web search is not authorized for this request.";
  }
  const declared = tools.find(({ capability: manifest }) => manifest)?.capability?.summary;
  if (declared) return declared;
  if (capability.startsWith("integration:")) {
    const provider = capability.slice("integration:".length);
    return `${provider} connected integration.`;
  }
  return capabilitySummaries.get(capability) ?? `${capability} application capability.`;
}

function toolCatalogEntry(tool) {
  const description = catalogToolDescription(tool);
  const objectRoles = [...new Map(
    (tool.metadata?.["agent-slayer/object-input-bindings"]?.bindings ?? [])
      .map((binding) => {
        const role = binding.role ?? "subject";
        return [`${role}\n${binding.objectType}`, { role, objectType: binding.objectType }];
      })
      .filter(([, { role }]) => role !== "subject"),
  ).values()];
  return {
    name: tool.name,
    title: tool.title ?? null,
    summary: description.summary,
    ...(objectRoles.length ? { objectRoles } : {}),
    ...(description.operations ? { operations: description.operations } : {}),
    ...(description.status === "validated" ? {} : { descriptionStatus: description.status }),
  };
}

function objectCatalogEntry(type, readTool, resource = null) {
  return {
    id: type.id,
    title: type.title,
    summary: type.summary,
    ...(type.aliases?.length ? { aliases: type.aliases } : {}),
    identity: { field: type.identity.field },
    reference: { field: type.reference.field },
    display: { field: type.display.field },
    readTool,
    ...(resource ? {
      management: resource.management,
      ...(resource.reason ? { lifecycleReason: resource.reason } : {}),
      ...(resource.operations ? { operations: resource.operations } : {}),
    } : {}),
  };
}

export function requestCapabilityCatalog(tools) {
  const grouped = new Map();
  for (const tool of tools) {
    const capability = capabilityForTool(tool);
    if (capability === "orchestration") continue;
    const entries = grouped.get(capability) ?? [];
    entries.push(tool);
    grouped.set(capability, entries);
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([capability, entries]) => {
      const manifest = entries.find(({ capability: declared }) => declared)?.capability;
      const resources = manifest?.resources ?? [];
      const resourcesById = new Map(resources.map((resource) => [resource.id, resource]));
      return {
        capability,
        title: manifest?.title ?? capability,
        summary: capabilitySummary(capability, entries),
        aliases: manifest?.aliases ?? [],
        tools: entries.map(toolCatalogEntry),
        objectTypes: entries.flatMap((tool) => (
          tool.metadata?.[objectDescriptionMetadataKey]?.types?.map((type) => (
            objectCatalogEntry(type, tool.name, resourcesById.get(type.id))
          )) ?? []
        )),
        relationships: resources.filter(({ kind }) => kind === "relationship"),
        contextViews: manifest?.contextViews ?? [],
      };
    });
}

export function capabilityRequestDefinition(capabilities) {
  const allowed = [...new Set(capabilities)].sort();
  if (allowed.length === 0) return null;
  return {
    name: "request_capabilities",
    title: "Request capability schemas",
    description: "Request exact schemas for one or more additional capability families when the current callable tools are insufficient. Prefer calling this before dependent actions, but it may be called after a read or other domain tool when that result reveals another capability is needed. After a successful request, Agent Slayer continues the same user request with those tools and prior same-request receipts loaded; do not ask the user to retry or treat this call itself as completing the task.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        capabilities: {
          type: "array",
          minItems: 1,
          maxItems: Math.min(8, allowed.length),
          uniqueItems: true,
          items: { type: "string", enum: allowed },
        },
      },
      required: ["capabilities"],
    },
    strict: true,
    source: "local",
    upstreamName: null,
    annotations: { readOnlyHint: true, destructiveHint: false },
    metadata: {
      [toolDescriptionMetadataKey]: defineToolDescription({
        summary: "Load exact schemas for additional connected capability families when the current callable set is insufficient; this performs no domain action.",
        actionClasses: ["EXECUTE"],
        effectClassifications: ["READ-ONLY"],
      }),
    },
  };
}

function overrideSelection(tools, capabilities) {
  const selected = [...new Set(capabilities)].filter((capability) => typeof capability === "string" && capability);
  const selectedSet = new Set(selected);
  const dependentToolNames = new Set();
  for (const capability of selectedSet) {
    const manifest = tools.find((tool) => capabilityForTool(tool) === capability && tool.capability)?.capability;
    for (const toolName of manifest?.dependentTools ?? []) dependentToolNames.add(toolName);
  }
  if (selectedSet.has("email") && !tools.some((tool) => capabilityForTool(tool) === "email" && tool.capability)) {
    dependentToolNames.add("contact_lookup_batch");
  }
  const selectedTools = tools.filter((tool) => (
    selectedSet.has(capabilityForTool(tool))
    || dependentToolNames.has(tool.name)
    || isExecutionInfrastructureTool(tool)
  ));
  if (selected.length > 0 && selectedTools.every((tool) =>
    isExecutionInfrastructureTool(tool) && !selectedSet.has(capabilityForTool(tool)))) {
    throw new Error(`Capability override has no callable tools: ${selected.join(", ")}`);
  }
  return {
    tools: selectedTools,
    capabilities: selected.sort(),
    reasons: selected.map((capability) => `${capability}:application-override`),
    dependentTools: [...dependentToolNames].filter((name) => selectedTools.some((tool) => tool.name === name)),
    fallbackAll: false,
    followsPriorTurn: false,
    availableToolCount: tools.length,
  };
}

function requestToolsDefinition(tools) {
  const allowed = tools.map(({ name }) => name).sort();
  if (allowed.length === 0) return null;
  return {
    name: "request_tools",
    title: "Request tool schemas",
    description: "Request exact schemas for one or more additional tools inside the accepted capability families. Use this only when the current exact tools cannot finish the request. Agent Slayer will continue the same execution with earlier receipts preserved; this call does not perform the requested domain action.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        tools: {
          type: "array",
          minItems: 1,
          maxItems: Math.min(8, allowed.length),
          uniqueItems: true,
          items: { type: "string", enum: allowed },
        },
      },
      required: ["tools"],
    },
    strict: true,
    source: "local",
    upstreamName: null,
    annotations: { readOnlyHint: true, destructiveHint: false },
    metadata: {
      [toolDescriptionMetadataKey]: defineToolDescription({
        summary: "Load exact schemas for additional tools inside accepted capability families when the current callable set is insufficient; this performs no domain action.",
        actionClasses: ["EXECUTE"],
        effectClassifications: ["READ-ONLY"],
      }),
    },
  };
}

function exactSelectedToolSelection(tools, capabilities, requestedToolNames) {
  const capabilitySelection = overrideSelection(tools, capabilities);
  const allowedByName = new Map(capabilitySelection.tools.map((tool) => [tool.name, tool]));
  const allByName = new Map(tools.map((tool) => [tool.name, tool]));
  const requested = [...new Set(requestedToolNames)];
  const unavailable = requested.filter((name) => !allowedByName.has(name));
  if (unavailable.length) {
    throw new Error(`Selected tool is outside the accepted capabilities or unavailable: ${unavailable.join(", ")}`);
  }
  const requestedSet = new Set([
    ...requested,
    ...capabilitySelection.dependentTools,
    ...capabilitySelection.tools.filter(isExecutionInfrastructureTool).map(({ name }) => name),
  ]);
  // Artifact consumers own the requirement to receive an uploaded artifact,
  // but the host owns its mechanical preparation and transfer. Pull those
  // dependencies in deterministically instead of requiring the model to know
  // which provider wrapper or local serializer happens to implement them.
  for (const name of [...requestedSet]) {
    const selected = allByName.get(name);
    const selectedUpload = selected?.metadata?.[artifactUploadMetadataKey];
    let upload = selected;
    if (selectedUpload?.consumerTool) {
      const consumer = tools.find((candidate) => (
        candidate.source === selected.source && candidate.upstreamName === selectedUpload.consumerTool
      ));
      if (consumer) requestedSet.add(consumer.name);
    } else {
      upload = tools.find((candidate) => (
        candidate.source === selected?.source
        && candidate.metadata?.[artifactUploadMetadataKey]?.consumerTool === selected?.upstreamName
      ));
      if (!upload) continue;
      requestedSet.add(upload.name);
    }
    if (allByName.has("file_get")) requestedSet.add("file_get");
    if (upload.inputSchema?.properties?.temporary_part && allByName.has("file_jsonl_partition")) {
      requestedSet.add("file_jsonl_partition");
    }
    const acceptedMediaTypes = upload.metadata?.[artifactUploadMetadataKey]?.acceptedMediaTypes ?? [];
    if (acceptedMediaTypes.some((mediaType) => jsonLinesMediaTypes.has(String(mediaType).toLowerCase()))) {
      if (allByName.has("file_jsonl_create")) requestedSet.add("file_jsonl_create");
    }
  }
  if (requestedSet.has("file_jsonl_partition")) {
    if (allByName.has("file_get")) requestedSet.add("file_get");
    if (allByName.has("file_text_search")) requestedSet.add("file_text_search");
  }
  const selectedTools = tools.filter(({ name }) => requestedSet.has(name));
  const deferredTools = capabilitySelection.tools.filter(({ name }) => !requestedSet.has(name));
  return {
    ...capabilitySelection,
    tools: selectedTools,
    reasons: [
      ...capabilitySelection.reasons,
      ...requested.map((name) => `${name}:tool-selection`),
    ],
    deferredTools,
  };
}

function explicitHatInstructions(explicitHats, groupedTools) {
  if (explicitHats.length === 0) return "";
  const lines = [
    "# Hats explicitly spoken by the user",
    "Only the hats listed below were explicitly invoked. Do not infer, invent, or label any other active hat. Ordinary capability selection still applies to the rest of the exact user request.",
    "A spoken hat identifies the role or destination for the relevant part of the request; it does not restrict use of supporting tools. When several hats were spoken, honor them in the order shown and complete the corresponding work in that order when dependencies require it.",
  ];
  for (const [index, hat] of explicitHats.entries()) {
    const available = (groupedTools.get(hat.capability) ?? []).length > 0;
    lines.push(`${index + 1}. ${hat.label} (${hat.capability}) — ${available ? "callable" : "not currently backed by a callable tool family"}. ${hat.description}`);
  }
  if (explicitHats.some((hat) => (groupedTools.get(hat.capability) ?? []).length === 0)) {
    lines.push("Do not silently substitute a different destination for an explicitly spoken hat whose tool family is unavailable.");
  }
  return lines.join("\n");
}

function ambiguousHatInstructions(selection, hatCatalog) {
  if (!hatCatalog || !selection.reasons.includes("catalog:ambiguous-request")) return "";
  return [
    "# Ambiguous destination",
    "If the available request and context do not resolve the intended destination, ask with this consistent teaching pattern:",
    "I wasn't sure which one you meant—say ‘as my [hat]’ to point me at it. For example: ‘Time v3 Agent, as my email, send John the notes.’",
  ].join("\n");
}

export class RequestCompiler {
  constructor({
    hatCatalog = null, capabilityManifest = null,
  } = {}) {
    this.hatCatalog = hatCatalog;
    this.capabilityManifest = capabilityManifest;
  }

  async #instruction(capability, tools = []) {
    const configured = this.capabilityManifest?.(capability);
    const embedded = tools.find(({ capability: item }) => item)?.capability;
    const manifest = configured ?? (embedded?.guidance ? embedded : null)
      ?? nativeCapabilityManifest(capability);
    return manifest?.guidance ?? null;
  }

  async compile(input) {
    const tools = requestScopedTools(input.tools, input.text);
    const explicitHats = this.hatCatalog?.explicitHats(input.text) ?? [];
    const expanding = Array.isArray(input.capabilityOverride);
    const exactToolSelection = expanding && Array.isArray(input.selectedToolNames);
    const selection = exactToolSelection
      ? exactSelectedToolSelection(tools, input.capabilityOverride, input.selectedToolNames)
      : expanding
      ? overrideSelection(tools, input.capabilityOverride)
      : selectRequestCapabilities({ ...input, tools, explicitHats });
    const grouped = new Map();
    for (const tool of tools) {
      const capability = capabilityForTool(tool);
      const entries = grouped.get(capability) ?? [];
      entries.push(tool);
      grouped.set(capability, entries);
    }
    const deferredCapabilities = (expanding && input.allowCapabilityExpansion !== true)
      || selection.fallbackAll
      || selection.reasons.includes("core:tool-free-request")
      ? []
      : [...grouped.keys()]
        .filter((capability) => (
          capability !== "unclassified"
          && capability !== "orchestration"
          && !explicitSelectionOnlyCapabilities.has(capability)
          && !selection.capabilities.includes(capability)
        ))
        .sort();
    const requestCapabilities = capabilityRequestDefinition(deferredCapabilities);
    const deferredTools = exactToolSelection ? selection.deferredTools : [];
    const requestTools = input.allowToolExpansion === true
      ? requestToolsDefinition(deferredTools)
      : null;
    const fragments = (await Promise.all(selection.capabilities.map(async (capability) => ({
      capability,
      text: await this.#instruction(capability, grouped.get(capability) ?? []),
    })))).filter(({ text }) => text);
    const guidance = fragments.length
      ? ["# Active capability guidance", ...fragments.map(({ capability, text }) => `\n## ${capability}\n${text}`)].join("\n")
      : "";
    const referenceSetGuidance = selection.tools.some(isExecutionInfrastructureTool)
      ? [
          "# Reusable object sets and relationships",
          "When tool-backed analysis derives an exact reusable membership or pairing that did not exist at orientation, call `reference_set_record` after every member or endpoint has a verified stable reference. Preserve directed edges literally and declare each endpoint type. This records conversational reference context only; it does not create or change provider-domain relationships and does not violate an instruction to make no domain changes.",
        ].join("\n")
      : "";
    const catalog = deferredCapabilities.length
      ? [
          "# Additional available capabilities",
          "These capability families are connected but their exact tool schemas are deferred. If one may be needed, call `request_capabilities` before claiming it is unavailable.",
          ...deferredCapabilities.map((capability) => `- ${capability}: ${capabilitySummary(capability, grouped.get(capability) ?? [])}`),
        ].join("\n")
      : "";
    const toolCatalog = deferredTools.length
      ? [
          "# Additional tools inside the accepted capability families",
          "These provider-published tools are not currently callable because their exact schemas were intentionally deferred. If execution evidence shows that one is needed, call `request_tools`; Agent Slayer will continue this same execution with only those additional exact schemas and prior receipts.",
          ...deferredTools.map((tool) => (
            `- ${tool.name}${tool.title ? ` (${tool.title})` : ""}: ${toolCatalogEntry(tool).summary}`
          )),
        ].join("\n")
      : "";
    return {
      ...selection,
      tools: [
        ...selection.tools,
        ...(requestTools ? [requestTools] : []),
        ...(requestCapabilities ? [requestCapabilities] : []),
      ],
      instructions: [
        explicitHatInstructions(explicitHats, grouped),
        ambiguousHatInstructions(selection, this.hatCatalog),
        referenceSetGuidance,
        guidance,
        toolCatalog,
        catalog,
      ].filter(Boolean).join("\n\n"),
      explicitHats: explicitHats.map(({ id, label, icon, capability, spokenAs, index }) => ({
        id, label, icon, capability, spokenAs, index,
        available: (grouped.get(capability) ?? []).length > 0,
      })),
      instructionCapabilities: fragments.map(({ capability }) => capability),
      deferredCapabilities,
      deferredTools: deferredTools.map(toolCatalogEntry),
      capabilityCatalog: deferredCapabilities.map((capability) => ({
        capability,
        summary: capabilitySummary(capability, grouped.get(capability) ?? []),
      })),
    };
  }
}

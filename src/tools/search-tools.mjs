import { nativeExactObjectTypes } from "../native-object-search.mjs";
import { recordedReferenceSets } from "../reference-sets.mjs";

const toolDescriptions = Object.freeze({
  "global_search": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Search selected native domains by text or look up exact first-class objects by typed ID.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "reference_set_record": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Preserve an exact named set of currently verified objects or directed relationships for later conversational reference.",
    "actionClasses": ["UPDATE"],
    "effectClassifications": ["MUTATING"]
  },
});
export function registerSearchTools(registry, searchCoordinator) {
  registry = registry.withCapability?.("search", toolDescriptions) ?? registry;
  const scopes = searchCoordinator.listProviders().map(({ id }) => id);
  registry.register({
    name: "global_search",
    description: "Search application-owned data. When a user or a relationship result supplies an exact native ID, use exact_objects with its domain-qualified type and integer ID. That path performs direct primary-key reads and returns the live object or not_found for each input. Exact contact results include their email addresses. Use query and scopes for text discovery. Use this for broad requests such as finding everything related to a person or topic. The transcripts scope returns timed speech passages from Library recordings. Combine it with content or other scopes as needed. Use transcript_filters with transcripts to include a saved tag brief, restrict recordings by source tag, or choose a Library group. Domain providers report the match mode and completeness. This tool is read-only.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...(searchCoordinator.listProviders({ includeInternal: true }).some(({ id }) => id === "objects") && {
          exact_objects: {
            type: "array", minItems: 1, maxItems: 20, uniqueItems: true,
            description: "Use when an object ID is already known, including an ID returned on a relationship. Supply the actual object type and numeric native ID. Omit the text-search fields in this mode.",
            items: {
              type: "object", additionalProperties: false,
              properties: {
                object_type: { type: "string", enum: nativeExactObjectTypes },
                object_id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
              },
              required: ["object_type", "object_id"],
            },
          },
        }),
        query: { type: "string", minLength: 1, maxLength: 500 },
        scopes: {
          type: "array", minItems: 1, maxItems: scopes.length, uniqueItems: true,
          items: { type: "string", enum: scopes },
        },
        match_mode: { type: "string", enum: ["terms", "phrase", "near"] },
        max_distance: { type: "integer", minimum: 1, maximum: 50 },
        context_tokens: { type: "integer", minimum: 5, maximum: 64 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        ...(scopes.includes("transcripts") && { transcript_filters: {
          type: "object", additionalProperties: false,
          properties: {
            match_tag: { type: "string", maxLength: 255, description: "Saved tag label or slug whose keywords supply matching terms." },
            source_tag: { type: "string", maxLength: 255, description: "Tag that recordings must carry, such as Livestream." },
            group_id: { type: "integer", minimum: 1, description: "Limit to one Library group." },
          },
        } }),
      },
      required: [],
    },
    async execute({
      query, scopes: selectedScopes, match_mode: mode, max_distance: maxDistance,
      context_tokens: contextTokens, limit, transcript_filters: transcriptFilters, exact_objects: exactObjects,
    }) {
      if (exactObjects !== undefined) {
        if ([query, selectedScopes, mode, maxDistance, contextTokens, limit, transcriptFilters]
          .some((value) => value !== undefined)) {
          throw Object.assign(new Error("Use exact_objects by itself for an exact lookup."), { statusCode: 400 });
        }
        return searchCoordinator.search({ exactObjects });
      }
      if (!query || !selectedScopes) {
        throw Object.assign(new Error("Supply query and scopes for text search."), { statusCode: 400 });
      }
      if (transcriptFilters && !selectedScopes.includes("transcripts")) {
        throw Object.assign(new Error("Select the transcripts scope to use transcript filters."), { statusCode: 400 });
      }
      return searchCoordinator.search({
        query,
        scopes: selectedScopes,
        mode,
        maxDistance,
        contextTokens,
        limit,
        ...(transcriptFilters && { options: { transcripts: {
          matchTag: transcriptFilters.match_tag,
          sourceTag: transcriptFilters.source_tag,
          groupId: transcriptFilters.group_id,
        } } }),
      });
    },
  });
  registry.register({
    name: "reference_set_record",
    description: "Record exact sets derived during this request so later conversation can refer to them without reconstructing membership or pairings from prose. Every member and every relationship endpoint must already be a verified stable object reference returned in this request or supplied in its accepted core. A relationship set is directed: preserve each from_ref → to_ref pair exactly, declare the actual domain type at each endpoint, and never submit two independent endpoint lists.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        object_sets: {
          type: "array", maxItems: 20,
          items: {
            type: "object", additionalProperties: false,
            properties: {
              display: { type: "string", minLength: 1, maxLength: 500 },
              member_refs: {
                type: "array", minItems: 1, maxItems: 500, uniqueItems: true,
                items: { type: "string", minLength: 1, maxLength: 1000 },
              },
            },
            required: ["display", "member_refs"],
          },
        },
        relationship_sets: {
          type: "array", maxItems: 20,
          items: {
            type: "object", additionalProperties: false,
            properties: {
              display: { type: "string", minLength: 1, maxLength: 500 },
              relationship_type: { type: "string", pattern: "^[a-z][a-z0-9_.:-]{0,199}$" },
              from_type: { type: "string", minLength: 1, maxLength: 200 },
              to_type: { type: "string", minLength: 1, maxLength: 200 },
              edges: {
                type: "array", minItems: 1, maxItems: 500,
                items: {
                  type: "object", additionalProperties: false,
                  properties: {
                    from_ref: { type: "string", minLength: 1, maxLength: 1000 },
                    to_ref: { type: "string", minLength: 1, maxLength: 1000 },
                  },
                  required: ["from_ref", "to_ref"],
                },
              },
            },
            required: ["display", "relationship_type", "from_type", "to_type", "edges"],
          },
        },
      },
      required: ["object_sets", "relationship_sets"],
    },
    async execute({ object_sets: objectSets, relationship_sets: relationshipSets }, context) {
      const referenceSets = recordedReferenceSets({
        requestId: context.requestId,
        availableObjectReferences: context.verifiedObjectReferences,
        objectSets: objectSets.map(({ display, member_refs: memberRefs }) => ({ display, memberRefs })),
        relationshipSets: relationshipSets.map((set) => ({
          display: set.display,
          relationshipType: set.relationship_type,
          fromType: set.from_type,
          toType: set.to_type,
          edges: set.edges.map(({ from_ref: fromRef, to_ref: toRef }) => ({ fromRef, toRef })),
        })),
      });
      return { recorded_count: referenceSets.length, referenceSets };
    },
  });
}

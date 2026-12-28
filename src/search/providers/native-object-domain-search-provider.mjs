export function nativeObjectHit(provider, object) {
  return {
    provider,
    kind: object.type,
    id: String(object.id),
    ref: object.ref,
    objectType: object.domainType,
    source: object.source,
    title: object.title,
    snippet: object.detail || null,
    matchedFields: object.matchedOn ?? [],
    occurredAtUtc: object.fields?.occurred_at_utc ?? null,
    actionRef: {
      type: object.domainType,
      source: object.source,
      id: object.id,
      ref: object.ref,
      ...(object.sequence != null ? { sequence: object.sequence } : {}),
    },
    object,
  };
}

export class NativeObjectDomainSearchProvider {
  constructor({ id, description, organizer, domainTypes = null, global = true }) {
    this.id = id;
    this.description = description;
    this.organizer = organizer;
    this.domainTypes = domainTypes;
    this.global = global;
    this.capabilities = { phrase: false, proximity: false, snippets: false };
  }

  lookupExact(lookups) {
    return this.organizer.lookupNativeObjects(lookups);
  }

  async search({ query, mode, limit, options = {}, signal }) {
    const requestedDomainTypes = options.domainTypes ?? this.domainTypes;
    const boundedLimit = Math.min(48, limit);
    const titlesOnly = this.id === "objects" && options.titlesOnly === true;
    const native = titlesOnly ? await this.organizer.searchNativeObjectTitles({
      query, limit: boundedLimit, domainTypes: requestedDomainTypes, signal,
    }) : this.organizer.searchNativeObjects({
      query,
      limit: boundedLimit,
      ...(options.tolerateNameTypos ? { tolerateNameTypos: true } : {}),
      ...(options.requestLookup ? { requestLookup: true } : {}),
      ...(requestedDomainTypes ? { domainTypes: requestedDomainTypes } : {}),
    });
    const hasMore = titlesOnly ? !native.complete : native.objects.length === boundedLimit;
    return {
      native,
      matchMode: "terms",
      exhaustive: !hasMore,
      hasMore,
      warnings: [
        ...(mode === "terms" ? [] : [
          `${this.description} does not support ${mode} matching; deterministic lexical matching was used.`,
        ]),
        ...(limit > 48 ? ["Native object discovery is bounded to 48 results per source."] : []),
      ],
      hits: native.objects.map((object) => nativeObjectHit(this.id, object)),
    };
  }
}


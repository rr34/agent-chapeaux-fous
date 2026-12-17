export function objectTitleTerms(text) {
  return String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function objectTitleId(query) {
  const id = Number(query);
  return /^[1-9]\d*$/u.test(query) && Number.isSafeInteger(id) ? id : null;
}

export function matchingObjectTitles(objects, query, limit) {
  const terms = objectTitleTerms(query).slice(0, 8);
  if (!terms.length) return [];
  const phrase = terms.join(" ");
  const id = objectTitleId(query.trim());
  return objects.flatMap((object) => {
    if (id != null) return object.id === id ? [{ object, rank: 0 }] : [];
    const words = objectTitleTerms(object.title);
    const title = words.join(" ");
    if (title === phrase) return [{ object, rank: 1 }];
    if (!terms.every((term) => words.some((word) => word.includes(term)))) return [];
    const prefixMatch = terms.every((term) => words.some((word) => word.startsWith(term)));
    return [{ object, rank: prefixMatch ? 2 : 3 }];
  }).sort((left, right) => left.rank - right.rank
    || left.object.title.localeCompare(right.object.title)
    || left.object.ref.localeCompare(right.object.ref))
    .slice(0, limit).map(({ object }) => object);
}

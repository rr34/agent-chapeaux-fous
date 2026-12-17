export function objectTitleTerms(text) {
  return String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function objectTitleSequence(query) {
  const text = query.trim();
  const match = /(?:^|\s)#([1-9]\d*)(?=\s|$)/u.exec(text)
    ?? /^([1-9]\d*)(?=\s|$)/u.exec(text)
    ?? /\s([1-9]\d*)$/u.exec(text);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return null;
  const qualifier = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.trim();
  return {
    number: Number(match[1]),
    terms: objectTitleTerms(qualifier).slice(0, 8),
    sequenceOnly: match[0].includes("#") || !qualifier,
  };
}

export function matchingObjectTitles(objects, query, limit) {
  const terms = objectTitleTerms(query).slice(0, 8);
  if (!terms.length) return [];
  const phrase = terms.join(" ");
  const sequence = objectTitleSequence(query);
  return objects.flatMap((object) => {
    const words = objectTitleTerms(object.title);
    if (sequence && object.sequence === sequence.number) {
      const scopedWords = [...objectTitleTerms(object.groupName), ...words];
      if (sequence.terms.every((term) => scopedWords.some((word) => word.includes(term)))) {
        return [{ object, rank: 0 }];
      }
    }
    if (sequence?.sequenceOnly) return [];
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

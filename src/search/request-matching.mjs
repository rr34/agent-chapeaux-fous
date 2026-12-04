const requestWords = new Set([
  "a", "an", "and", "at", "both", "call", "can", "change", "could", "do", "entries", "entry", "find", "for",
  "from", "in", "is", "log", "logs", "me", "minutes", "morning", "move", "my", "of", "on",
  "please", "record", "seconds", "send", "show", "the", "these", "this", "those", "three", "times",
  "to", "today", "tomorrow", "two", "update", "what", "with", "would", "yesterday", "you",
]);

function searchWords(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function requestMatchTerms(query) {
  const words = searchWords(query);
  if (words.length === 1) return words;
  return [...new Set(words.filter((word) => (
    word.length >= 2 && /\p{L}/u.test(word) && !requestWords.has(word)
  )))].slice(0, 8);
}

export function rankRequestMatch({ query, terms, fields }) {
  const queryPhrase = searchWords(query).join(" ");
  const titleWords = searchWords(fields[0][1]);
  const titlePhrase = titleWords.join(" ");
  const matchedFields = [];
  let score = 0;
  for (const [label, value, weight] of fields) {
    const words = new Set(searchWords(value));
    const hits = terms.filter((term) => words.has(term));
    if (hits.length >= 2 || (hits.length === 1 && hits[0].length >= 4 && weight >= 3)) {
      matchedFields.push(label);
      score += weight * hits.length;
    }
  }
  const distinctiveTitle = titleWords.length >= 2 || titlePhrase.length >= 4;
  const fullTitleMatches = titlePhrase === queryPhrase
    || (terms.length === 1 && titlePhrase === terms[0])
    || (distinctiveTitle && ` ${queryPhrase} `.includes(` ${titlePhrase} `));
  if (titlePhrase && fullTitleMatches) {
    if (!matchedFields.includes(fields[0][0])) matchedFields.push(fields[0][0]);
    score += 30;
  }
  return { score, matchedFields };
}

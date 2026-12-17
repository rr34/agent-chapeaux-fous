export function sequencedTitle(title, sequence) {
  const digits = String(sequence ?? "").trim().replace(/^#\s*/u, "");
  if (!/^[1-9]\d*$/u.test(digits) || !Number.isSafeInteger(Number(digits))) return title;
  const prefix = `#${digits} `;
  return title.startsWith(prefix) ? title : `${prefix}${title}`;
}

export function mentionSequence(mention) {
  return /^@#([1-9]\d*) /u.exec(mention)?.[1];
}

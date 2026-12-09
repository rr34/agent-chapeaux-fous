export function showInTranscript(panel: HTMLElement | null, target: HTMLElement | null) {
  if (!panel || !target) return;
  const box = panel.getBoundingClientRect();
  const item = target.getBoundingClientRect();
  if (item.top < box.top || item.bottom > box.bottom) panel.scrollTop += item.top - box.top - box.height * 0.35;
}

export function playbackTextIndex(entries: { time: number; index: number }[], position: number) {
  let left = 0;
  let right = entries.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (entries[middle].time <= position) left = middle + 1;
    else right = middle;
  }
  return entries[left - 1]?.index ?? -1;
}

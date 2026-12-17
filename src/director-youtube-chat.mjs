export function readDirectorYouTubeChat(source) {
  if (!source.includes('"replayChatItemAction"')) return null;
  const messages = [];
  const seen = new Set();
  let replay = false;
  for (const [index, line] of source.replace(/^\uFEFF/u, "").split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { return null; }
    const action = row?.replayChatItemAction;
    if (!Array.isArray(action?.actions)) continue;
    replay = true;
    const offset = action.videoOffsetTimeMsec;
    if (!/^-?\d+$/u.test(offset ?? "")) continue;
    const recordingMs = Number(offset);
    if (!Number.isSafeInteger(recordingMs)) continue;
    for (const entry of action.actions) {
      const item = entry?.addChatItemAction?.item;
      const message = item?.liveChatTextMessageRenderer ?? item?.liveChatPaidMessageRenderer;
      if (!Array.isArray(message?.message?.runs) || seen.has(message.id)) continue;
      const text = message.message.runs.map((run) =>
        run?.text ?? run?.emoji?.shortcuts?.[0] ?? run?.emoji?.emojiId ?? "").join("").trim();
      if (!text) continue;
      if (message.id) seen.add(message.id);
      messages.push({ text, sender: message.authorName?.simpleText, line: index + 1, recordingMs });
    }
  }
  return replay ? messages : null;
}

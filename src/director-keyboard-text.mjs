import { createHash } from "node:crypto";

export const keyboardWindowEvents = new Set(["window_initial", "window_change", "window_focus_change", "window_title_change"]);

export function keyboardEntryEdit(entry, text) {
  return { id: entry.id, startUs: entry.startUs, endUs: entry.endUs,
    sourceHash: createHash("sha256").update(entry.text).digest("hex"), text };
}

function correctedKeyTimes(entry, text) {
  const original = Array.from(entry.text);
  const edited = Array.from(text);
  let prefix = 0;
  while (prefix < original.length && prefix < edited.length && original[prefix] === edited[prefix]) prefix++;
  let suffix = 0;
  while (prefix + suffix < original.length && prefix + suffix < edited.length
    && original.at(-suffix - 1) === edited.at(-suffix - 1)) suffix++;
  const times = entry.keyTimes.slice(0, prefix);
  const changed = edited.length - prefix - suffix;
  const start = entry.keyTimes[prefix] ?? times.at(-1) ?? entry.startUs;
  const end = entry.keyTimes[original.length - suffix - 1] ?? start;
  for (let index = 0; index < changed; index++) {
    times.push(Math.round(start + Math.max(0, end - start) * index / Math.max(1, changed - 1)));
  }
  if (suffix) times.push(...entry.keyTimes.slice(-suffix));
  return times;
}

function keyboardEntryKey({ id, startUs, endUs }) {
  return `${id}:${startUs}:${endUs}`;
}

export function applyKeyboardTextEdits(entries, edits = []) {
  if (!edits.length) return entries;
  const byEntry = new Map(edits.map((edit) => [keyboardEntryKey(edit), edit]));
  return entries.map((entry) => {
    const edit = byEntry.get(keyboardEntryKey(entry));
    if (edit && edit.sourceHash === keyboardEntryEdit(entry, "").sourceHash) {
      return { ...entry, text: edit.text, edited: true,
        ...(entry.keyTimes && { keyTimes: correctedKeyTimes(entry, edit.text) }),
        ...(entry.replay && { replay: [] }) };
    }
    // Privacy and raw-event edits can split a corrected entry. Keep overlapping
    // text out of exports until the new reconstruction has been reviewed.
    if (edits.some(({ startUs, endUs }) => startUs === entry.startUs || startUs < entry.endUs && endUs > entry.startUs)) {
      return { ...entry, text: "", edited: true, ...(entry.keyTimes && { keyTimes: [] }),
        ...(entry.replay && { replay: [] }) };
    }
    return entry;
  });
}

const shiftKeys = new Set([0x10, 0xa0, 0xa1]);
const controlKeys = new Set([0x11, 0xa2, 0xa3]);
const altKeys = new Set([0x12, 0xa4, 0xa5]);
const modifiers = new Set([...shiftKeys, ...controlKeys, ...altKeys, 0x5b, 0x5c]);
const punctuation = new Map([
  [0xba, ";:"], [0xbb, "=+"], [0xbc, ",<"], [0xbd, "-_"], [0xbe, ".>"], [0xbf, "/?"],
  [0xc0, "`~"], [0xdb, "[{"], [0xdc, "\\|"], [0xdd, "]}"], [0xde, "'\""],
]);

function usCharacter(key, shifted, caps) {
  if (key >= 0x41 && key <= 0x5a) {
    const letter = String.fromCharCode(key);
    return shifted !== caps ? letter : letter.toLowerCase();
  }
  if (key >= 0x30 && key <= 0x39) return shifted ? ")!@#$%^&*("[key - 0x30] : String.fromCharCode(key);
  if (key >= 0x60 && key <= 0x69) return String(key - 0x60);
  if (key === 0x20) return " ";
  if (key >= 0x6a && key <= 0x6f) return ["*", "+", null, "-", ".", "/"][key - 0x6a];
  return punctuation.get(key)?.[Number(shifted)] ?? null;
}

function wordCaret(text, caret, left) {
  const word = /[\p{L}\p{M}\p{N}_]/u;
  if (left) {
    while (caret > 0 && !word.test(text[caret - 1])) caret--;
    while (caret > 0 && word.test(text[caret - 1])) caret--;
  } else {
    while (caret < text.length && word.test(text[caret])) caret++;
    while (caret < text.length && !word.test(text[caret])) caret++;
  }
  return caret;
}

function terminalWindow(window) {
  return /^(windowsterminal|openconsole|conhost|wt|cmd|powershell|pwsh|mintty|bash|wsl|wezterm-gui|alacritty)(\.exe)?$/iu
    .test(window.app ?? "") || (!window.app
      && /^(windows terminal|windows powershell|command prompt|git bash)$/iu.test(window.title ?? ""));
}

export function reconstructKeyboardText(events, { includeTiming = false, includeReplay = false } = {}) {
  // Clipboard reads may have reached disk after newer keys. Keep source order for ties.
  events.sort((left, right) => left.elapsedUs - right.elapsedUs || left.line - right.line);
  const entries = [];
  const terminalHistory = [];
  const held = new Set();
  let caps = false;
  let window = null;
  let windowHandle = null;
  let terminal = false;
  let history = null;
  let clipboard = null;
  let overlap = false;
  const clipboardTimes = new Set(events.filter(({ type }) => type === "clipboard_initial" || type === "clipboard_change")
    .map(({ elapsedUs }) => elapsedUs));
  let entry = null;
  let text = [];
  let keyTimes = [];
  let replay = [];
  let caret = 0;
  let incomplete = false;
  const has = (keys) => [...keys].some((key) => held.has(key));

  function touch(event) {
    entry ??= {
      id: event.line, startUs: event.elapsedUs, endUs: event.elapsedUs,
      window, pasted: false, issues: new Set(incomplete ? ["context_unknown"] : []),
    };
    entry.endUs = event.elapsedUs;
    return entry;
  }

  function finish(boundary, event) {
    if (entry) {
      const value = text.join("");
      if (value.trim() || entry.issues.size) {
        const { issues, ...data } = entry;
        entries.push({
          ...data, endUs: event ? Math.max(entry.endUs, event.elapsedUs) : entry.endUs,
          text: value, ...(includeTiming && { keyTimes }), ...(includeReplay && { replay }), boundary, issues: [...issues],
        });
      }
    }
    entry = null;
    text = [];
    keyTimes = [];
    replay = [];
    caret = 0;
  }

  function insert(value, elapsedUs) {
    const inserted = Array.from(value);
    if (inserted.length === 1) text.splice(caret, 0, inserted[0]);
    else text = text.slice(0, caret).concat(inserted, text.slice(caret));
    if (includeTiming) keyTimes = keyTimes.slice(0, caret).concat(inserted.map(() => elapsedUs), keyTimes.slice(caret));
    if (includeReplay) replay.push([elapsedUs, caret, 0, value]);
    caret += inserted.length;
  }

  function finishHistory(enterUs = null) {
    if (!history) return;
    terminalHistory.push({ ...history, enterUs });
    history = null;
  }

  for (const event of events) {
    const { type, data } = event;
    if (type === "privacy_boundary") {
      finish("privacy_boundary");
      finishHistory();
      held.clear();
      caps = false;
      window = null;
      windowHandle = null;
      terminal = false;
      clipboard = null;
      overlap = false;
      incomplete = false;
      continue;
    }
    if (keyboardWindowEvents.has(type)) {
      finish("window_change");
      const handle = data?.handle ?? null;
      if (handle == null || handle !== windowHandle) finishHistory();
      windowHandle = handle;
      window = {
        app: typeof data?.app === "string" ? data.app : null,
        title: typeof data?.title === "string" ? data.title : null,
      };
      terminal = terminalWindow(window);
      incomplete = false;
      continue;
    }
    if (type === "clipboard_initial" || type === "clipboard_change") {
      overlap = clipboard?.elapsedUs === event.elapsedUs;
      clipboard = { elapsedUs: event.elapsedUs, text: typeof data?.text === "string" ? data.text : null };
      continue;
    }
    const key = data?.vk;
    if (!Number.isSafeInteger(key)) continue;
    if (type === "key_up") {
      held.delete(key);
      continue;
    }
    if (type !== "key_down" && type !== "key_repeat") continue;
    if (modifiers.has(key)) { held.add(key); continue; }
    if (key === 0x14) {
      if (type === "key_down") caps = !caps;
      continue;
    }

    const shifted = has(shiftKeys);
    const controlled = has(controlKeys);
    const alt = has(altKeys);
    const windows = held.has(0x5b) || held.has(0x5c);
    // The capture reports which window actually took focus after Alt+Tab.
    if (alt && key === 0x09) continue;
    if (terminal && !shifted && !controlled && !alt && !windows && (key === 0x26 || key === 0x28)) {
      finish("terminal_history", event);
      history ??= { id: event.line, window, navigation: [] };
      history.navigation.push({ timeUs: event.elapsedUs, direction: key === 0x26 ? "up" : "down" });
      continue;
    }
    if (history) {
      if (!shifted && !controlled && !alt && !windows && key === 0x0d) finishHistory(event.elapsedUs);
      else if (key === 0x1b || (controlled && !shifted && !alt && !windows && key === 0x43)) finishHistory();
      // Keystrokes inside a recalled command cannot reconstruct its unseen text.
      continue;
    }
    if (!alt && !windows && ((controlled && key === 0x56) || (shifted && key === 0x2d))) {
      const current = touch(event);
      if (clipboard?.text != null && clipboard.elapsedUs < event.elapsedUs && !overlap && !clipboardTimes.has(event.elapsedUs)) {
        insert(clipboard.text, event.elapsedUs);
        current.pasted = true;
      } else {
        current.issues.add("paste_text_unknown");
      }
      continue;
    }
    if (key === 0x0d && !windows && !alt) {
      if (shifted && !controlled) { touch(event); insert("\n", event.elapsedUs); }
      else { finish("enter", event); incomplete = false; }
      continue;
    }
    if (key === 0x09 || key === 0x1b) {
      finish(key === 0x09 ? "tab" : "escape", event);
      incomplete = false;
      continue;
    }
    if (controlled && !alt && !windows && key === 0x43) continue;
    if (controlled && !shifted && !alt && !windows && entry && (key === 0x25 || key === 0x27)) {
      touch(event);
      const next = wordCaret(text, caret, key === 0x25);
      if (next === caret) entry.issues.add("navigation_outside_capture");
      caret = next;
      continue;
    }
    if (controlled || alt || windows) {
      // The capture has window context but cannot tell which field, editor mode, or shortcut handler was active.
      if (entry) {
        touch(event).issues.add("shortcut_or_edit_unknown");
        finish("unmodeled_edit", event);
      }
      incomplete = true;
      continue;
    }
    if (key === 0x08 || key === 0x2e) {
      touch(event);
      if (key === 0x08 && caret > 0) {
        text.splice(--caret, 1);
        if (includeTiming) keyTimes.splice(caret, 1);
        if (includeReplay) replay.push([event.elapsedUs, caret, 1]);
      } else if (key === 0x2e && caret < text.length) {
        text.splice(caret, 1);
        if (includeTiming) keyTimes.splice(caret, 1);
        if (includeReplay) replay.push([event.elapsedUs, caret, 1]);
      } else {
        entry.issues.add("edit_outside_capture");
      }
      continue;
    }
    if ((key === 0x25 || key === 0x27) && !shifted && entry && (key === 0x25 ? caret > 0 : caret < text.length)) {
      touch(event);
      caret += key === 0x25 ? -1 : 1;
      continue;
    }
    const character = usCharacter(key, shifted, caps);
    if (character !== null) {
      touch(event);
      insert(character, event.elapsedUs);
    } else if ((key >= 0x21 && key <= 0x28) || key === 0xe5) {
      if (entry) {
        touch(event).issues.add("navigation_or_input_unknown");
        finish("unmodeled_edit", event);
      }
      incomplete = true;
    }
  }
  finish("end_of_capture");
  finishHistory();
  return { keyLayout: "us_assumed", textEntries: entries, terminalHistory };
}

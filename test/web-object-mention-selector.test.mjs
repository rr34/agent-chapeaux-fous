import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const app = fs.readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
const picker = fs.readFileSync(new URL("../web/src/components/ObjectMentionInput.tsx", import.meta.url), "utf8");
const references = fs.readFileSync(new URL("../web/src/object-references.ts", import.meta.url), "utf8");
const server = fs.readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");

test("the Agent composer searches and groups native objects after @", () => {
  assert.match(app, /<ObjectMentionInput/);
  assert.match(picker, /"\/api\/native-objects\/search\?titles=1"/);
  assert.match(picker, /\/api\/native-objects\/search\?titles=1&q=\$\{encodeURIComponent\(query\)\}/);
  assert.match(picker, /if \(!query \|\| catalog\.complete\) return;/);
  assert.match(picker, /matchingObjectTitles\(/);
  assert.match(picker, /\}, 200\);/);
  const labels = [
    "Contacts", "Events", "To-dos", "Routines", "Files", "Journal",
    "Correspondence", "Library and video", "Profile",
  ];
  for (let index = 1; index < labels.length; index += 1) {
    assert.ok(picker.indexOf(`\"${labels[index - 1]}\"`) < picker.indexOf(`\"${labels[index]}\"`));
  }
  assert.match(picker, /role="listbox"/);
  assert.match(picker, /role="option"/);
  assert.match(picker, /role="group"/);
  assert.match(picker, /event\.key === "ArrowDown" \|\| event\.key === "ArrowUp"/);
  assert.match(picker, /event\.key === "Enter" \|\| event\.key === "Tab"/);
  assert.match(picker, /event\.key === "Escape"/);
});

test("a chosen object submits its exact identity tuple", () => {
  assert.match(picker, /mention: descriptiveObjectMention/);
  assert.match(references, /`@\$\{boundedDisplay\}\$\{suffix\}`/);
  assert.match(references, /— \$\{label\} #\$\{String\(id\)\}/);
  assert.match(picker, /type: candidate\.domainType/);
  assert.match(picker, /source: candidate\.source/);
  assert.match(picker, /ref: candidate\.ref/);
  assert.match(picker, /detail: sequenceLabel\(candidate\)/);
  assert.match(picker, /<strong>\{sequencedTitle\(candidate\.title, candidate\.sequence\)\}<\/strong>/);
  assert.match(picker, /mention: descriptiveObjectMention\(\{\s*display: sequencedTitle\(candidate\.title, candidate\.sequence\)/);
  assert.match(picker, /candidate\.groupName \|\| candidate\.label/);
  assert.match(app, /const selectedObjectCandidates = selections\.flatMap/);
  assert.match(app, /detail: _detail/);
  assert.match(server, /normalizeSelectedObjectCandidates\(body\.selectedObjectCandidates\)/);
  assert.doesNotMatch(server, /selectedObjectMentionsAreVisible\(text, selectedObjectCandidates\)/);
  assert.match(app, /selectionOrigin: _selectionOrigin/);
});

test("selected identities render as inline objects with hover details", () => {
  assert.match(picker, /className="mention-highlight-layer"/);
  assert.match(picker, /className="mention-inline-token"/);
  assert.match(picker, /className="mention-object-popover" role="tooltip"/);
  assert.match(picker, /popover\.selection\.detail/);
  assert.match(picker, /setSelectionRange\(start, end\)/);
  assert.match(app, /setSelections\(\[\]\)/);
  assert.match(picker, /A request can reference up to \$\{maximumObjectReferences\} objects/);
  assert.match(references, /maximumObjectReferences = 500/);
});

test("the submitted request highlights all attached object names in its body", () => {
  assert.match(app, /<p><ObjectMentionText value=\{request\.request\} selections=\{references\} onSelect=\{onReuseObjectMention\} \/><\/p>/);
  assert.doesNotMatch(app, /UnmentionedObjectReferences value=\{request\.request\}/);
  assert.match(app, /\.\.\.\(request\.referencedRequestIds \?\? \[\]\)\.map\(\(requestId\) => exchangeIdentity\(\{ requestId \}\)\)/);
  assert.match(app, /selectedObjectCandidates,/);
  assert.match(picker, /className="mention-inline-token request-object-reference"/);
  assert.match(picker, /type="button"/);
  assert.match(picker, /onClick=\{\(\) => onSelect\(selection\)\}/);
  assert.match(picker, /unmentionedSelections\(segments, selections\)\.map/);
});

test("clicking a submitted object mention stages it in the next request", () => {
  assert.match(app, /const reuseObjectMention = \(selection: PersistedObjectCandidate\) =>/);
  assert.match(app, /insertObjectMentions\(agentDraft, \[stagedSelection\.mention\], agentComposerSelection\)/);
  assert.match(app, /selectionOrigin: existingSelection\?\.selectionOrigin \?\? "mention"/);
  assert.match(app, /current\.filter\(\(candidate\) => objectSelectionKey\(candidate\) !== selectionKey\)/);
  assert.match(app, /is already in the next request/);
  assert.match(app, /onReuseObjectMention=\{reuseObjectMention\}/);
});

test("the composer retains its cursor when an external reference control takes focus", () => {
  assert.match(picker, /onSelectionChange: \(selection: \{ start: number; end: number \}\) => void/);
  assert.match(picker, /onSelect=\{\(event\) => onSelectionChange/);
  assert.match(picker, /onBlur=\{\(event\) => \{\s*onSelectionChange/);
  assert.match(picker, /onSelectionChange\(\{ start: cursor, end: selectionEnd \}\)/);
});

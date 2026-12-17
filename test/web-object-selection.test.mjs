import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const app = fs.readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
const controls = fs.readFileSync(new URL("../web/src/components/ObjectSelectionControls.tsx", import.meta.url), "utf8");
const context = fs.readFileSync(new URL("../web/src/components/ObjectSelectionContext.tsx", import.meta.url), "utf8");
const buttons = fs.readFileSync(new URL("../web/src/components/object-cards/ObjectCardButtons.tsx", import.meta.url), "utf8");
const network = fs.readFileSync(new URL("../web/src/components/ObjectNetworkButton.tsx", import.meta.url), "utf8");
const summaryFormatter = fs.readFileSync(new URL("../web/src/object-selection-summary.ts", import.meta.url), "utf8");
const mentions = fs.readFileSync(new URL("../web/src/components/ObjectMentionInput.tsx", import.meta.url), "utf8");
const server = fs.readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");

test("every card selection stages one exact object in the shared Agent request state", () => {
  assert.match(buttons, /className="object-selection-checkbox"/);
  assert.match(buttons, /type="checkbox"/);
  assert.match(controls, /useObjectSelection\(\)/);
  assert.match(controls, /selection\.toggleSelection\(identity\)/);
  assert.match(network, /selection\.toggleSelection/);
  assert.match(context, /ObjectSelectionContext\.Provider/);
  assert.match(context, /occurrenceStartsAtUtc/);
  assert.match(context, /objectSelectionKey/);
  assert.match(app, /<ObjectSelectionProvider selections=\{agentObjectSelections\} toggleSelection=\{toggleObjectSelection\} changeSelections=\{changeObjectSelections\}>/);
  assert.match(app, /selectionOrigin: "card"/);
  const toggleStart = app.indexOf("const toggleObjectSelection =");
  const toggleEnd = app.indexOf("const reuseObjectMention =", toggleStart);
  assert.doesNotMatch(app.slice(toggleStart, toggleEnd), /insertObjectMentions/);
});

test("recurring occurrence cards retain their timestamp and select independently", () => {
  assert.match(controls, /event\.isGeneratedOccurrence/);
  assert.match(controls, /occurrenceStartsAtUtc: event\.startsAtUtc/);
  assert.match(controls, /objectSelectionKey\(identity\)/);
  assert.match(app, /objectSelectionKey\(candidate\) === objectSelectionKey\(identity\)/);
  assert.match(app, /!identityKeys\.has\(objectSelectionKey\(candidate\)\)/);
});

test("contact cards share their Agent checkbox with bulk actions and suggest existing tags", () => {
  assert.match(app, /const selectedObjectKeys = new Set/);
  assert.match(app, /objectSelection\?\.changeSelections\(visibleContacts\.map\(contactIdentity\), event\.target\.checked\)/);
  assert.match(app, /controls=\{<ObjectSelectionControls identity=\{contactIdentity\(contact\)\}/);
  assert.doesNotMatch(app, /aria-label=\{`Select \$\{name\}`\}/);
  assert.match(app, /list="contact-bulk-tag-options"/);
  assert.match(app, /<datalist id="contact-bulk-tag-options">\{contactTags\.map/);
  assert.match(app, /onClick=\{\(\) => contactActionsDialog\.current\?\.showModal\(\)\}>Bulk actions/);
  assert.match(app, /<dialog ref=\{contactActionsDialog\}/);
  assert.doesNotMatch(app, /contact-bulk-actions/);
});

test("the composer lists named attachments and lets the user insert them at the cursor", () => {
  const start = app.indexOf('className="composer-selection-summary"');
  const end = app.indexOf("</div>}", start);
  const summary = app.slice(start, end);
  assert.notEqual(start, -1);
  assert.match(summary, /selectedObjectSummary\(selections\)/);
  assert.match(summary, /<UnmentionedObjectReferences value=\{text\} selections=\{selections\} onSelect=\{insertAttachedMention\}/);
  assert.match(summary, />Clear<\/button>/);
  assert.doesNotMatch(summary, /<ObjectCard/);
  assert.match(mentions, /setData\(objectReferenceDragType, key\)/);
  assert.match(mentions, /onObjectDrop\(key\)/);
  assert.match(app, /insertObjectMentions\(text, \[selection\.mention\], \{\s*start: field\.selectionStart, end: field\.selectionEnd/);
  assert.match(summaryFormatter, /"files\.file": \{ singular: "file", plural: "files" \}/);
  assert.match(summaryFormatter, /groups\.get\(selection\.type\)/);
  assert.match(summaryFormatter, /parts\.length === 2\) return `\$\{parts\[0\]\} and \$\{parts\[1\]\}`/);
});

test("explicit card selections preserve exact request text while the server validates their identity tuples", () => {
  assert.match(app, /selectedObjectCandidates/);
  assert.match(app, /selectionOrigin: _selectionOrigin/);
  assert.match(server, /normalizeSelectedObjectCandidates\(body\.selectedObjectCandidates\)/);
  assert.doesNotMatch(server, /selectedObjectMentionsAreVisible/);
});

test("all card selections use the server's label-independent exact mention form", () => {
  assert.match(controls, /mention: `@\$\{sequencedTitle\(title, sequence\)\}`/u);
  assert.doesNotMatch(controls, /mention: descriptiveObjectMention/u);
});

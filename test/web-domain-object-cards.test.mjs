import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cardsRoot = path.join(root, "web/src/components/object-cards");

test("every visible first-class domain owns a named card component", () => {
  const expected = [
    "ContactCard.tsx", "TodoCard.tsx", "TodoGroupCard.tsx", "CalendarEventCard.tsx",
    "CalendarRoutineCard.tsx", "FileCard.tsx", "LibraryItemCard.tsx", "LibraryGroupCard.tsx",
    "VideoScriptCard.tsx", "JournalTrackerCard.tsx", "JournalEntryCard.tsx",
    "JournalGroupCard.tsx", "ProfileFactCard.tsx", "CorrespondenceCard.tsx",
    "PhysicalItemCard.tsx", "PhysicalItemGroupCard.tsx",
    "CompactObjectCard.tsx", "FullObjectCard.tsx", "ObjectCardButtons.tsx", "ObjectCardIcons.tsx",
    "ObjectCardSequence.tsx",
  ];
  for (const filename of expected) assert.equal(fs.existsSync(path.join(cardsRoot, filename)), true, filename);
});

test("the network dispatches to domain cards instead of rendering its own object card", () => {
  const network = fs.readFileSync(path.join(root, "web/src/components/ObjectNetworkButton.tsx"), "utf8");
  const dispatcher = fs.readFileSync(path.join(cardsRoot, "ObjectCard.tsx"), "utf8");
  const editable = fs.readFileSync(path.join(root, "web/src/components/EditableItems.tsx"), "utf8");
  const app = fs.readFileSync(path.join(root, "web/src/App.tsx"), "utf8");
  assert.match(network, /<ObjectCard/);
  assert.equal(network.match(/mode="compact"/gu)?.length, 2);
  assert.doesNotMatch(network, /<FirstClassObjectCard/);
  assert.match(dispatcher, /case "todos\.personal_task": return <TodoCard/);
  assert.match(dispatcher, /case "contacts\.contact": return <ContactCard/);
  for (const domainType of [
    "todos.todo_group", "journal.group", "journal.tracker", "journal.entry",
    "calendar.event", "calendar.routine", "files.file", "profile.fact", "correspondence.item",
    "video.script", "video.content_group", "video.content_item",
  ]) assert.match(dispatcher, new RegExp(`case "${domainType.replaceAll(".", "\\.")}": return <`));
  assert.match(editable, /<TodoCard/);
  assert.match(editable, /<CalendarEventCard/);
  assert.match(editable, /<CalendarRoutineCard/);
  assert.match(app, /<ContactCard/);
  assert.match(app, /<FileCard/);
});

test("compact cards have one identity and exactly the shared expand, network, and selection controls", () => {
  const compact = fs.readFileSync(path.join(cardsRoot, "CompactObjectCard.tsx"), "utf8");
  const simple = fs.readFileSync(path.join(cardsRoot, "SimpleObjectCard.tsx"), "utf8");
  const references = fs.readFileSync(path.join(root, "web/src/components/ObjectSelectionControls.tsx"), "utf8");
  const buttons = fs.readFileSync(path.join(cardsRoot, "ObjectCardButtons.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");
  assert.match(compact, /object\.label/);
  assert.match(compact, /object\.display/);
  assert.match(compact, /className="compact-object-expand"/);
  assert.match(compact, /useState\(defaultExpanded\)/);
  assert.match(simple, /defaultExpanded=\{defaultExpanded\}/);
  assert.match(compact, /\{controls\}/);
  assert.doesNotMatch(compact, /object\.body|object\.attributes|object\.badges|actions\.map/);
  assert.match(references, /<ObjectNetworkButton identity=\{identity\}/);
  assert.match(references, /<ObjectCardSelectionCheckbox/);
  assert.match(buttons, /className="object-selection-checkbox"/);
  assert.match(buttons, /className="object-network-button"/);
  assert.match(styles, /\.compact-object-card \{/);
  assert.match(styles, /\.compact-object-controls/);
  assert.match(styles, /\.compact-object-expanded \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/s);
  assert.doesNotMatch(styles, /\.compact-object-expanded > \.compact-object-collapse \{[^}]*position: absolute;/s);
  assert.doesNotMatch(styles, /network-search-results \.first-class-object-card|network-object-card/);
});

test("full and expanded cards show their complete provided information", () => {
  const full = fs.readFileSync(path.join(cardsRoot, "FullObjectCard.tsx"), "utf8");
  const simple = fs.readFileSync(path.join(cardsRoot, "SimpleObjectCard.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");
  const sharedBodyRule = styles.match(/^\.first-class-object-body \{[^}]*\}/mu)?.[0] || "";

  assert.match(full, /<p className="first-class-object-body">\{object\.body\}<\/p>/);
  assert.match(full, /object\.badges\?\.map/);
  assert.match(full, /object\.badgeLinks\?\.map\([^\n]+<a className="pill" href=\{href\}/);
  assert.match(full, /attributes\.map/);
  assert.match(full, /className="first-class-object-details"/);
  assert.match(simple, /full=\{<SimpleObjectCard \{\.\.\.props\}[\s\S]*mode="full" \/>\}/);
  assert.match(sharedBodyRule, /display: block;[^}]*overflow: visible;[^}]*overflow-wrap: anywhere;[^}]*white-space: pre-wrap;/s);
  assert.doesNotMatch(sharedBodyRule, /line-clamp:/);
  assert.doesNotMatch(sharedBodyRule, /overflow: hidden/);
});

test("collapsed contact cards render the contact name as their identity", () => {
  const contact = fs.readFileSync(path.join(cardsRoot, "ContactCard.tsx"), "utf8");
  const compact = fs.readFileSync(path.join(cardsRoot, "CompactObjectCard.tsx"), "utf8");
  const app = fs.readFileSync(path.join(root, "web/src/App.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");

  assert.match(contact, /className=\{`contact-card/);
  assert.match(compact, /<strong>\{object\.display\}<\/strong>/);
  assert.match(styles, /\.compact-object-card\.has-leading \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto;/s);
  assert.doesNotMatch(styles, /\.compact-object-card\.contact-card > \.compact-object-controls \{[^}]*grid-row:/s);
  assert.match(styles, /\.compact-object-card\.correspondence-card\.has-generic-display > \.compact-object-identity > \.compact-object-heading > strong/);
  assert.doesNotMatch(styles, /\.correspondence-card\.has-generic-display \.compact-object-identity > \.compact-object-heading > strong/);
  assert.match(app, /details=\{notes \? <section className="contact-card-notes"><h4>Notes<\/h4><p>\{notes\}<\/p><\/section> : undefined\}/);
  assert.match(app, /detailsInContent/);
  assert.match(styles, /\.contact-card-notes p \{[^}]*white-space: pre-wrap;/s);
});

test("calendar event cards keep notes and event details behind the shared expansion", () => {
  const calendar = fs.readFileSync(path.join(cardsRoot, "CalendarEventCard.tsx"), "utf8");
  const compact = fs.readFileSync(path.join(cardsRoot, "CompactObjectCard.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");
  assert.match(compact, /compactDetails && <div className="compact-object-details">/);
  assert.doesNotMatch(calendar, /linked.*to-do/i);
  assert.match(calendar, /<h4>Contacts<\/h4>/);
  assert.match(calendar, /event\?: CalendarEvent/);
  assert.match(calendar, /calendarEventTiming\(event, props\.timeZone\)/);
  assert.match(calendar, /topEdge=\{timing \? <time className="calendar-event-time calendar-event-time--start"/);
  assert.match(calendar, /bottomEdge=\{timing\?\.end \? <time className="calendar-event-time calendar-event-time--end"/);
  assert.match(calendar, /detailsInContent\s+stackEdges/);
  assert.match(compact, /compact-object-top-edge/);
  assert.match(styles, /\.calendar-event-card,\s*\.calendar-routine-card \{[^}]*border-color: #000;/s);
  assert.match(styles, /\.calendar-event-card > \.first-class-object-content > \.first-class-object-label,[\s\S]*\.calendar-event-card \.compact-object-identity > span:first-child \{ display: none; \}/);
  assert.match(styles, /\.first-class-object-card\.calendar-event-card:not\(\.paper-calendar-event-card\) \{[^}]*grid-template-columns: minmax\(7\.25rem, \.55fr\) minmax\(9rem, \.85fr\) minmax\(12rem, 1\.4fr\) max-content;/s);
  assert.match(styles, /> \.first-class-object-edges \{ min-width: 0; display: grid; grid-column: 1; gap: 7px; \}/);
  assert.match(styles, /> \.first-class-object-content \{ grid-column: 2 \/ 4; grid-row: 1;/);
  assert.match(styles, /> \.first-class-object-content > \.first-class-object-details \{ grid-column: 2; overflow-wrap: anywhere;/);
  assert.match(styles, /> \.first-class-object-actions \{ grid-column: 4; grid-row: 1;/);
  assert.match(styles, /@media \(max-width: 720px\)[\s\S]*\.first-class-object-card\.calendar-event-card:not\(\.paper-calendar-event-card\) \{[^}]*grid-template-columns: minmax\(5\.5rem, auto\) minmax\(0, 1fr\);/s);
  assert.match(styles, /\.first-class-object-card\.calendar-event-card:not\(\.paper-calendar-event-card\) > \.first-class-object-content > \.first-class-object-body \{[^}]*grid-column: 2;[^}]*margin: 0;[^}]*overflow-wrap: anywhere;/s);
  assert.match(styles, /\.calendar-event-card > \.first-class-object-content > \.first-class-object-body \{[^}]*display: block;[^}]*overflow: visible;[^}]*white-space: pre-wrap;[^}]*-webkit-line-clamp: unset;/s);
});

test("calendar routine cards own event-style timing and omit the redundant type heading", () => {
  const routine = fs.readFileSync(path.join(cardsRoot, "CalendarRoutineCard.tsx"), "utf8");
  const editable = fs.readFileSync(path.join(root, "web/src/components/EditableItems.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");
  assert.match(routine, /routine\?: CalendarRoutine/);
  assert.match(routine, /calendarEventTiming\(props\.routine, props\.timeZone\)/);
  assert.match(routine, /topEdge=\{timing \? <time className="calendar-event-time calendar-event-time--start"/);
  assert.match(routine, /bottomEdge=\{timing\?\.end \? <time className="calendar-event-time calendar-event-time--end"/);
  assert.match(routine, /<strong>\{timing\.start\}<\/strong><span>\{props\.routine!\.isAllDay \? "All day" : "Start"\}<\/span>/);
  assert.match(routine, /defaultExpanded=\{props\.defaultExpanded \?\? true\}/);
  assert.match(routine, /stackEdges/);
  assert.match(editable, /<CalendarRoutineCard[\s\S]*routine=\{routine\}/);
  assert.doesNotMatch(editable, /\{ label: "When", value: timeLabel \}/);
  assert.match(styles, /\.calendar-event-card,\s*\.calendar-routine-card \{[^}]*border-color: #000;/s);
  assert.match(styles, /\.calendar-routine-card \.first-class-object-label,[\s\S]*\.calendar-routine-card \.compact-object-identity > span:first-child \{ display: none; \}/);
  assert.match(styles, /\.first-class-object-card\.calendar-routine-card,\s*\.first-class-object-card\.calendar-event-card:not\(\.paper-calendar-event-card\) \{[^}]*grid-template-columns: minmax\(7\.25rem, \.55fr\) minmax\(9rem, \.85fr\) minmax\(12rem, 1\.4fr\) max-content;/s);
  assert.match(styles, /\.first-class-object-card\.calendar-routine-card > \.first-class-object-edges,/);
  assert.match(styles, /\.calendar-routine-card > \.first-class-object-content > \.first-class-object-body \{[^}]*display: block;[^}]*overflow: visible;[^}]*-webkit-line-clamp: unset;/s);
});

test("correspondence cards own compact channel, direction, and content presentation", () => {
  const correspondence = fs.readFileSync(path.join(cardsRoot, "CorrespondenceCard.tsx"), "utf8");
  const screen = fs.readFileSync(path.join(root, "web/src/components/AdditionalScreens.tsx"), "utf8");
  const lcdPreview = fs.readFileSync(path.join(root, "web/src/components/LcdPreviewCard.tsx"), "utf8");
  const service = fs.readFileSync(path.join(root, "src/correspondence.mjs"), "utf8");
  const network = fs.readFileSync(path.join(root, "src/object-network.mjs"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");

  assert.match(correspondence, /function MediumIcon/);
  assert.match(correspondence, /function DirectionIcon/);
  assert.match(correspondence, /callDisposition === "missed"/);
  assert.match(correspondence, /className="correspondence-card-preview"/);
  assert.match(correspondence, /compactDetails=\{compactDetails\}/);
  assert.match(correspondence, /formatDisplayDate\(value, \{ fallback: "" \}\)/);
  assert.match(correspondence, /formatted[.]replace\(" at ", ", "\)/);
  assert.match(correspondence, /compactHeadingMeta=\{when\}/);
  assert.match(correspondence, /medium === "email" \? " correspondence-card--email"/);
  assert.match(screen, /\{ label: "Medium", value: item\.medium \}/);
  assert.match(screen, /\{ label: "Call disposition", value: item\.call_disposition \}/);
  assert.match(screen, /\["sms", "mms", "rcs", "imessage", "timev3"\]\.includes\(medium\) \? "messages" : medium/);
  assert.match(screen, /groupBy === "medium" \? correspondenceMediumGroup\(item\.medium\)/);
  assert.match(screen, /function timeV3ConversationTarget/);
  assert.match(screen, /label: "View conversation"/);
  assert.match(screen, /native-conversation-message--\$\{message\.direction\}/);
  assert.match(screen, /<LcdPreviewCard text=\{timeV3Text\} direction="inbound" \/>/);
  assert.doesNotMatch(screen, /<section className="timev3-composer surface"/);
  assert.match(lcdPreview, /export function LcdPreviewCard/);
  assert.match(lcdPreview, /renderLcdMessage\(text, direction\)/);
  assert.match(service, /call_disposition: row\.call_disposition \?\? null/);
  assert.match(network, /attribute\("Call disposition", row\.call_disposition\)/);
  assert.match(styles, /\.first-class-object-card\.correspondence-card > \.first-class-object-content > \.first-class-object-label,[\s\S]*\.compact-object-card\.correspondence-card > \.compact-object-identity > span:first-child \{ display: none; \}/);
  assert.match(styles, /\.correspondence-card-preview \{[^}]*-webkit-line-clamp: 2;[^}]*line-clamp: 2;/s);
  assert.match(styles, /\.compact-object-identity \.compact-object-heading-meta \{[^}]*color: var\(--muted\);[^}]*white-space: nowrap;/s);
  assert.match(styles, /\.compact-object-card\.correspondence-card--email > \.compact-object-identity > \.compact-object-heading > strong \{ flex: 0 1 auto; \}/);
});

test("journal tracker cards own their stock-style value history and default to one year", () => {
  const tracker = fs.readFileSync(path.join(cardsRoot, "JournalTrackerCard.tsx"), "utf8");
  const app = fs.readFileSync(path.join(root, "web/src/App.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");
  assert.match(tracker, /useState<TrackerChartRange>\("1Y"\)/);
  for (const range of ["1W", "1M", "1Q", "6M", "YTD", "1Y", "All"]) {
    assert.match(tracker, new RegExp(`key: "${range}"`));
  }
  assert.match(tracker, /<svg[\s\S]*<polyline/);
  assert.match(tracker, /aria-pressed=\{range === option\.key\}/);
  assert.match(app, /values=\{journalTrackerValues\(tracker\)\}/);
  assert.match(styles, /\.tracker-chart-range/);
  assert.match(styles, /\.tracker-chart-line/);
  assert.match(styles, /\.tracker-chart-maximum, \.tracker-chart-minimum \{[^}]*font-size: 14px;/s);
});

test("sequenced to-dos and library items own one prominent marker in full and compact cards", () => {
  const todo = fs.readFileSync(path.join(cardsRoot, "TodoCard.tsx"), "utf8");
  const library = fs.readFileSync(path.join(cardsRoot, "LibraryItemCard.tsx"), "utf8");
  const sequence = fs.readFileSync(path.join(cardsRoot, "ObjectCardSequence.tsx"), "utf8");
  const simple = fs.readFileSync(path.join(cardsRoot, "SimpleObjectCard.tsx"), "utf8");
  const compact = fs.readFileSync(path.join(cardsRoot, "CompactObjectCard.tsx"), "utf8");
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");

  assert.match(todo, /prominentObjectSequence\(normalizedObject\)/);
  assert.match(library, /prominentObjectSequence\(props\.object\)/);
  assert.match(sequence, /attributes: object\.attributes\?\.filter\(\(\{ label \}\) => label !== "Sequence"\)/);
  assert.match(sequence, /className="object-card-sequence"/);
  assert.match(sequence, />\{sequence\}<\/span>/);
  assert.doesNotMatch(sequence, />#\{sequence\}<\/span>/);
  assert.match(simple, /<CompactObjectCard[\s\S]*leading=\{leading\}/);
  assert.match(compact, /leading && <div className="compact-object-leading">\{leading\}<\/div>/);
  assert.match(styles, /\.object-card-sequence \{[^}]*min-width: 54px;[^}]*font: 750 22px\/1/s);
  assert.match(styles, /\.compact-object-card \.object-card-sequence \{[^}]*min-width: 44px;/s);
});

test("interactive views do not retain pre-reusable or view-scoped card styling", () => {
  const styles = fs.readFileSync(path.join(root, "web/src/styles.css"), "utf8");
  assert.doesNotMatch(styles, /\.todo-row|\.todo-sequence|\.library-row|\.library-sequence/);
  const reusableRoots = [
    "first-class-object-", "compact-object-", "contact-card", "todo-card", "todo-group-card",
    "calendar-event-card", "calendar-routine-card", "file-card", "library-item-card",
    "library-group-card", "video-script-card", "journal-tracker-card", "journal-entry-card",
    "journal-group-card", "profile-fact-card", "correspondence-card",
    "physical-item-card", "physical-item-group-card",
  ];
  for (const line of styles.split("\n")) {
    if (!/\.(?:first-class-object-|compact-object-)/.test(line)) continue;
    for (const selector of line.split("{")[0].split(",")) {
      const trimmed = selector.trim();
      if (!/\.(?:first-class-object-|compact-object-)/.test(trimmed)) continue;
      assert.equal(
        reusableRoots.some((rootClass) => trimmed.startsWith(`.${rootClass}`)),
        true,
        `shared card styling must not be scoped by a view: ${trimmed}`,
      );
    }
  }
});

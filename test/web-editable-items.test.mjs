import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const app = fs.readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
const dailyPaper = fs.readFileSync(new URL("../web/src/components/DailyPaper.tsx", import.meta.url), "utf8");
const items = fs.readFileSync(new URL("../web/src/components/EditableItems.tsx", import.meta.url), "utf8");
const recurrence = fs.readFileSync(new URL("../web/src/components/RecurrenceEditor.tsx", import.meta.url), "utf8");
const server = fs.readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");
const dailyPaperService = fs.readFileSync(new URL("../src/daily-paper.mjs", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../web/src/styles.css", import.meta.url), "utf8");
const todoCard = fs.readFileSync(new URL("../web/src/components/object-cards/TodoCard.tsx", import.meta.url), "utf8");
const calendarEventCard = fs.readFileSync(new URL("../web/src/components/object-cards/CalendarEventCard.tsx", import.meta.url), "utf8");

test("timeline events use a reusable clickable editor with fresh versioned saves", () => {
  assert.match(items, /export function CalendarEventItem/);
  assert.match(dailyPaper, /<CalendarEventItem/);
  assert.match(app, /<DayTimeline[^>]+onChanged=\{reload\}/);
  assert.match(items, /onEdit=\{editable \? \(\) => setEditing\(true\) : undefined\}/);
  assert.match(items, /api<\{ event: CalendarEvent \}>\(`\/api\/calendar-events\/\$\{eventId\}`\)/);
  assert.match(items, /version: event\.version/);
  assert.match(items, /method: "PATCH"/);
  assert.match(items, /event\.seriesId \?\? event\.id/);
  assert.match(items, /Changes apply to the whole series/);
  assert.match(dailyPaperService, /event\.seriesId != null \? \{ seriesId: event\.seriesId \}/);
  assert.match(server, /request\.method === "GET" && calendarMatch/);
});

test("one reusable to-do item keeps completion separate from click-to-edit", () => {
  assert.match(items, /export function TodoItem/);
  assert.match(app, /<TodoItem[\s\S]*?todo=\{todo\}/);
  assert.match(dailyPaper, /<PrintableTodoCard todo=\{todo\}/);
  assert.doesNotMatch(items, /timeline-event-linked-todos|linkedTodos|variant="scheduled"/);
  assert.doesNotMatch(app, /<ScheduledTodos/);
  assert.ok(todoCard.includes('className={`todo-check${complete ? "" : " todo-check--mark-complete"}`}'));
  assert.match(items, /onToggleComplete=\{editable \? \(\) => void toggle\(\) : undefined\}/);
  assert.ok(todoCard.includes('{complete ? "✓" : <><span>Mark</span><span>complete</span></>}'));
  assert.match(items, /<ObjectSelectionControls identity=\{todoIdentity\(todo\)\}/);
  assert.match(styles, /\.todo-check\.todo-check--mark-complete[^\{]*\{[^}]*width: 52px;[^}]*min-height: 46px;/);
  assert.match(styles, /\.todo-check\.todo-check--mark-complete[^\{]*\{[^}]*place-content: center;[^}]*text-align: center;/);
  assert.match(styles, /\.paper-todos li \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) auto;/);
  assert.match(items, /<TodoCard[\s\S]+type: "todos\.personal_task"/);
  assert.match(items, /const contactLabel = typeof contactName === "string" && contactName\.trim\(\) \? `Contact · \$\{contactName\}` : null/);
  assert.match(items, /display: text,\s*body: contactLabel/);
  assert.match(items, /onEdit=\{editable \? \(\) => setEditing\(true\) : undefined\}/);
  assert.match(items, /label: "Sequence", value: `#\$\{sequence\}`/);
  assert.match(items, /const sequence = todo\.sequence != null \? String\(todo\.sequence\) : null/);
  assert.doesNotMatch(items, /variant === "row" && todo\.sequence/);
  assert.doesNotMatch(items, /className=.*scheduled-todo-card|className=.*todo-object-card/);
  assert.match(todoCard, /prominentObjectSequence\(normalizedObject\)/);
  assert.match(styles, /\.object-card-sequence \{[^}]*font: 750 22px\/1/s);
  assert.doesNotMatch(styles, /\.todo-row|\.todo-sequence/);
  assert.match(items, /version: current\.version/);
  assert.match(items, /status: current\.status === "complete" \? "todo" : "complete"/);
  assert.match(items, /label: "Completed", value: formatDisplayDate\(completedAtUtc\)/);
  assert.match(items, /label: "Last changed", value: formatDisplayDate\(updatedAtUtc\)/);
  assert.match(items, /version: todo\.version/);
  assert.match(items, /export function TodoEditor/);
  assert.match(server, /request\.method === "GET" && todoMatch/);
});

test("contacts use one complete editor for creation and versioned edits", () => {
  assert.match(app, /onClick=\{\(\) => setAddingContact\(true\)\}>Add contact<\/button>/);
  assert.match(app, /\{addingContact && <ContactEditor/);
  assert.doesNotMatch(app, /placeholder="Contact name"/);
  assert.match(app, /<ContactEditor contactId=\{editingContactId\}/);
  assert.match(app, /<ContactCard/);
  assert.match(app, /onEdit=\{\(\) => setEditingContactId/);
  assert.match(items, /export function ContactEditor/);
  assert.match(items, /export function CalendarEventEditor/);
  assert.match(items, /api<\{ contact: Entity \}>\(`\/api\/contacts\/\$\{contactId\}\$\{query\}`\)/);
  assert.match(items, /creating \? "\/api\/contacts" : `\/api\/contacts\/\$\{contactId\}`/);
  assert.match(items, /method: creating \? "POST" : "PATCH"/);
  assert.match(items, /version: contact\.version/);
  assert.match(items, /creating \? "Add contact" : "Save contact"/);
  assert.match(items, /Save contact/);
  assert.match(items, /Add detail/);
  assert.match(items, /value="postal_address">Postal address/);
  assert.match(items, /methods: \[\.\.\.draft\.methods,/);
  assert.match(items, /displayedContactMethods\(draft\.methods\)\.map/);
  assert.match(items, /primaryDifference = Number\(right\.method\.isPrimary\) - Number\(left\.method\.isPrimary\)/);
  assert.match(items, /nextIsPrimary && method\.kind === nextKind/);
  assert.match(items, /Add tag/);
  assert.match(server, /request\.method === "GET" && contactMatch/);
});


test("routine agenda items open a reusable versioned editor directly", () => {
  const routines = fs.readFileSync(new URL("../web/src/components/RoutineCalendar.tsx", import.meta.url), "utf8");
  assert.match(items, /export function CalendarRoutineItem/);
  assert.match(routines, /<CalendarRoutineItem/);
  assert.ok(routines.includes("onChanged={reload}"));
  assert.ok(items.includes('type: "calendar.routine", label: "Calendar routine"'));
  assert.ok(items.includes('onEdit={editable ? () => setEditing(true) : undefined}'));
  assert.ok(items.includes('api<{ routine: CalendarRoutine | null }>(`/api/calendar-routines/${routineId}`)'));
  assert.ok(items.includes("version: routine.version"));
  assert.ok(items.includes("recurrenceRule: buildRecurrenceRule(draft.recurrence, true)"));
  assert.ok(server.includes('request.method === "GET" && routineMatch'));
});

test("existing routine editors expose a confirmed versioned delete action", () => {
  assert.ok(items.includes('Delete “${routine.title}” routine? Existing calendar events will stay'));
  assert.ok(items.includes('body: JSON.stringify({ version: routine.version, disabled: true })'));
  assert.ok(items.includes('!creating && <button className="button button--danger"'));
  assert.ok(items.includes('onClick={() => void deleteRoutine()}>{deleting ? "Deleting..." : "Delete routine"}</button>'));
  assert.match(styles, /\.button--danger \{[^}]*margin-right: auto;[^}]*background: #8c3025;/);
  assert.ok(server.includes('request.method === "PATCH" && routineMatch'));
});

test("calendar creation and routines share structured recurrence controls", () => {
  assert.ok(app.includes(">Add calendar event</button>"));
  assert.ok(app.includes("<CalendarEventEditor initialDate={selectedDate}"));
  assert.ok(items.includes('creating ? "/api/calendar-events" : `/api/calendar-events/${eventId}`'));
  assert.ok(items.includes('method: creating ? "POST" : "PATCH"'));
  assert.match(items, /<RecurrenceEditor value=\{draft\.recurrence\}/);
  assert.match(items, /<RecurrenceEditor required showEnding=\{false\}/);
  assert.ok(!items.includes("Recurrence rule<textarea"));
  assert.match(items, /<label>Starts at<input required type="time"/);
  assert.match(items, /<label>Ends at<input type="time"/);
  assert.match(recurrence, /Repeat frequency/);
  assert.match(recurrence, /recurrence-weekdays/);
  assert.match(recurrence, /Day of the month/);
  assert.match(recurrence, /Weekday pattern/);
  assert.match(items, /<label>Event title<input/);
  assert.match(items, /<label>Notes \(optional\)<textarea/);
  assert.match(items, /<label>Task<textarea autoFocus required rows=\{8\}/);
  assert.doesNotMatch(items, /Planning prompt|planningPromptText/);
});

test("calendar event timing keeps start, duration, and end synchronized", () => {
  assert.ok(items.includes('updateEventTiming(draft, "start", startsAt)'));
  assert.ok(items.includes('updateEventTiming(draft, "duration", change.target.value)'));
  assert.ok(items.includes('updateEventTiming(draft, "end", endsAt)'));
  assert.match(items, /Duration <span className="field-hint">HH:MM<\/span>/);
  assert.match(styles, /\.object-editor-timing \{ grid-template-columns:/);
});

test("new calendar events default to a persisted start-only point in time", () => {
  assert.match(items, /isPoint: boolean/);
  assert.match(items, /endsAt: "",\s+duration: "",\s+isPoint: true/);
  assert.match(items, /isPoint: !event\.isAllDay && !endsAt/);
  assert.match(items, /Point in time <span className="field-hint">Start only<\/span>/);
  assert.match(items, /endsAtUtc: !draft\.isAllDay && draft\.isPoint \? null/);
  assert.match(items, /!draft\.isAllDay && !draft\.isPoint && <label><span>Duration/);
  assert.match(items, /!draft\.isPoint && <label>Ends/);
  assert.match(styles, /\.object-editor-timing--point \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});


test("events, to-dos, and routines preserve authored newlines everywhere they display", () => {
  assert.ok(dailyPaper.includes('className="multiline-item-text">{event.title}</span>'));
  assert.ok(items.includes("display: routine.title"));
  assert.ok(items.includes("body: routine.description"));
  assert.ok(calendarEventCard.includes("display: event.title"));
  assert.ok(calendarEventCard.includes("body: event.description"));
  assert.ok(items.includes('type: "todos.personal_task", label: "To-do", display: text'));
  assert.match(styles, /\.first-class-object-title \{[^}]*white-space: pre-wrap;/);
  assert.match(styles, /\.first-class-object-body \{[^}]*white-space: pre-wrap;/);
  assert.ok(styles.includes(".calendar-chip span { min-width: 0; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; }"));
});

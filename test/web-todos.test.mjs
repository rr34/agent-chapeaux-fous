import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const appSource = fs.readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
const editableItemsSource = fs.readFileSync(new URL("../web/src/components/EditableItems.tsx", import.meta.url), "utf8");
const serverSource = fs.readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../web/src/styles.css", import.meta.url), "utf8");

test("the React to-do page starts with open tasks and opts into completed tasks", () => {
  assert.match(appSource, /const \[showCompleted, setShowCompleted\] = useState\(false\)/);
  assert.match(appSource, /const scope = showCompleted \? "all" : "active"/);
  assert.match(appSource, /todo\.status === "todo" \|\| todo\.status === "ai_suggested" \|\| \(showCompleted && todo\.status === "complete"\)/);
  assert.match(appSource, />Show completed<\/label>/);
  assert.match(appSource, /<SectionFilter[^>]*controls=\{<>[\s\S]*<label className="todo-completed-filter"/);
  assert.match(styles, /\.todo-completed-filter input \{[^}]*width: 24px;[^}]*height: 24px;/);
});

test("the React to-do page opens the full editor from one add button", () => {
  assert.match(appSource, /const \[addingTodo, setAddingTodo\] = useState\(false\)/);
  assert.match(appSource, /onClick=\{\(\) => setAddingTodo\(true\)\}>Add to-do<\/button>/);
  assert.match(appSource, /\{addingTodo && <TodoEditor/);
  assert.doesNotMatch(appSource, /placeholder="Add a task"/);
  assert.match(editableItemsSource, /todoId\?: number/);
  assert.match(editableItemsSource, /api\(id == null \? "\/api\/todos" : `\/api\/todos\/\$\{id\}`/);
  assert.match(editableItemsSource, /method: id == null \? "POST" : "PATCH"/);
});

test("the React to-do page prints exactly its visible filtered groups as a PDF checklist", () => {
  assert.match(appSource, /const \[generatingPdf, setGeneratingPdf\] = useState\(false\)/);
  assert.match(appSource, /api<\{ file: StoredFileBinding \}>\("\/api\/todos\/pdf"/);
  assert.match(appSource, /groups: groups\.map\(\(group\) => \(\{/);
  assert.match(appSource, /todos: group\.todos\.map\(\(todo\) => \(\{/);
  assert.match(appSource, /completion: showCompleted \? "Open and completed" : "Open"/);
  assert.match(appSource, /search: filterQuery\.trim\(\) \|\| null/);
  assert.match(appSource, /generatingPdf \? "Making PDF…" : "Print PDF"/);
  assert.match(appSource, /downloadAuthenticated\(result\.file\.downloadUrl/);
  assert.match(serverSource, /request\.method === "POST" && url\.pathname === "\/api\/todos\/pdf"[\s\S]*readJson\(request, 8 \* 1024 \* 1024\)/);
});

test("completed to-dos keep each group's intended ordering", () => {
  assert.match(appSource, /String\(leftGroupId\) !== String\(rightGroupId\)\) return 0/);
  assert.match(appSource, /if \(!leftComplete\) return 0;\s*const sequenceDifference = compareSequenceValuesDescending\(\s*readKey\(left, "sequence"\), readKey\(right, "sequence"\)/);
  assert.match(appSource, /const todos = \[\.\.\.filteredTodos\]\.sort\(compareTodoDisplayOrder\)/);
  assert.match(appSource, /if \(leftComplete !== rightComplete\) return leftComplete \? -1 : 1/);
  assert.match(appSource, /rightCompletedAt > leftCompletedAt \? 1 : -1/);
});

test("the React to-do page renders tasks in their stored groups", () => {
  assert.match(appSource, /const grouped = new Map/);
  assert.match(appSource, /readKey\(todo, "groupId"\)/);
  assert.match(appSource, /groups\.map\(\(group\) => \{/);
  assert.match(appSource, /return <section className="todo-group"/);
  assert.match(appSource, /\{group\.name\}<\/h2>/);
  assert.match(styles, /\.todo-group-heading/);
  assert.match(styles, /\.todo-group-items/);
});

test("the React to-do page can filter its visible tasks by group", () => {
  assert.match(appSource, /const \[selectedGroupId, setSelectedGroupId\] = useRememberedGroup\("todos", personId,/);
  assert.match(appSource, /useApi<\{ groups: Entity\[\] \}>\("\/api\/todo-groups"\)/);
  assert.match(appSource, /selectedGroupId === "all"/);
  assert.match(appSource, /groupFilter=\{<GroupButtonFilter value=\{selectedGroupId\}/);
  assert.match(appSource, /const buttons = \[\{ value: "all", label: "All groups", count: totalCount \}, \.\.\.options\]/);
  assert.match(styles, /\.heading-group-button/);
});

test("to-do cards use the workspace-wide Agent selection instead of a section-only batch bar", () => {
  assert.doesNotMatch(appSource, /Reference selected in Agent/);
  assert.match(appSource, /<TodoItem[\s\S]*?todo=\{todo\}[\s\S]*?onChanged=\{reload\}/);
  assert.match(appSource, /<ObjectSelectionProvider selections=\{agentObjectSelections\}/);
  assert.match(styles, /\.object-selection-checkbox \{[^}]*width: 17px;[^}]*height: 17px;/);
  assert.doesNotMatch(styles, /\.todo-selection-bar/);
});

test("the React to-do page pins individual tasks through the versioned to-do update", () => {
  assert.match(appSource, /await api\(`\/api\/todos\/\$\{todo.id\}`/);
  assert.doesNotMatch(serverSource, /daily-paper-pin/);
  assert.match(appSource, /JSON\.stringify\(\{ dailyPaperPinned: !todo.dailyPaperPinned, version: todo.version \}\)/);
  assert.match(appSource, /todo\.dailyPaperPinned \? "Pinned to paper" : "Pin to paper"/);
  assert.match(appSource, /for \(const group of groupData\?\.groups \|\| \[\]\)/);
  assert.match(styles, /\.todo-paper-pin\.is-pinned/);
});

test("the React to-do group editor exposes the existing safe delete operation", () => {
  assert.match(appSource, /type GroupDeleteAction = \{/);
  assert.match(appSource, /deleteAction\?: GroupDeleteAction/);
  assert.match(appSource, /className="group-delete-confirmation" role="alertdialog"/);
  assert.match(appSource, /setConfirmingDelete\(true\)/);
  assert.match(appSource, /Keep group/);
  assert.match(appSource, /onClick=\{\(\) => void deleteGroup\(\)\}/);
  assert.match(appSource, /deleting \? "Deleting…" : `Yes, \$\{deleteAction\.label\.toLowerCase\(\)\}`/);
  assert.match(appSource, /label: "Delete group"/);
  assert.match(appSource, /api\(`\/api\/todo-groups\/\$\{editingGroup\.id\}\/archive`, \{ method: "POST" \}\)/);
  assert.match(appSource, /setSelectedGroupId\("all"\)/);
  assert.match(styles, /\.button--danger \{[^}]*margin-right: auto;/);
  assert.match(styles, /\.group-delete-confirmation \{[^}]*background: #fff3ef;/);
});

test("each React to-do card moves that item within its group by one step or to either end", () => {
  assert.match(appSource, /type TodoPriorityMovement = "top" \| "up" \| "down" \| "bottom"/);
  assert.match(appSource, /label: "to top priority"/);
  assert.match(appSource, /label: "up one priority"/);
  assert.match(appSource, /label: "down one priority"/);
  assert.match(appSource, /label: "to bottom priority"/);
  assert.match(appSource, /currentIndex \+ \(movement === "up" \? -1 : 1\)/);
  assert.match(appSource, /nextTodoIds\.splice\(currentIndex, 1\)/);
  assert.match(appSource, /nextTodoIds\.splice\(targetIndex, 0, todoId\)/);
  assert.match(appSource, /api\(`\/api\/todo-groups\/\$\{groupId\}\/reorder`/);
  assert.match(appSource, /JSON\.stringify\(\{ orderedTodoIds: nextTodoIds \}\)/);
  assert.match(appSource, /const orderedTodoIds = group\.todos\.filter\(\(todo\) => todo\.status !== "complete"\)/);
  assert.match(appSource, /<TodoItem[\s\S]*cardControls=\{[\s\S]*group\.groupId != null && todo\.status !== "complete" && <TodoPriorityControls/);
  assert.match(appSource, /<TodoGroupCard[\s\S]*details=\{<div className="todo-group-management"><TodoPriorityControls/);
  assert.match(styles, /\.todo-priority-controls/);
  assert.match(styles, /\.todo-priority-button/);
});

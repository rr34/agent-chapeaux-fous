import assert from "node:assert/strict";
import test from "node:test";
import {
  auditContext,
  auditInstructions,
  commonSenseContext,
  commonSenseCoreVersion,
  commonSenseCoreSchema,
  commonSenseExecutionInstructions,
  commonSenseInstructions,
  completionAuditSchema,
  connectCoreIntent,
  coreTargetRefs,
  intentContinuityProblem,
  normalizeCompletionAudit,
  parseStructuredModelOutput,
  toolSelectionContext,
  toolSelectionInstructions,
  toolSelectionSchema,
} from "../src/common-sense-core.mjs";
import { nativeCapabilityManifest } from "../src/native-capabilities.mjs";
import { orientationOutput } from "./orientation-fixture.mjs";

function parseOrientation(value, schema) {
  return parseStructuredModelOutput(JSON.stringify(orientationOutput(value)), schema, "Orientation");
}

function validCore() {
  return {
    version: commonSenseCoreVersion,
    mode: "act",
    objective: "Complete the three selected to-dos.",
    conversationSummary: "The user selected three to-dos and wants all of them completed.",
    actions: [{
      instruction: "Complete all three selected to-dos.",
      targetRefs: [
        "agent-slayer://todos/7",
        "agent-slayer://todos/8",
        "agent-slayer://todos/9",
      ],
      targetSetRefs: [],
      relationshipSetRefs: [],
      unresolvedTargets: [],
      semanticRoles: [],
      mappings: [],
      outcomes: [{
        description: "The three selected to-dos in their completed final state.",
        targetRefs: [
          "agent-slayer://todos/7",
          "agent-slayer://todos/8",
          "agent-slayer://todos/9",
        ],
        cardinality: { minimum: 3, maximum: 3, basis: "request" },
      }],
    }],
    objectSets: [],
    relationshipSets: [],
    constraints: [],
    questions: [],
    capabilities: ["todos"],
    contextRequests: [],
    confirmedActionReferenceIds: [],
    temporalResolutions: [],
  };
}

test("the common-sense core is compact, batch-shaped, and contains no tool planning", () => {
  const schema = commonSenseCoreSchema({
    capabilities: ["todos", "calendar"],
    objectRefs: [
      "agent-slayer://todos/7",
      "agent-slayer://todos/8",
      "agent-slayer://todos/9",
    ],
  });
  const value = validCore();
  const parsed = parseOrientation(value, schema);
  assert.deepEqual(Object.keys(parsed.actions[0]), ["instruction", "targets", "scope"]);
  assert.deepEqual(coreTargetRefs(value), value.actions[0].targetRefs);
  assert.equal(Object.hasOwn(schema.properties, "requiredTools"), false);
  assert.equal(Object.hasOwn(schema.properties, "audit"), false);
  assert.equal(Object.hasOwn(schema.properties, "conversationState"), false);
  assert.equal(Object.hasOwn(schema.properties, "completionCriteria"), false);
  assert.equal(Object.hasOwn(
    schema.properties.actions.items.properties.scope.items.anyOf[2].properties,
    "objectType",
  ), false);
  assert.equal(Object.hasOwn(
    schema.properties.actions.items.properties.targets.items.anyOf.at(-1).properties,
    "objectType",
  ), false);
  const orientationRoleSchema = schema.$defs.semanticRole;
  assert.equal(Object.hasOwn(orientationRoleSchema.properties, "containerRole"), false);
  assert.equal(Object.hasOwn(orientationRoleSchema.properties, "sameCountAs"), false);
  assert.ok(orientationRoleSchema.required.includes("container"));
  assert.equal(
    orientationRoleSchema.properties.container.anyOf[0].$ref,
    "#/$defs/semanticRole",
  );
  const orientationMappingSchema = schema.properties.actions.items.properties.scope.items.anyOf[1];
  assert.ok(orientationMappingSchema.required.includes("sourceRole"));
  assert.ok(orientationMappingSchema.required.includes("destinationRole"));
  assert.match(schema.properties.mode.description, /act only when.*mutation/i);
  const connected = connectCoreIntent(parsed);
  assert.deepEqual(connected, connectCoreIntent(value));
  assert.equal(connected.actions[0].actionId, "action_1");
  assert.equal(connected.actions[0].outcomes[0].outcomeId, "outcome_1");
  assert.equal(intentContinuityProblem(connected), null);
});

test("the core represents singular containers and plural member preservation explicitly", () => {
  const schema = commonSenseCoreSchema({
    capabilities: ["todos", "things"],
    objectRefs: ["agent-slayer://todo-groups/14"],
  });
  const value = {
    ...validCore(),
    objective: "Convert the selected to-do group into a Things group without collapsing its items.",
    conversationSummary: "Family Documents is one selected group containing item(s) to preserve.",
    capabilities: ["todos", "things"],
    actions: [{
      instruction: "Create one corresponding Things group and one Thing for every source item.",
      targetRefs: ["agent-slayer://todo-groups/14"],
      targetSetRefs: [],
      relationshipSetRefs: [],
      unresolvedTargets: [],
      semanticRoles: [],
      mappings: [{
        sourceRole: {
          role: "source_members", description: "every item in the selected group", multiplicity: "one_or_more",
          container: {
            role: "source_group", description: "the selected to-do group", multiplicity: "one",
            container: null,
          },
        },
        destinationRole: {
          role: "destination_members", description: "Things corresponding to every source item", multiplicity: "one_or_more",
          container: {
            role: "destination_group", description: "the corresponding Things group", multiplicity: "one",
            container: null,
          },
        },
        shape: "one_to_one",
        coverage: "all", preserveMemberBoundaries: true,
      }],
      outcomes: [{
        description: "One Things group containing separately preserved corresponding members.",
        targetRefs: [], cardinality: { minimum: 1, maximum: 1, basis: "request" },
      }],
    }],
  };
  const parsed = parseOrientation(value, schema);
  assert.equal(parsed.actions[0].scope[0].sourceRole.role, "source_members");
  const connected = connectCoreIntent(parsed);
  assert.equal(intentContinuityProblem(connected), null);
  assert.equal(connected.actions[0].semanticRoles[3].sameCountAs, "source_members");
  assert.equal(connected.actions[0].mappings[0].preserveMemberBoundaries, true);

  connected.actions[0].mappings[0].toRole = "missing_members";
  assert.match(intentContinuityProblem(connected), /references an unknown role/u);
});

test("a simple Orientation action preserves an unresolved locator without scope rules", () => {
  const schema = commonSenseCoreSchema({ capabilities: ["integration:accounting"] });
  const target = {
    slot: "import_job",
    description: "Resolve the supplied accounting://statement-import-jobs/example reference.",
    semanticType: "Accounting import job",
    role: "source",
    cardinality: "one",
  };
  const value = {
    ...orientationOutput(validCore()),
    capabilities: ["integration:accounting"],
    actions: [{
      instruction: "Prepare a pending transaction-list preview and stop for approval.",
      targets: [{ kind: "unresolved", ...target }],
      scope: [],
    }],
  };
  const parsed = parseStructuredModelOutput(JSON.stringify(value), schema, "Orientation");
  const [action] = connectCoreIntent(parsed).actions;
  assert.deepEqual(action.unresolvedTargets, [target]);
  assert.deepEqual(action.targetRefs, []);
  assert.deepEqual(action.outcomes, []);
  assert.deepEqual(action.mappings, []);
});

test("self-contained mapping endpoints prevent the Accounting orientation dangling-role failure", () => {
  const schema = commonSenseCoreSchema({ capabilities: ["integration:accounting"] });
  const value = {
    ...validCore(),
    objective: "Create one pending transaction-list import preview.",
    conversationSummary: "The supplied Accounting import job contains dated movements to preview.",
    capabilities: ["integration:accounting"],
    actions: [{
      instruction: "Extract every dated movement into the pending preview without committing it.",
      targetRefs: [], targetSetRefs: [], relationshipSetRefs: [], unresolvedTargets: [],
      semanticRoles: [],
      mappings: [{
        sourceRole: {
          role: "dated_movements", description: "Movements extracted from the evidence", multiplicity: "unknown",
          container: {
            role: "import_work_item", description: "The supplied import work item", multiplicity: "one",
            container: null,
          },
        },
        destinationRole: {
          role: "previewed_movements", description: "Separate movements in the pending preview", multiplicity: "unknown",
          container: {
            role: "pending_import_preview", description: "The uncommitted Accounting import preview", multiplicity: "one",
            container: null,
          },
        },
        shape: "one_to_one", coverage: "all", preserveMemberBoundaries: true,
      }],
      outcomes: [{
        description: "One pending import preview", targetRefs: [],
        cardinality: { minimum: 1, maximum: 1, basis: "request" },
      }],
    }],
  };

  const connected = connectCoreIntent(
    parseOrientation(value, schema),
  );
  assert.deepEqual(
    connected.actions[0].semanticRoles.map(({ role }) => role),
    ["import_work_item", "dated_movements", "pending_import_preview", "previewed_movements"],
  );
  assert.equal(connected.actions[0].semanticRoles[3].containerRole, "pending_import_preview");
  assert.equal(connected.actions[0].semanticRoles[3].sameCountAs, "dated_movements");
  assert.deepEqual(connected.actions[0].mappings, [{
    fromRole: "dated_movements", toRole: "previewed_movements",
    shape: "one_to_one", coverage: "all", preserveMemberBoundaries: true,
  }]);
  assert.equal(intentContinuityProblem(connected), null);
});

test("nested containers merge repeated Accounting roles without an order convention", () => {
  const schema = commonSenseCoreSchema({ capabilities: ["integration:accounting"] });
  const importJob = {
    role: "import_job", description: "The specified pending Accounting import job",
    multiplicity: "one", container: null,
  };
  const sourceEvidence = {
    role: "source_evidence", description: "The complete copied source evidence",
    multiplicity: "one", container: importJob,
  };
  const pendingPreview = {
    role: "pending_import_preview", description: "The uncommitted import preview",
    multiplicity: "one", container: importJob,
  };
  const value = {
    ...validCore(),
    objective: "Create an uncommitted import preview from the complete evidence.",
    capabilities: ["integration:accounting"],
    actions: [{
      instruction: "Preview every dated source movement without committing it.",
      targetRefs: [], targetSetRefs: [], relationshipSetRefs: [], unresolvedTargets: [],
      semanticRoles: [
        importJob,
        {
          role: "selected_account", description: "The already-selected account",
          multiplicity: "one", container: importJob,
        },
        sourceEvidence,
      ],
      mappings: [{
        sourceRole: {
          role: "dated_source_movements", description: "All dated movements for the account",
          multiplicity: "many", container: sourceEvidence,
        },
        destinationRole: {
          role: "preview_movements", description: "Corresponding preview movements",
          multiplicity: "many", container: pendingPreview,
        },
        shape: "one_to_one", coverage: "all", preserveMemberBoundaries: true,
      }],
      outcomes: [{
        description: "One uncommitted import preview", targetRefs: [],
        cardinality: { minimum: 1, maximum: 1, basis: "request" },
      }],
    }],
  };

  const connected = connectCoreIntent(
    parseOrientation(value, schema),
  );
  assert.deepEqual(connected.actions[0].semanticRoles.map(({ role }) => role), [
    "import_job", "selected_account", "source_evidence", "dated_source_movements",
    "pending_import_preview", "preview_movements",
  ]);
  assert.equal(intentContinuityProblem(connected), null);
});

test("a selected contact can own one detail per member of a plural mapping", () => {
  const targetRefs = ["agent-slayer://contacts/1647", "agent-slayer://contacts/1648"];
  const selectedSet = "agent-slayer://reference-sets/objects/67e858444d3841b3e89894f8";
  const schema = commonSenseCoreSchema({
    capabilities: ["contacts"], objectRefs: targetRefs, objectSetRefs: [selectedSet],
  });
  const sourceRole = {
    role: "selected_contact", description: "The two selected contacts",
    multiplicity: "many", container: null,
  };
  const destinationRole = {
    role: "added_youtube_handle_detail", description: "One YouTube handle detail for each selected contact",
    multiplicity: "many",
    container: { ...sourceRole, description: "The contact that owns the detail", multiplicity: "one" },
  };
  const mapping = {
    sourceRole, destinationRole, shape: "one_to_one", coverage: "all", preserveMemberBoundaries: true,
  };
  const value = {
    ...orientationOutput(validCore()),
    objective: "Add each selected contact’s YouTube handle as an Other contact detail.",
    conversationSummary: "The selected contacts use their handles as display names.",
    capabilities: ["contacts"],
    actions: [{
      instruction: "Add each selected contact's existing handle as an Other detail labeled YouTube handle.",
      targets: [{ kind: "object_set", ref: selectedSet }],
      scope: [sourceRole, mapping, {
        description: "Each contact has its own labeled detail.",
        targetRefs, cardinality: { minimum: 2, maximum: 2, basis: "request" },
      }],
    }],
  };
  const connect = () => connectCoreIntent(
    parseStructuredModelOutput(JSON.stringify(value), schema, "Orientation"),
  );
  const connected = connect();
  const [action] = connected.actions;
  assert.equal(intentContinuityProblem(connected), null);
  assert.deepEqual(action.targetSetRefs, [selectedSet]);
  assert.deepEqual(action.outcomes[0].targetRefs, targetRefs);
  assert.deepEqual(action.semanticRoles.map(({ role, multiplicity, containerRole, sameCountAs }) => (
    { role, multiplicity, containerRole, sameCountAs }
  )), [
    { role: sourceRole.role, multiplicity: "many", containerRole: null, sameCountAs: null },
    { role: destinationRole.role, multiplicity: "many", containerRole: sourceRole.role, sameCountAs: sourceRole.role },
  ]);
  assert.deepEqual(action.mappings, [{
    fromRole: sourceRole.role, toRole: destinationRole.role,
    shape: "one_to_one", coverage: "all", preserveMemberBoundaries: true,
  }]);

  // Even when a nested owner is visited first, the endpoint supplies the action-wide count.
  value.actions[0].scope[0] = destinationRole;
  assert.equal(intentContinuityProblem(connect()), null);
  // Two incompatible action-wide counts still fail validation.
  value.actions[0].scope[0] = { ...sourceRole, multiplicity: "one" };
  assert.match(intentContinuityProblem(connect()), /duplicate semantic role selected_contact/u);
});

test("read-only work is answer mode and current receipts can correct factual premises", () => {
  assert.match(commonSenseInstructions, /rejects an object the agent just created by mistake/i);
  assert.match(commonSenseExecutionInstructions(validCore(), []), /Tool results are authoritative for current facts/);
  assert.match(commonSenseExecutionInstructions(validCore(), []), /successful owning-domain read is sufficient evidence/);
  assert.match(commonSenseExecutionInstructions(validCore(), []), /nested dot paths/);
  assert.match(commonSenseExecutionInstructions(validCore(), []), /never fabricate missing records/i);
  const audit = auditContext({
    core: validCore(), receipts: [], executorResponse: "There are 63 current records.",
  });
  assert.match(audit, /receipts are authoritative for current facts/i);
  assert.match(auditInstructions, /factual premises about current data/i);
  assert.match(auditInstructions, /preserve exact bound sets/i);
});

test("completion audits distinguish missing user intent from executable repair", () => {
  assert.match(completionAuditSchema.properties.outcome.description, /callable tools do not resolve/i);
  assert.match(completionAuditSchema.properties.repairInstructions.description, /asking the user is not a repair/i);
  assert.match(auditInstructions, /requiresUserInput=true/i);
  assert.match(auditInstructions, /existence of callable.*tools does not make.*repairable/i);
  assert.match(auditInstructions, /ordinary delete, remove, and archive language through the owning resourceLifecycle/i);
  assert.match(auditInstructions, /never claim permanent erasure/i);
  assert.match(auditInstructions, /qualitative filters such as morning/i);
  assert.match(auditInstructions, /borderline candidate.*needs_information.*never repair_needed/i);

  const contradictory = {
    version: 1,
    outcome: "repair_needed",
    requiresUserInput: true,
    missingInformation: ["Should the replacement morning routine run daily or weekdays only?"],
    summary: "The source routines have conflicting recurrences.",
    satisfied: ["The exact source routines were read."],
    remaining: ["Choose one recurrence for the replacement routine."],
    responseCorrection: null,
    repairInstructions: ["Ask the user to choose daily or weekdays."],
  };
  const parsed = parseStructuredModelOutput(
    JSON.stringify(contradictory), completionAuditSchema, "Audit",
  );
  assert.deepEqual(normalizeCompletionAudit(parsed), {
    ...contradictory,
    outcome: "needs_information",
    repairInstructions: [],
  });
});

test("the core rejects unavailable capability families, context views, and object references", () => {
  const schema = commonSenseCoreSchema({
    capabilities: ["todos"],
    contextViewIds: ["todos.active_groups"],
    objectRefs: [
      "agent-slayer://todos/7",
      "agent-slayer://todos/8",
      "agent-slayer://todos/9",
    ],
  });
  const wrongCapability = validCore();
  wrongCapability.capabilities = ["calendar"];
  assert.throws(
    () => parseOrientation(wrongCapability, schema),
    /capabilities\[0\] must be one of/,
  );

  const wrongContext = validCore();
  wrongContext.contextRequests = ["contacts.active_tags"];
  assert.throws(
    () => parseOrientation(wrongContext, schema),
    /contextRequests\[0\] must be one of/,
  );

  const wrongObject = validCore();
  wrongObject.actions[0].targetRefs = ["agent-slayer://todos/10"];
  assert.throws(
    () => parseOrientation(wrongObject, schema),
    /targets\[0\] does not match any allowed schema/,
  );
});

test("orientation contains families and selections but no exact tool catalog", () => {
  const context = commonSenseContext({
    requestId: "request-1",
    requestEventSeq: 9,
    requestText: "Complete these.",
    recentConversation: [],
    capabilityCatalog: [{
      capability: "todos",
      title: "To-dos",
      summary: "Read and manage personal to-dos.",
      tools: [{ name: "todo_complete_batch", summary: "Complete many to-dos." }],
      contextViews: [],
    }],
    selectedObjectCandidates: [{
      mention: "@Task 7 — To-do #7",
      type: "todos.personal_task",
      source: "native:todos",
      id: 7,
      ref: "agent-slayer://todos/7",
      display: "Task 7",
    }],
    availableObjectReferences: [{
      mention: "Earlier to-do results",
      role: "subject",
      type: "todos.personal_task",
      source: "native:todos",
      objects: [{ id: 8, ref: "agent-slayer://todos/8", display: "Task 8" }],
      sourceEventSeqs: [8],
    }],
  });
  assert.match(context, /Exact current request/);
  assert.match(context, /agent-slayer:\/\/todos\/7/);
  assert.match(context, /todos \(To-dos\)/);
  assert.match(context, /available identity evidence, not a target list/i);
  assert.match(context, /never copy the whole group/i);
  assert.doesNotMatch(context, /todo_complete_batch/);
  assert.match(commonSenseInstructions, /common-sense orientation/i);
  assert.match(commonSenseInstructions, /select the relevant capability families.*Leave exact tools/i);
  assert.match(commonSenseInstructions, /prioritize the current request and explicit composer selections/i);
  assert.match(commonSenseInstructions, /lookup values alone do not establish how many distinct objects exist/i);
  assert.match(commonSenseInstructions, /one destination or preview can contain many members/i);
  assert.match(commonSenseInstructions, /item\(s\).*one_or_more/i);
  assert.match(auditInstructions, /one aggregate does not satisfy.*one-to-one/is);
  assert.match(auditInstructions, /missing or partial mechanical outcome-reference correlation/i);
});

test("tool selection is compact, schema-free, and cannot invent a tool", () => {
  const schema = toolSelectionSchema({ toolNames: ["todo_list", "todo_complete_batch"] });
  const value = {
    version: 1,
    summary: "Read the current to-dos, then complete the exact requested batch if needed.",
    selectedTools: ["todo_list", "todo_complete_batch"],
  };
  assert.deepEqual(parseStructuredModelOutput(JSON.stringify(value), schema, "Tool selection"), value);
  assert.throws(() => parseStructuredModelOutput(JSON.stringify({
    ...value,
    selectedTools: ["invented_tool"],
  }), schema, "Tool selection"), /selectedTools\[0\] must be one of/);
  const context = toolSelectionContext({
    requestText: "Complete these to-dos.",
    core: validCore(),
    capabilityCatalog: [{
      capability: "todos",
      title: "To-dos",
      summary: "Read and manage personal to-dos.",
      tools: [{ name: "todo_complete_batch", summary: "Complete exact to-dos in one batch." }],
    }],
  });
  assert.match(context, /todo_complete_batch/);
  assert.match(context, /provider-published routing summaries, not callable schemas/i);
  assert.doesNotMatch(context, /inputSchema|additionalProperties/);
  assert.match(toolSelectionInstructions, /Do not predict arguments, results, call order/i);
  assert.match(commonSenseInstructions, /bare confirmation of one prepared change.*record its exact reference without adding an outcome/i);
});

test("orientation distinguishes first-class objects from relationship effects", () => {
  const contacts = nativeCapabilityManifest("contacts");
  const catalogResource = (resource) => ({
    ...resource,
    operations: Object.fromEntries(
      Object.keys(resource.operations).map((operation) => [operation, { available: true }]),
    ),
  });
  const context = commonSenseContext({
    requestId: "request-contact-tags",
    requestEventSeq: 9,
    requestText: "Tag these contacts as St. Mary School.",
    recentConversation: [],
    capabilityCatalog: [{
      capability: contacts.id,
      title: contacts.title,
      summary: contacts.summary,
      objectTypes: contacts.resources.filter(({ kind }) => kind === "object").map(catalogResource),
      relationships: contacts.resources
        .filter(({ kind }) => kind === "relationship")
        .map(catalogResource),
      contextViews: [],
    }],
  });
  assert.match(context, /object:contacts\.contact \[CREATE\/READ\/UPDATE\/DELETE\]/u);
  assert.match(context, /relationship:contacts\.contact_tag \[LINK\/READ\/UPDATE\/UNLINK\]/u);
  assert.match(context, /relationships describe edges and must never be recast as outcomes/i);
  assert.match(context, /tag assignment.*do not invent an outcome object/is);
});

test("orientation exposes matched declared vocabulary without hard-coded domain terms", () => {
  const context = commonSenseContext({
    requestId: "request-special-widget",
    requestEventSeq: 10,
    requestText: "Add a special widget.",
    recentConversation: [],
    capabilityCatalog: [{
      capability: "widgets",
      title: "Widgets",
      summary: "Manage widgets.",
      aliases: ["special widget"],
      objectTypes: [],
      relationships: [],
      contextViews: [],
    }],
  });
  assert.match(context, /matched request vocabulary: "special widget" \(declared capability alias\)/i);
  assert.match(context, /matched request vocabulary is strong routing evidence/i);
});

test("orientation receives the compact journal object and batch semantics for tracker values", () => {
  const journal = nativeCapabilityManifest("journal");
  const orientation = commonSenseContext({
    requestId: "request-journal-measurements",
    requestEventSeq: 9,
    requestText: "log 100 sit ups and 5 minutes stretching",
    recentConversation: [],
    capabilityCatalog: [{
      capability: journal.id,
      title: journal.title,
      summary: journal.summary,
      objectTypes: [],
      contextViews: [],
    }],
  });
  assert.match(orientation, /tracker is one series with one canonical unit/u);
  assert.match(orientation, /each entry belongs to one tracker/u);
  assert.match(orientation, /values for different trackers requested together form one batch of separate entries/iu);
  assert.doesNotMatch(orientation, /journal_add|tracker_create|journal_import/u);
});

test("orientation and execution preserve exact selected recurring occurrences", () => {
  const selectedObjectCandidates = ["2026-10-21T20:15:00.000Z", "2026-10-28T20:15:00.000Z"]
    .map((occurrenceStartsAtUtc) => ({
      mention: "@Vince Art Class", type: "calendar.event", source: "native:calendar",
      id: 2948, ref: "agent-slayer://calendar-events/2948", display: "Vince Art Class",
      occurrenceStartsAtUtc,
    }));
  const orientation = commonSenseContext({
    requestId: "request-occurrences",
    requestEventSeq: 9,
    requestText: "Move these to Thursday.",
    recentConversation: [],
    capabilityCatalog: [{
      capability: "calendar", title: "Calendar", summary: "Manage calendar events.",
      tools: [], contextViews: [],
    }],
    selectedObjectCandidates,
  });
  assert.match(orientation, /2026-10-21T20:15:00\.000Z/u);
  assert.match(orientation, /2026-10-28T20:15:00\.000Z/u);
  assert.match(orientation, /one-occurrence rather than whole-series scope/u);

  const execution = commonSenseExecutionInstructions(
    validCore(), [], [], [], selectedObjectCandidates,
  );
  assert.match(execution, /Exact selected calendar occurrences/u);
  assert.match(execution, /several entries share one recurring-master ref/u);
  assert.match(execution, /2026-10-28T20:15:00\.000Z/u);

  const audit = auditContext({
    core: validCore(), receipts: [], executorResponse: "Done.",
    selectedObjectCandidates,
  });
  assert.match(audit, /Exact selected calendar occurrences/u);
  assert.match(audit, /2026-10-21T20:15:00\.000Z/u);
});

test("orientation omits empty sections and serializes calendar evidence", () => {
  const context = commonSenseContext({
    requestId: "request-2",
    requestEventSeq: 10,
    requestText: "Move it tomorrow.",
    recentConversation: [],
    capabilityCatalog: [{
      capability: "calendar", title: "Calendar", summary: "Manage calendar events.",
      tools: [], contextViews: [],
    }],
    localCalendar: { today: "2026-10-14", tomorrow: "2026-10-15" },
  });
  assert.doesNotMatch(context, /Explicit composer selections/);
  assert.doesNotMatch(context, /Exact previously verified object references/);
  assert.doesNotMatch(context, /Explicitly invoked roles/);
  assert.doesNotMatch(context, /\[object Object\]/);
  assert.match(context, /"tomorrow": "2026-10-15"/);
});

test("the core can define and select exact relationship sets from supplied objects", () => {
  const requestId = "request-links";
  const relationshipRef = `agent-slayer://requests/${requestId}/relationship-sets/task-contacts`;
  const schema = commonSenseCoreSchema({
    requestId,
    capabilities: ["todos", "contacts"],
    objectRefs: ["agent-slayer://todos/7", "agent-slayer://contacts/70"],
  });
  const value = {
    ...validCore(),
    objective: "Link the task to its matching contact.",
    capabilities: ["todos", "contacts"],
    actions: [{
      instruction: "Apply the exact task-to-contact pairing.",
      targetRefs: [],
      targetSetRefs: [],
      relationshipSetRefs: [relationshipRef],
      unresolvedTargets: [],
      semanticRoles: [],
      mappings: [],
      outcomes: [],
    }],
    relationshipSets: [{
      ref: relationshipRef,
      display: "Task and matching contact",
      relationshipType: "todos.related_contact",
      fromType: "todos.personal_task",
      toType: "contacts.contact",
      edges: [{
        fromRef: "agent-slayer://todos/7",
        toRef: "agent-slayer://contacts/70",
      }],
    }],
  };
  assert.deepEqual(connectCoreIntent(parseOrientation(value, schema)), connectCoreIntent(value));
});

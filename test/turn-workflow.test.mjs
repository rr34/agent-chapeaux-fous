import assert from "node:assert/strict";
import test from "node:test";
import { commonSenseCoreVersion } from "../src/common-sense-core.mjs";
import { RequestCompiler } from "../src/request-compiler.mjs";
import { attachModelInputAttachments } from "../src/model-input-attachments.mjs";
import { needsPriorOperationalEvidence, SlayerRuntime } from "../src/runtime.mjs";
import { ToolRegistry } from "../src/tools/registry.mjs";
import { registerNativeCapabilities } from "../src/native-capabilities.mjs";
import { registerNativeObjectContextView } from "../src/native-object-search.mjs";
import { objectInputBindingsMetadataKey } from "../src/object-input-bindings.mjs";
import { orientationOutput } from "./orientation-fixture.mjs";

function usage(totalTokens) {
  return {
    tokenUsage: {
      inputTokens: totalTokens - 5,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 5,
      reasoningOutputTokens: 0,
      totalTokens,
    },
  };
}

function completed(text, totalTokens = 20) {
  return {
    text,
    threadId: null,
    turnId: `turn-${totalTokens}`,
    status: "completed",
    messages: [],
    events: [],
    usage: usage(totalTokens),
  };
}

function core(overrides = {}) {
  const value = {
    version: commonSenseCoreVersion,
    mode: "act",
    objective: "Update the selected object.",
    conversationSummary: "The user wants the selected object updated.",
    actions: [{ instruction: "Update the selected object.", targetRefs: [] }],
    constraints: [],
    questions: [],
    capabilities: ["calendar"],
    contextRequests: [],
    confirmedActionReferenceIds: [],
    temporalResolutions: [],
    ...overrides,
  };
  return orientationOutput({
    ...value,
    objectSets: value.objectSets ?? [],
    relationshipSets: value.relationshipSets ?? [],
  });
}

function fakeLedger({
  conversation = null, conversationState = null, actionReferences = [], referencedExchanges = [], toolReceipts = [],
} = {}) {
  const events = [];
  const sequences = new Map([["event-current", 9]]);
  let nextSequence = 10;
  return {
    events,
    append(event) {
      const eventId = `event-${nextSequence}`;
      events.push({ ...event, eventId, eventSeq: nextSequence, occurredAtMs: nextSequence * 10 });
      sequences.set(eventId, nextSequence);
      nextSequence += 1;
      return eventId;
    },
    eventSequence(eventId) { return sequences.get(eventId) ?? null; },
    conversationBoundaryEventSeq() { return 0; },
    latestConversationState() { return structuredClone(conversationState); },
    activeDeferredActionReferences() { return structuredClone(actionReferences); },
    referencedExchangesForRequest() { return structuredClone(referencedExchanges); },
    toolReceiptList({ requestId, limit = 20 }) {
      const receipts = toolReceipts
        .filter((receipt) => requestId == null || receipt.requestId === requestId)
        .slice(0, limit);
      return { receipts: structuredClone(receipts), count: receipts.length, hasMore: false };
    },
    recentConversation() {
      return conversation ?? [{
        eventSeq: 4,
        requestId: "request-prior",
        role: "assistant",
        content: "The selected event is ready to update.",
      }];
    },
  };
}

function contextBuilder() {
  return {
    async build(_requestId, _requestText, options) {
      const prepared = options.preparedCapabilityContext ?? [];
      const developerInstructions = [
        "BOUNDED APPLICATION CONTEXT",
        ...prepared.map(({ heading, text }) => `# ${heading}\n${text}`),
      ].join("\n\n");
      return {
        text: developerInstructions,
        developerInstructions,
        requestAttachmentInput: null,
        profileFacts: [],
        activeProfileFactCount: 0,
        relevantProfileTypes: [],
        relevantProfileQuestions: [],
        localCalendar: "Wednesday 2026-10-14; Thursday 2026-10-15; Friday 2026-10-16",
        history: [],
        contextBudget: { truncated: false },
        attachment: options.attachment ?? null,
      };
    },
  };
}

for (const correctDraft of [true, false]) {
  test(`a blocked audit ${correctDraft ? "passes through an accurate draft" : "corrects a misleading draft"}`, async () => {
    const requests = [];
    const ledger = fakeLedger();
    const registry = new ToolRegistry();
    registerNativeCapabilities(registry);
    const blocker = "november.csv · Joint Savings";
    const sourceRef = "accounting://statement-import-jobs/774c8664-3ec3-4b6f-b565-31602a92d319";
    registry.withCapability("calendar").register({
      name: "test_start_import",
      description: "Start the selected import.",
      annotations: { readOnlyHint: false, destructiveHint: false },
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
      async execute() { throw new Error(`Finish or restart ${blocker} (${sourceRef}).`); },
    });
    const response = `No preview was created. Finish or restart ${blocker} (${sourceRef}) in Accounting before trying again.`;
    const runtime = runtimeWith({
      registry, ledger, requests,
      runTurn: async (payload, index) => {
        if (index === 0) return completed(JSON.stringify(core()));
        if (index === 1) {
          const result = await payload.onToolCall({ callId: "start-import", tool: "test_start_import", arguments: {} });
          assert.equal(result.ok, false);
          return completed(correctDraft ? response : "The preview is ready.");
        }
        assert.equal(index, 2);
        assert.match(payload.developerInstructions, /november\.csv · Joint Savings/);
        return completed(JSON.stringify({
          version: 1,
          outcome: "blocked",
          requiresUserInput: false,
          missingInformation: [],
          summary: "The proposed response was checked against the failed import receipt.",
          satisfied: ["Resolved the requested import."],
          remaining: ["Create the requested preview."],
          responseCorrection: correctDraft ? null : {
            reason: "The draft claims a preview exists despite the start failure.",
            replacement: response,
          },
          repairInstructions: [],
        }));
      },
    });
    assert.equal(await runtime.run({
      requestId: "request-blocked-import", requestEventId: "event-current",
      text: "Create the requested preview.",
    }), response);
    assert.equal(requests.length, 3);
  });
}

test("prior receipt evidence requires an actual operational continuation", () => {
  assert.equal(needsPriorOperationalEvidence(
    "The MP3s should relate exactly to that booklet text. Import music and use web as necessary.",
    [],
    [],
  ), false);
  assert.equal(needsPriorOperationalEvidence("Resume the existing accounting import.", [], []), true);
  assert.equal(needsPriorOperationalEvidence("Can you apply that now?", [], []), true);
  assert.equal(needsPriorOperationalEvidence("You can connect the remaining records.", [], []), true);
  assert.equal(needsPriorOperationalEvidence("I want to see the description of the job.", [], []), true);
});

test("orientation gets the exact entries from the preceding receipt-backed journal batch", async () => {
  const entry = (id, sourceEventSeq) => ({
    mention: "Journal entry returned by journal_add", role: "subject", type: "journal.entry", source: "native:journal",
    objects: [{ id, ref: `agent-slayer://journal-entries/${id}`, display: `Exercise measurement ${id}` }],
    sourceEventSeqs: [sourceEventSeq],
  });
  const ledger = fakeLedger({
    conversation: [
      { requestId: "older", role: "assistant", content: "Done.", objectReferences: [entry(303, 3)] },
      { requestId: "prior", role: "assistant", content: "Done.", objectReferences: [entry(317, 5), entry(318, 6)] },
    ],
    toolReceipts: [5, 6].map((receiptEventSeq) => ({
      requestId: "prior", tool: "journal_add", status: "complete", ok: true, receiptEventSeq,
    })),
  });
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const runtime = runtimeWith({
    registry, ledger, requests: [],
    runTurn: async ({ developerInstructions }) => {
      assert.match(developerInstructions, /agent-slayer:\/\/journal-entries\/317/u);
      assert.match(developerInstructions, /agent-slayer:\/\/journal-entries\/318/u);
      assert.doesNotMatch(developerInstructions, /agent-slayer:\/\/journal-entries\/303/u);
      throw new Error("Orientation input verified");
    },
  });
  await assert.rejects(runtime.run({
    requestId: "follow-up", requestEventId: "event-current",
    text: "Can you change the times of those two logs to this morning at 9?",
  }), /Orientation input verified/u);
});

test("a definite job follow-up keeps the native task primary key and owning capability", async () => {
  const requests = [];
  const taskRef = "agent-slayer://todos/471";
  const ledger = fakeLedger({
    conversation: [{
      eventSeq: 53998,
      requestId: "request-update-watch-job",
      role: "assistant",
      content: "Updated Watch Jobs item 172 for Jim Frohlich.",
      objectReferences: [{
        mention: "To-do returned by todo_update",
        role: "subject",
        type: "todos.personal_task",
        source: "native:todos",
        objects: [{
          id: 471,
          ref: taskRef,
          display: "Watch Job — Jim Frohlich — six watches",
        }],
        sourceEventSeqs: [53997],
      }],
    }],
  });
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("todos", {}, {
    todo_list: { allowUnboundInputs: true, objectTypes: ["todos.personal_task"] },
  }).register({
    name: "todo_list",
    description: "Read exact native personal to-dos by their database primary IDs.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        personal_task_ids: {
          type: "array", items: { type: "integer", minimum: 1 },
        },
      },
      required: ["personal_task_ids"],
    },
    outputSchema: { type: "object", properties: { tasks: { type: "array" } } },
    readResultCollectionPaths: ["/tasks"],
    async execute({ personal_task_ids }) {
      assert.deepEqual(personal_task_ids, [471]);
      return { tasks: [{
        personal_task_id: 471,
        todo_group_id: 10,
        sequence: 172,
        group_name: "Watch Jobs",
        text: "Watch Job — Jim Frohlich — six watches",
        status: "todo",
        ref: taskRef,
      }] };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    toolSelectionRunTurn: async (payload) => {
      const available = payload.outputSchema.properties.selectedTools.items.enum;
      assert.ok(available.includes("todo_list"),
        "the exact selected native task must make its owning read capability callable");
      return completed(JSON.stringify({
        version: 1,
        summary: "Read the exact native personal to-do.",
        selectedTools: ["todo_list"],
      }));
    },
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.match(payload.developerInstructions, /"personal_task_id":\s*471/u);
        assert.doesNotMatch(payload.developerInstructions, /"personal_task_id":\s*172/u);
        return completed(JSON.stringify(core({
          mode: "answer",
          objective: "Show the description of the previously updated watch job.",
          conversationSummary: "The user means the native Watch Jobs task just updated.",
          actions: [{
            instruction: "Read the previously updated watch job.",
            targetRefs: [taskRef],
          }],
          // Simulate omission of the semantic capability. The exact selected
          // object still deterministically contributes its owning capability.
          capabilities: [],
        })));
      }
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "read-watch-job-471",
        tool: "todo_list",
        arguments: {
          personal_task_ids: [471],
          result_filter: {
            collection_path: null,
            query: null,
            match_mode: "all_terms",
            include_fields: [],
            exclude_fields: [],
            max_items: 1,
            max_characters: 5_000,
          },
        },
      });
      assert.equal(result.ok, true, result.error);
      return completed("Watch Job — Jim Frohlich — six watches", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-watch-job-description",
    requestEventId: "event-current",
    text: "I want to see the description of the job.",
  }), "Watch Job — Jim Frohlich — six watches");
  assert.equal(requests.length, 2);
});

function workflowConfig() {
  return {
    model: "test-model",
    reasoningEffort: "high",
    orientationReasoningEffort: "medium",
    toolSelectionReasoningEffort: "medium",
    auditReasoningEffort: "low",
    repairReasoningEffort: "high",
    turnWorkflowEnabled: true,
    maxToolCalls: 8,
    systemPromptPath: "unused",
  };
}

function transport(runTurn, requests, toolSelectionRunTurn = null) {
  return {
    id: "test-transport",
    displayName: "Test model",
    describeRequest(payload) {
      return {
        transport: this.id,
        model: payload.model,
        reasoningEffort: payload.effort,
        conversationId: payload.conversationId,
        developerInstructions: payload.developerInstructions,
        input: payload.input,
        callableTools: structuredClone(payload.tools),
        structuredOutput: payload.outputSchema ?? null,
      };
    },
    async runTurn(payload) {
      if (payload.outputSchema?.properties?.selectedTools) {
        if (toolSelectionRunTurn) return toolSelectionRunTurn(payload);
        const selectedTools = payload.outputSchema.properties.selectedTools.items.enum ?? [];
        return completed(JSON.stringify({
          version: 1,
          summary: "Use the available tools that match the accepted intent.",
          selectedTools,
        }));
      }
      requests.push(payload);
      return runTurn(payload, requests.length - 1);
    },
  };
}

function runtimeWith({
  registry, ledger, runTurn, requests, contextBuilderOverride = null,
  toolSelectionRunTurn = null, objectReferenceFilter = undefined, shadowRequestSearch = null,
  assembleRequestInputs = null,
}) {
  const runtime = new SlayerRuntime({
    modelTransport: transport(runTurn, requests, toolSelectionRunTurn),
    registry,
    contextBuilder: contextBuilderOverride ?? contextBuilder(),
    requestCompiler: new RequestCompiler(),
    ledger,
    config: workflowConfig(),
    shadowRequestSearch,
    assembleRequestInputs,
    ...(objectReferenceFilter ? { objectReferenceFilter } : {}),
  });
  runtime.systemPrompt = "SYSTEM PROMPT";
  return runtime;
}

function calendarUpdateTool(registry, execute, source = "local") {
  registry.withCapability("calendar", {}, {
    calendar_event_update: { allowUnboundInputs: true },
  }).register({
    name: "calendar_event_update",
    source,
    description: "Update or cancel one exact stored calendar event. Null fields preserve their current values.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        calendar_event_id: { type: "integer", minimum: 1 },
        title: { type: ["string", "null"] },
        status: { type: ["string", "null"], enum: ["confirmed", "cancelled", null] },
      },
      required: ["calendar_event_id", "title", "status"],
    },
    execute,
  });
}

test("linked CSV evidence is assembled before orientation and stays visible during tool selection", async () => {
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const ledger = fakeLedger();
  const requests = [];
  const jobRef = "accounting://statement-import-jobs/fixture";
  registry.withCapability("files").register({
    name: "file_table_inspect",
    description: "Inspect the verified CSV.",
    annotations: { readOnlyHint: true },
    parameters: { type: "object", properties: { file_id: { type: "integer" } }, required: ["file_id"] },
    async execute({ file_id }) {
      assert.equal(file_id, 732);
      return { recordCount: 12 };
    },
  });
  let assemblies = 0;
  const runtime = runtimeWith({
    registry, ledger, requests,
    async assembleRequestInputs({ text }) {
      assert.equal(text, `How many transactions are in ${jobRef}?`);
      assemblies += 1;
      return [{
        source: "mcp:accounting", sourceRef: jobRef,
        summary: "Saved source evidence for the import is a transaction CSV.",
        objects: [], attachments: [],
        providerEvidenceFiles: [{
          objectType: "files.file", objectRole: "provider_evidence_source", id: 732, fileId: 732,
          ref: "agent-slayer://files/732", title: "trades.csv", originalFilename: "trades.csv",
          mimeType: "text/csv", byteSize: 1000,
        }],
      }];
    },
    async toolSelectionRunTurn(payload) {
      assert.match(payload.developerInstructions, /agent-slayer:\/\/files\/732/u);
      assert.match(payload.developerInstructions, /file_table_inspect/u);
      return completed(JSON.stringify({ version: 1, summary: "Inspect the CSV.", selectedTools: ["file_table_inspect"] }));
    },
    async runTurn(payload, index) {
      if (index === 0) {
        assert.equal(assemblies, 1);
        assert.match(payload.developerInstructions, /transaction CSV/u);
        assert.match(payload.developerInstructions, /agent-slayer:\/\/files\/732/u);
        assert.equal(payload.tools.length, 0);
        return completed(JSON.stringify(core({
          mode: "answer", objective: "Count the CSV transactions.", capabilities: ["files"], actions: [],
        })));
      }
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "inspect", tool: "file_table_inspect",
        arguments: { file_id: 732, result_filter: {
          collection_path: null, query: null, match_mode: "all_terms", include_fields: [],
          exclude_fields: [], max_items: 10, max_characters: 1000,
        } },
      });
      assert.equal(result.ok, true, result.error);
      return completed("There are 12 transactions.");
    },
  });
  assert.equal(await runtime.run({
    requestId: "assemble-csv", text: `How many transactions are in ${jobRef}?`,
  }), "There are 12 transactions.");
  assert.equal(assemblies, 1);
});

test("new receipt evidence can return to orientation once without repeating a write", async () => {
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const ledger = fakeLedger();
  const requests = [];
  let writes = 0;
  const attachment = {
    mediaKind: "document", mimeType: "application/pdf", filename: "linked-spec.pdf",
    dataBase64: Buffer.from("private PDF test fixture").toString("base64"),
  };
  calendarUpdateTool(registry, async () => {
    writes += 1;
    return attachModelInputAttachments({
      updated: true, newEvidence: "The rest of the instructions are in the linked spec.",
    }, [attachment]);
  }, "mcp:calendar-fixture");
  let selections = 0;
  const runtime = runtimeWith({
    registry, ledger, requests,
    async toolSelectionRunTurn(payload) {
      selections += 1;
      if (selections === 2) assert.match(payload.developerInstructions, /linked spec/u);
      return completed(JSON.stringify({
        version: 1, summary: "Update the event.", selectedTools: ["calendar_event_update"],
      }));
    },
    async runTurn(payload, index) {
      if (payload.outputSchema?.properties?.outcome) {
        return completed(JSON.stringify({
          version: 1, outcome: "complete", requiresUserInput: false, missingInformation: [],
          summary: "The event was updated.", satisfied: ["The event was updated."],
          remaining: [], responseCorrection: null, repairInstructions: [],
        }));
      }
      if (payload.outputSchema) {
        assert.ok(index === 0 || index === 2);
        if (index === 2) assert.match(payload.developerInstructions, /linked spec/u);
        return completed(JSON.stringify(core()));
      }
      const writeCall = {
        callId: `update-${index}`, tool: "calendar_event_update",
        arguments: { calendar_event_id: 1, title: "Updated", status: null },
      };
      assert.equal(payload.tools.some(({ name }) => name === "return_to_orientation"), false);
      if (index === 1) {
        const receipt = await payload.onToolCall(writeCall);
        assert.ok(receipt.controlTransfer.tools.some(({ name }) => name === "return_to_orientation"));
        await payload.onEvent({ type: "request.started" });
        const restart = await payload.onToolCall({
          callId: "restart", tool: "return_to_orientation",
          arguments: { receipt_event_seq: receipt.receiptEventSeq, reason: "The linked spec defines the remaining work." },
        });
        assert.equal(restart.controlTransfer.type, "return_to_orientation");
        return completed("");
      }
      assert.equal(index, 3);
      assert.match(payload.developerInstructions, /linked spec/u);
      assert.doesNotMatch(payload.developerInstructions, new RegExp(attachment.dataBase64, "u"));
      assert.deepEqual(payload.assembledAttachments, [attachment]);
      assert.equal(payload.maxToolCalls, workflowConfig().maxToolCalls - 2);
      const duplicate = await payload.onToolCall(writeCall);
      assert.equal(duplicate.ok, false);
      assert.match(duplicate.error, /already has a receipt/u);
      return completed("Updated the event.");
    },
  });
  assert.equal(await runtime.run({ requestId: "return-to-orientation", text: "Update my event." }), "Updated the event.");
  assert.equal(writes, 1);
  assert.equal(selections, 2);
  assert.equal(ledger.events.filter(({ type }) => type === "orientation.return").length, 1);
});

function calendarRoutineUpdateTool(registry, execute) {
  registry.withCapability("calendar", {}, {
    calendar_routine_update: { allowUnboundInputs: true },
  }).register({
    name: "calendar_routine_update",
    description: "Update or disable one reusable calendar routine.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        calendar_routine_id: { type: "integer", minimum: 1 },
        version: { type: "string" },
        disabled: { type: ["boolean", "null"] },
      },
      required: ["calendar_routine_id", "version", "disabled"],
    },
    execute,
  });
}

test("the normal mutation path orients, selects tools without schemas, executes, and skips semantic audit", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const search = Promise.withResolvers();
  let lookupQuery;
  let updates = 0;
  calendarUpdateTool(registry, async (argumentsObject) => {
    updates += 1;
    return { updated: true, event: { calendar_event_id: argumentsObject.calendar_event_id, title: "Admin" } };
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    shadowRequestSearch: {
      search({ query }) {
        lookupQuery = query;
        return search.promise;
      },
    },
    toolSelectionRunTurn: async (payload) => {
      assert.match(payload.developerInstructions, /## Persistent intent state/u);
      assert.match(payload.developerInstructions, /"remaining":\s*\{/u);
      assert.match(payload.developerInstructions, /"cause":\s*\[\]/u);
      return completed(JSON.stringify({
        version: 1,
        summary: "Update the exact calendar event.",
        selectedTools: ["calendar_event_update"],
      }));
    },
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.equal(lookupQuery, "Rename event 3165 to Admin.");
        assert.equal(payload.tools.length, 0);
        assert.match(payload.developerInstructions, /Common-sense orientation/);
        assert.doesNotMatch(payload.developerInstructions, /calendar_event_update/);
        assert.match(payload.developerInstructions, /selected event is ready to update/);
        assert.doesNotMatch(payload.developerInstructions, /Local calendar for relative dates/);
        assert.equal(Object.hasOwn(payload.outputSchema.properties, "requiredTools"), false);
        return completed(JSON.stringify(core({
          objective: "Rename calendar event 3165 to Admin.",
          conversationSummary: "The user wants one calendar event renamed.",
          actions: [{ instruction: "Rename calendar event 3165 to Admin.", targetRefs: [] }],
        })));
      }
      assert.equal(index, 1);
      assert.deepEqual(payload.tools.map(({ name }) => name), ["calendar_event_update"]);
      assert.match(payload.developerInstructions, /# Persistent intent state/u);
      assert.match(payload.developerInstructions, /"requested":\s*\{/u);
      const result = await payload.onToolCall({
        callId: "update-event",
        tool: "calendar_event_update",
        arguments: { calendar_event_id: 3165, title: "Admin", status: null },
      });
      assert.equal(result.ok, true);
      return completed("Renamed the event to Admin.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-rename", requestEventId: "event-current", text: "Rename event 3165 to Admin.",
  }), "Renamed the event to Admin.");
  assert.equal(ledger.events.some(({ type }) => type === "search.shadow"), false);
  const candidates = [{ id: "3165", ref: "agent-slayer://calendar-events/3165" }];
  search.resolve({ candidates });
  await search.promise;
  const shadowEvent = ledger.events.find(({ type }) => type === "search.shadow");
  assert.equal(shadowEvent.turnId, "request-rename");
  assert.deepEqual(shadowEvent.payload.candidates, candidates);
  assert.equal(updates, 1);
  assert.equal(requests.length, 2);
  assert.equal(ledger.events.filter(({ type }) => type === "orientation.core").length, 1);
  assert.equal(ledger.events.some(({ payload }) => payload?.workflowStep === "tool_selection"), true);
  assert.equal(ledger.events.some(({ payload }) => payload?.workflowStep === "orientation_context"), false);
  assert.equal(ledger.events.find(({ name }) => name === "Audit skipped").payload.skipped, true);
  const intentStates = ledger.events.filter(({ type }) => type === "intent.state");
  assert.deepEqual(intentStates.map(({ payload }) => payload.stage), [
    "orientation", "execution", "complete",
  ]);
  assert.deepEqual(Object.keys(intentStates[0].payload.state).filter((key) => [
    "requested", "observed", "current", "remaining", "cause",
  ].includes(key)), ["requested", "observed", "current", "remaining", "cause"]);
  assert.deepEqual(
    intentStates[2].payload.state.requested,
    intentStates[0].payload.state.requested,
    "execution and reconciliation must not rewrite requested intent",
  );
  assert.equal(intentStates[2].payload.state.remaining.status, "complete");
});

test("an approval-only tool and unsupported completion claim are blocked without a prepared handoff", async () => {
  const registry = new ToolRegistry();
  const ledger = fakeLedger();
  const name = "remote_example_publish";
  registry.register({
    name, source: "mcp:example", capabilityId: "integration:example", description: "Publish the approved draft.",
    annotations: { readOnlyHint: false }, metadata: { "agent-slayer/requires-prepared-approval": true },
    parameters: { type: "object" },
    async execute() { assert.fail("The provider must never receive an unapproved call"); },
  });
  const runtime = runtimeWith({ registry, ledger, requests: [], async runTurn(payload, index) {
    if (index === 0) return completed(JSON.stringify(core({ capabilities: ["integration:example"] })));
    if (payload.outputSchema) return completed(JSON.stringify({
      version: 1, outcome: "complete", requiresUserInput: false, missingInformation: [],
      summary: "Published.", satisfied: [], remaining: [], responseCorrection: null, repairInstructions: [],
    }));
    if (index === 1) {
      const result = await payload.onToolCall({ tool: name, callId: "publish", arguments: { id: 12 } });
      assert.match(result.error, /requires approval of its exact prepared change/);
    }
    return completed("Published.");
  } });
  const result = await runtime.run({ requestId: "request-publish", requestEventId: "event-current", text: "Publish the draft." });
  assert.match(result, /could not verify/i);
  assert.ok(ledger.events.some(({ type, error }) => type === "completion.guard" && error.includes("MUTATION_RECEIPT_REQUIRED")));
});

test("a confirmed action keeps its shared target tool available while another action remains pending", async () => {
  const requests = [];
  const targetTool = "remote_accounting_commit_transaction_import";
  const september = {
    referenceId: "prepared-change:september",
    state: "pending",
    sourceConnection: "mcp:accounting",
    sourceTool: "remote_accounting_submit_statement_import_job_artifact",
    sourceRequestId: "request-september-preview",
    sourceReceiptEventSeq: 41,
    targetTool,
    targetUpstreamTool: "commit_transaction_import",
    arguments: { import_plan_id: "plan-september" },
    readiness: { ready: true, expiresAt: "2099-01-01T00:00:00.000Z" },
  };
  const october = {
    ...september,
    referenceId: "prepared-change:october",
    sourceRequestId: "request-october-preview",
    sourceReceiptEventSeq: 42,
    arguments: { import_plan_id: "plan-october" },
  };
  const ledger = fakeLedger({
    conversation: [{
      eventSeq: 4,
      requestId: "request-october-preview",
      role: "assistant",
      content: "The October statement import is ready. Approve it?",
    }],
    actionReferences: [september, october],
  });
  const registry = new ToolRegistry();
  const committedPlans = [];
  registry.register({
    name: targetTool,
    description: "Commit one exact prepared transaction import after confirmation.",
    source: "mcp:accounting",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { import_plan_id: { type: "string" } },
      required: ["import_plan_id"],
    },
    async execute({ import_plan_id }) {
      committedPlans.push(import_plan_id);
      return { status: "committed", import_plan_id };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Commit the October statement import.",
          conversationSummary: "The user approved the October statement import.",
          actions: [{
            instruction: "Commit the October statement import.",
            targetRefs: [],
            outcomes: [{
              description: "The approved statement import was applied.",
              targetRefs: [],
              cardinality: { minimum: 1, maximum: 1, basis: "request" },
            }],
          }],
          capabilities: ["integration:accounting"],
          confirmedActionReferenceIds: [october.referenceId],
        })));
      }
      assert.equal(index, 1);
      assert.deepEqual(payload.tools.map(({ name }) => name), [targetTool]);
      const result = await payload.onToolCall({
        callId: "commit-october",
        tool: targetTool,
        arguments: october.arguments,
      });
      assert.equal(result.ok, true);
      return completed("Committed the October statement import.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-approve-october", requestEventId: "event-current", text: "Yes, approve it.",
  }), "Committed the October statement import.");
  assert.deepEqual(committedPlans, ["plan-october"]);
  assert.equal(requests.length, 2);
  assert.equal(
    ledger.events.some(({ payload }) => payload?.workflowStep === "tool_selection"),
    false,
  );
  assert.equal(
    ledger.events.some(({ type }) => type === "tool.selection.determined"),
    true,
  );
  assert.equal(
    ledger.events.find(({ type }) => type === "orientation.core")
      .payload.core.actions[0].outcomes.length,
    0,
  );
  assert.equal(ledger.events.find(({ name }) => name === "Audit skipped").payload.skipped, true);
});

test("PDF bytes are withheld from orientation and supplied to execution", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarUpdateTool(registry, async (argumentsObject) => ({
    updated: true,
    event: { calendar_event_id: argumentsObject.calendar_event_id, title: "Admin" },
  }));
  const pdfInput = {
    mediaKind: "document",
    filename: "statement.pdf",
    mimeType: "application/pdf",
    byteSize: 28,
    sha256: "statement-sha",
    text: "EXECUTION PDF METADATA",
    dataBase64: "sensitive-pdf-base64",
  };
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    contextBuilderOverride: {
      async build(_requestId, _requestText, options) {
        return {
          text: "BOUNDED APPLICATION CONTEXT",
          developerInstructions: "BOUNDED APPLICATION CONTEXT",
          requestAttachmentInput: pdfInput,
          orientationAttachmentInput: "ORIENTATION PDF METADATA ONLY",
          profileFacts: [],
          activeProfileFactCount: 0,
          relevantProfileTypes: [],
          relevantProfileQuestions: [],
          localCalendar: null,
          history: [],
          contextBudget: { truncated: false },
          attachment: options.attachment ?? null,
        };
      },
    },
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.equal(payload.requestAttachmentInput, "ORIENTATION PDF METADATA ONLY");
        return completed(JSON.stringify(core({
          objective: "Rename calendar event 3165 to Admin.",
          conversationSummary: "The user wants one calendar event renamed.",
          actions: [{ instruction: "Rename calendar event 3165 to Admin.", targetRefs: [] }],
        })));
      }
      assert.equal(index, 1);
      assert.equal(payload.requestAttachmentInput, pdfInput);
      const result = await payload.onToolCall({
        callId: "update-event",
        tool: "calendar_event_update",
        arguments: { calendar_event_id: 3165, title: "Admin", status: null },
      });
      assert.equal(result.ok, true);
      return completed("Renamed the event to Admin.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-pdf-evidence",
    requestEventId: "event-current",
    text: "Rename event 3165 to Admin using the attached statement.",
    attachment: {
      fileId: 482,
      filename: "statement.pdf",
      mediaKind: "document",
      mimeType: "application/pdf",
      byteSize: 28,
      sha256: "statement-sha",
    },
  }), "Renamed the event to Admin.");
});

test("mutation identity evidence is derived before a large result is paged", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarUpdateTool(registry, async ({ calendar_event_id: calendarEventId }) => ({
    updated: true,
    event: { calendar_event_id: calendarEventId, title: `Admin ${"x".repeat(40_000)}` },
  }));
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Rename one calendar event.",
        actions: [{
          instruction: "Rename calendar event 3165 to Admin.",
          targetRefs: [],
          outcomes: [{
            description: "The renamed calendar event.",
            targetRefs: [],
            cardinality: { minimum: 1, maximum: 1, basis: "request" },
          }],
        }],
      })));
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "rename-large-result",
        tool: "calendar_event_update",
        arguments: { calendar_event_id: 3165, title: "Admin", status: null },
      });
      assert.equal(result.ok, true);
      assert.deepEqual(result.objectReferences?.[0].objects.map(({ id }) => id), [3165]);
      return completed("Renamed the event to Admin.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-large-mutation-result",
    requestEventId: "event-current",
    text: "Rename event 3165 to Admin.",
  }), "Renamed the event to Admin.");
  assert.equal(requests.length, 2);
  assert.equal(ledger.events.find(({ name }) => name === "Audit skipped").payload.skipped, true);
});

test("sequenced to-do creation responses include the group-local sequence from the receipt", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("todos", {}, {
    todo_add: { allowUnboundInputs: true },
  }).register({
    name: "todo_add",
    description: "Add one to-do and return its database ID and optional group-local sequence.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        text: { type: "string" },
        todo_group_id: { type: "integer" },
      },
      required: ["text", "todo_group_id"],
    },
    async execute({ text, todo_group_id }) {
      return {
        created: true,
        task: {
          personal_task_id: 433,
          todo_group_id,
          sequence: "167",
          group_name: "Watch Jobs",
          text,
          ref: "agent-slayer://todos/433",
        },
      };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Add a sequenced Watch Jobs to-do.",
          conversationSummary: "The user wants one Watch Jobs to-do created.",
          actions: [{ instruction: "Add the Watch Jobs to-do.", targetRefs: [] }],
          capabilities: ["todos"],
        })));
      }
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "add-watch-job",
        tool: "todo_add",
        arguments: { text: "Remove watch links", todo_group_id: 10 },
      });
      assert.equal(result.ok, true);
      return completed("Added **#433** to **Watch Jobs**.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-add-watch-job",
    requestEventId: "event-current",
    text: "Add a Watch Jobs to-do.",
  }), "Added **#433** to **Watch Jobs**.\n\nSequence number: **Watch Jobs #167**.");
  assert.equal(requests.length, 2);
  assert.match(ledger.events.find(({ name, phase }) => name === "Execute request" && phase === "end").content,
    /Sequence number: \*\*Watch Jobs #167\*\*/u);
});

test("explicit one-object intent rejects sibling create fan-out before any mutation", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("todos", {}, {
    todo_list: { allowUnboundInputs: true, objectTypes: ["todos.personal_task"] },
  }).register({
    name: "todo_list",
    description: "Read personal to-dos.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: { type: "object", additionalProperties: false, properties: {} },
    outputSchema: { type: "object", properties: { tasks: { type: "array" } } },
    readResultCollectionPaths: ["/tasks"],
    async execute() { return { tasks: [] }; },
  });
  let created = 0;
  registry.withCapability("todos", {}, {
    todo_add: { allowUnboundInputs: true },
  }).register({
    name: "todo_add",
    description: "Add one personal to-do.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object", additionalProperties: false,
      properties: { text: { type: "string" }, todo_group_id: { type: "integer" } },
      required: ["text", "todo_group_id"],
    },
    async execute({ text, todo_group_id }) {
      created += 1;
      return {
        task: {
          personal_task_id: 463, todo_group_id, text, status: "todo",
          sequence: "172", group_name: "Watch Jobs",
          ref: "agent-slayer://todos/463",
        },
      };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Create one watch job containing six watches.",
        conversationSummary: "The user wants one job, not six jobs.",
        actions: [{
          instruction: "Create one watch job containing all six watch details.",
          targetRefs: [],
          outcomes: [{
            description: "One watch job containing all six listed watches.",
            targetRefs: [],
            cardinality: { minimum: 1, maximum: 1, basis: "request" },
          }],
        }],
        capabilities: ["todos"],
      })));
      if (index === 1) {
        const fanout = [1, 2].map((number) => ({
          callId: `fanout-${number}`, tool: "todo_add",
          arguments: { text: `Watch ${number}`, todo_group_id: 10 },
        }));
        const problems = await payload.onToolCallBatch({ calls: fanout });
        assert.equal(problems.length, 2);
        for (const call of fanout) {
          const result = await payload.onToolCall({
            ...call,
            preflightError: problems.find(({ callId }) => callId === call.callId),
          });
          assert.equal(result.preExecutionRejection, true);
        }
        assert.equal(created, 0);
        const combined = {
          callId: "combined", tool: "todo_add",
          arguments: { text: "Watch Job\n1. Lorus\n2. Skagen\n3. Lenoin\n4. Eco Drive\n5. Citizen\n6. Tissot", todo_group_id: 10 },
        };
        assert.deepEqual(await payload.onToolCallBatch({ calls: [combined] }), []);
        assert.equal((await payload.onToolCall(combined)).ok, true);
        return completed("Created one Watch Jobs #172 containing all six watches.", 30);
      }
      assert.equal(index, 2);
      return completed(JSON.stringify({
        version: 1,
        outcome: "complete",
        requiresUserInput: false,
        missingInformation: [],
        summary: "One combined watch job was created.",
        satisfied: ["The one requested job exists."],
        remaining: [],
        repairInstructions: [],
        responseCorrection: null,
      }));
    },
  });

  assert.match(await runtime.run({
    requestId: "request-one-watch-job",
    requestEventId: "event-current",
    text: "Add a watch job with 6 watches.",
  }), /one Watch Jobs #172/u);
  assert.equal(created, 1);
  assert.ok(ledger.events.some(({ type }) => type === "intent.preflight.rejected"));
  assert.ok(ledger.events.some(({ type }) => type === "intent.outcomes.observed"));
});

test("a requested context view supplies observed bindings directly to execution", async () => {
  const requests = [];
  const ledger = fakeLedger({
    conversation: [{
      eventSeq: 4,
      requestId: "request-unrelated",
      role: "assistant",
      content: "Moved Leg day and attached the cookie to-do.",
      objectReferences: [{
        mention: "Unrelated calendar event",
        role: "subject",
        type: "calendar.event",
        source: "native:calendar",
        objects: [{ id: 3169, ref: "agent-slayer://calendar-events/3169", display: "Leg day" }],
        sourceEventSeqs: [4],
      }],
    }],
    conversationState: {
      activeObjective: "Attach the cookie to-do to the calendar event.",
      unresolvedQuestions: [],
    },
    actionReferences: [{
      referenceId: "unrelated-invoice-action",
      targetTool: "invoice_send",
      summary: "Send an unrelated invoice after confirmation.",
    }],
    toolReceipts: [{
      receiptEventSeq: 5,
      requestId: "request-unrelated",
      tool: "calendar_event_update",
      status: "complete",
      ok: true,
    }],
  });
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.registerContextView("journal", {
    id: "journal.active_trackers",
    title: "Active personal-journal trackers",
    description: "Active tracker identities and units.",
    async execute() {
      return {
        heading: "Active personal-journal trackers",
        text: "- [tracker 1] name: Weight | group: Biometrics [journal_group_id=5] | unit: kg",
        data: {
          trackers: [{
            tracker_id: 1,
            journal_group_id: 5,
            name: "Weight",
            unit: "kg",
            ref: "agent-slayer://journal-trackers/1",
            group_ref: "agent-slayer://journal-groups/5",
            group_name: "Biometrics",
          }],
        },
      };
    },
  });
  let additions = 0;
  registry.register({
    name: "journal_add",
    description: "Record one observation under an existing tracker.",
    capabilityId: "journal",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: {
      "agent-slayer/object-input-bindings": {
        protocol: "agent-slayer.object-input-bindings",
        version: 1,
        bindings: [{ path: "/tracker_id", objectType: "journal.tracker", value: "id", role: "subject" }],
      },
    },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        tracker_id: { type: "integer" },
        number_value: { type: "number" },
      },
      required: ["tracker_id", "number_value"],
    },
    async execute({ tracker_id, number_value }) {
      additions += 1;
      assert.equal(tracker_id, 1);
      assert.equal(number_value, 75.8);
      return {
        created: true,
        tracker: {
          tracker_id: 1, journal_group_id: 5, name: "Weight",
          ref: "agent-slayer://journal-trackers/1",
        },
        entry: {
          journal_entry_id: 190, tracker_id: 1,
          content_text: "Weight measurement: 75.8 kg.",
          ref: "agent-slayer://journal-entries/190",
          tracker_name: "Weight",
        },
      };
    },
  });
  registry.register({
    name: "journal_update",
    description: "Update one exact journal entry.",
    capabilityId: "journal",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: {
      "agent-slayer/object-input-bindings": {
        protocol: "agent-slayer.object-input-bindings",
        version: 1,
        bindings: [{ path: "/journal_entry_id", objectType: "journal.entry", value: "id", role: "subject" }],
      },
    },
    parameters: {
      type: "object", additionalProperties: false,
      properties: { journal_entry_id: { type: "integer" } },
      required: ["journal_entry_id"],
    },
    async execute() { throw new Error("journal_update should not run"); },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.match(payload.developerInstructions, /Leg day|cookie to-do/);
        assert.doesNotMatch(payload.developerInstructions, /calendar-events\/3169/);
        assert.doesNotMatch(payload.developerInstructions, /unrelated-invoice-action|unrelated invoice/);
        assert.doesNotMatch(payload.developerInstructions, /Recent durable receipt index/);
        assert.doesNotMatch(payload.developerInstructions, /Local calendar for relative dates/);
        return completed(JSON.stringify(core({
          objective: "Record a weight measurement of 75.8.",
          conversationSummary: "The user wants to log a weight measurement.",
          actions: [{ instruction: "Log a weight measurement of 75.8.", targetRefs: [] }],
          capabilities: ["journal"],
          contextRequests: ["journal.active_trackers"],
        })));
      }
      assert.equal(index, 1, "prepared bindings must not require a search or another model stage");
      assert.match(payload.developerInstructions, /agent-slayer:\/\/journal-trackers\/1/);
      assert.doesNotMatch(payload.developerInstructions, /unrelated-invoice-action|unrelated invoice/);
      assert.doesNotMatch(payload.developerInstructions, /Recent durable receipt index/);
      assert.deepEqual(payload.tools.map(({ name }) => name), ["journal_add", "journal_update"]);
      const result = await payload.onToolCall({
        callId: "log-weight",
        tool: "journal_add",
        arguments: { tracker_id: 1, number_value: 75.8 },
      });
      assert.equal(result.ok, true);
      return {
        ...completed("Logged your weight: 75.8 kg.", 30),
        protocol: { objectBindingRefreshCount: 1 },
      };
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-weight", requestEventId: "event-current", text: "log weight 75.8",
  }), "Logged your weight: 75.8 kg.");
  assert.equal(additions, 1);
  assert.equal(requests.length, 2);
  assert.equal(ledger.events.some(({ type }) => type === "object.binding.rejected"), false);
  assert.equal(ledger.events.filter(({ type }) => type === "tools.schema_refresh.requested").length, 0);
  assert.equal(ledger.events.find(({ name }) => name === "Audit skipped").payload.skipped, true);
});

test("explicit batch selections are verified once and stay one bulk action", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const selections = [7, 8, 9].map((id) => ({
    mention: `@Task ${id} — To-do #${id}`,
    type: "todos.personal_task",
    source: "native:todos",
    id,
    ref: `agent-slayer://todos/${id}`,
    display: `Task ${id}`,
  }));
  registerNativeObjectContextView(registry, {
    searchNativeObjects() {
      return { source: "native_mariadb_object_tables", capturedAtUtc: "2026-10-14T12:00:00Z", objects: [] };
    },
    resolveNativeObjectCandidates(candidates) {
      assert.deepEqual(candidates, selections);
      return candidates.map(({ id, ref, display }) => ({
        type: "todo",
        domainType: "todos.personal_task",
        source: "native:todos",
        table: "todo_personal",
        id,
        ref,
        label: "To-do",
        title: display,
        detail: "",
        matchedOn: ["selected stable reference"],
        related: [],
      }));
    },
  });
  let bulkCalls = 0;
  registry.withCapability("todos").register({
    name: "todo_complete_batch",
    description: "Complete one through 500 exact to-dos atomically.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: {
      [objectInputBindingsMetadataKey]: {
        protocol: "agent-slayer.object-input-bindings",
        version: 1,
        bindings: [{
          path: "/updates/*/personal_task_id",
          objectType: "todos.personal_task",
          value: "id",
          role: "subject",
        }],
      },
    },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        updates: {
          type: "array", minItems: 1, maxItems: 500,
          items: {
            type: "object", additionalProperties: false,
            properties: { personal_task_id: { type: "integer" } },
            required: ["personal_task_id"],
          },
        },
      },
      required: ["updates"],
    },
    async execute({ updates }) {
      bulkCalls += 1;
      const todo_ids = updates.map(({ personal_task_id }) => personal_task_id);
      assert.deepEqual(todo_ids, [7, 8, 9]);
      return { updated_count: 3, todo_ids };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.match(payload.developerInstructions, /Explicit composer selections/);
        return completed(JSON.stringify(core({
          objective: "Complete all three selected to-dos.",
          conversationSummary: "The user selected three to-dos and wants all of them completed.",
          actions: [{
            instruction: "Complete all three selected to-dos.",
            targetRefs: selections.map(({ ref }) => ref),
          }],
          capabilities: ["todos"],
        })));
      }
      if (index === 2) {
        assert.match(payload.developerInstructions, /TOOL_FAILURE_REQUIRES_SEMANTIC_REVIEW/);
        return completed(JSON.stringify({
          version: 1,
          outcome: "complete",
          requiresUserInput: false,
          missingInformation: [],
          summary: "The complete explicit selection was updated successfully after the incomplete call was rejected.",
          satisfied: ["All three explicitly selected to-dos were completed."],
          remaining: [],
          repairInstructions: [],
          responseCorrection: null,
        }));
      }
      assert.equal(index, 1, "selected-object hydration must not add a model call");
      assert.deepEqual(payload.tools.map(({ name }) => name), ["todo_complete_batch"]);
      assert.match(payload.developerInstructions, /agent-slayer:\/\/todos\/9/);
      const incomplete = await payload.onToolCall({
        callId: "complete-incomplete-batch",
        tool: "todo_complete_batch",
        arguments: { updates: [7, 8].map((personal_task_id) => ({ personal_task_id })) },
      });
      assert.equal(incomplete.ok, false);
      assert.match(incomplete.error, /must include the complete explicit.*Task 9/u);
      const result = await payload.onToolCall({
        callId: "complete-batch",
        tool: "todo_complete_batch",
        arguments: { updates: [7, 8, 9].map((personal_task_id) => ({ personal_task_id })) },
      });
      assert.equal(result.ok, true);
      return completed("Completed all three selected to-dos.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-batch", requestEventId: "event-current",
    text: "Complete these three.", selectedObjectCandidates: selections,
  }), "Completed all three selected to-dos.");
  assert.equal(bulkCalls, 1);
  assert.equal(requests.length, 3);
  const accepted = ledger.events.find(({ type }) => type === "orientation.core");
  assert.deepEqual(accepted.payload.core.actions[0].targetRefs, selections.map(({ ref }) => ref));
  assert.deepEqual(accepted.payload.objectReferences[0].objects.map(({ id }) => id), [7, 8, 9]);
  assert.equal(ledger.events.filter(({ type }) => type === "object.binding.rejected").length, 1);
});

test("a merge can remove an explicit contact before a later batch mutation", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const selections = [1205, 1604].map((id) => ({
    mention: "@Brian Lesko",
    type: "contacts.contact",
    source: "native:contacts",
    id,
    ref: `agent-slayer://contacts/${id}`,
    display: "Brian Lesko",
  }));
  registerNativeObjectContextView(registry, {
    searchNativeObjects() {
      return { source: "native_mariadb_object_tables", capturedAtUtc: "2026-11-16T12:00:00Z", objects: [] };
    },
    resolveNativeObjectCandidates(candidates) {
      assert.deepEqual(candidates, selections);
      return candidates.map(({ id, ref, display }) => ({
        type: "contact",
        domainType: "contacts.contact",
        source: "native:contacts",
        table: "contacts",
        id,
        ref,
        label: "Contact",
        title: display,
        detail: "",
        matchedOn: ["selected stable reference"],
        related: [],
      }));
    },
  });

  const contactBinding = (bindings) => ({
    [objectInputBindingsMetadataKey]: {
      protocol: "agent-slayer.object-input-bindings",
      version: 1,
      bindings,
    },
  });
  let merged = false;
  let tagged = false;
  registry.withCapability("contacts").register({
    name: "contact_merge",
    description: "Merge one explicitly reviewed contact into another.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: contactBinding([
      { path: "/merges/*/keep_contact_id", objectType: "contacts.contact", value: "id" },
      { path: "/merges/*/merge_contacts/*/contact_id", objectType: "contacts.contact", value: "id" },
    ]),
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        merges: { type: "array", items: {
          type: "object", additionalProperties: false,
          properties: {
            keep_contact_id: { type: "integer" },
            merge_contacts: { type: "array", items: {
              type: "object", additionalProperties: false,
              properties: { contact_id: { type: "integer" } },
              required: ["contact_id"],
            } },
          },
          required: ["keep_contact_id", "merge_contacts"],
        } },
      },
      required: ["merges"],
    },
    async execute({ merges }) {
      assert.deepEqual(merges, [{ keep_contact_id: 1205, merge_contacts: [{ contact_id: 1604 }] }]);
      merged = true;
      return { kept_contact_id: 1205, merged_contact_ids: [1604] };
    },
  });
  registry.withCapability("contacts").register({
    name: "contact_tag_add_batch",
    description: "Add one tag to every supplied active contact.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: contactBinding([
      { path: "/contact_ids/*", objectType: "contacts.contact", value: "id" },
    ]),
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        tag: { type: "string" },
        contact_ids: { type: "array", items: { type: "integer" } },
      },
      required: ["tag", "contact_ids"],
    },
    async execute({ tag, contact_ids }) {
      assert.equal(tag, "Construction Customer");
      assert.deepEqual(contact_ids, [1205]);
      tagged = true;
      return { tagged_count: 1, contact_ids };
    },
  });

  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    objectReferenceFilter(groups) {
      if (!merged) return groups;
      return groups.map((group) => group.type === "contacts.contact"
        ? { ...group, objects: group.objects.filter(({ id }) => id !== 1604) }
        : group).filter(({ objects }) => objects.length);
    },
    toolSelectionRunTurn: async () => completed(JSON.stringify({
      version: 1,
      summary: "Tag the survivor after loading the exact contact merge tool.",
      selectedTools: ["contact_tag_add_batch"],
    })),
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Merge the two selected contacts and tag the retained contact.",
          conversationSummary: "Two duplicate contacts are selected.",
          actions: [{
            instruction: "Merge contact 1604 into 1205, then tag 1205.",
            targetRefs: selections.map(({ ref }) => ref),
          }],
          capabilities: ["contacts"],
        })));
      }
      assert.equal(index, 1);
      assert.deepEqual(payload.tools.map(({ name }) => name), ["contact_merge", "contact_tag_add_batch"]);
      const merge = await payload.onToolCall({
        callId: "merge-selected-contacts",
        tool: "contact_merge",
        arguments: { merges: [{
          keep_contact_id: 1205,
          merge_contacts: [{ contact_id: 1604 }],
        }] },
      });
      assert.equal(merge.ok, true, merge.error);
      const tag = await payload.onToolCall({
        callId: "tag-merged-contact",
        tool: "contact_tag_add_batch",
        arguments: { tag: "Construction Customer", contact_ids: [1205] },
      });
      assert.equal(tag.ok, true, tag.error);
      return completed("Merged the contacts and tagged the retained contact.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-merge-and-tag-contacts",
    requestEventId: "event-current",
    text: "Consolidate those into the one with an email and tag it Construction Customer.",
    selectedObjectCandidates: selections,
  }), "Merged the contacts and tagged the retained contact.");
  assert.equal(merged, true);
  assert.equal(tagged, true);
  assert.equal(ledger.events.some(({ type }) => type === "object.binding.rejected"), false);
});

test("missing explicit selections stop execution deterministically", async () => {
  const requests = [];
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const selections = [7, 8].map((id) => ({
    mention: `@Task ${id} — To-do #${id}`,
    type: "todos.personal_task",
    source: "native:todos",
    id,
    ref: `agent-slayer://todos/${id}`,
    display: `Task ${id}`,
  }));
  registerNativeObjectContextView(registry, {
    searchNativeObjects() { return { objects: [] }; },
    resolveNativeObjectCandidates() {
      return [{
        type: "todo", domainType: "todos.personal_task", source: "native:todos",
        table: "todo_personal", id: 7, ref: "agent-slayer://todos/7", label: "To-do",
        title: "Task 7", detail: "", matchedOn: ["selected stable reference"], related: [],
      }];
    },
  });
  registry.withCapability("todos").register({
    name: "todo_complete_batch",
    description: "Complete exact to-dos.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { throw new Error("must not execute"); },
  });
  const runtime = runtimeWith({
    registry,
    ledger: fakeLedger(),
    requests,
    runTurn: async (_payload, index) => {
      assert.equal(index, 0);
      return completed(JSON.stringify(core({
        objective: "Complete both selected to-dos.",
        actions: [{ instruction: "Complete both selected to-dos.", targetRefs: selections.map(({ ref }) => ref) }],
        capabilities: ["todos"],
      })));
    },
  });

  await assert.rejects(runtime.run({
    requestId: "request-missing", requestEventId: "event-current",
    text: "Complete both.", selectedObjectCandidates: selections,
  }), /Every selected object must be verified.*agent-slayer:\/\/todos\/8/u);
  assert.equal(requests.length, 1);
});

test("an explicit selection does not hide prior exact relationship evidence for a mixed-endpoint request", async () => {
  const requests = [];
  const content = {
    mention: "@Job 6 - Sidelined — Content item #165",
    type: "video.content_item",
    source: "native:video",
    id: 165,
    ref: "agent-slayer://content-items/165",
    display: "Job 6 - Sidelined",
  };
  const priorObjects = [{
    mention: "Watch Job 6",
    role: "relationship_source",
    type: "todos.personal_task",
    source: "native:todos",
    objects: [{ id: 126, ref: "agent-slayer://todos/126", display: "Job 6 - Sidelined" }],
    sourceEventSeqs: [4],
  }, {
    mention: "Previously linked Job 6 content",
    role: "relationship_target",
    type: "video.content_item",
    source: "native:video",
    objects: [{ id: 149, ref: "agent-slayer://content-items/149", display: "Earlier Job 6" }],
    sourceEventSeqs: [4],
  }];
  const relationshipSet = {
    protocol: "agent-slayer.reference-set",
    version: 1,
    kind: "relationship_set",
    ref: "agent-slayer://reference-sets/relationships/watch-job-content",
    display: "Watch Jobs linked to matching content items",
    relationshipType: "todo_content_link",
    fromType: "todos.personal_task",
    toType: "video.content_item",
    edges: [{
      fromRef: "agent-slayer://todos/126",
      toRef: "agent-slayer://content-items/149",
    }],
    sourceEventSeqs: [4],
  };
  const ledger = fakeLedger({
    conversation: [{
      eventSeq: 4,
      requestId: "request-prior-links",
      role: "assistant",
      content: "I linked each numbered content item to its matching Watch Job.",
      objectReferences: priorObjects,
      referenceSets: [relationshipSet],
    }],
  });
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registerNativeObjectContextView(registry, {
    searchNativeObjects() { return { objects: [] }; },
    resolveNativeObjectCandidates() {
      return [{
        type: "content_item", domainType: content.type, source: content.source,
        table: "content_items", id: content.id, ref: content.ref,
        label: "Content item", title: content.display, detail: "",
        matchedOn: ["selected stable reference"], related: [],
      }];
    },
  });
  registry.withCapability("relationships").register({
    name: "object_connection_set",
    description: "Connect exact object pairs.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    async execute() {
      return {
        selected_count: 1, changed_count: 1, unchanged_count: 0,
        results: [{
          from: {
            type: "video.content_item", source: "native:video", id: 165,
            ref: "agent-slayer://content-items/165", display: "Job 6 - Sidelined",
          },
          to: {
            type: "todos.personal_task", source: "native:todos", id: 126,
            ref: "agent-slayer://todos/126", display: "Job 6 - Sidelined",
          },
          linked: true, changed: true,
        }],
      };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.match(payload.developerInstructions, /Exact previously verified object references/u);
        assert.match(payload.developerInstructions, /Watch Job 6/u);
        assert.match(payload.developerInstructions, /Exact selectable sets/u);
        assert.match(payload.developerInstructions, /todo_content_link/u);
        return completed(JSON.stringify(core({
          objective: "Connect the selected content item to Watch Job 6.",
          conversationSummary: "The selected content item should be connected to numbered Watch Job 6.",
          actions: [{
            instruction: "Connect the selected content item to Watch Job 6 using the canonical to-do/content relationship.",
            targetRefs: [content.ref],
            unresolvedTargets: [{
              slot: "watch_job",
              description: "Watch Job 6 in the exact named to-do group",
              semanticType: "numbered Watch Job",
              role: "relationship source",
              cardinality: "one",
            }],
          }],
          capabilities: ["relationships"],
        })));
      }
      assert.equal(index, 1);
      assert.equal(payload.tools.some(({ name }) => name === "object_connection_set"), true);
      const result = await payload.onToolCall({
        callId: "connect-selected-content",
        tool: "object_connection_set",
        arguments: {},
      });
      assert.equal(result.ok, true);
      return completed("Connected the selected content item to Watch Job 6.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-mixed-endpoints",
    requestEventId: "event-current",
    text: "This should be connected to Watch Job 6.",
    selectedObjectCandidates: [content],
  }), "Connected the selected content item to Watch Job 6.");
  assert.equal(requests.length, 2);
  const observed = ledger.events.find(({ type }) => type === "reference.sets.observed");
  assert.equal(observed.payload.referenceSets[0].relationshipType, "todo_content_link");
  assert.deepEqual(observed.payload.referenceSets[0].edges, [{
    fromRef: "agent-slayer://todos/126",
    toRef: "agent-slayer://content-items/165",
  }]);
});

test("structured execution can request one bounded missing owning capability", async () => {
  const requests = [];
  const selected = {
    mention: "@Selected content",
    type: "video.content_item",
    source: "native:video",
    id: 165,
    ref: "agent-slayer://content-items/165",
    display: "Selected content",
  };
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registerNativeObjectContextView(registry, {
    searchNativeObjects() { return { objects: [] }; },
    resolveNativeObjectCandidates() {
      return [{
        type: "content_item", domainType: selected.type, source: selected.source,
        table: "content_items", id: selected.id, ref: selected.ref,
        label: "Content item", title: selected.display, detail: "",
        matchedOn: ["selected stable reference"], related: [],
      }];
    },
  });
  registry.withCapability("video").register({
    name: "video_content_list",
    description: "Read content.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    async execute() { return { items: [] }; },
  });
  registry.withCapability("todos").register({
    name: "todo_selected_content_link",
    description: "Link the selected content through the owning to-do domain.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: {
      [objectInputBindingsMetadataKey]: {
        protocol: "agent-slayer.object-input-bindings",
        version: 1,
        bindings: [{
          path: "/content_id", objectType: "video.content_item", value: "id", role: "subject",
        }],
      },
    },
    parameters: {
      type: "object", additionalProperties: false,
      properties: { content_id: { type: "integer" } }, required: ["content_id"],
    },
    async execute({ content_id }) {
      assert.equal(content_id, 165);
      return { linked: true, content_id };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger: fakeLedger({ conversation: [] }),
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Apply the requested connection to the selected content.",
          conversationSummary: "The selected content needs an owning-domain connection.",
          actions: [{ instruction: "Apply the connection.", targetRefs: [selected.ref] }],
          capabilities: ["video"],
        })));
      }
      if (index === 1) {
        assert.equal(payload.tools.some(({ name }) => name === "request_capabilities"), true);
        assert.equal(payload.tools.some(({ name }) => name === "todo_selected_content_link"), false);
        const expansion = await payload.onToolCall({
          callId: "request-todos",
          tool: "request_capabilities",
          arguments: { capabilities: ["todos"] },
        });
        assert.equal(expansion.ok, true);
        return completed("Loading the owning relationship capability.", 25);
      }
      assert.equal(index, 2);
      assert.equal(payload.tools.some(({ name }) => name === "todo_selected_content_link"), true);
      const linked = await payload.onToolCall({
        callId: "link-selected-content",
        tool: "todo_selected_content_link",
        arguments: { content_id: 165 },
      });
      assert.equal(linked.ok, true);
      return completed("Connected the selected content.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-expand-capability",
    requestEventId: "event-current",
    text: "Apply it.",
    selectedObjectCandidates: [selected],
  }), "Connected the selected content.");
  assert.equal(requests.length, 3);
});

test("an explicitly referenced reusable exchange supplies tool-boundary identity evidence", async () => {
  const requests = [];
  const referencedTask = {
    mention: "Task 178 from the referenced exchange",
    role: "subject",
    type: "todos.personal_task",
    source: "native:todos",
    objects: [{
      id: 178,
      ref: "agent-slayer://todos/178",
      display: "Call Alice",
    }],
    sourceEventSeqs: [5],
  };
  const ledger = fakeLedger({
    conversation: [{
      eventSeq: 7,
      requestId: "request-unrelated-recent-work",
      role: "assistant",
      content: "Kristen is available, and an unrelated calendar event was inspected.",
      objectReferences: [{
        mention: "Named recent contact", role: "subject", type: "contacts.contact", source: "native:contacts",
        objects: [{ id: 44, ref: "agent-slayer://contacts/44", display: "Kristen" }], sourceEventSeqs: [7],
      }, {
        mention: "Unrelated recent event", role: "subject", type: "calendar.event", source: "native:calendar",
        objects: [{ id: 99, ref: "agent-slayer://calendar-events/99", display: "Dentist appointment" }], sourceEventSeqs: [7],
      }],
      referenceSets: [{
        protocol: "agent-slayer.reference-set", version: 1, kind: "object_set",
        ref: "agent-slayer://reference-sets/objects/unrelated", display: "Unrelated recent objects",
        memberRefs: ["agent-slayer://calendar-events/99"], sourceEventSeqs: [7],
      }],
    }],
    referencedExchanges: [{
      requestId: "request-prior-task",
      requestEventId: "event-prior-task",
      requestEventSeq: 4,
      requestSourceEventSeq: 4,
      responseEventSeq: 6,
      submittedAtUtc: "2026-11-16T12:00:00.000Z",
      request: "Complete Call Alice and preserve the task identity.",
      response: "Completed Call Alice.",
      status: "complete",
      taskOutcome: "complete",
      objectReferencePolicy: "reusable",
      objectReferences: [referencedTask],
    }],
  });
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  let updates = 0;
  registry.withCapability("todos").register({
    name: "todo_complete_one",
    description: "Complete one exact to-do.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    metadata: {
      [objectInputBindingsMetadataKey]: {
        protocol: "agent-slayer.object-input-bindings",
        version: 1,
        bindings: [{
          path: "/personal_task_id",
          objectType: "todos.personal_task",
          value: "id",
          role: "subject",
        }],
      },
    },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { personal_task_id: { type: "integer", minimum: 1 } },
      required: ["personal_task_id"],
    },
    async execute({ personal_task_id }) {
      updates += 1;
      return { updated: true, personal_task_id };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.match(payload.developerInstructions, /# Explicitly referenced exchanges/u);
        assert.match(payload.developerInstructions, /Complete Call Alice and preserve the task identity\./u);
        assert.match(payload.developerInstructions, /Completed Call Alice\./u);
        assert.match(payload.developerInstructions, /agent-slayer:\/\/todos\/178/u);
        assert.match(payload.developerInstructions, /agent-slayer:\/\/contacts\/44/u);
        assert.doesNotMatch(payload.developerInstructions, /agent-slayer:\/\/calendar-events\/99/u);
        assert.doesNotMatch(payload.developerInstructions, /reference-sets\/objects\/unrelated/u);
        return completed(JSON.stringify(core({
          objective: "Complete task 178 from the referenced exchange.",
          conversationSummary: "The referenced exchange identifies task 178.",
          actions: [{ instruction: "Complete task 178.", targetRefs: [] }],
          capabilities: ["todos"],
        })));
      }
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "complete-referenced-task",
        tool: "todo_complete_one",
        arguments: { personal_task_id: 178 },
      });
      assert.equal(result.ok, true);
      return completed("Completed task 178.", 30);
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-reference-use",
    requestEventId: "event-current",
    text: "Complete that task; Kristen is the person I mean in the separate note.",
  }), "Completed task 178.");
  assert.equal(updates, 1);
  assert.equal(ledger.events.some(({ type }) => type === "object.binding.rejected"), false);
});

test("date inconsistency gets one exceptional correction before tools are exposed", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarUpdateTool(registry, async () => ({ updated: true }));
  const resolution = {
    sourceText: "Friday",
    sourceEventSeqs: [9],
    weekday: "Friday",
    localDate: "2026-10-16",
    timeZone: "America/New_York",
    role: "target",
    appliesTo: "calendar_start",
  };
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Move event 12 to Friday.",
          actions: [{ instruction: "Move event 12 to Friday.", targetRefs: [] }],
          temporalResolutions: [{ ...resolution, localDate: "2026-10-15" }],
        })));
      }
      if (index === 1) {
        assert.match(payload.developerInstructions, /Deterministic temporal validation rejected/);
        assert.equal(payload.tools.length, 0);
        return completed(JSON.stringify(core({
          objective: "Move event 12 to Friday.",
          actions: [{ instruction: "Move event 12 to Friday.", targetRefs: [] }],
          temporalResolutions: [resolution],
        })));
      }
      assert.equal(index, 2);
      const result = await payload.onToolCall({
        callId: "move-event",
        tool: "calendar_event_update",
        arguments: { calendar_event_id: 12, title: null, status: null },
      });
      assert.equal(result.ok, true);
      return completed("Moved the event to Friday.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-date", requestEventId: "event-current", text: "Move event 12 to Friday.",
  }), "Moved the event to Friday.");
  assert.equal(requests.length, 3);
});

test("a declared reversible delete lifecycle satisfies ordinary delete language", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarRoutineUpdateTool(registry, async () => ({
    updated: true,
    routine: {
      calendar_routine_id: 14,
      title: "Morning Exercise",
      disabled_at_utc: "2026-10-26T02:35:57.409Z",
    },
  }));
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Delete calendar routine 14.",
          conversationSummary: "The user explicitly asked to delete one calendar routine.",
          actions: [{ instruction: "Delete calendar routine 14.", targetRefs: [] }],
        })));
      }
      if (index === 1) {
        const result = await payload.onToolCall({
          callId: "disable-routine",
          tool: "calendar_routine_update",
          arguments: {
            calendar_routine_id: 14,
            version: "2026-09-23T18:26:40.652Z",
            disabled: true,
          },
        });
        assert.equal(result.ok, true);
        return completed("Disabled Morning Exercise, so it will not generate new events. Its already-generated events remain connected to the retained routine history.");
      }
      assert.equal(index, 2);
      assert.match(payload.developerInstructions, /DESTRUCTIVE_INTENT_SEMANTICS/);
      assert.match(payload.developerInstructions, /Delete is the reversible disabled lifecycle state/);
      assert.match(payload.baseInstructions, /successful receipt proving that state satisfies an ordinary delete request/i);
      return completed(JSON.stringify({
        version: 1,
        outcome: "complete",
        requiresUserInput: false,
        missingInformation: [],
        summary: "The declared routine delete lifecycle was completed and reported literally.",
        satisfied: ["Routine 14 was disabled, stopping new event generation while retaining its definition and already-generated events."],
        remaining: [],
        repairInstructions: [],
        responseCorrection: null,
      }));
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-delete", requestEventId: "event-current", text: "Delete calendar routine 14.",
  }), "Disabled Morning Exercise, so it will not generate new events. Its already-generated events remain connected to the retained routine history.");
  assert.equal(requests.length, 3);
});

test("semantic audit can resolve incomplete mechanical outcome correlation without repair", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarUpdateTool(registry, async () => ({ updated: true }));
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Rename calendar event 3165 to Admin.",
        conversationSummary: "The user wants one calendar event renamed.",
        actions: [{
          instruction: "Rename calendar event 3165 to Admin.",
          targetRefs: [],
          outcomes: [{
            description: "Calendar event 3165 in its renamed final state.",
            targetRefs: [],
            cardinality: { minimum: 1, maximum: 1, basis: "request" },
          }],
        }],
      })));
      if (index === 1) {
        const result = await payload.onToolCall({
          callId: "rename-event-with-compact-receipt",
          tool: "calendar_event_update",
          arguments: { calendar_event_id: 3165, title: "Admin", status: null },
        });
        assert.equal(result.ok, true);
        return completed("Renamed the event to Admin.");
      }
      assert.equal(index, 2);
      assert.match(payload.developerInstructions, /INTENT_OUTCOME_EVIDENCE_INCOMPLETE/u);
      assert.match(payload.developerInstructions, /not proof that the requested work failed/i);
      return completed(JSON.stringify({
        version: 1,
        outcome: "complete",
        requiresUserInput: false,
        missingInformation: [],
        summary: "The exact bound update receipt proves event 3165 was renamed.",
        satisfied: ["calendar_event_update succeeded for event 3165 with title Admin."],
        remaining: [],
        repairInstructions: [],
        responseCorrection: null,
      }));
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-audit-resolves-correlation",
    requestEventId: "event-current",
    text: "Rename event 3165 to Admin.",
  }), "Renamed the event to Admin.");
  assert.equal(requests.length, 3, "a complete audit must not start a repair interaction");
  const resolution = ledger.events.find(({ type }) => type === "completion.evidence.resolved");
  assert.ok(resolution);
  assert.deepEqual(resolution.payload.findingCodes, ["INTENT_OUTCOME_EVIDENCE_INCOMPLETE"]);
  assert.equal(ledger.events.some(({ payload }) => payload?.workflowStep === "repair"), false);
});

test("contact tagging regression connects one existing and thirteen created contacts despite an inferred same-type role", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const contacts = registry.withCapability("contacts", {}, {
    contact_tag_add_batch: { allowUnboundInputs: true },
    contact_import: { allowUnboundInputs: true },
  });
  contacts.register({
    name: "contact_tag_add_batch",
    description: "Tag exact contacts and return literal per-contact evidence.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        tag: { type: "string" },
        contact_ids: { type: "array", items: { type: "integer" } },
      },
      required: ["tag", "contact_ids"],
    },
    async execute() {
      return {
        results: [{
          status: "tagged",
          contact: {
            contact_id: 399, ref: "agent-slayer://contacts/399",
            display_name: "Emily Wu", status: "active",
          },
        }],
      };
    },
  });
  contacts.register({
    name: "contact_import",
    description: "Create a bounded batch of contacts.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object", additionalProperties: false,
      properties: { entries: { type: "array", items: { type: "object" } } },
      required: ["entries"],
    },
    async execute() {
      return {
        items: Array.from({ length: 13 }, (_, index) => ({
          status: "imported",
          contact: {
            contact_id: 1613 + index,
            ref: `agent-slayer://contacts/${1613 + index}`,
            display_name: `service-${index + 1}@example.test`,
            status: "active",
          },
        })),
      };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Ensure the fourteen supplied addresses have tagged contacts.",
        conversationSummary: "Tag existing matches and create contacts for unmatched addresses.",
        actions: [{
          instruction: "Apply the tag to existing matches and create tagged contacts for unmatched addresses.",
          targetRefs: [],
          outcomes: [{
            description: "A predicted tag representation.",
            targetRefs: [],
            cardinality: { minimum: 1, maximum: 1, basis: "inferred" },
          }, {
            description: "Contacts corresponding to the supplied addresses.",
            targetRefs: [],
            cardinality: { minimum: 14, maximum: 14, basis: "request" },
          }],
        }],
        capabilities: ["contacts"],
      })));
      assert.equal(index, 1);
      await payload.onToolCall({
        callId: "tag-existing", tool: "contact_tag_add_batch",
        arguments: { tag: "St. Mary School", contact_ids: [399] },
      });
      await payload.onToolCall({
        callId: "create-unmatched", tool: "contact_import",
        arguments: { entries: Array.from({ length: 13 }, () => ({})) },
      });
      return completed("Tagged all fourteen contacts.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-contact-tag-regression",
    requestEventId: "event-current",
    text: "Tag these email contacts and create any missing contacts.",
  }), "Tagged all fourteen contacts.");
  assert.equal(requests.length, 2);
  assert.equal(ledger.events.find(({ name }) => name === "Audit skipped").payload.skipped, true);
  const connected = ledger.events.filter(({ type }) => type === "intent.outcomes.observed");
  assert.equal(connected.length, 2);
  assert.ok(connected.every(({ content }) => content === "action_1.outcome_2"));
});

test("a material user choice ends audit as needs information instead of starting repair", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("calendar").register({
    name: "calendar_routine_list",
    description: "List reusable calendar routines.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    async execute() {
      return {
        routines: [
          { calendar_routine_id: 14, title: "Morning Exercise", recurrence_rule: "FREQ=DAILY;INTERVAL=1" },
          { calendar_routine_id: 15, title: "Morning Meditation", recurrence_rule: "FREQ=DAILY;INTERVAL=1" },
          { calendar_routine_id: 21, title: "Morning Video Creation", recurrence_rule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR" },
        ],
      };
    },
  });
  const question = "Should the new 45-minute morning routine run daily or on weekdays only?";
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Replace three morning routines with one 45-minute morning routine.",
        conversationSummary: "The user wants three selected routines combined into one.",
        actions: [{ instruction: "Create one replacement routine and disable the three originals.", targetRefs: [] }],
      })));
      if (index === 1) {
        const result = await payload.onToolCall({
          callId: "list-routines",
          tool: "calendar_routine_list",
          arguments: {
            result_filter: {
              collection_path: null,
              query: null,
              match_mode: "all_terms",
              include_fields: [],
              exclude_fields: [],
              max_items: 20,
              max_characters: 20000,
            },
          },
        });
        assert.equal(result.ok, true);
        return completed(question);
      }
      assert.equal(index, 2);
      assert.match(payload.developerInstructions, /ACTION_WITHOUT_MUTATION_RECEIPT/);
      assert.match(payload.baseInstructions, /callable read or mutation tools does not make an unknown user preference repairable/i);
      assert.match(payload.outputSchema.properties.outcome.description, /needs_information/);
      return completed(JSON.stringify({
        version: 1,
        outcome: "repair_needed",
        requiresUserInput: true,
        missingInformation: ["Choose whether the replacement routine recurs daily or on weekdays only."],
        summary: "The selected routines have conflicting recurrence schedules.",
        satisfied: ["The three source routines and their recurrences were read."],
        remaining: ["Choose one recurrence before creating the replacement routine."],
        repairInstructions: ["Ask the user to choose daily or weekdays."],
        responseCorrection: null,
      }));
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-combine-routines", requestEventId: "event-current",
    text: "Combine these into one 45-minute morning routine.",
  }), question);
  assert.equal(requests.length, 3, "needs information must not start a repair interaction");
  const audit = ledger.events.find(({ name, phase }) => (
    name === "Audit exceptional outcome" && phase === "end"
  ));
  assert.equal(audit.payload.result.outcome, "needs_information");
  assert.deepEqual(audit.payload.result.repairInstructions, []);
});

test("a deterministic provider-configuration blocker stops without audit or repair", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("web").register({
    name: "provider_catalog_read",
    description: "Read a configured provider catalog.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        queries: {
          type: "array", minItems: 1, maxItems: 5,
          items: { type: "string", minLength: 1 },
        },
      },
      required: ["queries"],
    },
    async execute() {
      const error = new Error("Example Search is not configured");
      Object.defineProperty(error, "toolFailure", { value: {
        contractVersion: 1,
        kind: "authentication_failure",
        code: "PROVIDER_NOT_CONFIGURED",
        terminalForCurrentRequest: true,
        retry: "after_provider_configuration",
        serverName: "Example Search",
        capabilityId: "web",
        transportId: "example-search",
        contractFingerprint: "a".repeat(64),
        step: "provider_configuration",
        method: "POST",
        path: "/search",
        httpStatus: null,
      } });
      throw error;
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Research and update the selected music files.",
        actions: [{ instruction: "Research the works, then update the files.", targetRefs: [] }],
        capabilities: ["web"],
      })));
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "read-provider-catalog",
        tool: "provider_catalog_read",
        arguments: {
          queries: ["Mozart K. 319"],
          result_filter: {
            collection_path: null, query: null, match_mode: "all_terms",
            include_fields: [], exclude_fields: [], max_items: 10, max_characters: 10000,
          },
        },
      });
      assert.equal(result.ok, false);
      assert.ok(result.toolFailure, JSON.stringify(result));
      assert.equal(result.toolFailure.code, "PROVIDER_NOT_CONFIGURED");
      assert.equal(result.toolFailure.terminalForCurrentRequest, true);
      return completed("I could not research the music, so I made no file changes.");
    },
  });

  const response = await runtime.run({
    requestId: "request-search-unconfigured", requestEventId: "event-current",
    text: "Research these works and update their files.",
  });
  assert.match(response, /made no file changes/i);
  assert.match(response, /Example Search is not configured/u);
  assert.equal(requests.length, 2);
  assert.equal(ledger.events.some((event) => (
    event.type === "agent.step" && ["audit", "repair"].includes(event.payload?.workflowStep)
  )), false);
  assert.equal(ledger.events.some(({ type }) => type === "tool.retry.blocked"), true);
});

test("an exceptional repair is audited again before its response is accepted", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarUpdateTool(registry, async () => ({
    updated: true,
    event: { calendar_event_id: 3165, status: "cancelled" },
  }));
  registry.withCapability("calendar").register({
    name: "calendar_event_delete",
    description: "Permanently delete one exact calendar event.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    parameters: {
      type: "object", additionalProperties: false,
      properties: { calendar_event_id: { type: "integer", minimum: 1 } },
      required: ["calendar_event_id"],
    },
    async execute({ calendar_event_id: calendarEventId }) {
      return { deleted: true, calendar_event_id: calendarEventId };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Permanently erase calendar event 3165 without retaining it as archived history.",
        actions: [{ instruction: "Permanently erase calendar event 3165 without retaining it.", targetRefs: [] }],
      })));
      if (index === 1) {
        await payload.onToolCall({
          callId: "cancel-first", tool: "calendar_event_update",
          arguments: { calendar_event_id: 3165, title: null, status: "cancelled" },
        });
        return completed("Cancelled the event.");
      }
      if (index === 2) return completed(JSON.stringify({
        version: 1,
        outcome: "repair_needed",
        requiresUserInput: false,
        missingInformation: [],
        summary: "Cancellation did not satisfy deletion.",
        satisfied: ["The event was cancelled."],
        remaining: ["The event must be permanently deleted."],
        repairInstructions: ["Call the exact permanent-delete tool for event 3165."],
        responseCorrection: null,
      }));
      if (index === 3) {
        assert.match(payload.developerInstructions, /Cancellation did not satisfy deletion/);
        const result = await payload.onToolCall({
          callId: "delete-repair", tool: "calendar_event_delete",
          arguments: { calendar_event_id: 3165 },
        });
        assert.equal(result.ok, true);
        return completed("Deleted the event permanently and notified the attendees.");
      }
      assert.equal(index, 4);
      assert.match(payload.developerInstructions, /post_repair_verification/);
      assert.match(payload.developerInstructions, /calendar_event_delete/);
      return completed(JSON.stringify({
        version: 1,
        outcome: "complete",
        requiresUserInput: false,
        missingInformation: [],
        summary: "The repaired receipt proves permanent deletion.",
        satisfied: ["Calendar event 3165 was permanently deleted."],
        remaining: [],
        repairInstructions: [],
        responseCorrection: {
          reason: "The receipt does not establish that attendees were notified.",
          replacement: "Deleted the event permanently.",
        },
      }));
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-delete-repair", requestEventId: "event-current",
    text: "Permanently erase calendar event 3165; do not retain archived history.",
  }), "Deleted the event permanently.");
  assert.equal(requests.length, 5);
});

test("repair retains failed-call history and blocks the identical doomed retry", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  let executions = 0;
  calendarUpdateTool(registry, async ({ title }) => {
    executions += 1;
    if (title === null) throw new Error("A new title is required for this rename.");
    return { updated: true, event: { calendar_event_id: 3165, title } };
  });
  const failedArguments = { calendar_event_id: 3165, title: null, status: "confirmed" };
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) return completed(JSON.stringify(core({
        objective: "Rename calendar event 3165 to Admin.",
        actions: [{
          instruction: "Rename calendar event 3165 to Admin.", targetRefs: [],
          outcomes: [{
            description: "Calendar event 3165 is named Admin.", targetRefs: [],
            cardinality: { minimum: 1, maximum: 1, basis: "request" },
          }],
        }],
      })));
      if (index === 1) {
        const failed = await payload.onToolCall({
          callId: "rename-missing-title", tool: "calendar_event_update",
          arguments: failedArguments,
        });
        assert.equal(failed.ok, false);
        return completed("I could not rename the event.");
      }
      if (index === 2) return completed(JSON.stringify({
        version: 1,
        outcome: "repair_needed",
        requiresUserInput: false,
        missingInformation: [],
        summary: "The attempted update omitted the requested title.",
        satisfied: [],
        remaining: ["Rename event 3165 to Admin."],
        repairInstructions: ["Retry with the requested title Admin."],
        responseCorrection: null,
      }));
      if (index === 3) {
        assert.match(payload.developerInstructions, /Failed-call ledger \(runtime-enforced across execution and repair\)/u);
        assert.match(payload.developerInstructions, /A new title is required for this rename/u);
        assert.match(payload.developerInstructions, /argumentsFingerprint/u);
        const duplicate = await payload.onToolCall({
          callId: "rename-identical-repair", tool: "calendar_event_update",
          arguments: { status: "confirmed", title: null, calendar_event_id: 3165 },
        });
        assert.equal(duplicate.ok, false);
        assert.equal(duplicate.stopToolLoop, true);
        const corrected = await payload.onToolCall({
          callId: "rename-corrected-repair", tool: "calendar_event_update",
          arguments: { calendar_event_id: 3165, title: "Admin", status: "confirmed" },
        });
        assert.equal(corrected.ok, true);
        return completed("Renamed the event to Admin.");
      }
      assert.equal(index, 4);
      return completed(JSON.stringify({
        version: 1,
        outcome: "complete",
        requiresUserInput: false,
        missingInformation: [],
        summary: "The corrected receipt proves the rename.",
        satisfied: ["Calendar event 3165 is named Admin."],
        remaining: [],
        repairInstructions: [],
        responseCorrection: null,
      }));
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-repair-failure-memory",
    requestEventId: "event-current",
    text: "Rename calendar event 3165 to Admin.",
  }), "Renamed the event to Admin.");
  assert.equal(executions, 2, "the identical repair call must be blocked before tool execution");
  assert.equal(requests.length, 5);
});

test("ordinary informational work needs no mutation receipt and no audit", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("todos").register({
    name: "todo_list",
    description: "List current to-dos.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    async execute() { return { todos: [] }; },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          mode: "answer",
          objective: "Tell the user which to-dos are current.",
          conversationSummary: "The user asked for the current to-do list.",
          actions: [],
          capabilities: ["todos"],
        })));
      }
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "list",
        tool: "todo_list",
        arguments: {
          result_filter: {
            collection_path: null,
            query: null,
            match_mode: "all_terms",
            include_fields: [],
            exclude_fields: [],
            max_items: 200,
            max_characters: 32768,
          },
        },
      });
      assert.equal(result.ok, true);
      return completed("There are no current to-dos.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-list", requestEventId: "event-current", text: "What are my current to-dos?",
  }), "There are no current to-dos.");
  assert.equal(requests.length, 2);
});

test("a tool-free answer skips tool selection without forcing a capability", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          mode: "answer",
          objective: "Reply conversationally.",
          conversationSummary: "The user greeted the agent.",
          actions: [],
          capabilities: [],
        })));
      }
      assert.equal(index, 1);
      assert.deepEqual(payload.tools, []);
      return completed("Hello.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-tool-free",
    requestEventId: "event-current",
    text: "Hello.",
  }), "Hello.");
  assert.equal(requests.length, 2);
  assert.equal(ledger.events.some(({ payload }) => payload?.workflowStep === "tool_selection"), false);
});

test("schema-free selection exposes only the chosen exact schema to execution", async () => {
  const requests = [];
  const selectionRequests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  calendarUpdateTool(registry, async () => ({
    updated: true,
    event: { calendar_event_id: 3165, title: "Admin" },
  }));
  calendarRoutineUpdateTool(registry, async () => ({ updated: true }));
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    toolSelectionRunTurn: async (payload) => {
      selectionRequests.push(payload);
      assert.equal(payload.tools.length, 0);
      assert.deepEqual(new Set(payload.outputSchema.properties.selectedTools.items.enum), new Set([
        "calendar_event_update", "calendar_routine_update",
      ]));
      assert.match(payload.developerInstructions, /Schema-free tool selection/);
      assert.match(payload.developerInstructions, /calendar_event_update/);
      assert.doesNotMatch(payload.developerInstructions, /"inputSchema"|"parameters"\s*:/);
      return completed(JSON.stringify({
        version: 1,
        summary: "Rename the exact calendar event with the focused event update tool.",
        selectedTools: ["calendar_event_update"],
      }));
    },
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          objective: "Rename calendar event 3165 to Admin.",
          conversationSummary: "The user wants one calendar event renamed.",
          actions: [{ instruction: "Rename calendar event 3165 to Admin.", targetRefs: [] }],
        })));
      }
      assert.equal(index, 1);
      assert.deepEqual(new Set(payload.tools.map(({ name }) => name)), new Set([
        "calendar_event_update", "request_tools",
      ]));
      assert.match(payload.developerInstructions, /Rename the exact calendar event/);
      const result = await payload.onToolCall({
        callId: "update-event",
        tool: "calendar_event_update",
        arguments: { calendar_event_id: 3165, title: "Admin", status: null },
      });
      assert.equal(result.ok, true);
      return completed("Renamed the event to Admin.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-schema-split",
    requestEventId: "event-current",
    text: "Rename calendar event 3165 to Admin.",
  }), "Renamed the event to Admin.");
  assert.equal(selectionRequests.length, 1);
  assert.equal(requests.length, 2);
});

test("tool-specific protected fields preserve nested batch evidence through projection", async () => {
  const requests = [];
  const ledger = fakeLedger();
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("contacts").register({
    name: "nested_contact_lookup",
    description: "Return exact contact matches grouped by query.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    readResultCollectionPaths: ["/results"],
    readResultProtectedFields: ["query", "match_count", "matches"],
    parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    async execute() {
      return {
        query_count: 1,
        results: [{
          query: "Eddie Moore",
          match_count: 1,
          matches: [{ contact_id: 383, display_name: "Eddie Moore", status: "active" }],
        }],
      };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          mode: "answer",
          objective: "Find the current contact for Eddie Moore.",
          conversationSummary: "The user requested one read-only contact lookup.",
          actions: [],
          capabilities: ["contacts"],
        })));
      }
      assert.equal(index, 1);
      const result = await payload.onToolCall({
        callId: "nested-lookup",
        tool: "nested_contact_lookup",
        arguments: {
          result_filter: {
            collection_path: "/results",
            query: null,
            match_mode: "all_terms",
            include_fields: ["contact_id", "display_name", "status"],
            exclude_fields: [],
            max_items: 100,
            max_characters: 30_000,
          },
        },
      });
      assert.equal(result.ok, true);
      assert.deepEqual(result.result.results, [{
        query: "Eddie Moore",
        match_count: 1,
        matches: [{ contact_id: 383, display_name: "Eddie Moore", status: "active" }],
      }]);
      return completed("Eddie Moore matches active contact 383.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-nested-lookup", requestEventId: "event-current",
    text: "Find the current contact for Eddie Moore without changing anything.",
  }), "Eddie Moore matches active contact 383.");
  assert.equal(requests.length, 2);
});

test("structured execution retains the database read core when orientation selects only search", async () => {
  const requests = [];
  const ledger = fakeLedger({ conversation: [] });
  const registry = new ToolRegistry();
  registerNativeCapabilities(registry);
  registry.withCapability("search").register({
    name: "global_search",
    description: "Search discovery sources.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
    async execute() { throw new Error("history search must not be needed"); },
  });
  for (const name of ["database_schema", "database_read"]) {
    registry.withCapability("database").register({
      name,
      description: `Bounded ${name}.`,
      annotations: { readOnlyHint: true, destructiveHint: false },
      parameters: { type: "object", additionalProperties: false, properties: {}, required: [] },
      async execute() { return {}; },
    });
  }
  registry.withCapability("database").register({
    name: "database_aggregate",
    description: "Count rows by declared dimensions.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        objectName: { type: "string" },
        where: { type: "object", additionalProperties: true },
        dimensions: { type: "array", items: { type: "object", additionalProperties: true } },
      },
      required: ["objectName", "where", "dimensions"],
    },
    async execute() {
      return {
        objectName: "todo_personal", totalCount: 3, totalBucketCount: 2,
        exhaustive: true, buckets: [
          { values: { related_contact_id: "present" }, count: 2 },
          { values: { related_contact_id: "missing" }, count: 1 },
        ],
      };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        return completed(JSON.stringify(core({
          mode: "answer",
          objective: "Count Watch Jobs with and without contact connections.",
          conversationSummary: "The user wants current connected and unconnected Watch Jobs totals.",
          actions: [],
          capabilities: ["search"],
        })));
      }
      assert.equal(index, 1);
      assert.deepEqual(new Set(payload.tools.map(({ name }) => name)), new Set([
        "global_search", "database_schema", "database_read", "database_aggregate",
      ]));
      const result = await payload.onToolCall({
        callId: "aggregate-watch-jobs",
        tool: "database_aggregate",
        arguments: {
          objectName: "todo_personal",
          where: { todo_group_id: 10 },
          dimensions: [{ column: "related_contact_id", mode: "presence" }],
          result_filter: {
            collection_path: "/buckets",
            query: null,
            match_mode: "all_terms",
            include_fields: [],
            exclude_fields: [],
            max_items: 10,
            max_characters: 10000,
          },
        },
      });
      assert.equal(result.ok, true);
      return completed("Of 3 Watch Jobs, 1 is unconnected and 2 are connected.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-watch-job-count", requestEventId: "event-current",
    text: "how many of the watch jobs are not connected to a contact?",
  }), "Of 3 Watch Jobs, 1 is unconnected and 2 are connected.");
  assert.deepEqual(
    ledger.events.find(({ type }) => type === "orientation.core").payload.core.capabilities,
    ["search", "database"],
  );
  assert.deepEqual(
    ledger.events.find(({ type }) => type === "capability.selection").payload,
    {
      selectedByOrientation: ["search"],
      addedReadOnlyCoreCapabilities: ["database"],
      acceptedCapabilities: ["search", "database"],
    },
  );
  assert.equal(ledger.events.find(({ name }) => name === "Audit skipped").payload.skipped, true);
});

test("a complex continuation can recover opaque prior evidence during execution without bloating orientation", async () => {
  const requests = [];
  const ledger = fakeLedger({
    conversation: [{
      eventSeq: 4,
      requestId: "request-import-prior",
      role: "assistant",
      content: "The import job is ready to continue.",
    }],
    toolReceipts: [{
      receiptEventSeq: 42,
      requestId: "request-import-prior",
      occurredAtUtc: "2026-10-14T12:00:00Z",
      tool: "remote_accounting_start_import",
      status: "complete",
      ok: true,
    }],
  });
  const registry = new ToolRegistry();
  registry.register({
    name: "tool_receipt_read",
    description: "Read one exact durable tool receipt.",
    capabilityId: "database",
    annotations: { readOnlyHint: true, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { receipt_event_seq: { type: "integer" } },
      required: ["receipt_event_seq"],
    },
    async execute({ receipt_event_seq }) {
      assert.equal(receipt_event_seq, 42);
      return { result: { import_job_id: "job-42" } };
    },
  });
  registry.register({
    name: "remote_accounting_resume_import",
    description: "Resume an exact accounting import job.",
    source: "mcp:accounting",
    annotations: { readOnlyHint: false, destructiveHint: false },
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { import_job_id: { type: "string" } },
      required: ["import_job_id"],
    },
    async execute({ import_job_id }) {
      assert.equal(import_job_id, "job-42");
      return { resumed: true, import_job_id };
    },
  });
  const runtime = runtimeWith({
    registry,
    ledger,
    requests,
    runTurn: async (payload, index) => {
      if (index === 0) {
        assert.doesNotMatch(payload.developerInstructions, /Recent durable receipt index/);
        return completed(JSON.stringify(core({
          objective: "Resume the existing accounting import.",
          conversationSummary: "The user wants the previously prepared accounting import resumed.",
          actions: [{ instruction: "Resume the existing accounting import.", targetRefs: [] }],
          capabilities: ["integration:accounting"],
        })));
      }
      assert.equal(index, 1);
      assert.match(payload.developerInstructions, /Recent durable receipt index/);
      assert.deepEqual(payload.tools.map(({ name }) => name), [
        "tool_receipt_read", "remote_accounting_resume_import",
      ]);
      const receipt = await payload.onToolCall({
        callId: "read-receipt",
        tool: "tool_receipt_read",
        arguments: {
          receipt_event_seq: 42,
          result_filter: {
            collection_path: null,
            query: null,
            match_mode: "all_terms",
            include_fields: [],
            exclude_fields: [],
            max_items: 200,
            max_characters: 32768,
          },
        },
      });
      assert.equal(receipt.ok, true);
      const resumed = await payload.onToolCall({
        callId: "resume-import",
        tool: "remote_accounting_resume_import",
        arguments: { import_job_id: "job-42" },
      });
      assert.equal(resumed.ok, true);
      return completed("Resumed the accounting import.");
    },
  });

  assert.equal(await runtime.run({
    requestId: "request-resume", requestEventId: "event-current",
    text: "Resume the existing accounting import.",
  }), "Resumed the accounting import.");
  assert.equal(requests.length, 2);
});

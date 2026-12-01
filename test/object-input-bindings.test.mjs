import assert from "node:assert/strict";
import test from "node:test";
import {
  constrainToolObjectInputs,
  objectInputBindingProblem,
  objectInputBindingsMetadataKey,
  validateObjectInputBindings,
} from "../src/object-input-bindings.mjs";
import { ToolRegistry } from "../src/tools/registry.mjs";
import { normalizeObjectReferenceGroups } from "../src/object-references.mjs";

const contract = {
  protocol: "agent-slayer.object-input-bindings",
  version: 1,
  bindings: [{ path: "/account_id", objectType: "accounting.account", value: "id" }],
};
const tool = {
  name: "remote_accounting_search_transactions",
  source: "mcp:accounting",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: { account_id: { type: "integer", minimum: 1 } },
  },
  metadata: { [objectInputBindingsMetadataKey]: contract },
};
const selected = [{
  mention: "that account", type: "accounting.account", source: "mcp:accounting",
  objects: [{ id: 178, ref: "accounting://accounts/178", display: "Operating Checking" }],
  sourceEventSeqs: [30_801],
}];
function fixtureSelection(summary) {
  return {
    protocol: "agent-slayer.tool-description",
    version: 1,
    summary,
    actionClasses: ["UPDATE"],
    effectClassifications: ["MUTATING"],
  };
}

test("provider-declared object bindings preserve the owning callable schema", () => {
  assert.deepEqual(validateObjectInputBindings(contract), contract);
  const constrained = constrainToolObjectInputs(tool, selected);
  assert.equal(constrained, tool);
  assert.equal(tool.inputSchema.properties.account_id.enum, undefined, "the registered provider schema stays immutable");
});

test("provider-declared nullable branches remain unchanged", () => {
  const nullableTool = {
    ...tool,
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { account_id: { type: ["integer", "null"], minimum: 1 } },
    },
  };
  const constrained = constrainToolObjectInputs(nullableTool, selected);
  assert.equal(constrained, nullableTool);
  assert.equal(objectInputBindingProblem({
    toolDefinition: nullableTool, argumentsObject: { account_id: null }, selectedGroups: selected,
  }), null);
});

test("the call boundary rejects a substituted ID and accepts the exact bound ID", () => {
  assert.match(objectInputBindingProblem({
    toolDefinition: tool, argumentsObject: { account_id: 1 }, selectedGroups: selected,
  }), /must use an exact verified id.*178/);
  assert.equal(objectInputBindingProblem({
    toolDefinition: tool, argumentsObject: { account_id: 178 }, selectedGroups: selected,
  }), null);
});

test("exact mutation subjects exclude newly observed substitutes while reads and supporting roles can use them", () => {
  const binding = { path: "/item_id", objectType: "example.item", value: "id" };
  const definition = { name: "example_update", source: "mcp:example",
    metadata: { [objectInputBindingsMetadataKey]: { ...contract, bindings: [binding] } } };
  const group = (id) => ({ type: "example.item", source: "mcp:example", mention: "Item", sourceEventSeqs: [1],
    objects: [{ id, ref: `example://items/${id}`, display: `Item ${id}` }] });
  const request = { toolDefinition: definition, argumentsObject: { item_id: 2 },
    selectedGroups: [group(1)], exactSubjectGroups: [group(1)], observedGroups: [group(2)] };
  assert.match(objectInputBindingProblem(request), /exact subjects selected/);
  assert.equal(objectInputBindingProblem({ ...request, argumentsObject: { item_id: 1 } }), null);
  assert.equal(objectInputBindingProblem({ ...request,
    toolDefinition: { ...definition, annotations: { readOnlyHint: true } } }), null);
  assert.equal(objectInputBindingProblem({ ...request, toolDefinition: { ...definition,
    metadata: { [objectInputBindingsMetadataKey]: { ...contract, bindings: [{ ...binding, role: "destination" }] } },
  } }), null);
});

test("singleton inputs may choose one verified object while explicit batch selections require the complete set", () => {
  const selectedBatch = [{
    ...selected[0],
    objects: [
      ...selected[0].objects,
      { id: 179, ref: "accounting://accounts/179", display: "Tax Checking" },
    ],
  }];
  assert.equal(objectInputBindingProblem({
    toolDefinition: tool, argumentsObject: { account_id: 178 }, selectedGroups: selectedBatch,
  }), null);

  const batchTool = {
    ...tool,
    name: "remote_accounting_update_accounts",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { updates: { type: "array", items: {
        type: "object", properties: { account_id: { type: "integer" } },
      } } },
    },
    metadata: { [objectInputBindingsMetadataKey]: {
      protocol: "agent-slayer.object-input-bindings", version: 1,
      bindings: [{ path: "/updates/*/account_id", objectType: "accounting.account", value: "id" }],
    } },
  };
  assert.match(objectInputBindingProblem({
    toolDefinition: batchTool,
    argumentsObject: { updates: [{ account_id: 178 }] },
    selectedGroups: selectedBatch,
    completeGroups: selectedBatch,
  }), /must include the complete explicit.*Tax Checking/u);
  assert.equal(objectInputBindingProblem({
    toolDefinition: batchTool,
    argumentsObject: { updates: [{ account_id: 178 }, { account_id: 179 }] },
    selectedGroups: selectedBatch,
    completeGroups: selectedBatch,
  }), null);
});

test("complete explicit selections may be distributed across same-type role bindings", () => {
  const selectedContacts = [{
    mention: "those contacts", type: "contacts.contact", source: "native:contacts",
    objects: [
      { id: 135, ref: "agent-slayer://contacts/135", display: "Luzia Ruffing" },
      { id: 587, ref: "agent-slayer://contacts/587", display: "Luzia" },
    ],
    sourceEventSeqs: [58_444],
  }];
  const mergeTool = {
    ...tool,
    name: "contact_merge",
    source: "local",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        merges: { type: "array", items: {
          type: "object", properties: {
            keep_contact_id: { type: "integer" },
            merge_contacts: { type: "array", items: {
              type: "object", properties: { contact_id: { type: "integer" } },
            } },
          },
        } },
      },
    },
    metadata: { [objectInputBindingsMetadataKey]: {
      protocol: "agent-slayer.object-input-bindings", version: 1,
      bindings: [
        {
          path: "/merges/*/keep_contact_id", objectType: "contacts.contact",
          value: "id", role: "merge_destination",
        },
        {
          path: "/merges/*/merge_contacts/*/contact_id", objectType: "contacts.contact",
          value: "id", role: "merge_source",
        },
      ],
    } },
  };

  assert.equal(objectInputBindingProblem({
    toolDefinition: mergeTool,
    argumentsObject: {
      merges: [{ keep_contact_id: 587, merge_contacts: [{ contact_id: 135 }] }],
    },
    selectedGroups: selectedContacts,
    completeGroups: selectedContacts,
  }), null);
  assert.match(objectInputBindingProblem({
    toolDefinition: mergeTool,
    argumentsObject: { merges: [{ keep_contact_id: 587, merge_contacts: [] }] },
    selectedGroups: selectedContacts,
    completeGroups: selectedContacts,
  }), /must include the complete explicit.*Luzia Ruffing/u);
});

test("a batch may use a verified subset of ordinary observed intent bindings", () => {
  const selectedBatch = [{
    ...selected[0],
    objects: [
      ...selected[0].objects,
      { id: 179, ref: "accounting://accounts/179", display: "Tax Checking" },
    ],
  }];
  const batchTool = {
    ...tool,
    name: "remote_accounting_update_accounts",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { updates: { type: "array", items: {
        type: "object", properties: { account_id: { type: "integer" } },
      } } },
    },
    metadata: { [objectInputBindingsMetadataKey]: {
      protocol: "agent-slayer.object-input-bindings", version: 1,
      bindings: [{ path: "/updates/*/account_id", objectType: "accounting.account", value: "id" }],
    } },
  };

  assert.equal(objectInputBindingProblem({
    toolDefinition: batchTool,
    argumentsObject: { updates: [{ account_id: 178 }] },
    selectedGroups: selectedBatch,
  }), null);
  assert.match(objectInputBindingProblem({
    toolDefinition: batchTool,
    argumentsObject: { updates: [{ account_id: 999 }] },
    selectedGroups: selectedBatch,
  }), /must use an exact verified id/u);
});

test("roles remain context while every exact same-type binding is available to provider inputs", () => {
  const roleTool = {
    name: "remote_accounting_preview_statement",
    source: "mcp:accounting",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: {
        account_id: { type: "integer", minimum: 1 },
        suspense_account_id: { type: "integer", minimum: 1 },
      },
    },
    metadata: {
      [objectInputBindingsMetadataKey]: {
        protocol: "agent-slayer.object-input-bindings", version: 1,
        bindings: [
          { path: "/account_id", objectType: "accounting.account", value: "id", role: "subject" },
          { path: "/suspense_account_id", objectType: "accounting.account", value: "id", role: "designated_suspense_account" },
        ],
      },
    },
  };
  const observed = [{
    mention: "designated suspense account", role: "designated_suspense_account",
    type: "accounting.account", source: "mcp:accounting",
    objects: [{ id: 279, ref: "accounting://accounts/279", display: "Ask Accountant Dollars" }],
    sourceEventSeqs: [30_802],
  }];
  const constrained = constrainToolObjectInputs(roleTool, selected, observed);
  assert.equal(constrained, roleTool);
  assert.equal(objectInputBindingProblem({
    toolDefinition: roleTool,
    argumentsObject: { account_id: 178, suspense_account_id: 279 },
    selectedGroups: selected,
    observedGroups: observed,
  }), null);
  assert.equal(objectInputBindingProblem({
    toolDefinition: roleTool,
    argumentsObject: { account_id: 178, suspense_account_id: 178 },
    selectedGroups: selected,
    observedGroups: observed,
  }), null);
});

test("a declared object input cannot receive an ID before its object is identified", () => {
  assert.match(objectInputBindingProblem({
    toolDefinition: tool, argumentsObject: { account_id: 1 },
  }), /1 is not identified/);
});

test("native tool registration declares first-class IDs, including IDs inside batches", () => {
  const registry = new ToolRegistry();
  registry.withCapability("todos", {
    todo_update_batch: fixtureSelection("Update explicitly selected to-dos in one batch."),
  }).register({
    name: "todo_update_batch", description: "Update selected to-dos.", capabilityId: "todos",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        updates: {
          type: "array", items: {
            type: "object", properties: { personal_task_id: { type: "integer" } },
          },
        },
      },
    },
    async execute() { return {}; },
  });
  const [definition] = registry.toolDefinitions();
  assert.deepEqual(definition.metadata[objectInputBindingsMetadataKey].bindings, [{
    path: "/updates/*/personal_task_id", objectType: "todos.personal_task", value: "id",
    role: "subject",
  }]);
  const selectedTodo = [{
    mention: "those tasks", type: "todos.personal_task", source: "native:todos",
    objects: [{ id: 8, ref: "agent-slayer://todos/8", display: "Buy coffee" }],
    sourceEventSeqs: [42],
  }];
  assert.match(objectInputBindingProblem({
    toolDefinition: definition,
    argumentsObject: { updates: [{ personal_task_id: 1 }] },
    selectedGroups: selectedTodo,
  }), /must use an exact verified id.*8/);
});

test("database string IDs canonicalize before a native calendar-contact action", () => {
  const registry = new ToolRegistry();
  registry.withCapability("calendar", {
    calendar_event_contact_link_set: {
      ...fixtureSelection("Link one exact contact to one exact event."),
      actionClasses: ["CREATE", "UPDATE", "DELETE"],
    },
  }).register({
    name: "calendar_event_contact_link_set",
    description: "Link a contact to an event.",
    capabilityId: "calendar",
    parameters: {
      type: "object", additionalProperties: false,
      required: ["calendar_event_id", "contact_id"],
      properties: {
        calendar_event_id: { type: "integer", minimum: 1 },
        contact_id: { type: "integer", minimum: 1 },
      },
    },
    async execute(argumentsObject) { return argumentsObject; },
  });
  const [definition] = registry.toolDefinitions();
  const observed = normalizeObjectReferenceGroups([
    {
      mention: "that event", type: "calendar.event", source: "native:calendar",
      objects: [{ id: "3113", ref: "agent-slayer://calendar-events/3113", display: "Call Lucas" }],
      sourceEventSeqs: [30_801],
    },
    {
      mention: "Lucas", type: "contacts.contact", source: "native:contacts",
      objects: [{ id: "578", ref: "agent-slayer://contacts/578", display: "Lucas Ruffing" }],
      sourceEventSeqs: [30_771],
    },
  ]);
  assert.deepEqual(observed.map(({ objects }) => objects[0].id), [3113, 578]);
  assert.equal(objectInputBindingProblem({
    toolDefinition: definition,
    argumentsObject: { calendar_event_id: 3113, contact_id: 578 },
    selectedGroups: observed,
  }), null);
  assert.equal(constrainToolObjectInputs(definition, observed), definition);
});

test("local tool results expose native database identities as integers", async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: "calendar_event_search",
    description: "Return an event and its linked contact.",
    capabilityId: "calendar",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    async execute() {
      return {
        events: [{
          calendar_event_id: "3113",
          linked_contacts: [{ contact_id: "578" }],
        }],
      };
    },
  });
  assert.deepEqual(await registry.execute("calendar_event_search", {}), {
    events: [{ calendar_event_id: 3113, linked_contacts: [{ contact_id: 578 }] }],
  });
});

test("the application-owned MCP upload bridge consumes an exact native file binding", () => {
  const uploadTool = {
    name: "remote_accounting_upload_statement_file",
    source: "mcp:accounting",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { file_id: { type: "integer", minimum: 1 } },
    },
    metadata: {
      "agent-slayer/artifactUpload": { transportId: "statement" },
      [objectInputBindingsMetadataKey]: {
        protocol: "agent-slayer.object-input-bindings",
        version: 1,
        bindings: [{
          path: "/file_id", objectType: "files.file", value: "id", role: "artifact_source",
        }],
      },
    },
  };
  const files = [{
    mention: "that CSV", role: "artifact_source", type: "files.file", source: "native:files",
    objects: [{ id: 293, ref: "agent-slayer://files/293", display: "x5999.csv" }],
    sourceEventSeqs: [30_801],
  }];
  assert.equal(objectInputBindingProblem({
    toolDefinition: uploadTool, argumentsObject: { file_id: 293 }, selectedGroups: files,
  }), null);
  assert.match(objectInputBindingProblem({
    toolDefinition: uploadTool, argumentsObject: { file_id: 1 }, selectedGroups: files,
  }), /must use an exact verified id.*293/);
});

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  capabilityForTool,
  requestCapabilityCatalog,
  RequestCompiler,
  selectRequestCapabilities,
} from "../src/request-compiler.mjs";
import { registerCalendarTools } from "../src/tools/calendar-tools.mjs";
import { registerAgentSelfTools } from "../src/tools/agent-self-tools.mjs";
import { registerContactTools } from "../src/tools/contact-tools.mjs";
import { registerDatabaseTools } from "../src/tools/database-tools.mjs";
import { registerJmapEmailTools } from "../src/tools/jmap-email-tools.mjs";
import { registerEmailReceiptTools } from "../src/tools/email-receipts.mjs";
import { registerFileTools } from "../src/tools/file-tools.mjs";
import { registerJournalTools } from "../src/tools/journal-tools.mjs";
import { registerProfileFactTools } from "../src/tools/profile-fact-tools.mjs";
import { registerSearchTools } from "../src/tools/search-tools.mjs";
import { ToolRegistry } from "../src/tools/registry.mjs";
import { registerTodoTools } from "../src/tools/todo-tools.mjs";
import { registerWebPageTools } from "../src/tools/web-page-tools.mjs";
import { registerVideoScriptTools } from "../src/tools/video-script-tools.mjs";
import { loadHatCatalog } from "../src/hat-catalog.mjs";
import { assertNativeCapabilityRegistrations } from "../src/native-capabilities.mjs";
import { assertNativeToolDescriptions } from "../src/native-tool-descriptions.mjs";
import { toolDescriptionMetadataKey } from "../src/tool-description.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hatCatalog = await loadHatCatalog(path.join(repositoryRoot, "config", "hats.json"));

function tool(name, source = "local") {
  return {
    name,
    description: name,
    inputSchema: { type: "object", properties: {} },
    strict: true,
    source,
  };
}

const tools = [
  tool("calendar_event_list"),
  tool("calendar_routine_add"),
  tool("contact_file_import"),
  tool("contact_search"),
  tool("contact_lookup_batch"),
  tool("todo_list"),
  tool("journal_add"),
  tool("profile_fact_list"),
  tool("profile_fact_set"),
  tool("database_read"),
  tool("database_aggregate"),
  tool("database_write"),
  tool("history_range"),
  tool("email_search"),
  tool("email_send"),
  tool("web_page_read"),
  tool("web_search"),
  tool("global_search"),
  tool("remote_tlom_query_data", "mcp:tlom"),
  tool("remote_weather_forecast", "mcp:weather"),
];

function names(selection) {
  return selection.tools.map(({ name }) => name);
}

test("known tool families have stable hard-coded capability ownership", () => {
  assert.equal(capabilityForTool(tool("calendar_event_list")), "calendar");
  assert.equal(capabilityForTool(tool("contact_merge")), "contacts");
  assert.equal(capabilityForTool(tool("object_connection_set")), "relationships");
  assert.equal(capabilityForTool(tool("todo_add")), "todos");
  assert.equal(capabilityForTool(tool("tracker_update")), "journal");
  assert.equal(capabilityForTool(tool("journal_update")), "journal");
  assert.equal(capabilityForTool(tool("database_read")), "database");
  assert.equal(capabilityForTool(tool("database_aggregate")), "database");
  assert.equal(capabilityForTool(tool("database_write")), "database-write");
  assert.equal(capabilityForTool(tool("email_send")), "email");
  assert.equal(capabilityForTool(tool("remote_tlom_query_data", "mcp:tlom")), "integration:tlom");
  assert.equal(capabilityForTool(tool("video_script_create")), "video");
  assert.equal(capabilityForTool(tool("video_production_create")), "video");
  assert.equal(capabilityForTool(tool("video_content_list")), "video");
  assert.equal(capabilityForTool(tool("video_content_add")), "video");
  assert.equal(capabilityForTool(tool("video_content_group_create")), "video");
  assert.equal(capabilityForTool(tool("video_content_create")), "video");
  assert.equal(capabilityForTool(tool("video_content_update")), "video");
  assert.equal(capabilityForTool(tool("global_search")), "search");
  assert.equal(capabilityForTool(tool("web_search")), "web");
  assert.equal(capabilityForTool(tool("file_read")), "files");
});

test("application startup can enforce Tool Description metadata for every native tool", () => {
  const registry = new ToolRegistry();
  registerWebPageTools(registry, {});
  assert.doesNotThrow(() => assertNativeToolDescriptions(registry.toolDefinitions()));
  registry.register({
    name: "unclassified_native_tool",
    description: "Test-only missing metadata.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    async execute() { return {}; },
  });
  assert.throws(
    () => assertNativeToolDescriptions(registry.toolDefinitions()),
    /unclassified_native_tool/,
  );
});

test("a referenced generated video can select the focused content-sequence operation", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("video_content_add")],
    text: [
      "In reference to:",
      "Generated video ‘A useful generated video’: video_script_id 42, output_file_id 77.",
      "Add this video to my content sequence.",
    ].join("\n"),
  });
  assert.equal(selection.capabilities.includes("video"), true);
  assert.equal(names(selection).includes("video_content_add"), true);
  assert.equal(selection.fallbackAll, false);
});

test("a content-library summary request selects the sequence read tool", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("video_content_list")],
    text: "Summarize the first 20 in sequence from the Chapeaux Fous promo library content group.",
  });
  assert.equal(selection.capabilities.includes("video"), true);
  assert.equal(names(selection).includes("video_content_list"), true);
  assert.equal(selection.fallbackAll, false);
});

test("linking a to-do to library content selects both owning capability families", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("todo_content_link_set"), tool("video_content_list")],
    text: "Link my launch checklist task to the tutorial in my content library.",
  });
  assert.equal(selection.capabilities.includes("todos"), true);
  assert.equal(selection.capabilities.includes("video"), true);
  assert.equal(names(selection).includes("todo_content_link_set"), true);
  assert.equal(names(selection).includes("video_content_list"), true);
});

test("a selected content item can be connected to a numbered Watch Job without schema discovery", () => {
  const selection = selectRequestCapabilities({
    tools: [
      ...tools,
      tool("object_connection_set"),
      tool("todo_content_link_set"),
      tool("video_content_list"),
    ],
    text: "This should be connected to Watch Job 6.",
  });
  assert.equal(selection.capabilities.includes("relationships"), true);
  assert.equal(selection.capabilities.includes("todos"), true);
  assert.equal(names(selection).includes("object_connection_set"), true);
  assert.equal(names(selection).includes("todo_list"), true);
  // The selected content binding adds video during deterministic execution
  // hydration; raw request routing need only resolve the named Watch Job side.
  assert.equal(names(selection).includes("video_content_list"), false);
  assert.equal(names(selection).includes("database_read"), true);
});

test("an external video-series library request selects the video and web families", () => {
  const selection = selectRequestCapabilities({
    tools: [
      ...tools,
      tool("video_content_group_create"),
      tool("video_content_create"),
    ],
    text: "Read every post at https://example.com/video-series/ and make a sequenced content library.",
  });
  assert.equal(selection.capabilities.includes("web"), true);
  assert.equal(selection.capabilities.includes("video"), true);
  assert.equal(names(selection).includes("video_content_group_create"), true);
  assert.equal(names(selection).includes("video_content_create"), true);
  assert.equal(selection.fallbackAll, false);
});

test("a content-library correction selects the video read and update tools", () => {
  const selection = selectRequestCapabilities({
    tools: [
      ...tools,
      tool("video_content_list"),
      tool("video_content_update"),
    ],
    text: "Correct the titles and sequence numbers of the existing content library items.",
  });
  assert.equal(selection.capabilities.includes("video"), true);
  assert.equal(names(selection).includes("video_content_list"), true);
  assert.equal(names(selection).includes("video_content_update"), true);
  assert.equal(selection.fallbackAll, false);
});

test("the orienter receives one organized catalog of every connected capability family", () => {
  const catalog = requestCapabilityCatalog([...tools, tool("brand_new_local_operation")]);
  assert.equal(catalog.some(({ capability }) => capability === "orchestration"), false);
  assert.equal(catalog.some(({ capability }) => capability === "unclassified"), true);
  assert.equal(catalog.some(({ capability }) => capability === "integration:tlom"), true);
  assert.deepEqual(
    catalog.find(({ capability }) => capability === "email").tools.map(({ name }) => name),
    ["email_search", "email_send"],
  );
  assert.equal(
    catalog.find(({ capability }) => capability === "email").tools[0].inputSchema,
    undefined,
  );
  assert.equal(catalog.find(({ capability }) => capability === "email").toolCount, undefined);
  assert.equal(catalog.find(({ capability }) => capability === "email").tools[0].annotations, undefined);
});

test("the orientation catalog retains declared capability vocabulary", () => {
  const widgets = {
    id: "widgets",
    title: "Widgets",
    summary: "Manage widgets.",
    aliases: ["special widget"],
    resources: [],
  };
  const catalog = requestCapabilityCatalog([{
    ...tool("widget_add"),
    capabilityId: "widgets",
    capability: widgets,
  }]);
  assert.equal(catalog[0].capability, "widgets");
  assert.deepEqual(catalog[0].aliases, ["special widget"]);
});

test("an exact selected tool set starts narrow and advertises in-capability expansion", async () => {
  const compiler = new RequestCompiler();
  const accountingTools = [
    tool("remote_accounting_preview_delete_transactions", "mcp:accounting"),
    tool("remote_accounting_get_transaction_delete_plan", "mcp:accounting"),
    tool("remote_accounting_commit_delete_transactions", "mcp:accounting"),
  ];
  const compiled = await compiler.compile({
    tools: accountingTools,
    text: "Delete the reviewed transactions.",
    recentConversation: [],
    previousCapabilities: [],
    capabilityOverride: ["integration:accounting"],
    selectedToolNames: ["remote_accounting_preview_delete_transactions"],
    allowCapabilityExpansion: false,
    allowToolExpansion: true,
  });

  assert.deepEqual(names(compiled), [
    "remote_accounting_preview_delete_transactions",
    "request_tools",
  ]);
  assert.deepEqual(
    compiled.deferredTools.map(({ name }) => name),
    [
      "remote_accounting_get_transaction_delete_plan",
      "remote_accounting_commit_delete_transactions",
    ],
  );
  assert.deepEqual(
    compiled.tools.find(({ name }) => name === "request_tools")
      .inputSchema.properties.tools.items.enum,
    [
      "remote_accounting_commit_delete_transactions",
      "remote_accounting_get_transaction_delete_plan",
    ],
  );
  assert.match(compiled.instructions, /exact schemas were intentionally deferred/);
});

test("durable file retrieval remains callable on a terse later request", async () => {
  const compiler = new RequestCompiler({
  });
  const compiled = await compiler.compile({
    tools: [
      tool("profile_fact_list"), tool("profile_fact_set"), tool("database_read"),
      tool("file_get"), tool("file_read"), tool("file_search"), tool("file_update"),
    ],
    text: "Use file 200 and continue.",
    recentConversation: [], previousCapabilities: [],
  });
  assert.deepEqual(names(compiled), [
    "profile_fact_list", "profile_fact_set", "database_read",
    "file_get", "file_read", "file_search", "file_update",
  ]);
  assert.match(compiled.instructions, /stable numeric file ID/);
  assert.match(compiled.instructions, /call `file_get` once with\s+the complete bounded `file_ids` array/);
});

test("file search and partition schemas are callable when the files capability is selected", async () => {
  const registry = new ToolRegistry();
  registerFileTools(registry, {
    ledger: {}, searchCoordinator: {}, mediaRoot: "/tmp", maximumTextBytes: 1024,
  });
  const compiler = new RequestCompiler({
  });
  const compiled = await compiler.compile({
    tools: registry.toolDefinitions(),
    text: "Search the CSV contents and split the transformed JSON Lines into provider batches.",
    recentConversation: [], previousCapabilities: [], capabilityOverride: ["files"],
  });
  const search = compiled.tools.find(({ name }) => name === "file_text_search");
  const partition = compiled.tools.find(({ name }) => name === "file_jsonl_partition");
  assert.equal(search.inputSchema.properties.match_mode.enum.includes("regex"), true);
  assert.equal(partition.inputSchema.properties.records_per_file.maximum, 100000);
  assert.match(compiled.instructions, /`file_jsonl_partition`/);
});

test("selecting a JSON Lines artifact consumer includes the materializer, partition tool, and upload wrapper", async () => {
  const consumer = {
    ...tool("remote_accounting_import_statement_artifact", "mcp:accounting"),
    upstreamName: "import_statement_artifact",
    capabilityId: "integration:accounting",
    metadata: {
      "agent-slayer/artifactUpload": {
        contractVersion: 1,
        transportId: "statement_import_job",
        endpointPath: "/mcp/artifacts",
        acceptedMediaTypes: ["application/x-ndjson"],
        maximumChunkBytes: 1024,
      },
    },
  };
  const upload = {
    ...tool("remote_accounting_upload_statement_import_job_file", "mcp:accounting"),
    upstreamName: null,
    inputSchema: { type: "object", properties: { temporary_part: { type: "string" } } },
    capabilityId: "integration:accounting",
    metadata: {
      "agent-slayer/artifactUpload": {
        contractVersion: 1,
        transportId: "statement_import_job",
        endpointPath: "/mcp/artifacts",
        acceptedMediaTypes: ["application/x-ndjson"],
        maximumChunkBytes: 1024,
        consumerTool: "import_statement_artifact",
      },
    },
  };
  const materializer = { ...tool("file_jsonl_create"), capabilityId: "files" };
  const partition = { ...tool("file_jsonl_partition"), capabilityId: "files" };
  const compiler = new RequestCompiler();
  const compiled = await compiler.compile({
    tools: [consumer, upload, materializer, partition],
    text: "Import the statement artifact.",
    capabilityOverride: ["integration:accounting"],
    selectedToolNames: [consumer.name],
    allowToolExpansion: true,
  });

  assert.deepEqual(names(compiled), [consumer.name, upload.name, materializer.name, partition.name]);

  const wrapperSelected = await compiler.compile({
    tools: [consumer, upload, materializer, partition],
    text: "Upload the statement artifact.",
    capabilityOverride: ["integration:accounting"],
    selectedToolNames: [upload.name],
    allowToolExpansion: true,
  });
  assert.deepEqual(names(wrapperSelected), [consumer.name, upload.name, materializer.name, partition.name]);
});

test("an explicit interaction-video request selects the script creator", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("video_script_create")],
    text: "Create a portable video script from these interactions.",
  });
  assert.equal(names(selection).includes("video_script_create"), true);
  assert.equal(selection.capabilities.includes("video"), true);
  assert.equal(selection.fallbackAll, false);
});

test("an explicit one-button production request selects the combined production tool", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("video_script_create"), tool("video_production_create")],
    text: "Create the script and produce its video from these interactions.",
  });
  assert.equal(names(selection).includes("video_production_create"), true);
  assert.equal(selection.capabilities.includes("video"), true);
});

test("an application capability override ignores unrelated prior-conversation routing", async () => {
  const compiler = new RequestCompiler({
  });
  const compiled = await compiler.compile({
    tools: [...tools, tool("video_script_create")],
    text: "Create the AI-video script from these selected interactions.",
    recentConversation: [{ role: "user", content: "Add this to my calendar." }],
    previousCapabilities: ["calendar", "profile"],
    capabilityOverride: ["video"],
  });
  assert.deepEqual(names(compiled), ["video_script_create"]);
  assert.deepEqual(compiled.capabilities, ["video"]);
  assert.deepEqual(compiled.reasons, ["video:application-override"]);
  assert.match(compiled.instructions, /## video/);
  assert.doesNotMatch(compiled.instructions, /## calendar/);
});

test("a structured capability override keeps unselected families available only through expansion", async () => {
  const compiler = new RequestCompiler();
  const compiled = await compiler.compile({
    tools: [tool("todo_add"), tool("file_read"), tool("remote_tlom_query_data", "mcp:tlom")],
    text: "Clock out.",
    recentConversation: [],
    previousCapabilities: [],
    capabilityOverride: ["integration:tlom"],
    allowCapabilityExpansion: true,
  });

  assert.deepEqual(names(compiled), ["remote_tlom_query_data", "request_capabilities"]);
  assert.deepEqual(compiled.capabilities, ["integration:tlom"]);
  assert.deepEqual(compiled.deferredCapabilities, ["files", "todos"]);
  assert.deepEqual(
    compiled.tools.find(({ name }) => name === "request_capabilities")
      .inputSchema.properties.capabilities.items.enum,
    ["files", "todos"],
  );
});

test("every currently registered local tool belongs to an explicit capability", () => {
  const registry = new ToolRegistry();
  registerWebPageTools(registry, {});
  registerCalendarTools(registry, {}, {}, {}, null);
  registerContactTools(registry, {}, {}, {}, null);
  registerTodoTools(registry, {}, {}, null);
  registerJournalTools(registry, {}, {}, null);
  registerProfileFactTools(registry, {}, null);
  registerDatabaseTools(registry, {}, {}, null);
  registerFileTools(registry, {
    ledger: {}, searchCoordinator: {}, mediaRoot: "/tmp", maximumTextBytes: 1,
  });
  registerJmapEmailTools(registry, { health() { return { ready: true }; } });
  registerEmailReceiptTools(registry, {});
  registerSearchTools(registry, {
    listProviders() { return [{ id: "history" }]; },
    search() { return {}; },
  });
  registerVideoScriptTools(registry, {}, { videoContent: {} });
  registerAgentSelfTools(registry, { hatCatalog });
  assertNativeToolDescriptions(registry.toolDefinitions());
  assertNativeCapabilityRegistrations(registry.toolDefinitions());
  assert.deepEqual(
    registry.toolDefinitions().filter((definition) => capabilityForTool(definition) === "unclassified"),
    [],
  );
  for (const definition of registry.toolDefinitions()) {
    assert.equal(typeof definition.title, "string", definition.name);
    assert.equal(
      definition.metadata?.[toolDescriptionMetadataKey]?.protocol,
      "agent-slayer.tool-description",
      definition.name,
    );
  }
});

test("a broad cross-domain discovery request selects global search", () => {
  const selection = selectRequestCapabilities({
    tools,
    text: "Find everything across all my data related to Alice.",
  });
  assert.equal(selection.capabilities.includes("search"), true);
  assert.equal(names(selection).includes("global_search"), true);
  assert.equal(selection.fallbackAll, false);
});

test("an email request receives email and durable-profile tools, not unrelated domains", () => {
  const selection = selectRequestCapabilities({ tools, text: "Show me unread email in my inbox." });
  assert.deepEqual(names(selection), ["contact_lookup_batch", "profile_fact_list", "profile_fact_set", "database_read", "database_aggregate", "email_search", "email_send"]);
  assert.deepEqual(selection.dependentTools, ["contact_lookup_batch"]);
  assert.deepEqual(selection.capabilities, ["database", "email", "profile"]);
  assert.equal(selection.fallbackAll, false);
});

test("a pasted visible or raw email header selects the structured email capability", () => {
  const selection = selectRequestCapabilities({
    tools,
    text: [
      "Delete this:",
      "From: billing@example.test",
      "Subject: October invoice",
      "Date: Sat, 31 Oct 2026 15:14:00 -0400",
      "Message-ID: <invoice-123@example.test>",
    ].join("\n"),
  });
  assert.equal(selection.capabilities.includes("email"), true);
  assert.equal(names(selection).includes("email_search"), true);
});

test("a plural contacts request selects focused contact tools without falling back", () => {
  const selection = selectRequestCapabilities({
    tools,
    text: "Can you find cabinet or design people in my contacts?",
  });
  assert.deepEqual(names(selection), [
    "contact_file_import", "contact_search", "contact_lookup_batch",
    "profile_fact_list", "profile_fact_set", "database_read", "database_aggregate",
  ]);
  assert.deepEqual(selection.capabilities, ["contacts", "database", "profile"]);
  assert.equal(selection.fallbackAll, false);
});

test("changing another person's address selects the supported contact update tool", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("contact_address_update")],
    text: "Update Tim's address to 22 New Street.",
  });
  assert.equal(selection.capabilities.includes("contacts"), true);
  assert.equal(names(selection).includes("contact_address_update"), true);
  assert.equal(selection.fallbackAll, false);

  const additionalAddress = selectRequestCapabilities({
    tools: [...tools, tool("contact_address_update")],
    text: "Add Tim's work address without removing his home address.",
  });
  assert.equal(names(additionalAddress).includes("contact_address_update"), true);

  const selfUpdate = selectRequestCapabilities({
    tools: [...tools, tool("contact_address_update")],
    text: "Update my home address.",
  });
  assert.equal(selfUpdate.capabilities.includes("profile"), true);
  assert.equal(selfUpdate.capabilities.includes("contacts"), false);
});

test("changing another person's birthday selects the standard contact update tool", () => {
  const selection = selectRequestCapabilities({
    tools: [...tools, tool("contact_update")],
    text: "Set Jermaine Fox's birthday to 25 May 1979.",
  });
  assert.equal(selection.capabilities.includes("contacts"), true);
  assert.equal(names(selection).includes("contact_update"), true);
  assert.equal(selection.fallbackAll, false);
});

test("common plural request words select their focused tool families", () => {
  const examples = [
    ["Read these webpages.", "web", "web_page_read"],
    ["Search the web for this album.", "web", "web_search"],
    ["Show my appointments.", "calendar", "calendar_event_list"],
    ["List my tasks.", "todos", "todo_list"],
    ["Show my trackers.", "journal", "journal_add"],
    ["Inspect the database tables.", "database", "database_read"],
    ["Search previous conversations.", "history", "history_range"],
    ["Find my AbeBooks emails.", "email", "email_search"],
  ];

  for (const [text, capability, toolName] of examples) {
    const selection = selectRequestCapabilities({ tools, text });
    assert.equal(selection.capabilities.includes(capability), true, text);
    assert.equal(names(selection).includes(toolName), true, text);
    assert.equal(selection.fallbackAll, false, text);
  }
});

test("a named calendar work window selects Calendar even when the work mentions a property", () => {
  const selection = selectRequestCapabilities({
    tools,
    text: "Fill today's regular work window with loose toilet at Lesko's place.",
  });
  assert.equal(selection.capabilities.includes("calendar"), true);
  assert.equal(names(selection).includes("calendar_event_list"), true);
});

test("routine and habit requests select the dedicated calendar-routine tool", () => {
  const registry = new ToolRegistry();
  registerCalendarTools(registry, {}, {}, null);
  for (const text of ["Add a Friday planning routine.", "Create a weekly exercise habit."]) {
    const selection = selectRequestCapabilities({ tools: registry.toolDefinitions(), text });
    assert.equal(selection.capabilities.includes("calendar"), true, text);
    assert.equal(names(selection).includes("calendar_routine_add"), true, text);
    assert.equal(selection.fallbackAll, false, text);
  }
  const routineCatalog = requestCapabilityCatalog(registry.toolDefinitions())
    .find(({ capability }) => capability === "calendar")
    .tools.find(({ name }) => name === "calendar_routine_add");
  assert.match(routineCatalog.summary, /generates concrete calendar events and never creates to-dos/);
  assert.match(routineCatalog.summary, /Actions: CREATE\. Effects: MUTATING\.$/);
  assert.equal(routineCatalog.summary.length <= 400, true);
});

test("a request to correct records in the journal selects the personal-journal capability directly", () => {
  const registry = new ToolRegistry();
  registerJournalTools(registry, {}, {}, null);
  const selection = selectRequestCapabilities({
    tools: registry.toolDefinitions(),
    text: "Some records in the journal have no unit; update those so they all say out of 10.",
  });
  assert.equal(selection.capabilities.includes("journal"), true);
  assert.equal(names(selection).includes("journal_list"), true);
  assert.equal(names(selection).includes("journal_update"), true);
  assert.equal(selection.fallbackAll, false);
});

test("native database reads are always callable while database writes require explicit mutation intent", () => {
  const ordinary = selectRequestCapabilities({ tools, text: "What's going on?" });
  assert.equal(names(ordinary).includes("database_read"), true);
  assert.equal(names(ordinary).includes("database_aggregate"), true);
  assert.equal(names(ordinary).includes("database_write"), false);

  const audit = selectRequestCapabilities({ tools, text: "Read your DB audit trail and tool receipts." });
  assert.equal(audit.capabilities.includes("database"), true);
  assert.equal(names(audit).includes("database_read"), true);
  assert.equal(names(audit).includes("database_write"), false);

  const mutation = selectRequestCapabilities({ tools, text: "Update the database rows for those content items." });
  assert.equal(mutation.capabilities.includes("database-write"), true);
  assert.equal(names(mutation).includes("database_write"), true);

  const registry = new ToolRegistry();
  registerDatabaseTools(registry, {}, {}, null);
  assert.equal(registry.toolDefinitions().some(({ name }) => name === "database_write"), false);
  assert.equal(
    requestCapabilityCatalog(registry.toolDefinitions())
      .some(({ capability }) => capability === "database-write"),
    false,
  );
});

test("an explicit plural email request does not inherit an unrelated prior topic from incidental pronouns", () => {
  const selection = selectRequestCapabilities({
    tools,
    text: "can you check for abebooks emails and tell me what days my books are supposed to arrive? there is one order with two books on it coming from two different places",
    recentConversation: [
      { role: "user", content: "Journal my weight for today." },
      { role: "assistant", content: "I recorded today's weight." },
    ],
    previousCapabilities: ["journal", "profile"],
  });

  assert.deepEqual(selection.capabilities, ["database", "email", "profile"]);
  assert.equal(names(selection).includes("email_search"), true);
  assert.equal(names(selection).includes("journal_add"), false);
  assert.equal(selection.followsPriorTurn, false);
  assert.equal(selection.fallbackAll, false);
});

test("an explicit URL receives the public-web family without unrelated application tools", () => {
  const selection = selectRequestCapabilities({ tools, text: "Read https://example.com/report for me." });
  assert.deepEqual(names(selection), ["profile_fact_list", "profile_fact_set", "database_read", "database_aggregate", "web_page_read"]);
  assert.deepEqual(selection.capabilities, ["database", "profile", "web"]);
  assert.match(
    requestCapabilityCatalog(selection.tools).find(({ capability }) => capability === "web").summary,
    /web search is not authorized for this request/u,
  );
});

test("web search requires an explicit opt-in in the current request", () => {
  const implicit = selectRequestCapabilities({
    tools,
    text: "Fill the missing composition dates in these music files.",
    recentConversation: [{ role: "assistant", content: "I searched the web for the prior album." }],
    previousCapabilities: ["web"],
  });
  assert.equal(names(implicit).includes("web_search"), false);

  const explicit = selectRequestCapabilities({
    tools,
    text: "Use web search to fill the missing composition dates in these music files.",
  });
  assert.equal(names(explicit).includes("web_search"), true);

  const conciseExplicit = selectRequestCapabilities({
    tools,
    text: "Import these music files and use web as necessary for composition dates.",
  });
  assert.equal(names(conciseExplicit).includes("web_search"), true);

  const specificPageOnly = selectRequestCapabilities({
    tools,
    text: "Use the web page I supplied to fill the missing composition dates.",
  });
  assert.equal(names(specificPageOnly).includes("web_search"), false);
});

test("attachment structure routes known imports and conservatively falls back when unknown", () => {
  const contacts = selectRequestCapabilities({
    tools,
    text: "Import this file.",
    attachment: { filename: "people.csv", mimeType: "text/csv", text: "display_name,email\nAlice,a@example.test" },
  });
  assert.deepEqual(names(contacts), [
    "contact_file_import", "contact_search", "contact_lookup_batch",
    "profile_fact_list", "profile_fact_set", "database_read", "database_aggregate",
  ]);

  const unknown = selectRequestCapabilities({
    tools,
    text: "Import this file.",
    attachment: { filename: "data.csv", mimeType: "text/csv", text: "alpha,beta\n1,2" },
  });
  assert.equal(unknown.fallbackAll, false);
  assert.deepEqual(names(unknown), ["profile_fact_list", "profile_fact_set", "database_read", "database_aggregate"]);
  assert.ok(unknown.reasons.includes("catalog:uncertain-attachment"));
});

test("short approvals retain prior capabilities and can add an explicit new domain", () => {
  const prior = [
    { role: "user", content: "Import these content items into the database." },
    { role: "assistant", content: "I can create the content group and import all rows. Shall I proceed?" },
  ];
  const approved = selectRequestCapabilities({
    tools,
    text: "Okay, go ahead.",
    recentConversation: prior,
    previousCapabilities: ["database", "database-write", "profile"],
  });
  assert.deepEqual(names(approved), ["profile_fact_list", "profile_fact_set", "database_read", "database_aggregate", "database_write"]);
  assert.equal(approved.followsPriorTurn, true);

  const emailed = selectRequestCapabilities({
    tools,
    text: "Okay, go ahead and email it.",
    recentConversation: prior,
    previousCapabilities: ["database", "database-write", "profile"],
  });
  assert.deepEqual(emailed.capabilities, ["database", "database-write", "email", "profile"]);

  const explanation = selectRequestCapabilities({
    tools,
    text: "Explain why that happened.",
    recentConversation: prior,
    previousCapabilities: ["database", "database-write", "profile"],
  });
  assert.deepEqual(explanation.capabilities, ["database", "database-write", "profile"]);
  assert.equal(explanation.followsPriorTurn, true);

  const authorized = selectRequestCapabilities({
    tools,
    text: "You can connect Watch Jobs 11 and 12 to the contact Ann Clark.",
    recentConversation: [
      { role: "assistant", content: "Watch Jobs is the to-do group whose numbered tasks were just reviewed." },
    ],
    previousCapabilities: ["todos", "contacts", "profile"],
  });
  assert.equal(authorized.followsPriorTurn, true);
  assert.ok(authorized.capabilities.includes("todos"));
  assert.ok(authorized.capabilities.includes("contacts"));
});

test("ambiguous actionable requests keep a small core and expose the deferred catalog", async () => {
  const selection = selectRequestCapabilities({ tools, text: "Take care of it." });
  assert.equal(selection.fallbackAll, false);
  assert.deepEqual(names(selection), ["profile_fact_list", "profile_fact_set", "database_read", "database_aggregate"]);
  assert.ok(selection.reasons.includes("catalog:ambiguous-request"));

  const compiler = new RequestCompiler({
  });
  const compiled = await compiler.compile({ tools, text: "Take care of it." });
  assert.equal(names(compiled).includes("request_capabilities"), true);
  assert.ok(compiled.deferredCapabilities.includes("integration:tlom"));
});

test("a new unclassified local tool fails open until it is assigned a capability", () => {
  const extended = [...tools, tool("brand_new_local_operation")];
  const selection = selectRequestCapabilities({ tools: extended, text: "Show my calendar." });
  assert.equal(selection.fallbackAll, true);
  assert.equal(selection.tools.length, extended.length - 1);
  assert.equal(names(selection).includes("web_search"), false);
  assert.ok(selection.reasons.includes("fallback:unclassified-tools"));
});

test("provider names select only that integration", () => {
  const tlom = selectRequestCapabilities({ tools, text: "Query TLOM for my properties." });
  assert.equal(names(tlom).includes("remote_tlom_query_data"), true);
  assert.equal(names(tlom).includes("remote_weather_forecast"), false);

  const weather = selectRequestCapabilities({ tools, text: "What is tomorrow's weather forecast?" });
  assert.equal(names(weather).includes("remote_weather_forecast"), true);
  assert.equal(names(weather).includes("remote_tlom_query_data"), false);
});

test("explicit hats add their tool families without labeling ordinary tool selection as inferred hats", async () => {
  const compiler = new RequestCompiler({
    hatCatalog,
  });
  const compiled = await compiler.compile({
    tools,
    text: "Chapeaux Fous, as my contacts, find Tim and then send him an email.",
  });

  assert.deepEqual(compiled.explicitHats.map(({ id }) => id), ["contacts"]);
  assert.equal(compiled.capabilities.includes("contacts"), true);
  assert.equal(compiled.capabilities.includes("email"), true);
  assert.equal(names(compiled).includes("contact_search"), true);
  assert.equal(names(compiled).includes("email_send"), true);
  assert.match(compiled.instructions, /Only the hats listed below were explicitly invoked/);
  assert.doesNotMatch(compiled.instructions, /inferred hat/iu);
});

test("multiple explicit hats remain ordered and receive exact schemas in the first compilation", async () => {
  const compiler = new RequestCompiler({
    hatCatalog,
  });
  const compiled = await compiler.compile({
    tools,
    text: "As my contacts, find Tim, then as my email, send him the inspection notice.",
  });

  assert.deepEqual(compiled.explicitHats.map(({ id }) => id), ["contacts", "email"]);
  assert.equal(names(compiled).includes("contact_search"), true);
  assert.equal(names(compiled).includes("email_send"), true);
  assert.ok(compiled.reasons.includes("contacts:explicit-hat:contacts"));
  assert.ok(compiled.reasons.includes("email:explicit-hat:email"));
  assert.ok(compiled.instructions.indexOf("1. contacts") < compiled.instructions.indexOf("2. email"));
});

test("property-manager and weatherman hats map to their connected integration capabilities", async () => {
  const compiler = new RequestCompiler({ hatCatalog });
  const propertyManager = await compiler.compile({ tools, text: "As my property manager, add a roof inspection task." });
  const weather = await compiler.compile({ tools, text: "As my weatherman, will it freeze tonight?" });

  assert.equal(names(propertyManager).includes("remote_tlom_query_data"), true);
  assert.deepEqual(propertyManager.explicitHats.map(({ id }) => id), ["property-manager"]);
  assert.equal(names(weather).includes("remote_weather_forecast"), true);
  assert.deepEqual(weather.explicitHats.map(({ id }) => id), ["weatherman"]);
});

test("a disconnected TLOM hat stays unavailable while another integration remains callable", async () => {
  const compiler = new RequestCompiler({ hatCatalog });
  const connectedTools = tools.filter(({ source }) => source !== "mcp:tlom");
  const compiled = await compiler.compile({
    tools: connectedTools,
    text: "As my property manager, inspect the roof; as my weatherman, forecast tonight.",
  });

  assert.deepEqual(compiled.explicitHats.map(({ id, available }) => ({ id, available })), [
    { id: "property-manager", available: false },
    { id: "weatherman", available: true },
  ]);
  assert.equal(names(compiled).includes("remote_tlom_query_data"), false);
  assert.equal(names(compiled).includes("remote_weather_forecast"), true);
  assert.equal(compiled.capabilities.includes("integration:tlom"), false);
  assert.match(compiled.instructions, /Do not silently substitute a different destination/);
});

test("ordinary requests select tools without creating hats", async () => {
  const compiler = new RequestCompiler({ hatCatalog });
  const compiled = await compiler.compile({ tools, text: "Send Tim an email." });

  assert.deepEqual(compiled.explicitHats, []);
  assert.equal(compiled.capabilities.includes("email"), true);
  assert.doesNotMatch(compiled.instructions, /Hats explicitly spoken/);
});

test("an active integration scope remains additive for an ordinary project-task request", () => {
  const selection = selectRequestCapabilities({
    tools,
    text: "There are a bunch of Door Install or Repair tasks on the doors. Consolidate the identical ones.",
    recentConversation: [
      { role: "user", content: "Make the full remodel the active project." },
      { role: "assistant", content: "The full remodel is now active." },
    ],
    previousCapabilities: ["integration:tlom", "profile"],
  });

  assert.deepEqual(selection.capabilities, ["database", "integration:tlom", "profile", "todos"]);
  assert.equal(names(selection).includes("remote_tlom_query_data"), true);
  assert.equal(names(selection).includes("todo_list"), true);
  assert.ok(selection.reasons.includes("integration:tlom:active-scope"));
  assert.equal(selection.followsPriorTurn, false);
});

test("compiled requests expose an organized deferred catalog and one capability-request tool", async () => {
  const compiler = new RequestCompiler({
  });
  const compiled = await compiler.compile({ tools, text: "Show my tasks." });

  assert.equal(names(compiled).includes("todo_list"), true);
  assert.equal(names(compiled).includes("request_capabilities"), true);
  assert.ok(compiled.deferredCapabilities.includes("integration:tlom"));
  assert.equal(compiled.deferredCapabilities.includes("database-write"), false);
  assert.match(compiled.instructions, /# Additional available capabilities/);
  assert.match(compiled.instructions, /integration:tlom/);
  const requestTool = compiled.tools.find(({ name }) => name === "request_capabilities");
  assert.deepEqual(
    requestTool.inputSchema.properties.capabilities.items.enum,
    compiled.deferredCapabilities,
  );

  const greeting = await compiler.compile({ tools, text: "Hello!" });
  assert.equal(names(greeting).includes("request_capabilities"), false);
  assert.deepEqual(greeting.deferredCapabilities, []);
});

test("accepted capability overrides include declared dependent tools without late expansion", async () => {
  const compiler = new RequestCompiler();
  const compiled = await compiler.compile({
    tools: [
      {
        ...tool("email_send"),
        capabilityId: "email",
        capability: { dependentTools: ["contact_lookup_batch"] },
      },
      { ...tool("contact_lookup_batch"), capabilityId: "contacts" },
      { ...tool("database_write"), capabilityId: "database-write" },
    ],
    text: "Send the approved email.",
    capabilityOverride: ["email"],
    allowCapabilityExpansion: false,
  });

  assert.deepEqual(names(compiled), ["email_send", "contact_lookup_batch"]);
  assert.deepEqual(compiled.dependentTools, ["contact_lookup_batch"]);
  assert.deepEqual(compiled.deferredCapabilities, []);
  assert.equal(names(compiled).includes("request_capabilities"), false);
  assert.equal(names(compiled).includes("database_write"), false);
});

test("a focused payment execution includes authoritative payer and to-do reads", async () => {
  const compiler = new RequestCompiler();
  const compiled = await compiler.compile({
    tools: [
      {
        ...tool("payment_invoice_prepare"),
        capabilityId: "payments",
        capability: { dependentTools: ["contact_search", "todo_list"] },
      },
      { ...tool("contact_search"), capabilityId: "contacts" },
      { ...tool("todo_list"), capabilityId: "todos" },
      { ...tool("global_search"), capabilityId: "search" },
    ],
    text: "Make Lucas an invoice with his trench to-do.",
    capabilityOverride: ["payments", "search"],
    selectedToolNames: ["payment_invoice_prepare"],
    allowCapabilityExpansion: false,
    allowToolExpansion: true,
  });

  assert.deepEqual(names(compiled), [
    "payment_invoice_prepare", "contact_search", "todo_list", "request_tools",
  ]);
  assert.deepEqual(compiled.dependentTools, ["contact_search", "todo_list"]);
  assert.deepEqual(
    compiled.deferredTools.map(({ name }) => name),
    ["global_search"],
  );
});

test("focused executions always include relationship-set recording infrastructure", async () => {
  const compiler = new RequestCompiler();
  const compiled = await compiler.compile({
    tools: [
      { ...tool("todo_list"), capabilityId: "todos" },
      { ...tool("todo_update"), capabilityId: "todos" },
      { ...tool("reference_set_record"), capabilityId: "search" },
      { ...tool("contact_search"), capabilityId: "contacts" },
    ],
    text: "Read these tasks.",
    capabilityOverride: ["todos"],
    selectedToolNames: ["todo_list"],
    allowCapabilityExpansion: false,
    allowToolExpansion: true,
  });

  assert.deepEqual(names(compiled), ["todo_list", "reference_set_record", "request_tools"]);
  assert.deepEqual(compiled.deferredTools.map(({ name }) => name), ["todo_update"]);
  assert.equal(compiled.deferredCapabilities.includes("orchestration"), false);
  assert.match(compiled.instructions, /Reusable object sets and relationships/);
});

test("the compiler loads instructions only for selected callable capabilities", async () => {
  const compiler = new RequestCompiler({
  });
  const compiled = await compiler.compile({ tools, text: "Search my inbox for the receipt email." });
  assert.match(compiled.instructions, /## email/);
  assert.match(compiled.instructions, /## profile/);
  assert.doesNotMatch(compiled.instructions, /## calendar/);
  assert.doesNotMatch(compiled.instructions, /todo_group_list/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { attachModelInputAttachments } from "../src/model-input-attachments.mjs";
import { ToolRegistry } from "../src/tools/registry.mjs";
import {
  OpenAIResponsesClient,
  openAICompatibleSchema,
  openAITools,
} from "../src/openai-responses-client.mjs";

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, async json() { return body; } };
}

const tools = [{
  name: "todo_create",
  description: "Create one todo",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
}];

const hostedWebSearch = {
  name: "web_search",
  description: "Search the live public web.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  metadata: {
    openaiHostedTool: {
      type: "web_search",
      search_context_size: "medium",
      external_web_access: true,
    },
  },
};

test("OpenAI hosted web search uses the existing Responses request and preserves actions and citations", async () => {
  const requests = [];
  const events = [];
  const text = "Mozart's Symphony No. 33 is K. 319. Source";
  const startIndex = text.indexOf("Source");
  const action = {
    type: "search",
    queries: ["Mozart Symphony No. 33 K. 319"],
    sources: [{ type: "url", url: "https://catalog.example.test/mozart", title: "Catalog" }],
  };
  const client = new OpenAIResponsesClient({
    apiKey: "same-openai-account-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse({
        id: "resp_search",
        model: "gpt-5.6-terra",
        status: "completed",
        output: [{
          type: "web_search_call", id: "ws_1", status: "completed", action,
        }, {
          type: "message", id: "msg_search", role: "assistant",
          content: [{
            type: "output_text",
            text,
            annotations: [{
              type: "url_citation",
              start_index: startIndex,
              end_index: text.length,
              title: "Catalog",
              url: "https://catalog.example.test/mozart",
            }],
          }],
        }],
        usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
      });
    },
  });

  const result = await client.runTurn({
    model: "gpt-5.6-terra",
    input: "Research Mozart K. 319.",
    tools: [hostedWebSearch, ...tools],
    maxToolCalls: 12,
    onEvent: event => events.push(event),
    onToolCall: async () => assert.fail("hosted search must not execute as a local function"),
  });

  assert.deepEqual(requests[0].tools[0], {
    type: "web_search",
    search_context_size: "medium",
    external_web_access: true,
  });
  assert.deepEqual(requests[0].include, ["web_search_call.action.sources"]);
  assert.equal(requests[0].max_tool_calls, 12);
  assert.deepEqual(events.slice(1, 3).map(({ type }) => type), [
    "hosted_tool.call", "hosted_tool.result",
  ]);
  assert.deepEqual(events[1].arguments, { action });
  assert.deepEqual(events[2].result, { action });
  assert.equal(
    result.text,
    "Mozart's Symphony No. 33 is K. 319. [Source](<https://catalog.example.test/mozart>)",
  );
  assert.deepEqual(result.messages[0].citations, [{
    title: "Catalog",
    url: "https://catalog.example.test/mozart",
    startIndex,
    endIndex: text.length,
  }]);
  assert.deepEqual(result.events.map(({ type }) => type), [
    "hosted_tool.call", "hosted_tool.result", "response.completed",
  ]);
});

test("a return to orientation stops execution after publishing the option on a fresh model call", async () => {
  const requests = [];
  const functionCall = (name, id) => ({
    type: "function_call", call_id: id, name, arguments: "{}",
  });
  const responses = [
    { id: "read", status: "completed", output: [functionCall("read_source", "read")] },
    { id: "restart", status: "completed", output: [
      functionCall("return_to_orientation", "restart"), functionCall("read_source", "sibling"),
    ] },
  ];
  const tools = ["read_source", "return_to_orientation"].map((name) => ({
    name, description: name, inputSchema: { type: "object", properties: {} },
  }));
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  const calls = [];
  const result = await client.runTurn({
    model: "test", input: "Prepare a preview.", tools: [tools[0]],
    onToolCall: async ({ callId }) => {
      calls.push(callId);
      return { ok: true, controlTransfer: callId === "read"
        ? { type: "reorientation_available", tools }
        : { type: "return_to_orientation" } };
    },
  });
  assert.deepEqual(calls, ["read", "restart"]);
  assert.deepEqual(requests.map(({ tools }) => tools.map(({ name }) => name)), [
    ["read_source"], ["read_source", "return_to_orientation"],
  ]);
  assert.equal(result.controlTransfers[0].type, "return_to_orientation");
});

test("OpenAI Responses sends the exact request, image, and tool schemas through a complete function loop", async () => {
  const requests = [];
  const responses = [
    {
      id: "resp_1",
      model: "gpt-5.6-terra",
      service_tier: "incentivized-tier",
      status: "completed",
      output: [{
        type: "function_call", id: "fc_1", call_id: "call_1",
        name: "todo_create", arguments: "{\"text\":\"File receipt\"}",
      }],
      usage: {
        input_tokens: 1200, output_tokens: 100, total_tokens: 1300,
        input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 },
        output_tokens_details: { reasoning_tokens: 60 },
      },
    },
    {
      id: "resp_2",
      model: "gpt-5.6-terra",
      service_tier: "incentivized-tier",
      status: "completed",
      output: [{
        type: "message", id: "msg_1", role: "assistant",
        content: [{ type: "output_text", text: "I filed the receipt." }],
      }],
      usage: {
        input_tokens: 1400, output_tokens: 80, total_tokens: 1480,
        input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 400 },
        output_tokens_details: { reasoning_tokens: 30 },
      },
    },
  ];
  const client = new OpenAIResponsesClient({
    apiKey: "sk_test_secret_value_123456",
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse(responses.shift());
    },
  });
  const calls = [];
  const observedEvents = [];
  const result = await client.runTurn({
    model: "gpt-5.6-terra",
    effort: "high",
    conversationId: null,
    baseInstructions: "BASE",
    developerInstructions: "BOUNDED CONTEXT",
    input: "File this receipt and tell me the total.",
    requestAttachmentInput: {
      mediaKind: "image", filename: "receipt.jpg", mimeType: "image/jpeg",
      byteSize: 3, sha256: "receipt-sha", text: "ATTACHED IMAGE METADATA", dataBase64: "/9j/",
    },
    tools,
    maxToolCalls: 10,
    onEvent: event => observedEvents.push(event),
    onToolCall: async (call) => {
      calls.push(call);
      return { ok: true, result: { id: 44 } };
    },
  });

  assert.equal(requests.length, 2);
  assert.equal(result.usage.modelCallCount, 2);
  assert.deepEqual(observedEvents.filter(event => event.type === "request.started")
    .map(event => event.modelCallIndex), [1, 2]);
  const firstProviderRequest = observedEvents.find(event => event.type === "request.started")
    .providerRequest;
  assert.equal(firstProviderRequest.method, "POST");
  assert.equal(firstProviderRequest.endpoint, "https://api.openai.com/v1/responses");
  assert.deepEqual(firstProviderRequest.headers, {
    Authorization: "[REDACTED]",
    "Content-Type": "application/json",
  });
  assert.match(firstProviderRequest.bodySha256, /^[a-f0-9]{64}$/);
  assert.equal(firstProviderRequest.bodyBytes, Buffer.byteLength(requests[0].options.body));
  assert.match(firstProviderRequest.body.input[0].content[2].image_url, /REDACTED.*sha256=/);
  assert.doesNotMatch(JSON.stringify(firstProviderRequest), /sk_test_secret|\/9j\//);
  assert.equal(requests[0].url, "https://api.openai.com/v1/responses");
  assert.equal(requests[0].options.headers.Authorization, "Bearer sk_test_secret_value_123456");
  assert.match(requests[0].body.instructions, /BASE[\s\S]+BOUNDED CONTEXT/);
  assert.equal(requests[0].body.input[0].content[0].text, "File this receipt and tell me the total.");
  assert.equal(requests[0].body.input[0].content[2].image_url, "data:image/jpeg;base64,/9j/");
  assert.equal(requests[0].body.input[0].content[2].detail, "original");
  assert.deepEqual(requests[0].body.tools, openAITools(tools));
  assert.equal(requests[1].body.previous_response_id, "resp_1");
  assert.deepEqual(requests[1].body.tools, openAITools(tools));
  assert.deepEqual(requests[1].body.input, [{
    type: "function_call_output", call_id: "call_1",
    output: JSON.stringify({ ok: true, result: { id: 44 } }),
  }]);
  assert.equal(calls[0].tool, "todo_create");
  assert.equal(result.text, "I filed the receipt.");
  assert.equal(result.conversationId, "resp_2");
  assert.deepEqual(result.usage.tokenUsage, {
    inputTokens: 2600,
    cachedInputTokens: 1200,
    cacheWriteTokens: 500,
    outputTokens: 180,
    reasoningOutputTokens: 90,
    totalTokens: 2780,
  });
  assert.deepEqual(result.usage.usageByServiceTier, [{
    serviceTier: "incentivized-tier",
    modelCallCount: 2,
    tokenUsage: result.usage.tokenUsage,
  }]);
  assert.deepEqual(result.events.filter(event => event.type === "response.completed")
    .map(({ model, serviceTier }) => ({ model, serviceTier })), [
    { model: "gpt-5.6-terra", serviceTier: "incentivized-tier" },
    { model: "gpt-5.6-terra", serviceTier: "incentivized-tier" },
  ]);
  assert.ok(result.events.filter(event => event.type === "response.completed")
    .every(event => Number.isSafeInteger(event.elapsedMs) && event.elapsedMs >= 0));
  assert.equal(result.usage.contextInputTokens, 1400);
  assert.equal(Object.hasOwn(result.usage, "estimatedCostUsd"), false);
  assert.equal(Object.hasOwn(result.usage, "pricing"), false);
});

test("OpenAI Responses preflights a complete sibling call set before executing any member", async () => {
  const responses = [{
    id: "fanout",
    model: "gpt-5.6-terra",
    status: "completed",
    output: [1, 2].map((number) => ({
      type: "function_call",
      call_id: `call_${number}`,
      name: "todo_create",
      arguments: JSON.stringify({ text: `Task ${number}` }),
    })),
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  }, {
    id: "done",
    model: "gpt-5.6-terra",
    status: "completed",
    output: [{
      type: "message", role: "assistant",
      content: [{ type: "output_text", text: "Corrected." }],
    }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  }];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async () => jsonResponse(responses.shift()),
  });
  const observed = [];
  const result = await client.runTurn({
    model: "gpt-5.6-terra",
    input: "Create one task.",
    tools,
    onToolCallBatch: async ({ calls }) => calls.map(({ callId }) => ({
      callId,
      code: "TOO_MANY",
      message: "The accepted outcome is one task.",
    })),
    onToolCall: async (call) => {
      observed.push(call);
      return { ok: false, error: call.preflightError.message };
    },
  });
  assert.equal(result.text, "Corrected.");
  assert.equal(observed.length, 2);
  assert.ok(observed.every(({ preflightError }) => preflightError.code === "TOO_MANY"));
});

test("seven tools requested together and their follow-up response are exactly two LLM calls", async () => {
  let requests = 0;
  let toolCalls = 0;
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async () => {
      requests += 1;
      return jsonResponse({ id: `response-${requests}`, status: "completed", output: requests === 1
        ? Array.from({ length: 7 }, (_, i) => ({ type: "function_call", call_id: `tool-${i}`,
          name: "todo_create", arguments: JSON.stringify({ text: `Task ${i}` }) }))
        : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] }],
      });
    },
  });
  const result = await client.runTurn({ model: "test-model", input: "Create seven tasks", tools,
    onToolCall: async () => { toolCalls += 1; return { ok: true }; },
  });
  assert.equal(requests, 2);
  assert.equal(result.usage.modelCallCount, 2);
  assert.equal(toolCalls, 7);
});

test("OpenAI Responses accepts an empty completion after a successful tool-expansion control transfer", async () => {
  const requests = [];
  const responses = [
    {
      id: "resp_expand",
      status: "completed",
      output: [{
        type: "function_call", id: "fc_expand", call_id: "call_expand",
        name: "request_tools", arguments: '{"tools":["tool_receipt_list"]}',
      }],
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
    },
    {
      id: "resp_control_only",
      status: "completed",
      output: [{ type: "reasoning", id: "reasoning_control_only", summary: [] }],
      usage: { input_tokens: 8, output_tokens: 1, total_tokens: 9 },
    },
  ];
  const client = new OpenAIResponsesClient({
    apiKey: "sk_test_secret_value_123456",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  const result = await client.runTurn({
    model: "gpt-5.6-terra", effort: "high", conversationId: null,
    baseInstructions: "BASE", developerInstructions: "CONTEXT", input: "Continue.",
    tools: [{
      name: "request_tools",
      description: "Request exact additional tool schemas.",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: { tools: { type: "array", items: { type: "string" } } },
        required: ["tools"],
      },
    }],
    onToolCall: async () => ({
      ok: true,
      result: { requested_tools: ["tool_receipt_list"], continuation: "Continue execution." },
    }),
  });

  assert.equal(requests[0].tool_choice, "auto");
  assert.equal(requests[1].tool_choice, "none");
  assert.equal(requests[1].previous_response_id, "resp_expand");
  assert.equal(requests[1].input[0].type, "function_call_output");
  assert.equal(JSON.parse(requests[1].input[0].output).ok, true);
  assert.equal(result.text, "");
  assert.deepEqual(result.controlTransfers, [{ tool: "request_tools", callId: "call_expand" }]);
  assert.equal(result.protocol.controlTransfer, true);
  assert.equal(result.usage.tokenUsage.totalTokens, 21);
  assert.deepEqual(result.events.map(({ outputTypes }) => outputTypes), [
    ["function_call"],
    ["reasoning"],
  ]);
});

test("an object-binding refresh without inline schemas returns control immediately", async () => {
  let requests = 0;
  const toolCalls = [];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async () => {
      requests += 1;
      return jsonResponse({
        id: "resp_object_refresh", status: "completed",
        output: [
          { type: "function_call", call_id: "produce", name: "produce_file", arguments: "{}" },
          { type: "function_call", call_id: "stale", name: "upload_file", arguments: "{}" },
        ],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      });
    },
  });
  const result = await client.runTurn({
    model: "test", input: "Produce it.", tools: [{
      name: "produce_file", description: "Produce a file.",
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
    }],
    onToolCall: async (call) => {
      toolCalls.push(call.tool);
      return {
        ok: true,
        result: { outputFile: { fileId: 295 } },
        controlTransfer: { type: "object_binding_refresh" },
      };
    },
  });
  assert.equal(requests, 1);
  assert.deepEqual(toolCalls, ["produce_file"]);
  assert.equal(result.text, "");
  assert.deepEqual(result.controlTransfers, [{
    tool: "produce_file", callId: "produce", type: "object_binding_refresh",
  }]);
});

test("object-binding refresh executes every sibling call and continues with one coalesced schema set", async () => {
  const requests = [];
  const observedEvents = [];
  const responses = [
    {
      id: "batch",
      status: "completed",
      output: Array.from({ length: 5 }, (_, index) => ({
        type: "function_call",
        call_id: `add-${index + 1}`,
        name: "journal_add",
        arguments: JSON.stringify({ tracker_id: index + 1 }),
      })),
    },
    {
      id: "finish",
      status: "completed",
      output: [{
        type: "message", role: "assistant",
        content: [{ type: "output_text", text: "Logged all five observations." }],
      }],
    },
  ];
  const initialTools = [{
    name: "journal_add",
    description: "Add one journal observation.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { tracker_id: { type: "integer", enum: [1, 2, 3, 4, 5] } },
      required: ["tracker_id"],
    },
  }, {
    name: "journal_update",
    description: "Update one exact journal entry.",
    inputSchema: {
      type: "object", additionalProperties: false,
      properties: { journal_entry_id: { type: "integer" } },
      required: ["journal_entry_id"],
    },
  }];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  const calls = [];
  const result = await client.runTurn({
    model: "test", input: "Log the workout.", tools: initialTools,
    onEvent: event => observedEvents.push(event),
    onToolCall: async (call) => {
      calls.push(call);
      const entryIds = Array.from({ length: calls.length }, (_, index) => 100 + index);
      return {
        ok: true,
        result: { journal_entry_id: entryIds.at(-1) },
        controlTransfer: {
          type: "object_binding_refresh",
          tools: [initialTools[0], {
            ...initialTools[1],
            inputSchema: {
              ...initialTools[1].inputSchema,
              properties: { journal_entry_id: { type: "integer", enum: entryIds } },
            },
          }],
        },
      };
    },
  });

  assert.equal(requests.length, 2);
  assert.equal(result.usage.modelCallCount, 2);
  assert.equal(calls.length, 5);
  assert.equal(requests[1].previous_response_id, "batch");
  assert.equal(requests[1].input.length, 5);
  assert.deepEqual(requests[1].input.map(({ call_id }) => call_id), [
    "add-1", "add-2", "add-3", "add-4", "add-5",
  ]);
  assert.deepEqual(
    requests[1].tools.find(({ name }) => name === "journal_update")
      .parameters.properties.journal_entry_id.enum,
    [100, 101, 102, 103, 104],
  );
  assert.equal(requests[1].tool_choice, "auto");
  assert.equal(observedEvents.filter(({ type }) => type === "tools.refreshed").length, 1);
  assert.deepEqual(result.controlTransfers, []);
  assert.equal(result.protocol.objectBindingRefreshCount, 1);
  assert.equal(result.protocol.controlTransfer, false);
  assert.equal(result.text, "Logged all five observations.");
});

test("an identical failed-call marker forces the next model round to finish without tools", async () => {
  const requests = [];
  const responses = [
    {
      id: "duplicate", status: "completed",
      output: [
        { type: "function_call", call_id: "again", name: "write", arguments: "{}" },
        { type: "function_call", call_id: "queued", name: "write", arguments: "{\"value\":2}" },
      ],
    },
    {
      id: "finish", status: "completed",
      output: [{
        type: "message", role: "assistant",
        content: [{ type: "output_text", text: "The unchanged call remains blocked." }],
      }],
    },
  ];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  let toolCalls = 0;
  const result = await client.runTurn({
    model: "test", input: "Continue.", tools: [{
      name: "write", description: "Write.",
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
    }],
    onToolCall: async () => {
      toolCalls += 1;
      return { ok: false, error: "duplicate", stopToolLoop: true };
    },
  });
  assert.equal(toolCalls, 1);
  assert.deepEqual(requests.map(({ tool_choice }) => tool_choice), ["auto", "none"]);
  assert.equal(requests[1].input.length, 2);
  assert.equal(JSON.parse(requests[1].input[1].output).stopToolLoop, true);
  assert.equal(result.text, "The unchanged call remains blocked.");
});

test("OpenAI Responses rejects an ordinary empty completion with accumulated diagnostics", async () => {
  const client = new OpenAIResponsesClient({
    apiKey: "sk_test_secret_value_123456",
    fetchImpl: async () => jsonResponse({
      id: "resp_empty",
      status: "completed",
      output: [{ type: "reasoning", id: "reasoning_empty", summary: [] }],
      usage: { input_tokens: 14, output_tokens: 3, total_tokens: 17 },
    }),
  });

  await assert.rejects(client.runTurn({
    model: "gpt-5.6-terra", effort: "high", conversationId: null,
    baseInstructions: "BASE", developerInstructions: "CONTEXT", input: "Answer me.",
    tools: [], onToolCall: async () => null,
  }), (error) => {
    assert.match(error.message, /without a final response/);
    assert.equal(error.data.providerTurnId, "resp_empty");
    assert.equal(error.data.status, "completed");
    assert.equal(error.data.usage.tokenUsage.totalTokens, 17);
    assert.equal(error.data.usage.modelCallCount, 1);
    assert.deepEqual(error.data.protocolEvents[0].outputTypes, ["reasoning"]);
    return true;
  });
});

test("a failed API request records its call before sending and preserves the count in diagnostics", async () => {
  const events = [];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async () => {
      assert.equal(events.length, 1);
      assert.equal(events[0].type, "request.started");
      assert.equal(events[0].modelCallIndex, 1);
      assert.equal(events[0].providerRequest.method, "POST");
      assert.deepEqual(events[0].providerRequest.body, {
        model: "test-model",
        instructions: "# Base instructions\n\n# Request-specific developer context",
        input: [{ role: "user", content: [{ type: "input_text", text: "Hello" }] }],
        tools: [],
        store: true,
      });
      throw new Error("connection lost");
    },
  });
  await assert.rejects(client.runTurn({
    model: "test-model", input: "Hello", tools: [],
    onEvent: event => events.push(event),
  }), error => {
    assert.equal(error.data.usage.modelCallCount, 1);
    assert.equal(error.data.usage.tokenUsage.totalTokens, 0);
    return true;
  });
});

test("an incomplete response preserves the provider reason in events and failure diagnostics", async () => {
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async () => jsonResponse({
      id: "resp_incomplete",
      model: "gpt-5.6-terra",
      status: "incomplete",
      error: null,
      incomplete_details: { reason: "max_messages" },
      output: [],
      usage: null,
    }),
  });
  await assert.rejects(client.runTurn({
    model: "gpt-5.6-terra", input: "Hello", tools: [], onToolCall: async () => null,
  }), (error) => {
    assert.match(error.message, /incomplete \(max_messages\)/);
    assert.deepEqual(error.data.incompleteDetails, { reason: "max_messages" });
    assert.equal(error.data.providerError, null);
    assert.deepEqual(error.data.protocolEvents[0].incompleteDetails, { reason: "max_messages" });
    return true;
  });
});

test("OpenAI request descriptions expose schemas and image metadata without bytes or credentials", () => {
  const client = new OpenAIResponsesClient({ apiKey: "sk_test_secret_value_123456" });
  const description = client.describeRequest({
    model: "gpt-5.6-terra", effort: "high", conversationId: "resp_previous",
    baseInstructions: "BASE", developerInstructions: "CONTEXT", input: "Read it", tools,
    requestAttachmentInput: {
      mediaKind: "image", filename: "receipt.png", mimeType: "image/png",
      byteSize: 100, sha256: "sha", dataBase64: "sensitive-binary",
    },
    maxToolCalls: 128, runTimeoutMs: null,
  });
  assert.equal(description.toolDelivery, "sent in every Responses API call");
  assert.deepEqual(description.callableTools, openAITools(tools));
  assert.equal(description.input[1].sha256, "sha");
  assert.doesNotMatch(JSON.stringify(description), /sensitive-binary|sk_test/);
  assert.doesNotMatch(JSON.stringify(client.health()), /sk_test/);
});

test("OpenAI Responses sends a complete PDF at high detail and redacts its bytes from traces", async () => {
  const requests = [];
  const events = [];
  const dataBase64 = Buffer.from("%PDF-1.7\nstatement\n%%EOF\n").toString("base64");
  const client = new OpenAIResponsesClient({
    apiKey: "sk_test_secret_value_123456",
    pdfDetail: "high",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse({
        id: "resp_pdf",
        model: "gpt-5.6-terra",
        status: "completed",
        output: [{
          type: "message", id: "msg_pdf", role: "assistant",
          content: [{ type: "output_text", text: "I read the statement." }],
        }],
        usage: { input_tokens: 200, output_tokens: 10, total_tokens: 210 },
      });
    },
  });
  const requestAttachmentInput = {
    mediaKind: "document",
    filename: "statement.pdf",
    mimeType: "application/pdf",
    byteSize: 28,
    sha256: "statement-sha",
    text: "ATTACHED PDF METADATA",
    dataBase64,
  };
  const result = await client.runTurn({
    model: "gpt-5.6-terra",
    effort: "high",
    baseInstructions: "BASE",
    developerInstructions: "CONTEXT",
    input: "Read every statement page.",
    requestAttachmentInput,
    tools: [],
    onEvent: event => events.push(event),
    onToolCall: async () => assert.fail("PDF read should not require a local tool"),
  });

  assert.deepEqual(requests[0].input[0].content, [{
    type: "input_text", text: "Read every statement page.",
  }, {
    type: "input_text", text: "ATTACHED PDF METADATA",
  }, {
    type: "input_file",
    filename: "statement.pdf",
    file_data: `data:application/pdf;base64,${dataBase64}`,
    detail: "high",
  }]);
  const trace = events.find(event => event.type === "request.started").providerRequest;
  assert.match(trace.body.input[0].content[2].file_data, /REDACTED.*sha256=/);
  assert.doesNotMatch(JSON.stringify(trace), new RegExp(dataBase64));
  assert.deepEqual(trace.redactions, [
    "Authorization header value redacted",
    "Input PDF data URL bytes replaced by length and SHA-256",
  ]);
  assert.equal(result.protocol.pdfDetail, "high");
  assert.equal(result.text, "I read the statement.");

  const description = client.describeRequest({
    model: "gpt-5.6-terra",
    effort: "high",
    conversationId: null,
    baseInstructions: "BASE",
    developerInstructions: "CONTEXT",
    input: "Read it",
    requestAttachmentInput,
    tools: [],
    maxToolCalls: 0,
    runTimeoutMs: null,
  });
  assert.deepEqual(description.input[1], {
    type: "file",
    filename: "statement.pdf",
    mimeType: "application/pdf",
    byteSize: 28,
    sha256: "statement-sha",
    detail: "high",
  });
  assert.doesNotMatch(JSON.stringify(description), new RegExp(dataBase64));
});

test("OpenAI Responses adds a verified provider PDF after its MCP tool result", async () => {
  const requests = [];
  const events = [];
  const bytes = Buffer.from("%PDF-1.7\nprovider statement\n%%EOF\n");
  const responses = [{
    id: "resp_provider_descriptor", model: "gpt-5.6-terra", status: "completed",
    output: [{
      type: "function_call", call_id: "call_statement", name: "get_statement",
      arguments: "{}",
    }],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  }, {
    id: "resp_provider_read", model: "gpt-5.6-terra", status: "completed",
    output: [{
      type: "message", id: "msg_provider", role: "assistant",
      content: [{ type: "output_text", text: "I read every page." }],
    }],
    usage: { input_tokens: 50, output_tokens: 4, total_tokens: 54 },
  }];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  const result = await client.runTurn({
    model: "gpt-5.6-terra", baseInstructions: "BASE", developerInstructions: "CONTEXT",
    input: "Process the statement.",
    tools: [{
      name: "get_statement", description: "Get the statement job.",
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
    }],
    onEvent: event => events.push(event),
    onToolCall: async () => attachModelInputAttachments({ ok: true, result: { status: "processing" } }, [{
      mediaKind: "document", filename: "statement.pdf", mimeType: "application/pdf",
      byteSize: bytes.length, sha256: "verified-sha", dataBase64: bytes.toString("base64"),
      text: "Complete original provider PDF. Read every page.", source: "mcp:accounting",
    }]),
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[1].input[0].type, "function_call_output");
  assert.deepEqual(JSON.parse(requests[1].input[0].output), {
    ok: true, result: { status: "processing" },
  });
  assert.equal(requests[1].input[1].role, "user");
  assert.equal(requests[1].input[1].content[0].text, "Complete original provider PDF. Read every page.");
  assert.equal(requests[1].input[1].content[1].type, "input_file");
  assert.equal(requests[1].input[1].content[1].detail, "high");
  assert.equal(requests[1].input[1].content[1].file_data,
    `data:application/pdf;base64,${bytes.toString("base64")}`);
  assert.deepEqual(events.filter(({ type }) => type === "model_input.attachment"), [{
    type: "model_input.attachment",
    modelCallIndex: 2,
    delivery: "input_file",
    attachment: {
      mediaKind: "document",
      filename: "statement.pdf",
      mimeType: "application/pdf",
      byteSize: bytes.length,
      sha256: "verified-sha",
      source: "mcp:accounting",
      transportId: null,
      cache: null,
    },
  }]);
  const secondTrace = events.filter(({ type }) => type === "request.started")[1].providerRequest;
  assert.match(secondTrace.body.input[1].content[1].file_data, /REDACTED.*sha256=/);
  assert.doesNotMatch(JSON.stringify(secondTrace), new RegExp(bytes.toString("base64")));
  assert.equal(result.text, "I read every page.");
  assert.equal(result.protocol.pdfDetail, "high");
});

test("OpenAI Responses adds a verified provider image after its MCP tool result", async () => {
  const requests = [];
  const events = [];
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const responses = [{
    id: "resp_provider_image_descriptor", model: "gpt-5.6-terra", status: "completed",
    output: [{
      type: "function_call", call_id: "call_receipt", name: "get_receipt",
      arguments: "{}",
    }],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  }, {
    id: "resp_provider_image_read", model: "gpt-5.6-terra", status: "completed",
    output: [{
      type: "message", id: "msg_provider_image", role: "assistant",
      content: [{ type: "output_text", text: "I inspected the image." }],
    }],
    usage: { input_tokens: 50, output_tokens: 4, total_tokens: 54 },
  }];
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  const result = await client.runTurn({
    model: "gpt-5.6-terra", baseInstructions: "BASE", developerInstructions: "CONTEXT",
    input: "Process the receipt.",
    tools: [{
      name: "get_receipt", description: "Get the receipt image.",
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
    }],
    onEvent: event => events.push(event),
    onToolCall: async () => attachModelInputAttachments({ ok: true }, [{
      mediaKind: "image", filename: "receipt.png", mimeType: "image/png",
      byteSize: bytes.length, sha256: "verified-image-sha", dataBase64: bytes.toString("base64"),
      text: "Complete original provider image. Inspect every visible region.", source: "mcp:accounting",
    }]),
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[1].input[1].content[1].type, "input_image");
  assert.equal(requests[1].input[1].content[1].detail, "original");
  assert.equal(requests[1].input[1].content[1].image_url,
    `data:image/png;base64,${bytes.toString("base64")}`);
  assert.deepEqual(events.filter(({ type }) => type === "model_input.attachment")[0], {
    type: "model_input.attachment",
    modelCallIndex: 2,
    delivery: "input_image",
    attachment: {
      mediaKind: "image", filename: "receipt.png", mimeType: "image/png",
      byteSize: bytes.length, sha256: "verified-image-sha", source: "mcp:accounting",
      transportId: null, cache: null,
    },
  });
  assert.match(requests[1].input[1].content[1].image_url, /^data:image\/png;base64,/);
  assert.doesNotMatch(JSON.stringify(events), new RegExp(bytes.toString("base64")));
  assert.equal(result.text, "I inspected the image.");
});

test("OpenAI function schemas preserve optional fields and keep uniqueness checks local", () => {
  const localSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
      values: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        uniqueItems: true,
        items: { type: "string" },
      },
      label: { type: "string" },
    },
    required: ["values"],
  };

  const compatible = openAICompatibleSchema(localSchema);
  assert.equal(localSchema.properties.values.uniqueItems, true);
  assert.equal(Object.hasOwn(compatible.properties.values, "uniqueItems"), false);
  assert.equal(compatible.properties.values.minItems, 1);
  assert.equal(compatible.properties.values.maxItems, 4);
  const [wireTool] = openAITools([{ name: "collect", description: "Collect", inputSchema: localSchema }]);
  assert.equal(wireTool.strict, false);
  assert.deepEqual(wireTool.parameters.required, ["values"]);
  assert.deepEqual(wireTool.parameters.properties.label, { type: "string" });
  assert.equal(Object.hasOwn(wireTool.parameters.properties.values, "uniqueItems"), false);
  const description = new OpenAIResponsesClient({ apiKey: "sk_test_secret_value_123456" })
    .describeRequest({
      model: "gpt-5.6-terra", effort: "medium", conversationId: null,
      baseInstructions: "BASE", developerInstructions: "CONTEXT", input: "Collect",
      tools: [], outputSchema: localSchema, maxToolCalls: 0, runTimeoutMs: null,
    });
  assert.deepEqual(description.outputSchema, compatible);
});

test("OpenAI projects unsupported nested regex without changing schema field names or literal values", () => {
  const lookarounds = ["(?=x)x", "(?!x)y", "(?<=x)y", "(?<!x)y", "^(x)\\1$"];
  const schema = {
    type: "object",
    $defs: { nested: { type: "string", pattern: lookarounds[0] } },
    properties: {
      pattern: { type: "string", pattern: "^[(?=]$" },
      uniqueItems: { type: "boolean" },
      items: { type: "array", uniqueItems: true, items: {
        anyOf: lookarounds.map((pattern) => ({ type: "string", pattern })),
      } },
      literal: { const: { pattern: "(?=x)x", uniqueItems: true } },
      reference: { $ref: "#/$defs/nested" },
    },
    required: ["pattern", "uniqueItems"],
  };
  const compatible = openAICompatibleSchema(schema);
  assert.deepEqual(compatible.$defs.nested, { type: "string" });
  assert.deepEqual(compatible.properties.items.items.anyOf, lookarounds.map(() => ({ type: "string" })));
  assert.equal(Object.hasOwn(compatible.properties.items, "uniqueItems"), false);
  for (const property of ["pattern", "uniqueItems", "literal", "reference"]) {
    assert.deepEqual(compatible.properties[property], schema.properties[property]);
  }
  assert.deepEqual(compatible.required, schema.required);
  assert.equal(schema.properties.items.items.anyOf[0].pattern, lookarounds[0]);
});

test("an unused tool with a nested email lookahead can be sent and still enforces its owning schema", async () => {
  const pattern = "^(?!\\.)(?!.*\\.\\.)[a-z.]+@[a-z]+\\.org$";
  const registry = new ToolRegistry();
  registry.register({
    name: "example_update_profile",
    description: "Update a profile email address.",
    parameters: {
      type: "object",
      properties: { email: { anyOf: [{ type: "string", format: "email", pattern }, { type: "null" }] } },
      required: ["email"],
    },
    async execute() { return "updated"; },
  });
  const client = new OpenAIResponsesClient({
    apiKey: "sk_test_secret_value_123456",
    fetchImpl: async (_url, options) => {
      const { tools: sentTools } = JSON.parse(options.body);
      assert.deepEqual(sentTools.map(({ name }) => name), ["todo_create", "example_update_profile"]);
      assert.deepEqual(sentTools[1].parameters.properties.email.anyOf, [
        { type: "string", format: "email" }, { type: "null" },
      ]);
      return jsonResponse({
        id: "resp_compatible", status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Ready." }] }],
      });
    },
  });
  const result = await client.runTurn({
    model: "test", input: "Review my to-do.", tools: [...tools, ...registry.toolDefinitions()],
    onToolCall: async () => assert.fail("No function call was returned"),
  });
  assert.equal(result.text, "Ready.");
  await assert.rejects(registry.execute("example_update_profile", { email: "a..b@example.org" }), /Invalid.*arguments/);
  assert.equal(await registry.execute("example_update_profile", { email: "a.b@example.org" }), "updated");
});

test("OpenAI Responses sends strict JSON Schema output contracts", async () => {
  const requests = [];
  const events = [];
  const outputSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
      objective: { type: "string" },
      capabilities: {
        type: "array", uniqueItems: true, items: { type: "string" },
      },
    },
    required: ["objective", "capabilities"],
  };
  const client = new OpenAIResponsesClient({
    apiKey: "sk_test_secret_value_123456",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse({
        id: "resp_structured", status: "completed",
        output: [{
          type: "message", role: "assistant",
          content: [{
            type: "output_text",
            text: '{"objective":"Orient request","capabilities":[]}',
          }],
        }],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      });
    },
  });

  const result = await client.runTurn({
    model: "gpt-5.6-terra", effort: "medium", conversationId: null,
    baseInstructions: "ORIENT", developerInstructions: "SOURCES", input: "Continue.",
    tools: [], outputSchema, maxToolCalls: 0, onToolCall: async () => null,
    onEvent: event => events.push(event),
  });

  const providerSchema = openAICompatibleSchema(outputSchema);
  assert.deepEqual(requests[0].text, {
    format: {
      type: "json_schema", name: "agent_slayer_structured_output", strict: true,
      schema: providerSchema,
    },
  });
  assert.equal(outputSchema.properties.capabilities.uniqueItems, true);
  assert.equal(Object.hasOwn(requests[0], "tool_choice"), false);
  assert.equal(Object.hasOwn(requests[0], "parallel_tool_calls"), false);
  assert.deepEqual(events[0].providerRequest.body, requests[0]);
  assert.equal(result.text, '{"objective":"Orient request","capabilities":[]}');
  assert.equal(result.protocol.structuredOutput, true);
});

test("OpenAI API errors redact the configured key", async () => {
  const apiKey = "sk_test_secret_value_123456";
  const client = new OpenAIResponsesClient({
    apiKey,
    fetchImpl: async () => jsonResponse({
      error: { message: `Credential ${apiKey} is invalid`, type: "authentication_error", code: "bad_key" },
    }, { ok: false, status: 401 }),
  });
  await assert.rejects(
    client.runTurn({
      model: "gpt-5.6-terra", effort: "high", baseInstructions: "BASE",
      developerInstructions: "CONTEXT", input: "hello", tools: [], onToolCall: async () => null,
    }),
    (error) => !error.message.includes(apiKey) && /REDACTED/.test(error.message),
  );
});

test("a terminal error permits one verification round then requires a final response with both results", async () => {
  const requests = [];
  const responses = [
    { id: "fail", status: "completed", output: [{ type: "function_call", call_id: "write", name: "todo_create", arguments: '{"text":"test"}' }] },
    { id: "verify", status: "completed", output: [{ type: "function_call", call_id: "read", name: "todo_list", arguments: '{}' }] },
    { id: "finish", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Blocked; verification found no task." }] }] },
  ];
  const failure = { ok: false, error: "Output contract failed", toolFailure: { terminalForCurrentRequest: true } };
  const verification = { ok: true, result: { tasks: [] } };
  const client = new OpenAIResponsesClient({
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonResponse(responses.shift());
    },
  });
  const result = await client.runTurn({
    model: "test", tools: [...tools, { name: "todo_list", description: "Read tasks.", inputSchema: { type: "object", properties: {} } }],
    input: "Create task.", baseInstructions: "", developerInstructions: "", maxToolCalls: 256,
    onToolCall: async ({ tool }) => tool === "todo_create" ? failure : verification,
  });
  assert.deepEqual(requests.map(({ tool_choice }) => tool_choice), ["auto", "auto", "none"]);
  assert.equal(requests[1].input[0].output, JSON.stringify(failure));
  assert.equal(requests[2].input[0].output, JSON.stringify(verification));
  assert.equal(requests[2].previous_response_id, "verify");
  assert.equal(result.text, "Blocked; verification found no task.");
});

import assert from "node:assert/strict";
import test from "node:test";
import { registerNativeCapabilities } from "../src/native-capabilities.mjs";
import { schemaProblem, ToolRegistry } from "../src/tools/registry.mjs";
import { registerVideoScriptTools } from "../src/tools/video-script-tools.mjs";
import { VideoContent } from "../src/video-content.mjs";

const group = {
  id: 7,
  name: "What to Watch",
  sortPosition: 20,
  usesSequence: false,
  archivedAtUtc: null,
  createdAtUtc: "2026-10-05T12:00:00.000Z",
  updatedAtUtc: null,
};

test("video content service creates, reuses, and rejects archived named groups", () => {
  const created = [];
  const organizer = {
    groups: [],
    listContentGroups() { return this.groups; },
    createContentGroup({ name }) {
      created.push(name);
      return { ...group, name };
    },
    renameContentGroup(groupId, { name }, context) {
      assert.equal(groupId, group.id);
      assert.equal(context.actorName, "video_content_group_rename");
      return { group: { ...group, name, previousName: group.name } };
    },
    archiveContentGroup(groupId, context) {
      assert.equal(groupId, group.id);
      assert.equal(context.actorName, "video_content_group_archive");
      return { group: { ...group, archivedAtUtc: "2026-10-20T12:00:00.000Z" } };
    },
    setContentGroupSequenceMode(groupId, { usesSequence }, context) {
      assert.equal(groupId, group.id);
      assert.equal(context.actorName, "video_content_group_sequence_set");
      return { changed: true, assignedItemCount: 0, group: { ...group, usesSequence } };
    },
  };
  const content = new VideoContent({ videoScripts: {}, organizer });
  assert.deepEqual(content.createGroup({ name: " What to Watch " }), {
    created: true,
    unchanged: false,
    group,
  });
  assert.deepEqual(created, ["What to Watch"]);

  organizer.groups = [group];
  assert.deepEqual(content.createGroup({ name: "What to Watch" }), {
    created: false,
    unchanged: true,
    group,
  });

  organizer.groups = [{ ...group, archivedAtUtc: "2026-10-05T13:00:00.000Z" }];
  assert.throws(
    () => content.createGroup({ name: "What to Watch" }),
    /is archived/,
  );

  assert.deepEqual(content.renameGroup({ groupId: 7, name: "Time v3" }, {
    actorName: "video_content_group_rename",
  }), {
    renamed: true,
    previousName: "What to Watch",
    group: { ...group, name: "Time v3" },
  });
  assert.equal(content.archiveGroup({ groupId: 7 }, {
    actorName: "video_content_group_archive",
  }).group.archivedAtUtc, "2026-10-20T12:00:00.000Z");
  assert.equal(content.setGroupSequenceMode({ groupId: 7, usesSequence: true }, {
    actorName: "video_content_group_sequence_set",
  }).group.usesSequence, true);
});

test("content creation tools publish compact identified mutation results", async () => {
  const createdContent = {
    id: 31,
    groupId: 7,
    sequence: null,
    contentType: "other",
    medium: "text",
    tags: ["Reference"],
    videoDurationMs: null,
    videoDurationOverrideMs: null,
    title: "What to Watch Today",
    publishedAtUtc: "2020-01-01T12:00:00.000Z",
    contentHost: "none",
    contentStatus: "published",
    contentUrl: "https://example.com/what-to-watch-today/",
  };
  const updatedContent = {
    ...createdContent,
    title: "What to Watch Next",
    version: "2026-10-19T12:00:00.000Z",
  };
  const videoContent = {
    createGroup() { return { created: true, unchanged: false, group }; },
    renameGroup({ groupId, name }) {
      assert.equal(groupId, group.id);
      return { renamed: true, previousName: group.name, group: { ...group, name } };
    },
    archiveGroup({ groupId }, context) {
      assert.equal(groupId, group.id);
      assert.equal(context.actorName, "video_content_group_archive");
      return { archived: true, group: { ...group, archivedAtUtc: "2026-10-20T12:00:00.000Z" } };
    },
    setGroupSequenceMode({ groupId, usesSequence }) {
      assert.equal(groupId, group.id);
      return { changed: true, assignedItemCount: 1, group: { ...group, usesSequence } };
    },
    createItems() {
      return {
        group,
        createdCount: 1,
        items: [createdContent],
      };
    },
    updateItems({ updates }, context) {
      assert.equal(context.actorName, "video_content_update");
      assert.deepEqual(updates, [{
        content_id: 31,
        version: "2026-10-19T11:00:00.000Z",
        title: "What to Watch Next",
        addTags: ["Notes"],
      }]);
      return { updatedCount: 1, unchangedCount: 0, items: [updatedContent] };
    },
    listGroups() { return []; },
    list() { return null; },
    add() { return null; },
  };
  const registry = registerNativeCapabilities(new ToolRegistry());
  registerVideoScriptTools(registry, {}, {
    videoContent,
    videoContentReconciler: { preview() { return {}; }, apply() { return {}; } },
  });

  const created = await registry.execute("video_content_group_create", {
    name: "What to Watch",
  });
  const definitions = new Map(registry.toolDefinitions().map((definition) => [
    definition.name, definition,
  ]));
  const createDefinition = definitions.get("video_content_create");
  assert.match(createDefinition.description, /does not download, render, or publish/);
  assert.equal(createDefinition.annotations.idempotentHint, false);
  assert.ok(createDefinition.inputSchema.properties.items.items.required.includes("sequence"));
  assert.deepEqual(
    createDefinition.inputSchema.properties.items.items.properties.sequence.type,
    ["integer", "null"],
  );
  assert.deepEqual(
    definitions.get("video_content_list").inputSchema.properties.result_filter
      .properties.collection_path.enum,
    ["/items"],
  );
  const reconcilePreview = definitions.get("video_content_file_reconcile_preview");
  const reconcileApply = definitions.get("video_content_file_reconcile_apply");
  assert.deepEqual(
    reconcilePreview.inputSchema.properties.result_filter.properties.collection_path.enum,
    ["/actions", "/conflicts"],
  );
  for (const definition of [reconcilePreview, reconcileApply]) {
    assert.deepEqual(
      definition.metadata["agent-slayer/object-input-bindings"].bindings
        .map(({ path, objectType, allowUnbound }) => ({ path, objectType, allowUnbound })),
      [
        { path: "/file_id", objectType: "files.file", allowUnbound: undefined },
        { path: "/groupId", objectType: "video.content_group", allowUnbound: undefined },
      ],
    );
  }
  assert.equal(
    createDefinition.inputSchema.properties.items.items.required.includes("publishedAtUtc"),
    false,
  );
  assert.deepEqual(
    createDefinition.inputSchema.properties.items.items.properties.publishedAtUtc.type,
    ["string", "null"],
  );
  assert.equal(
    createDefinition.inputSchema.properties.items.items.required.includes("contentStatus"),
    false,
  );
  assert.deepEqual(
    createDefinition.inputSchema.properties.items.items.properties.contentStatus.enum,
    ["draft", "unlisted", "published", "unused", "obsolete"],
  );
  const itemWithoutPublicationTime = {
    sequence: 33,
    title: "Job 6 - Patek Philippe Display Case",
    description: null,
    transcript: null,
    contentHost: "youtube",
    contentType: "other",
    contentUrl: null,
  };
  assert.equal(schemaProblem({
    groupId: 7,
    items: [itemWithoutPublicationTime],
  }, createDefinition.inputSchema, "arguments"), null);
  assert.equal(schemaProblem({
    groupId: 7,
    items: [{ ...itemWithoutPublicationTime, publishedAtUtc: null }],
  }, createDefinition.inputSchema, "arguments"), null);
  assert.equal(
    schemaProblem(created, definitions.get("video_content_group_create").outputSchema, "result"),
    null,
  );
  assert.deepEqual(created.group, {
    ...group,
    content_group_id: 7,
    content_group_ref: "agent-slayer://content-groups/7",
    content_group_name: "What to Watch",
  });

  const renamed = await registry.execute("video_content_group_rename", {
    groupId: 7,
    name: "Time v3",
  });
  const renameDefinition = definitions.get("video_content_group_rename");
  assert.equal(schemaProblem(renamed, renameDefinition.outputSchema, "result"), null);
  assert.deepEqual(renameDefinition.inputSchema.required, ["groupId", "name"]);
  assert.equal(
    renameDefinition.metadata["agent-slayer/object-input-bindings"].bindings[0].objectType,
    "video.content_group",
  );
  assert.equal(renamed.previousName, "What to Watch");
  assert.equal(renamed.group.content_group_id, 7);
  assert.equal(renamed.group.content_group_name, "Time v3");

  const archived = await registry.execute("video_content_group_archive", { groupId: 7 });
  const archiveDefinition = definitions.get("video_content_group_archive");
  assert.equal(schemaProblem(archived, archiveDefinition.outputSchema, "result"), null);
  assert.deepEqual(archiveDefinition.inputSchema.required, ["groupId"]);
  assert.equal(archiveDefinition.metadata["agent-slayer/selection"].actionClasses.includes("DELETE"), true);
  assert.equal(archived.archived, true);
  assert.equal(archived.group.content_group_id, 7);

  const sequenceResult = await registry.execute("video_content_group_sequence_set", {
    groupId: 7,
    usesSequence: true,
  });
  const sequenceDefinition = definitions.get("video_content_group_sequence_set");
  assert.equal(schemaProblem(sequenceResult, sequenceDefinition.outputSchema, "result"), null);
  assert.equal(sequenceDefinition.annotations.idempotentHint, true);
  assert.equal(sequenceResult.assignedItemCount, 1);
  assert.equal(sequenceResult.group.usesSequence, true);

  const createdItems = await registry.execute("video_content_create", {
    groupId: 7,
    items: [{
      sequence: null,
      title: createdContent.title,
      description: null,
      transcript: null,
      publishedAtUtc: createdContent.publishedAtUtc,
      contentHost: createdContent.contentHost,
      contentType: createdContent.contentType,
      contentStatus: createdContent.contentStatus,
      contentUrl: createdContent.contentUrl,
    }],
  });
  assert.equal(
    schemaProblem(createdItems, createDefinition.outputSchema, "result"),
    null,
  );
  assert.equal(createdItems.createdCount, 1);
  assert.deepEqual(createdItems.items[0], {
    ...createdContent,
    content_id: 31,
    content_ref: "agent-slayer://content-items/31",
    content_title: "What to Watch Today",
  });

  const updateDefinition = definitions.get("video_content_update");
  assert.equal(updateDefinition.annotations.idempotentHint, false);
  assert.deepEqual(updateDefinition.inputSchema.required, ["updates"]);
  assert.deepEqual(
    updateDefinition.metadata["agent-slayer/object-input-bindings"].bindings,
    [
      { path: "/updates/*/content_id", objectType: "video.content_item", value: "id", role: "subject" },
      { path: "/updates/*/groupId", objectType: "video.content_group", value: "id", role: "subject" },
    ],
  );
  const updatedItems = await registry.execute("video_content_update", {
    updates: [{
      content_id: 31,
      version: "2026-10-19T11:00:00.000Z",
      title: "What to Watch Next",
      addTags: ["Notes"],
    }],
  });
  assert.equal(schemaProblem(updatedItems, updateDefinition.outputSchema, "result"), null);
  assert.equal(updatedItems.updatedCount, 1);
  assert.equal(updatedItems.items[0].content_ref, "agent-slayer://content-items/31");
  assert.equal(updatedItems.items[0].content_title, "What to Watch Next");
  assert.equal(updatedItems.items[0].version, updatedContent.version);
  assert.equal(
    schemaProblem({
      updates: [{
        content_id: 31,
        version: "2026-10-19T11:00:00.000Z",
        contentUrl: null,
      }],
    }, updateDefinition.inputSchema, "arguments"),
    "arguments.updates[0].contentUrl must be string",
  );
});

test("ordinary Library tag tools expose structured briefs and save pasted entries as one batch", async () => {
  const previousDescription = { description: "Legacy overview" };
  const entries = [
    { slug: "captions", previousDescription, description: { keywords: ["closed caption"], search_guidance: "Find a live demo." } },
    { label: "Speech", description: { hook_payoff_pairs: [{ hook: "What makes this clear?", payoff: "A concise example." }] } },
    { slug: "livestreams", label: "Full recordings", previousLabel: "Livestreams" },
  ];
  const tags = [
    { tag_id: 52, tag_ref: "agent-slayer://content-tags/52",
      slug: "captions", label: "Captions", description: { ...previousDescription, ...entries[0].description } },
    { slug: "speech", label: "Speech", description: entries[1].description },
    { slug: "livestreams", label: "Full recordings", description: null },
  ];
  const registry = registerNativeCapabilities(new ToolRegistry());
  registerVideoScriptTools(registry, {}, {
    organizer: {
      listContentTags(labels, ids) {
        if (ids) assert.deepEqual(ids, [52]);
        else assert.deepEqual(labels, ["Captions", "Speech"]);
        return [{ ...tags[0], description: previousDescription }];
      },
      saveContentTags(input) {
        assert.deepEqual(input, entries);
        return tags;
      },
    },
  });
  assert.deepEqual((await registry.execute("video_tag_find", { labels: ["Captions", "Speech"] })).tags,
    [{ ...tags[0], description: previousDescription }]);
  assert.deepEqual((await registry.execute("video_tag_find", { tag_ids: [52] })).tags,
    [{ ...tags[0], description: previousDescription }]);
  assert.deepEqual((await registry.execute("video_tag_save", { entries })).tags, tags);
});

test("transcript search can refine a prior hit using the bound Library item ID and recording time", async () => {
  const input = { query: "both layouts", content_id: 75, after_ms: 720_000 };
  const registry = registerNativeCapabilities(new ToolRegistry());
  registerVideoScriptTools(registry, {}, {
    libraryPassageSearch: { search(args) {
      assert.equal(args.query, input.query);
      assert.equal(args.content_id, input.content_id);
      assert.equal(args.after_ms, input.after_ms);
      return {
        passages: [{
          contentId: 75, contentRef: "agent-slayer://content-items/75", title: "Captions", recordingId: 12, startMs: 2_820_000,
          clipPath: "#director/75?at=2820000&out=2823000&source=12",
        }],
      };
    } },
  });
  const definition = registry.toolDefinitions().find(({ name }) => name === "video_transcript_search");
  assert.ok(definition.metadata["agent-slayer/object-input-bindings"].bindings.some(({ path, objectType }) =>
    path === "/content_id" && objectType === "video.content_item"));
  const result = await registry.execute("video_transcript_search", input);
  assert.equal(result.passages[0].content_id, 75);
  assert.equal(result.passages[0].clipPath, "#director/75?at=2820000&out=2823000&source=12");
});

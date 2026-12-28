import { createHash, randomUUID } from "node:crypto";
import { registerStoredFile } from "../file-storage.mjs";
import fsp from "node:fs/promises";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { RE2JS } from "re2js";
import { createFileArtifactSource, temporaryPartHandleSchema } from "../artifact-source.mjs";
import { inspectTextStructure } from "../file-structure-inspect.mjs";
import { musicMetadataInputSchema, serializeMusicMetadata } from "../music-metadata.mjs";
import { imagesToPdfBytes, mergePdfBytes, orderPdfSources } from "../pdf-assembly.mjs";
import { readTextAttachment } from "../request-attachments.mjs";
import { inspectDelimitedText, readDelimitedRecords, transformDelimitedText } from "../tabular-transform.mjs";
import {
  defineOutcomeEvidenceBindings,
  outcomeEvidenceBindingsMetadataKey,
} from "../outcome-evidence-bindings.mjs";

const toolDescriptions = Object.freeze({
  "file_get": { "summary": "Get authoritative metadata and stable provenance for a bounded exact set of durable uploads. Use file_read for verified contents." },
  "file_jsonl_create": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Validate a bounded set of complete JSON objects against one authoritative per-record schema and materialize them atomically as a canonical JSON Lines artifact.",
    "actionClasses": [
      "CREATE"
    ],
    "effectClassifications": [
      "MUTATING"
    ]
  },
  "file_jsonl_partition": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Partition a verified JSON Lines artifact into ordered temporary parts with exact record ranges for downstream batch limits.",
    "actionClasses": [
      "CREATE"
    ],
    "effectClassifications": [
      "MUTATING"
    ]
  },
  "file_images_to_pdf": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Create one durable multi-page PDF from an exact ordered set of JPEG or PNG files, with one image per page and source-image appendix pages.",
    "actionClasses": ["CREATE"],
    "effectClassifications": ["MUTATING"]
  },
  "file_pdf_merge": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Combine an exact ordered set of durable PDF files into one durable PDF without sending their bytes through model context.",
    "actionClasses": ["CREATE"],
    "effectClassifications": ["MUTATING"]
  },
  "file_read": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Read a verified character range from one durable text, CSV, or vCard upload by stable file ID.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_search": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Search durable uploads by title, description, original filename, and originating request text.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_structure_inspect": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Verify a complete text attachment and report bounded structure and parse issues across supported text formats.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_table_inspect": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Inspect one complete verified delimited-text upload as a table, returning counts, headers, decimal precision profiles, and bounded samples.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_table_read_rows": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Read exact parsed source records and cells from a verified delimited file to inspect irregular rows and renamed headers.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_table_transform": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Transform a complete verified table into durable JSON Lines using declared fields, RE2 regex extraction and replacement, date templates, exact decimal ratios, and row exceptions.",
    "actionClasses": [
      "CREATE"
    ],
    "effectClassifications": [
      "MUTATING"
    ]
  },
  "file_table_transform_preview": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Test one declarative mapping and RE2 regex across a complete verified table, returning exact counts and bounded samples without saving data.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_text_search": {
    "protocol": "agent-slayer.tool-description",
    "version": 1,
    "summary": "Search complete verified file contents with literal text or RE2 regex, returning exact matching-line counts and bounded, paged snippets.",
    "actionClasses": [
      "READ"
    ],
    "effectClassifications": [
      "READ-ONLY"
    ]
  },
  "file_update": { "summary": "Assign AI-generated titles and descriptions to a bounded batch of newly uploaded files or explicitly correct existing AI-authored music metadata without overwriting user-authored metadata." }
});

const fileMetadataUpdateItemProperties = {
  file_id: { type: "integer", minimum: 1 },
  title: { type: "string", minLength: 1, maxLength: 200 },
  description: { type: ["string", "null"], minLength: 1, maxLength: 60000 },
  music_metadata: musicMetadataInputSchema,
};

const fileMetadataUpdateItemSchema = {
  type: "object",
  additionalProperties: false,
  properties: fileMetadataUpdateItemProperties,
  required: ["file_id", "title"],
  oneOf: [
    { required: ["description"] },
    { required: ["music_metadata"] },
  ],
};

const scalarSchema = { type: ["string", "number", "boolean", "null"] };
const transformOperationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    op: {
      type: "string",
      enum: ["trim", "lowercase", "uppercase", "split", "join", "replace", "default", "date", "timestamp", "decimal", "decimal_ratio_units", "regex_extract", "regex_replace", "boolean"],
    },
    delimiter: { type: "string", minLength: 1, maxLength: 20 },
    index: { type: "integer", minimum: -1000, maximum: 1000 },
    values: { type: "object", additionalProperties: scalarSchema },
    value: scalarSchema,
    input_formats: {
      type: "array", minItems: 1, maxItems: 4, uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 80,
        description: "Date/time template using YYYY, MM, DD, HH, mm, ss, and optional S for fractional seconds. Other characters are literal; use [text] for a literal block containing token letters. Examples: DD/MM/YYYY or YYYY-MM-DD HH:mm:ss [UTC]." },
    },
    assume_utc: { type: "boolean", description: "Explicitly treat a timestamp with no UTC or Z marker as UTC." },
    from_scale: { type: "integer", minimum: 0, maximum: 30 },
    to_scale: { type: "integer", minimum: 0, maximum: 30 },
    side: { type: "string", enum: ["from_units", "to_units"] },
    pattern: { type: "string", minLength: 1, maxLength: 256,
      description: "RE2 regular expression. Match a literal period with \\. (a backslash followed by a period). Backreferences and lookaround are unsupported." },
    group: { type: ["integer", "string"], minimum: 0, maximum: 50, minLength: 1, maxLength: 80,
      description: "Capture group number (0 is the whole match) or named group for regex_extract." },
    replacement: { type: "string", maxLength: 1000,
      description: "Replacement for regex_replace. Supports $& for the whole match and $1, $2, etc. for capture groups." },
    replace_all: { type: "boolean", description: "Replace every match when true; otherwise only the first." },
    multiline: { type: "boolean", description: "Make ^ and $ match line boundaries within the value." },
    decimal_separator: { type: "string", enum: [".", ","] },
    grouping_separator: { type: ["string", "null"], minLength: 1, maxLength: 1 },
    currency_symbols: {
      type: "array", maxItems: 20, uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 20 },
    },
    parentheses_negative: { type: "boolean" },
    true_values: {
      type: "array", minItems: 1, maxItems: 20, uniqueItems: true,
      items: { type: "string", maxLength: 100 },
    },
    false_values: {
      type: "array", minItems: 1, maxItems: 20, uniqueItems: true,
      items: { type: "string", maxLength: 100 },
    },
    case_sensitive: { type: "boolean" },
  },
  required: ["op"],
};
const mappingFieldSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    output_field: { type: "string", minLength: 1, maxLength: 200 },
    source_column: { type: "string", minLength: 1, maxLength: 500 },
    source_columns: {
      type: "array", minItems: 1, maxItems: 20, uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 500 },
    },
    source_mode: { type: "string", enum: ["first_nonblank", "array"] },
    source_record_number: { type: "boolean", const: true },
    constant: scalarSchema,
    transforms: { type: "array", maxItems: 20, items: transformOperationSchema },
    empty_value: { type: "string", enum: ["keep", "null", "omit"] },
  },
  required: ["output_field"],
};
const rowFilterConditionSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    source_column: { type: "string", minLength: 1, maxLength: 500 },
    op: { type: "string", enum: ["equals", "not_equals", "regex", "not_regex", "blank", "not_blank"] },
    value: { type: "string", maxLength: 10_000 },
    pattern: {
      type: "string", minLength: 1, maxLength: 256,
      description: "RE2 regular expression used only by regex and not_regex.",
    },
    case_sensitive: { type: "boolean" },
  },
  required: ["source_column", "op"],
};
const rowFilterSchema = {
  anyOf: [{
    type: "object",
    additionalProperties: false,
    properties: {
      mode: { type: "string", enum: ["all", "any"] },
      conditions: { type: "array", minItems: 1, maxItems: 20, items: rowFilterConditionSchema },
    },
    required: ["mode", "conditions"],
  }, { type: "null" }],
  description: "Optional declarative source-row selection applied before field mapping. Excluded rows are counted separately and are not transformation exceptions.",
};
const tableInputProperties = {
  file_id: { type: "integer", minimum: 1 },
  delimiter: {
    type: "string", minLength: 1, maxLength: 20,
    description: "Use auto, comma, tab, semicolon, pipe, or one literal delimiter character.",
  },
  header_row: { type: "boolean", description: "Whether the first record contains column names." },
};
const headerAdjustmentsSchema = {
  type: "array",
  items: {
    type: "object", additionalProperties: false,
    properties: {
      columnNumber: { type: "integer", minimum: 1 },
      sourceHeader: { type: "string" },
      effectiveHeader: { type: "string", minLength: 1 },
      reason: { type: "string", enum: ["blank", "duplicate"] },
    },
    required: ["columnNumber", "sourceHeader", "effectiveHeader", "reason"],
  },
};
const tableTransformParameters = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...tableInputProperties,
    mapping: {
      type: "object",
      additionalProperties: false,
      properties: {
        fields: { type: "array", minItems: 1, maxItems: 500, items: mappingFieldSchema },
      },
      required: ["fields"],
    },
    row_filter: rowFilterSchema,
    target_schema: {
      anyOf: [{ type: "object" }, { type: "null" }],
      description: "Optional authoritative JSON Schema for each transformed output object.",
    },
  },
  required: ["file_id", "delimiter", "header_row", "mapping"],
};

function jsonLines(values) {
  return values.length ? `${values.map((value) => JSON.stringify(value)).join("\n")}\n` : "";
}

async function storeGeneratedJsonLines({
  ledger, mediaRoot, contents, originalFilename, title, description, maximumBytes,
}) {
  const bytes = Buffer.from(contents, "utf8");
  if (bytes.length > maximumBytes) {
    throw new Error(`Generated JSON Lines exceeds the ${maximumBytes}-byte generated-file ceiling`);
  }
  const now = new Date();
  const relativeDirectory = path.join(
    String(now.getUTCFullYear()),
    String(now.getUTCMonth() + 1).padStart(2, "0"),
  );
  const directory = path.join(mediaRoot, relativeDirectory);
  await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
  const storedName = `${randomUUID()}.jsonl`;
  const absoluteFilename = path.join(directory, storedName);
  await fsp.writeFile(absoluteFilename, bytes, { flag: "wx", mode: 0o600 });
  const storagePath = path.posix.join("media", ...relativeDirectory.split(path.sep), storedName);
  let file;
  try {
    file = await registerStoredFile(ledger, absoluteFilename, {
      storagePath,
      originalFilename,
      title,
      description,
      mediaKind: "document",
      mimeType: "application/x-ndjson",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteSize: bytes.length,
    });
  } catch (error) {
    await fsp.unlink(absoluteFilename).catch(() => {});
    throw error;
  }
  if (file.duplicate && file.storagePath !== storagePath) await fsp.unlink(absoluteFilename).catch(() => {});
  return file;
}

async function storeGeneratedPdf({
  ledger, mediaRoot, bytes, originalFilename, title, description, maximumBytes,
}) {
  if (!bytes.length) throw Object.assign(new Error("Generated PDF is empty"), { statusCode: 502 });
  if (bytes.length > maximumBytes) {
    throw Object.assign(new Error(`Generated PDF exceeds the ${maximumBytes}-byte generated-file ceiling`), { statusCode: 413 });
  }
  const now = new Date();
  const relativeDirectory = path.join(
    String(now.getUTCFullYear()),
    String(now.getUTCMonth() + 1).padStart(2, "0"),
  );
  const directory = path.join(mediaRoot, relativeDirectory);
  await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
  const storedName = `${randomUUID()}.pdf`;
  const absoluteFilename = path.join(directory, storedName);
  await fsp.writeFile(absoluteFilename, bytes, { flag: "wx", mode: 0o600 });
  const storagePath = path.posix.join("media", ...relativeDirectory.split(path.sep), storedName);
  let file;
  try {
    file = await registerStoredFile(ledger, absoluteFilename, {
      storagePath,
      originalFilename,
      title,
      description,
      mediaKind: "document",
      mimeType: "application/pdf",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteSize: bytes.length,
    });
  } catch (error) {
    await fsp.unlink(absoluteFilename).catch(() => {});
    throw error;
  }
  if (file.duplicate && file.storagePath !== storagePath) await fsp.unlink(absoluteFilename).catch(() => {});
  return {
    ...file,
    ref: `agent-slayer://files/${Number(file.fileId)}`,
    downloadUrl: `/api/files/${Number(file.fileId)}/download`,
    objectRole: "artifact_source",
  };
}

const pdfAssemblyParameters = {
  type: "object",
  additionalProperties: false,
  properties: {
    file_ids: {
      type: "array", minItems: 2, maxItems: 100, uniqueItems: true,
      items: { type: "integer", minimum: 1 },
      description: "Complete source file set. Its order is authoritative when order is provided.",
    },
    order: {
      type: "string", enum: ["provided", "filename", "created_at"],
      description: "Use provided for an explicit user or selection order; filename for natural filename order; created_at for upload chronology.",
    },
    filename: {
      type: "string", minLength: 5, maxLength: 255,
      description: "Safe output basename ending in .pdf.",
    },
    title: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 2000 },
  },
  required: ["file_ids", "order", "filename", "title"],
};

const generatedPdfOutputSchema = {
  type: "object",
  additionalProperties: false,
  properties: { file: { type: "object" } },
  required: ["file"],
};

function validatePdfOutputFilename(filename) {
  if (path.basename(filename) !== filename || filename.includes("\\")
    || /[\u0000-\u001f\u007f]/u.test(filename) || !filename.toLowerCase().endsWith(".pdf")) {
    throw Object.assign(new Error("filename must be a basename ending in .pdf"), { statusCode: 400 });
  }
}

async function verifiedAssemblySources({
  ledger, mediaRoot, fileIds, order, allowedMimeTypes, maximumBytes,
}) {
  const artifactSource = createFileArtifactSource({ ledger, mediaRoot });
  const sources = [];
  let sourceBytes = 0;
  for (const fileId of fileIds) {
    const details = requireFile(ledger, fileId);
    const source = await artifactSource.open(fileId);
    try {
      const { descriptor } = source;
      if (!allowedMimeTypes.has(descriptor.mimeType)) {
        throw Object.assign(new Error(
          `File ${fileId} (${descriptor.filename}) has unsupported media type ${descriptor.mimeType}.`,
        ), { statusCode: 409 });
      }
      sourceBytes += descriptor.byteSize;
      if (sourceBytes > maximumBytes) {
        throw Object.assign(new Error(`Source files exceed the ${maximumBytes}-byte PDF assembly ceiling`), { statusCode: 413 });
      }
      const bytes = await source.read(0, descriptor.byteSize);
      if (createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256) {
        throw new Error(`Stored artifact ${fileId} changed during PDF assembly`);
      }
      sources.push({
        fileId,
        filename: descriptor.filename,
        mimeType: descriptor.mimeType,
        byteSize: descriptor.byteSize,
        sha256: descriptor.sha256,
        createdAtUtc: details.createdAtUtc,
        bytes,
      });
    } finally {
      await source.close();
    }
  }
  return orderPdfSources(sources, order);
}

function requireFile(ledger, fileId) {
  const file = ledger.fileDetails(fileId);
  if (!file) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
  return { ...file, ref: `agent-slayer://files/${Number(file.fileId)}` };
}

function partitionJsonLines(bytes, { recordsPerFile, startPart, maxParts }) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const records = [];
  for (const [index, rawLine] of text.split("\n").entries()) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) continue;
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { throw new Error(`JSON Lines source contains invalid JSON on line ${index + 1}`); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`JSON Lines source line ${index + 1} is not an object`);
    }
    records.push(line);
  }
  if (!records.length) throw new Error("JSON Lines source contains no records");
  const totalParts = Math.ceil(records.length / recordsPerFile);
  if (startPart > totalParts) throw new Error(`start_part exceeds the ${totalParts} available parts`);
  const lastPart = Math.min(totalParts, startPart + maxParts - 1);
  const parts = [];
  for (let partNumber = startPart; partNumber <= lastPart; partNumber += 1) {
    const start = (partNumber - 1) * recordsPerFile;
    const end = Math.min(records.length, start + recordsPerFile);
    parts.push({
      partNumber,
      firstRecord: start + 1,
      lastRecord: end,
      recordCount: end - start,
      contents: `${records.slice(start, end).join("\n")}\n`,
    });
  }
  return { recordCount: records.length, totalParts, parts, nextPart: lastPart < totalParts ? lastPart + 1 : null };
}

const nativeToolContracts = Object.freeze({
  file_get: { objectTypes: ["files.file"], allowUnboundInputs: true },
  file_read: { allowUnboundInputs: true },
  file_structure_inspect: { allowUnboundInputs: true },
  file_text_search: { allowUnboundInputs: true },
  file_table_inspect: { allowUnboundInputs: true },
  file_table_read_rows: { allowUnboundInputs: true },
  file_update: { allowUnboundInputs: false },
  file_pdf_merge: { inputRoles: { "/file_ids/*": "source" } },
  file_images_to_pdf: { inputRoles: { "/file_ids/*": "source" } },
});

export function registerFileTools(registry, {
  ledger, searchCoordinator, mediaRoot, maximumTextBytes, maximumGeneratedBytes = 50 * 1024 * 1024,
}) {
  registry = registry.withCapability?.("files", toolDescriptions, nativeToolContracts) ?? registry;
  registry.register({
    name: "file_pdf_merge",
    description: "Combine 2-100 complete, checksum-verified durable PDFs into one durable PDF. Supply the complete exact source set once. Use order=provided when the user states an order or the selected/uploaded order is authoritative; use filename for natural filename ordering or created_at for upload chronology when the request calls for automatic ordering. Every page from every source is copied in the resolved order. The operation rejects unreadable or encrypted PDFs, more than 500 total pages, duplicate IDs, unsupported media types, and byte ceilings before registering a result. It returns only the generated first-class file; the durable tool receipt retains the exact inputs and resolved order.",
    parameters: pdfAssemblyParameters,
    outputSchema: generatedPdfOutputSchema,
    metadata: {
      [outcomeEvidenceBindingsMetadataKey]: defineOutcomeEvidenceBindings([{
        path: "/file", objectType: "files.file", effect: "created",
        countsTowardOutcome: true, role: "artifact_source",
      }]),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async execute({ file_ids: fileIds, order, filename, title, description = null }, context = {}) {
      validatePdfOutputFilename(filename);
      const sources = await verifiedAssemblySources({
        ledger, mediaRoot, fileIds, order,
        allowedMimeTypes: new Set(["application/pdf"]),
        maximumBytes: maximumGeneratedBytes,
      });
      const assembled = await mergePdfBytes(sources, { title, maximumPages: 500 });
      const file = await storeGeneratedPdf({
        ledger, mediaRoot, bytes: assembled.bytes, originalFilename: filename, title,
        description: description ?? `Combined PDF containing ${assembled.pageCount} pages from ${sources.length} source files.`,
        maximumBytes: maximumGeneratedBytes,
      });
      ledger.append?.({
        type: "file.pdf.merged", status: "complete", actorType: "tool", actorName: "file_pdf_merge",
        channel: context.channel, turnId: context.requestId, operationId: context.callId,
        name: title, subjectType: "file", subjectId: String(file.fileId), primaryFileId: file.fileId,
        payload: {
          sourceFileIds: sources.map((source) => source.fileId), order,
          pageCount: assembled.pageCount, outputFileId: file.fileId,
        },
      });
      return { file };
    },
  });

  registry.register({
    name: "file_images_to_pdf",
    description: "Create one durable PDF from 2-100 complete, checksum-verified JPEG or PNG files. Supply the complete exact source set once. Use order=provided when the user states an order or the selected/uploaded order is authoritative; use filename for natural filename ordering or created_at for upload chronology when the request calls for automatic ordering. Each original image is embedded once on its own uncropped page without destructive enhancement; JPEG EXIF rotation is applied at the PDF page level. Compact source-image appendix pages list each image page, filename, dimensions, and SHA-256. The operation rejects unsupported or unreadable images, duplicate IDs, and byte ceilings before registering a result. It returns only the generated first-class file; the durable tool receipt retains the exact inputs and resolved order.",
    parameters: pdfAssemblyParameters,
    outputSchema: generatedPdfOutputSchema,
    metadata: {
      [outcomeEvidenceBindingsMetadataKey]: defineOutcomeEvidenceBindings([{
        path: "/file", objectType: "files.file", effect: "created",
        countsTowardOutcome: true, role: "artifact_source",
      }]),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async execute({ file_ids: fileIds, order, filename, title, description = null }, context = {}) {
      validatePdfOutputFilename(filename);
      const sources = await verifiedAssemblySources({
        ledger, mediaRoot, fileIds, order,
        allowedMimeTypes: new Set(["image/jpeg", "image/png"]),
        maximumBytes: maximumGeneratedBytes,
      });
      const assembled = await imagesToPdfBytes(sources, { title });
      const file = await storeGeneratedPdf({
        ledger, mediaRoot, bytes: assembled.bytes, originalFilename: filename, title,
        description: description ?? `PDF derived from ${assembled.imagePageCount} source images with source appendix pages.`,
        maximumBytes: maximumGeneratedBytes,
      });
      ledger.append?.({
        type: "file.images.pdf.created", status: "complete", actorType: "tool", actorName: "file_images_to_pdf",
        channel: context.channel, turnId: context.requestId, operationId: context.callId,
        name: title, subjectType: "file", subjectId: String(file.fileId), primaryFileId: file.fileId,
        payload: {
          sourceFileIds: sources.map((source) => source.fileId), order,
          imagePageCount: assembled.imagePageCount, pageCount: assembled.pageCount,
          outputFileId: file.fileId,
        },
      });
      return { file };
    },
  });

  registry.register({
    name: "file_jsonl_create",
    description: "Create one canonical JSON Lines artifact from 1-1000 complete JSON objects already present in this interaction. Copy target_schema exactly from the authoritative destination contract; do not invent or weaken it. The application compiles that schema, validates every record before writing anything, serializes one object per line in order, and returns a verified files.file with role artifact_source. This is a general artifact materializer, not a destination-specific import tool. Use a source-file transform instead when rows still need to be read or mapped from an uploaded table.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        records: {
          type: "array", minItems: 1, maxItems: 1000,
          items: { type: "object" },
          description: "Complete output records in canonical order; each must validate against target_schema.",
        },
        target_schema: {
          type: "object",
          description: "The authoritative JSON Schema for one record, copied exactly from the destination contract.",
        },
        filename: {
          type: "string", minLength: 7, maxLength: 255,
          description: "A basename ending in .jsonl.",
        },
        title: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: ["string", "null"], maxLength: 2000 },
        source_refs: {
          type: "array", maxItems: 20, uniqueItems: true,
          items: { type: "string", minLength: 1, maxLength: 2048 },
          description: "Optional stable references identifying the evidence from which these records were derived.",
        },
      },
      required: ["records", "target_schema", "filename", "title"],
    },
    outputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        file: { type: "object" },
        recordCount: { type: "integer", minimum: 1 },
        byteSize: { type: "integer", minimum: 1 },
        sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        schemaId: { type: ["string", "null"] },
        verified: { type: "boolean", const: true },
      },
      required: ["file", "recordCount", "byteSize", "sha256", "schemaId", "verified"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async execute({
      records, target_schema: targetSchema, filename, title, description = null, source_refs: sourceRefs = [],
    }, context = {}) {
      if (path.basename(filename) !== filename || !filename.toLowerCase().endsWith(".jsonl")) {
        throw new Error("filename must be a basename ending in .jsonl");
      }
      const schemaCharacters = JSON.stringify(targetSchema).length;
      if (schemaCharacters > 128 * 1024) {
        throw new Error("target_schema exceeds the 131072-character schema ceiling");
      }
      let validate;
      try {
        const ajv = new Ajv2020({ allErrors: true, strict: false });
        addFormats(ajv);
        validate = ajv.compile(targetSchema);
      } catch (error) {
        throw new Error(`target_schema is not a usable JSON Schema: ${error instanceof Error ? error.message : String(error)}`);
      }
      const invalid = [];
      for (const [index, record] of records.entries()) {
        if (validate(record)) continue;
        invalid.push({
          record: index + 1,
          errors: (validate.errors ?? []).slice(0, 20).map(({ instancePath, keyword, message, params }) => ({
            instancePath, keyword, message, params,
          })),
        });
        if (invalid.length >= 20) break;
      }
      if (invalid.length) {
        throw new Error(`JSON Lines records do not match target_schema: ${JSON.stringify(invalid)}`);
      }
      const contents = jsonLines(records);
      const file = await storeGeneratedJsonLines({
        ledger, mediaRoot, contents, originalFilename: filename, title, description,
        maximumBytes: maximumGeneratedBytes,
      });
      file.objectRole = "artifact_source";
      const result = {
        file,
        recordCount: records.length,
        byteSize: Buffer.byteLength(contents),
        sha256: createHash("sha256").update(contents).digest("hex"),
        schemaId: typeof targetSchema.$id === "string" ? targetSchema.$id : null,
        verified: true,
      };
      ledger.append?.({
        type: "file.jsonl.created", status: "complete", actorType: "tool",
        actorName: "file_jsonl_create", channel: context.channel, turnId: context.requestId,
        operationId: context.callId, name: `Created ${records.length} canonical JSON Lines records`,
        subjectType: "file", subjectId: String(file.fileId), primaryFileId: file.fileId,
        payload: {
          fileId: file.fileId, recordCount: records.length, byteSize: result.byteSize,
          sha256: result.sha256, schemaId: result.schemaId, sourceRefs,
        },
      });
      return result;
    },
  });

  registry.register({
    name: "file_get",
    description: "Get authoritative metadata for 1-100 durably stored uploads by stable file ID, preserving the requested order. Use file_ids for every new read, including a one-file read; file_id remains a compatibility input. Returns every file's title, description, original filename, integrity metadata, and originating requests. This does not return file contents; use file_read for verified text contents.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        file_ids: {
          type: "array", minItems: 1, maxItems: 100, uniqueItems: true,
          items: { type: "integer", minimum: 1 },
        },
        file_id: { type: "integer", minimum: 1 },
      },
      oneOf: [{ required: ["file_ids"] }, { required: ["file_id"] }],
    },
    async execute({ file_ids: fileIds, file_id: fileId }) {
      if (fileIds !== undefined && fileId !== undefined) {
        throw new Error("file_get accepts file_ids or compatibility file_id, not both");
      }
      const requestedIds = fileIds ?? [fileId];
      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new Error("file_get file_ids cannot contain duplicates");
      }
      const files = requestedIds.map((id) => requireFile(ledger, id));
      return { files, ...(files.length === 1 ? { file: files[0] } : {}) };
    },
  });

  registry.register({
    name: "file_structure_inspect",
    description: "Verify and inspect the complete contents of one stored text attachment before choosing a format-specific tool. Reports the declared format and bounded structure for CSV, TSV, JSON, JSON Lines, vCard, or plain text, including parse issues and source counts. A needs_review status describes an issue to investigate with file_read or file_table_read_rows; it does not require the user to repair the upload.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: { file_id: { type: "integer", minimum: 1 } }, required: ["file_id"],
    },
    outputSchema: {
      type: "object",
      properties: {
        file: { type: "object" }, verified: { type: "boolean", const: true },
        encoding: { type: "string" },
        declaredFormat: { type: "string" }, format: { type: "string" },
        status: { type: "string", enum: ["parsed", "needs_review"] },
        issues: { type: "array", items: { type: "object" } },
        issueCount: { type: "integer", minimum: 0 },
        issuesTruncated: { type: "boolean" },
        structure: { type: "object" },
      },
      required: ["file", "verified", "encoding", "declaredFormat", "format", "status",
        "issues", "issueCount", "issuesTruncated", "structure"],
    },
    async execute({ file_id: fileId }) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({ mediaRoot, fileStorage: ledger.fileStorage, file: stored, maximumBytes: maximumGeneratedBytes });
      return {
        file: requireFile(ledger, fileId), verified: true, encoding: verified.encoding,
        ...inspectTextStructure(verified.text, verified.filename),
      };
    },
  });

  registry.register({
    name: "file_read",
    description: "Read a verified character range from one durably stored CSV, text, or vCard upload by stable file ID. The server rechecks the stored byte size and SHA-256 checksum before returning contents. For imports and other completeness-sensitive work, use a result_filter with no query or field projection and limits large enough to preserve the requested source page. Continue with next_offset while has_more is true, and do not submit a completeness-sensitive operation until every page has been read. Images cannot be read with this text tool.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        file_id: { type: "integer", minimum: 1 },
        offset: { type: "integer", minimum: 0, maximum: 100000000 },
        max_characters: { type: "integer", minimum: 1, maximum: 100000 },
      },
      required: ["file_id", "offset", "max_characters"],
    },
    async execute({ file_id: fileId, offset, max_characters: maxCharacters }) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({
        mediaRoot,
        fileStorage: ledger.fileStorage,
        file: stored,
        maximumBytes: maximumTextBytes,
      });
      if (offset > verified.text.length) {
        throw Object.assign(new Error(`offset exceeds file ${fileId}'s ${verified.text.length} characters`), { statusCode: 400 });
      }
      const content = verified.text.slice(offset, offset + maxCharacters);
      const nextOffset = offset + content.length;
      return {
        file: requireFile(ledger, fileId),
        verified: true,
        encoding: verified.encoding,
        total_characters: verified.text.length,
        offset,
        content,
        has_more: nextOffset < verified.text.length,
        next_offset: nextOffset < verified.text.length ? nextOffset : null,
      };
    },
  });

  registry.register({
    name: "file_text_search",
    description: "Search the complete, checksum-verified text of one stored CSV, TSV, JSON Lines, or other text file by literal string or linear-time RE2 regex. Returns exact matching physical-line count and bounded snippets with line numbers. Use the known file ID, including an ID recovered from a prior receipt; use file_search if the ID is unknown. Use this tool to find content without paging all file text through the model. A physical line is not necessarily a CSV record when a quoted field contains newlines.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        file_id: { type: "integer", minimum: 1 },
        query: { type: "string", minLength: 1, maxLength: 256 },
        match_mode: { type: "string", enum: ["literal", "regex"] },
        case_sensitive: { type: "boolean" },
        start_line: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["file_id", "query", "match_mode", "case_sensitive", "limit"],
    },
    outputSchema: {
      type: "object",
      properties: {
        file: { type: "object" }, verified: { type: "boolean", const: true },
        encoding: { type: "string" }, lineCount: { type: "integer", minimum: 0 },
        matchingLineCount: { type: "integer", minimum: 0 },
        matches: { type: "array", items: { type: "object", properties: {
          lineNumber: { type: "integer", minimum: 1 },
          column: { type: "integer", minimum: 1 },
          snippet: { type: "string" },
          snippetTruncated: { type: "boolean" },
        }, required: ["lineNumber", "column", "snippet", "snippetTruncated"] } },
        hasMore: { type: "boolean" }, nextLine: { type: ["integer", "null"], minimum: 1 },
      },
      required: ["file", "verified", "encoding", "lineCount", "matchingLineCount", "matches", "hasMore", "nextLine"],
    },
    async execute({ file_id: fileId, query, match_mode: matchMode, case_sensitive: caseSensitive,
      start_line: startLine = 1, limit }) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({ mediaRoot, fileStorage: ledger.fileStorage, file: stored, maximumBytes: maximumGeneratedBytes });
      let regex = null;
      if (matchMode === "regex") {
        try { regex = RE2JS.compile(query, caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE); }
        catch (error) { throw Object.assign(new Error(`Invalid RE2 search pattern: ${error.message}`), { statusCode: 400 }); }
      }
      const normalizedQuery = caseSensitive ? query : query.toLocaleLowerCase();
      const lines = verified.text.split(/\r\n|\n|\r/u);
      if (lines.at(-1) === "" && lines.length > 1) lines.pop();
      const matches = [];
      let matchingLineCount = 0;
      let hasMore = false;
      for (const [index, line] of lines.entries()) {
        const position = regex
          ? (() => { const matcher = regex.matcher(line); return matcher.find() ? matcher.start() : -1; })()
          : (caseSensitive ? line : line.toLocaleLowerCase()).indexOf(normalizedQuery);
        if (position < 0) continue;
        matchingLineCount += 1;
        if (index + 1 < startLine) continue;
        if (matches.length >= limit) { hasMore = true; continue; }
        const snippetStart = Math.max(0, position - 60);
        const snippetEnd = Math.min(line.length, position + 140);
        matches.push({
          lineNumber: index + 1, column: position + 1,
          snippet: line.slice(snippetStart, snippetEnd),
          snippetTruncated: snippetStart > 0 || snippetEnd < line.length,
        });
      }
      return {
        file: requireFile(ledger, fileId), verified: true, encoding: verified.encoding,
        lineCount: lines.length, matchingLineCount, matches, hasMore,
        nextLine: hasMore ? matches.at(-1).lineNumber + 1 : null,
      };
    },
  });

  registry.register({
    name: "file_table_inspect",
    description: "Inspect one complete verified delimited-text upload as a table without asking the model to read every record. Supports comma, tab, semicolon, pipe, or one explicit literal delimiter; auto detects the common choices. Blank and repeated header cells receive distinct positional names shared with the transform tools; headerAdjustments reports each change. Returns exact record counts, headers, bounded samples, column profiles including decimal precision, and inconsistent-width record numbers so the model can design one safe declarative mapping for the whole file.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...tableInputProperties,
        sample_size: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["file_id", "delimiter", "header_row", "sample_size"],
    },
    outputSchema: {
      type: "object",
      properties: {
        file: { type: "object" },
        verified: { type: "boolean", const: true },
        encoding: { type: "string" },
        delimiter: { type: "string", minLength: 1 },
        delimiterName: { type: "string" },
        headers: { type: "array", items: { type: "string" } },
        headerAdjustments: headerAdjustmentsSchema,
        sourceRecordCount: { type: "integer", minimum: 0 },
        blankRecordCount: { type: "integer", minimum: 0 },
        inconsistentRecordCount: { type: "integer", minimum: 0 },
        inconsistentRecordNumbers: { type: "array", items: { type: "integer", minimum: 1 } },
        columns: { type: "array", items: { type: "object" } },
        sampleRecords: { type: "array", items: { type: "object" } },
      },
      required: [
        "file", "verified", "encoding", "delimiter", "delimiterName", "headers", "headerAdjustments",
        "sourceRecordCount", "blankRecordCount", "inconsistentRecordCount",
        "inconsistentRecordNumbers", "columns", "sampleRecords",
      ],
    },
    async execute({ file_id: fileId, delimiter, header_row: headerRow, sample_size: sampleSize }) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({ mediaRoot, fileStorage: ledger.fileStorage, file: stored, maximumBytes: maximumGeneratedBytes });
      return {
        file: requireFile(ledger, fileId),
        verified: true,
        encoding: verified.encoding,
        ...inspectDelimitedText(verified.text, { delimiter, headerRow, sampleSize }),
      };
    },
  });

  registry.register({
    name: "file_table_read_rows",
    description: "Read an exact bounded page of parsed CSV or TSV records by source record number after inspection. Returns every cell in source order, the effective unique headers, and blank or duplicate header adjustments. Use this to inspect irregular rows or ambiguous columns without asking the user to edit the source file. The source file is verified again and is not changed.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        ...tableInputProperties,
        start_record: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["file_id", "delimiter", "header_row", "start_record", "limit"],
    },
    outputSchema: {
      type: "object",
      properties: {
        file: { type: "object" }, verified: { type: "boolean", const: true },
        encoding: { type: "string" }, delimiter: { type: "string", minLength: 1 },
        headers: { type: "array", items: { type: "string" } },
        headerAdjustments: headerAdjustmentsSchema,
        totalRecordCount: { type: "integer", minimum: 0 },
        records: { type: "array", items: { type: "object", properties: {
          sourceRecordNumber: { type: "integer", minimum: 1 },
          cells: { type: "array", items: { type: "string" } },
          values: { type: "object" },
          matchesHeaderWidth: { type: "boolean" },
        }, required: ["sourceRecordNumber", "cells", "values", "matchesHeaderWidth"] } },
        hasMore: { type: "boolean" },
        nextRecord: { type: ["integer", "null"], minimum: 1 },
      },
      required: ["file", "verified", "encoding", "delimiter", "headers", "headerAdjustments",
        "totalRecordCount", "records", "hasMore", "nextRecord"],
    },
    async execute({ file_id: fileId, delimiter, header_row: headerRow,
      start_record: startRecord, limit }) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({ mediaRoot, fileStorage: ledger.fileStorage, file: stored, maximumBytes: maximumGeneratedBytes });
      return {
        file: requireFile(ledger, fileId), verified: true, encoding: verified.encoding,
        ...readDelimitedRecords(verified.text, { delimiter, headerRow, startRecord, limit }),
      };
    },
  });

  registry.register({
    name: "file_table_transform_preview",
    description: "Run a complete verified table through one declarative row selection and field mapping, including RE2 regex matching, extraction, and replacement, without saving artifacts or changing data. Put row_filter beside mapping, not inside it. The application itself bounds the returned output and exception samples, so this tool has no result_filter argument. Supply target_schema when an authoritative destination schema is available. Use the same row_filter, mapping, and target_schema with file_table_transform after reviewing this preview; matching mappingHash proves the same transformation was used.",
    parameters: tableTransformParameters,
    selfBoundedReadResult: true,
    outputSchema: {
      type: "object",
      properties: {
        sourceFile: { type: "object" },
        sourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        verified: { type: "boolean", const: true },
        delimiter: { type: "string", minLength: 1 },
        headers: { type: "array", items: { type: "string" } },
        headerAdjustments: headerAdjustmentsSchema,
        mappingHash: { type: "string", pattern: "^[0-9a-f]{64}$" },
        sourceRecordCount: { type: "integer", minimum: 0 },
        blankRecordCount: { type: "integer", minimum: 0 },
        excludedRecordCount: { type: "integer", minimum: 0 },
        transformedRecordCount: { type: "integer", minimum: 0 },
        exceptionRecordCount: { type: "integer", minimum: 0 },
        accountedRecordCount: { type: "integer", minimum: 0 },
        complete: { type: "boolean" },
        outputPreview: { type: "array", items: { type: "object" } },
        outputPreviewTruncated: { type: "boolean" },
        exceptionPreview: { type: "array", items: { type: "object" } },
        exceptionPreviewTruncated: { type: "boolean" },
      },
      required: [
        "sourceFile", "sourceSha256", "verified", "delimiter", "headers", "headerAdjustments", "mappingHash",
        "sourceRecordCount", "blankRecordCount", "excludedRecordCount", "transformedRecordCount", "exceptionRecordCount",
        "accountedRecordCount", "complete", "outputPreview", "outputPreviewTruncated",
        "exceptionPreview", "exceptionPreviewTruncated",
      ],
    },
    async execute({
      file_id: fileId, delimiter, header_row: headerRow, mapping,
      row_filter: rowFilter = null, target_schema: targetSchema = null,
    }) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({ mediaRoot, fileStorage: ledger.fileStorage, file: stored, maximumBytes: maximumGeneratedBytes });
      const transformed = transformDelimitedText(verified.text, {
        delimiter, headerRow, mapping: { ...mapping, row_filter: rowFilter }, targetSchema,
      });
      return {
        sourceFile: requireFile(ledger, fileId),
        sourceSha256: verified.sha256,
        verified: true,
        delimiter: transformed.delimiter,
        headers: transformed.headers,
        headerAdjustments: transformed.headerAdjustments,
        mappingHash: transformed.mappingHash,
        sourceRecordCount: transformed.sourceRecordCount,
        blankRecordCount: transformed.blankRecordCount,
        excludedRecordCount: transformed.excludedRecordCount,
        transformedRecordCount: transformed.transformedRecordCount,
        exceptionRecordCount: transformed.exceptionRecordCount,
        accountedRecordCount: transformed.transformedRecordCount + transformed.exceptionRecordCount
          + transformed.excludedRecordCount,
        complete: transformed.transformedRecordCount + transformed.exceptionRecordCount
          + transformed.excludedRecordCount === transformed.sourceRecordCount,
        outputPreview: transformed.records.slice(0, 20).map(({ sourceRecordNumber, record }) => ({
          source_record_number: sourceRecordNumber, record,
        })),
        outputPreviewTruncated: transformed.records.length > 20,
        exceptionPreview: transformed.exceptions.slice(0, 20),
        exceptionPreviewTruncated: transformed.exceptions.length > 20,
      };
    },
  });

  registry.register({
    name: "file_table_transform",
    description: "Apply one declarative row selection and field mapping to every record in a complete verified delimited-text upload and save successful canonical objects as durable JSON Lines. Put row_filter beside mapping, not inside it. Supports exact or RE2 row conditions, columns, constants, source record numbers, literal and RE2 regex extraction/replacement, declared date/time templates, exact decimal normalization and native-unit ratios, and boolean values. Excluded rows are counted separately from transformation exceptions. The model selects patterns from inspected source evidence; the application compiles them once with a linear-time engine, then applies them to every bounded field. A literal period in a pattern is \\.. For decimal_ratio_units, map the same source column twice using side from_units and to_units with both currency scales; the ratio is reduced exactly without rounding. When target_schema is supplied, every output object is validated against it. Bad selected records become separate exceptions with source record numbers and original values. No arbitrary code executes.",
    parameters: tableTransformParameters,
    outputSchema: {
      type: "object",
      properties: {
        sourceFile: { type: "object" },
        sourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        delimiter: { type: "string", minLength: 1 },
        headers: { type: "array", items: { type: "string" } },
        headerAdjustments: headerAdjustmentsSchema,
        mappingHash: { type: "string", pattern: "^[0-9a-f]{64}$" },
        sourceRecordCount: { type: "integer", minimum: 0 },
        blankRecordCount: { type: "integer", minimum: 0 },
        excludedRecordCount: { type: "integer", minimum: 0 },
        transformedRecordCount: { type: "integer", minimum: 0 },
        exceptionRecordCount: { type: "integer", minimum: 0 },
        accountedRecordCount: { type: "integer", minimum: 0 },
        complete: { type: "boolean" },
        outputFile: { type: ["object", "null"] },
        exceptionFile: { type: ["object", "null"] },
        exceptionPreview: { type: "array", items: { type: "object" } },
        exceptionPreviewTruncated: { type: "boolean" },
      },
      required: [
        "sourceFile", "sourceSha256", "delimiter", "headers", "headerAdjustments", "mappingHash",
        "sourceRecordCount", "blankRecordCount", "excludedRecordCount", "transformedRecordCount",
        "exceptionRecordCount", "accountedRecordCount", "complete", "outputFile",
        "exceptionFile", "exceptionPreview", "exceptionPreviewTruncated",
      ],
    },
    metadata: {
      [outcomeEvidenceBindingsMetadataKey]: defineOutcomeEvidenceBindings([{
        path: "/outputFile", objectType: "files.file", effect: "created",
        countsTowardOutcome: true, role: "artifact_source",
      }, {
        path: "/exceptionFile", objectType: "files.file", effect: "supporting",
        countsTowardOutcome: false, role: "transformation_exceptions",
      }, {
        path: "/sourceFile", objectType: "files.file", effect: "supporting",
        countsTowardOutcome: false, role: "source",
      }]),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async execute({
      file_id: fileId, delimiter, header_row: headerRow, mapping,
      row_filter: rowFilter = null, target_schema: targetSchema = null,
    }, context = {}) {
      const stored = ledger.file(fileId);
      if (!stored) throw Object.assign(new Error(`File ${fileId} was not found`), { statusCode: 404 });
      const verified = await readTextAttachment({ mediaRoot, fileStorage: ledger.fileStorage, file: stored, maximumBytes: maximumGeneratedBytes });
      const transformed = transformDelimitedText(verified.text, {
        delimiter, headerRow, mapping: { ...mapping, row_filter: rowFilter }, targetSchema,
      });
      const sourceName = path.parse(verified.filename).name;
      const outputContents = jsonLines(transformed.records.map(({ record }) => record));
      const exceptionContents = jsonLines(transformed.exceptions);
      for (const [kind, contents] of [["output", outputContents], ["exception", exceptionContents]]) {
        const byteSize = Buffer.byteLength(contents);
        if (byteSize > maximumGeneratedBytes) {
          throw new Error(`Transformed ${kind} JSON exceeds the ${maximumGeneratedBytes}-byte generated-file ceiling`);
        }
      }
      const outputFile = transformed.records.length
        ? await storeGeneratedJsonLines({
            ledger,
            mediaRoot,
            contents: outputContents,
            originalFilename: `${sourceName}-transformed.jsonl`,
            title: `${sourceName} transformed records`,
            description: `${transformed.transformedRecordCount} canonical JSON records transformed from file ${fileId} using mapping ${transformed.mappingHash}.`,
            maximumBytes: maximumGeneratedBytes,
          })
        : null;
      const exceptionFile = transformed.exceptions.length
        ? await storeGeneratedJsonLines({
            ledger,
            mediaRoot,
            contents: exceptionContents,
            originalFilename: `${sourceName}-exceptions.jsonl`,
            title: `${sourceName} transformation exceptions`,
            description: `${transformed.exceptionRecordCount} records from file ${fileId} could not be transformed or did not match the target schema.`,
            maximumBytes: maximumGeneratedBytes,
          })
        : null;
      if (outputFile) outputFile.objectRole = "artifact_source";
      if (exceptionFile) exceptionFile.objectRole = "transformation_exceptions";
      const result = {
        sourceFile: requireFile(ledger, fileId),
        sourceSha256: verified.sha256,
        delimiter: transformed.delimiter,
        headers: transformed.headers,
        headerAdjustments: transformed.headerAdjustments,
        mappingHash: transformed.mappingHash,
        sourceRecordCount: transformed.sourceRecordCount,
        blankRecordCount: transformed.blankRecordCount,
        excludedRecordCount: transformed.excludedRecordCount,
        transformedRecordCount: transformed.transformedRecordCount,
        exceptionRecordCount: transformed.exceptionRecordCount,
        accountedRecordCount: transformed.transformedRecordCount + transformed.exceptionRecordCount
          + transformed.excludedRecordCount,
        complete: transformed.transformedRecordCount + transformed.exceptionRecordCount
          + transformed.excludedRecordCount === transformed.sourceRecordCount,
        outputFile,
        exceptionFile,
        exceptionPreview: transformed.exceptions.slice(0, 20),
        exceptionPreviewTruncated: transformed.exceptions.length > 20,
      };
      ledger.append?.({
        type: "file.table.transformed",
        status: "complete",
        actorType: "tool",
        actorName: "file_table_transform",
        channel: context.channel,
        turnId: context.requestId,
        operationId: context.callId,
        name: `Transformed file #${fileId} into canonical JSON records`,
        subjectType: "file",
        subjectId: String(fileId),
        primaryFileId: outputFile?.fileId ?? exceptionFile?.fileId ?? null,
        payload: {
          sourceFileId: fileId,
          sourceSha256: verified.sha256,
          mappingHash: transformed.mappingHash,
          sourceRecordCount: transformed.sourceRecordCount,
          excludedRecordCount: transformed.excludedRecordCount,
          transformedRecordCount: transformed.transformedRecordCount,
          exceptionRecordCount: transformed.exceptionRecordCount,
          outputFileId: outputFile?.fileId ?? null,
          exceptionFileId: exceptionFile?.fileId ?? null,
        },
      });
      return result;
    },
  });

  registry.register({
    name: "file_jsonl_partition",
    description: "Split a checksum-verified JSON Lines file into ordered parts with at most records_per_file objects each. If the file ID comes from a prior receipt and is not verified in this request, first call file_get with that ID. Reuse the saved artifact rather than creating a replacement. Use the destination's published record limit as the upper bound. By default, parts are temporary server files with a temporary_part handle for the destination's resumable upload tool. A complete JSON Lines file that already fits uses its existing file ID. Use storage=library only when the user requests durable copies of the individual parts. Returns exact record ranges and paging. If a temporary part expires, repeat this call for that range. Check the destination's import receipts separately.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        file_id: { type: "integer", minimum: 1 },
        records_per_file: { type: "integer", minimum: 1, maximum: 100000,
          description: "Maximum JSON objects per output part, taken from the destination's published batch limit." },
        storage: { type: "string", enum: ["temporary", "library"],
          description: "Temporary by default. Use library only for explicitly requested durable part files." },
        start_part: { type: "integer", minimum: 1, maximum: 1000000,
          description: "One-based part number to begin returning; omit for the first part." },
        max_parts: { type: "integer", minimum: 1, maximum: 50,
          description: "Maximum part files returned in this call; omit for 50." },
      },
      required: ["file_id", "records_per_file"],
    },
    outputSchema: {
      type: "object",
      properties: {
        sourceFile: { type: "object" },
        sourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        verified: { type: "boolean", const: true },
        sourceRecordCount: { type: "integer", minimum: 1 },
        recordsPerFile: { type: "integer", minimum: 1 },
        totalPartCount: { type: "integer", minimum: 1 },
        parts: { type: "array", items: { type: "object", properties: {
          partNumber: { type: "integer", minimum: 1 },
          firstRecord: { type: "integer", minimum: 1 },
          lastRecord: { type: "integer", minimum: 1 },
          recordCount: { type: "integer", minimum: 1 },
          file: { type: "object" },
          temporaryPart: { type: "object", properties: {
            temporary_part: temporaryPartHandleSchema,
            sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
            byte_size: { type: "integer", minimum: 1 },
          }, required: ["temporary_part", "sha256", "byte_size"] },
        }, required: ["partNumber", "firstRecord", "lastRecord", "recordCount"],
          anyOf: [{ required: ["file"] }, { required: ["temporaryPart"] }] } },
        hasMore: { type: "boolean" },
        nextPart: { type: ["integer", "null"], minimum: 1 },
      },
      required: ["sourceFile", "sourceSha256", "verified", "sourceRecordCount", "recordsPerFile", "totalPartCount", "parts", "hasMore", "nextPart"],
    },
    metadata: {
      [outcomeEvidenceBindingsMetadataKey]: defineOutcomeEvidenceBindings([{
        path: "/parts/*/file", objectType: "files.file", effect: "created",
        countsTowardOutcome: true, role: "artifact_source",
      }, {
        path: "/sourceFile", objectType: "files.file", effect: "supporting",
        countsTowardOutcome: false, role: "source",
      }]),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async execute({
      file_id: fileId, records_per_file: recordsPerFile, storage = "temporary",
      start_part: startPart = 1, max_parts: maxParts = 50,
    }, context = {}) {
      const artifactSource = createFileArtifactSource({ ledger, mediaRoot });
      const source = await artifactSource.open(fileId);
      try {
        const { descriptor } = source;
        if (descriptor.mimeType !== "application/x-ndjson"
          && path.extname(descriptor.filename).toLowerCase() !== ".jsonl") {
          throw new Error(`File ${fileId} must be a JSON Lines artifact`);
        }
        if (descriptor.byteSize > maximumGeneratedBytes) {
          throw new Error(`JSON Lines source exceeds the ${maximumGeneratedBytes}-byte generated-file ceiling`);
        }
        const bytes = await source.read(0, descriptor.byteSize);
        if (createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256) {
          throw new Error(`Stored artifact ${fileId} changed during partitioning`);
        }
        const partitioned = partitionJsonLines(bytes, { recordsPerFile, startPart, maxParts });
        if (descriptor.jsonLineRecordCount !== null
          && partitioned.recordCount !== descriptor.jsonLineRecordCount) {
          throw new Error(`Stored artifact ${fileId} changed during partitioning`);
        }
        for (const part of partitioned.parts) {
          if (Buffer.byteLength(part.contents) > maximumGeneratedBytes) {
            throw new Error(`Part ${part.partNumber} exceeds the ${maximumGeneratedBytes}-byte generated-file ceiling`);
          }
        }
        const sourceFile = requireFile(ledger, fileId);
        const sourceName = path.parse(descriptor.filename).name;
        const parts = [];
        for (const { contents, ...range } of partitioned.parts) {
          const { partNumber } = range;
          if (partitioned.totalParts === 1 && descriptor.mimeType === "application/x-ndjson") {
            parts.push({ ...range, file: { ...sourceFile, objectRole: "artifact_source" } });
          } else if (storage === "library") {
            const file = await storeGeneratedJsonLines({
              ledger, mediaRoot, contents,
              originalFilename: `${sourceName}-part-${String(partNumber).padStart(4, "0")}.jsonl`,
              title: `${sourceName} part ${partNumber} of ${partitioned.totalParts}`,
              description: `Records ${range.firstRecord}–${range.lastRecord} of file ${fileId}, SHA-256 ${descriptor.sha256}, partitioned at ${recordsPerFile} records per part.`,
              maximumBytes: maximumGeneratedBytes,
            });
            parts.push({ ...range, file: { ...file, objectRole: "artifact_source" } });
          } else {
            const temporaryPart = await artifactSource.storeTemporaryPart({ fileId, partNumber, contents });
            parts.push({ ...range, temporaryPart });
          }
        }
        const result = {
          sourceFile,
          sourceSha256: descriptor.sha256,
          verified: true,
          sourceRecordCount: partitioned.recordCount,
          recordsPerFile,
          totalPartCount: partitioned.totalParts,
          parts,
          hasMore: partitioned.nextPart !== null,
          nextPart: partitioned.nextPart,
        };
        ledger.append?.({
          type: "file.jsonl.partitioned", status: "complete", actorType: "tool", actorName: "file_jsonl_partition",
          channel: context.channel, turnId: context.requestId, operationId: context.callId,
          name: `Partitioned file #${fileId} into ${partitioned.totalParts} ordered parts`,
          subjectType: "file", subjectId: String(fileId), primaryFileId: fileId,
          payload: {
            sourceFileId: fileId, sourceSha256: descriptor.sha256,
            sourceRecordCount: partitioned.recordCount, recordsPerFile,
            totalPartCount: partitioned.totalParts,
            returnedParts: parts.map(({ file, temporaryPart, ...range }) => ({
              ...range,
              ...(file ? { fileId: file.fileId } : { temporaryPart }),
            })),
            nextPart: partitioned.nextPart,
          },
        });
        return result;
      } finally {
        await source.close();
      }
    },
  });

  registry.register({
    name: "file_search",
    description: "Search durably stored uploads by title, description, original filename, and the text of the request that originally used the file. Returns stable file IDs for exact retrieval with file_get or file_read.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        match_mode: { type: "string", enum: ["terms", "phrase", "near"] },
        max_distance: { type: "integer", minimum: 1, maximum: 50 },
        context_tokens: { type: "integer", minimum: 5, maximum: 64 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["query", "match_mode", "max_distance", "context_tokens", "limit"],
    },
    async execute({
      query, match_mode: mode, max_distance: maxDistance, context_tokens: contextTokens, limit,
    }) {
      return searchCoordinator.searchScope("files", {
        query, mode, maxDistance, contextTokens, limit,
      });
    },
  });

  registry.register({
    name: "file_update",
    description: "Assign AI-generated titles and descriptions to 1-100 newly uploaded files atomically, or explicitly correct existing AI-authored music metadata. This cannot overwrite user-edited titles. For audio files, supply music_metadata rather than encoding JSON in description; the application validates schema v2 and stores readable JSON in files.description. Release describes album/disc/side/track placement independently from the musical work; sequence1 and sequence2 subdivide that work. Use filenames, embedded-tag hints, user statements, and selected read-only web evidence; preserve null when a fact is unknown. Web search is explicit opt-in: the user can say, ‘Use web search to populate the missing metadata for these MP3s.’",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...fileMetadataUpdateItemProperties,
        updates: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: fileMetadataUpdateItemSchema,
        },
      },
      oneOf: [
        { required: ["file_id", "title", "description"] },
        { required: ["file_id", "title", "music_metadata"] },
        { required: ["updates"] },
      ],
    },
    async execute(input, context) {
      const updates = input.updates ?? [{
        file_id: input.file_id,
        title: input.title,
        description: input.description,
        music_metadata: input.music_metadata,
      }];
      if (new Set(updates.map(({ file_id: fileId }) => fileId)).size !== updates.length) {
        throw new Error("File metadata updates cannot contain duplicate file IDs");
      }
      const prepared = updates.map(({ file_id: fileId, title, description, music_metadata: musicMetadata }) => {
        if (musicMetadata !== undefined) {
          const stored = ledger.file(fileId);
          if (!stored || stored.media_kind !== "audio") {
            throw new Error(`File ${fileId} is not a stored audio file`);
          }
        }
        return {
          fileId,
          title,
          description: musicMetadata === undefined ? description : serializeMusicMetadata(musicMetadata),
        };
      });
      const files = ledger.updateFiles(prepared, { titleSource: "ai" });
      ledger.append({
        type: "file.metadata.updated",
        status: "complete",
        actorType: "tool",
        actorName: "file_update",
        turnId: context.requestId,
        operationId: context.callId,
        name: `Updated metadata for ${files.length} ${files.length === 1 ? "file" : "files"}`,
        subjectType: files.length === 1 ? "file" : "file_batch",
        subjectId: files.length === 1 ? String(files[0].fileId) : context.callId,
        payload: { fileIds: files.map(({ fileId }) => fileId), titleSource: "ai", atomic: true },
      });
      return {
        updatedCount: files.length,
        files,
        ...(files.length === 1 ? { file: files[0] } : {}),
      };
    },
  });
}

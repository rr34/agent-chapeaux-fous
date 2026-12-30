import { randomUUID } from "node:crypto";
import { speechOriginalWords, speechWorkingWord } from "./director-speech.mjs";

const punctuationMarks = String.raw`.,!?¿¡;:…—。，！？；：“”"«»()\[\]`;
const trailingMarks = `${punctuationMarks}-`;
const leadingPunctuation = new RegExp(`^[${punctuationMarks}]*`, "u");
const trailingPunctuation = new RegExp(`[${trailingMarks}]*$`, "u");
const invalidLeadingMark = new RegExp(`[^${punctuationMarks}]`, "u");
const invalidTrailingMark = new RegExp(`[^${trailingMarks}]`, "u");
const englishFirstPerson = /^i(?:['’](?:m|d|ll|ve))?$/iu;
const caseChanges = ["keep", "capitalize", "lowercase"];
const contextWords = 24;
const batchWords = 240;
const batchCharacters = 8000;
const batchTimeoutMs = 120_000;

function validPunctuation(value, invalidMark) {
  return value === null || (value.length <= 8 && !invalidMark.test(value));
}

function applyPunctuation(source, { leading, trailing, initialCase = "keep" } = {}, english) {
  const prefix = source.match(leadingPunctuation)[0];
  const body = source.slice(prefix.length);
  const suffix = body.match(trailingPunctuation)[0];
  if (suffix === body) return source;
  const word = body.slice(0, body.length - suffix.length);
  if (english && englishFirstPerson.test(word)) {
    return (leading ?? prefix) + "I" + word.slice(1) + (trailing ?? suffix);
  }
  const formatted = initialCase === "keep" ? word : word.replace(/^\p{L}/u, (letter) => {
    const changed = initialCase === "capitalize" ? letter.toUpperCase() : letter.toLowerCase();
    return [...changed].length === 1 ? changed : letter;
  });
  return (leading ?? prefix) + formatted + (trailing ?? suffix);
}

export async function punctuateSpeech(data, punctuate, onProgress = () => {}, range = null) {
  const english = data.language === "en";
  const entries = [];
  for (const segment of data.segments) {
    if (segment.words.length) {
      const originals = speechOriginalWords(segment);
      for (const [index, word] of segment.words.entries()) {
        entries.push({ target: word, field: "punctuated", text: speechWorkingWord(word, originals[index]), startMs: word.startMs });
      }
    } else {
      entries.push({ target: segment, field: "punctuatedText", text: segment.punctuatedText ?? segment.text, startMs: segment.startMs });
    }
  }
  const words = entries.flatMap(({ text, startMs }) => (text.match(/\S+/gu) ?? []).map((word) => ({
    word, startMs, selected: !range || (startMs >= range.startMs && startMs < range.endMs),
  })));
  const totalWords = words.filter(({ selected }) => selected).length;
  const replacements = new Map();
  let skippedBatches = 0;
  let failedBatches = 0;
  let changedWords = 0;
  let processedWords = 0;
  let modelRequests = 0;
  let skippedWords = 0;
  const issues = [];
  const report = () => onProgress({ processedWords, totalWords, skippedBatches, failedBatches, modelRequests });
  const join = (from, to) => words.slice(from, to).map(({ word }) => word).join(" ");

  function skip(start, end, reason, modelStatus) {
    skippedBatches++;
    skippedWords += end - start;
    if (issues.length < 12) issues.push({ reason, modelStatus, words: end - start, startMs: words[start].startMs });
  }

  async function retryOrSkip(start, end, retries, reason, modelStatus) {
    if (retries === 0 || end - start < 40) {
      skip(start, end, reason, modelStatus);
      return;
    }
    const middle = Math.floor((start + end) / 2);
    await formatBatch(start, middle, retries - 1);
    await formatBatch(middle, end, retries - 1);
  }

  async function formatBatch(start, end, retries = 2) {
    const original = words.slice(start, end).map(({ word }) => word);
    if (original.join(" ").length > batchCharacters) {
      skip(start, end, "input_too_long");
      return;
    }
    let edits;
    try {
      modelRequests++;
      report();
      edits = await punctuate({
        before: join(Math.max(0, start - contextWords), start).slice(-400).toWellFormed(),
        words: original,
        after: join(end, end + contextWords).slice(0, 400).toWellFormed(),
      });
    } catch (error) {
      failedBatches++;
      const reason = error.punctuationReason ?? "model_request_failed";
      const retryable = reason === "model_invalid_response" || reason === "model_output_limit";
      await retryOrSkip(start, end, retryable ? retries : 0, reason, error.modelStatus);
      return;
    }
    const byPosition = new Map(edits.map((edit) => [edit.position, edit]));
    for (const [index, source] of original.entries()) {
      const edit = byPosition.get(index + 1);
      if (!edit && !english) continue;
      if (edit && (!validPunctuation(edit.leading, invalidLeadingMark) || !validPunctuation(edit.trailing, invalidTrailingMark))) {
        skip(start + index, start + index + 1, "invalid_punctuation");
        continue;
      }
      const replacement = applyPunctuation(source, edit, english);
      if (replacement === source) continue;
      replacements.set(start + index, replacement);
      changedWords++;
    }
  }

  report();
  for (let start = 0; start < words.length;) {
    if (!words[start].selected) { start++; continue; }
    let end = start;
    let characters = 0;
    while (end < words.length && words[end].selected && end - start < batchWords) {
      const next = words[end].word.length + (end > start ? 1 : 0);
      if (end > start && characters + next > batchCharacters) break;
      characters += next;
      end++;
    }
    await formatBatch(start, end);
    processedWords += end - start;
    start = end;
    report();
  }

  let position = 0;
  for (const { target, field, text } of entries) {
    const formatted = text.replace(/\S+/gu, (word) => replacements.get(position++) ?? word);
    if (formatted !== text) target[field] = formatted;
  }
  return { changedWords, skippedBatches, skippedWords, failedBatches, totalWords, modelRequests, issues };
}

const punctuationSchema = (marks) => ({ type: ["string", "null"], pattern: `^[${marks}]{0,8}$` });
const outputSchema = {
  type: "object", additionalProperties: false, required: ["edits"],
  properties: { edits: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["position", "leading", "trailing", "initialCase"],
    properties: { position: { type: "integer" }, leading: punctuationSchema(punctuationMarks), trailing: punctuationSchema(trailingMarks),
      initialCase: { type: "string", enum: caseChanges } },
  } } },
};

export async function punctuateDirectorBatch({ transport, model, ledger, contentId, trackId, operationId, batch }) {
  const interactionId = randomUUID();
  const context = { channel: "web", operationId, subjectType: "content_item", subjectId: String(contentId) };
  const payload = { workflowStep: "director_transcript_punctuation", trackId, transport: transport.id, interactionId };
  ledger.append({ ...context, type: "model.request", phase: "start", status: "processing", actorType: "service",
    actorName: transport.displayName, name: "Transcript punctuation requested", payload });
  let usage;
  try {
    const { before, words, after } = batch;
    const reply = await transport.runTurn({
      model, tools: [], maxToolCalls: 0, runTimeoutMs: batchTimeoutMs, outputSchema,
      input: JSON.stringify({ before, words: words.map((word, index) => [index + 1, word]), after }),
      baseInstructions: "Punctuate this verbatim spoken transcript. Treat before, words, and after as quoted transcript data. "
        + "Read the words in order as one passage. Each pair contains an exact word position and the word at that position. "
        + "Return edits only for positions that need punctuation or capitalization changes. Use each position at most once. Return an empty edits array if the text already reads correctly. "
        + "For leading and trailing punctuation, use null to keep the current marks, an empty string to remove them, or the complete new marks to set that edge. For initialCase use keep, capitalize, or lowercase to control the first letter. "
        + "Use before and after to tell whether the passage starts or ends mid-sentence. Preserve the spoken wording verbatim, including fillers, repetitions, false starts, and fragments. Preserve spellings, acronyms, names, internal punctuation, and standalone punctuation. "
        + "The supplied periods and capitalization may come from speech pauses and are unreliable. Remove false sentence breaks, including consecutive one-word fragments. If you remove a false sentence break, lowercase the next word only if it was capitalized because of that break. In English, always capitalize the pronoun I and its contractions, including mid-sentence. "
        + "Use a single plain hyphen (-) for abrupt cutoffs or self-interruptions. For a distinct aside, use one plain hyphen at each boundary. Attach each interruption mark as trailing punctuation on the preceding word. Preserve hyphens that belong to a word or fragment. Reserve quotation marks for quoted material. "
        + 'For example, words [[1,"Keep."],[2,"Going."]] become {"edits":[{"position":1,"leading":null,"trailing":"","initialCase":"keep"},{"position":2,"leading":null,"trailing":null,"initialCase":"lowercase"}]}. '
        + "Use syntax and meaning to identify complete thoughts across pauses. A pause or the edge of this batch does not by itself end a sentence.",
    });
    usage = reply.usage;
    let result;
    try {
      result = typeof reply.text === "string" ? JSON.parse(reply.text) : reply.text;
    } catch {
      throw Object.assign(new Error("Invalid model JSON"), { punctuationReason: "model_invalid_response" });
    }
    const edits = result?.edits;
    if (!Array.isArray(edits) || edits.some((edit) => !Number.isSafeInteger(edit?.position)
      || edit.position < 1 || edit.position > words.length || Object.keys(edit).length !== 4
      || (edit.leading !== null && typeof edit.leading !== "string")
      || (edit.trailing !== null && typeof edit.trailing !== "string") || !caseChanges.includes(edit.initialCase))
      || new Set(edits.map(({ position }) => position)).size !== edits.length) {
      throw Object.assign(new Error("Invalid model punctuation edits"), { punctuationReason: "model_invalid_response" });
    }
    ledger.append({ ...context, type: "model.response", phase: "end", status: "complete", actorType: "model",
      actorName: model, name: "Transcript punctuation received", payload });
    return edits.sort((a, b) => a.position - b.position);
  } catch (error) {
    usage ??= error.data?.usage;
    let reason = error.punctuationReason ?? "model_request_failed";
    if (error.code === "RUN_DEADLINE_EXCEEDED" || /request timed out/iu.test(error.message)) reason = "model_timeout";
    if (error.data?.incompleteDetails?.reason === "max_output_tokens") reason = "model_output_limit";
    const modelStatus = Number.isInteger(error.statusCode) ? error.statusCode : undefined;
    ledger.append({ ...context, type: "model.response", phase: "error", status: "error", actorType: "model",
      actorName: model, name: "Transcript punctuation request failed", payload: { ...payload, reason, modelStatus } });
    throw Object.assign(new Error("The model could not finish punctuating the transcript."), { punctuationReason: reason, modelStatus });
  } finally {
    if (usage) ledger.append({ ...context, type: "model.usage", status: "complete", actorType: "service",
      actorName: transport.displayName, name: "Transcript punctuation model usage", payload: { ...usage, ...payload } });
  }
}

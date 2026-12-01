import fs from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { flatObjectReferences, modelObjectIdentity } from "./object-references.mjs";

export const objectInputBindingsMetadataKey = "agent-slayer/object-input-bindings";
export const objectInputBindingsProtocol = "agent-slayer.object-input-bindings";
export const objectInputBindingsVersion = 1;
export const defaultObjectBindingRole = "subject";

const schema = JSON.parse(fs.readFileSync(
  new URL("../config/protocol-schemas/object-input-bindings.v1.schema.json", import.meta.url), "utf8",
));
const validateSchema = new Ajv2020({ allErrors: true }).compile(schema);

export function validateObjectInputBindings(value, { label = "tool" } = {}) {
  if (!validateSchema(value)) {
    const problem = validateSchema.errors?.[0];
    throw new Error(`${label} has invalid _meta["${objectInputBindingsMetadataKey}"]: ${problem?.instancePath || "/"} ${problem?.message}`);
  }
  const paths = value.bindings.map(({ path }) => path);
  if (new Set(paths).size !== paths.length) {
    throw new Error(`${label} object-input binding paths must be unique`);
  }
  return value;
}

function pointerSegments(path) {
  return path.slice(1).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function valuesAt(value, segments, index = 0) {
  if (index === segments.length) return [value];
  if (value == null) return [];
  const segment = segments[index];
  if (segment === "*") {
    const children = Array.isArray(value) ? value : Object.values(value);
    return children.flatMap((child) => valuesAt(child, segments, index + 1));
  }
  return valuesAt(value[segment], segments, index + 1);
}

function referencesFor(toolDefinition, objectType, selectedGroups, observedGroups) {
  const source = toolDefinition?.source;
  const artifactBridge = toolDefinition?.metadata?.["agent-slayer/artifactUpload"];
  const sourceMatches = (object) => object.source === source
    || (source === "local" && object.source.startsWith("native:"))
    || (artifactBridge && objectType === "files.file" && object.source === "native:files");
  const matching = (object) => object.type === objectType && sourceMatches(object);
  const selected = flatObjectReferences(selectedGroups).filter(matching);
  const observed = flatObjectReferences(observedGroups).filter(matching);
  return [...new Map([...selected, ...observed].map((object) => [object.ref, object])).values()];
}

function modelReferences(references, binding) {
  return references.flatMap((object) => {
    const identity = modelObjectIdentity(object);
    return [{
      object_type: object.type,
      source: object.source,
      ...(identity ?? {
        [binding.value]: object[binding.value],
        mention: object.display,
      }),
    }];
  });
}

function schemaAtPointer(root, segments) {
  let current = root;
  for (const segment of segments) {
    if (!current || typeof current !== "object") return null;
    if (segment === "*") current = current.items;
    else current = current.properties?.[segment];
  }
  return current ?? null;
}

export function constrainToolObjectInputs(toolDefinition, selectedGroups = [], observedGroups = []) {
  void selectedGroups;
  void observedGroups;
  // Bindings establish exact identity at the call boundary. They must not
  // rewrite the owning provider's callable schema or turn prior observations
  // into an artificial authorization allow-list.
  return toolDefinition;
}

export function objectInputBindingProblem({
  toolDefinition, argumentsObject, selectedGroups = [], observedGroups = [],
  completeGroups = [], exactSubjectGroups = [],
}) {
  const contract = toolDefinition?.metadata?.[objectInputBindingsMetadataKey];
  if (!contract) return null;
  for (const binding of contract.bindings) {
    const supplied = valuesAt(argumentsObject, pointerSegments(binding.path))
      .filter((value) => value !== undefined && value !== null);
    if (!supplied.length) continue;
    if (toolDefinition.annotations?.readOnlyHint !== true
      && (binding.role ?? defaultObjectBindingRole) === defaultObjectBindingRole) {
      const subjects = referencesFor(toolDefinition, binding.objectType, exactSubjectGroups, []);
      if (subjects.length) {
        const authorized = new Set(subjects.map((object) => object[binding.value]));
        if (supplied.some((value) => !authorized.has(value))) {
          return `${toolDefinition.name}${binding.path} must use the exact subjects selected for this request: ${JSON.stringify(modelReferences(subjects, binding))}`;
        }
      }
    }
    const references = referencesFor(
      toolDefinition, binding.objectType, selectedGroups, observedGroups,
    );
    const allowed = new Set(references.map((object) => object[binding.value]));
    const invalid = supplied.find((value) => !allowed.has(value));
    if (invalid === undefined) continue;
    if (!references.length && binding.allowUnbound === true) continue;
    if (!references.length) {
      return `${toolDefinition.name}${binding.path} requires a verified ${binding.objectType} binding from its owning read tool; ${JSON.stringify(invalid)} is not identified`;
    }
    const exact = modelReferences(references, binding);
    return `${toolDefinition.name}${binding.path} must use an exact verified ${binding.value} from the available ${binding.objectType} bindings: ${JSON.stringify(exact)}`;
  }

  for (const objectType of new Set(contract.bindings.map((binding) => binding.objectType))) {
    const bindings = contract.bindings.filter((binding) => binding.objectType === objectType);
    if (!bindings.some((binding) => pointerSegments(binding.path).includes("*"))) continue;
    const selectedReferences = referencesFor(toolDefinition, objectType, selectedGroups, []);
    const completeReferences = referencesFor(toolDefinition, objectType, completeGroups, []);
    if (!selectedReferences.length || !completeReferences.length) continue;
    const suppliedByBinding = bindings.map((binding) => ({
      binding,
      supplied: new Set(valuesAt(argumentsObject, pointerSegments(binding.path))
        .filter((value) => value !== undefined && value !== null)),
    }));
    if (!suppliedByBinding.some(({ supplied }) => supplied.size)) continue;
    const missing = completeReferences.filter((object) => !suppliedByBinding.some(
      ({ binding, supplied }) => supplied.has(object[binding.value]),
    ));
    if (missing.length) {
      const exact = modelReferences(missing, bindings[0]);
      const paths = bindings.map(({ path }) => path).join(", ");
      return `${toolDefinition.name} object inputs (${paths}) must include the complete explicit ${objectType} selection; missing values for ${JSON.stringify(exact)}`;
    }
  }
  return null;
}

export function objectInputBindingSchemaProblem(tool, declaredObjectTypes) {
  const contract = tool?._meta?.[objectInputBindingsMetadataKey];
  if (!contract) return null;
  for (const binding of contract.bindings) {
    if (!declaredObjectTypes.has(binding.objectType)) {
      return `${tool.name} binds ${binding.path} to undeclared object type ${binding.objectType}`;
    }
    if (!schemaAtPointer(tool.inputSchema, pointerSegments(binding.path))) {
      return `${tool.name} binds missing input schema path ${binding.path}`;
    }
  }
  return null;
}

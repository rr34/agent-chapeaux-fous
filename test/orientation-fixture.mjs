import { orientationOutputVersion } from "../src/common-sense-core.mjs";

export function orientationOutput({ actions, ...core }) {
  return {
    ...core,
    version: orientationOutputVersion,
    actions: actions.map(({
      instruction, targetRefs = [], targetSetRefs = [], relationshipSetRefs = [],
      unresolvedTargets = [], semanticRoles = [], mappings = [], outcomes = [],
    }) => ({
      instruction,
      targets: [
        ...targetRefs.map((ref) => ({ kind: "object", ref })),
        ...targetSetRefs.map((ref) => ({ kind: "object_set", ref })),
        ...relationshipSetRefs.map((ref) => ({ kind: "relationship_set", ref })),
        ...unresolvedTargets.map((target) => ({ ...target, kind: "unresolved" })),
      ],
      scope: [...semanticRoles, ...mappings, ...outcomes],
    })),
  };
}

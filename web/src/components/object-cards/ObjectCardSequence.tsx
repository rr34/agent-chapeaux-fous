import { sequencedTitle } from "../../../../src/sequence-title.mjs";
import { attributeValue, type ObjectCardModel } from "./types";

export function withSequencedTitle(object: ObjectCardModel) {
  const display = sequencedTitle(object.display, attributeValue(object, "Sequence"));
  return display === object.display ? object : {
    ...object,
    display,
    attributes: object.attributes?.filter(({ label }) => label !== "Sequence"),
  };
}

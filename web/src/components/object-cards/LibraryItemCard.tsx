import { SimpleObjectCard } from "./SimpleObjectCard";
import { withSequencedTitle } from "./ObjectCardSequence";
import type { ObjectCardProps } from "./types";

export function LibraryItemCard(props: ObjectCardProps) {
  return <SimpleObjectCard
    {...props}
    object={withSequencedTitle(props.object)}
    className={`library-item-card${props.className ? ` ${props.className}` : ""}`}
    actions={[...(props.onEdit ? [{ key: "edit", label: "Edit details", onClick: props.onEdit }] : []), ...(props.actions || [])]}
  />;
}

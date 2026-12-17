import { SimpleObjectCard } from "./SimpleObjectCard";
import { withSequencedTitle } from "./ObjectCardSequence";
import { StatusCycle } from "./StatusCycle";
import type { ComponentProps } from "react";
import type { ObjectCardProps } from "./types";

export function LibraryItemCard({ status, ...props }: ObjectCardProps & { status?: ComponentProps<typeof StatusCycle> }) {
  return <SimpleObjectCard
    {...props}
    object={withSequencedTitle(props.object)}
    badgeAccessory={status ? <StatusCycle {...status} /> : props.badgeAccessory}
    className={`library-item-card${props.className ? ` ${props.className}` : ""}`}
    actions={[...(props.onEdit ? [{ key: "edit", label: "Edit details", onClick: props.onEdit }] : []), ...(props.actions || [])]}
  />;
}

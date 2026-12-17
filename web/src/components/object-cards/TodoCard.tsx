import { SimpleObjectCard } from "./SimpleObjectCard";
import { withSequencedTitle } from "./ObjectCardSequence";
import { StatusCycle } from "./StatusCycle";
import { attributeValue, type ObjectCardProps } from "./types";

const todoStatusOptions = [
  ["todo", "To do"],
  ["complete", "Complete"],
  ["ignore", "Ignore"],
  ["archive", "Archive"],
  ["ai_suggested", "AI suggested"],
] as const;

export function TodoCard(props: ObjectCardProps) {
  const status = attributeValue(props.object, "Status") || props.object.badges?.[0] || "todo";
  const complete = status === "complete";
  const normalizedObject = {
    ...props.object,
    badges: props.onSaveStatus ? [] : [status.replaceAll("_", " ")],
    attributes: props.onSaveStatus
      ? props.object.attributes?.filter(({ label }) => label !== "Status")
      : props.object.attributes,
  };
  const object = withSequencedTitle(normalizedObject);
  const statusControl = props.onSaveStatus && <StatusCycle key={object.id}
    status={status} options={todoStatusOptions} onSave={props.onSaveStatus} disabled={props.busy} />;
  return <SimpleObjectCard
    {...props}
    object={object}
    className={`todo-card${complete ? " is-complete" : ""}${props.className ? ` ${props.className}` : ""}`}
    badgeAccessory={statusControl ?? props.badgeAccessory}
    compactDetails={statusControl ? <>{statusControl}{props.compactDetails}</> : props.compactDetails}
    actions={[...(props.onEdit ? [{ key: "edit", label: "Edit", onClick: props.onEdit }] : []), ...(props.actions || [])]}
  />;
}

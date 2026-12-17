import { SimpleObjectCard } from "./SimpleObjectCard";
import { attributeValue, type ObjectCardProps } from "./types";

export function ProfileFactCard({ object, ...props }: ObjectCardProps) {
  const factType = attributeValue(object, "Kind");
  return <SimpleObjectCard
    {...props}
    className={`profile-fact-card${props.className ? ` ${props.className}` : ""}`}
    object={{
      ...object,
      ...(factType ? {
        label: "",
        display: factType,
        body: object.display,
        attributes: object.attributes?.filter(({ label }) => label !== "Kind"),
      } : {}),
    }}
    compactDetails={factType ? <>
      <p className="first-class-object-body">{object.display}</p>
      {props.compactDetails}
    </> : props.compactDetails}
  />;
}

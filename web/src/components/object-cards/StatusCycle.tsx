import { useState } from "react";

export function StatusCycle({
  status, options, onSave, disabled,
}: {
  status: string;
  options: ReadonlyArray<readonly [value: string, label: string]>;
  onSave?: (status: string) => Promise<void>;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selected = draft ?? status;
  const index = options.findIndex(([value]) => value === selected);
  const label = options[index]?.[1] ?? selected.replaceAll("_", " ");
  const [next, nextLabel] = options[(index + 1) % options.length];

  if (!onSave || index < 0) return <span className="pill">{label}</span>;

  async function save() {
    if (!onSave || saving || disabled || selected === status) return;
    setSaving(true);
    setError("");
    try {
      await onSave(selected);
      setDraft(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the status.");
    } finally {
      setSaving(false);
    }
  }

  const action = `Change status from ${label} to ${nextLabel}`;
  return <>
    <span className="object-status-cycle">
      <button className="pill object-status-cycle-button" type="button" title={action} aria-label={action}
        disabled={saving || disabled} onClick={() => {
          setDraft(next === status ? null : next);
          setError("");
        }}>{label}</button>
      {selected !== status && <button className="first-class-object-action" type="button"
        aria-label={saving ? "Saving status" : `Save status as ${label}`}
        disabled={saving || disabled} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>}
    </span>
    {error && <span className="inline-error" role="alert">{error}</span>}
  </>;
}

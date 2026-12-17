import { useId, useState } from "react";

const hexColor = /^#?([0-9a-f]{6})$/i;

export function DirectorColorInput({ label, value, disabled, onChange }: {
  label: string; value: string; disabled?: boolean; onChange: (value: string) => void;
}) {
  const id = useId();
  const [entry, setEntry] = useState<string | null>(null);
  const invalid = entry != null && !hexColor.test(entry.trim());

  return <div className="director-color-field">
    <label htmlFor={id}>{label}</label>
    <div className="director-color-controls">
      <input type="color" aria-label={`Pick ${label.toLowerCase()}`} value={value} disabled={disabled}
        onChange={(event) => {
          setEntry(null);
          onChange(event.currentTarget.value);
        }} />
      <input id={id} type="text" value={entry ?? value.toUpperCase()} disabled={disabled}
        spellCheck={false} autoComplete="off" autoCapitalize="off" aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-help` : undefined}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setEntry(next);
          const hex = hexColor.exec(next.trim());
          if (hex) onChange(`#${hex[1].toLowerCase()}`);
        }}
        onBlur={() => setEntry(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (!invalid) event.currentTarget.blur();
          }
        }} />
    </div>
    {invalid && <small id={`${id}-help`} className="director-status-note">Enter six hex digits, such as #D9C3E5.</small>}
  </div>;
}

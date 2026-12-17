import { useState } from "react";
import { formatDirectorTime, parseDirectorTime } from "../director-time";

export function DirectorTimeInput({ milliseconds, minimum = 0, maximum = Infinity, disabled, onChange }: {
  milliseconds: number | null; minimum?: number; maximum?: number; disabled?: boolean; onChange: (value: number | null) => void;
}) {
  const [entry, setEntry] = useState<string | null>(null);
  return <input type="text" placeholder="0:00.000" disabled={disabled} value={entry ?? (milliseconds == null ? "" : formatDirectorTime(milliseconds))}
    onChange={(event) => {
      const value = event.currentTarget.value;
      const parsed = parseDirectorTime(value);
      setEntry(value);
      onChange(parsed >= minimum && parsed <= maximum ? parsed : null);
    }}
    onBlur={() => setEntry(null)}
    onKeyDown={(event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.currentTarget.blur();
      }
    }} />;
}

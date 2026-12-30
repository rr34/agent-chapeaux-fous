import { exportResolutions, sessionDimensions,
  type ExportResolution } from "../../../video/src/session-timeline.mjs";

const groups = [
  { orientation: "portrait", label: "Portrait", ratio: "2:3" },
  { orientation: "landscape", label: "Landscape", ratio: "3:2" },
] as const;
type Orientation = (typeof groups)[number]["orientation"];
const presets = new Map<string, { orientation: Orientation; resolution: ExportResolution }>(groups.flatMap(({ orientation }) => exportResolutions.map((resolution) =>
  [`${orientation}:${resolution}`, { orientation, resolution }] as const)));

export function DirectorRenderSizeSelect({ orientation, resolution, onChange, disabled, descriptionId }: {
  orientation: Orientation; resolution: ExportResolution;
  onChange: (orientation: Orientation, resolution: ExportResolution) => void;
  disabled?: boolean; descriptionId?: string;
}) {
  return <label>Render size
    <select value={`${orientation}:${resolution}`} disabled={disabled} aria-describedby={descriptionId}
      onChange={(event) => {
        const preset = presets.get(event.target.value);
        if (preset) onChange(preset.orientation, preset.resolution);
      }}>
      {groups.map(({ orientation, label, ratio }) => <optgroup key={orientation} label={label}>
        {exportResolutions.map((resolution) => {
          const { width, height } = sessionDimensions(orientation, resolution);
          return <option key={resolution} value={`${orientation}:${resolution}`}>
            {ratio} · {resolution}p · {width} × {height}
          </option>;
        })}
      </optgroup>)}
    </select>
  </label>;
}

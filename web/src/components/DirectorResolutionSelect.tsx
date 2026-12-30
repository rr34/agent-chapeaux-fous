import { exportResolutions, normalizeExportResolution, sessionDimensions,
  type ExportResolution } from "../../../video/src/session-timeline.mjs";

export function DirectorResolutionSelect({ orientation, value, onChange, disabled }: {
  orientation: "portrait" | "landscape"; value: ExportResolution; onChange: (resolution: ExportResolution) => void;
  disabled?: boolean;
}) {
  return <label>Render resolution
    <select value={value} disabled={disabled} onChange={(event) => onChange(normalizeExportResolution(Number(event.target.value)))}>
      {exportResolutions.map((resolution) => {
        const { width, height } = sessionDimensions(orientation, resolution);
        return <option key={resolution} value={resolution}>{resolution}p · {width} × {height}</option>;
      })}
    </select>
  </label>;
}

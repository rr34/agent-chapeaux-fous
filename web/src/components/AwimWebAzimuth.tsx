import {
  azimuthSources, changeAzimuthSource, compassGuesses, fieldNumber, parseReferenceOffset, referenceSideBearings,
  savedCompass, shapeLabels, type AwimPhotoFields, type AzimuthDraft,
} from "../../../mobile/src/awimAzimuth";

const directions = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const ticks = Array.from({ length: 36 }, (_, index) => index * 10);
const position = (angle: number, radius: number) => ({
  left: `${50 + radius * Math.sin(angle * Math.PI / 180)}%`,
  top: `${50 - radius * Math.cos(angle * Math.PI / 180)}%`,
});

function CompassRose({ fields, draft, onSelect, interactive }: {
  fields: AwimPhotoFields;
  draft: AzimuthDraft;
  onSelect: (bearing: number) => void;
  interactive: boolean;
}) {
  const reading = savedCompass(fields);
  const remembered = fieldNumber(draft.starting);
  const rotation = reading.heading ?? remembered ?? 0;
  const offset = draft.deferred ? null : parseReferenceOffset(draft.offset);
  const options = !interactive ? [] : draft.deferred ? compassGuesses
    : offset === null ? [] : referenceSideBearings(offset, draft.shape || "rectangle");
  const pivot = reading.pivot;
  const sweep = Math.min(Math.abs(pivot), 360);
  const angle = reading.deferred ? Math.abs(pivot) : reading.heading;
  if (angle === null && !interactive) return null;
  return <div className="awim-compass">
    <div className="awim-compass-ring" aria-hidden="true" />
    {ticks.map((bearing) => <i key={bearing} aria-hidden="true" className="awim-compass-tick"
      style={{ ...position(bearing - rotation, 38), height: bearing % 30 ? 4 : 8, rotate: `${bearing - rotation}deg` }} />)}
    {reading.startingBearing !== null && <>
      <div aria-hidden="true" className="awim-compass-slice"
        style={{ background: `conic-gradient(from ${pivot > 0 ? -sweep : 0}deg, var(--awim-pivot-fill) ${sweep}deg, transparent 0)` }} />
      {[0, -pivot].map((bearing, index) => <div key={index} aria-hidden="true" className="awim-compass-ray-wrap"
        style={{ rotate: `${bearing}deg` }}><i className="awim-compass-ray" /></div>)}
    </>}
    {(!draft.deferred || !options.length) && directions.map((direction, index) => <span
      key={direction} aria-hidden="true" className="awim-compass-direction"
      style={position(index * 45 - rotation, options.length ? 30 : 44)}>{direction}</span>)}
    {options.map((bearing) => <button key={bearing} type="button" className="awim-compass-choice"
      style={position(bearing - rotation, 41)} aria-pressed={bearing === (reading.startingBearing ?? remembered)}
      aria-label={`${draft.deferred ? "Guess" : "Snap to"} ${bearing} degrees`} onClick={() => onSelect(bearing)}>
      {draft.deferred ? directions[bearing / 45] : `${bearing}°`}
    </button>)}
    <div className="awim-compass-center" aria-label={angle === null ? undefined
      : `${reading.deferred ? "Pivot angle" : "Azimuth"} ${angle} degrees${reading.startingBearing === null
        ? "" : `, starting azimuth ${reading.startingBearing} degrees, pivot ${Math.abs(pivot)} degrees${pivot ? pivot < 0 ? " left" : " right" : ""}`}`}>
      <strong>{angle === null ? "—" : `${angle}°`}</strong>
      <span>{reading.deferred ? "Pivot angle" : "Azimuth"}</span>
    </div>
  </div>;
}

export function AwimWebAzimuth({ draft, update, fields, disabled }: {
  draft: AzimuthDraft;
  update: (draft: AzimuthDraft) => void;
  fields: AwimPhotoFields;
  disabled: boolean;
}) {
  const pivoting = draft.source === "pivot_from_ref_obj";
  const usesPoints = pivoting || draft.source === "camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong";
  return <section className="awim-stack awim-azimuth">
    <h4>Azimuth</h4>
    <label>Azimuth source
      <select value={draft.source} disabled={disabled}
        onChange={(event) => update(changeAzimuthSource(draft, event.target.value as AzimuthDraft["source"]))}>
        <option value="">—</option>
        {Object.entries(azimuthSources).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    {pivoting && <>
      <h5>Step 1 · Reference object details</h5>
      <div className="awim-reference-row">
        <label>Name<input value={draft.name} disabled={disabled} maxLength={100}
          onChange={(event) => update({ ...draft, name: event.target.value })} /></label>
        <label>Shape<select disabled={disabled} value={draft.shape || "rectangle"}
          onChange={(event) => update({ ...draft, shape: event.target.value as AzimuthDraft["shape"] })}>
          {Object.entries(shapeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Offset (°)<input type="number" min={-360} max={360} step="any" value={draft.deferred ? "" : draft.offset}
          disabled={disabled || draft.deferred} onChange={(event) => update({ ...draft, offset: event.target.value })} /></label>
      </div>
    </>}
    {usesPoints && <div className="awim-fields">
      {draft.points.map((point, index) => <label key={index}>
        {pivoting ? `Lat, Long ${index + 1}` : index === 0 ? "Camera latitude, longitude" : "Reference point latitude, longitude"}
        <input value={point} disabled={disabled} spellCheck={false} onChange={(event) =>
          update({ ...draft, points: index === 0 ? [event.target.value, draft.points[1]] : [draft.points[0], event.target.value] })} />
      </label>)}
    </div>}
    {pivoting ? <>
      <h5>Steps 2–3 · Snap and Pivot</h5>
      <div className="awim-actions">
        <button type="button" disabled={disabled} aria-pressed={draft.deferred}
          onClick={() => update({ ...draft, deferred: !draft.deferred })}>
          {draft.deferred ? "Ref azimuth unknown: defer snap" : "Ref azimuth known: snap now"}
        </button>
      </div>
      <div className="awim-reference-row">
        <label>Pivot direction<select value={draft.direction} disabled={disabled}
          onChange={(event) => update({ ...draft, direction: event.target.value as AzimuthDraft["direction"] })}>
          <option value="">—</option><option value="left">Left</option><option value="right">Right</option>
        </select></label>
        <label>Before pivot (°)<input type="number" step="any" value={draft.before} disabled={disabled}
          onChange={(event) => update({ ...draft, before: event.target.value })} /></label>
        <label>After pivot (°)<input type="number" step="any" value={draft.after} disabled={disabled}
          onChange={(event) => update({ ...draft, after: event.target.value })} /></label>
      </div>
      <label>{draft.deferred ? "Guess starting azimuth (°)" : "Snap to starting azimuth (°)"}
        <input type="number" min={0} max={360} step="any" value={draft.starting} disabled={disabled}
          onChange={(event) => update({ ...draft, starting: event.target.value })} />
      </label>
    </> : <label>Known photo azimuth (°)
      <input type="number" min={0} max={360} step="any" value={draft.direct} disabled={disabled}
        onChange={(event) => update({ ...draft, direct: event.target.value })} />
    </label>}
    <CompassRose fields={fields} draft={draft} interactive={pivoting && !disabled}
      onSelect={(bearing) => update({ ...draft, starting: String(bearing), before: draft.before || "0",
        after: draft.after || "0", direction: draft.direction || "right" })} />
  </section>;
}

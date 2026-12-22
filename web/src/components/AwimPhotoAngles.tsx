import { useEffect, useState } from "react";
import { api } from "../api";
import { AwimGridAngle } from "./AwimGridAngle";

type AzArt = [azimuth: number, artifae: number];
type GridPoint = { x: number; y: number; azArt: AzArt };
type AnglePreview = { center: AzArt; grid: GridPoint[] };

const angleLabel = ([azimuth, artifae]: AzArt) =>
  `Azimuth ${azimuth.toFixed(2)}° · Artifae ${artifae.toFixed(2)}°`;

export function AwimPhotoAngles({ photoPath, file, calibrationId, unavailable, finalized }: {
  photoPath: string;
  file: { fileId?: number; filename: string; storageKey?: string };
  calibrationId: number | null;
  unavailable: string;
  finalized: boolean;
}) {
  const [preview, setPreview] = useState<AnglePreview | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [imageLoaded, setImageLoaded] = useState(false);
  const { fileId, storageKey } = file;

  useEffect(() => {
    if (!calibrationId || finalized) return;
    const request = new AbortController();
    setLoading(true);
    setError("");
    void api<AnglePreview>(`/api/awim${photoPath}/${storageKey ? "transparency-angles" : "preview-angles"}`, {
      method: "POST", signal: request.signal, body: JSON.stringify({ fileId, calibrationId }),
    }).then((result) => {
      if (!request.signal.aborted) setPreview(result);
    }).catch((failure: unknown) => {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [calibrationId, fileId, storageKey, finalized, photoPath, retry]);

  const visible = unavailable ? null : preview;
  const grid = showGrid ? visible?.grid : undefined;
  const artifae = grid?.map(({ azArt }) => azArt[1]) ?? [];
  return <div className="awim-stack">
    {visible && <label className="awim-check"><input type="checkbox" checked={showGrid}
      onChange={(event) => setShowGrid(event.target.checked)} /> Show azimuth and artifae grid</label>}
    <div className={grid ? "awim-photo-angle-viewport has-grid" : "awim-photo-angle-viewport"}>
      <div className="awim-photo-angle-frame">
        <img src={storageKey ? `/api/awim${photoPath}/transparency` : `/api/files/${fileId}/preview`} alt={file.filename}
          onLoad={() => setImageLoaded(true)} onError={() => setImageLoaded(false)} />
        {imageLoaded && <div className={grid ? "awim-photo-angle-overlay has-grid" : "awim-photo-angle-overlay"}>
          {grid?.map(({ x, y, azArt }, index) => (x !== 0.5 || y !== 0.5) &&
            <AwimGridAngle key={index} x={x} y={y} angles={azArt} axes={["Az", "Art"]} title={angleLabel(azArt)} />)}
          <span className="awim-photo-crosshair" aria-hidden="true" />
          {visible && <span className="awim-photo-angle-label">{angleLabel(visible.center)}</span>}
        </div>}
      </div>
    </div>
    {visible && !imageLoaded && <p><strong>Photo center</strong> {angleLabel(visible.center)}</p>}
    {!finalized && unavailable && <p className="awim-muted">{unavailable}</p>}
    {!finalized && !unavailable && loading && <p role="status">Calculating photo angles…</p>}
    {!finalized && !unavailable && error && <div className="awim-actions">
      <p role="alert" className="awim-error">{error}</p>
      <button type="button" onClick={() => setRetry((previous) => previous + 1)}>Retry angle preview</button>
    </div>}
    {artifae.length > 0 && <p>Sampled artifae {Math.min(...artifae).toFixed(2)}° to {Math.max(...artifae).toFixed(2)}°</p>}
  </div>;
}

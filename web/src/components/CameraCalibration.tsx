import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "../api";
import { uploadStoredSource } from "../r2-multipart";

type Pair = [number, number];
const arrowNudge = new Map<string, Pair>([
  ["ArrowLeft", [-1, 0]], ["ArrowRight", [1, 0]], ["ArrowUp", [0, -1]], ["ArrowDown", [0, 1]],
]);

type Quadrant = "LB" | "LT" | "RB" | "RT";
type Point = { boardCm: Pair; pixel: Pair | null };
type Fit = { calibrationId: number | null; awimTag: Record<string, unknown>; projectedPoints: Array<Pair | null> };
export type SavedCalibration = {
  calibrationId: number; cameraName: string; lensName: string;
  focalLengthMm: number; imageWidth: number; imageHeight: number;
};

function physicalPosition([x, y]: Pair) {
  return [
    x && Math.abs(x) + " cm " + (x < 0 ? "left" : "right"),
    y && Math.abs(y) + " cm " + (y < 0 ? "down" : "up"),
  ].filter(Boolean).join(", ") || "Board center";
}

function distance(value: number) {
  return Number(value.toPrecision(12));
}

function downloadJson(filename: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CameraCalibration({ onSaved }: { onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [fileId, setFileId] = useState<number | null>(null);
  const [url, setUrl] = useState("");
  const [imageSize, setImageSize] = useState<Pair | null>(null);
  const [cameraName, setCameraName] = useState("");
  const [lensName, setLensName] = useState("");
  const [focal, setFocal] = useState("");
  const [cameraDistance, setCameraDistance] = useState("");
  const [quadrant, setQuadrant] = useState<Quadrant>("LB");
  const [spacingX, setSpacingX] = useState("20");
  const [spacingY, setSpacingY] = useState("20");
  const [target, setTarget] = useState<Pair | null>(null);
  const [points, setPoints] = useState<Point[]>([]);
  const [column, setColumn] = useState("0");
  const [row, setRow] = useState("0");
  const [editing, setEditing] = useState<number | "target" | null>(null);
  const [crop, setCrop] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(false);
  const [cursor, setCursor] = useState<Pair | null>(null);
  const [aim, setAim] = useState<Pair | null>(null);
  const keyboardHelpId = useId();
  const [fit, setFit] = useState<Fit | null>(null);
  const [showFit, setShowFit] = useState(true);
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState("");
  const saveRequestId = useRef<string | null>(null);
  const inFlight = useRef(false);
  const abort = useRef(new AbortController());
  const imageRef = useRef<HTMLImageElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!file) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  const xSign = quadrant[0] === "L" ? -1 : 1;
  const ySign = quadrant[1] === "B" ? -1 : 1;
  const validDistance = (value: string) => value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
  const validSpacing = Number.isFinite(Number(spacingX)) && Number(spacingX) > 0
    && Number.isFinite(Number(spacingY)) && Number(spacingY) > 0;
  const candidate: Pair = [distance(Number(column)) * xSign, distance(Number(row)) * ySign];
  const coordinateReady = validDistance(column) && validDistance(row) && candidate.some(Boolean)
    && !points.some(({ boardCm }) => boardCm[0] === candidate[0] && boardCm[1] === candidate[1]);
  const current = typeof editing === "number" ? points[editing]?.boardCm : candidate;
  const canRecord = !pan && !busy && validSpacing && (!target || editing !== null || coordinateReady);
  const measurements = imageSize && target && {
    version: 1, cameraName: cameraName.trim(), lensName: lensName.trim(), focalLengthMm: Number(focal),
    distanceCm: Number(cameraDistance), quadrant, imageSize, targetPixel: target, points,
  };
  const canFit = measurements && measurements.cameraName && measurements.lensName
    && Number.isFinite(measurements.focalLengthMm) && measurements.focalLengthMm > 0
    && Number.isFinite(measurements.distanceCm) && measurements.distanceCm > 0
    && points.filter((point) => point.pixel).length >= 9;

  function clearFit() {
    saveRequestId.current = null;
    setFit(null);
    setFailure("");
  }

  function choosePhoto(next: File) {
    if (!/\.jpe?g$/iu.test(next.name) || next.size > 100 * 1024 ** 2 || !next.size) {
      setFailure("Choose a JPG up to 100 MiB.");
      return;
    }
    clearFit();
    setFile(next);
    setFileId(null);
    setImageSize(null);
    setTarget(null);
    setPoints([]);
    setEditing(null);
    setColumn("0");
    setRow("0");
    setCrop(false);
    setZoom(1);
    setPan(false);
    setCursor(null);
    setAim(null);
  }

  function pixelAt(event: PointerEvent): Pair | null {
    const bounds = imageRef.current?.getBoundingClientRect();
    if (!bounds || !imageSize || !bounds.width || !bounds.height) return null;
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    return [Math.round((x * imageSize[0] - 0.5) * 10) / 10, Math.round((y * imageSize[1] - 0.5) * 10) / 10];
  }

  function record(pixel: Pair | null) {
    if (!canRecord) return;
    if (!target || editing === "target") {
      if (!pixel) return;
      if (!target) setColumn(spacingX);
      setTarget(pixel);
    } else if (typeof editing === "number") {
      setPoints(points.map((point, index) => index === editing ? { ...point, pixel } : point));
    } else {
      setPoints([...points, { boardCm: candidate, pixel }]);
      setColumn(String(distance(Number(column) + Number(spacingX))));
    }
    setEditing(null);
    setAim(null);
    clearFit();
  }

  function back() {
    if (editing !== null) {
      setEditing(null);
      return;
    }
    const last = points.at(-1);
    if (last) {
      setPoints(points.slice(0, -1));
      setColumn(String(Math.abs(last.boardCm[0])));
      setRow(String(Math.abs(last.boardCm[1])));
    } else {
      setTarget(null);
      setCrop(false);
    }
    clearFit();
  }

  async function generate(save: boolean) {
    if (!canFit || !file || !measurements || inFlight.current || (save && (!fit || fit.calibrationId))) return;
    inFlight.current = true;
    setFailure("");
    setBusy(save ? "Saving calibration…" : "Generating calibration…");
    const signal = abort.current.signal;
    try {
      let stored = fileId;
      if (!stored) {
        const result = await uploadStoredSource(file, "awim-photo", {
          signal,
          onProgress: (sent, total) => setBusy("Uploading calibration JPG… " + Math.round(sent / total * 100) + "%"),
        });
        stored = result.fileId;
        setFileId(stored);
        setBusy("Generating calibration…");
      }
      if (save) saveRequestId.current ??= crypto.randomUUID();
      const path = save ? saveRequestId.current : "fit";
      const result = await api<Fit>("/api/awim/calibrations/" + path, {
        method: save ? "PUT" : "POST", signal, body: JSON.stringify({ fileId: stored, measurements }),
      });
      setFit(result);
      if (save) onSaved();
    } catch (error) {
      if (!signal.aborted) setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current = false;
      setBusy("");
    }
  }

  const [width, height] = imageSize ?? [1, 1];
  const left = crop && target && xSign > 0 ? Math.max(0, target[0] - width * 0.06) : 0;
  const right = crop && target && xSign < 0 ? Math.min(width, target[0] + width * 0.06) : width;
  const top = crop && target && ySign < 0 ? Math.max(0, target[1] - height * 0.06) : 0;
  const bottom = crop && target && ySign > 0 ? Math.min(height, target[1] + height * 0.06) : height;
  const visibleWidth = right - left;
  const visibleHeight = bottom - top;
  const markPosition = ([x, y]: Pair) => ({
    left: (x + 0.5 - left) / visibleWidth * 100 + "%",
    top: (y + 0.5 - top) / visibleHeight * 100 + "%",
  });

  const loupePoint = aim ?? cursor;

  function aimWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!imageSize || pan || event.altKey || event.ctrlKey || event.metaKey) return;
    const direction = arrowNudge.get(event.key);
    if (direction) {
      event.preventDefault();
      if (!canRecord) return;
      const previous = editing === "target" ? target : typeof editing === "number" ? points[editing]?.pixel : null;
      const start = cursor ?? previous ?? [(left + right - 1) / 2, (top + bottom - 1) / 2];
      const step = event.shiftKey ? 1 : 10;
      setAim((currentAim) => {
        const [x, y] = currentAim ?? start;
        return [
          Math.max(-0.5, Math.min(width - 0.5, Math.round((x + direction[0] * step) * 10) / 10)),
          Math.max(-0.5, Math.min(height - 0.5, Math.round((y + direction[1] * step) * 10) / 10)),
        ];
      });
    } else if (event.key === "Enter" && canRecord && loupePoint) {
      event.preventDefault();
      if (event.repeat) return;
      record(loupePoint);
      setCursor(null);
    } else if (event.key === "Escape" && aim) {
      event.preventDefault();
      setAim(null);
    }
  }

  return <section className="awim-panel awim-stack" aria-busy={Boolean(busy)}>
    <h2>Camera Calibration</h2>
    <label>Calibration JPG<input type="file" accept=".jpg,.jpeg,image/jpeg" disabled={!!busy}
      onChange={(event) => { const next = event.target.files?.[0]; if (next) choosePhoto(next); event.target.value = ""; }} /></label>
    {file && <div className="awim-stack">
      <span>{file.name}{imageSize && " · " + width + " × " + height}</span>
      <div className="awim-fields">
        <label>Camera<input maxLength={100} value={cameraName} disabled={!!busy}
          onChange={(event) => { setCameraName(event.target.value); clearFit(); }} /></label>
        <label>Lens<input maxLength={100} value={lensName} disabled={!!busy}
          onChange={(event) => { setLensName(event.target.value); clearFit(); }} /></label>
        <label>Focal length (mm)<input type="number" min="0" step="any" value={focal} disabled={!!busy}
          onChange={(event) => { setFocal(event.target.value); clearFit(); }} /></label>
        <label>Camera to board (cm)<input type="number" min="0" step="any" value={cameraDistance} disabled={!!busy}
          onChange={(event) => { setCameraDistance(event.target.value); clearFit(); }} /></label>
        <label>Grid quadrant<select value={quadrant} disabled={!!target || !!busy}
          onChange={(event) => setQuadrant(event.target.value as Quadrant)}>
          <option value="LB">Bottom left</option><option value="RB">Bottom right</option>
          <option value="LT">Top left</option><option value="RT">Top right</option>
        </select></label>
        <label>Grid width (cm)<input type="number" min="0" step="any" value={spacingX} disabled={!!busy}
          onChange={(event) => setSpacingX(event.target.value)} /></label>
        <label>Grid height (cm)<input type="number" min="0" step="any" value={spacingY} disabled={!!busy}
          onChange={(event) => setSpacingY(event.target.value)} /></label>
      </div>
      <div className="awim-actions">
        <button type="button" disabled={!target} aria-pressed={crop}
          onClick={() => { setCrop(!crop); setZoom(1); viewport.current?.scrollTo(0, 0); }}>Quadrant view</button>
        <label>Zoom <select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
          <option value={1}>Fit</option><option value={1.5}>150%</option><option value={2}>200%</option>
          <option value={3}>300%</option><option value={4}>400%</option>
        </select></label>
        <button type="button" aria-pressed={pan} onClick={() => { setPan(!pan); setCursor(null); setAim(null); }}>Pan</button>
      </div>
      {imageSize && <>
        <strong aria-live="polite">{!target || editing === "target" ? "Click the board center"
          : coordinateReady || editing !== null ? "Click " + physicalPosition(current) : "Enter an unused grid position"}</strong>
        {target && <div className="awim-actions">
          <label>Column distance (cm {xSign < 0 ? "left" : "right"})
            <input type="number" min="0" step="any" value={column} disabled={!!busy || editing !== null}
              onChange={(event) => setColumn(event.target.value)} /></label>
          <label>Row distance (cm {ySign < 0 ? "down" : "up"})
            <input type="number" min="0" step="any" value={row} disabled={!!busy || editing !== null}
              onChange={(event) => setRow(event.target.value)} /></label>
        </div>}
        {target && <div className="awim-actions">
          <button type="button" disabled={!!busy} onClick={back}>{editing === null ? "Back" : "Cancel re-click"}</button>
          <button type="button" disabled={!!busy || editing !== null}
            onClick={() => setEditing(points.length ? points.length - 1 : "target")}>Re-click last</button>
          <button type="button" disabled={!!busy || pan || editing === "target" || editing === null && !coordinateReady}
            onClick={() => record(null)}>Skip point</button>
          <button type="button" disabled={!!busy || editing !== null || !validDistance(row) || !validSpacing}
            onClick={() => { setColumn("0"); setRow(String(distance(Number(row) + Number(spacingY)))); }}>Next row</button>
        </div>}
      </>}
      {imageSize && <p className="awim-muted" id={keyboardHelpId}>
        Hover over the photo or Tab to it. Use arrow keys to nudge 10 image pixels, Shift + arrows for 1 pixel,
        and Enter to mark the point. Esc returns to the mouse.
      </p>}
      <div className="awim-calibration-photo">
        <div ref={viewport} className={"awim-calibration-viewport" + (pan ? " is-panning" : "")}
          tabIndex={imageSize ? 0 : -1} role="group" aria-label="Calibration photo"
          aria-describedby={imageSize ? keyboardHelpId : undefined}
          onKeyDown={aimWithKeyboard}
          onBlur={() => setAim(null)}
          onPointerEnter={(event) => {
            if (imageSize && !pan && event.pointerType === "mouse") event.currentTarget.focus({ preventScroll: true });
          }}
          onPointerDown={(event) => {
            if (!pan) {
              if (event.target === imageRef.current && event.button === 0) event.currentTarget.focus({ preventScroll: true });
              return;
            }
            const box = event.currentTarget;
            drag.current = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
            box.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current) {
              const start = drag.current;
              event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
            } else if (!pan && event.pointerType !== "touch") setCursor(pixelAt(event));
          }}
          onPointerUp={(event) => {
            if (drag.current) { drag.current = null; return; }
            if (event.button === 0 && event.target === imageRef.current) {
              const pixel = pixelAt(event);
              if (pixel) record(pixel);
            }
          }}
          onPointerCancel={() => { drag.current = null; }}
          onPointerLeave={() => setCursor(null)}>
          <div className="awim-calibration-stage" style={{ width: zoom * 100 + "%", aspectRatio: visibleWidth / visibleHeight }}>
            {url && <img ref={imageRef} src={url} alt="Calibration grid" draggable={false}
              onLoad={(event) => setImageSize([event.currentTarget.naturalWidth, event.currentTarget.naturalHeight])}
              onError={() => setFailure("The JPG could not be opened.")}
              style={imageSize ? {
                width: width / visibleWidth * 100 + "%", height: height / visibleHeight * 100 + "%",
                left: -left / visibleWidth * 100 + "%", top: -top / visibleHeight * 100 + "%",
              } : undefined} />}
            {target && <span className="awim-calibration-mark is-origin" style={markPosition(target)}><b>0 cm</b></span>}
            {points.map(({ boardCm, pixel }, index) => pixel && <span key={index}
              className={"awim-calibration-mark" + (editing === index ? " is-editing" : "")} style={markPosition(pixel)}>
              {boardCm[0] === 0 && <b>{physicalPosition(boardCm)}</b>}
            </span>)}
            {showFit && fit?.projectedPoints.map((pixel, index) => pixel && <span key={index}
              className="awim-calibration-mark is-fit" style={markPosition(pixel)} />)}
            {aim && <span aria-hidden="true" className="awim-calibration-mark is-aim" style={markPosition(aim)} />}
          </div>
        </div>
        {loupePoint && imageSize && <div className="awim-calibration-loupe" aria-hidden="true" style={{
          backgroundImage: 'url("' + url + '")', backgroundSize: width * 3 + "px " + height * 3 + "px",
          backgroundPosition: (67 - (loupePoint[0] + 0.5) * 3) + "px " + (67 - (loupePoint[1] + 0.5) * 3) + "px",
        }} />}
      </div>
      {imageSize && <>
        <p className="awim-muted">Mark two or more points on each axis and a neighbor beside each far axis point for alignment.</p>
        {points.length > 0 && <details>
          <summary>{points.filter((point) => point.pixel).length} points marked</summary>
          <ol>{points.map((point, index) => <li key={index}>
            <button type="button" disabled={!!busy} onClick={() => setEditing(index)}>{physicalPosition(point.boardCm)}</button>
            {!point.pixel && " · Skipped"}
          </li>)}</ol>
        </details>}
        <div className="awim-actions">
          <button type="button" className="awim-primary" disabled={!canFit || !!busy || editing !== null}
            onClick={() => { void generate(false); }}>Generate calibration</button>
          {measurements && <button type="button" onClick={() => downloadJson("calibration-measurements.json", measurements)}>Download measurements</button>}
        </div>
      </>}
      {fit && <div className="awim-actions">
        <label className="awim-check"><input type="checkbox" checked={showFit} onChange={(event) => setShowFit(event.target.checked)} /> Show fitted positions in orange</label>
        <span role="status">{fit.calibrationId ? "Calibration saved" : "Calibration generated for " + width + " × " + height}</span>
        <button type="button" onClick={() => downloadJson("camera-awim.json", fit.awimTag)}>Download AWIM tag</button>
        {!fit.calibrationId && <button type="button" disabled={!!busy || editing !== null}
          onClick={() => { void generate(true); }}>Save calibration</button>}
      </div>}
    </div>}
    {busy && <p role="status">{busy}</p>}
    {failure && <p role="alert" className="awim-error">{failure}</p>}
  </section>;
}

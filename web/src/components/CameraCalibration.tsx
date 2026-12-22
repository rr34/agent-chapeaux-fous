import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "../api";
import { AwimGridAngle } from "./AwimGridAngle";

type Pair = [number, number];
const arrowNudge = new Map<string, Pair>([
  ["ArrowLeft", [-1, 0]], ["ArrowRight", [1, 0]], ["ArrowUp", [0, -1]], ["ArrowDown", [0, 1]],
]);

type Quadrant = "LB" | "LT" | "RB" | "RT";
type Point = { boardCm: Pair; pixel: Pair | null };
type Measurements = {
  version: number; cameraName: string; lensName: string; focalLengthMm: number;
  distanceCm: number; quadrant: Quadrant; imageSize: Pair; targetPixel: Pair; points: Point[];
};
type CalibrationDetail = {
  calibrationId: number; fileId: number | null; filename: string; measurements: Measurements; awimTag: Record<string, unknown>;
  storedInAwim?: boolean; transferFileId?: number | null;
};
type Fit = { calibrationId: number | null; awimTag: Record<string, unknown>; projectedPoints: Array<Pair | null> };
type GridPoint = { index: number; pixel: Pair; angles: Pair; pixelSizes: Pair | null; label: string };

function numericPair(value: unknown): Pair | null {
  return Array.isArray(value) && value.length === 2 && value.every((entry) => Number.isFinite(entry))
    ? [value[0], value[1]] : null;
}

function readAngleGrid(tag: Fit["awimTag"] | undefined): GridPoint[] {
  if (!tag) return [];
  const refPixel = numericPair(tag["awim Ref Pixel"]);
  const offsets = tag["awim Grid Pixels"];
  const angles = tag["awim Grid Angles"];
  const pixelSizes = tag["awim Grid Pixel Sizes"];
  if (!refPixel || !Array.isArray(offsets) || !Array.isArray(angles)) return [];

  return offsets.flatMap((value, index) => {
    const offset = numericPair(value);
    const pointAngles = numericPair(angles[index]);
    if (!offset || !pointAngles) return [];
    // AWIM grid pixels are relative to the reference pixel, with positive Y up.
    const pixel: Pair = [refPixel[0] + offset[0], refPixel[1] - offset[1]];
    const label = offset[0] === 0 && offset[1] === 0
      ? "Center" : `X ${pixel[0].toFixed(1)} px, Y ${pixel[1].toFixed(1)} px`;
    return [{ index, pixel, angles: pointAngles, label,
      pixelSizes: Array.isArray(pixelSizes) ? numericPair(pixelSizes[index]) : null }];
  });
}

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

export function CameraCalibration({ calibrations, onSaved }: { calibrations: SavedCalibration[]; onSaved: () => void }) {
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState<CalibrationDetail | null>(null);
  const [failure, setFailure] = useState("");
  const [moving, setMoving] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void api<CalibrationDetail>("/api/awim/calibrations/" + selected, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setDetail(result); })
      .catch((error) => { if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : String(error)); });
    return () => controller.abort();
  }, [selected]);

  return <section className="awim-panel awim-stack">
    <h2>Camera Calibration</h2>
    {calibrations.length > 0 && <label>Calibration
      <select aria-label="Calibration" value={selected} disabled={moving} onChange={(event) => {
        setDetail(null);
        setFailure("");
        setNotice("");
        setSelected(event.target.value);
      }}>
        <option value="">Calibration editor</option>
        {calibrations.map((item) => <option key={item.calibrationId} value={item.calibrationId}>
          {item.cameraName} · {item.lensName} · {item.focalLengthMm} mm · {item.imageWidth} × {item.imageHeight} · #{item.calibrationId}
        </option>)}
      </select>
    </label>}
    <div hidden={Boolean(selected)}><CalibrationWorkspace onSaved={onSaved} /></div>
    {selected && (detail
      ? <>
        {(detail.transferFileId || detail.fileId) && <button type="button" disabled={moving} onClick={async () => {
          setMoving(true);
          setFailure("");
          setNotice("");
          try {
            const result = await api<{ photo: CalibrationDetail; removed: boolean }>(`/api/awim/calibrations/${detail.calibrationId}/image-transfer`, {
              method: "POST", body: JSON.stringify({ fileId: detail.transferFileId ?? detail.fileId }),
            });
            setDetail(result.photo);
            setNotice(result.removed ? "Calibration JPEG moved to AWIM." : "Calibration JPEG copied to AWIM. Another AWIM record still uses the Agent copy.");
          } catch (error) {
            setFailure(error instanceof Error ? error.message : String(error));
          } finally {
            setMoving(false);
          }
        }}>Move calibration JPEG from Agent to AWIM</button>}
        {failure && <p role="alert" className="awim-error">{failure}</p>}
        {notice && <p role="status">{notice}</p>}
        <CalibrationWorkspace key={`${detail.calibrationId}:${!!detail.storedInAwim}`} saved={detail} onSaved={onSaved} />
      </>
      : failure ? <p role="alert" className="awim-error">{failure}</p> : <p role="status">Opening saved calibration…</p>)}
  </section>;
}

function CalibrationWorkspace({ onSaved, saved }: { onSaved: () => void; saved?: CalibrationDetail }) {
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState(saved
    ? saved.storedInAwim ? `/api/awim/calibrations/${saved.calibrationId}/image` : `/api/files/${saved.fileId}/preview`
    : "");
  const [imageSize, setImageSize] = useState<Pair | null>(null);
  const [cameraName, setCameraName] = useState("");
  const [lensName, setLensName] = useState("");
  const [focal, setFocal] = useState("");
  const [cameraDistance, setCameraDistance] = useState("");
  const [quadrant, setQuadrant] = useState<Quadrant>(saved?.measurements.quadrant ?? "LB");
  const [spacingX, setSpacingX] = useState("20");
  const [spacingY, setSpacingY] = useState("20");
  const [target, setTarget] = useState<Pair | null>(saved?.measurements.targetPixel ?? null);
  const [points, setPoints] = useState<Point[]>(saved?.measurements.points ?? []);
  const [column, setColumn] = useState("0");
  const [row, setRow] = useState("0");
  const [editing, setEditing] = useState<number | "target" | null>(null);
  const [crop, setCrop] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(false);
  const [cursor, setCursor] = useState<Pair | null>(null);
  const [aim, setAim] = useState<Pair | null>(null);
  const keyboardHelpId = useId();
  const [fit, setFit] = useState<Fit | null>(saved ? {
    calibrationId: saved.calibrationId, awimTag: saved.awimTag, projectedPoints: [],
  } : null);
  const [showFit, setShowFit] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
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
  const canRecord = !saved && !pan && !busy && validSpacing && (!target || editing !== null || coordinateReady);
  const measurements: Measurements | null = saved?.measurements ?? (imageSize && target && {
    version: 1, cameraName: cameraName.trim(), lensName: lensName.trim(), focalLengthMm: Number(focal),
    distanceCm: Number(cameraDistance), quadrant, imageSize, targetPixel: target, points,
  });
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
      if (save) saveRequestId.current ??= crypto.randomUUID();
      const path = save ? saveRequestId.current : "fit";
      const body = new FormData();
      body.set("image", file);
      body.set("measurements", JSON.stringify(measurements));
      const result = await api<Fit>("/api/awim/calibrations/" + path + "-upload", {
        method: save ? "PUT" : "POST", signal, body,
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
  const angleGrid = useMemo(() => readAngleGrid(fit?.awimTag), [fit?.awimTag]);
  const gridVisible = showGrid && angleGrid.length > 0;
  const coverageDenominator = fit?.awimTag["awim Image Field of View Fraction"];
  const coverage = typeof coverageDenominator === "number" && Number.isFinite(coverageDenominator)
    && coverageDenominator > 0 ? coverageDenominator : null;

  function aimWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (saved || event.target !== event.currentTarget || !imageSize || pan || event.altKey || event.ctrlKey || event.metaKey) return;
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

  return <div className="awim-stack" aria-busy={Boolean(busy)}>
    {!saved && <label>Calibration JPG<input type="file" accept=".jpg,.jpeg,image/jpeg" disabled={!!busy}
      onChange={(event) => { const next = event.target.files?.[0]; if (next) choosePhoto(next); event.target.value = ""; }} /></label>}
    {(file || saved) && <div className="awim-stack">
      <span>{saved?.filename ?? file?.name}{measurements?.imageSize
        ? " · " + measurements.imageSize.join(" × ") : imageSize && " · " + width + " × " + height}</span>
      {saved && <dl className="awim-calibration-stats">
        <dt>Camera</dt><dd>{saved.measurements.cameraName}</dd>
        <dt>Lens</dt><dd>{saved.measurements.lensName} · {saved.measurements.focalLengthMm} mm</dd>
        <dt>Camera to board</dt><dd>{saved.measurements.distanceCm} cm</dd>
        <dt>Measured points</dt><dd>{points.filter(({ pixel }) => pixel !== null).length}</dd>
      </dl>}
      {!saved && <div className="awim-fields">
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
      </div>}
      {url && <div className="awim-actions">
        <button type="button" disabled={!target || !imageSize} aria-pressed={crop}
          onClick={() => { setCrop(!crop); setZoom(1); viewport.current?.scrollTo(0, 0); }}>Quadrant view</button>
        <label>Zoom <select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
          <option value={1}>Fit</option><option value={1.5}>150%</option><option value={2}>200%</option>
          <option value={3}>300%</option><option value={4}>400%</option>
        </select></label>
        <button type="button" aria-pressed={pan} onClick={() => { setPan(!pan); setCursor(null); setAim(null); }}>Pan</button>
      </div>}
      {!saved && imageSize && <>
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
      {!saved && imageSize && <p className="awim-muted" id={keyboardHelpId}>
        Hover over the photo or Tab to it. Use arrow keys to nudge 10 image pixels, Shift + arrows for 1 pixel,
        and Enter to mark the point. Esc returns to the mouse.
      </p>}
      {fit && (angleGrid.length > 0 || coverage !== null) && <div className="awim-stack">
        {angleGrid.length > 0 && <label className="awim-check">
          <input type="checkbox" checked={showGrid} onChange={(event) => setShowGrid(event.target.checked)} />
          Show AWIM angle grid
        </label>}
        {coverage !== null && <dl className="awim-calibration-stats">
          <dt>Image field of view</dt>
          <dd>{(100 / coverage).toFixed(2)}% of the full sphere (1 / {coverage})</dd>
        </dl>}
      </div>}
      {url && <div className="awim-calibration-photo">
        <div ref={viewport} className={"awim-calibration-viewport" + (pan ? " is-panning" : "") + (saved ? " is-reviewing" : "")}
          tabIndex={imageSize ? 0 : -1} role="group" aria-label="Calibration photo"
          aria-describedby={!saved && imageSize ? keyboardHelpId : undefined}
          onKeyDown={aimWithKeyboard}
          onBlur={() => setAim(null)}
          onPointerEnter={(event) => {
            if (!saved && imageSize && !pan && event.pointerType === "mouse") event.currentTarget.focus({ preventScroll: true });
          }}
          onPointerDown={(event) => {
            if (!pan) {
              if (!saved && event.target === imageRef.current && event.button === 0) event.currentTarget.focus({ preventScroll: true });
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
            } else if (!pan && event.pointerType !== "touch") {
              setCursor(event.target === imageRef.current ? pixelAt(event) : null);
            }
          }}
          onPointerUp={(event) => {
            if (drag.current) { drag.current = null; return; }
            if (!saved && event.button === 0 && event.target === imageRef.current) {
              const pixel = pixelAt(event);
              if (pixel) record(pixel);
            }
          }}
          onPointerCancel={() => { drag.current = null; }}
          onPointerLeave={() => setCursor(null)}>
          <div className={gridVisible ? "awim-calibration-stage has-angle-labels" : "awim-calibration-stage"} style={{ width: zoom * 100 + "%", aspectRatio: visibleWidth / visibleHeight }}>
            <img ref={imageRef} src={url} alt="Calibration grid" draggable={false}
              onLoad={(event) => {
                const dimensions: Pair = [event.currentTarget.naturalWidth, event.currentTarget.naturalHeight];
                if (saved && dimensions.some((size, index) => size !== saved.measurements.imageSize[index])) {
                  setFailure("The JPG dimensions differ from the saved calibration.");
                  setUrl("");
                  return;
                }
                setImageSize(dimensions);
              }}
              onError={() => {
                if (saved) setUrl("");
                setFailure(saved ? "The original calibration JPG is unavailable." : "The JPG could not be opened.");
              }}
              style={imageSize ? {
                width: width / visibleWidth * 100 + "%", height: height / visibleHeight * 100 + "%",
                left: -left / visibleWidth * 100 + "%", top: -top / visibleHeight * 100 + "%",
              } : undefined} />
            {imageSize && target && <span className="awim-calibration-mark is-origin" style={markPosition(target)}><b>0 cm</b></span>}
            {imageSize && points.map(({ boardCm, pixel }, index) => pixel && <span key={index}
              className={"awim-calibration-mark" + (editing === index ? " is-editing" : "")} style={markPosition(pixel)}>
              {boardCm[0] === 0 && <b>{physicalPosition(boardCm)}</b>}
            </span>)}
            {showFit && fit?.projectedPoints.map((pixel, index) => pixel && <span key={index}
              className="awim-calibration-mark is-fit" style={markPosition(pixel)} />)}
            {imageSize && gridVisible && angleGrid.map(({ index, pixel, angles, label }) => {
              const x = (pixel[0] + 0.5 - left) / visibleWidth;
              const y = (pixel[1] + 0.5 - top) / visibleHeight;
              if (x < 0 || x > 1 || y < 0 || y > 1) return null;
              return <AwimGridAngle key={index} x={x} y={y} angles={angles} axes={["X", "Y"]} title={label} />;
            })}
            {aim && <span aria-hidden="true" className="awim-calibration-mark is-aim" style={markPosition(aim)} />}
          </div>
        </div>
        {loupePoint && imageSize && <div className="awim-calibration-loupe" aria-hidden="true" style={{
          backgroundImage: 'url("' + url + '")', backgroundSize: width * 3 + "px " + height * 3 + "px",
          backgroundPosition: (67 - (loupePoint[0] + 0.5) * 3) + "px " + (67 - (loupePoint[1] + 0.5) * 3) + "px",
        }} />}
      </div>}
      {gridVisible && angleGrid.some(({ pixelSizes }) => pixelSizes) && <details>
        <summary>Grid pixel sizes</summary>
        <table className="awim-grid-scales">
          <thead><tr><th scope="col">Grid position</th><th scope="col">X (px/°)</th><th scope="col">Y (px/°)</th></tr></thead>
          <tbody>{angleGrid.map(({ index, label, pixelSizes }) => pixelSizes && <tr key={index}>
            <th scope="row">{label}</th><td>{pixelSizes[0].toFixed(1)}</td><td>{pixelSizes[1].toFixed(1)}</td>
          </tr>)}</tbody>
        </table>
      </details>}
      {!saved && imageSize && <>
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
        {!saved && <>
          <label className="awim-check"><input type="checkbox" checked={showFit} onChange={(event) => setShowFit(event.target.checked)} /> Show fitted positions in orange</label>
          <span role="status">{fit.calibrationId ? "Calibration saved" : "Calibration generated for " + width + " × " + height}</span>
        </>}
        {saved && <button type="button" onClick={() => downloadJson("calibration-measurements.json", saved.measurements)}>Download measurements</button>}
        <button type="button" onClick={() => downloadJson("camera-awim.json", fit.awimTag)}>Download AWIM tag</button>
        {!fit.calibrationId && <button type="button" disabled={!!busy || editing !== null}
          onClick={() => { void generate(true); }}>Save calibration</button>}
      </div>}
    </div>}
    {busy && <p role="status">{busy}</p>}
    {failure && <p role="alert" className="awim-error">{failure}</p>}
  </div>;
}

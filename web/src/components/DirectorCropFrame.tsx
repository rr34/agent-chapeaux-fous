import { type PointerEvent, type ReactNode, useRef } from "react";

export type CropSize = { width: number; height: number };
export type CropPoint = { x: number; y: number };
export type CropRectangle = CropPoint & CropSize;

export function cropRectangle(a: CropPoint, b: CropPoint): CropRectangle {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function DirectorCropFrame({ size, crop, step = 2, onDraw, onMove, children }: {
  size: CropSize; crop?: CropRectangle; step?: number; onDraw: (a: CropPoint, b: CropPoint) => void;
  onMove?: (crop: CropRectangle) => void; children: ReactNode;
}) {
  const drag = useRef<{ anchor: CropPoint; movedCrop?: CropRectangle } | null>(null);
  const position = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const snap = (value: number) => Math.floor(value / step) * step;
    const fraction = (value: number) => Math.max(0, Math.min(1, value));
    return {
      x: snap(fraction((event.clientX - box.left) / box.width) * size.width),
      y: snap(fraction((event.clientY - box.top) / box.height) * size.height),
    };
  };
  const update = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const { anchor, movedCrop } = drag.current;
    const point = position(event);
    if (movedCrop && onMove) onMove({ ...movedCrop, x: movedCrop.x + point.x - anchor.x, y: movedCrop.y + point.y - anchor.y });
    else onDraw(anchor, point);
  };
  return <div className="director-crop-frame"
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      const anchor = position(event);
      const inside = !event.shiftKey && onMove && crop && anchor.x >= crop.x && anchor.x < crop.x + crop.width
        && anchor.y >= crop.y && anchor.y < crop.y + crop.height;
      drag.current = { anchor, movedCrop: inside ? crop : undefined };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={update}
    onPointerUp={(event) => { update(event); drag.current = null; }}
    onPointerCancel={() => { drag.current = null; }}>
    {children}
    {crop && <div className="director-crop-selection" style={{
      left: `${100 * crop.x / size.width}%`, top: `${100 * crop.y / size.height}%`,
      width: `${100 * crop.width / size.width}%`, height: `${100 * crop.height / size.height}%`,
    }} />}
  </div>;
}

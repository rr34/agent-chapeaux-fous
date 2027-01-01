import { type PointerEvent, type ReactNode, useRef } from "react";

export type CropSize = { width: number; height: number };
export type CropPoint = { x: number; y: number };
export type CropRectangle = CropPoint & CropSize;

export function cropRectangle(a: CropPoint, b: CropPoint): CropRectangle {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function DirectorCropFrame({ size, crop, step = 2, onDraw, children }: {
  size: CropSize; crop?: CropRectangle; step?: number; onDraw: (a: CropPoint, b: CropPoint) => void; children: ReactNode;
}) {
  const anchor = useRef<CropPoint | null>(null);
  const position = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const snap = (value: number) => Math.floor(value / step) * step;
    const fraction = (value: number) => Math.max(0, Math.min(1, value));
    return {
      x: snap(fraction((event.clientX - box.left) / box.width) * size.width),
      y: snap(fraction((event.clientY - box.top) / box.height) * size.height),
    };
  };
  return <div className="director-crop-frame"
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      anchor.current = position(event);
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => { if (anchor.current) onDraw(anchor.current, position(event)); }}
    onPointerUp={(event) => {
      if (!anchor.current) return;
      onDraw(anchor.current, position(event));
      anchor.current = null;
    }}
    onPointerCancel={() => { anchor.current = null; }}>
    {children}
    {crop && <div className="director-crop-selection" style={{
      left: `${100 * crop.x / size.width}%`, top: `${100 * crop.y / size.height}%`,
      width: `${100 * crop.width / size.width}%`, height: `${100 * crop.height / size.height}%`,
    }} />}
  </div>;
}

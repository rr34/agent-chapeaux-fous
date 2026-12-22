export function AwimGridAngle({ x, y, angles, axes, title }: {
  x: number; y: number; angles: [number, number]; axes: [string, string]; title?: string;
}) {
  return <span className="awim-grid-angle" style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
    data-align={x < 0.07 ? "left" : x > 0.93 ? "right" : "center"}
    data-side={y > 0.9 ? "above" : "below"} title={title}>
    <span>{axes[0]} {angles[0].toFixed(2)}°</span>
    <span>{axes[1]} {angles[1].toFixed(2)}°</span>
  </span>;
}

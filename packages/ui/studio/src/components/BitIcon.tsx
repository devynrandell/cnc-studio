import type { Tool } from "../api/types";

/** Simple illustration of a router bit (flat end mill, V-bit or ball nose), drawn to a rough relative size. */
export function BitIcon({ kind: rawKind, diameter, height = 120, label }: { kind: Tool["kind"]; diameter: number; height?: number; label?: string }) {
  const kind = rawKind === "surfacing" ? "flat" : rawKind === "edge" ? "ball" : rawKind;
  const w = 40 + Math.min(diameter, 13) * 4;            // wider bit -> wider cutting part
  const cx = 70, top = 8, shank = 34, cutTop = top + shank, cutH = 62;
  return (
    <svg width={140} height={height} viewBox="0 0 140 130" role="img" aria-label={label ?? `${diameter} mm ${kind} bit`}>
      <rect x={cx - 14} y={top} width={28} height={shank} rx={3} fill="#1c3a4a" stroke="#3fe0ff" strokeWidth={1.5} />
      <rect x={cx - 14} y={top + shank - 6} width={28} height={6} fill="#3fe0ff" />
      {kind === "flat" && <><rect x={cx - w / 2} y={cutTop} width={w} height={cutH} fill="#0e2c3c" stroke="#3fe0ff" strokeWidth={2} /><path d={`M${cx - w / 2} ${cutTop + 14} l${w} 14 M${cx - w / 2} ${cutTop + 34} l${w} 14`} stroke="#3fe0ff" strokeWidth={4} /></>}
      {kind === "ball" && <><rect x={cx - w / 2} y={cutTop} width={w} height={cutH - w / 2} fill="#0e2c3c" stroke="#3fe0ff" strokeWidth={2} /><circle cx={cx} cy={cutTop + cutH - w / 2} r={w / 2} fill="#0e2c3c" stroke="#3fe0ff" strokeWidth={2} /><path d={`M${cx - w / 2} ${cutTop + 14} l${w} 14`} stroke="#3fe0ff" strokeWidth={4} /></>}
      {kind === "vbit" && <><rect x={cx - w / 2} y={cutTop} width={w} height={14} fill="#0e2c3c" stroke="#3fe0ff" strokeWidth={2} /><path d={`M${cx - w / 2} ${cutTop + 14} L${cx} ${cutTop + cutH + 8} L${cx + w / 2} ${cutTop + 14} Z`} fill="#0e2c3c" stroke="#3fe0ff" strokeWidth={2} /></>}
      <text x={cx} y={126} textAnchor="middle" fontSize={14} fontWeight={700} fill="#ddf6ff">{diameter.toFixed(2)} mm</text>
    </svg>
  );
}

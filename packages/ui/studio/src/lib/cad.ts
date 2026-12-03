/** CAD workspace model — mirrors backend/cncstudio/cad.py. All lengths in mm; sketch X/Y seen from above. */
export type Rect = { shape: "rect"; x: number; y: number; w: number; h: number; r?: number };
export type Circle = { shape: "circle"; x: number; y: number; d: number };
export type RegPolygon = { shape: "polygon"; x: number; y: number; d: number; sides: number };
export type Poly = { shape: "poly"; points: [number, number][] };
export type Shape = Rect | Circle | RegPolygon | Poly;

type Base = { id: string; name?: string | null; suppressed?: boolean };
export type Extrude = Base & { type: "extrude"; shapes: Shape[]; height: number };
export type Cut = Base & { type: "cut"; shapes: Shape[]; depth: number; through?: boolean };
export type Fillet = Base & { type: "fillet"; radius: number };
export type Chamfer = Base & { type: "chamfer"; size: number; bit_angle: 60 | 90 };
export type Engrave = Base & { type: "engrave"; text: string; x: number; y: number; height: number; depth: number };
export type Pattern = Base & { type: "pattern"; target: string; nx: number; ny: number; dx: number; dy: number };
export type Mirror = Base & { type: "mirror"; target: string; axis: "x" | "y" };
export type Feature = Extrude | Cut | Fillet | Chamfer | Engrave | Pattern | Mirror;
import type { Dimension } from "./constraints";
export interface CadModel { version?: number; material: string; features: Feature[]; dimensions?: Dimension[] }

export const MM = 25.4;
export const inch = (mm: number) => (mm / MM).toFixed(2);

export function nextId(m: CadModel): string {
  let i = m.features.length + 1;
  const ids = new Set(m.features.map((f) => f.id));
  while (ids.has(`f${i}`)) i++;
  return `f${i}`;
}

export function shapePoints(s: Shape, seg = 48): [number, number][] {
  switch (s.shape) {
    case "rect": {
      const r = Math.max(0, Math.min(s.r ?? 0, s.w / 2 - 0.01, s.h / 2 - 0.01));
      const x0 = s.x - s.w / 2, x1 = s.x + s.w / 2, y0 = s.y - s.h / 2, y1 = s.y + s.h / 2;
      if (r <= 0) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      const out: [number, number][] = [];
      const arc = (cx: number, cy: number, a0: number) => { for (let k = 0; k <= 8; k++) { const a = a0 + (k / 8) * (Math.PI / 2); out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
      arc(x1 - r, y0 + r, -Math.PI / 2); arc(x1 - r, y1 - r, 0); arc(x0 + r, y1 - r, Math.PI / 2); arc(x0 + r, y0 + r, Math.PI);
      return out;
    }
    case "circle": return Array.from({ length: seg }, (_, k) => [s.x + (s.d / 2) * Math.cos((2 * Math.PI * k) / seg), s.y + (s.d / 2) * Math.sin((2 * Math.PI * k) / seg)] as [number, number]);
    case "polygon": return Array.from({ length: s.sides }, (_, k) => [s.x + (s.d / 2) * Math.cos((2 * Math.PI * k) / s.sides), s.y + (s.d / 2) * Math.sin((2 * Math.PI * k) / s.sides)] as [number, number]);
    case "poly": return s.points;
  }
}

export function bounds(shapes: Shape[]): [number, number, number, number] | null {
  const pts = shapes.flatMap((s) => shapePoints(s, 24));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function moveShape(s: Shape, dx: number, dy: number): Shape {
  return s.shape === "poly" ? { ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as [number, number]) } : { ...s, x: s.x + dx, y: s.y + dy };
}

export function mirrorShape(s: Shape, axis: "x" | "y", c: number): Shape {
  if (s.shape === "poly" || (s.shape === "polygon" && axis === "x")) {
    const pts = shapePoints(s).map(([x, y]) => (axis === "x" ? [2 * c - x, y] : [x, 2 * c - y]) as [number, number]);
    return { shape: "poly", points: pts.reverse() };
  }
  return axis === "x" ? { ...s, x: 2 * c - s.x } : { ...s, y: 2 * c - s.y };
}

const active = (m: CadModel) => m.features.filter((f) => !f.suppressed);

export function bodyShapes(m: CadModel): Shape[] {
  return active(m).flatMap((f) => (f.type === "extrude" ? f.shapes : []));
}

/** Cut shapes after patterns and mirrors (same rules as the backend). */
export function expandCuts(m: CadModel): Record<string, Shape[]> {
  const b = bounds(bodyShapes(m)) ?? [0, 0, 0, 0];
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const out: Record<string, Shape[]> = {};
  for (const f of active(m)) {
    if (f.type === "cut") out[f.id] = [...f.shapes];
    else if (f.type === "pattern" && out[f.target]) {
      const base = out[f.target];
      const next: Shape[] = [];
      for (let j = 0; j < f.ny; j++) for (let i = 0; i < f.nx; i++) for (const s of base) next.push(moveShape(s, i * f.dx, j * f.dy));
      out[f.target] = next;
    } else if (f.type === "mirror" && out[f.target]) {
      out[f.target] = [...out[f.target], ...out[f.target].map((s) => mirrorShape(s, f.axis, f.axis === "x" ? cx : cy))];
    }
  }
  return out;
}

export function thickness(m: CadModel): number {
  return Math.max(0, ...active(m).map((f) => (f.type === "extrude" ? f.height : 0)));
}

export function describe(f: Feature): string {
  switch (f.type) {
    case "extrude": return `Extrude ${f.height.toFixed(1)} mm`;
    case "cut": return f.through ? "Cut through" : `Cut ${f.depth.toFixed(1)} mm`;
    case "fillet": return `Fillet R${f.radius}`;
    case "chamfer": return `Chamfer ${f.size} mm`;
    case "engrave": return `Engrave “${f.text}”`;
    case "pattern": return `Pattern ${f.nx}×${f.ny}`;
    case "mirror": return `Mirror ${f.axis === "x" ? "↔" : "↕"}`;
  }
}

/** Remove a feature and everything that depends on it (patterns / mirrors targeting it). */
export function removeFeature(m: CadModel, id: string): CadModel {
  const gone = new Set([id]);
  return { ...m, features: m.features.filter((f) => !gone.has(f.id) && !(("target" in f) && gone.has(f.target))) };
}

export const snap = (v: number, step: number) => (step > 0 ? Math.round(Math.round(v / step) * step * 1000) / 1000 : Math.round(v * 1000) / 1000);

/** What /api/cad/import returns: shapes in mm, centred, biggest first; `outer[i]` is false for a shape inside another. */
export interface ImportResult { shapes: Shape[]; outer: boolean[]; unit: string; unit_guessed: boolean; size_mm: [number, number]; notes: string[] }

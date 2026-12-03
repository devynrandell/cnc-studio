/** Measurements (dimensions) and the little solver that keeps locked ones true.
 *
 *  A dimension joins two anchor points. Anchors live on shapes: the centre (c), the middle of the left / right /
 *  bottom / top side (l r b t), or a corner of a line shape (v0, v1, …). With a value set the dimension is a
 *  constraint: the second point (b) is moved — or, when both points are on the same shape, the shape is resized —
 *  until the distance matches. The first point (a) never moves.
 */
import { shapePoints, type CadModel, type Shape } from "./cad";

export type Axis = "x" | "y" | "d";
export interface Anchor { f: string; i: number; p: string }
export interface Dimension { id: string; a: Anchor; b: Anchor; axis: Axis; value?: number | null; offset?: number }
export interface Doc { model: CadModel; sketch: Shape[] }
export const SKETCH = "sketch";

type XY = [number, number];

/** The shapes a feature (or the unapplied sketch) holds; engraved text is a point you can measure to. */
export function shapeAt(doc: Doc, f: string, i: number): Shape | null {
  if (f === SKETCH) return doc.sketch[i] ?? null;
  const feat = doc.model.features.find((g) => g.id === f);
  if (!feat) return null;
  if (feat.type === "extrude" || feat.type === "cut") return feat.shapes[i] ?? null;
  if (feat.type === "engrave" && i === 0) return { shape: "circle", x: feat.x, y: feat.y, d: feat.height };
  return null;
}

export function withShape(doc: Doc, f: string, i: number, s: Shape): Doc {
  if (f === SKETCH) return { ...doc, sketch: doc.sketch.map((o, k) => (k === i ? s : o)) };
  return {
    ...doc,
    model: {
      ...doc.model,
      features: doc.model.features.map((g) => {
        if (g.id !== f) return g;
        if (g.type === "extrude" || g.type === "cut") return { ...g, shapes: g.shapes.map((o, k) => (k === i ? s : o)) };
        if (g.type === "engrave" && s.shape !== "poly") return { ...g, x: s.x, y: s.y };
        return g;
      }),
    },
  };
}

function half(s: Exclude<Shape, { shape: "poly" }>): XY {
  return s.shape === "rect" ? [s.w / 2, s.h / 2] : [s.d / 2, s.d / 2];
}

function polyBox(s: Shape): [number, number, number, number] {
  const p = shapePoints(s, 24);
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function anchorNames(s: Shape): string[] {
  return s.shape === "poly" ? ["c", ...s.points.map((_, k) => `v${k}`)] : ["c", "l", "r", "b", "t"];
}

export function anchorPos(s: Shape, p: string): XY | null {
  if (s.shape === "poly") {
    if (p === "c") { const b = polyBox(s); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; }
    const k = Number(p.slice(1));
    return p.startsWith("v") && s.points[k] ? [s.points[k][0], s.points[k][1]] : null;
  }
  const [hx, hy] = half(s);
  switch (p) {
    case "c": return [s.x, s.y];
    case "l": return [s.x - hx, s.y];
    case "r": return [s.x + hx, s.y];
    case "b": return [s.x, s.y - hy];
    case "t": return [s.x, s.y + hy];
  }
  return null;
}

export function anchorXY(doc: Doc, a: Anchor): XY | null {
  const s = shapeAt(doc, a.f, a.i);
  return s ? anchorPos(s, a.p) : null;
}

export function measure(doc: Doc, d: Dimension): number | null {
  const A = anchorXY(doc, d.a), B = anchorXY(doc, d.b);
  if (!A || !B) return null;
  if (d.axis === "x") return Math.abs(B[0] - A[0]);
  if (d.axis === "y") return Math.abs(B[1] - A[1]);
  return Math.hypot(B[0] - A[0], B[1] - A[1]);
}

/** Pick a sensible direction for a new measurement between two points. */
export function guessAxis(doc: Doc, a: Anchor, b: Anchor): Axis {
  const A = anchorXY(doc, a), B = anchorXY(doc, b);
  if (!A || !B) return "x";
  const pair = new Set([a.p, b.p]);
  if (a.f === b.f && a.i === b.i) {
    if (pair.has("l") || pair.has("r")) if (!pair.has("t") && !pair.has("b")) return "x";
    if (pair.has("t") || pair.has("b")) if (!pair.has("l") && !pair.has("r")) return "y";
  }
  // from a side of a shape, people mean "how far from that side"
  const sideX = (q: string) => q === "l" || q === "r", sideY = (q: string) => q === "b" || q === "t";
  if ((sideX(a.p) || sideX(b.p)) && !sideY(a.p) && !sideY(b.p)) return "x";
  if ((sideY(a.p) || sideY(b.p)) && !sideX(a.p) && !sideX(b.p)) return "y";
  const dx = Math.abs(B[0] - A[0]), dy = Math.abs(B[1] - A[1]);
  if (dy < 0.01) return "x";
  if (dx < 0.01) return "y";
  if (dx > 3 * dy) return "x";
  if (dy > 3 * dx) return "y";
  return "d";
}

const sign = (v: number) => (v < 0 ? -1 : 1);

/** Make one locked dimension true. Returns the doc unchanged when it can't (the UI then shows it in red). */
export function applyDim(doc: Doc, d: Dimension): Doc {
  const v = d.value;
  if (v == null || !(v > 0)) return doc;
  const sb = shapeAt(doc, d.b.f, d.b.i);
  const A = anchorXY(doc, d.a), B = anchorXY(doc, d.b);
  if (!sb || !A || !B) return doc;

  // where B has to end up
  let want: XY;
  if (d.axis === "x") want = [A[0] + sign(B[0] - A[0]) * v, B[1]];
  else if (d.axis === "y") want = [B[0], A[1] + sign(B[1] - A[1]) * v];
  else {
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    want = L < 1e-9 ? [A[0] + v, A[1]] : [A[0] + ((B[0] - A[0]) * v) / L, A[1] + ((B[1] - A[1]) * v) / L];
  }
  if (Math.hypot(want[0] - B[0], want[1] - B[1]) < 1e-6) return doc;

  const same = d.a.f === d.b.f && d.a.i === d.b.i;
  if (!same) {
    // the other shape moves as a whole
    return withShape(doc, d.b.f, d.b.i, moveBy(sb, want[0] - B[0], want[1] - B[1]));
  }

  // both points on one shape: change its size, keeping point A where it is
  if (sb.shape === "poly") {
    const k = Number(d.b.p.slice(1));
    if (!d.b.p.startsWith("v") || !sb.points[k]) return doc;
    return withShape(doc, d.b.f, d.b.i, { ...sb, points: sb.points.map((q, j) => (j === k ? want : q)) });
  }
  const pa = d.a.p, pb = d.b.p;
  const horiz = (q: string) => q === "l" || q === "r";
  const vert = (q: string) => q === "b" || q === "t";
  const resize = (along: "x" | "y", size: number, centre: number): Doc => {
    if (!(size > 0.1)) return doc;
    let s: Shape;
    if (sb.shape === "rect") s = along === "x" ? { ...sb, w: size, x: centre } : { ...sb, h: size, y: centre };
    else s = along === "x" ? { ...sb, d: size, x: centre } : { ...sb, d: size, y: centre };
    return withShape(doc, d.b.f, d.b.i, s);
  };
  if (d.axis !== "y" && horiz(pa) && horiz(pb) && pa !== pb) return resize("x", v, A[0] + (sign(B[0] - A[0]) * v) / 2);
  if (d.axis !== "x" && vert(pa) && vert(pb) && pa !== pb) return resize("y", v, A[1] + (sign(B[1] - A[1]) * v) / 2);
  if (d.axis !== "y" && ((pa === "c" && horiz(pb)) || (pb === "c" && horiz(pa)))) return resize("x", 2 * v, sb.x);
  if (d.axis !== "x" && ((pa === "c" && vert(pb)) || (pb === "c" && vert(pa)))) return resize("y", 2 * v, sb.y);
  return doc;
}

function moveBy(s: Shape, dx: number, dy: number): Shape {
  return s.shape === "poly" ? { ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as XY) } : { ...s, x: s.x + dx, y: s.y + dy };
}

export function dims(doc: Doc): Dimension[] {
  return doc.model.dimensions ?? [];
}

export function withDims(doc: Doc, list: Dimension[]): Doc {
  return { ...doc, model: { ...doc.model, dimensions: list } };
}

/** Run every locked dimension until they all hold (a few passes handles chains like edge → hole → hole). */
export function solve(doc: Doc, passes = 6): Doc {
  let cur = doc;
  for (let k = 0; k < passes; k++) {
    let next = cur;
    for (const d of dims(cur)) next = applyDim(next, d);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/** Locked dimensions that still don't hold (conflicting, or on shapes that can't change that way). */
export function broken(doc: Doc): Set<string> {
  const out = new Set<string>();
  for (const d of dims(doc)) {
    if (d.value == null) continue;
    const m = measure(doc, d);
    if (m == null || Math.abs(m - d.value) > 0.01) out.add(d.id);
  }
  return out;
}

/** Drop measurements whose shapes are gone. */
export function prune(doc: Doc): Doc {
  const keep = dims(doc).filter((d) => anchorXY(doc, d.a) && anchorXY(doc, d.b));
  return keep.length === dims(doc).length ? doc : withDims(doc, keep);
}

/** When the sketch is applied as feature `fid`, its measurements follow the shapes into that feature. */
export function adoptSketch(doc: Doc, fid: string): Doc {
  const mv = (a: Anchor): Anchor => (a.f === SKETCH ? { ...a, f: fid } : a);
  return withDims(doc, dims(doc).map((d) => ({ ...d, a: mv(d.a), b: mv(d.b) })));
}

/** When sketch shape `i` is deleted: drop its measurements and renumber the rest. */
export function dropSketchShape(doc: Doc, i: number): Doc {
  const hit = (a: Anchor) => a.f === SKETCH && a.i === i;
  const fix = (a: Anchor): Anchor => (a.f === SKETCH && a.i > i ? { ...a, i: a.i - 1 } : a);
  return withDims(doc, dims(doc).filter((d) => !hit(d.a) && !hit(d.b)).map((d) => ({ ...d, a: fix(d.a), b: fix(d.b) })));
}

/** Measurement values typed by people: "25", "25mm", "1in", 1.5", "3/4in", "2 1/2 in". */
export function parseLength(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/,/g, ".");
  if (!t) return null;
  const m = t.match(/^(\d+(?:\.\d+)?)?\s*(?:(\d+)\s*\/\s*(\d+))?\s*(mm|cm|in|inch|inches|"|”|ft|')?$/);
  if (!m || (!m[1] && !m[2])) return null;
  let v = m[1] ? Number(m[1]) : 0;
  if (m[2]) { const den = Number(m[3]); if (!den) return null; v += Number(m[2]) / den; }
  const u = m[4] ?? "mm";
  const f = u === "cm" ? 10 : u === "ft" || u === "'" ? 304.8 : u === "mm" ? 1 : 25.4;
  const out = v * f;
  return out > 0 ? Math.round(out * 1000) / 1000 : null;
}

/** Geometry the screen draws for a measurement: extension lines, the dimension line, and where the label sits. */
export function dimGeometry(doc: Doc, d: Dimension): { ext: [XY, XY][]; line: [XY, XY]; label: XY } | null {
  const A = anchorXY(doc, d.a), B = anchorXY(doc, d.b);
  if (!A || !B) return null;
  const off = d.offset ?? 12;
  if (d.axis === "x") {
    const y = Math.max(A[1], B[1]) + off;
    return { ext: [[A, [A[0], y]], [B, [B[0], y]]], line: [[A[0], y], [B[0], y]], label: [(A[0] + B[0]) / 2, y] };
  }
  if (d.axis === "y") {
    const x = Math.max(A[0], B[0]) + off;
    return { ext: [[A, [x, A[1]]], [B, [x, B[1]]]], line: [[x, A[1]], [x, B[1]]], label: [x, (A[1] + B[1]) / 2] };
  }
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
  const nx = -(B[1] - A[1]) / L, ny = (B[0] - A[0]) / L;
  const o = off - 12;                     // straight measurements sit on the points unless dragged
  const A2: XY = [A[0] + nx * o, A[1] + ny * o], B2: XY = [B[0] + nx * o, B[1] + ny * o];
  return { ext: o ? [[A, A2], [B, B2]] : [], line: [A2, B2], label: [(A2[0] + B2[0]) / 2, (A2[1] + B2[1]) / 2] };
}

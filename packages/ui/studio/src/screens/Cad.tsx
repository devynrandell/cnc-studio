import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { FeatureEditor } from "../components/FeatureEditor";
import { Viewer3D, type DrawHandlers, type OverlayLabel, type OverlayLine } from "../components/Viewer3D";
import {
  bodyShapes, bounds, describe, expandCuts, inch, moveShape, nextId, removeFeature, shapePoints, snap, thickness,
  type CadModel, type Feature, type ImportResult, type Shape,
} from "../lib/cad";
import {
  adoptSketch, anchorNames, anchorPos, broken, dimGeometry, dims, dropSketchShape, guessAxis, measure, parseLength, prune,
  shapeAt, solve, SKETCH, withDims, withShape, type Anchor, type Axis, type Dimension, type Doc,
} from "../lib/constraints";
import { useApp } from "../state";

type Tool = "select" | "move" | "rect" | "circle" | "polygon" | "line" | "text" | "dim";
type Op = "extrude" | "cut" | "fillet" | "chamfer" | "pattern" | "mirror" | "engrave";
type XY = [number, number];
type Ref = { f: string; i: number };

const TOOLS: { k: Tool; label: string; key: string; icon: ReactNode }[] = [
  { k: "select", label: "Select", key: "V", icon: <path d="M5 3l14 8-6 2-3 6z" /> },
  { k: "move", label: "Move", key: "M", icon: <path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3" /> },
  { k: "rect", label: "Rectangle", key: "R", icon: <rect x="3" y="6" width="18" height="12" /> },
  { k: "circle", label: "Circle", key: "C", icon: <><circle cx="12" cy="12" r="8" /><path d="M12 12h8" /></> },
  { k: "polygon", label: "Polygon", key: "P", icon: <polygon points="12,3 21,9.5 17.5,20 6.5,20 3,9.5" /> },
  { k: "line", label: "Line shape", key: "L", icon: <><path d="M4 20L10 6l6 10 4-8" /><circle cx="4" cy="20" r="1.6" /><circle cx="20" cy="8" r="1.6" /></> },
  { k: "text", label: "Text", key: "T", icon: <path d="M5 5h14M12 5v14M9 19h6" /> },
  { k: "dim", label: "Measure", key: "D", icon: <><path d="M3 8v8M21 8v8M3 12h18" /><path d="M3 12l3-2.5M3 12l3 2.5M21 12l-3-2.5M21 12l-3 2.5" /></> },
];
const OPS: { k: Op; label: string }[] = [
  { k: "extrude", label: "Extrude" }, { k: "cut", label: "Cut" }, { k: "fillet", label: "Fillet" }, { k: "chamfer", label: "Chamfer" },
  { k: "pattern", label: "Pattern" }, { k: "mirror", label: "Mirror" }, { k: "engrave", label: "Engrave" },
];
const MATERIALS = [["hardwood", "Hardwood"], ["pine", "Pine"], ["plywood", "Plywood"], ["mdf", "MDF"], ["acrylic", "Acrylic"], ["hdpe", "HDPE"]] as const;
const AXES: { k: Axis; label: string }[] = [{ k: "x", label: "Across ↔" }, { k: "y", label: "Up / down ↕" }, { k: "d", label: "Straight ⤢" }];
const HINT: Record<Tool, string> = {
  select: "Tap a shape to select it",
  move: "Drag any shape, hole or text to move it — measurements that are locked hold",
  rect: "Drag to draw a rectangle", circle: "Drag from the centre out", polygon: "Drag from the centre out",
  line: "Tap points · tap the first point or double-tap to close",
  text: "Tap where the text goes",
  dim: "Tap two points (centres and side midpoints light up) to measure between them",
};
const pts = (s: Shape) => shapePoints(s).map(([x, y]) => `${x},${-y}`).join(" ");
const inside = (p: XY, poly: XY[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const num = (v: string, d = 0) => (v.trim() === "" || Number.isNaN(Number(v)) ? d : Number(v));
const fmt = (v: number) => (Math.round(v * 10) / 10).toString();
const sameA = (a: Anchor, b: Anchor) => a.f === b.f && a.i === b.i && a.p === b.p;
/** What gets stored on the server: measurements on unapplied sketch shapes stay local. */
const stored = (m: CadModel): CadModel => ({ ...m, dimensions: (m.dimensions ?? []).filter((d) => d.a.f !== SKETCH && d.b.f !== SKETCH) });
const geomKey = (m: CadModel) => JSON.stringify({ material: m.material, features: m.features });
const saveKey = (m: CadModel) => JSON.stringify(stored(m));
const circlePts = (c: XY, r: number, n = 14): XY[] => Array.from({ length: n }, (_, k) => [c[0] + r * Math.cos((2 * Math.PI * k) / n), c[1] + r * Math.sin((2 * Math.PI * k) / n)] as XY);

export function Cad({ project, onSaved }: { project: Project; onSaved: (p: Project) => void }) {
  const { go, showError, can } = useApp();
  const adv = can("advanced");
  const initial = project.spec?.cad as unknown as CadModel;
  const [doc, setDoc] = useState<Doc>({ model: initial, sketch: [] });
  const [undoStack, setUndo] = useState<Doc[]>([]);
  const [redoStack, setRedo] = useState<Doc[]>([]);
  const [tool, setTool] = useState<Tool>("rect");
  const [op, setOp] = useState<Op>("cut");
  const [sel, setSel] = useState<number | null>(null);
  const [selFeat, setSelFeat] = useState<string | null>(null);
  const [selDim, setSelDim] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [moving, setMoving] = useState<{ ref: Ref; start: XY; from: Doc; moved: boolean } | null>(null);
  const [pick, setPick] = useState<Anchor | null>(null);
  const [hover, setHover] = useState<Anchor | null>(null);
  const [poly, setPoly] = useState<XY[]>([]);
  const [cursor, setCursor] = useState<XY | null>(null);
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dimText, setDimText] = useState("");
  const [p, setP] = useState({ height: 19.05, depth: 3, through: false, radius: 6, nx: 3, ny: 1, dx: 25, dy: 25, axis: "x" as "x" | "y", text: "DR", textH: 30, textDepth: 1.5, textX: 0, textY: 0, sides: 6, step: 1, chSize: 3, chAngle: 90 as 60 | 90 });
  const svgRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [imp, setImp] = useState<{ file: File; unit: string; r: ImportResult | null; err: string | null } | null>(null);
  const dimInput = useRef<HTMLInputElement>(null);
  const lastSaved = useRef<{ key: string; geom: string; model: CadModel }>({ key: saveKey(initial), geom: geomKey(initial), model: stored(initial) });
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const lastTag = useRef<{ tag: string; t: number } | null>(null);

  useEffect(() => {
    const m = project.spec?.cad as unknown as CadModel;
    setDoc({ model: m, sketch: [] }); setUndo([]); setRedo([]);
    lastSaved.current = { key: saveKey(m), geom: geomKey(m), model: stored(m) };
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const { model, sketch } = doc;
  const T = thickness(model);
  const body = useMemo(() => bodyShapes(model), [model]);
  const cuts = useMemo(() => expandCuts(model), [model]);
  const bad = useMemo(() => broken(doc), [doc]);
  // the view stays put while something is being dragged (moving the board would otherwise shift it under the finger)
  const frame = useMemo(() => bounds(bodyShapes(moving ? moving.from.model : model)), [moving, model]);
  const bb = bounds(body) ?? [-150, -100, 150, 100];
  const fb = frame ?? bb;
  const pad = 45;
  const vb = { x: Math.min(fb[0], -60) - pad, y: Math.min(fb[1], -40) - pad, w: Math.max(fb[2] - fb[0], 120) + 2 * pad, h: Math.max(fb[3] - fb[1], 80) + 2 * pad };
  const vbY = -(vb.y + vb.h);
  const W = bb[2] - bb[0], L = bb[3] - bb[1];
  const tol = Math.max(vb.w, vb.h) / 45;               // how close a tap has to be to a point
  const cutsList = model.features.filter((f) => f.type === "cut" && !f.suppressed);
  const target = (selFeat && cutsList.find((f) => f.id === selFeat)?.id) || cutsList[cutsList.length - 1]?.id || null;

  // ------------------------------------------------------------------ saving, undo, redo
  /** Send the model to the server (one save at a time). Geometry changes rebuild the 3D part; measurement-only changes don't. */
  const persist = useCallback((next: CadModel): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const key = saveKey(next);
      if (key === lastSaved.current.key) return true;
      setBusy(true); setErr(null);
      try {
        const pr = await api.saveCad(project.id, stored(next));
        const geom = geomKey(next);
        if (geom !== lastSaved.current.geom) setVersion((v) => v + 1);
        lastSaved.current = { key, geom, model: stored(next) };
        onSaved(pr);
        return true;
      } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(false); }
    };
    saving.current = saving.current.then(run, run);
    return saving.current;
  }, [project.id, onSaved]);

  /** Every change goes through here: keeps locked measurements true, records undo, saves when the part changed. */
  const commit = useCallback(async (next: Doc, opts: { base?: Doc; tag?: string } = {}): Promise<boolean> => {
    const base = opts.base ?? doc;
    const solved = prune(solve(next));
    const now = Date.now();
    const coalesce = opts.tag && lastTag.current?.tag === opts.tag && now - lastTag.current.t < 1200;
    lastTag.current = opts.tag ? { tag: opts.tag, t: now } : null;
    if (!coalesce) { setUndo((u) => [...u.slice(-79), base]); setRedo([]); }
    setDoc(solved);
    const ok = await persist(solved.model);
    if (!ok) { setDoc(base); setUndo((u) => u.slice(0, -1)); }
    return ok;
  }, [doc, persist]);

  const undo = useCallback(() => {
    if (!undoStack.length || moving) return;
    const prev = undoStack[undoStack.length - 1];
    setUndo(undoStack.slice(0, -1)); setRedo((r) => [...r, doc]);
    lastTag.current = null;
    setDoc(prev); setSel(null); setSelDim(null); setPick(null); setPoly([]);
    void persist(prev.model);
  }, [undoStack, doc, moving, persist]);
  const redo = useCallback(() => {
    if (!redoStack.length || moving) return;
    const next = redoStack[redoStack.length - 1];
    setRedo(redoStack.slice(0, -1)); setUndo((u) => [...u, doc]);
    lastTag.current = null;
    setDoc(next); setSel(null); setSelDim(null);
    void persist(next.model);
  }, [redoStack, doc, moving, persist]);

  // ------------------------------------------------------------------ hit testing
  const shapesOf = (m: CadModel): { ref: Ref; s: Shape; kind: "sketch" | "cut" | "text" | "body" }[] => {
    const out: { ref: Ref; s: Shape; kind: "sketch" | "cut" | "text" | "body" }[] = [];
    sketch.forEach((s, i) => out.push({ ref: { f: SKETCH, i }, s, kind: "sketch" }));
    for (const f of [...m.features].reverse()) {
      if (f.suppressed) continue;
      if (f.type === "cut") f.shapes.forEach((s, i) => out.push({ ref: { f: f.id, i }, s, kind: "cut" }));
      if (f.type === "engrave") out.push({ ref: { f: f.id, i: 0 }, s: { shape: "rect", x: f.x, y: f.y, w: Math.max(f.height, 0.62 * f.height * f.text.length), h: f.height }, kind: "text" });
    }
    for (const f of m.features) if (f.type === "extrude" && !f.suppressed) f.shapes.forEach((s, i) => out.push({ ref: { f: f.id, i }, s, kind: "body" }));
    return out;
  };
  const hitShape = (q: XY) => {
    const all = shapesOf(model);
    // smallest shape under the finger wins, so holes beat the board they sit in
    const hits = all.filter((h) => inside(q, shapePoints(h.s, 24)));
    if (hits.length) return hits.sort((a, b) => area(a.s) - area(b.s))[0];
    return null;
  };
  const area = (s: Shape) => { const b = bounds([s])!; return (b[2] - b[0]) * (b[3] - b[1]); };
  const anchors = useMemo(() => {
    const out: { a: Anchor; xy: XY }[] = [];
    for (const h of shapesOf(model)) {
      const real = shapeAt(doc, h.ref.f, h.ref.i);
      if (!real) continue;
      for (const n of h.kind === "text" ? ["c"] : anchorNames(real)) {
        const xy = anchorPos(real, n);
        if (xy) out.push({ a: { ...h.ref, p: n }, xy });
      }
    }
    return out;
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps
  const nearest = (q: XY): { a: Anchor; xy: XY } | null => {
    let best: { a: Anchor; xy: XY } | null = null, bd = tol;
    for (const c of anchors) { const d = Math.hypot(c.xy[0] - q[0], c.xy[1] - q[1]); if (d < bd) { bd = d; best = c; } }
    return best;
  };

  // ------------------------------------------------------------------ pointer handling (shared by the top view and 3D)
  const sn = (x: number, y: number): XY => [snap(x, p.step), snap(y, p.step)];
  const onDown = (rx: number, ry: number) => {
    const [x, y] = sn(rx, ry);
    setErr(null);
    if (tool === "rect" || tool === "circle" || tool === "polygon") setDrag({ x0: x, y0: y, x1: x, y1: y });
    else if (tool === "line") {
      if (poly.length >= 3 && Math.hypot(x - poly[0][0], y - poly[0][1]) < Math.max(3, tol / 2)) closePoly();
      else setPoly([...poly, [x, y]]);
    } else if (tool === "text") {
      setP({ ...p, textX: x, textY: y }); setOp("engrave");
    } else if (tool === "move") {
      const h = hitShape([rx, ry]);
      if (!h) return;
      setMoving({ ref: h.ref, start: [x, y], from: doc, moved: false });
      if (h.ref.f === SKETCH) { setSel(h.ref.i); setSelFeat(null); } else { setSel(null); setSelFeat(h.ref.f); }
    } else if (tool === "dim") {
      const n = nearest([rx, ry]);
      if (!n) { setPick(null); return; }
      if (!pick) { setPick(n.a); return; }
      if (sameA(pick, n.a)) { setPick(null); return; }
      addDim(pick, n.a);
      setPick(null);
    } else {
      const h = hitShape([rx, ry]);
      setSelDim(null);
      if (h?.ref.f === SKETCH) { setSel(h.ref.i); setSelFeat(null); }
      else { setSel(null); setSelFeat(h && h.kind !== "body" ? h.ref.f : null); }
    }
  };
  const onMove = (rx: number, ry: number) => {
    const q = sn(rx, ry);
    setCursor(q);
    if (drag) setDrag({ ...drag, x1: q[0], y1: q[1] });
    if (tool === "dim") { const n = nearest([rx, ry]); setHover(n ? n.a : null); }
    if (moving) {
      const dx = q[0] - moving.start[0], dy = q[1] - moving.start[1];
      const s = shapeAt(moving.from, moving.ref.f, moving.ref.i);
      if (!s) return;
      setDoc(solve(withShape(moving.from, moving.ref.f, moving.ref.i, moveShape(s, dx, dy))));
      if (dx || dy) setMoving({ ...moving, moved: true });
    }
  };
  const onUp = () => {
    if (moving) {
      const m = moving;
      setMoving(null);
      if (m.moved) void commit(doc, { base: m.from });
      else setDoc(m.from);
      return;
    }
    if (!drag) return;
    const { x0, y0, x1, y1 } = drag;
    setDrag(null);
    let s: Shape | null = null;
    if (tool === "rect" && Math.abs(x1 - x0) >= 2 && Math.abs(y1 - y0) >= 2) s = { shape: "rect", x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), r: 0 };
    const d = 2 * Math.hypot(x1 - x0, y1 - y0);
    if (tool === "circle" && d >= 2) s = { shape: "circle", x: x0, y: y0, d: Math.round(d * 10) / 10 };
    if (tool === "polygon" && d >= 4) s = { shape: "polygon", x: x0, y: y0, d: Math.round(d * 10) / 10, sides: p.sides };
    if (s) { void commit({ ...doc, sketch: [...sketch, s] }); setSel(sketch.length); }
  };
  const onCancel = () => { if (moving) { setDoc(moving.from); setMoving(null); } setDrag(null); };
  const closePoly = () => {
    if (poly.length >= 3) { void commit({ ...doc, sketch: [...sketch, { shape: "poly", points: poly }] }); setSel(sketch.length); }
    setPoly([]);
  };

  const toMM = (e: React.PointerEvent | React.MouseEvent): XY => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return [0, 0];
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return [q.x, -q.y];
  };

  // ------------------------------------------------------------------ measurements
  const addDim = (a0: Anchor, b0: Anchor) => {
    // the board (an extrude) stays put; whatever else was picked is what moves
    const isBody = (a: Anchor) => model.features.some((f) => f.id === a.f && f.type === "extrude");
    const [a, b] = !isBody(a0) && isBody(b0) && !(a0.f === b0.f && a0.i === b0.i) ? [b0, a0] : [a0, b0];
    const list = dims(doc);
    let n = list.length + 1;
    while (list.some((d) => d.id === `d${n}`)) n++;
    const axis = guessAxis(doc, a, b);
    let offset = 12;
    const clash = (o: number) => list.some((e) => {
      if (e.axis !== axis || axis === "d") return false;
      const ge = dimGeometry(doc, e), gn = dimGeometry(doc, { id: "", a, b, axis, offset: o });
      if (!ge || !gn) return false;
      const k = axis === "x" ? 1 : 0, j = 1 - k;            // k: the line's fixed coordinate, j: along the line
      const [e0, e1] = [Math.min(ge.line[0][j], ge.line[1][j]), Math.max(ge.line[0][j], ge.line[1][j])];
      const [n0, n1] = [Math.min(gn.line[0][j], gn.line[1][j]), Math.max(gn.line[0][j], gn.line[1][j])];
      return Math.abs(ge.line[0][k] - gn.line[0][k]) < 9 && n0 < e1 + 20 && e0 < n1 + 20;
    });
    while (clash(offset) && offset < 200) offset += 12;
    const d: Dimension = { id: `d${n}`, a, b, axis, value: null, offset };
    void commit(withDims(doc, [...list, d]));
    setSelDim(d.id); setSel(null); setDimText("");
    setTimeout(() => dimInput.current?.focus(), 30);
  };
  const curDim = dims(doc).find((d) => d.id === selDim) ?? null;
  const setDim = (patch: Partial<Dimension>) => {
    if (!curDim) return;
    void commit(withDims(doc, dims(doc).map((d) => (d.id === curDim.id ? { ...d, ...patch } : d))));
  };
  const lockDim = () => {
    if (!curDim) return;
    const v = parseLength(dimText);
    if (v == null) { setErr("Type a length, like 25, 25mm, 1in or 3/4\"."); return; }
    setDim({ value: v });
    setDimText("");
  };
  const deleteDim = (id: string) => { void commit(withDims(doc, dims(doc).filter((d) => d.id !== id))); setSelDim(null); };
  useEffect(() => { setDimText(""); }, [selDim]);

  // ------------------------------------------------------------------ operations
  const apply = async () => {
    const id = nextId(model);
    let f: Feature | null = null;
    const needSketch = () => { if (!sketch.length) { setErr("Draw a shape first with one of the tools on the left."); return false; } return true; };
    if (op === "extrude") { if (!needSketch()) return; f = { id, type: "extrude", shapes: sketch, height: p.height }; }
    if (op === "cut") { if (!needSketch()) return; f = { id, type: "cut", shapes: sketch, depth: p.through ? T : p.depth, through: p.through }; }
    if (op === "fillet") f = { id, type: "fillet", radius: p.radius };
    if (op === "chamfer") f = { id, type: "chamfer", size: p.chSize, bit_angle: p.chAngle };
    if (op === "engrave") f = { id, type: "engrave", text: p.text.trim() || "A", x: p.textX, y: p.textY, height: p.textH, depth: p.textDepth };
    if (op === "pattern" || op === "mirror") {
      if (!target) { setErr("Make a Cut first, then select it in the history below to pattern or mirror it."); return; }
      f = op === "pattern" ? { id, type: "pattern", target, nx: p.nx, ny: p.ny, dx: p.dx, dy: p.dy } : { id, type: "mirror", target, axis: p.axis };
    }
    if (!f) return;
    const usesSketch = f.type === "extrude" || f.type === "cut";
    const moved = usesSketch ? adoptSketch(doc, id) : doc;
    const next: Doc = { model: { ...moved.model, features: [...model.features, f] }, sketch: usesSketch ? [] : sketch };
    if (await commit(next)) { setSel(null); setSelFeat(f.id); }
  };

  // ------------------------------------------------------------------ importing drawings
  const runImport = async (file: File, unit: string) => {
    setImp({ file, unit, r: null, err: null });
    try { setImp({ file, unit, r: await api.cadImport(file, unit || undefined), err: null }); }
    catch (e) { setImp({ file, unit, r: null, err: (e as Error).message }); }
  };
  const importToSketch = () => {
    if (!imp?.r) return;
    const room = 50 - sketch.length;
    const add = imp.r.shapes.slice(0, Math.max(0, room));
    void commit({ ...doc, sketch: [...sketch, ...add] });
    if (add.length < imp.r.shapes.length) showError(`A sketch holds 50 shapes; ${imp.r.shapes.length - add.length} were left out.`);
    setImp(null); setSel(null);
  };
  const importAsOutline = () => {
    if (!imp?.r) return;
    const body = model.features.find((f) => f.type === "extrude");
    if (!body || body.type !== "extrude") { importToSketch(); return; }
    const [outline, ...rest] = imp.r.shapes;
    const features = model.features.map((f) => (f.id === body.id ? { ...body, shapes: [outline] } : f));
    void commit({ model: { ...model, features }, sketch: [...sketch, ...rest].slice(0, 50) });
    if (rest.length) setOp("cut");
    setImp(null); setSel(null);
  };

  const setShape = (patch: Partial<Shape>, field: string) => {
    if (sel === null) return;
    void commit({ ...doc, sketch: sketch.map((s, i) => (i === sel ? ({ ...s, ...patch } as Shape) : s)) }, { tag: `shape-${sel}-${field}` });
  };
  const deleteShape = () => {
    if (sel === null) return;
    const d = dropSketchShape(doc, sel);
    void commit({ ...d, sketch: sketch.filter((_, i) => i !== sel) });
    setSel(null);
  };
  const cur = sel !== null ? sketch[sel] : null;
  const field = (label: string, value: number, on: (v: number) => void, step = 0.5) => (
    <label className="field"><span>{label}</span><input className="input" type="number" step={step} value={Number.isFinite(value) ? Math.round(value * 100) / 100 : ""} onChange={(e) => on(num(e.target.value, value))} /></label>
  );

  // ------------------------------------------------------------------ keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
      if (mod) return;
      if (e.key === "Escape") { setPick(null); setPoly([]); setDrag(null); setSelDim(null); return; }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selDim) { e.preventDefault(); deleteDim(selDim); } else if (sel !== null) { e.preventDefault(); deleteShape(); }
        return;
      }
      const tk = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
      if (tk) { setTool(tk.k); setPick(null); if (tk.k !== "line") setPoly([]); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ------------------------------------------------------------------ what to draw
  const preview: Shape | null = drag ? (tool === "rect"
    ? { shape: "rect", x: (drag.x0 + drag.x1) / 2, y: (drag.y0 + drag.y1) / 2, w: Math.max(0.1, Math.abs(drag.x1 - drag.x0)), h: Math.max(0.1, Math.abs(drag.y1 - drag.y0)) }
    : tool === "circle" ? { shape: "circle", x: drag.x0, y: drag.y0, d: Math.max(0.1, 2 * Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0)) }
    : { shape: "polygon", x: drag.x0, y: drag.y0, d: Math.max(0.1, 2 * Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0)), sides: p.sides }) : null;
  const dimList = dims(doc).map((d) => ({ d, g: dimGeometry(doc, d), m: measure(doc, d) })).filter((x) => x.g && x.m != null);
  const dimLabel = (d: Dimension, m: number) => `${d.value != null ? "🔒 " : ""}${fmt(d.value ?? m)}`;
  const dimColor = (d: Dimension) => (bad.has(d.id) ? "#ff5d5d" : d.id === selDim ? "#ffffff" : d.value != null ? "#ffb547" : "#3fe0ff");
  const anchorXYOf = (a: Anchor) => { const s = shapeAt(doc, a.f, a.i); return s ? anchorPos(s, a.p) : null; };
  const pickXY = pick ? anchorXYOf(pick) : null, hoverXY = hover ? anchorXYOf(hover) : null;
  const fs = vb.w / 55;
  const sb = bounds(bodyShapes(lastSaved.current.model));
  const savedCentre: XY | undefined = sb ? [(sb[0] + sb[2]) / 2, (sb[1] + sb[3]) / 2] : undefined;

  // 3D: the same shapes laid on the top face
  const overlay = useMemo<OverlayLine[]>(() => {
    const out: OverlayLine[] = [];
    sketch.forEach((s, i) => out.push({ pts: shapePoints(s), closed: true, color: i === sel ? "#ffffff" : "#ffb547", dashed: i !== sel }));
    if (preview) out.push({ pts: shapePoints(preview), closed: true, color: "#ffb547", dashed: true });
    if (poly.length) out.push({ pts: [...poly, ...(cursor ? [cursor] : [])], color: "#ffb547" });
    if (selFeat) for (const s of cuts[selFeat] ?? []) out.push({ pts: shapePoints(s), closed: true, color: "#ffb547" });
    if (moving && moving.ref.f !== SKETCH) { const s = shapeAt(doc, moving.ref.f, moving.ref.i); if (s) out.push({ pts: shapePoints(s), closed: true, color: "#ffffff" }); }
    for (const { d, g } of dimList) {
      const c = dimColor(d);
      for (const e of g!.ext) out.push({ pts: e, color: c, dashed: true });
      out.push({ pts: g!.line, color: c });
    }
    if (tool === "dim") for (const a of anchors) out.push({ pts: circlePts(a.xy, tol / 5, 8), closed: true, color: "#3fe0ff" });
    if (hoverXY) out.push({ pts: circlePts(hoverXY, tol / 2.5), closed: true, color: "#ffffff" });
    if (pickXY) out.push({ pts: circlePts(pickXY, tol / 2.5), closed: true, color: "#ffb547" });
    if (op === "engrave" && tool === "text") out.push({ pts: circlePts([p.textX, p.textY], tol / 4), closed: true, color: "#ffb547" });
    return out;
  }, [doc, sel, drag, poly, cursor, selFeat, moving, tool, hover, pick, selDim, op, p.textX, p.textY]); // eslint-disable-line react-hooks/exhaustive-deps
  const labels3d: OverlayLabel[] = dimList.map(({ d, g, m }) => ({
    id: d.id, x: g!.label[0], y: g!.label[1], text: dimLabel(d, m!),
    className: bad.has(d.id) ? "bad" : d.id === selDim ? "sel" : d.value != null ? "locked" : "",
    onClick: () => { setSelDim(d.id); setSel(null); setTimeout(() => dimInput.current?.focus(), 30); },
  }));
  const drawHandlers: DrawHandlers | null = tool === "select" ? null : {
    planeZ: T, onDown, onMove, onUp, onCancel, onDouble: () => tool === "line" && closePoly(),
  };

  return (
    <div className="cad">
      <aside className="cad-rail" aria-label="Sketch tools">
        <div className="cad-rail-title">SKETCH</div>
        {TOOLS.map((t) => (
          <button key={t.k} className={`cad-tool${tool === t.k ? " on" : ""}`} aria-pressed={tool === t.k} aria-label={t.label} title={`${t.label} (${t.key})`}
            onClick={() => { setTool(t.k); setPick(null); setHover(null); if (t.k !== "line") setPoly([]); if (t.k === "text") setOp("engrave"); }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" aria-hidden="true">{t.icon}</svg>
          </button>
        ))}
        <button className="cad-tool" aria-label="Import a DXF or SVG drawing" title="Import a DXF or SVG drawing" onClick={() => fileRef.current?.click()}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5" /><path d="M4 17v4h16v-4" /></svg>
        </button>
        <input ref={fileRef} type="file" accept=".dxf,.svg" hidden aria-hidden="true" tabIndex={-1}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void runImport(f, ""); }} data-testid="import-file" />
        <div className="cad-rail-sep" />
        <button className="cad-tool" aria-label="Undo" title="Undo (⌘Z)" disabled={!undoStack.length || busy} onClick={undo}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true"><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 010 12h-3" /></svg>
        </button>
        <button className="cad-tool" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!redoStack.length || busy} onClick={redo}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true"><path d="M15 14l5-5-5-5" /><path d="M20 9H10a6 6 0 000 12h3" /></svg>
        </button>
        <button className="cad-tool" aria-label="Delete selected shape" title="Delete selected shape" disabled={sel === null} onClick={deleteShape}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
        </button>
        <div className="cad-rail-tool mono">{TOOLS.find((t) => t.k === tool)?.label.toUpperCase()}</div>
      </aside>

      <section className="cad-view" aria-label="Workspace">
        <div className="cad-view-head">
          <div>
            <div className="cad-title">{project.name}</div>
            <div className="mono small dim">{W.toFixed(1)} × {L.toFixed(1)} × {T.toFixed(1)} mm · {inch(W)} × {inch(L)} × {inch(T)} in{busy ? " · saving…" : ""}</div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            {adv && (
              <label className="row mono small" style={{ gap: 6 }} title="Grid snap for drawing and moving">SNAP
                <select className="input mono" aria-label="Snap size" value={p.step} onChange={(e) => setP({ ...p, step: Number(e.target.value) })} style={{ minHeight: 40, width: 92, padding: "0 8px" }}>
                  {[0.1, 0.5, 1, 2.5, 5, 10].map((v) => <option key={v} value={v}>{v} mm</option>)}
                  <option value={0}>off</option>
                </select>
              </label>
            )}
            <button className={`chip${view === "2d" ? " on" : ""}`} aria-pressed={view === "2d"} onClick={() => setView("2d")}>Top · sketch</button>
            <button className={`chip${view === "3d" ? " on" : ""}`} aria-pressed={view === "3d"} onClick={() => setView("3d")}>3D</button>
          </div>
        </div>
        {view === "3d" && project.files?.stl
          ? <div className="cad-3d"><Viewer3D key={project.id} viewKey={`cad-${project.id}`} stlUrl={`${project.files.stl}#v=${version}`} material={model.material}
              dims={null} draw={drawHandlers} overlay={overlay} labels={labels3d} modelCentre={savedCentre} /></div>
          : (
          <svg ref={svgRef} className="cad-svg" viewBox={`${vb.x} ${vbY} ${vb.w} ${vb.h}`} preserveAspectRatio="xMidYMid meet"
            onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); const q = toMM(e); onDown(q[0], q[1]); }}
            onPointerMove={(e) => { const q = toMM(e); onMove(q[0], q[1]); }} onPointerUp={onUp} onPointerCancel={onCancel}
            onDoubleClick={() => tool === "line" && closePoly()}
            style={{ cursor: tool === "move" ? (moving ? "grabbing" : "grab") : tool === "select" ? "default" : "crosshair" }}
            role="img" aria-label={`Top view sketch: part ${W.toFixed(0)} by ${L.toFixed(0)} mm with ${sketch.length} new shape(s) drawn and ${dimList.length} measurement(s)`}>
            <defs>
              <pattern id="g10" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M10 0H0V10" fill="none" stroke="rgba(63,224,255,0.08)" vectorEffect="non-scaling-stroke" /></pattern>
              <pattern id="g50" width="50" height="50" patternUnits="userSpaceOnUse"><rect width="50" height="50" fill="url(#g10)" /><path d="M50 0H0V50" fill="none" stroke="rgba(63,224,255,0.18)" vectorEffect="non-scaling-stroke" /></pattern>
              <marker id="arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 1L10 5L0 9z" fill="context-stroke" /></marker>
            </defs>
            <rect x={vb.x} y={vbY} width={vb.w} height={vb.h} fill="url(#g50)" />
            <path d={`M${vb.x} 0H${vb.x + vb.w}M0 ${vbY}V${vbY + vb.h}`} stroke="rgba(63,224,255,0.3)" vectorEffect="non-scaling-stroke" />
            {body.map((s, i) => <polygon key={`b${i}`} points={pts(s)} fill="rgba(63,224,255,0.10)" stroke="#3fe0ff" strokeWidth={1.8} vectorEffect="non-scaling-stroke" />)}
            {Object.entries(cuts).map(([id, ss]) => ss.map((s, i) => (
              <polygon key={`${id}-${i}`} points={pts(s)} fill={id === selFeat ? "rgba(255,181,71,0.22)" : "rgba(5,8,13,0.7)"} stroke={id === selFeat ? "#ffb547" : "#3fe0ff"} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
            )))}
            {model.features.filter((f) => f.type === "engrave" && !f.suppressed).map((f) => f.type === "engrave" && (
              <text key={f.id} x={f.x} y={-f.y} textAnchor="middle" dominantBaseline="central" fontSize={f.height} fontFamily="Rajdhani, sans-serif" fontWeight={700} fill="none" stroke={f.id === selFeat ? "#ffb547" : "#3fe0ff"} strokeWidth={1} vectorEffect="non-scaling-stroke">{f.text}</text>
            ))}
            {sketch.map((s, i) => <polygon key={`s${i}`} points={pts(s)} fill="rgba(255,181,71,0.12)" stroke="#ffb547" strokeWidth={i === sel ? 2.6 : 1.6} strokeDasharray={i === sel ? undefined : "6 4"} vectorEffect="non-scaling-stroke" />)}
            {preview && <polygon points={pts(preview)} fill="rgba(255,181,71,0.08)" stroke="#ffb547" strokeWidth={1.4} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
            {poly.length > 0 && <polyline points={[...poly, ...(cursor ? [cursor] : [])].map(([x, y]) => `${x},${-y}`).join(" ")} fill="none" stroke="#ffb547" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />}
            {poly.map(([x, y], i) => <circle key={i} cx={x} cy={-y} r={vb.w / 300} fill={i === 0 ? "#ffb547" : "#3fe0ff"} />)}
            {op === "engrave" && tool === "text" && <circle cx={p.textX} cy={-p.textY} r={vb.w / 250} fill="#ffb547" />}

            {dimList.map(({ d, g, m }) => {
              const c = dimColor(d);
              const txt = dimLabel(d, m!);
              const tw = txt.length * fs * 0.62 + fs * 0.8;
              return (
                <g key={d.id} className="cad-dim">
                  {g!.ext.map((e, k) => <line key={k} x1={e[0][0]} y1={-e[0][1]} x2={e[1][0]} y2={-e[1][1]} stroke={c} strokeWidth={0.8} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />)}
                  <line x1={g!.line[0][0]} y1={-g!.line[0][1]} x2={g!.line[1][0]} y2={-g!.line[1][1]} stroke={c} strokeWidth={1.3} markerStart="url(#arr)" markerEnd="url(#arr)" vectorEffect="non-scaling-stroke" />
                  <g role="button" aria-label={`Measurement ${fmt(m!)} mm${d.value != null ? ", locked" : ""}`} style={{ cursor: "pointer" }}
                    onPointerDown={(e) => { e.stopPropagation(); setSelDim(d.id); setSel(null); setTimeout(() => dimInput.current?.focus(), 30); }}>
                    <rect x={g!.label[0] - tw / 2} y={-g!.label[1] - fs * 0.75} width={tw} height={fs * 1.5} fill="rgba(5,8,13,0.92)" stroke={c} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                    <text x={g!.label[0]} y={-g!.label[1]} textAnchor="middle" dominantBaseline="central" fontSize={fs} fontFamily="'JetBrains Mono', monospace" fill={c}>{txt}</text>
                  </g>
                </g>
              );
            })}
            {tool === "dim" && anchors.map((c, k) => <circle key={k} cx={c.xy[0]} cy={-c.xy[1]} r={vb.w / 260} fill="#05080d" stroke="#3fe0ff" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
            {hoverXY && <circle cx={hoverXY[0]} cy={-hoverXY[1]} r={vb.w / 140} fill="none" stroke="#fff" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />}
            {pickXY && <circle cx={pickXY[0]} cy={-pickXY[1]} r={vb.w / 140} fill="rgba(255,181,71,0.4)" stroke="#ffb547" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />}
            {pickXY && cursor && <line x1={pickXY[0]} y1={-pickXY[1]} x2={(hoverXY ?? cursor)[0]} y2={-(hoverXY ?? cursor)[1]} stroke="#ffb547" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
          </svg>
        )}
        <div className="cad-readout mono">
          {cursor ? `X ${cursor[0].toFixed(1)} · Y ${cursor[1].toFixed(1)} mm · ` : ""}
          {tool === "dim" && pick ? "now tap the second point" : HINT[tool]}
        </div>
      </section>

      <aside className="cad-panel" aria-label="Operations">
        {imp && (
          <div className="cad-box cad-dimbox" aria-label="Import a drawing">
            <div className="cad-box-title">Import “{imp.file.name}”</div>
            {!imp.r && !imp.err && <p className="dim small">Reading the drawing…</p>}
            {imp.err && <p className="error small" role="alert">{imp.err}</p>}
            {imp.r && <>
              <p className="small" style={{ margin: "0 0 6px" }}>{imp.r.shapes.length} shape{imp.r.shapes.length === 1 ? "" : "s"} · <b className="mono">{fmt(imp.r.size_mm[0])} × {fmt(imp.r.size_mm[1])} mm</b> <span className="dim">({inch(imp.r.size_mm[0])} × {inch(imp.r.size_mm[1])} in)</span></p>
              {imp.r.notes.map((n) => <p key={n} className="small" style={{ color: "var(--warn)", margin: "0 0 4px" }}>⚠ {n}</p>)}
            </>}
            <div className="row" style={{ gap: 6, margin: "6px 0", flexWrap: "wrap" }}>
              <span className="dim small">Units:</span>
              {[["", "From the file"], ["mm", "mm"], ["in", "inches"]].map(([u, l]) => (
                <button key={u} className={`chip${imp.unit === u ? " on" : ""}`} aria-pressed={imp.unit === u} onClick={() => void runImport(imp.file, u)}>{l}</button>
              ))}
            </div>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <button className="btn" disabled={!imp.r || busy} onClick={importToSketch}>Add to the sketch</button>
              <button className="btn" disabled={!imp.r || busy || !imp.r.outer[0]} onClick={importAsOutline} title="The biggest shape becomes the board; everything inside it goes into the sketch, ready to cut">Use as the part outline</button>
              <button className="chip" onClick={() => setImp(null)}>Cancel</button>
            </div>
          </div>
        )}
        {curDim && (
          <div className="cad-box cad-dimbox">
            <div className="cad-box-title">Measurement {bad.has(curDim.id) && <span className="error-text">· can't hold</span>}</div>
            <p className="small" style={{ margin: "0 0 6px" }}>Now <b className="mono">{fmt(measure(doc, curDim) ?? 0)} mm</b> <span className="dim">({inch(measure(doc, curDim) ?? 0)} in)</span>
              {curDim.value != null && <> · locked at <b className="mono">{fmt(curDim.value)} mm</b></>}</p>
            <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); lockDim(); }}>
              <input ref={dimInput} className="input mono" aria-label="Lock this measurement at" placeholder={`${fmt(curDim.value ?? measure(doc, curDim) ?? 0)}  (mm, or 1in, 3/4")`}
                value={dimText} onChange={(e) => setDimText(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
              <button className="btn" type="submit">Lock</button>
            </form>
            <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: "wrap" }}>
              {AXES.map((a) => <button key={a.k} className={`chip${curDim.axis === a.k ? " on" : ""}`} aria-pressed={curDim.axis === a.k} onClick={() => setDim({ axis: a.k })}>{a.label}</button>)}
            </div>
            {bad.has(curDim.id) && <p className="error small" role="alert">This measurement can't be held — it fights another locked one, or that shape can't stretch that way. Unlock one of them or change the direction.</p>}
            <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: "wrap" }}>
              {curDim.value != null && <button className="chip" onClick={() => setDim({ value: null })}>Unlock</button>}
              <button className="chip" onClick={() => setDim({ a: curDim.b, b: curDim.a })} title="Swap which point stays still">Other side moves</button>
              <button className="chip" onClick={() => setDim({ offset: (curDim.offset ?? 12) + 10 })} title="Move the line further out">Line out</button>
              <button className="chip" onClick={() => setDim({ offset: (curDim.offset ?? 12) - 10 })} title="Move the line closer">Line in</button>
              <button className="chip" onClick={() => deleteDim(curDim.id)}>Delete</button>
            </div>
            <p className="dim small" style={{ marginTop: 6 }}>The first point you tapped stays still; the second point moves (or the shape stretches) to keep a locked measurement.</p>
          </div>
        )}
        {adv && selFeat && (() => {
          const f = model.features.find((g) => g.id === selFeat);
          return f ? <FeatureEditor feature={f} busy={busy} onApply={(nf) => void commit({ ...doc, model: { ...model, features: model.features.map((g) => (g.id === nf.id ? nf : g)) } })} /> : null;
        })()}
        <h3 className="cad-h">Operations</h3>
        <div className="cad-ops">
          {OPS.map((o) => <button key={o.k} className={`cad-op${op === o.k ? " on" : ""}`} aria-pressed={op === o.k} onClick={() => setOp(o.k)}>{o.label}</button>)}
        </div>
        <div className="cad-box">
          <div className="cad-box-title">{OPS.find((o) => o.k === op)?.label} {op === "extrude" || op === "cut" ? `· ${sketch.length} shape${sketch.length === 1 ? "" : "s"}` : ""}</div>
          {op === "extrude" && <>
            {field("Height (mm)", p.height, (v) => setP({ ...p, height: v }))}
            <div className="row" style={{ gap: 6 }}>{[6.35, 12.7, 19.05, 25.4].map((v) => <button key={v} className={`chip${Math.abs(p.height - v) < 0.01 ? " on" : ""}`} onClick={() => setP({ ...p, height: v })}>{(v / 25.4).toFixed(2).replace(/0+$/, "").replace(/\.$/, "")} in</button>)}</div>
          </>}
          {op === "cut" && <>
            <label className="row" style={{ gap: 10, minHeight: 44 }}><input type="checkbox" checked={p.through} onChange={(e) => setP({ ...p, through: e.target.checked })} style={{ width: 24, height: 24 }} />All the way through (holes, cut-outs)</label>
            {!p.through && field("Depth (mm)", p.depth, (v) => setP({ ...p, depth: v }))}
          </>}
          {op === "fillet" && <>{field("Radius (mm)", p.radius, (v) => setP({ ...p, radius: v }))}<p className="dim small">Rounds every vertical edge: outside corners and pocket corners.</p></>}
          {op === "chamfer" && <>
            {field("Depth (mm)", p.chSize, (v) => setP({ ...p, chSize: Math.min(6, Math.max(0.3, v)) }), 0.5)}
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <span className="dim small">Cut with a</span>
              <button className={`chip${p.chAngle === 90 ? " on" : ""}`} aria-pressed={p.chAngle === 90} onClick={() => setP({ ...p, chAngle: 90 })}>90° V-bit (45° bevel)</button>
              <button className={`chip${p.chAngle === 60 ? " on" : ""}`} aria-pressed={p.chAngle === 60} onClick={() => setP({ ...p, chAngle: 60 })}>60° V-bit (steeper)</button>
            </div>
            <p className="dim small">Bevels the top outside edge of the part, {(p.chSize * Math.tan((p.chAngle / 2) * Math.PI / 180)).toFixed(1)} mm wide.</p>
          </>}
          {op === "engrave" && <>
            <label className="field"><span>Text</span><input className="input" value={p.text} maxLength={40} onChange={(e) => setP({ ...p, text: e.target.value })} /></label>
            <div className="field-row">{field("Height (mm)", p.textH, (v) => setP({ ...p, textH: v }))}{field("Depth (mm)", p.textDepth, (v) => setP({ ...p, textDepth: v }), 0.1)}</div>
            <p className="dim small">With the Text tool, tap where the text should go (now X {p.textX.toFixed(0)}, Y {p.textY.toFixed(0)}).</p>
          </>}
          {op === "pattern" && <>
            <p className="dim small">Repeats {target ? `“${describe(model.features.find((f) => f.id === target)!)}”` : "a cut"} in a grid.</p>
            <div className="field-row">{field("Across", p.nx, (v) => setP({ ...p, nx: Math.max(1, Math.round(v)) }), 1)}{field("Up", p.ny, (v) => setP({ ...p, ny: Math.max(1, Math.round(v)) }), 1)}</div>
            <div className="field-row">{field("Spacing X (mm)", p.dx, (v) => setP({ ...p, dx: v }))}{field("Spacing Y (mm)", p.dy, (v) => setP({ ...p, dy: v }))}</div>
          </>}
          {op === "mirror" && <>
            <p className="dim small">Copies {target ? `“${describe(model.features.find((f) => f.id === target)!)}”` : "a cut"} to the other side of the part's centre line.</p>
            <div className="row" style={{ gap: 6 }}>
              <button className={`chip${p.axis === "x" ? " on" : ""}`} onClick={() => setP({ ...p, axis: "x" })}>Left ↔ right</button>
              <button className={`chip${p.axis === "y" ? " on" : ""}`} onClick={() => setP({ ...p, axis: "y" })}>Front ↕ back</button>
            </div>
          </>}
          {(op === "extrude" || op === "cut") && tool === "polygon" && field("Polygon sides", p.sides, (v) => setP({ ...p, sides: Math.min(24, Math.max(3, Math.round(v))) }), 1)}
          {err && <p className="error" role="alert">{err}</p>}
          <button className="btn big" style={{ width: "100%", marginTop: 6 }} disabled={busy} onClick={() => void apply()}>{busy ? "Building…" : "Apply"}</button>
        </div>
        {cur && (
          <div className="cad-box">
            <div className="cad-box-title">Selected shape</div>
            {cur.shape === "poly" ? <p className="dim small">Line shape with {cur.points.length} points.</p> : <>
              <div className="field-row">{field("Centre X", cur.x, (v) => setShape({ x: v }, "x"))}{field("Centre Y", cur.y, (v) => setShape({ y: v }, "y"))}</div>
              {cur.shape === "rect" && <div className="field-row">{field("Width", cur.w, (v) => setShape({ w: Math.max(0.5, v) }, "w"))}{field("Height", cur.h, (v) => setShape({ h: Math.max(0.5, v) }, "h"))}{field("Corner R", cur.r ?? 0, (v) => setShape({ r: Math.max(0, v) }, "r"))}</div>}
              {(cur.shape === "circle" || cur.shape === "polygon") && field("Diameter", cur.d, (v) => setShape({ d: Math.max(0.5, v) }, "d"))}
            </>}
          </div>
        )}
        <div className="cad-box">
          <div className="cad-box-title">Material</div>
          <div className="row" style={{ gap: 6 }}>
            {MATERIALS.map(([k, label]) => <button key={k} className={`chip${model.material === k ? " on" : ""}`} disabled={busy} onClick={() => { if (model.material !== k) void commit({ ...doc, model: { ...model, material: k } }); }}>{label}</button>)}
          </div>
        </div>
      </aside>

      <footer className="cad-history" aria-label="Feature history">
        <span className="mono small dim">HISTORY</span>
        {model.features.map((f, i) => (
          <div key={f.id} className={`cad-feat${selFeat === f.id ? " on" : ""}${f.suppressed ? " off" : ""}`}>
            <button className="cad-feat-name" onClick={() => setSelFeat(selFeat === f.id ? null : f.id)} aria-pressed={selFeat === f.id}>{i + 1}. {f.name || describe(f)}</button>
            {selFeat === f.id && <>
              <button className="cad-feat-act" disabled={busy} onClick={() => void commit({ ...doc, model: { ...model, features: model.features.map((g) => (g.id === f.id ? { ...g, suppressed: !g.suppressed } : g)) } })}>{f.suppressed ? "Show" : "Hide"}</button>
              <button className="cad-feat-act" disabled={busy} onClick={() => { void commit({ ...doc, model: removeFeature(model, f.id) }).then((ok) => ok && setSelFeat(null)); }}>Delete</button>
            </>}
          </div>
        ))}
        <div style={{ flex: 1 }} />
        <button className="btn primary" disabled={busy} onClick={() => { if (sketch.length) showError("You have shapes that aren't applied yet — Apply them or delete them first."); else go("make"); }}>Make it →</button>
      </footer>
    </div>
  );
}

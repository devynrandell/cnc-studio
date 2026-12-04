import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { consProblem, DIMENSIONAL, ORIGIN, solveSketch, type ConsType, type Gcs, type SkCons, type SkGeom, type SkPoint, type Sketch } from "@cnc-studio/engine";

type Tool = "select" | "line" | "rect" | "circle" | "arc";
type Pt = [number, number];
const uid = (p: string) => `${p}${Math.random().toString(36).slice(2, 9)}`;
const SNAP_PX = 9;

const CONS_BUTTONS: { t: ConsType; label: string; key?: string }[] = [
  { t: "coincident", label: "Coincident", key: "c" }, { t: "horizontal", label: "Horizontal", key: "h" }, { t: "vertical", label: "Vertical", key: "v" },
  { t: "parallel", label: "Parallel" }, { t: "perpendicular", label: "Perpendicular" }, { t: "tangent", label: "Tangent", key: "t" }, { t: "equal", label: "Equal", key: "e" },
  { t: "point_on", label: "On object", key: "o" }, { t: "midpoint", label: "Midpoint" }, { t: "symmetric", label: "Symmetric" }, { t: "fix", label: "Lock" },
];
const DIM_BUTTONS: { t: ConsType; label: string; key?: string }[] = [
  { t: "distance", label: "Length / distance", key: "d" }, { t: "distance_x", label: "Horizontal distance" }, { t: "distance_y", label: "Vertical distance" },
  { t: "radius", label: "Radius", key: "r" }, { t: "diameter", label: "Diameter" }, { t: "angle", label: "Angle", key: "a" },
];
const SYMBOL: Partial<Record<ConsType, string>> = { coincident: "●", horizontal: "H", vertical: "V", parallel: "∥", perpendicular: "⊥", tangent: "T", equal: "=", point_on: "◦", midpoint: "M", symmetric: "⇋", fix: "🔒" };

/** Current measured value of a dimensional constraint (so adding it doesn't move anything). */
function measure(s: Sketch, t: ConsType, refs: string[]): number {
  const P = new Map(s.points.map((p) => [p.id, p])), G = new Map(s.geoms.map((g) => [g.id, g]));
  const ends = (id: string) => { const g = G.get(id) as Extract<SkGeom, { kind: "line" }>; return [P.get(g.p1)!, P.get(g.p2)!] as const; };
  const radius = (id: string) => { const g = G.get(id)!; if (g.kind === "circle") return g.r; if (g.kind === "arc") { const c = P.get(g.c)!, a = P.get(g.s)!; return Math.hypot(a.x - c.x, a.y - c.y); } return 0; };
  const isLine = (id: string) => G.get(id)?.kind === "line";
  if (t === "radius") return radius(refs[0]!);
  if (t === "diameter") return 2 * radius(refs[0]!);
  if (t === "angle") {
    const [a1, b1] = ends(refs[0]!), [a2, b2] = ends(refs[1]!);
    let d = (Math.atan2(b2.y - a2.y, b2.x - a2.x) - Math.atan2(b1.y - a1.y, b1.x - a1.x)) * 180 / Math.PI;
    while (d > 180) d -= 360; while (d <= -180) d += 360;
    return d;
  }
  const [p, q] = isLine(refs[0]!) ? ends(refs[0]!) : [P.get(refs[0]!)!, refs[1] && !isLine(refs[1]) ? P.get(refs[1])! : null];
  if (t === "distance_x") return q!.x - p.x;
  if (t === "distance_y") return q!.y - p.y;
  if (refs[1] && isLine(refs[1])) { const [a, b] = ends(refs[1]); const L = Math.hypot(b.x - a.x, b.y - a.y) || 1; return Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / L; }
  return Math.hypot(q!.x - p.x, q!.y - p.y);
}
const round = (v: number, n = 3) => Math.round(v * 10 ** n) / 10 ** n;

/** FreeCAD-style 2D sketcher: draw lines, rectangles, circles and arcs; constrain them; the planegcs solver keeps everything consistent. */
export function SketchEditor({ sketch, gcs, onChange, onClose, title }: { sketch: Sketch; gcs: Gcs; onChange: (s: Sketch) => void; onClose: () => void; title: string }) {
  const [sk, setSk] = useState(sketch);
  const [tool, setTool] = useState<Tool>("line");
  const [construction, setConstruction] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [view, setView] = useState({ s: 4, ox: 0, oy: 0 });     // px per mm, screen offset of the origin
  const [hover, setHover] = useState<Pt | null>(null);
  const [snapId, setSnapId] = useState<string | null>(null);
  const [clicks, setClicks] = useState<{ pt: Pt; id: string | null }[]>([]);
  const [status, setStatus] = useState<{ dof: number; ok: boolean; msg: string | null; conflicting: string[] }>({ dof: -1, ok: true, msg: null, conflicting: [] });
  const [grid, setGrid] = useState(true);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: "pan" | "point"; id?: string; start: Pt; view: typeof view; moved: boolean } | null>(null);
  const [size, setSize] = useState({ w: 800, h: 560 });
  const chainStart = useRef<string | null>(null);

  // fit on open
  useEffect(() => {
    const el = svg.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    const pts = sketch.points;
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    for (const g of sketch.geoms) if (g.kind === "circle") { const c = pts.find((p) => p.id === g.c)!; xs.push(c.x - g.r, c.x + g.r); ys.push(c.y - g.r, c.y + g.r); }
    const w = el.clientWidth || 800, h = el.clientHeight || 560;
    const x0 = Math.min(-10, ...xs), x1 = Math.max(60, ...xs), y0 = Math.min(-10, ...ys), y1 = Math.max(40, ...ys);
    const s = Math.min(w / (x1 - x0), h / (y1 - y0)) * 0.8;
    setView({ s, ox: w / 2 - ((x0 + x1) / 2) * s, oy: h / 2 + ((y0 + y1) / 2) * s });
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toScreen = useCallback((x: number, y: number): Pt => [view.ox + x * view.s, view.oy - y * view.s], [view]);
  const toWorld = useCallback((sx: number, sy: number): Pt => [(sx - view.ox) / view.s, (view.oy - sy) / view.s], [view]);
  const P = useMemo(() => new Map(sk.points.map((p) => [p.id, p])), [sk]);
  const G = useMemo(() => new Map(sk.geoms.map((g) => [g.id, g])), [sk]);
  const usedPoints = useMemo(() => { const u = new Set<string>([ORIGIN]); for (const g of sk.geoms) for (const id of g.kind === "line" ? [g.p1, g.p2] : g.kind === "circle" ? [g.c] : [g.c, g.s, g.e]) u.add(id); return u; }, [sk]);

  /** Solve and commit. Returns false (and keeps the old sketch) if the constraints conflict. */
  const commit = useCallback((next: Sketch, dragPt?: { id: string; x: number; y: number }, quiet = false): boolean => {
    const r = solveSketch(gcs, next, dragPt);
    if (!r.ok) {
      const names = r.conflicting.map((id) => next.cons.find((c) => c.id === id)?.type.replace("_", " ")).filter(Boolean);
      if (!quiet) setStatus({ dof: r.dof, ok: false, msg: `That conflicts with other constraints${names.length ? ` (${[...new Set(names)].join(", ")})` : ""}. Nothing was changed.`, conflicting: r.conflicting });
      return false;
    }
    setSk(r.sketch);
    setStatus({ dof: r.dof, ok: true, msg: r.redundant.length ? "Some constraints say the same thing twice — you can delete the extra ones." : null, conflicting: [] });
    if (!dragPt) onChange(r.sketch);
    return true;
  }, [gcs, onChange]);
  useEffect(() => { commit(sketch, undefined, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ----------------------------------------------------------------------------------------- picking
  const snapStep = view.s > 20 ? 0.1 : view.s > 4 ? 1 : 5;
  const pick = (sx: number, sy: number): { pt: Pt; id: string | null } => {
    let best: string | null = null, bd = SNAP_PX;
    for (const p of sk.points) { if (!usedPoints.has(p.id)) continue; const [x, y] = toScreen(p.x, p.y); const d = Math.hypot(x - sx, y - sy); if (d < bd) { bd = d; best = p.id; } }
    if (best) { const p = P.get(best)!; return { pt: [p.x, p.y], id: best }; }
    let [x, y] = toWorld(sx, sy);
    if (grid) { x = Math.round(x / snapStep) * snapStep; y = Math.round(y / snapStep) * snapStep; }
    return { pt: [x, y], id: null };
  };
  const pickItem = (sx: number, sy: number): string | null => {
    for (const p of sk.points) { if (!usedPoints.has(p.id)) continue; const [x, y] = toScreen(p.x, p.y); if (Math.hypot(x - sx, y - sy) < SNAP_PX) return p.id; }
    const [wx, wy] = toWorld(sx, sy), tol = SNAP_PX / view.s;
    for (const g of sk.geoms) {
      if (g.kind === "line") {
        const a = P.get(g.p1)!, b = P.get(g.p2)!, dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((wx - a.x) * dx + (wy - a.y) * dy) / L2));
        if (Math.hypot(a.x + t * dx - wx, a.y + t * dy - wy) < tol) return g.id;
      } else {
        const c = P.get(g.c)!;
        const r = g.kind === "circle" ? g.r : Math.hypot(P.get(g.s)!.x - c.x, P.get(g.s)!.y - c.y);
        if (Math.abs(Math.hypot(wx - c.x, wy - c.y) - r) < tol) {
          if (g.kind === "circle") return g.id;
          const s = P.get(g.s)!, e = P.get(g.e)!;
          const a0 = Math.atan2(s.y - c.y, s.x - c.x); let a1 = Math.atan2(e.y - c.y, e.x - c.x), a = Math.atan2(wy - c.y, wx - c.x);
          while (a1 <= a0) a1 += 2 * Math.PI; while (a < a0) a += 2 * Math.PI;
          if (a <= a1) return g.id;
        }
      }
    }
    return null;
  };

  // ----------------------------------------------------------------------------------------- drawing
  const pointFor = (c: { pt: Pt; id: string | null }, add: SkPoint[]): string => {
    if (c.id) return c.id;
    const id = uid("p"); add.push({ id, x: c.pt[0], y: c.pt[1] }); return id;
  };
  const autoHV = (a: Pt, b: Pt, lid: string): SkCons[] => {
    const ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI);
    if (ang < 2 || ang > 178) return [{ id: uid("k"), type: "horizontal", refs: [lid] }];
    if (Math.abs(ang - 90) < 2) return [{ id: uid("k"), type: "vertical", refs: [lid] }];
    return [];
  };
  const place = (c: { pt: Pt; id: string | null }) => {
    const all = [...clicks, c];
    const pts: SkPoint[] = [];
    if (tool === "line" && all.length === 2) {
      const [a, b] = all as [{ pt: Pt; id: string | null }, { pt: Pt; id: string | null }];
      if (Math.hypot(a.pt[0] - b.pt[0], a.pt[1] - b.pt[1]) < 1e-6) return;
      const ia = pointFor(a, pts), ib = pointFor(b, pts), lid = uid("l");
      chainStart.current ??= ia;
      const ok = commit({ ...sk, points: [...sk.points, ...pts], geoms: [...sk.geoms, { id: lid, kind: "line", p1: ia, p2: ib, construction }], cons: [...sk.cons, ...autoHV(a.pt, b.pt, lid)] });
      // keep drawing from the end, unless the outline just closed
      if (ok && ib !== chainStart.current) setClicks([{ pt: b.pt, id: ib }]);
      else { setClicks([]); chainStart.current = null; }
      return;
    }
    if (tool === "rect" && all.length === 2) {
      const [a, b] = all.map((x) => x.pt) as [Pt, Pt];
      if (Math.abs(a[0] - b[0]) < 1e-6 || Math.abs(a[1] - b[1]) < 1e-6) return;
      const ids = [pointFor(all[0]!, pts), uid("p"), pointFor(all[1]!, pts), uid("p")];
      pts.push({ id: ids[1]!, x: b[0], y: a[1] }, { id: ids[3]!, x: a[0], y: b[1] });
      const ls = [0, 1, 2, 3].map(() => uid("l"));
      const geoms: SkGeom[] = ls.map((id, i) => ({ id, kind: "line", p1: ids[i]!, p2: ids[(i + 1) % 4]!, construction }));
      const cons: SkCons[] = [{ id: uid("k"), type: "horizontal", refs: [ls[0]!] }, { id: uid("k"), type: "horizontal", refs: [ls[2]!] }, { id: uid("k"), type: "vertical", refs: [ls[1]!] }, { id: uid("k"), type: "vertical", refs: [ls[3]!] }];
      commit({ ...sk, points: [...sk.points, ...pts], geoms: [...sk.geoms, ...geoms], cons: [...sk.cons, ...cons] }); setClicks([]); return;
    }
    if (tool === "circle" && all.length === 2) {
      const [a, b] = all as [{ pt: Pt; id: string | null }, { pt: Pt; id: string | null }];
      const r = Math.hypot(b.pt[0] - a.pt[0], b.pt[1] - a.pt[1]); if (r < 1e-4) return;
      const ic = pointFor(a, pts);
      commit({ ...sk, points: [...sk.points, ...pts], geoms: [...sk.geoms, { id: uid("g"), kind: "circle", c: ic, r, construction }] }); setClicks([]); return;
    }
    if (tool === "arc" && all.length === 3) {
      const [c, s, e] = all as [{ pt: Pt; id: string | null }, { pt: Pt; id: string | null }, { pt: Pt; id: string | null }];
      const r = Math.hypot(s.pt[0] - c.pt[0], s.pt[1] - c.pt[1]); if (r < 1e-4) return;
      const ae = Math.atan2(e.pt[1] - c.pt[1], e.pt[0] - c.pt[0]);
      const end: { pt: Pt; id: string | null } = e.id ? e : { pt: [c.pt[0] + r * Math.cos(ae), c.pt[1] + r * Math.sin(ae)], id: null };
      // drawn clockwise? swap so the arc runs counter-clockwise from start to end
      const cross = (s.pt[0] - c.pt[0]) * (e.pt[1] - c.pt[1]) - (s.pt[1] - c.pt[1]) * (e.pt[0] - c.pt[0]);
      const [first, last] = cross >= 0 ? [s, end] : [end, s];
      const ic = pointFor(c, pts), is = pointFor(first, pts), ie = pointFor(last, pts);
      commit({ ...sk, points: [...sk.points, ...pts], geoms: [...sk.geoms, { id: uid("g"), kind: "arc", c: ic, s: is, e: ie, construction }] }); setClicks([]); return;
    }
    setClicks(all);
  };

  // ----------------------------------------------------------------------------------------- pointer
  const local = (e: React.PointerEvent | React.WheelEvent): Pt => { const r = svg.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const onDown = (e: React.PointerEvent) => {
    const [sx, sy] = local(e);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (e.button === 1 || e.button === 2 || (tool === "select" && !pickItem(sx, sy))) { drag.current = { kind: "pan", start: [sx, sy], view, moved: false }; return; }
    if (tool === "select") {
      const id = pickItem(sx, sy)!;
      if (P.has(id) && id !== ORIGIN) drag.current = { kind: "point", id, start: [sx, sy], view, moved: false };
      setSel(e.shiftKey || e.metaKey || e.ctrlKey ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : sel.includes(id) && sel.length > 1 ? sel : [id]);
      return;
    }
    place(pick(sx, sy));
  };
  const onMove = (e: React.PointerEvent) => {
    const [sx, sy] = local(e);
    const d = drag.current;
    if (d?.kind === "pan") { d.moved = true; setView({ ...d.view, ox: d.view.ox + sx - d.start[0], oy: d.view.oy + sy - d.start[1] }); return; }
    if (d?.kind === "point") { d.moved = true; const [x, y] = toWorld(sx, sy); commit(sk, { id: d.id!, x, y }, true); return; }
    const p = pick(sx, sy);
    setHover(p.pt); setSnapId(p.id);
  };
  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (d?.kind === "pan" && !d.moved && tool === "select") setSel([]);
    if (d?.kind === "point" && d.moved) commit(sk);
  };
  const onWheel = (e: React.WheelEvent) => {
    const [sx, sy] = local(e);
    const k = Math.exp(-e.deltaY * 0.0015), s = Math.max(0.05, Math.min(500, view.s * k));
    const [wx, wy] = toWorld(sx, sy);
    setView({ s, ox: sx - wx * s, oy: sy + wy * s });
  };

  // ----------------------------------------------------------------------------------------- constraints and editing
  const canApply = (t: ConsType) => !consProblem(sk, { id: "x", type: t, refs: sel, value: DIMENSIONAL.includes(t) ? 1 : undefined });
  const applyCons = (t: ConsType) => {
    if (!canApply(t)) { setStatus({ ...status, msg: `Select ${consHelp(t)} first.` }); return; }
    const value = DIMENSIONAL.includes(t) ? round(measure(sk, t, sel), 4) : undefined;
    if (t === "fix" && sk.cons.some((c) => c.type === "fix" && c.refs[0] === sel[0])) return;
    const id = uid("k");
    // a new dimension is selected straight away so its value can be typed in
    if (commit({ ...sk, cons: [...sk.cons, { id, type: t, refs: [...sel], value }] }) && value !== undefined) setSel([id]);
  };
  const setValue = (id: string, v: number) => commit({ ...sk, cons: sk.cons.map((c) => (c.id === id ? { ...c, value: v } : c)) });
  const remove = (ids: string[]) => {
    const gone = new Set(ids.filter((id) => id !== ORIGIN));
    // deleting a point deletes the shapes that use it
    for (const g of sk.geoms) if ((g.kind === "line" ? [g.p1, g.p2] : g.kind === "circle" ? [g.c] : [g.c, g.s, g.e]).some((p) => gone.has(p))) gone.add(g.id);
    const geoms = sk.geoms.filter((g) => !gone.has(g.id));
    const keepPts = new Set<string>([ORIGIN]); for (const g of geoms) for (const id of g.kind === "line" ? [g.p1, g.p2] : g.kind === "circle" ? [g.c] : [g.c, g.s, g.e]) keepPts.add(id);
    const points = sk.points.filter((p) => keepPts.has(p.id));
    const alive = new Set([...points.map((p) => p.id), ...geoms.map((g) => g.id)]);
    const cons = sk.cons.filter((c) => !gone.has(c.id) && c.refs.every((r) => alive.has(r)));
    commit({ points, geoms, cons }); setSel([]);
  };
  const toggleConstruction = () => commit({ ...sk, geoms: sk.geoms.map((g) => (sel.includes(g.id) ? { ...g, construction: !g.construction } : g)) });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input,textarea,select")) return;
      if (e.key === "Escape") { if (clicks.length) { setClicks([]); chainStart.current = null; } else if (tool !== "select") setTool("select"); else setSel([]); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && sel.length) { e.preventDefault(); remove(sel); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const all = [...CONS_BUTTONS, ...DIM_BUTTONS].find((b) => b.key === e.key.toLowerCase());
      if (tool === "select" && all && sel.length) { e.preventDefault(); applyCons(all.t); return; }
      const tk: Record<string, Tool> = { l: "line", g: "rect", c: "circle", a: "arc", s: "select" };
      if (tool !== "select" || !sel.length) { const t = tk[e.key.toLowerCase()]; if (t) { setTool(t); setClicks([]); chainStart.current = null; } }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  // ----------------------------------------------------------------------------------------- render
  const consById = new Set(status.conflicting);
  const color = (id: string, construction?: boolean) => (sel.includes(id) ? "#ffd84a" : construction ? "#5aa0ff" : status.dof === 0 ? "#7fe08a" : "#e8eef5");
  const gridLines = useMemo(() => {
    if (!grid) return null;
    const step = snapStep < 1 ? 1 : snapStep === 1 ? 10 : 50;
    const [x0, y1] = toWorld(0, 0), [x1, y0] = toWorld(size.w, size.h);
    const out: React.ReactElement[] = [];
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) { const [sx] = toScreen(x, 0); out.push(<line key={`gx${x}`} x1={sx} x2={sx} y1={0} y2={size.h} stroke={Math.abs(x) < 1e-9 ? "#3a5a7a" : "#182330"} />); }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) { const [, sy] = toScreen(0, y); out.push(<line key={`gy${y}`} y1={sy} y2={sy} x1={0} x2={size.w} stroke={Math.abs(y) < 1e-9 ? "#3a5a7a" : "#182330"} />); }
    return out;
  }, [grid, snapStep, size, toWorld, toScreen]);

  const geomEls = sk.geoms.map((g) => {
    const col = color(g.id, g.construction), dash = g.construction ? "6 4" : undefined, w = sel.includes(g.id) ? 3 : 2;
    if (g.kind === "line") { const a = P.get(g.p1)!, b = P.get(g.p2)!; const [x1, y1] = toScreen(a.x, a.y), [x2, y2] = toScreen(b.x, b.y); return <line key={g.id} x1={x1} y1={y1} x2={x2} y2={y2} stroke={col} strokeWidth={w} strokeDasharray={dash} />; }
    const c = P.get(g.c)!; const [cx, cy] = toScreen(c.x, c.y);
    if (g.kind === "circle") return <circle key={g.id} cx={cx} cy={cy} r={g.r * view.s} fill="none" stroke={col} strokeWidth={w} strokeDasharray={dash} />;
    const s = P.get(g.s)!, e = P.get(g.e)!, r = Math.hypot(s.x - c.x, s.y - c.y) * view.s;
    const [sx, sy] = toScreen(s.x, s.y), [ex, ey] = toScreen(e.x, e.y);
    let sweep = Math.atan2(e.y - c.y, e.x - c.x) - Math.atan2(s.y - c.y, s.x - c.x); while (sweep <= 0) sweep += 2 * Math.PI;
    return <path key={g.id} d={`M ${sx} ${sy} A ${r} ${r} 0 ${sweep > Math.PI ? 1 : 0} 0 ${ex} ${ey}`} fill="none" stroke={col} strokeWidth={w} strokeDasharray={dash} />;
  });
  const dimEls = sk.cons.filter((c) => DIMENSIONAL.includes(c.type)).map((c) => {
    const pts = c.refs.flatMap((r) => { const g = G.get(r); if (!g) return P.get(r) ? [P.get(r)!] : []; return g.kind === "line" ? [P.get(g.p1)!, P.get(g.p2)!] : [P.get(g.c)!]; });
    const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length, my = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const [x, y] = toScreen(mx, my);
    const txt = c.type === "angle" ? `${round(Math.abs(c.value!), 2)}°` : `${c.type === "radius" ? "R" : c.type === "diameter" ? "⌀" : c.type === "distance_x" ? "↔" : c.type === "distance_y" ? "↕" : ""}${round(Math.abs(c.value!), 3)}`;
    return <g key={c.id} className="sk-dim" onPointerDown={(e) => { e.stopPropagation(); setSel([c.id]); }}>
      <rect x={x - 4} y={y - 22} width={txt.length * 8 + 10} height={18} fill={consById.has(c.id) ? "#5a1d1d" : sel.includes(c.id) ? "#4a4020" : "#13202e"} stroke="#2c4a66" />
      <text x={x + 1} y={y - 8} fill="#cfe9ff" fontSize={12} fontFamily="JetBrains Mono, monospace">{txt}</text></g>;
  });
  const symEls = sk.cons.filter((c) => !DIMENSIONAL.includes(c.type) && c.type !== "coincident").map((c, i) => {
    const g = G.get(c.refs[0]!), p = P.get(c.refs[0]!);
    let x = 0, y = 0;
    if (g?.kind === "line") { const a = P.get(g.p1)!, b = P.get(g.p2)!; [x, y] = toScreen((a.x + b.x) / 2, (a.y + b.y) / 2); }
    else if (g) { const ce = P.get(g.c)!; [x, y] = toScreen(ce.x, ce.y); } else if (p) [x, y] = toScreen(p.x, p.y);
    return <text key={c.id} x={x + 6 + (i % 3) * 2} y={y + 16} fill={consById.has(c.id) ? "#ff7a7a" : sel.includes(c.id) ? "#ffd84a" : "#7fb6e8"} fontSize={11}
      style={{ cursor: "pointer" }} onPointerDown={(e) => { e.stopPropagation(); setSel([c.id]); }}>{SYMBOL[c.type]}</text>;
  });
  const ptEls = sk.points.filter((p) => usedPoints.has(p.id)).map((p) => {
    const [x, y] = toScreen(p.x, p.y);
    const fixed = p.id === ORIGIN || sk.cons.some((c) => c.type === "fix" && c.refs[0] === p.id);
    return <circle key={p.id} cx={x} cy={y} r={p.id === snapId ? 6 : sel.includes(p.id) ? 5 : 3.5} fill={sel.includes(p.id) ? "#ffd84a" : fixed ? "#ff9a4a" : "#e8eef5"} stroke="#05080d" strokeWidth={1} />;
  });
  // preview of what is being drawn
  let preview: React.ReactElement | null = null;
  if (hover && clicks.length && tool !== "select") {
    const a = clicks[0]!.pt, [hx, hy] = toScreen(hover[0], hover[1]), [ax, ay] = toScreen(a[0], a[1]);
    if (tool === "line") preview = <line x1={ax} y1={ay} x2={hx} y2={hy} stroke="#ffd84a" strokeDasharray="4 3" />;
    else if (tool === "rect") preview = <rect x={Math.min(ax, hx)} y={Math.min(ay, hy)} width={Math.abs(hx - ax)} height={Math.abs(hy - ay)} fill="none" stroke="#ffd84a" strokeDasharray="4 3" />;
    else if (tool === "circle" || (tool === "arc" && clicks.length === 1)) preview = <circle cx={ax} cy={ay} r={Math.hypot(hx - ax, hy - ay)} fill="none" stroke="#ffd84a" strokeDasharray="4 3" />;
    else if (tool === "arc") { const r = Math.hypot(clicks[1]!.pt[0] - a[0], clicks[1]!.pt[1] - a[1]) * view.s; preview = <circle cx={ax} cy={ay} r={r} fill="none" stroke="#ffd84a44" strokeDasharray="2 4" />; }
  }
  const hint = tool === "line" ? (clicks.length ? "Click the next point. Click the first point to close, or Esc to stop." : "Click where the line starts. Ends snap to existing points.")
    : tool === "rect" ? (clicks.length ? "Click the opposite corner." : "Click one corner.") : tool === "circle" ? (clicks.length ? "Click to set the radius." : "Click the centre.")
    : tool === "arc" ? ["Click the centre.", "Click where the arc starts.", "Click where it ends."][clicks.length] : "Click to select (shift adds). Drag points to move them. Drag empty space to pan; scroll to zoom.";
  const selCons = sel.length === 1 ? sk.cons.find((c) => c.id === sel[0]) : undefined;

  return (
    <div className="sketcher">
      <div className="sketcher-bar">
        <b className="sketcher-title">✎ {title}</b>
        <span className="cad3d-group" role="radiogroup" aria-label="Drawing tool">
          {([["select", "Select (S)"], ["line", "Line (L)"], ["rect", "Rectangle (G)"], ["circle", "Circle (C)"], ["arc", "Arc (A)"]] as const).map(([t, l]) => (
            <button key={t} role="radio" aria-checked={tool === t} className={`btn${tool === t ? " primary" : ""}`} onClick={() => { setTool(t); setClicks([]); chainStart.current = null; }}>{l}</button>))}
        </span>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={construction} onChange={(e) => setConstruction(e.target.checked)} />Construction</label>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} />Grid snap</label>
        <span className={`sketcher-status ${!status.ok ? "bad" : status.dof === 0 ? "full" : ""}`} role="status">
          {!status.ok ? "Conflict" : status.dof === 0 ? "Fully constrained" : status.dof > 0 ? `${status.dof} degree${status.dof === 1 ? "" : "s"} of freedom left` : ""}
        </span>
        <button className="btn primary" onClick={onClose}>Close sketch</button>
      </div>
      <div className="sketcher-body">
        <div className="sketcher-side">
          <h4>Constraints</h4>
          <div className="sketcher-btns">{CONS_BUTTONS.map((b) => <button key={b.t} className="btn" disabled={!canApply(b.t)} title={`For ${consHelp(b.t)}${b.key ? ` (key ${b.key.toUpperCase()})` : ""}`} onClick={() => applyCons(b.t)}>{SYMBOL[b.t]} {b.label}</button>)}</div>
          <h4>Dimensions</h4>
          <div className="sketcher-btns">{DIM_BUTTONS.map((b) => <button key={b.t} className="btn" disabled={!canApply(b.t)} title={`For ${consHelp(b.t)}${b.key ? ` (key ${b.key.toUpperCase()})` : ""}`} onClick={() => applyCons(b.t)}>{b.label}</button>)}</div>
          <h4>Edit</h4>
          <div className="sketcher-btns">
            <button className="btn" disabled={!sel.some((id) => G.has(id))} onClick={toggleConstruction}>Toggle construction</button>
            <button className="btn" disabled={!sel.length} onClick={() => remove(sel)}>Delete (Del)</button>
          </div>
          {selCons && DIMENSIONAL.includes(selCons.type) && <DimInput key={selCons.id} c={selCons} onSet={(v) => setValue(selCons.id, v)} />}
          <p className="small dim" style={{ marginTop: 10 }}>{sel.length ? `${sel.length} selected. Greyed-out buttons don't fit what's selected (hover for what they need).` : "Select points or lines (Select tool, shift-click to add), then pick a constraint. Click a dimension to change its value."}</p>
        </div>
        <div className="sketcher-canvas">
          <svg ref={svg} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}
            onDoubleClick={() => { setClicks([]); chainStart.current = null; }} style={{ cursor: tool === "select" ? "default" : "crosshair" }}>
            {gridLines}
            {geomEls}{preview}{ptEls}{symEls}{dimEls}
          </svg>
          <div className="sketcher-hint small">{status.msg ? <span className="error">{status.msg}</span> : hint}{hover && <span className="mono dim"> · {round(hover[0], 2)}, {round(hover[1], 2)} mm</span>}</div>
        </div>
      </div>
    </div>
  );
}

const consHelp = (t: ConsType) => ({
  coincident: "two points", horizontal: "a line, or two points", vertical: "a line, or two points", parallel: "two lines", perpendicular: "two lines",
  tangent: "a line and a circle/arc, or two circles/arcs", equal: "two lines, or two circles/arcs", fix: "a point", point_on: "a point, then a line, circle or arc",
  midpoint: "a point, then a line", symmetric: "two points, then a line", distance: "a line, two points, or a point and a line", distance_x: "two points, or a line",
  distance_y: "two points, or a line", radius: "a circle or arc", diameter: "a circle or arc", angle: "two lines",
}[t]);

function DimInput({ c, onSet }: { c: SkCons; onSet: (v: number) => void }) {
  const [t, setT] = useState(String(round(c.value ?? 0, 4)));
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); ref.current?.select(); }, []);
  const go = () => { const v = Number(t); if (Number.isFinite(v)) onSet(c.type === "angle" || c.type === "distance_x" || c.type === "distance_y" ? Math.sign(c.value || 1) * Math.abs(v) : v); };
  return <label className="field" style={{ marginTop: 10 }}><span>{c.type === "angle" ? "Angle (degrees)" : `${c.type.replace("_", " ")} (mm)`}</span>
    <input ref={ref} className="input mono" type="number" step="any" value={t} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(); }} onBlur={go} /></label>;
}

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { useApp } from "../state";

const BED_W = 610, BED_H = 460;                       // mm, the machine's work area
type Pt = [number, number];                           // mm, Y up
type Mode = "cutout" | "engrave" | "pocket";
interface Cleaned { paths: { points: Pt[]; closed: boolean }[]; notes: string[] }

const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: "cutout", label: "Cut out", hint: "Cut the shape out of the board" },
  { key: "engrave", label: "Engrave", hint: "Carve along your lines" },
  { key: "pocket", label: "Pocket", hint: "Carve away the inside of the shape" },
];
const DEPTHS = [{ mm: 0.8, label: "Shallow engrave" }, { mm: 1.5, label: "Medium" }, { mm: 3, label: "Deep" }, { mm: 6, label: "Very deep" }];
const THICK = [{ label: "1/4 in", mm: 6.35 }, { label: "1/2 in", mm: 12.7 }, { label: "3/4 in", mm: 19.05 }];
const MATERIALS = [{ label: "Pine", key: "pine" }, { label: "Hardwood", key: "hardwood" }, { label: "Plywood", key: "plywood" }, { label: "MDF", key: "mdf" }];
const PENS = [{ label: "Fine", px: 2 }, { label: "Medium", px: 4 }, { label: "Bold", px: 7 }];
const inch = (mm: number) => `${(mm / 25.4).toFixed(2)} in`;

export function Draw() {
  const { setProjectId, go, showError } = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [strokes, setStrokes] = useState<Pt[][]>([]);
  const live = useRef<Pt[] | null>(null);
  const activePointer = useRef<number | null>(null);
  const penSeen = useRef(false);
  const [mode, setMode] = useState<Mode>("cutout");
  const [thick, setThick] = useState(12.7);
  const [depthIdx, setDepthIdx] = useState(1);
  const [material, setMaterial] = useState("hardwood");
  const [pen, setPen] = useState(1);
  const [units, setUnits] = useState<"mm" | "in">("mm");
  const [symmetry, setSymmetry] = useState(false);
  const [cleaned, setCleaned] = useState<Cleaned | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [scale, setScale] = useState(1);              // px per mm

  const penMm = (PENS[pen].px / scale);

  const draw = useCallback(() => {
    const c = canvas.current; if (!c) return;
    const ctx = c.getContext("2d")!;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = BED_W * scale, H = BED_H * scale;
    ctx.fillStyle = "#1c242d"; ctx.fillRect(0, 0, W, H);
    // grid: minor every 10 mm (or 1/4 in), major every 50 mm (or 1 in)
    const minor = units === "mm" ? 10 : 25.4 / 4, major = units === "mm" ? 50 : 25.4;
    for (let x = 0; x <= BED_W + 0.01; x += minor) {
      const isMajor = Math.abs(x / major - Math.round(x / major)) < 0.001;
      ctx.strokeStyle = isMajor ? "#52606e" : "#2b3641"; ctx.lineWidth = isMajor ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(x * scale, 0); ctx.lineTo(x * scale, H); ctx.stroke();
    }
    for (let y = 0; y <= BED_H + 0.01; y += minor) {
      const isMajor = Math.abs(y / major - Math.round(y / major)) < 0.001;
      ctx.strokeStyle = isMajor ? "#52606e" : "#2b3641"; ctx.lineWidth = isMajor ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(0, H - y * scale); ctx.lineTo(W, H - y * scale); ctx.stroke();
    }
    ctx.fillStyle = "#8fa0b0"; ctx.font = "13px system-ui";
    for (let x = major * 2; x < BED_W; x += major * 2) ctx.fillText(units === "mm" ? `${Math.round(x)}` : `${Math.round(x / 25.4)}"`, x * scale + 3, H - 4);
    for (let y = major * 2; y < BED_H; y += major * 2) ctx.fillText(units === "mm" ? `${Math.round(y)}` : `${Math.round(y / 25.4)}"`, 3, H - y * scale - 3);
    const path = (pts: Pt[], closed = false) => {
      if (pts.length === 0) return;
      ctx.beginPath(); ctx.moveTo(pts[0][0] * scale, H - pts[0][1] * scale);
      for (const p of pts.slice(1)) ctx.lineTo(p[0] * scale, H - p[1] * scale);
      if (closed) ctx.closePath();
      ctx.stroke();
    };
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.lineWidth = PENS[pen].px;
    ctx.strokeStyle = cleaned ? "rgba(244,247,250,0.35)" : "#f4f7fa";
    for (const s of strokes) path(s);
    if (live.current) path(live.current);
    if (cleaned) {                                     // cleaned vectors overlay
      ctx.strokeStyle = "#3ddc84"; ctx.lineWidth = 3;
      for (const p of cleaned.paths) path(p.points, p.closed);
    }
  }, [scale, strokes, cleaned, units, pen]);

  // fit the bed into the available space and keep the backing store sharp
  useEffect(() => {
    const el = wrap.current!, c = canvas.current!;
    const fit = () => {
      const s = Math.min(el.clientWidth / BED_W, el.clientHeight / BED_H);
      if (!(s > 0)) return;
      setScale(s);
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(BED_W * s * dpr); c.height = Math.round(BED_H * s * dpr);
      c.style.width = `${BED_W * s}px`; c.style.height = `${BED_H * s}px`;
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(draw, [draw, scale]);

  const toMm = (e: React.PointerEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / scale, BED_H - (e.clientY - r.top) / scale];
  };
  // palm safety: once a pen is seen, ignore touch; ignore big contact areas; only one pointer draws at a time
  const accept = (e: React.PointerEvent) => {
    if (e.pointerType === "pen") { penSeen.current = true; return true; }
    if (e.pointerType === "touch") { if (penSeen.current) return false; if (Math.max(e.width, e.height) > 45) return false; }
    return true;
  };
  const down = (e: React.PointerEvent) => {
    if (activePointer.current !== null || !accept(e) || cleaned) return;
    activePointer.current = e.pointerId;
    canvas.current!.setPointerCapture(e.pointerId);
    live.current = [toMm(e)]; draw();
  };
  const move = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointer.current || !live.current) return;
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [e.nativeEvent as PointerEvent];
    const r = canvas.current!.getBoundingClientRect();
    for (const ev of evs) live.current.push([(ev.clientX - r.left) / scale, BED_H - (ev.clientY - r.top) / scale]);
    draw();
  };
  const up = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointer.current) return;
    activePointer.current = null;
    const s = live.current; live.current = null;
    if (s && s.length > 1) setStrokes((st) => [...st, s]); else draw();
  };

  const depth = mode === "cutout" ? thick : DEPTHS[depthIdx].mm;
  const body = (create: boolean) => ({
    strokes: strokes.map((s) => s.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100])),
    mode, thickness_mm: thick, depth_mm: mode === "cutout" ? null : Math.min(depth, thick - 1), material, symmetry: symmetry ? "auto" : null, create, name: "My drawing",
  });
  const tidy = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.sketch(body(false)); setCleaned({ paths: r.paths as Cleaned["paths"], notes: r.notes }); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const accept_ = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.sketch(body(true)); if (r.project) { setProjectId(r.project.id); go("design"); } }
    catch (e) { setErr((e as Error).message); showError((e as Error).message); } finally { setBusy(false); }
  };
  const bbox = strokes.flat();
  const w = bbox.length ? Math.max(...bbox.map((p) => p[0])) - Math.min(...bbox.map((p) => p[0])) : 0;
  const h = bbox.length ? Math.max(...bbox.map((p) => p[1])) - Math.min(...bbox.map((p) => p[1])) : 0;

  return (
    <div className="draw">
      <div className="draw-canvas" ref={wrap}>
        <canvas ref={canvas} className="sketch" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          aria-label="Drawing area, the size of the machine bed" />
      </div>
      <aside className="draw-side">
        <div className="card">
          <div className="seg" role="radiogroup" aria-label="What should the machine do?">
            {MODES.map((m) => <button key={m.key} role="radio" aria-checked={mode === m.key} className={mode === m.key ? "on" : ""} onClick={() => { setMode(m.key); setCleaned(null); }}>{m.label}</button>)}
          </div>
          <p className="dim small" style={{ margin: "8px 0 0" }}>{MODES.find((m) => m.key === mode)!.hint}</p>
        </div>
        <div className="card">
          <div className="dim small" style={{ fontWeight: 700 }}>Board thickness</div>
          <div className="chips">{THICK.map((t) => <button key={t.mm} className={`chip${thick === t.mm ? "" : " soft"}`} onClick={() => setThick(t.mm)}>{t.label}</button>)}</div>
          <div className="dim small" style={{ fontWeight: 700 }}>Material</div>
          <div className="chips">{MATERIALS.map((m) => <button key={m.key} className={`chip${material === m.key ? "" : " soft"}`} onClick={() => setMaterial(m.key)}>{m.label}</button>)}</div>
          {mode === "cutout" ? <p><b>All the way through</b> <span className="dim">({thick} mm)</span></p> : (
            <>
              <label htmlFor="depth" className="dim small" style={{ fontWeight: 700 }}>How deep?</label>
              <input id="depth" className="slider" type="range" min={0} max={DEPTHS.length - 1} step={1} value={depthIdx} onChange={(e) => { setDepthIdx(+e.target.value); setCleaned(null); }} />
              <p style={{ margin: 0 }}><b>{DEPTHS[depthIdx].label}</b> <span className="dim">{DEPTHS[depthIdx].mm} mm ({inch(DEPTHS[depthIdx].mm)})</span></p>
            </>
          )}
        </div>
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <div className="chips" style={{ margin: 0 }}>{PENS.map((p, i) => <button key={p.label} className={`chip${pen === i ? "" : " soft"}`} onClick={() => setPen(i)}>{p.label}</button>)}</div>
            <button className="chip soft" onClick={() => setUnits(units === "mm" ? "in" : "mm")} aria-label="Switch grid units">{units === "mm" ? "mm" : "inch"}</button>
          </div>
          <p className="dim small" style={{ margin: "8px 0 0" }}>Pen width: {penMm.toFixed(1)} mm ({inch(penMm)}) on the board{strokes.length > 0 && ` · drawing ${w.toFixed(0)} × ${h.toFixed(0)} mm (${inch(w)} × ${inch(h)})`}</p>
          <label className="row" style={{ marginTop: 10, minHeight: 56 }}><input type="checkbox" className="check" checked={symmetry} onChange={(e) => { setSymmetry(e.target.checked); setCleaned(null); }} /> Make both sides match</label>
        </div>
        {cleaned && <div className="card accent" role="status"><b>Here is the tidied-up shape (green).</b>{cleaned.notes.map((n) => <p key={n} className="small" style={{ margin: "6px 0 0" }}>• {n}</p>)}</div>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row">
          <button className="btn" disabled={strokes.length === 0 || busy} onClick={() => { setStrokes((s) => s.slice(0, -1)); setCleaned(null); }}>↶ Undo</button>
          <button className="btn" disabled={strokes.length === 0 || busy} onClick={() => { setStrokes([]); setCleaned(null); }}>Clear</button>
          {!cleaned
            ? <button className="btn primary big" style={{ flex: 1 }} disabled={strokes.length === 0 || busy} onClick={() => void tidy()}>{busy ? "Working…" : "Tidy up my drawing"}</button>
            : <><button className="btn" onClick={() => setCleaned(null)}>Draw more</button><button className="btn primary big" style={{ flex: 1 }} disabled={busy} onClick={() => void accept_()}>{busy ? "Working…" : "Looks good — make it"}</button></>}
        </div>
      </aside>
    </div>
  );
}

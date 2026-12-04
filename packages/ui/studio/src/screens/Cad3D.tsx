import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PRIM_DEFAULT, PRIM_LABEL, deleteFeature, emptyDoc, emptySketch, liveBodies, type BodyMesh, type Doc3D, type Feature, type Gcs, type Primitive, type Sketch, type SketchPlane, type SketchWire, type Vec3 } from "@cnc-studio/engine";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { Cad3DView } from "../components/Cad3DView";
import { SketchEditor } from "../components/SketchEditor";
import { sketchSolver } from "../cad3d/solver";
import { kernel3d } from "../cad3d/kernel";
import { queuePrintFile } from "./PrintMake";
import { useApp } from "../state";

const uid = () => Math.random().toString(36).slice(2, 10);
const bytesToB64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const download = (bytes: Uint8Array, name: string, type: string) => {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
};
const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, "");
const OP_LABEL = { union: "Join", cut: "Cut", intersect: "Keep overlap" } as const;
const PLANE_LABEL: Record<SketchPlane, string> = { XY: "XY (top)", XZ: "XZ (front)", YZ: "YZ (side)" };
const ICON: Record<Feature["type"], string> = { primitive: "■", import: "⇩", boolean: "⊕", sketch: "✎", pad: "▲", pocket: "▼", revolve: "↻" };
type SketchF = Extract<Feature, { type: "sketch" }>;

/** Advanced: the full 3D CAD workspace (OpenCASCADE). Stage 1: solids, import, booleans, move/rotate, STEP/STL out, print. */
export function Cad3D() {
  const { projectId, setProjectId, go, profile, showError } = useApp();
  const [project, setProject] = useState<Project | null>(null);
  const [list, setList] = useState<Project[] | null>(null);

  useEffect(() => {
    setProject(null);
    if (projectId) api.project(projectId).then((p) => setProject(p.object_type === "cad3d" ? p : null)).catch(() => setProject(null));
    api.projects().then((ps) => setList(ps.filter((p) => p.object_type === "cad3d"))).catch(() => setList([]));
  }, [projectId]);

  const create = async () => {
    try { const p = await api.createCad3d(); setProjectId(p.id); setProject(p); } catch (e) { showError((e as Error).message); }
  };
  if (!project) return (
    <div className="make">
      <h1>3D CAD <span className="adv-tag">ADVANCED</span></h1>
      <section className="card">
        <h2>Full 3D modelling</h2>
        <p className="dim">Solid shapes, joining and cutting them, moving and turning, STEP and STL import and export — on the same geometry kernel FreeCAD uses (OpenCASCADE). Sketches, fillets, drawings and assemblies are coming next.</p>
        <button className="btn primary big" onClick={() => void create()}>New 3D part</button>
      </section>
      {list && list.length > 0 && <section className="card" style={{ marginTop: 16 }}>
        <h2>Your 3D parts</h2>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(180px,1fr))", gap: 12 }}>
          {list.map((p) => <button key={p.id} className="matcard" onClick={() => setProjectId(p.id)}>
            {p.thumbnail_url ? <img src={p.thumbnail_url} alt="" style={{ width: "100%", aspectRatio: "4/3", objectFit: "cover" }} /> : <span className="swatch" />}
            <b>{p.name}</b><span className="dim small">{new Date(p.updated * 1000).toLocaleDateString()}</span></button>)}
        </div>
      </section>}
    </div>
  );
  return <Workspace key={project.id} project={project} printer={(profile?.kind ?? "router") === "printer"} goMake={() => go("make")} />;
}

function Workspace({ project, printer, goMake }: { project: Project; printer: boolean; goMake: () => void }) {
  const [doc, setDocRaw] = useState<Doc3D>(project.cad3d ?? emptyDoc());
  const [past, setPast] = useState<Doc3D[]>([]);
  const [future, setFuture] = useState<Doc3D[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [bodies, setBodies] = useState<BodyMesh[]>([]);
  const [wires, setWires] = useState<SketchWire[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [gcs, setGcs] = useState<Gcs | null>(null);
  const [plane, setPlane] = useState<SketchPlane>("XY");
  const [errors, setErrors] = useState<{ id: string; message: string }[]>([]);
  const [kstate, setKstate] = useState(kernel3d.start());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState<"saved" | "saving" | "unsaved">("saved");
  const [name, setName] = useState(project.name);
  const [fitKey, setFitKey] = useState(0);
  const snap = useRef<string | null>(null);
  const firstBuild = useRef(true);
  const fileIn = useRef<HTMLInputElement>(null);

  useEffect(() => kernel3d.onState(setKstate), []);
  const setDoc = useCallback((d: Doc3D) => { setPast((p) => [...p.slice(-49), doc]); setFuture([]); setDocRaw(d); setSaved("unsaved"); }, [doc]);
  const undo = () => { if (!past.length) return; setFuture((f) => [doc, ...f]); setDocRaw(past[past.length - 1]!); setPast(past.slice(0, -1)); setSaved("unsaved"); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, doc]); setDocRaw(future[0]!); setFuture(future.slice(1)); setSaved("unsaved"); };

  // rebuild after every change
  useEffect(() => {
    if (kstate !== "ready") return;
    let stale = false;
    const t = setTimeout(async () => {
      try {
        const r = await kernel3d.build(doc);
        if (stale) return;
        setBodies(r.bodies); setWires(r.sketches ?? []); setErrors(r.errors);
        if (firstBuild.current && r.bodies.length) { firstBuild.current = false; setFitKey((k) => k + 1); }
      } catch (e) { if (!stale) setErrors([{ id: "", message: (e as Error).message }]); }
    }, 120);
    return () => { stale = true; clearTimeout(t); };
  }, [doc, kstate]);

  // autosave
  useEffect(() => {
    if (saved !== "unsaved") return;
    const t = setTimeout(async () => {
      setSaved("saving");
      try { await api.saveCad3d(project.id, doc, snap.current, name); setSaved("saved"); } catch (e) { setMsg((e as Error).message); setSaved("unsaved"); }
    }, 900);
    return () => clearTimeout(t);
  }, [doc, saved, name, project.id]);

  const byId = useMemo(() => new Map(doc.features.map((f) => [f.id, f])), [doc]);
  const live = useMemo(() => liveBodies(doc), [doc]);
  const errOf = (id: string) => errors.find((e) => e.id === id)?.message;
  const focus = sel.length ? byId.get(sel[sel.length - 1]!) ?? null : null;
  const replace = (f: Feature) => setDoc({ ...doc, features: doc.features.map((x) => (x.id === f.id ? f : x)) });

  const addPrim = (k: Primitive["kind"]) => {
    const n = doc.features.filter((f) => f.type === "primitive" && f.prim.kind === k).length + 1;
    const f: Feature = { id: uid(), name: `${PRIM_LABEL[k]} ${n}`, type: "primitive", prim: structuredClone(PRIM_DEFAULT[k]), place: { at: [0, 0, 0], rot: [0, 0, 0] } };
    setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]);
    if (!bodies.length) setTimeout(() => setFitKey((x) => x + 1), 400);
  };
  const lastBody = () => live[live.length - 1];
  const newSketch = () => {
    const n = doc.features.filter((f) => f.type === "sketch").length + 1;
    const f: Feature = { id: uid(), name: `Sketch ${n}`, type: "sketch", plane, offset: 0, sketch: emptySketch() };
    setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]); openSketch(f.id);
  };
  const openSketch = (id: string) => {
    setMsg(null);
    sketchSolver().then((g) => { setGcs(g); setEditing(id); }, () => setMsg("The sketch solver could not start in this browser."));
  };
  const fromSketch = (type: "pad" | "pocket" | "revolve") => {
    const sk = focus?.type === "sketch" ? focus : null;
    if (!sk) { setMsg("Select a sketch first."); return; }
    const target = lastBody();
    if (type === "pocket" && !target) { setMsg("A pocket cuts into a body — make a body first (for example Pad a sketch)."); return; }
    const n = doc.features.filter((f) => f.type === type).length + 1;
    const name = `${type === "pad" ? "Pad" : type === "pocket" ? "Pocket" : "Revolve"} ${n}`;
    const f: Feature = type === "pad" ? { id: uid(), name, type, sketch: sk.id, length: 10, mode: target ? "join" : "new", target }
      : type === "pocket" ? { id: uid(), name, type, sketch: sk.id, depth: 5, target: target! }
      : { id: uid(), name, type, sketch: sk.id, axis: "v", angle: 360, mode: "new" };
    // the sketch is used up: hide it like FreeCAD does
    setDoc({ ...doc, features: [...doc.features.map((x) => (x.id === sk.id ? { ...x, hidden: true } : x)), f] }); setSel([f.id]);
    if (!bodies.length) setTimeout(() => setFitKey((x) => x + 1), 500);
  };
  const importFile = async (file: File) => {
    const ext = file.name.toLowerCase().split(".").pop();
    const format = ext === "step" || ext === "stp" ? "step" : ext === "stl" ? "stl" : null;
    if (!format) { setMsg("Choose a STEP (.step, .stp) or STL file. IGES is coming with the next stage."); return; }
    if (file.size > 20e6) { setMsg("That file is over 20 MB — too big to keep in a project."); return; }
    const f: Feature = { id: uid(), name: file.name.slice(0, 80), type: "import", format, filename: file.name, data: bytesToB64(new Uint8Array(await file.arrayBuffer())), place: { at: [0, 0, 0], rot: [0, 0, 0] } };
    setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]); setTimeout(() => setFitKey((x) => x + 1), 800);
  };
  const combine = (op: "union" | "cut" | "intersect") => {
    const bodiesSel = sel.filter((id) => live.includes(id));
    if (bodiesSel.length < 2) { setMsg("Select two or more bodies: click the one to keep first, then shift-click the others."); return; }
    const [target, ...tools] = bodiesSel;
    const f: Feature = { id: uid(), name: `${OP_LABEL[op]} ${doc.features.filter((x) => x.type === "boolean").length + 1}`, type: "boolean", op, target: target!, tools };
    setDoc({ ...doc, features: [...doc.features, f] }); setSel([target!]); setMsg(null);
  };
  const remove = () => { let d = doc; for (const id of sel) d = deleteFeature(d, id); setDoc(d); setSel([]); };
  const toggleHide = (id: string) => { const f = byId.get(id); if (f) replace({ ...f, hidden: !f.hidden }); };
  const duplicate = () => {
    const f = focus; if (!f || (f.type !== "primitive" && f.type !== "import" && f.type !== "sketch")) return;
    const c = { ...structuredClone(f), id: uid(), name: `${f.name} copy` } as Feature;
    if (c.type === "primitive" || c.type === "import") c.place.at = [c.place.at[0] + 10, c.place.at[1] + 10, c.place.at[2]];
    setDoc({ ...doc, features: [...doc.features, c] }); setSel([c.id]);
  };
  const doExport = async (format: "step" | "stl") => {
    setBusy(true); setMsg(null);
    try {
      const ids = sel.filter((id) => live.includes(id));
      const bytes = await kernel3d.export(doc, format, ids.length ? ids : undefined);
      download(bytes, `${name.replace(/[^\w-]+/g, "_") || "part"}.${format === "step" ? "step" : "stl"}`, format === "step" ? "application/step" : "model/stl");
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const toPrinter = async () => {
    setBusy(true); setMsg(null);
    try {
      const ids = sel.filter((id) => live.includes(id));
      const bytes = await kernel3d.export(doc, "stl", ids.length ? ids : undefined);
      queuePrintFile(new File([bytes as Uint8Array<ArrayBuffer>], `${name.replace(/[^\w-]+/g, "_") || "part"}.stl`, { type: "model/stl" }));
      goMake();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const onSnapshot = useCallback((png: string) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement("canvas"); c.width = 320; c.height = Math.round((320 * img.height) / img.width); c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height); snap.current = c.toDataURL("image/jpeg", 0.8); };
    img.src = png;
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input,textarea,select")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && sel.length) { e.preventDefault(); remove(); }
      else if (e.key === "Escape") setSel([]);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  const selBodies = bodies.filter((b) => sel.includes(b.id));
  const kernelMsg = kstate === "ready" ? null : kstate === "loading" ? "Loading the 3D kernel (about 7 MB, once)…" : `The 3D kernel didn't start: ${kstate.replace(/^failed: /, "")}`;

  return (
    <div className="cad3d">
      <div className="cad3d-top">
        <input className="input cad3d-name" aria-label="Part name" value={name} onChange={(e) => { setName(e.target.value); setSaved("unsaved"); }} />
        <span className="dim small" role="status">{saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Unsaved changes"}</span>
        <div className="cad3d-tools" role="toolbar" aria-label="3D tools">
          <span className="cad3d-group">
            <select className="input" aria-label="Sketch plane" value={plane} onChange={(e) => setPlane(e.target.value as SketchPlane)} style={{ width: "auto", minHeight: 36 }}>
              {(Object.keys(PLANE_LABEL) as SketchPlane[]).map((p) => <option key={p} value={p}>{PLANE_LABEL[p]}</option>)}</select>
            <button className="btn primary" disabled={kstate !== "ready"} onClick={newSketch}>New sketch</button>
            <button className="btn" disabled={focus?.type !== "sketch"} onClick={() => fromSketch("pad")} title="Extrude the selected sketch into a solid">Pad</button>
            <button className="btn" disabled={focus?.type !== "sketch" || !live.length} onClick={() => fromSketch("pocket")} title="Cut the selected sketch into a body">Pocket</button>
            <button className="btn" disabled={focus?.type !== "sketch"} onClick={() => fromSketch("revolve")} title="Spin the selected sketch around an axis">Revolve</button>
          </span>
          <span className="cad3d-group">{(Object.keys(PRIM_LABEL) as Primitive["kind"][]).map((k) => <button key={k} className="btn" disabled={kstate !== "ready"} onClick={() => addPrim(k)}>{PRIM_LABEL[k]}</button>)}</span>
          <span className="cad3d-group">
            <input ref={fileIn} type="file" accept=".step,.stp,.stl" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importFile(f); }} />
            <button className="btn" disabled={kstate !== "ready"} onClick={() => fileIn.current?.click()}>Import STEP / STL</button>
          </span>
          <span className="cad3d-group">{(["union", "cut", "intersect"] as const).map((op) => <button key={op} className="btn" disabled={sel.filter((id) => live.includes(id)).length < 2} onClick={() => combine(op)} title={op === "cut" ? "Cut the other selected bodies out of the first" : op === "union" ? "Join the selected bodies into the first" : "Keep only where the selected bodies overlap"}>{OP_LABEL[op]}</button>)}</span>
          <span className="cad3d-group">
            <button className="btn" disabled={!focus || !["primitive", "import", "sketch"].includes(focus.type)} onClick={duplicate}>Duplicate</button>
            <button className="btn" disabled={!sel.length} onClick={remove}>Delete</button>
            <button className="btn" disabled={!past.length} onClick={undo} aria-label="Undo">↶</button>
            <button className="btn" disabled={!future.length} onClick={redo} aria-label="Redo">↷</button>
          </span>
          <span className="cad3d-group">
            <button className="btn" disabled={busy || !bodies.length} onClick={() => void doExport("step")}>Export STEP</button>
            <button className="btn" disabled={busy || !bodies.length} onClick={() => void doExport("stl")}>Export STL</button>
            {printer && <button className="btn primary" disabled={busy || !bodies.length} onClick={() => void toPrinter()}>Print it</button>}
          </span>
        </div>
      </div>
      {(kernelMsg || msg) && <p className={kernelMsg?.startsWith("The 3D kernel didn't") || msg ? "error" : "dim"} role="alert" style={{ margin: "6px 0" }}>{kernelMsg ?? msg}</p>}

      <div className="cad3d-body">
        <aside className="cad3d-tree card" aria-label="Model tree">
          <h3>Model</h3>
          {!doc.features.length && <p className="dim small">Add a shape or import a STEP/STL file to start.</p>}
          <ul>
            {doc.features.map((f) => {
              const isBody = live.includes(f.id), on = sel.includes(f.id), err = errOf(f.id);
              const used = !isBody && (f.type === "primitive" || f.type === "import");
              const label = f.type === "boolean" ? `${OP_LABEL[f.op]}: ${byId.get(f.target)?.name ?? "?"} with ${f.tools.map((t) => byId.get(t)?.name ?? "?").join(", ")}`
                : f.type === "pad" || f.type === "pocket" || f.type === "revolve" ? `${f.name} (${byId.get(f.sketch)?.name ?? "?"}${f.type === "pocket" || f.mode !== "new" ? ` → ${byId.get(f.target ?? "")?.name ?? "?"}` : ""})` : f.name;
              return (
                <li key={f.id} className={`${on ? "on" : ""}${used ? " used" : ""}${err ? " bad" : ""}`}>
                  <button className="cad3d-node" onDoubleClick={() => { if (f.type === "sketch") openSketch(f.id); }} onClick={(e) => setSel(e.shiftKey || e.metaKey || e.ctrlKey ? (on ? sel.filter((x) => x !== f.id) : [...sel, f.id]) : [f.id])} title={err ?? label}>
                    <span className="mono dim small">{ICON[f.type]}</span> {label}{err && " ⚠"}
                  </button>
                  {(isBody || f.type === "sketch") && <button className="chip" aria-label={f.hidden ? `Show ${f.name}` : `Hide ${f.name}`} onClick={() => toggleHide(f.id)}>{f.hidden ? "◌" : "◉"}</button>}
                </li>
              );
            })}
          </ul>
          <p className="dim small">Click to select, shift-click to add. Join / Cut / Keep overlap use the first selected body as the one that stays.</p>
        </aside>

        <div className="cad3d-main">
          {editing && gcs && byId.get(editing)?.type === "sketch" ? (
            <SketchEditor key={editing} gcs={gcs} sketch={(byId.get(editing) as SketchF).sketch} title={`${byId.get(editing)!.name} — ${PLANE_LABEL[(byId.get(editing) as SketchF).plane]}`}
              onChange={(sk: Sketch) => { const f = byId.get(editing) as SketchF; if (f) replace({ ...f, sketch: sk }); }}
              onClose={() => setEditing(null)} />
          ) : <>
          <Cad3DView bodies={bodies} sketches={wires} selected={sel} fitKey={fitKey} onSnapshot={onSnapshot}
            onSelect={(id, add) => setSel(id ? (add ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : [id]) : [])} />
          <div className="row small dim" style={{ gap: 14, marginTop: 6, flexWrap: "wrap" }}>
            <button className="chip" onClick={() => setFitKey((k) => k + 1)}>Fit all</button>
            {selBodies.map((b) => <span key={b.id}><b>{b.name}</b>: {fmt(b.bbox[3] - b.bbox[0])} × {fmt(b.bbox[4] - b.bbox[1])} × {fmt(b.bbox[5] - b.bbox[2])} mm{b.volume_mm3 ? ` · ${fmt(b.volume_mm3 / 1000)} cm³` : ""}</span>)}
          </div>
          </>}
        </div>

        <aside className="cad3d-props card" aria-label="Properties">
          <h3>Properties</h3>
          {!focus ? <p className="dim small">Select something to change it.</p> : <Props f={focus} onChange={replace} error={errOf(focus.id)} names={byId} live={live} onEditSketch={openSketch} />}
        </aside>
      </div>
    </div>
  );
}

function N({ label, value, onChange, min, step = 1 }: { label: string; value: number; onChange: (v: number) => void; min?: number; step?: number }) {
  const [t, setT] = useState(String(value));
  useEffect(() => setT(String(value)), [value]);
  const commit = () => { const v = Number(t); if (Number.isFinite(v) && (min === undefined || v >= min) && v !== value) onChange(v); else setT(String(value)); };
  return <label className="field"><span>{label}</span><input className="input mono" type="number" step={step} value={t} onChange={(e) => setT(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} /></label>;
}
function V3({ label, value, onChange, min, step = 1 }: { label: string; value: Vec3; onChange: (v: Vec3) => void; min?: number; step?: number }) {
  return <div><div className="small dim" style={{ marginTop: 8 }}>{label}</div><div className="cad3d-v3">{(["X", "Y", "Z"] as const).map((a, i) => (
    <N key={a} label={a} value={value[i]!} min={min} step={step} onChange={(v) => { const n = [...value] as Vec3; n[i] = v; onChange(n); }} />))}</div></div>;
}

function Props({ f, onChange, error, names, live, onEditSketch }: { f: Feature; onChange: (f: Feature) => void; error?: string; names: Map<string, Feature>; live: string[]; onEditSketch: (id: string) => void }) {
  const targetPick = (value: string | undefined, set: (t: string) => void, label: string) => (
    <label className="field"><span>{label}</span><select className="input" value={value ?? ""} onChange={(e) => set(e.target.value)}>
      <option value="" disabled>Choose a body</option>
      {live.filter((id) => id !== f.id).map((id) => <option key={id} value={id}>{names.get(id)?.name ?? id}</option>)}</select></label>);
  const Check = ({ label, value, set }: { label: string; value: boolean; set: (v: boolean) => void }) => (
    <label className="small" style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 36 }}><input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} style={{ width: 20, height: 20, flex: "none" }} /><span>{label}</span></label>);
  return (
    <div className="cad3d-propform">
      <label className="field"><span>Name</span><input className="input" value={f.name} maxLength={80} onChange={(e) => onChange({ ...f, name: e.target.value })} /></label>
      {error && <p className="error small">{error}</p>}
      {f.type === "primitive" && (() => {
        const p = f.prim;
        const set = (q: Partial<Primitive>) => onChange({ ...f, prim: { ...p, ...q } as Primitive });
        return <>
          {p.kind === "box" && <V3 label="Size (mm)" value={p.size} min={0.001} onChange={(size) => set({ size } as Partial<Primitive>)} />}
          {p.kind === "cylinder" && <><N label="Radius (mm)" value={p.r} min={0.001} onChange={(r) => set({ r })} /><N label="Height (mm)" value={p.h} min={0.001} onChange={(h) => set({ h })} /></>}
          {p.kind === "sphere" && <N label="Radius (mm)" value={p.r} min={0.001} onChange={(r) => set({ r })} />}
          {p.kind === "cone" && <><N label="Bottom radius (mm)" value={p.r1} min={0} onChange={(r1) => set({ r1 })} /><N label="Top radius (mm)" value={p.r2} min={0} onChange={(r2) => set({ r2 })} /><N label="Height (mm)" value={p.h} min={0.001} onChange={(h) => set({ h })} /></>}
          {p.kind === "tube" && <><N label="Outer radius (mm)" value={p.r} min={0.002} onChange={(r) => set({ r })} /><N label="Wall (mm)" value={p.wall} min={0.001} step={0.5} onChange={(wall) => set({ wall })} /><N label="Height (mm)" value={p.h} min={0.001} onChange={(h) => set({ h })} /></>}
        </>;
      })()}
      {f.type === "import" && <>
        <p className="small dim">{f.format.toUpperCase()} file: {f.filename}</p>
        <N label="Scale" value={f.scale ?? 1} min={0.0001} step={0.1} onChange={(scale) => onChange({ ...f, scale })} />
        <p className="small dim">Tip: a file drawn in inches imports 25.4× too small — set the scale to 25.4.</p>
      </>}
      {f.type === "sketch" && <>
        <label className="field"><span>Plane</span><select className="input" value={f.plane} onChange={(e) => onChange({ ...f, plane: e.target.value as SketchPlane })}>
          {(Object.keys(PLANE_LABEL) as SketchPlane[]).map((p) => <option key={p} value={p}>{PLANE_LABEL[p]}</option>)}</select></label>
        <N label="Offset from the plane (mm)" value={f.offset} onChange={(offset) => onChange({ ...f, offset })} />
        <button className="btn primary" onClick={() => onEditSketch(f.id)}>Edit sketch</button>
        <p className="small dim">{f.sketch.geoms.length} shapes, {f.sketch.cons.length} constraints. Double-click a sketch in the model tree to edit it.</p>
      </>}
      {(f.type === "pad" || f.type === "revolve") && <>
        <label className="field"><span>Makes</span><select className="input" value={f.mode} onChange={(e) => { const mode = e.target.value as "new" | "join" | "cut"; onChange({ ...f, mode, target: mode === "new" ? undefined : f.target ?? live[live.length - 1] }); }}>
          <option value="new">A new body</option><option value="join" disabled={!live.length}>Joined to a body</option><option value="cut" disabled={!live.length}>Cut from a body</option></select></label>
        {f.mode !== "new" && targetPick(f.target, (target) => onChange({ ...f, target }), f.mode === "cut" ? "Cut from" : "Join to")}
      </>}
      {f.type === "pad" && <>
        <N label="Length (mm)" value={f.length} min={0.001} onChange={(length) => onChange({ ...f, length })} />
        <Check label="Other direction" value={!!f.reversed} set={(reversed) => onChange({ ...f, reversed })} />
        <Check label="Both directions equally (symmetric)" value={!!f.symmetric} set={(symmetric) => onChange({ ...f, symmetric })} />
      </>}
      {f.type === "pocket" && <>
        {targetPick(f.target, (target) => onChange({ ...f, target }), "Cut into")}
        <Check label="Through all" value={!!f.through} set={(through) => onChange({ ...f, through })} />
        {!f.through && <N label="Depth (mm)" value={f.depth} min={0.001} onChange={(depth) => onChange({ ...f, depth })} />}
        <Check label="Other direction" value={!!f.reversed} set={(reversed) => onChange({ ...f, reversed })} />
      </>}
      {f.type === "revolve" && (() => {
        const sk = names.get(f.sketch);
        const axes = sk?.type === "sketch" ? sk.sketch.geoms.filter((g) => g.kind === "line" && g.construction) : [];
        return <>
          <label className="field"><span>Axis</span><select className="input" value={f.axis} onChange={(e) => onChange({ ...f, axis: e.target.value })}>
            <option value="v">Sketch vertical axis</option><option value="h">Sketch horizontal axis</option>
            {axes.map((g, i) => <option key={g.id} value={g.id}>Construction line {i + 1}</option>)}</select></label>
          <N label="Angle (degrees)" value={f.angle} min={0.01} step={15} onChange={(angle) => onChange({ ...f, angle: Math.min(360, angle) })} />
          <p className="small dim">The outline must not cross the axis. Draw a construction line in the sketch to spin around your own axis.</p>
        </>;
      })()}
      {(f.type === "primitive" || f.type === "import") && <>
        <V3 label="Position (mm)" value={f.place.at} onChange={(at) => onChange({ ...f, place: { ...f.place, at } })} />
        <V3 label="Rotation (degrees)" value={f.place.rot} step={15} onChange={(rot) => onChange({ ...f, place: { ...f.place, rot } })} />
        <label className="field"><span>Colour</span><input className="input" type="color" value={f.color ?? "#5ab0ff"} onChange={(e) => onChange({ ...f, color: e.target.value })} /></label>
      </>}
      {f.type === "boolean" && <>
        <label className="field"><span>Operation</span><select className="input" value={f.op} onChange={(e) => onChange({ ...f, op: e.target.value as typeof f.op })}>
          <option value="union">Join</option><option value="cut">Cut</option><option value="intersect">Keep overlap</option></select></label>
        <p className="small dim">Changes <b>{names.get(f.target)?.name}</b> using {f.tools.map((t) => names.get(t)?.name).join(", ")}.</p>
      </>}
    </div>
  );
}

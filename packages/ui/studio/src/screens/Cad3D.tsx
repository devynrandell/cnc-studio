import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PRIM_DEFAULT, PRIM_LABEL, billOfMaterials, bomCsv, changesBody, componentSources, deleteFeature, emptyDoc, emptySketch, liveBodies, type BodyMesh, type Doc3D, type Feature, type Gcs, type Primitive, type Sketch, type SketchPlane, type SketchWire, type Vec3 } from "@cnc-studio/engine";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { Cad3DView, type PickMode, type PickRef } from "../components/Cad3DView";
import { SketchEditor } from "../components/SketchEditor";
import { DrawingPanel } from "../components/DrawingPanel";
import { sketchSolver } from "../cad3d/solver";
import { kernel3d, type Refs } from "../cad3d/kernel";
import { queuePrintFile } from "./PrintMake";
import { useApp } from "../state";

const uid = () => Math.random().toString(36).slice(2, 10);
const FACE_SKETCH = "__face_sketch";
const bytesToB64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const download = (bytes: Uint8Array, name: string, type: string) => {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
};
const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, "");
const OP_LABEL = { union: "Join", cut: "Cut", intersect: "Keep overlap" } as const;
const PLANE_LABEL: Record<SketchPlane, string> = { XY: "XY (top)", XZ: "XZ (front)", YZ: "YZ (side)", custom: "on a face" };
const STD_PLANES: SketchPlane[] = ["XY", "XZ", "YZ"];
const ICON: Record<Feature["type"], string> = { primitive: "■", import: "⇩", boolean: "⊕", sketch: "✎", pad: "▲", pocket: "▼", revolve: "↻", fillet: "◜", chamfer: "◸", shell: "□", draft: "⏢", hole: "◉", linear_pattern: "⋯", polar_pattern: "✲", mirror: "⇋", loft: "⌂", sweep: "〰", component: "⧉", joint: "⚭" };
const MOD_LABEL: Partial<Record<Feature["type"], string>> = { fillet: "Fillet", chamfer: "Chamfer", shell: "Shell", draft: "Draft", hole: "Hole", linear_pattern: "Linear pattern", polar_pattern: "Polar pattern", mirror: "Mirror", loft: "Loft", sweep: "Sweep", joint: "Joint" };
const JOINT_LABEL = { fixed: "Fixed", revolute: "Hinge (turns)", slider: "Slider (slides)", cylindrical: "Turns and slides" } as const;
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
        <p className="dim">Sketches with constraints, pads, pockets, fillets, shells, holes, patterns, lofts and sweeps, assemblies with joints, 2D drawings, STEP and STL — on the same geometry kernel FreeCAD uses (OpenCASCADE). Then make 3D toolpaths or print it.</p>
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
  const kind = profile?.kind ?? "router";
  return <Workspace key={project.id} project={project} printer={kind === "printer"} mill={!["printer", "laser", "plasma"].includes(kind)} goMake={() => go("make")}
    openCam={(id) => { setProjectId(id); go("make"); }} onBack={() => setProjectId(null)} />;
}

function Workspace({ project, printer, mill, goMake, openCam, onBack }: { project: Project; printer: boolean; mill: boolean; goMake: () => void; openCam: (id: string) => void; onBack: () => void }) {
  const [doc, setDocRaw] = useState<Doc3D>(project.cad3d ?? emptyDoc());
  const [past, setPast] = useState<Doc3D[]>([]);
  const [future, setFuture] = useState<Doc3D[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [bodies, setBodies] = useState<BodyMesh[]>([]);
  const [wires, setWires] = useState<SketchWire[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [gcs, setGcs] = useState<Gcs | null>(null);
  const [plane, setPlane] = useState<SketchPlane>("XY");
  /** picking edges/faces for a feature (or a face to sketch on) in the 3D view */
  const [pickFor, setPickFor] = useState<{ id: string; kind: "edge" | "face" | "any"; step?: "parent" | "child" } | null>(null);
  /** documents of the parts placed in this one (and parts inside those) */
  const [refs, setRefs] = useState<Refs>({});
  const [parts, setParts] = useState<Project[]>([]);
  const [insertId, setInsertId] = useState("");
  const [showBom, setShowBom] = useState(false);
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
  useEffect(() => { api.projects().then((ps) => setParts(ps.filter((p) => p.object_type === "cad3d" && p.id !== project.id))).catch(() => undefined); }, [project.id]);
  const sourcesKey = componentSources(doc).join(",");
  useEffect(() => {
    if (!sourcesKey) return;
    let stale = false;
    (async () => {
      const got: Refs = {};
      let want = sourcesKey.split(",");
      for (let depth = 0; depth < 6 && want.length; depth++) {
        const next: string[] = [];
        for (const id of want) {
          if (got[id] || id === project.id) continue;
          try { const p = await api.project(id); if (p.cad3d) { got[id] = p.cad3d; next.push(...componentSources(p.cad3d)); } } catch { /* reported by the build */ }
        }
        want = next;
      }
      if (!stale) setRefs(got);
    })();
    return () => { stale = true; };
  }, [sourcesKey, project.id]);
  const setDoc = useCallback((d: Doc3D) => { setPast((p) => [...p.slice(-49), doc]); setFuture([]); setDocRaw(d); setSaved("unsaved"); }, [doc]);
  const undo = () => { if (!past.length) return; setFuture((f) => [doc, ...f]); setDocRaw(past[past.length - 1]!); setPast(past.slice(0, -1)); setSaved("unsaved"); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, doc]); setDocRaw(future[0]!); setFuture(future.slice(1)); setSaved("unsaved"); };

  // rebuild after every change
  useEffect(() => {
    if (kstate !== "ready") return;
    let stale = false;
    const t = setTimeout(async () => {
      try {
        // while picking for a feature, show the shape as it is just before that feature
        const idx = pickFor && pickFor.id !== FACE_SKETCH ? doc.features.findIndex((f) => f.id === pickFor.id) : -1;
        const r = await kernel3d.build(idx >= 0 ? { ...doc, explode: 0, features: doc.features.slice(0, idx) } : doc, "draft", refs);
        if (stale) return;
        setBodies(r.bodies); setWires(r.sketches ?? []); setErrors(r.errors);
        if (firstBuild.current && r.bodies.length) { firstBuild.current = false; setFitKey((k) => k + 1); }
      } catch (e) { if (!stale) setErrors([{ id: "", message: (e as Error).message }]); }
    }, 120);
    return () => { stale = true; clearTimeout(t); };
  }, [doc, kstate, pickFor, refs]);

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
  const selBody = () => [...sel].reverse().find((id) => live.includes(id)) ?? lastBody();
  const nameFor = (t: Feature["type"]) => `${MOD_LABEL[t]} ${doc.features.filter((f) => f.type === t).length + 1}`;
  const add = (f: Feature, pick?: "edge" | "face") => { setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]); setPickFor(pick ? { id: f.id, kind: pick } : null); setMsg(null); };
  const modify = (type: "fillet" | "chamfer" | "shell" | "draft" | "linear_pattern" | "polar_pattern" | "mirror") => {
    const target = selBody();
    if (!target) { setMsg("Make a body first."); return; }
    const base = { id: uid(), name: nameFor(type), target };
    if (type === "fillet") add({ ...base, type, edges: [], radius: 2 }, "edge");
    else if (type === "chamfer") add({ ...base, type, edges: [], distance: 1 }, "edge");
    else if (type === "shell") add({ ...base, type, faces: [], thickness: 2 }, "face");
    else if (type === "draft") add({ ...base, type, faces: [], angle: 3, pull: "Z", neutral: 0 }, "face");
    else if (type === "linear_pattern") add({ ...base, type, dir: [1, 0, 0], count: 3, spacing: 20 });
    else if (type === "polar_pattern") add({ ...base, type, axis: "Z", center: [0, 0, 0], count: 6, angle: 360 });
    else add({ ...base, type, plane: "YZ", offset: 0 });
  };
  const addHole = () => {
    const sk = focus?.type === "sketch" ? focus : null, target = selBody();
    if (!sk || !target) { setMsg("Select a sketch with a circle where each hole goes (and have a body to drill into)."); return; }
    setDoc({ ...doc, features: [...doc.features.map((x) => (x.id === sk.id ? { ...x, hidden: true } : x)), { id: uid(), name: nameFor("hole"), type: "hole", target, sketch: sk.id, diameter: 5, depth: 10, kind: "simple" }] });
  };
  const loftOrSweep = (type: "loft" | "sweep") => {
    const sks = sel.filter((id) => byId.get(id)?.type === "sketch");
    if (type === "loft" && sks.length < 2) { setMsg("Select two or more sketches in order (shift-click in the model tree), then Loft."); return; }
    if (type === "sweep" && sks.length !== 2) { setMsg("Select the profile sketch, then shift-click the path sketch, then Sweep."); return; }
    const base = { id: uid(), name: nameFor(type), mode: "new" as const };
    setDoc({ ...doc, features: [...doc.features.map((x) => (sks.includes(x.id) ? { ...x, hidden: true } : x)),
      type === "loft" ? { ...base, type, sketches: sks, ruled: false } : { ...base, type, profile: sks[0]!, path: sks[1]! }] });
    setSel([base.id]); setMsg(null);
  };
  /** clicks in the 3D view while picking */
  const onPick = (ref: PickRef, bodyId: string) => {
    if (!pickFor) return;
    if (pickFor.id === FACE_SKETCH) {
      const n = ref.n ?? [0, 0, 1];
      let x = [1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]];
      if (Math.hypot(...x) < 0.1) x = [-n[1] * n[0], 1 - n[1] * n[1], -n[1] * n[2]];
      const L = Math.hypot(...x); x = x.map((v) => v / L);
      const f: Feature = { id: uid(), name: `Sketch ${doc.features.filter((q) => q.type === "sketch").length + 1}`, type: "sketch", plane: "custom",
        basis: { o: ref.p, x: x as Vec3, z: n }, offset: 0, sketch: emptySketch() };
      void bodyId;
      setPickFor(null); setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]); openSketch(f.id);
      return;
    }
    const f = byId.get(pickFor.id);
    if (!f) { setPickFor(null); return; }
    if (f.type === "joint") {
      if (pickFor.step === "parent") { replace({ ...f, pc: ref }); setPickFor({ ...pickFor, step: "child" }); }
      else { replace({ ...f, cc: ref }); setPickFor(null); }
      return;
    }
    const size = bodies.find((b) => b.id === bodyId)?.bbox ?? [0, 0, 0, 1, 1, 1];
    const tol = Math.max(0.02, Math.hypot(size[3] - size[0], size[4] - size[1], size[5] - size[2]) * 0.01);
    const toggle = <T extends { p: Vec3 }>(list: T[], r: T) => (list.some((q) => Math.hypot(q.p[0] - r.p[0], q.p[1] - r.p[1], q.p[2] - r.p[2]) < tol) ? list.filter((q) => Math.hypot(q.p[0] - r.p[0], q.p[1] - r.p[1], q.p[2] - r.p[2]) >= tol) : [...list, r]);
    if (f.type === "fillet" || f.type === "chamfer") replace({ ...f, edges: toggle(f.edges, { p: ref.p }) });
    else if (f.type === "shell" || f.type === "draft") replace({ ...f, faces: toggle(f.faces, { p: ref.p, n: ref.n ?? [0, 0, 1] }) });
  };
  const pickFeature = pickFor && pickFor.id !== FACE_SKETCH ? byId.get(pickFor.id) : null;
  const pickMode: PickMode | null = !pickFor ? null : pickFor.id === FACE_SKETCH ? { kind: "face", bodyId: null, refs: [], onPick }
    : pickFeature && (pickFeature.type === "fillet" || pickFeature.type === "chamfer") ? { kind: "edge", bodyId: pickFeature.target, refs: pickFeature.edges, onPick }
    : pickFeature && (pickFeature.type === "shell" || pickFeature.type === "draft") ? { kind: "face", bodyId: pickFeature.target, refs: pickFeature.faces, onPick }
    : pickFeature?.type === "joint" ? { kind: "any", bodyId: pickFor!.step === "child" ? pickFeature.child : pickFeature.parent, refs: [pickFor!.step === "child" ? pickFeature.cc : pickFeature.pc].filter(Boolean) as PickRef[], onPick } : null;
  const insertPart = () => {
    const src = parts.find((p) => p.id === insertId);
    if (!src) { setMsg("Choose one of your 3D parts to insert."); return; }
    const n = doc.features.filter((f) => f.type === "component" && f.source === src.id).length;
    const f: Feature = { id: uid(), name: `${src.name}${n ? ` ${n + 1}` : ""}`.slice(0, 80), type: "component", source: src.id, source_name: src.name, place: { at: [n * 20, n * 20, 0], rot: [0, 0, 0] } };
    setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]); setMsg(null);
    if (!bodies.length) setTimeout(() => setFitKey((x) => x + 1), 800);
  };
  const addJoint = () => {
    const chosen = sel.filter((id) => live.includes(id));
    const parent = chosen[0] ?? live[0], child = chosen[1] ?? live.find((id) => id !== parent);
    if (!parent || !child) { setMsg("A joint needs two parts: select the one that stays put, then shift-click the one to move."); return; }
    const f: Feature = { id: uid(), name: nameFor("joint"), type: "joint", kind: "fixed", parent, child, pc: null, cc: null, offset: 0, angle: 0 };
    setDoc({ ...doc, features: [...doc.features, f] }); setSel([f.id]); setPickFor({ id: f.id, kind: "any", step: "parent" }); setMsg(null);
  };
  const bom = useMemo(() => billOfMaterials(doc, bodies, refs), [doc, bodies, refs]);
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
      const bytes = await kernel3d.export(doc, format, ids.length ? ids : undefined, refs);
      download(bytes, `${name.replace(/[^\w-]+/g, "_") || "part"}.${format === "step" ? "step" : "stl"}`, format === "step" ? "application/step" : "model/stl");
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const toPrinter = async () => {
    setBusy(true); setMsg(null);
    try {
      const ids = sel.filter((id) => live.includes(id));
      const bytes = await kernel3d.export(doc, "stl", ids.length ? ids : undefined, refs);
      queuePrintFile(new File([bytes as Uint8Array<ArrayBuffer>], `${name.replace(/[^\w-]+/g, "_") || "part"}.stl`, { type: "model/stl" }));
      goMake();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  // 3D CAM: the part (or the selected bodies) becomes a 3D carving job — roughing then finishing, cut from the top.
  const toCam = async () => {
    setBusy(true); setMsg(null);
    try {
      const sid = sel.filter((id) => live.includes(id));
      const ids = sid.length ? sid : live;
      const bytes = await kernel3d.export(doc, "stl", sid.length ? sid : undefined, refs);
      const volume = bodies.filter((b) => ids.includes(b.id)).reduce((a, b) => a + (b.volume_mm3 ?? 0), 0) || null;
      const r = await api.solidToCam(bytes as Uint8Array, { name, volume_mm3: volume, source: project.id });
      openCam(r.project.id);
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
      else if (e.key === "Escape") { if (pickFor) setPickFor(null); else setSel([]); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  const selBodies = bodies.filter((b) => sel.includes(b.id));
  const kernelMsg = kstate === "ready" ? null : kstate === "loading" ? "Loading the 3D kernel (about 7 MB, once)…" : `The 3D kernel didn't start: ${kstate.replace(/^failed: /, "")}`;

  return (
    <div className="cad3d">
      <div className="cad3d-top">
        <button className="btn" onClick={onBack} title="Your 3D parts and assemblies">◂ All 3D parts</button>
        <input className="input cad3d-name" aria-label="Part name" value={name} onChange={(e) => { setName(e.target.value); setSaved("unsaved"); }} />
        <span className="dim small" role="status">{saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Unsaved changes"}</span>
        <div className="cad3d-tools" role="toolbar" aria-label="3D tools">
          <span className="cad3d-group">
            <select className="input" aria-label="Sketch plane" value={plane} onChange={(e) => setPlane(e.target.value as SketchPlane)} style={{ width: "auto", minHeight: 36 }}>
              {STD_PLANES.map((p) => <option key={p} value={p}>{PLANE_LABEL[p]}</option>)}</select>
            <button className="btn primary" disabled={kstate !== "ready"} onClick={newSketch}>New sketch</button>
            <button className="btn" disabled={focus?.type !== "sketch"} onClick={() => fromSketch("pad")} title="Extrude the selected sketch into a solid">Pad</button>
            <button className="btn" disabled={focus?.type !== "sketch" || !live.length} onClick={() => fromSketch("pocket")} title="Cut the selected sketch into a body">Pocket</button>
            <button className="btn" disabled={focus?.type !== "sketch"} onClick={() => fromSketch("revolve")} title="Spin the selected sketch around an axis">Revolve</button>
            <button className="btn" disabled={sel.filter((id) => byId.get(id)?.type === "sketch").length < 2} onClick={() => loftOrSweep("loft")} title="Blend through two or more sketches (select them in order)">Loft</button>
            <button className="btn" disabled={sel.filter((id) => byId.get(id)?.type === "sketch").length !== 2} onClick={() => loftOrSweep("sweep")} title="Move a profile sketch along a path sketch (select profile, then path)">Sweep</button>
            <button className="btn" disabled={!bodies.length} onClick={() => { setPickFor({ id: FACE_SKETCH, kind: "face" }); setMsg(null); }} title="Click a flat face to start a sketch on it">Sketch on face</button>
          </span>
          <span className="cad3d-group">
            <button className="btn" disabled={!live.length} onClick={() => modify("fillet")} title="Round edges">Fillet</button>
            <button className="btn" disabled={!live.length} onClick={() => modify("chamfer")} title="Bevel edges">Chamfer</button>
            <button className="btn" disabled={!live.length} onClick={() => modify("shell")} title="Hollow out, leaving picked faces open">Shell</button>
            <button className="btn" disabled={!live.length} onClick={() => modify("draft")} title="Taper faces (for moulds and easy release)">Draft</button>
            <button className="btn" disabled={focus?.type !== "sketch" || !live.length} onClick={addHole} title="Drill holes at the circles of the selected sketch">Hole</button>
            <button className="btn" disabled={!live.length} onClick={() => modify("linear_pattern")}>Linear pattern</button>
            <button className="btn" disabled={!live.length} onClick={() => modify("polar_pattern")}>Polar pattern</button>
            <button className="btn" disabled={!live.length} onClick={() => modify("mirror")}>Mirror</button>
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
            <select className="input" aria-label="Part to insert" value={insertId} onChange={(e) => setInsertId(e.target.value)} style={{ width: "auto", maxWidth: 180, minHeight: 36 }}>
              <option value="">{parts.length ? "Your 3D parts…" : "No other 3D parts yet"}</option>
              {parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <button className="btn" disabled={!insertId || kstate !== "ready"} onClick={insertPart} title="Place another of your 3D parts in this one (it updates when that part changes)">Insert part</button>
            <button className="btn" disabled={live.length < 2} onClick={addJoint} title="Put one part against another (select the one that stays, then shift-click the one that moves)">Joint</button>
            <label className="small" style={{ display: "flex", alignItems: "center", gap: 6 }} title="Exploded view">Explode
              <input type="range" min={0} max={1} step={0.05} value={doc.explode ?? 0} disabled={live.length < 2} onChange={(e) => { setDocRaw({ ...doc, explode: Number(e.target.value) }); setSaved("unsaved"); }} /></label>
            <button className={`btn${showBom ? " primary" : ""}`} disabled={!bodies.length} onClick={() => setShowBom(!showBom)}>Parts list</button>
          </span>
          <span className="cad3d-group">
            <button className="btn primary" disabled={!bodies.length || !!errors.length} onClick={() => { setEditing(null); setPickFor(null); setDrawing(true); }} title="Make a technical drawing (PDF, SVG, DXF)">Drawing</button>
            <button className="btn" disabled={busy || !bodies.length} onClick={() => void doExport("step")}>Export STEP</button>
            <button className="btn" disabled={busy || !bodies.length} onClick={() => void doExport("stl")}>Export STL</button>
            {printer && <button className="btn primary" disabled={busy || !bodies.length} onClick={() => void toPrinter()}>Print it</button>}
            {mill && <button className="btn primary" disabled={busy || !bodies.length} title="3D roughing and finishing toolpaths, cut from the top (3-axis)" onClick={() => void toCam()}>Make toolpaths</button>}
          </span>
        </div>
      </div>
      {pickFor && <div className="cad3d-pickbar" role="status">
        <b>{pickFor.id === FACE_SKETCH ? "Click a flat face to sketch on."
          : pickFeature?.type === "joint" ? `${pickFor.step === "child" ? "Step 2" : "Step 1"}: click a flat face or a round edge on ${byId.get(pickFor.step === "child" ? pickFeature.child : pickFeature.parent)?.name ?? "the part"}${pickFor.step === "child" ? " (the part that moves)" : " (the part that stays)"}`
          : `Click ${pickFor.kind === "edge" ? "edges" : "faces"} of ${byId.get((pickFeature as any)?.target ?? "")?.name ?? "the body"} for ${pickFeature?.name}`}</b>
        {pickFor.id !== FACE_SKETCH && <span className="dim small"> — click again to un-pick. The view shows the part just before this step.</span>}
        <button className="btn primary" onClick={() => setPickFor(null)}>Done</button>
      </div>}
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
                : f.type === "pad" || f.type === "pocket" || f.type === "revolve" ? `${f.name} (${byId.get(f.sketch)?.name ?? "?"}${f.type === "pocket" || f.mode !== "new" ? ` → ${byId.get(f.target ?? "")?.name ?? "?"}` : ""})`
                : changesBody(f) ? `${f.name} → ${byId.get(changesBody(f)!)?.name ?? "?"}` : f.name;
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
          {drawing ? (
            <DrawingPanel doc={doc} name={name} refs={refs} bom={bom} ids={sel.filter((id) => live.includes(id)).length ? sel.filter((id) => live.includes(id)) : undefined}
              onSettings={(d) => { setDocRaw({ ...doc, drawing: d }); setSaved("unsaved"); }} onClose={() => setDrawing(false)} />
          ) : editing && gcs && byId.get(editing)?.type === "sketch" ? (
            <SketchEditor key={editing} gcs={gcs} sketch={(byId.get(editing) as SketchF).sketch} title={`${byId.get(editing)!.name} — ${PLANE_LABEL[(byId.get(editing) as SketchF).plane]}`}
              onChange={(sk: Sketch) => { const f = byId.get(editing) as SketchF; if (f) replace({ ...f, sketch: sk }); }}
              onClose={() => setEditing(null)} />
          ) : <>
          <Cad3DView bodies={bodies} sketches={wires} selected={sel} fitKey={fitKey} onSnapshot={pickFor ? undefined : onSnapshot} pick={pickMode}
            onSelect={(id, add) => setSel(id ? (add ? (sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]) : [id]) : [])} />
          <div className="row small dim" style={{ gap: 14, marginTop: 6, flexWrap: "wrap" }}>
            <button className="chip" onClick={() => setFitKey((k) => k + 1)}>Fit all</button>
            {selBodies.map((b) => <span key={b.id}><b>{b.name}</b>: {fmt(b.bbox[3] - b.bbox[0])} × {fmt(b.bbox[4] - b.bbox[1])} × {fmt(b.bbox[5] - b.bbox[2])} mm{b.volume_mm3 ? ` · ${fmt(b.volume_mm3 / 1000)} cm³` : ""}</span>)}
          </div>
          {showBom && <div className="card" style={{ marginTop: 8 }} aria-label="Parts list">
            <div className="row" style={{ gap: 8, justifyContent: "space-between" }}><h3 style={{ margin: 0 }}>Parts list</h3>
              <button className="btn" onClick={() => download(new TextEncoder().encode(bomCsv(bom)), `${name.replace(/[^\w-]+/g, "_") || "parts"}_parts.csv`, "text/csv")}>Download CSV</button></div>
            <div className="tablewrap"><table className="table"><thead><tr><th>#</th><th>Part</th><th>Qty</th><th>Size (mm)</th><th>Volume</th><th>Material</th></tr></thead><tbody>
              {bom.map((r) => <tr key={r.item}><td>{r.item}</td><td>{r.name}</td><td className="mono">{r.qty}</td><td className="mono">{r.size.map(fmt).join(" × ")}</td><td className="mono">{fmt(r.volume_mm3 / 1000)} cm³</td><td>{r.material || "—"}</td></tr>)}
            </tbody></table></div>
            <p className="small dim">Copies of the same inserted part are counted together. Turn on "Parts list" in Drawing to print it on the sheet.</p>
          </div>}
          </>}
        </div>

        <aside className="cad3d-props card" aria-label="Properties">
          <h3>Properties</h3>
          {!focus ? <p className="dim small">Select something to change it.</p> : <Props f={focus} onChange={replace} error={errOf(focus.id)} names={byId} live={live} onEditSketch={openSketch}
            picking={pickFor?.id === focus.id} onPick={(on) => setPickFor(!on ? null : focus.type === "joint" ? { id: focus.id, kind: "any", step: "parent" }
              : (focus.type === "fillet" || focus.type === "chamfer" || focus.type === "shell" || focus.type === "draft") ? { id: focus.id, kind: focus.type === "fillet" || focus.type === "chamfer" ? "edge" : "face" } : null)}
            drivenBy={doc.features.find((x) => x.type === "joint" && x.child === focus.id)?.name} />}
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

function Props({ f, onChange, error, names, live, onEditSketch, picking, onPick, drivenBy }: { f: Feature; onChange: (f: Feature) => void; error?: string; names: Map<string, Feature>; live: string[]; onEditSketch: (id: string) => void; picking: boolean; onPick: (on: boolean) => void; drivenBy?: string }) {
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
        {f.plane === "custom" ? <p className="small dim">Placed on a face (its plane is fixed where you picked it).</p>
          : <label className="field"><span>Plane</span><select className="input" value={f.plane} onChange={(e) => onChange({ ...f, plane: e.target.value as SketchPlane })}>
          {STD_PLANES.map((p) => <option key={p} value={p}>{PLANE_LABEL[p]}</option>)}</select></label>}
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
      {"target" in f && f.type !== "boolean" && f.type !== "pad" && f.type !== "revolve" && f.type !== "pocket" && f.type !== "loft" && f.type !== "sweep" && targetPick(f.target, (target) => onChange({ ...f, target } as Feature), "Body")}
      {(f.type === "fillet" || f.type === "chamfer" || f.type === "shell" || f.type === "draft") && (() => {
        const n = f.type === "fillet" || f.type === "chamfer" ? f.edges.length : f.faces.length, what = f.type === "fillet" || f.type === "chamfer" ? "edge" : "face";
        return <>
          <p className="small">{n} {what}{n === 1 ? "" : "s"} picked{f.type === "shell" ? " (left open)" : ""}.</p>
          <div className="row" style={{ gap: 6 }}>
            <button className={`btn${picking ? " primary" : ""}`} onClick={() => onPick(!picking)}>{picking ? "Done picking" : `Pick ${what}s`}</button>
            <button className="btn" disabled={!n} onClick={() => onChange(f.type === "fillet" || f.type === "chamfer" ? { ...f, edges: [] } : { ...f, faces: [] })}>Clear</button>
          </div>
        </>;
      })()}
      {f.type === "fillet" && <N label="Radius (mm)" value={f.radius} min={0.001} step={0.5} onChange={(radius) => onChange({ ...f, radius })} />}
      {f.type === "chamfer" && <N label="Size (mm)" value={f.distance} min={0.001} step={0.5} onChange={(distance) => onChange({ ...f, distance })} />}
      {f.type === "shell" && <N label="Wall thickness (mm)" value={f.thickness} step={0.5} onChange={(thickness) => onChange({ ...f, thickness })} />}
      {f.type === "draft" && <>
        <N label="Angle (degrees)" value={f.angle} step={0.5} onChange={(angle) => onChange({ ...f, angle })} />
        <label className="field"><span>Pull direction</span><select className="input" value={f.pull} onChange={(e) => onChange({ ...f, pull: e.target.value as "X" | "Y" | "Z" })}>{["X", "Y", "Z"].map((a) => <option key={a}>{a}</option>)}</select></label>
        <Check label="Pull the other way" value={!!f.reversed} set={(reversed) => onChange({ ...f, reversed })} />
        <N label="Neutral plane at (mm)" value={f.neutral} onChange={(neutral) => onChange({ ...f, neutral })} />
        <p className="small dim">Faces keep their size where they cross the neutral plane and taper away from it.</p>
      </>}
      {f.type === "hole" && <>
        <p className="small dim">One hole at the centre of each circle in <b>{names.get(f.sketch)?.name}</b>, drilled away from the sketch plane.</p>
        <label className="field"><span>Type</span><select className="input" value={f.kind} onChange={(e) => { const kind = e.target.value as "simple" | "counterbore" | "countersink"; onChange({ ...f, kind, cb_diameter: f.cb_diameter ?? f.diameter * 1.8, cb_depth: f.cb_depth ?? f.diameter * 0.6, cs_diameter: f.cs_diameter ?? f.diameter * 2, cs_angle: f.cs_angle ?? 90 }); }}>
          <option value="simple">Simple</option><option value="counterbore">Counterbore</option><option value="countersink">Countersink</option></select></label>
        <N label="Diameter (mm)" value={f.diameter} min={0.01} step={0.5} onChange={(diameter) => onChange({ ...f, diameter })} />
        <Check label="Through all" value={!!f.through} set={(through) => onChange({ ...f, through })} />
        {!f.through && <N label="Depth (mm)" value={f.depth} min={0.01} onChange={(depth) => onChange({ ...f, depth })} />}
        {f.kind === "counterbore" && <><N label="Counterbore diameter (mm)" value={f.cb_diameter ?? 9} min={0.01} onChange={(cb_diameter) => onChange({ ...f, cb_diameter })} /><N label="Counterbore depth (mm)" value={f.cb_depth ?? 3} min={0.01} onChange={(cb_depth) => onChange({ ...f, cb_depth })} /></>}
        {f.kind === "countersink" && <><N label="Countersink diameter (mm)" value={f.cs_diameter ?? 10} min={0.01} onChange={(cs_diameter) => onChange({ ...f, cs_diameter })} /><N label="Countersink angle (degrees)" value={f.cs_angle ?? 90} min={60} onChange={(cs_angle) => onChange({ ...f, cs_angle })} /></>}
      </>}
      {f.type === "linear_pattern" && <>
        <V3 label="Direction" value={f.dir} step={1} onChange={(dir) => onChange({ ...f, dir })} />
        <N label="Copies (including the original)" value={f.count} min={2} onChange={(count) => onChange({ ...f, count: Math.round(count) })} />
        <N label="Spacing (mm)" value={f.spacing} onChange={(spacing) => onChange({ ...f, spacing })} />
      </>}
      {f.type === "polar_pattern" && <>
        <label className="field"><span>Around axis</span><select className="input" value={f.axis} onChange={(e) => onChange({ ...f, axis: e.target.value as "X" | "Y" | "Z" })}>{["X", "Y", "Z"].map((a) => <option key={a}>{a}</option>)}</select></label>
        <V3 label="Centre (mm)" value={f.center} onChange={(center) => onChange({ ...f, center })} />
        <N label="Copies (including the original)" value={f.count} min={2} onChange={(count) => onChange({ ...f, count: Math.round(count) })} />
        <N label="Total angle (degrees, 360 = full circle)" value={f.angle} min={0.1} step={15} onChange={(angle) => onChange({ ...f, angle: Math.min(360, angle) })} />
      </>}
      {f.type === "mirror" && <>
        <label className="field"><span>Mirror across</span><select className="input" value={f.plane} onChange={(e) => onChange({ ...f, plane: e.target.value as "XY" | "XZ" | "YZ" })}>
          {(["XY", "XZ", "YZ"] as const).map((p) => <option key={p} value={p}>{PLANE_LABEL[p]} plane</option>)}</select></label>
        <N label="Plane position (mm)" value={f.offset} onChange={(offset) => onChange({ ...f, offset })} />
        <p className="small dim">The mirrored copy is joined to the original.</p>
      </>}
      {(f.type === "loft" || f.type === "sweep") && <>
        <p className="small dim">{f.type === "loft" ? `Through ${f.sketches.map((id) => names.get(id)?.name).join(" → ")}.` : `Profile ${names.get(f.profile)?.name} along ${names.get(f.path)?.name}.`}</p>
        {f.type === "loft" && <Check label="Straight sides (ruled)" value={!!f.ruled} set={(ruled) => onChange({ ...f, ruled })} />}
        <label className="field"><span>Makes</span><select className="input" value={f.mode} onChange={(e) => { const mode = e.target.value as "new" | "join" | "cut"; onChange({ ...f, mode, target: mode === "new" ? undefined : f.target ?? live[live.length - 1] }); }}>
          <option value="new">A new body</option><option value="join" disabled={!live.length}>Joined to a body</option><option value="cut" disabled={!live.length}>Cut from a body</option></select></label>
        {f.mode !== "new" && targetPick(f.target, (target) => onChange({ ...f, target }), f.mode === "cut" ? "Cut from" : "Join to")}
      </>}
      {f.type === "component" && <p className="small dim">A copy of your part <b>{f.source_name}</b>. Change that part and this updates.{drivenBy ? ` Placed by ${drivenBy}.` : ""}</p>}
      {f.type === "joint" && <>
        <label className="field"><span>Type</span><select className="input" value={f.kind} onChange={(e) => onChange({ ...f, kind: e.target.value as typeof f.kind })}>
          {(Object.keys(JOINT_LABEL) as (keyof typeof JOINT_LABEL)[]).map((k) => <option key={k} value={k}>{JOINT_LABEL[k]}</option>)}</select></label>
        <label className="field"><span>Stays put</span><select className="input" value={f.parent} onChange={(e) => onChange({ ...f, parent: e.target.value, pc: null })}>
          {live.filter((id) => id !== f.child).map((id) => <option key={id} value={id}>{names.get(id)?.name}</option>)}</select></label>
        <label className="field"><span>Moves</span><select className="input" value={f.child} onChange={(e) => onChange({ ...f, child: e.target.value, cc: null })}>
          {live.filter((id) => id !== f.parent).map((id) => <option key={id} value={id}>{names.get(id)?.name}</option>)}</select></label>
        <p className="small">{f.pc && f.cc ? "Both connectors picked." : f.pc ? "Pick a face or round edge on the part that moves." : "Pick a face or round edge on each part."}</p>
        <button className={`btn${picking ? " primary" : ""}`} onClick={() => onPick(!picking)}>{picking ? "Stop picking" : "Pick connectors again"}</button>
        <Check label="Flip (same way instead of face to face)" value={!!f.flip} set={(flip) => onChange({ ...f, flip })} />
        {(f.kind === "slider" || f.kind === "cylindrical") && <label className="field"><span>Slide: {fmt(f.offset)} mm</span><input type="range" min={-100} max={100} step={0.5} value={f.offset} onChange={(e) => onChange({ ...f, offset: Number(e.target.value) })} /></label>}
        {(f.kind === "revolute" || f.kind === "cylindrical") && <label className="field"><span>Turn: {fmt(f.angle)}°</span><input type="range" min={-180} max={180} step={1} value={f.angle} onChange={(e) => onChange({ ...f, angle: Number(e.target.value) })} /></label>}
        <N label="Offset along the axis (mm)" value={f.offset} onChange={(offset) => onChange({ ...f, offset })} />
        <N label="Angle about the axis (degrees)" value={f.angle} step={15} onChange={(angle) => onChange({ ...f, angle })} />
        <p className="small dim">The picked face or round edge of each part meet; the axis is the face's normal or the circle's centre line.</p>
      </>}
      {(f.type === "primitive" || f.type === "import" || f.type === "component") && <>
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

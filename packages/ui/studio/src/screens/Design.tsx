import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { Mic } from "../components/Mic";
import { Viewer3D } from "../components/Viewer3D";
import { Cad } from "./Cad";
import { useApp } from "../state";

const EDITS = ["Make it 1 inch wider", "Make it 1 inch longer", "Make it 5 mm thicker", "Make it 5 mm thinner", "Make the text deeper", "Make it 20% smaller", "Make it 20% bigger"];
const EXPORTS: { kind: string; label: string; hint: string }[] = [
  { kind: "step", label: "STEP", hint: "for CAD programs" }, { kind: "stl", label: "STL", hint: "3D mesh" },
  { kind: "dxf", label: "DXF", hint: "2D outline" }, { kind: "svg", label: "SVG", hint: "2D picture" },
];

export function Design() {
  const { projectId, go, showError, can, setLevel } = useApp();
  const [project, setProject] = useState<Project | null>(null);
  const [version, setVersion] = useState(0);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    try { setProject(await api.project(projectId)); } catch (e) { showError((e as Error).message); }
  }, [projectId, showError]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (project?.object_type === "cad3d") go("cad3d"); }, [project, go]);

  const ask = useCallback(async (message: string) => {
    if (!projectId || !message.trim() || busy) return;
    setBusy(true); setReply(null);
    try {
      const r = await api.chat({ project_id: projectId, message });
      setReply(r.reply);
      if (r.status === "generated") { setVersion((v) => v + 1); await load(); }
    } catch (e) { setReply((e as Error).message); } finally { setBusy(false); setText(""); }
  }, [projectId, busy, load]);

  if (!projectId) return (
    <div className="placeholder"><div><h1>Nothing to show yet</h1><p>Start a design first.</p><button className="btn primary big" onClick={() => go("home")}>Go to Home</button></div></div>
  );
  if (!project) return <p className="dim">Loading…</p>;
  if (project.spec?.relief) return (
    <div className="design">
      <div className="design-view card">
        {project.files?.stl ? <Viewer3D key={projectId} stlUrl={project.files.stl} material={project.material} dims={project.params?.dims?.display ?? null} />
          : <div className="placeholder"><div><h2>No 3D model yet</h2></div></div>}
      </div>
      <aside className="design-side">
        <div className="card accent">
          <h2>{project.name}</h2>
          <p style={{ fontSize: 21 }}>{project.params?.summary ?? "3D carving"}</p>
          <button className="btn primary big" style={{ width: "100%", marginTop: 12 }} disabled={!project.files?.stl} onClick={() => go("make")}>Looks good — make it</button>
        </div>
        <div className="card">
          <h2>Want to change it?</h2>
          <p>Go back to the picture to change the size, depth, frame or smoothing, then make it again.</p>
          <button className="btn" onClick={() => go("photo")}>Back to the picture</button>
        </div>
      </aside>
    </div>
  );
  if (project.spec?.cad && can("intermediate")) return <Cad project={project} onSaved={setProject} />;
  if (project.spec?.cad) return (
    <div className="design">
      <div className="design-view card">
        {project.files?.stl
          ? <Viewer3D key={projectId} viewKey={`cad-${projectId}`} stlUrl={project.files.stl} material={project.material} dims={null} />
          : <div className="placeholder"><div><h2>No 3D model yet</h2></div></div>}
      </div>
      <aside className="design-side">
        <div className="card accent">
          <h2>{project.name}</h2>
          <p style={{ fontSize: 21 }}>{project.params?.summary ?? "A part drawn in the CAD workspace"}</p>
          <button className="btn primary big" style={{ width: "100%", marginTop: 12 }} disabled={!project.files?.stl} onClick={() => go("make")}>Looks good — make it</button>
        </div>
        <div className="card">
          <h2>Want to change it?</h2>
          <p>This part was drawn in the CAD workspace. Switch to Intermediate to edit it — you can switch back any time.</p>
          <button className="btn" onClick={() => setLevel("intermediate")}>Open it in the CAD workspace</button>
        </div>
      </aside>
    </div>
  );
  const dims = project.params?.dims;
  const hasModel = !!project.files?.stl;
  const to3d = can("advanced") ? <button className="btn" style={{ width: "100%", marginTop: 8 }} onClick={() => go("cad3d")}>Open the full 3D CAD</button> : null;

  return (
    <div className="design">
      <div className="design-view card">
        {hasModel
          ? <Viewer3D key={`${projectId}-${version}`} stlUrl={`${project.files!.stl}#v=${version}`} material={project.material} dims={dims?.display ?? null} />
          : <div className="placeholder"><div><h2>No 3D model yet</h2><p>Describe what you want on the Talk screen.</p><button className="btn primary" onClick={() => go("talk")}>Talk</button></div></div>}
      </div>
      <aside className="design-side">
        <div className="card accent">
          <h2>{project.name}</h2>
          <p style={{ fontSize: 21 }}>{project.params?.summary ?? "Your design"}</p>
          {to3d}
          {dims && <div className="sizes row" style={{ gap: 8 }}>
            <span className="size">Width {dims.display.width}</span><span className="size">Length {dims.display.length}</span><span className="size">Thickness {dims.display.thickness}</span>
          </div>}
          {project.params?.warnings?.map((w) => <p key={w} className="small" style={{ color: "var(--warn)" }}>⚠ {w}</p>)}
          <button className="btn primary big" style={{ width: "100%", marginTop: 12 }} disabled={!hasModel} onClick={() => go("make")}>Looks good — make it</button>
        </div>

        <div className="card">
          <h2>Change something</h2>
          <form className="composer" style={{ borderTop: 0, paddingTop: 0 }} onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
            <Mic onText={(t) => void ask(t)} disabled={busy} />
            <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. make it 1 inch wider" aria-label="What should change?" />
            <button className="btn primary" type="submit" disabled={busy || !text.trim()}>Go</button>
          </form>
          {busy && <p className="dim">Working on it…</p>}
          {reply && <p style={{ marginTop: 10 }}>{reply}</p>}
          <div className="chips">{EDITS.map((e) => <button key={e} className="chip soft" disabled={busy} onClick={() => void ask(e)}>{e}</button>)}</div>
        </div>

        <div className="card">
          <h2>Save a copy</h2>
          <div className="row">
            {EXPORTS.map((x) => (
              <a key={x.kind} className={`btn${project.files?.[x.kind] ? "" : " off"}`} aria-disabled={!project.files?.[x.kind]} href={project.files?.[x.kind]} download>
                {x.label}<span className="dim small">{x.hint}</span>
              </a>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}

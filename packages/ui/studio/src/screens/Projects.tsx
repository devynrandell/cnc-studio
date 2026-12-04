import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { useApp } from "../state";

export function Projects() {
  const { setProjectId, go, showError } = useApp();
  const [items, setItems] = useState<Project[] | null>(null);
  const load = useCallback(() => api.projects().then(setItems).catch((e) => showError((e as Error).message)), [showError]);
  useEffect(() => { void load(); }, [load]);
  const open = (p: Project) => { setProjectId(p.id); go(p.object_type === "cad3d" ? "cad3d" : "design"); };
  const act = async (f: () => Promise<unknown>) => { try { await f(); await load(); } catch (e) { showError((e as Error).message); } };
  return (
    <div>
      <h1>Your projects</h1>
      {items && items.length === 0 && <p className="dim">Nothing here yet. Start something on the Home screen.</p>}
      <div className="grid gallery">
        {items?.map((p) => (
          <div key={p.id} className="card">
            {p.thumbnail_url && <img src={p.thumbnail_url} alt="" width={96} height={96} style={{ borderRadius: 12, float: "right" }} />}
            <h2>{p.name}</h2>
            <p className="dim small">{p.object_type ?? "draft"} · {p.status} · {new Date(p.updated * 1000).toLocaleDateString()}</p>
            <div className="row">
              <button className="btn primary" onClick={() => open(p)}>Open</button>
              <button className="btn" onClick={() => void act(() => api.duplicateProject(p.id))}>Copy</button>
              <button className="btn danger" onClick={() => { if (confirm(`Delete "${p.name}"?`)) void act(() => api.deleteProject(p.id)); }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

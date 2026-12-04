import { IconBack, Logo } from "./components/Icons";
import { LevelSwitch } from "./components/LevelSwitch";
import { Nav } from "./components/Nav";
import { StatusPills } from "./components/StatusPill";
import { Design } from "./screens/Design";
import { Draw } from "./screens/Draw";
import { Home } from "./screens/Home";
import { Machine } from "./screens/Machine";
import { Make } from "./screens/Make";
import { Photo } from "./screens/Photo";
import { Projects } from "./screens/Projects";
import { Talk } from "./screens/Talk";
import { Tools } from "./screens/Tools";
import { Settings } from "./screens/Settings";
import { Machines } from "./screens/Machines";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api } from "./api/client";
import type { MachineProfile } from "./api/types";
import { useApp, type Route } from "./state";

// the full 3D CAD only loads for people who open it (Advanced)
const Cad3DLazy = lazy(() => import("./screens/Cad3D").then((m) => ({ default: m.Cad3D })));
const Cad3D = () => <Suspense fallback={<div className="placeholder"><div><h1>Opening the 3D CAD…</h1></div></div>}><Cad3DLazy /></Suspense>;
function Locked3D() {
  const { setLevel } = useApp();
  return <div className="placeholder"><div><h1>3D CAD is part of the Advanced level</h1><p className="dim">It has the full modelling tools: solids, booleans, STEP import and export, and more coming.</p><button className="btn primary big" onClick={() => setLevel("advanced")}>Switch to Advanced</button></div></div>;
}

const KIND_SHORT: Record<string, string> = { router: "Router", mill: "Mill", laser: "Laser", plasma: "Plasma", printer: "3D printer" };
/** The selected machine, always visible; click for a list of your machines to switch between. */
function ActiveMachine() {
  const { profile, go, refreshProfile, refreshHealth, showError, machine: live } = useApp();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ machines: MachineProfile[]; active_id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    api.machines().then(setList).catch((e) => showError((e as Error).message));
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open, showError]);
  if (!profile) return null;
  const pick = async (id: string) => {
    if (id === list?.active_id) { setOpen(false); return; }
    setBusy(true);
    try { await api.selectMachine(id); refreshProfile(); refreshHealth(); setOpen(false); }
    catch (e) { showError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mp-wrap" ref={box}>
      <button className="pill machine-pill" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title="Switch machine"
        aria-label={`Selected machine: ${profile.name}. Open the list to switch.`}><span className="dot" />{KIND_SHORT[profile.kind ?? "router"]}<span className="mp-name">: {profile.name}</span><span className="mp-caret" aria-hidden="true">▾</span></button>
      {open && <div className="mp-menu" role="menu" aria-label="Your machines">
        {!list ? <div className="mp-note">Loading…</div> : list.machines.map((m) => {
          const on = m.id === list.active_id;
          return (
            <button key={m.id} role="menuitemradio" aria-checked={on} className={`mp-item${on ? " on" : ""}`} disabled={busy || (live.connected && !on)} onClick={() => void pick(m.id!)}>
              <span className="mp-check" aria-hidden="true">{on ? "✓" : ""}</span>
              <span className="mp-text"><b>{m.name}</b><span>{KIND_SHORT[m.kind ?? "router"]} · {m.travel_mm[0]} × {m.travel_mm[1]} mm</span></span>
            </button>);
        })}
        {live.connected && <div className="mp-note">Disconnect from the machine to switch.</div>}
        <button role="menuitem" className="mp-item mp-manage" onClick={() => { setOpen(false); go("machines"); }}><span className="mp-check" aria-hidden="true">＋</span><span className="mp-text"><b>Add or edit machines…</b></span></button>
      </div>}
    </div>
  );
}

const TITLES: Record<Route, string> = { home: "CNC Studio", talk: "Talk", draw: "Draw", photo: "Photo", design: "Design", make: "Make", machine: "Control", projects: "Projects", tools: "Tool library", settings: "Settings", machines: "Machines", cad3d: "3D CAD" };

export default function App() {
  const { route, go, toast, can } = useApp();
  const sub = ["talk", "draw", "photo"].includes(route);
  return (
    <div className="shell hud">
      <div className="hud-brand"><Logo /><span className="brand"><span className="brand-name">CNC<b>//</b>STUDIO</span></span></div>
      <Nav />
      <div className="hud-status"><ActiveMachine /><LevelSwitch /><StatusPills /></div>
      <main className="main" aria-label={TITLES[route]} style={route === "talk" || route === "design" || route === "draw" ? { paddingBottom: 12 } : undefined}>
        {sub && <button className="crumb" onClick={() => go("home")} aria-label="Back to Home"><IconBack size={18} />HOME / {TITLES[route].toUpperCase()}</button>}
        {route === "home" && <Home />}
        {route === "talk" && <Talk />}
        {route === "draw" && <Draw />}
        {route === "photo" && <Photo />}
        {route === "design" && <Design />}
        {route === "make" && <Make />}
        {route === "machine" && <Machine />}
        {route === "projects" && <Projects />}
        {route === "tools" && <Tools />}
        {route === "settings" && <Settings />}
        {route === "machines" && <Machines />}
        {route === "cad3d" && (can("advanced") ? <Cad3D /> : <Locked3D />)}
      </main>
      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}

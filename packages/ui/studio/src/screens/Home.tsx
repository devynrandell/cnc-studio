import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Project, Template } from "../api/types";
import { IconDesign, IconDraw, IconPhoto } from "../components/Icons";
import { IAllProjects, TBox, TBracket, TCoaster, TCuttingBoard, TGeneric, TSign, TTray } from "../components/ToolIcons";
import { useApp } from "../state";

const START: Record<string, string> = {
  coaster: "Make me a coaster", sign: "Make me a sign", tray: "Make me a tray", box: "Make me a box", bracket: "Make me a shelf bracket",
  cutting_board: "Make me a cutting board",
};
const SHORT: Record<string, string> = {
  cutting_board: "juice groove option", coaster: "with initials", sign: "round or plaque", tray: "carved from one board", box: "carved from a block", bracket: "shelf support",
};
const ORDER = ["cutting_board", "coaster", "sign", "tray", "box", "bracket"];
const TICON: Record<string, (p: { size?: number }) => React.ReactElement> = { cutting_board: TCuttingBoard, coaster: TCoaster, sign: TSign, tray: TTray, box: TBox, bracket: TBracket };

/** The animated voice "core": rotating rings around a pulsing level meter. */
function Core() {
  return (
    <>
      <svg className="ring1" width="300" height="300" viewBox="0 0 300 300" aria-hidden="true">
        <circle cx="150" cy="150" r="140" fill="none" stroke="#3fe0ff" strokeWidth="1" strokeDasharray="2 8" opacity="0.7" />
        <path d="M150 10 A140 140 0 0 1 290 150" fill="none" stroke="#3fe0ff" strokeWidth="3" />
        <path d="M150 290 A140 140 0 0 1 10 150" fill="none" stroke="#3fe0ff" strokeWidth="3" />
      </svg>
      <svg className="ring2" width="300" height="300" viewBox="0 0 300 300" aria-hidden="true">
        <circle cx="150" cy="150" r="112" fill="none" stroke="#ffb547" strokeWidth="1.5" strokeDasharray="40 18" opacity="0.85" />
      </svg>
      <svg width="300" height="300" viewBox="0 0 300 300" aria-hidden="true">
        <circle cx="150" cy="150" r="86" fill="#0a1a26" stroke="#3fe0ff" strokeWidth="2" />
        <circle cx="150" cy="150" r="70" fill="none" stroke="#3fe0ff" strokeWidth="1" opacity="0.5" />
        <g className="bars" stroke="#3fe0ff" strokeWidth="4" strokeLinecap="round">
          {[[114, 20], [126, 48], [138, 32], [150, 68], [162, 40], [174, 56], [186, 20]].map(([x, h]) => <line key={x} x1={x} y1={150 - h / 2} x2={x} y2={150 + h / 2} />)}
        </g>
      </svg>
    </>
  );
}

export function Home() {
  const { go, setSeed, setProjectId, showError, health, level, can } = useApp();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [recent, setRecent] = useState<Project[]>([]);
  const [text, setText] = useState("");
  useEffect(() => {
    api.templates().then((t) => setTemplates([...t].sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key)))).catch((e) => showError((e as Error).message));
    api.projects().then((p) => setRecent(p.slice(0, 4))).catch(() => undefined);
  }, [showError]);

  const talk = (seed: string | null) => { setProjectId(null); setSeed(seed); go("talk"); };
  const pick = (t: Template) => talk(START[t.key] ?? `Make me a ${t.label.toLowerCase()}`);
  const open = (p: Project) => { setProjectId(p.id); go("design"); };
  const [making, setMaking] = useState(false);
  const blankCad = async () => {
    setMaking(true);
    try { const p = await api.newCad({ name: "CAD part" }); setProjectId(p.id); go("design"); }
    catch (e) { showError((e as Error).message); } finally { setMaking(false); }
  };

  return (
    <div className="hud-home">
      <section className="hud-core" aria-label="Start">
        <div className="hud-readout" aria-hidden="true">
          <div>SYS.READY · MODE: {level.toUpperCase()}</div>
          <div>UNITS: in / mm</div>
          <div>ASSIST: {health?.provider.label?.toUpperCase() ?? "…"}</div>
        </div>
        <button className="core-btn" onClick={() => talk(null)} aria-label="Talk: say or type what you want to make"><Core /></button>
        <h1 className="hud-title">What are we making today?</h1>
        <p className="dim" style={{ margin: 0 }}>Tap the core and talk — or type below.</p>
        <form className="hud-ask" onSubmit={(e) => { e.preventDefault(); if (text.trim()) talk(text.trim()); }}>
          <label htmlFor="home-ask" style={{ position: "absolute", left: -9999 }}>What do you want to make?</label>
          <input id="home-ask" className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. a 12 × 8 in maple cutting board with a juice groove" />
          <button className="btn primary" type="submit" disabled={!text.trim()}>Send</button>
        </form>
        <div className="hud-modes">
          <button className="btn" onClick={() => go("draw")}><IconDraw />Draw it</button>
          <button className="btn" onClick={() => go("photo")}><IconPhoto />Trace a photo</button>
          {can("intermediate") && <button className="btn" disabled={making} onClick={() => void blankCad()}><IconDesign />{making ? "Opening…" : "Blank CAD part"}</button>}
        </div>
      </section>

      <nav className="hud-rail" aria-label="Quick start">
        <span className="rail-label" aria-hidden="true">START</span>
        {templates.map((t) => { const Ic = TICON[t.key] ?? TGeneric; return (
          <button key={t.key} className={`rail-btn tip tip-l${t.key === "cutting_board" ? " featured" : ""}`} data-tip={`${t.label} — ${SHORT[t.key] ?? t.blurb}`} aria-label={`Start a ${t.label}`} onClick={() => pick(t)}><Ic size={24} /></button>); })}
        {recent.length > 0 && <>
          <span className="rail-sep" aria-hidden="true" />
          <span className="rail-label" aria-hidden="true">RECENT</span>
          {recent.map((p) => (
            <button key={p.id} className="rail-btn rail-recent tip tip-l" data-tip={`${p.name} (${p.status})`} aria-label={`Open ${p.name}`} onClick={() => open(p)}>
              {p.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "··"}
            </button>))}
        </>}
        <span className="rail-sep" aria-hidden="true" />
        <button className="rail-btn tip tip-l" data-tip="All projects" aria-label="All projects" onClick={() => go("projects")}><IAllProjects size={24} /></button>
      </nav>
    </div>
  );
}

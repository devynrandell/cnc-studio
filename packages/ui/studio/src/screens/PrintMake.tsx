import { useEffect, useRef, useState } from "react";
import { FILAMENTS } from "@cnc-studio/engine";
import { api } from "../api/client";
import type { CamResult, Project, Toolpath } from "../api/types";
import { GcodeView } from "../components/GcodeView";
import { ToolpathViewer } from "../components/ToolpathViewer";
import { fmtTime } from "../lib/units";
import { SendPanel } from "../components/SendPanel";
import { useApp } from "../state";

const STATUS_ICON = { pass: "✓", warn: "!", fail: "✕" } as const;
const FIL_COLOR: Record<string, string> = { pla: "#4f9cf0", pla_plus: "#3b7dd8", petg: "#2fb39a", abs: "#e0a43b", asa: "#d9783b", tpu: "#c35bd6", nylon: "#d8d2c4" };
type Quality = "draft" | "normal" | "fine";
interface Opts { filament: string; quality: Quality; infill_pct: number; supports: boolean; adhesion: "skirt" | "brim" | "none"; walls: number; scale_pct: number; rotate_deg: number; unit: "mm" | "in";
  hotend_c: string; bed_c: string; speed_mm_s: string; layer_height_mm: string }
const OPTS0: Opts = { filament: "pla", quality: "normal", infill_pct: 15, supports: false, adhesion: "skirt", walls: 2, scale_pct: 100, rotate_deg: 0, unit: "mm", hotend_c: "", bed_c: "", speed_mm_s: "", layer_height_mm: "" };
/** A model handed over from another screen (the 3D CAD's Print button), picked up when this screen opens. */
let pending: File | null = null;
export const queuePrintFile = (f: File) => { pending = f; };
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

export function PrintMake() {
  const { projectId, go, cam, setCam, can, profile } = useApp();
  const [project, setProject] = useState<Project | null>(null);
  const [handed] = useState<File | null>(() => { const f = pending; pending = null; return f; });
  const [source, setSource] = useState<"project" | "file">(projectId && !handed ? "project" : "file");
  const [file, setFile] = useState<File | null>(handed);
  const [o, setO] = useState<Opts>(OPTS0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fileRes, setFileRes] = useState<CamResult | null>(null);
  const [tp, setTp] = useState<Toolpath | null>(null);
  const inp = useRef<HTMLInputElement>(null);
  const adv = can("advanced"), mid = can("intermediate");

  useEffect(() => { if (projectId) api.project(projectId).then((p) => { setProject(p); if (p.object_type === "cad3d") setSource("file"); }).catch(() => undefined); }, [projectId]);
  const mine: CamResult | null = source === "project" ? (cam && cam.project_id === projectId && cam.printer ? cam : null) : fileRes;
  useEffect(() => { setTp(null); if (mine) api.toolpath(mine.toolpath_url).then(setTp).catch(() => undefined); }, [mine?.job_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = () => {
    const b: Record<string, unknown> = { filament: o.filament, quality: o.quality, infill_pct: o.infill_pct, supports: o.supports, adhesion: o.adhesion, walls: o.walls };
    if (o.scale_pct !== 100) b.scale = o.scale_pct / 100;
    if (o.rotate_deg) b.rotate_deg = o.rotate_deg;
    if (source === "file" && o.unit === "in") b.unit = "in";
    for (const k of ["hotend_c", "bed_c", "speed_mm_s", "layer_height_mm"] as const) if (o[k].trim() && Number(o[k]) > 0) b[k] = Number(o[k]);
    return b;
  };
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      if (source === "project") { if (!projectId) throw new Error("Open a design first, or print a model file."); setCam(await api.cam(projectId, body())); }
      else { if (!file) throw new Error("Choose an STL or OBJ file first."); setFileRes(await api.printFile(file, body())); }
    } catch (e) { setErr((e as Error).message); if (source === "project") setCam(null); else setFileRes(null); } finally { setBusy(false); }
  };
  const fil = FILAMENTS.find((f) => f.key === o.filament)!;
  const pr = profile?.printer;

  return (
    <div className="make">
      <h1>Print it <span className="dim small">{profile?.name}{pr ? ` · ${pr.nozzle_mm} mm nozzle · ${profile!.travel_mm[0]} x ${profile!.travel_mm[1]} x ${profile!.travel_mm[2]} mm` : ""}</span></h1>
      <section className="card">
        <h2>1. What are you printing?</h2>
        <div className="seg" role="radiogroup" aria-label="What to print">
          <button role="radio" aria-checked={source === "project"} className={source === "project" ? "on" : ""} disabled={!projectId || project?.object_type === "cad3d"} onClick={() => setSource("project")}>{project ? `This design: ${project.name}` : "A design (open one first)"}</button>
          <button role="radio" aria-checked={source === "file"} className={source === "file" ? "on" : ""} onClick={() => setSource("file")}>A model file (STL / OBJ)</button>
        </div>
        {source === "file" && <div className="row" style={{ gap: 10, marginTop: 10 }}>
          <input ref={inp} type="file" accept=".stl,.obj" hidden onChange={(e) => { setFile(e.target.files?.[0] ?? null); setFileRes(null); }} />
          <button className="btn" onClick={() => inp.current?.click()}>{file ? "Choose another file" : "Choose a file"}</button>
          {file && <span className="mono small">{file.name} · {(file.size / 1e6).toFixed(1)} MB</span>}
          <label className="row small" style={{ gap: 6 }}>Units in the file
            <select className="input" style={{ width: "auto" }} value={o.unit} onChange={(e) => setO({ ...o, unit: e.target.value as "mm" | "in" })}><option value="mm">millimetres</option><option value="in">inches</option></select></label>
        </div>}

        <h2 style={{ marginTop: 18 }}>2. Filament</h2>
        <div className="grid matgrid" role="radiogroup" aria-label="Filament">
          {FILAMENTS.map((f) => (
            <button key={f.key} role="radio" aria-checked={o.filament === f.key} className={`matcard${o.filament === f.key ? " on" : ""}`} onClick={() => setO({ ...o, filament: f.key })}>
              <span className="swatch" style={{ background: FIL_COLOR[f.key] ?? "#888" }} />
              <b>{f.name}</b><span className="dim small">{f.hotend_c} °C · bed {f.bed_c} °C</span>
              {f.needs_enclosure && <span className="badge">Enclosure</span>}
            </button>
          ))}
        </div>
        {fil.note && <p className="small dim">ℹ {fil.note}</p>}

        <h2 style={{ marginTop: 18 }}>3. Quality and strength</h2>
        <div className="seg" role="radiogroup" aria-label="Quality">
          {([["draft", "Quick (0.28 mm)"], ["normal", "Normal (0.2 mm)"], ["fine", "Fine (0.12 mm)"]] as const).map(([k, l]) => (
            <button key={k} role="radio" aria-checked={o.quality === k} className={o.quality === k ? "on" : ""} onClick={() => setO({ ...o, quality: k })}>{l}</button>))}
        </div>
        <div className="field-row" style={{ marginTop: 10 }}>
          <label className="field"><span>Infill {o.infill_pct}% <span className="dim small">{o.infill_pct < 10 ? "light, decorative" : o.infill_pct < 30 ? "everyday parts" : o.infill_pct < 60 ? "strong" : "very strong, heavy"}</span></span>
            <input type="range" min={0} max={100} step={5} value={o.infill_pct} onChange={(e) => setO({ ...o, infill_pct: Number(e.target.value) })} /></label>
          <label className="field"><span>Walls</span><select className="input" value={o.walls} onChange={(e) => setO({ ...o, walls: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}{n === 2 ? " (normal)" : n >= 4 ? " (strong)" : ""}</option>)}</select></label>
        </div>
        <div className="field-row" style={{ marginTop: 10 }}>
          <label className="row" style={{ gap: 10, minHeight: 44 }}><input type="checkbox" checked={o.supports} onChange={(e) => setO({ ...o, supports: e.target.checked })} style={{ width: 22, height: 22 }} />Supports under overhangs</label>
          <label className="field"><span>Bed adhesion</span><select className="input" value={o.adhesion} onChange={(e) => setO({ ...o, adhesion: e.target.value as Opts["adhesion"] })}>
            <option value="skirt">Skirt (primes the nozzle)</option><option value="brim">Brim (helps it stick)</option><option value="none">None</option></select></label>
        </div>
        {mid && <div className="field-row" style={{ marginTop: 10 }}>
          <label className="field"><span>Scale %</span><input className="input" type="number" min={1} max={1000} value={o.scale_pct} onChange={(e) => setO({ ...o, scale_pct: Number(e.target.value) })} /></label>
          <label className="field"><span>Turn on the bed</span><select className="input" value={o.rotate_deg} onChange={(e) => setO({ ...o, rotate_deg: Number(e.target.value) })}>{[0, 45, 90, 180, 270].map((d) => <option key={d} value={d}>{d}°</option>)}</select></label>
        </div>}
        {adv && <div className="field-row" style={{ marginTop: 10 }}>
          <label className="field"><span>Nozzle °C <span className="adv-tag">ADVANCED</span></span><input className="input" type="number" placeholder={String(fil.hotend_c)} value={o.hotend_c} onChange={(e) => setO({ ...o, hotend_c: e.target.value })} /></label>
          <label className="field"><span>Bed °C</span><input className="input" type="number" placeholder={String(fil.bed_c)} value={o.bed_c} onChange={(e) => setO({ ...o, bed_c: e.target.value })} /></label>
          <label className="field"><span>Speed mm/s</span><input className="input" type="number" placeholder="auto" value={o.speed_mm_s} onChange={(e) => setO({ ...o, speed_mm_s: e.target.value })} /></label>
          <label className="field"><span>Layer height mm</span><input className="input" type="number" step={0.02} placeholder="from quality" value={o.layer_height_mm} onChange={(e) => setO({ ...o, layer_height_mm: e.target.value })} /></label>
        </div>}
        <button className="btn primary big" style={{ marginTop: 14 }} disabled={busy} onClick={() => void run()}>{busy ? "Slicing…" : mine ? "Slice again" : "4. Slice it"}</button>
        {err && <p className="error" role="alert">{err}</p>}
      </section>

      {mine && mine.printer && <>
        <section className={`card ${mine.ok ? "accent" : ""}`} style={{ marginTop: 16 }}>
          <h2>Here's the print</h2>
          <p style={{ fontSize: 22 }}>{mine.summary}</p>
          <div className="row sizes">
            <span className="size">⏱ about {fmtTime(mine.est_time_s)}</span>
            <span className="size">🧵 {mine.printer.filament_m} m · {mine.printer.filament_g} g</span>
            <span className="size">▤ {mine.printer.layers} layers of {mine.printer.settings.layer_height_mm} mm</span>
            <span className="size">🌡 {mine.printer.settings.hotend_c} °C / bed {mine.printer.settings.bed_c} °C</span>
          </div>
          {mine.warnings.map((w) => <p key={w} className="small" style={{ color: "var(--warn)", margin: "8px 0 0" }}>⚠ {w}</p>)}
        </section>

        <section className="card" style={{ marginTop: 16 }} aria-label="Checks">
          <h2>Checks <span className="dim small">{mine.check_counts.n_pass} ok · {mine.check_counts.n_warn} heads-up · {mine.check_counts.n_fail} problems</span></h2>
          <ul className="checks">{mine.programs[0]?.checks.filter((c) => mid || c.status !== "pass").map((c) => (
            <li key={c.id} className={`check-row ${c.status}`}><span className="ci" aria-label={c.status}>{STATUS_ICON[c.status]}</span>
              <span><b>{c.name}</b>{c.status !== "pass" && <span className="why"> — {c.plain}</span>}<span className="detail dim small"> {c.detail}</span></span></li>))}</ul>
        </section>

        <section className="card" style={{ marginTop: 16 }}>
          <h2>Preview</h2>
          <img className="zmap" src={mine.preview_url} alt="Sliced print preview" />
          {tp && <><h2 style={{ marginTop: 14 }}>Watch it print</h2><ToolpathViewer data={tp} /></>}
        </section>

        {adv && <section className="card" style={{ marginTop: 16 }} aria-label="G-code"><h2>G-code <span className="adv-tag">ADVANCED</span></h2><GcodeView programs={mine.programs} jobId={mine.job_id} /></section>}

        <SendCard res={mine} firmware={pr?.firmware ?? "marlin"} go={go} />
      </>}
    </div>
  );
}

function SendCard({ res, firmware, go }: { res: CamResult; firmware: string; go: (r: "machine") => void }) {
  const { profile } = useApp();
  const hasConn = !!profile?.connection;
  const [host, setHost] = useState(store.get("klipper.host") ?? "");
  const [port, setPort] = useState(Number(store.get("klipper.port") ?? 7125));
  const [start, setStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const p = res.programs[0]!;
  const send = async () => {
    setBusy(true); setMsg(null);
    store.set("klipper.host", host); store.set("klipper.port", String(port));
    try { const r = await api.sendToKlipper(res.job_id, host, port, start); setMsg(r.started ? `Sent and printing: ${r.path}` : `Sent: ${r.path}. Start it from the printer's screen.`); }
    catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="sendbar" style={{ flexDirection: "column", alignItems: "stretch" }}>
      {!res.ok && <div className="error" role="alert"><b>Fix these first:</b><ul>{res.blocking_reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
      <div className="card">
        <h2>Send it to the printer</h2>
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <a className={`btn primary big${res.ok ? "" : " disabled"}`} aria-disabled={!res.ok} href={res.ok ? p.download_url : undefined} download={p.file}>Download {p.file}</a>
          <span className="dim small">Copy it to the printer's SD card or USB stick, or open it in OctoPrint.</span>
        </div>
        {!hasConn && <><h3 style={{ marginTop: 16 }}>Over Wi-Fi (Klipper: Mainsail / Fluidd){firmware === "klipper" ? "" : <span className="dim small"> — for Klipper printers</span>}</h3>
        <div className="field-row">
          <label className="field"><span>Printer address</span><input className="input" placeholder="mainsailos.local or 192.168.1.60" value={host} onChange={(e) => setHost(e.target.value)} /></label>
          <label className="field" style={{ maxWidth: 140 }}><span>Port</span><input className="input" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} /></label>
          <label className="row" style={{ gap: 8, minHeight: 44 }}><input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} style={{ width: 22, height: 22 }} />Start printing</label>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <button className="btn primary" disabled={!res.ok || busy || !host.trim()} onClick={() => void send()}>{busy ? "Sending…" : "Send over Wi-Fi"}</button>
          <button className="btn" onClick={() => go("machine")}>Wi-Fi bridge help</button>
        </div>
        <p className="dim small">Needs the CNC Studio Wi-Fi Bridge running on this computer. Port 7125 is Moonraker; use 80 if your printer only answers through Mainsail.</p>
        {msg && <p className="small" role="status">{msg}</p>}</>}
      </div>
      <SendPanel jobId={res.job_id} ok={res.ok} file={p.file} printer />
    </section>
  );
}

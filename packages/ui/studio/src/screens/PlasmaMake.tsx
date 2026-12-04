import { useEffect, useState } from "react";
import { PLASMA_MATERIALS } from "@cnc-studio/engine";
import { api } from "../api/client";
import type { CamResult, Project, Toolpath } from "../api/types";
import { GcodeView } from "../components/GcodeView";
import { CutSim } from "../components/CutSim";
import { SendPanel } from "../components/SendPanel";
import { fmtTime } from "../lib/units";
import { useApp } from "../state";

const STATUS_ICON = { pass: "✓", warn: "!", fail: "✕" } as const;
const SWATCH: Record<string, string> = {
  mild_steel: "linear-gradient(135deg,#5b6068,#7d838c 50%,#545961)", stainless: "linear-gradient(135deg,#c8cdd2,#9aa1a8 50%,#d5d9dd)",
  aluminium: "linear-gradient(120deg,#d7dde3,#9aa5af 50%,#cfd6dc)", galvanized: "radial-gradient(circle at 30% 40%,#c9ced3,#9097a0 60%,#b5bbc2)", brass: "linear-gradient(135deg,#c9a24a,#a8832f 50%,#d6b45d)",
};
const GAUGES = [{ l: "16 ga (1.5)", mm: 1.5 }, { l: "1/8 in (3.2)", mm: 3.2 }, { l: "3/16 in (4.8)", mm: 4.8 }, { l: "1/4 in (6.4)", mm: 6.35 }, { l: "3/8 in (9.5)", mm: 9.53 }, { l: "1/2 in (12.7)", mm: 12.7 }];
type Ov = Partial<Record<"feed" | "pierce_delay_s" | "kerf_mm" | "cut_height_mm" | "pierce_height_mm", string>>;

export function PlasmaMake() {
  const { projectId, go, cam, setCam, can, profile } = useApp();
  const [project, setProject] = useState<Project | null>(null);
  const [material, setMaterial] = useState("mild_steel");
  const [thickness, setThickness] = useState(3.2);
  const [copies, setCopies] = useState(1);
  const [through, setThrough] = useState(true);
  const [lead, setLead] = useState("");
  const [touch, setTouch] = useState(false);
  const [sw, setSw] = useState("");
  const [ov, setOv] = useState<Ov>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tp, setTp] = useState<Toolpath | null>(null);
  const mid = can("intermediate"), adv = can("advanced");

  useEffect(() => {
    if (!projectId) return;
    api.project(projectId).then((p) => { setProject(p); if (p.params?.dims) setThickness(Math.min(25, p.params.dims.thickness_mm)); }).catch(() => undefined);
  }, [projectId]);
  const mine: CamResult | null = cam && cam.project_id === projectId && cam.plasma ? cam : null;
  useEffect(() => { setTp(null); if (mine) api.toolpath(mine.toolpath_url).then(setTp).catch(() => undefined); }, [mine?.job_id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!projectId) return <div className="placeholder"><div><h1>Nothing to cut yet</h1><p className="dim">Design a part on Home or import a DXF in Design, then come back here.</p><button className="btn primary big" onClick={() => go("home")}>Go to Home</button></div></div>;

  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const dt = project?.params?.dims?.thickness_mm;
      if (dt !== undefined && Math.abs(dt - thickness) > 0.01) await api.patchProject(projectId, { params: { thickness_mm: thickness } });
      const o: Record<string, number> = {};
      for (const [k, v] of Object.entries(ov)) if (v != null && v.trim() !== "" && Number(v) >= 0) o[k] = Number(v);
      const b: Record<string, unknown> = { material, copies, through_features: through };
      if (Object.keys(o).length) b.plasma_overrides = o;
      if (lead.trim()) b.lead_in_mm = Number(lead);
      if (touch) { b.touch_off = true; if (sw.trim()) b.switch_offset_mm = Number(sw); }
      setCam(await api.cam(projectId, b));
    } catch (e) { setErr((e as Error).message); setCam(null); } finally { setBusy(false); }
  };
  const mat = PLASMA_MATERIALS.find((m) => m.key === material);
  const rec = mine?.plasma?.recipe;
  const field = (k: keyof Ov, label: string, unit: string, step: number) => (
    <label className="field"><span>{label} <span className="dim small">{unit}</span></span>
      <input className="input mono" type="number" step={step} placeholder={rec ? String(rec[k]) : "auto"} value={ov[k] ?? ""} onChange={(e) => setOv({ ...ov, [k]: e.target.value })} /></label>
  );

  return (
    <div className="make">
      <h1>Cut it with plasma <span className="dim small">{profile?.name}{profile?.plasma ? ` · ${profile.plasma.amps} A` : ""}</span></h1>
      <section className="card">
        <h2>1. What metal?</h2>
        <div className="grid matgrid" role="radiogroup" aria-label="Metal">
          {PLASMA_MATERIALS.map((m) => (
            <button key={m.key} role="radio" aria-checked={material === m.key} className={`matcard${material === m.key ? " on" : ""}`} onClick={() => setMaterial(m.key)}>
              <span className="swatch" style={{ background: SWATCH[m.key] ?? "#777" }} /><b>{m.name}</b>
            </button>
          ))}
        </div>
        {mat?.note && <p className="small" style={{ color: material === "galvanized" ? "var(--warn)" : undefined }}>ℹ {mat.note}</p>}
        <h2 style={{ marginTop: 18 }}>2. How thick is the plate?</h2>
        <div className="row">
          <button className="btn" aria-label="Thinner" onClick={() => setThickness((v) => Math.max(0.5, Math.round((v - 0.5) * 10) / 10))}>−</button>
          <div className="bignum" aria-live="polite">{thickness.toFixed(1)} mm <span className="dim small">({(thickness / 25.4).toFixed(3)} in)</span></div>
          <button className="btn" aria-label="Thicker" onClick={() => setThickness((v) => Math.min(50, Math.round((v + 0.5) * 10) / 10))}>+</button>
        </div>
        <div className="chips">{GAUGES.map((g) => <button key={g.mm} className="chip soft" onClick={() => setThickness(g.mm)}>{g.l}</button>)}</div>
        <h2 style={{ marginTop: 18 }}>3. How many?</h2>
        <div className="row" style={{ gap: 10 }}>
          <input className="input" type="number" min={1} max={200} value={copies} onChange={(e) => setCopies(Math.max(1, Math.min(200, Math.round(Number(e.target.value) || 1))))} style={{ maxWidth: 120 }} />
          <span className="dim small">Copies are laid out in rows on the sheet.</span>
        </div>
        <label className="row" style={{ gap: 10, minHeight: 44, marginTop: 8 }}><input type="checkbox" checked={through} onChange={(e) => setThrough(e.target.checked)} style={{ width: 22, height: 22 }} />Cut text and engraved shapes all the way through</label>
        {mid && <div className="field-row" style={{ marginTop: 6 }}>
          <label className="field"><span>Lead-in length <span className="dim small">mm</span></span><input className="input" type="number" step={0.5} placeholder="auto" value={lead} onChange={(e) => setLead(e.target.value)} /></label>
          <label className="row" style={{ gap: 10, minHeight: 44 }}><input type="checkbox" checked={touch} onChange={(e) => setTouch(e.target.checked)} style={{ width: 22, height: 22 }} />Touch off the plate before each pierce</label>
          {touch && <label className="field"><span>Switch offset <span className="dim small">mm</span></span><input className="input" type="number" step={0.1} placeholder="0" value={sw} onChange={(e) => setSw(e.target.value)} /></label>}
        </div>}
        {adv && <div className="field-row" style={{ marginTop: 6 }}>
          {field("feed", "Cut speed", "mm/min", 50)}{field("pierce_delay_s", "Pierce delay", "s", 0.1)}{field("kerf_mm", "Kerf", "mm", 0.1)}
          {field("pierce_height_mm", "Pierce height", "mm", 0.1)}{field("cut_height_mm", "Cut height", "mm", 0.1)}
        </div>}
        <button className="btn primary big" style={{ marginTop: 14 }} disabled={busy} onClick={() => void run()}>{busy ? "Working out the cuts…" : mine ? "Redo the cut paths" : "4. Make the cut paths"}</button>
        {err && <p className="error" role="alert">{err}</p>}
      </section>

      {mine && mine.plasma && rec && <>
        <section className={`card ${mine.ok ? "accent" : ""}`} style={{ marginTop: 16 }}>
          <h2>Here's the plan</h2>
          <p style={{ fontSize: 22 }}>{mine.summary}</p>
          <div className="row sizes">
            <span className="size">⏱ about {fmtTime(mine.est_time_s)}</span><span className="size">⚡ {mine.plasma.pierces} pierces · {mine.plasma.cut_m} m of cutting</span>
            <span className="size">Sheet at least {mine.stock_mm[0]!.toFixed(0)} × {mine.stock_mm[1]!.toFixed(0)} mm</span>
          </div>
          {mine.warnings.map((w) => <p key={w} className="small" style={{ color: "var(--warn)", margin: "8px 0 0" }}>⚠ {w}</p>)}
        </section>

        <section className="card" style={{ marginTop: 16 }} aria-label="Cut settings">
          <h2>Cut settings</h2>
          <div className="tablewrap"><table className="table"><thead><tr><th>Amps</th><th>Speed</th><th>Pierce height</th><th>Pierce delay</th><th>Cut height</th><th>Kerf</th></tr></thead><tbody>
            <tr><td className="mono">{rec.amps} A</td><td className="mono">{rec.feed} mm/min</td><td className="mono">{rec.pierce_height_mm} mm</td><td className="mono">{rec.pierce_delay_s} s</td><td className="mono">{rec.cut_height_mm} mm</td><td className="mono">{rec.kerf_mm} mm</td></tr>
          </tbody></table></div>
          <p className="dim small">Starting points from typical air-plasma cut charts. Check your torch's chart for the consumables you use, and set the air pressure it gives. Change the numbers above (Advanced) after a test cut.</p>
        </section>

        <section className="card" style={{ marginTop: 16 }} aria-label="Safety checks">
          <h2>Safety checks <span className="dim small">{mine.check_counts.n_pass} ok · {mine.check_counts.n_warn} heads-up · {mine.check_counts.n_fail} problems</span></h2>
          <ul className="checks">{mine.programs[0]?.checks.filter((c) => mid || c.status !== "pass").map((c) => (
            <li key={c.id} className={`check-row ${c.status}`}><span className="ci" aria-label={c.status}>{STATUS_ICON[c.status]}</span>
              <span><b>{c.name}</b>{c.status !== "pass" && <span className="why"> — {c.plain}</span>}<span className="detail dim small"> {c.detail}</span></span></li>))}</ul>
        </section>

        <section className="card" style={{ marginTop: 16 }}>
          <h2>The cut paths on the sheet</h2>
          <img className="zmap" src={mine.preview_url} alt="Cut paths on the sheet" />
          <p className="dim small">Black: cuts (as wide as the kerf). Yellow: lead-ins, which start in the scrap. Outside edges are cut clockwise and holes counter-clockwise so the clean side of the cut stays on the part.</p>
          {tp && <><h2 style={{ marginTop: 14 }}>Simulate the cut</h2><CutSim data={tp} /></>}
        </section>
          <SendPanel jobId={mine.job_id} ok={mine.ok} file={mine.programs[0]?.file} />

        {adv && <section className="card" style={{ marginTop: 16 }} aria-label="G-code"><h2>G-code <span className="adv-tag">ADVANCED</span></h2><GcodeView programs={mine.programs} jobId={mine.job_id} /></section>}

        <section className="card" style={{ marginTop: 16 }}>
          <h2>Before you cut</h2>
          <ol className="small">
            <li>Fill the water table and clear anything that can burn from around the table.</li>
            <li>Set the amps and air pressure on the plasma unit; check the nozzle and electrode aren't worn.</li>
            <li>Clamp or weigh down the sheet and connect the ground clamp to it (or the slats).</li>
            <li>Set zero at the lower-left corner of the sheet (Control → Set zero) and run a dry run with the torch off.</li>
            <li>Wear a shade 5–8 face shield, gloves and leather; keep a fire extinguisher in reach.</li>
          </ol>
        </section>

        <section className="sendbar">
          <button className="btn primary big" disabled={!mine.ok} aria-disabled={!mine.ok} onClick={() => go("machine")}>Send to the table</button>
          {!mine.ok && <div className="error" role="alert"><b>Can't send yet:</b><ul>{mine.blocking_reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
        </section>
      </>}
    </div>
  );
}

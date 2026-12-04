import { useEffect, useState } from "react";
import { LASER_MATERIALS, LASER_FORBIDDEN } from "@cnc-studio/engine";
import { api } from "../api/client";
import type { CamResult, LaserTestResult, Project, Toolpath } from "../api/types";
import { GcodeView } from "../components/GcodeView";
import { CutSim } from "../components/CutSim";
import { SendPanel } from "../components/SendPanel";
import { fmtTime } from "../lib/units";
import { useApp } from "../state";

const STATUS_ICON = { pass: "✓", warn: "!", fail: "✕" } as const;
const SWATCH: Record<string, string> = {
  plywood: "linear-gradient(0deg,#d4a96a 0 18%,#c29a5e 18% 24%,#d9b177 24% 60%,#c29a5e 60% 66%,#d4a96a 66%)", hardwood: "linear-gradient(100deg,#6d4128,#8a5636 45%,#5c3520 75%,#7b4b2c)",
  pine: "linear-gradient(100deg,#e8c48a,#d9a95f 40%,#e9c88e 70%,#cf9f58)", mdf: "linear-gradient(135deg,#a78560,#9a7a56)", cardboard: "linear-gradient(135deg,#c8a578,#b38f62)",
  leather: "linear-gradient(135deg,#8a5a34,#6e4526)", felt: "linear-gradient(135deg,#7a8c9c,#5e6f80)", cork: "radial-gradient(circle at 30% 30%,#c49a6c,#a77d52)",
  acrylic: "linear-gradient(135deg,#2a2a33,#45454f)", slate: "linear-gradient(135deg,#4a4f57,#3a3e45)", anodized_aluminium: "linear-gradient(135deg,#2b2b35,#40404c)", glass: "linear-gradient(135deg,#cfe8f2,#a8d0e0)",
};
const THICK = [{ label: "1/8 in (3 mm)", mm: 3 }, { label: "1/4 in (6 mm)", mm: 6.35 }];
const WOODS = new Set(["plywood", "hardwood", "pine", "mdf"]);
type Ov = Partial<Record<"power_pct" | "feed" | "passes", string>>;

export function LaserMake() {
  const { projectId, go, cam, setCam, can, profile } = useApp();
  const [project, setProject] = useState<Project | null>(null);
  const [material, setMaterial] = useState("plywood");
  const [thickness, setThickness] = useState(3);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tp, setTp] = useState<Toolpath | null>(null);
  const [edits, setEdits] = useState<Record<string, Ov>>({});
  const [skip, setSkip] = useState<string[]>([]);
  const [lines, setLines] = useState(0.1);
  const [test, setTest] = useState<LaserTestResult | null>(null);
  const adv = can("advanced");
  const isPhoto = !!project?.spec?.relief;

  useEffect(() => {
    if (!projectId) return;
    api.project(projectId).then((p) => {
      setProject(p);
      if (p.material && LASER_MATERIALS.some((m) => m.key === p.material)) setMaterial(p.material);
      if (p.params?.dims && !p.spec?.relief) setThickness(Math.min(12, p.params.dims.thickness_mm));
    }).catch(() => undefined);
  }, [projectId]);
  const mine: CamResult | null = cam && cam.project_id === projectId && cam.laser ? cam : null;
  useEffect(() => { setTp(null); if (mine) api.toolpath(mine.toolpath_url).then(setTp).catch(() => undefined); }, [mine?.job_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const laser = profile?.laser;
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const dt = project?.params?.dims?.thickness_mm;
      if (!isPhoto && dt !== undefined && Math.abs(dt - thickness) > 0.01) await api.patchProject(projectId!, { params: { thickness_mm: thickness } });
      const ov: Record<string, Record<string, number>> = {};
      for (const [id, e] of Object.entries(edits)) {
        const o: Record<string, number> = {};
        for (const [k, v] of Object.entries(e)) if (v != null && v.trim() !== "" && Number(v) > 0) o[k] = Number(v);
        if (Object.keys(o).length) ov[id] = o;
      }
      const res = await api.cam(projectId!, { material, ...(Object.keys(ov).length ? { laser_overrides: ov } : {}), ...(skip.length ? { skip_ops: skip } : {}), ...(adv ? { line_interval_mm: lines } : {}) });
      setCam(res);
    } catch (e) { setErr((e as Error).message); setCam(null); } finally { setBusy(false); }
  };
  const runTest = async (kind: "engrave" | "cut") => {
    setBusy(true); setErr(null);
    try { setTest(await api.laserTest(material, kind, thickness)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const mat = LASER_MATERIALS.find((m) => m.key === material);
  const canCut = !!mat?.cut;
  const edited = Object.values(edits).some((e) => Object.values(e).some((v) => v && v.trim()));

  if (!projectId) return (
    <div className="make">
      <h1>Laser</h1>
      <section className="card"><h2>Nothing to burn yet</h2><p className="dim">Design something on Home, or make a material test below to dial in your laser.</p>
        <button className="btn primary" onClick={() => go("home")}>Go to Home</button></section>
      <TestCard material={material} setMaterial={setMaterial} busy={busy} run={runTest} test={test} err={err} />
    </div>
  );

  return (
    <div className="make">
      <h1>Make it with the laser <span className="dim small">{profile?.name}{laser ? ` · ${laser.power_w} W ${(laser.source ?? "diode") === "co2" ? "CO2" : laser.source ?? "diode"}` : ""}</span></h1>
      <section className="card">
        <h2>1. What are you burning?</h2>
        <MaterialGrid material={material} setMaterial={setMaterial} />
        <p className="small" style={{ color: "var(--warn)" }}>Never laser PVC, vinyl, faux leather, polycarbonate, ABS or anything you can't identify — some give off toxic gas.</p>
        {!isPhoto && canCut && <>
          <h2 style={{ marginTop: 18 }}>2. How thick is it?</h2>
          <div className="row">
            <button className="btn" aria-label="Thinner" onClick={() => setThickness((v) => Math.max(0.5, Math.round((v - 0.5) * 10) / 10))}>−</button>
            <div className="bignum" aria-live="polite">{thickness.toFixed(1)} mm</div>
            <button className="btn" aria-label="Thicker" onClick={() => setThickness((v) => Math.min(25, Math.round((v + 0.5) * 10) / 10))}>+</button>
            <div className="chips" style={{ margin: 0 }}>{THICK.map((t) => <button key={t.mm} className="chip soft" onClick={() => setThickness(t.mm)}>{t.label}</button>)}</div>
          </div>
        </>}
        {isPhoto && <p className="dim small">This is a picture carving, so the laser engraves it as a greyscale photo: darker areas burn darker.</p>}
        {mat?.note && <p className="small dim">ℹ {mat.note}</p>}
        <button className="btn primary big" style={{ marginTop: 14 }} disabled={busy} onClick={() => void run()}>{busy ? "Working out the burn…" : mine ? "Redo the laser job" : "3. Make the laser job"}</button>
        {err && <p className="error" role="alert">{err}</p>}
      </section>

      {mine && mine.laser && <>
        <section className={`card ${mine.ok ? "accent" : ""}`} style={{ marginTop: 16 }}>
          <h2>Here's the plan</h2>
          <p style={{ fontSize: 22 }}>{mine.summary}</p>
          <div className="row sizes">
            <span className="size">⏱ about {fmtTime(mine.est_time_s)}</span><span className="size">✶ {mine.laser.burn_m} m of burning</span>
            <span className="size">Material at least {mine.stock_mm[0]!.toFixed(0)} × {mine.stock_mm[1]!.toFixed(0)} mm</span>
          </div>
          {mine.warnings.map((w) => <p key={w} className="small" style={{ color: "var(--warn)", margin: "8px 0 0" }}>⚠ {w}</p>)}
        </section>

        <section className="card" style={{ marginTop: 16 }} aria-label="Laser settings">
          <h2>Laser settings</h2>
          <p className="dim small" style={{ marginTop: 0 }}>Starting points for your laser and material. Every laser is a little different — run a material test once to fine-tune them.</p>
          <div className="tablewrap"><table className="table"><thead><tr><th>Step</th><th>Power</th><th>Speed</th><th>Passes</th>{can("intermediate") && <th>Run</th>}</tr></thead><tbody>
            {mine.laser.ops.map((o, i) => {
              const off = skip.includes(o.id);
              const cell = (k: "power_pct" | "feed" | "passes", unit: string, step: number) => can("intermediate")
                ? <input className="input mono" type="number" step={step} aria-label={`${o.label} ${k}`} value={edits[o.id]?.[k] ?? String(o[k])} onChange={(e) => setEdits({ ...edits, [o.id]: { ...edits[o.id], [k]: e.target.value } })} />
                : <span className="mono">{o[k]} {unit}</span>;
              return (
                <tr key={o.id} className={off ? "off" : ""}><td><b>{i + 1}. {o.label}</b></td><td>{cell("power_pct", "%", 5)}</td><td>{cell("feed", "mm/min", 100)}</td><td>{cell("passes", "", 1)}</td>
                  {can("intermediate") && <td><input type="checkbox" checked={!off} aria-label={`Run ${o.label}`} onChange={(e) => setSkip(e.target.checked ? skip.filter((x) => x !== o.id) : [...skip, o.id])} style={{ width: 20, height: 20 }} /></td>}</tr>
              );
            })}
          </tbody></table></div>
          {can("intermediate") && <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <button className="btn primary" disabled={busy || (!edited && skip.join() === mine.laser.ops.filter((o) => o.skipped).map((o) => o.id).join())} onClick={() => void run()}>Redo with these settings</button>
            <button className="btn" disabled={!edited} onClick={() => setEdits({})}>Use recommended settings</button>
          </div>}
          {adv && <label className="field" style={{ marginTop: 10, maxWidth: 260 }}><span>Engraving line spacing (mm) <span className="adv-tag">ADVANCED</span></span>
            <input className="input" type="number" step={0.01} min={0.05} max={1} value={lines} onChange={(e) => setLines(Number(e.target.value))} /></label>}
        </section>

        <section className="card" style={{ marginTop: 16 }} aria-label="Safety checks">
          <h2>Safety checks <span className="dim small">{mine.check_counts.n_pass} ok · {mine.check_counts.n_warn} heads-up · {mine.check_counts.n_fail} problems</span></h2>
          <ul className="checks">{mine.programs[0]?.checks.filter((c) => can("intermediate") || c.status !== "pass").map((c) => (
            <li key={c.id} className={`check-row ${c.status}`}><span className="ci" aria-label={c.status}>{STATUS_ICON[c.status]}</span>
              <span><b>{c.name}</b>{c.status !== "pass" && <span className="why"> — {c.plain}</span>}<span className="detail dim small"> {c.detail}</span></span></li>))}</ul>
        </section>

        <section className="card" style={{ marginTop: 16 }}>
          <h2>What the burn will look like</h2>
          <img className="zmap" src={mine.preview_url} alt="Simulated laser burn" />
          {tp && <><h2 style={{ marginTop: 14 }}>Simulate the burn</h2><CutSim data={tp} /></>}
        </section>
          <SendPanel jobId={mine.job_id} ok={mine.ok} file={mine.programs[0]?.file} />

        {adv && <section className="card" style={{ marginTop: 16 }} aria-label="G-code"><h2>G-code <span className="adv-tag">ADVANCED</span></h2><GcodeView programs={mine.programs} jobId={mine.job_id} /></section>}

        <section className="card" style={{ marginTop: 16 }}>
          <h2>Before you press start</h2>
          <ol className="small">
            <li>Put on goggles rated for your laser's wavelength — anyone else in the room too.</li>
            <li>Turn on the smoke extraction or open the window and fan.</li>
            <li>Focus the laser on the top of the material.</li>
            <li>Set the start point at the lower-left corner of where the job should go (Control → Set zero), then use <b>Frame</b> to check it.</li>
            <li>Stay with the laser the whole time, with a fire extinguisher in reach.</li>
          </ol>
        </section>

        <section className="sendbar">
          <button className="btn primary big" disabled={!mine.ok} aria-disabled={!mine.ok} onClick={() => go("machine")}>Send to laser</button>
          {!mine.ok && <div className="error" role="alert"><b>Can't send yet:</b><ul>{mine.blocking_reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
        </section>
      </>}

      <TestCard material={material} setMaterial={setMaterial} busy={busy} run={runTest} test={test} err={null} hideMaterials thickness={WOODS.has(material) ? thickness : undefined} />
    </div>
  );
}

function MaterialGrid({ material, setMaterial }: { material: string; setMaterial: (k: string) => void }) {
  return (
    <div className="grid matgrid" role="radiogroup" aria-label="Material">
      {LASER_MATERIALS.map((m) => (
        <button key={m.key} role="radio" aria-checked={material === m.key} className={`matcard${material === m.key ? " on" : ""}`} onClick={() => setMaterial(m.key)}>
          <span className="swatch" style={{ background: SWATCH[m.key] ?? "#777" }} />
          <b>{m.name}</b>{!m.cut && <span className="badge">Engrave only</span>}
        </button>
      ))}
    </div>
  );
}

function TestCard({ material, setMaterial, busy, run, test, err, hideMaterials, thickness }: {
  material: string; setMaterial: (k: string) => void; busy: boolean; run: (k: "engrave" | "cut") => Promise<void>; test: LaserTestResult | null; err: string | null; hideMaterials?: boolean; thickness?: number
}) {
  const mat = LASER_MATERIALS.find((m) => m.key === material);
  return (
    <section className="card" style={{ marginTop: 16 }} aria-label="Material test">
      <h2>Material test grid</h2>
      <p className="dim small" style={{ marginTop: 0 }}>Burns a 5 × 5 grid of small squares on a scrap piece — power goes up left to right, speed goes up bottom to top. Pick the square you like and use its numbers.{thickness ? ` Cut tests use ${thickness} mm.` : ""}</p>
      {!hideMaterials && <MaterialGrid material={material} setMaterial={setMaterial} />}
      <div className="row" style={{ gap: 8, marginTop: 10 }}>
        <button className="btn primary" disabled={busy} onClick={() => void run("engrave")}>Make an engraving test</button>
        <button className="btn" disabled={busy || !mat?.cut} onClick={() => void run("cut")}>Make a cutting test</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {test && <div style={{ marginTop: 12 }}>
        <p>{test.summary} · about {fmtTime(test.est_time_s)} · {test.stock_mm[0]} × {test.stock_mm[1]} mm</p>
        {test.warnings.slice(0, 1).map((w) => <p key={w} className="small dim">{w}</p>)}
        <img className="zmap" src={test.preview_url} alt="Test grid preview" style={{ maxWidth: 360 }} />
        <div className="row" style={{ gap: 8 }}><a className="btn" href={test.download_url} download={test.file}>Download {test.file}</a></div>
      </div>}
      <p className="small dim">{Object.keys(LASER_FORBIDDEN).length} materials are blocked because they give off toxic gas or catch fire.</p>
    </section>
  );
}

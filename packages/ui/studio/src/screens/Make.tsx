import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { CamResult, Material, Project, Tool, Toolpath } from "../api/types";
import { BitIcon } from "../components/BitIcon";
import { GcodeView } from "../components/GcodeView";
import { CutSim } from "../components/CutSim";
import { SendPanel } from "../components/SendPanel";
import { fmtTime } from "../lib/units";
import { useApp } from "../state";
import { LaserMake } from "./LaserMake";
import { PrintMake } from "./PrintMake";
import { PlasmaMake } from "./PlasmaMake";

const WOOD: Record<string, string> = {
  pine: "linear-gradient(100deg,#e8c48a,#d9a95f 40%,#e9c88e 70%,#cf9f58)", hardwood: "linear-gradient(100deg,#6d4128,#8a5636 45%,#5c3520 75%,#7b4b2c)",
  plywood: "linear-gradient(0deg,#d4a96a 0 18%,#c29a5e 18% 24%,#d9b177 24% 60%,#c29a5e 60% 66%,#d4a96a 66%)", mdf: "linear-gradient(135deg,#a78560,#9a7a56)",
  acrylic: "linear-gradient(135deg,#b9e4ff,#7cc4f2)", hdpe: "linear-gradient(135deg,#f2f2f2,#d9d9d9)", aluminium_6061: "linear-gradient(120deg,#d7dde3,#9aa5af 50%,#cfd6dc)",
};
const STATUS_ICON = { pass: "✓", warn: "!", fail: "✕" } as const;
type FeedKey = "rpm" | "feed" | "plunge" | "doc" | "stepover";
const FEED_COLS: { k: FeedKey; label: string; unit: string; step: number }[] = [
  { k: "rpm", label: "Spindle", unit: "rpm", step: 500 }, { k: "feed", label: "Feed", unit: "mm/min", step: 50 },
  { k: "plunge", label: "Plunge", unit: "mm/min", step: 25 }, { k: "doc", label: "Depth/pass", unit: "mm", step: 0.1 },
  { k: "stepover", label: "Stepover", unit: "mm", step: 0.1 },
];
interface Setup {
  pocket_tool: string; profile_tool: string; engrave_tool: string; tabs: boolean; tab_count: string; tab_width: number; tab_height: number;
  stock_margin: string; ramp_deg: number; through_extra: number;
}
const SETUP0: Setup = { pocket_tool: "", profile_tool: "", engrave_tool: "", tabs: true, tab_count: "", tab_width: 8, tab_height: 2.5, stock_margin: "", ramp_deg: 3, through_extra: 0.3 };
const THICK = [{ label: "1/4 in", mm: 6.35 }, { label: "1/2 in", mm: 12.7 }, { label: "3/4 in", mm: 19.05 }];

export function Make() {
  const { profile } = useApp();
  const k = profile?.kind ?? "router";
  return k === "laser" ? <LaserMake /> : k === "printer" ? <PrintMake /> : k === "plasma" ? <PlasmaMake /> : <CncMake />;
}

function CncMake() {
  const { projectId, go, cam, setCam, showError, can } = useApp();
  const [project, setProject] = useState<Project | null>(null);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [material, setMaterial] = useState<string>("hardwood");
  const [thickness, setThickness] = useState<number>(12.7);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tp, setTp] = useState<Toolpath | null>(null);
  const [tools, setTools] = useState<Record<string, Tool>>({});
  const adv = can("advanced");
  const [setup, setSetup] = useState<Setup>(SETUP0);
  const [feedEdits, setFeedEdits] = useState<Record<string, Partial<Record<FeedKey, string>>>>({});
  const [opOrder, setOpOrder] = useState<string[] | null>(null);
  const [detail, setDetail] = useState<"fine" | "normal" | "fast">("normal");
  const [skipOps, setSkipOps] = useState<string[]>([]);

  useEffect(() => {
    api.materials().then(setMaterials).catch((e) => showError((e as Error).message));
    api.tools().then((t) => setTools(Object.fromEntries(t.map((x) => [x.key, x])))).catch(() => undefined);
  }, [showError]);
  useEffect(() => {
    if (!projectId) return;
    api.project(projectId).then((p) => {
      setProject(p);
      if (p.material) setMaterial(p.material);
      if (p.params?.dims) setThickness(p.params.dims.thickness_mm);
    }).catch((e) => showError((e as Error).message));
  }, [projectId, showError]);
  const mine: CamResult | null = cam && cam.project_id === projectId ? cam : null;
  useEffect(() => { setTp(null); if (mine) api.toolpath(mine.toolpath_url).then(setTp).catch(() => undefined); }, [mine?.job_id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!projectId) return <div className="placeholder"><div><h1>Nothing to make yet</h1><button className="btn primary big" onClick={() => go("home")}>Go to Home</button></div></div>;

  const designThickness = project?.params?.dims?.thickness_mm;
  const isRelief = !!project?.spec?.relief;
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      if (designThickness !== undefined && Math.abs(thickness - designThickness) > 0.01) await api.patchProject(projectId, { params: { thickness_mm: thickness } });
      const res = await api.cam(projectId, { material, ...(isRelief ? { detail } : {}), ...(adv ? advancedBody() : {}) });
      setCam(res);
      if (opOrder && res.operations) setOpOrder(res.operations.map((o) => o.id));     // the server may move the cut-out back to last
    } catch (e) { setErr((e as Error).message); setCam(null); } finally { setBusy(false); }
  };
  function advancedBody(): Record<string, unknown> {
    const b: Record<string, unknown> = { tabs: setup.tabs, tab_width: setup.tab_width, tab_height: setup.tab_height, ramp_deg: setup.ramp_deg, through_extra: setup.through_extra };
    if (setup.pocket_tool) b.pocket_tool = setup.pocket_tool;
    if (setup.profile_tool) b.profile_tool = setup.profile_tool;
    if (setup.engrave_tool) b.engrave_tool = setup.engrave_tool;
    if (setup.tab_count.trim()) b.tab_count = Number(setup.tab_count);
    if (setup.stock_margin.trim()) b.stock_margin = Number(setup.stock_margin);
    const ov: Record<string, Record<string, number>> = {};
    for (const [k, e] of Object.entries(feedEdits)) {
      const o: Record<string, number> = {};
      for (const [f, v] of Object.entries(e)) if (v != null && v.trim() !== "" && Number(v) > 0) o[f] = Number(v);
      if (Object.keys(o).length) ov[k] = o;
    }
    if (Object.keys(ov).length) b.feed_overrides = ov;
    if (opOrder) b.op_order = opOrder;
    if (skipOps.length) b.skip_ops = skipOps;
    return b;
  }
  const rack = Object.values(tools).filter((t) => t.active);
  const toolSelect = (label: string, key: "pocket_tool" | "profile_tool" | "engrave_tool", kinds: string[]) => (
    <label className="field"><span>{label}</span>
      <select className="input" value={setup[key]} onChange={(e) => setSetup({ ...setup, [key]: e.target.value })}>
        <option value="">Automatic</option>
        {rack.filter((t) => kinds.includes(t.kind)).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
      </select>
    </label>
  );
  const num = (label: string, key: "tab_width" | "tab_height" | "ramp_deg" | "through_extra", step: number) => (
    <label className="field"><span>{label}</span><input className="input" type="number" step={step} value={setup[key]} onChange={(e) => setSetup({ ...setup, [key]: Number(e.target.value) })} /></label>
  );
  const ops = mine?.operations ?? [];
  const orderedOps = opOrder ? [...ops].sort((a, b) => opOrder.indexOf(a.id) - opOrder.indexOf(b.id)) : ops;
  const moveOp = (i: number, d: number) => {
    const ids = orderedOps.map((o) => o.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setOpOrder(ids);
  };
  const opsChanged = (opOrder !== null && opOrder.join() !== ops.map((o) => o.id).join()) || skipOps.join() !== ops.filter((o) => o.skipped).map((o) => o.id).join();
  const edited = Object.values(feedEdits).some((e) => Object.values(e).some((v) => v && v.trim()));
  const passes = mine ? mine.programs.reduce((n, p) => n + p.ops.reduce((m, o) => m + (typeof o.passes === "number" ? o.passes : 0), 0), 0) : 0;

  return (
    <div className="make">
      <h1>Make it</h1>
      <section className="card">
        <h2>1. What is your board made of?</h2>
        <div className="grid matgrid" role="radiogroup" aria-label="Material">
          {materials.map((m) => (
            <button key={m.key} role="radio" aria-checked={material === m.key} className={`matcard${material === m.key ? " on" : ""}`} onClick={() => setMaterial(m.key)}>
              <span className="swatch" style={{ background: WOOD[m.key] ?? "#777" }} />
              <b>{m.name}</b>{m.advanced && <span className="badge">Advanced</span>}
              <span className="dim small">{m.notes}</span>
            </button>
          ))}
        </div>
        <h2 style={{ marginTop: 18 }}>2. How thick is it? <span className="dim small">(measure with a ruler or caliper)</span></h2>
        <div className="row">
          <button className="btn" aria-label="Thinner" onClick={() => setThickness((v) => Math.max(3, Math.round((v - 0.5) * 100) / 100))}>−</button>
          <div className="bignum" aria-live="polite">{thickness.toFixed(1)} mm <span className="dim small">({(thickness / 25.4).toFixed(2)} in)</span></div>
          <button className="btn" aria-label="Thicker" onClick={() => setThickness((v) => Math.min(50, Math.round((v + 0.5) * 100) / 100))}>+</button>
          <div className="chips" style={{ margin: 0 }}>{THICK.map((t) => <button key={t.mm} className="chip soft" onClick={() => setThickness(t.mm)}>{t.label}</button>)}</div>
        </div>
        {designThickness !== undefined && Math.abs(thickness - designThickness) > 0.01 && <p className="small" style={{ color: "var(--warn)" }}>Your design is {designThickness.toFixed(1)} mm thick. I'll adjust it to {thickness.toFixed(1)} mm.</p>}
        {isRelief && <>
          <h2 style={{ marginTop: 18 }}>How smooth? <span className="dim small">(finer takes longer)</span></h2>
          <div className="seg" role="radiogroup" aria-label="Finish">
            {([["fast", "Quick"], ["normal", "Normal"], ["fine", "Extra smooth"]] as const).map(([k, l]) => (
              <button key={k} role="radio" aria-checked={detail === k} className={detail === k ? "on" : ""} onClick={() => setDetail(k)}>{l}</button>
            ))}
          </div>
        </>}
        <button className="btn primary big" style={{ marginTop: 14 }} disabled={busy} onClick={() => void run()}>{busy ? "Working out the cuts…" : mine ? "Redo the toolpaths" : "3. Make the toolpaths"}</button>
        {err && <p className="error" role="alert">{err}</p>}
      </section>

      {adv && (
        <section className="card cam-setup" style={{ marginTop: 16 }} aria-label="Toolpath setup">
          <h2>Toolpath setup <span className="adv-tag">ADVANCED</span></h2>
          <div className="field-row">
            {toolSelect("Pockets", "pocket_tool", ["flat", "ball"])}
            {toolSelect("Cut-outs and holes", "profile_tool", ["flat"])}
            {toolSelect("Text and engraving", "engrave_tool", ["vbit", "flat", "ball"])}
          </div>
          <div className="field-row" style={{ marginTop: 10 }}>
            <label className="row" style={{ gap: 10, minHeight: 44 }}><input type="checkbox" checked={setup.tabs} onChange={(e) => setSetup({ ...setup, tabs: e.target.checked })} style={{ width: 22, height: 22 }} />Holding tabs</label>
            {setup.tabs && <>
              <label className="field"><span>Number of tabs</span><input className="input" type="number" min={0} max={12} placeholder="auto" value={setup.tab_count} onChange={(e) => setSetup({ ...setup, tab_count: e.target.value })} /></label>
              {num("Tab width (mm)", "tab_width", 0.5)}
              {num("Tab height (mm)", "tab_height", 0.5)}
            </>}
          </div>
          <div className="field-row" style={{ marginTop: 10 }}>
            <label className="field"><span>Board margin (mm)</span><input className="input" type="number" min={3} placeholder="auto" value={setup.stock_margin} onChange={(e) => setSetup({ ...setup, stock_margin: e.target.value })} /></label>
            {num("Ramp angle (°)", "ramp_deg", 0.5)}
            {num("Cut into spoilboard (mm)", "through_extra", 0.1)}
          </div>
          <div className="row" style={{ gap: 8, marginTop: 12 }}>
            <button className="btn primary" disabled={busy} onClick={() => void run()}>{busy ? "Working…" : "Redo the toolpaths with this setup"}</button>
            <button className="btn" onClick={() => { setSetup(SETUP0); setFeedEdits({}); setOpOrder(null); setSkipOps([]); }}>Back to automatic</button>
          </div>
          <p className="dim small">Everything still goes through the safety checks. Values the machine or bit can't do are pulled back and listed in the plan.</p>
        </section>
      )}

      {mine && (
        <>
          <section className={`card ${mine.ok ? "accent" : ""}`} style={{ marginTop: 16 }}>
            <h2>Here's the plan</h2>
            <p style={{ fontSize: 22 }}>{mine.summary}</p>
            <div className="row sizes">
              <span className="size">⏱ about {fmtTime(mine.est_time_s)}</span><span className="size">🔩 {mine.bits} bit{mine.bits === 1 ? "" : "s"}</span>
              <span className="size">↧ {passes} passes</span><span className="size">Board at least {(mine.stock_mm[0] / 25.4).toFixed(1)} × {(mine.stock_mm[1] / 25.4).toFixed(1)} in</span>
            </div>
            {mine.warnings.map((w) => <p key={w} className="small" style={{ color: "var(--warn)", margin: "8px 0 0" }}>⚠ {w}</p>)}
          </section>

          {adv && ops.length > 0 && (
            <section className="card" style={{ marginTop: 16 }} aria-label="Operations">
              <h2>Operations <span className="adv-tag">ADVANCED</span></h2>
              <p className="dim small" style={{ marginTop: 0 }}>The order the cuts run in. Operations next to each other that use the same bit share one bit change. The cut-out always runs last.</p>
              <ol className="ops-list">
                {orderedOps.map((o, i) => {
                  const off = skipOps.includes(o.id);
                  return (
                    <li key={o.id} className={off ? "off" : ""}>
                      <span className="mono dim">{String(i + 1).padStart(2, "0")}</span>
                      <span className="ops-name"><b>{o.label}</b><span className="dim small">{o.tool}</span></span>
                      <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={!off} onChange={(e) => setSkipOps(e.target.checked ? skipOps.filter((x) => x !== o.id) : [...skipOps, o.id])} style={{ width: 20, height: 20 }} />Cut</label>
                      <button className="chip" aria-label={`Move ${o.label} earlier`} disabled={i === 0} onClick={() => moveOp(i, -1)}>↑</button>
                      <button className="chip" aria-label={`Move ${o.label} later`} disabled={i === orderedOps.length - 1} onClick={() => moveOp(i, 1)}>↓</button>
                    </li>
                  );
                })}
              </ol>
              <button className="btn primary" disabled={busy || !opsChanged} onClick={() => void run()}>Redo in this order</button>
            </section>
          )}

          <section className="card" style={{ marginTop: 16 }}>
            <h2>Bits you need</h2>
            <div className="row" style={{ alignItems: "flex-start", gap: 20 }}>
              {mine.programs.map((p, i) => (
                <div key={p.file} className="bitcard">
                  <BitIcon kind={tools[p.tool_key]?.kind ?? "flat"} diameter={tools[p.tool_key]?.diameter ?? 6.35} />
                  <b>Step {i + 1}: {p.tool}</b>
                  <span className="dim small">{p.ops.map((o) => String(o.op)).join(" · ")}</span>
                  <span className="dim small">about {fmtTime(p.est_time_s)}</span>
                </div>
              ))}
            </div>
            {adv ? (
              <div className="feeds-edit" style={{ marginTop: 12 }}>
                <h3 style={{ margin: "6px 0" }}>Speeds and feeds <span className="adv-tag">ADVANCED</span></h3>
                <div className="tablewrap"><table className="table"><thead><tr><th>Bit</th>{FEED_COLS.map((c) => <th key={c.k}>{c.label} <span className="dim small">{c.unit}</span></th>)}<th>Chip load</th></tr></thead><tbody>
                  {mine.programs.map((p) => (
                    <tr key={p.file}><td>{p.tool}</td>
                      {FEED_COLS.map((c) => (
                        <td key={c.k}><input className="input mono" type="number" step={c.step} aria-label={`${p.tool} ${c.label}`}
                          value={feedEdits[p.tool_key]?.[c.k] ?? String(p.feeds[c.k])}
                          onChange={(e) => setFeedEdits({ ...feedEdits, [p.tool_key]: { ...feedEdits[p.tool_key], [c.k]: e.target.value } })} /></td>
                      ))}
                      <td className="mono">{p.feeds.chip_load_mm} mm/tooth</td></tr>
                  ))}
                </tbody></table></div>
                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                  <button className="btn primary" disabled={busy || !edited} onClick={() => void run()}>Redo with these numbers</button>
                  <button className="btn" disabled={!edited && !mine.programs.some((p) => p.feeds.source.includes("Advanced"))} onClick={() => { setFeedEdits({}); }}>Use recommended numbers</button>
                </div>
                {mine.programs.map((p) => <p key={p.file} className="small dim"><b>{p.tool}:</b> {p.feeds.formula}. {p.feeds.source} {p.feeds.note}</p>)}
              </div>
            ) : can("intermediate") ? (
            <details className="experts"><summary>For experts: speeds and feeds</summary>
              <div className="tablewrap"><table className="table"><thead><tr><th>Bit</th><th>Spindle</th><th>Feed</th><th>Plunge</th><th>Depth/pass</th><th>Stepover</th><th>Chip load</th></tr></thead><tbody>
                {mine.programs.map((p) => <tr key={p.file}><td>{p.tool}</td><td>{p.feeds.rpm} rpm</td><td>{p.feeds.feed} mm/min</td><td>{p.feeds.plunge} mm/min</td><td>{p.feeds.doc} mm</td><td>{p.feeds.stepover} mm</td><td>{p.feeds.chip_load_mm} mm/tooth</td></tr>)}
              </tbody></table></div>
              {mine.programs.map((p) => <p key={p.file} className="small dim"><b>{p.tool}:</b> {p.feeds.formula}. Source: {p.feeds.source} {p.feeds.note}</p>)}
            </details>) : null}
          </section>

          <section className="card" style={{ marginTop: 16 }} aria-label="Safety checks">
            <h2>Safety checks <span className="dim small">{mine.check_counts.n_pass} ok · {mine.check_counts.n_warn} heads-up · {mine.check_counts.n_fail} problems</span></h2>
            {mine.programs.map((p) => (
              <div key={p.file} style={{ marginBottom: 10 }}>
                {mine.programs.length > 1 && <div className="dim small" style={{ fontWeight: 700 }}>{p.tool}</div>}
                <ul className="checks">{p.checks.filter((c) => can("intermediate") || c.status !== "pass").map((c) => (
                  <li key={c.id} className={`check-row ${c.status}`}>
                    <span className="ci" aria-label={c.status}>{STATUS_ICON[c.status]}</span>
                    <span><b>{c.name}</b>{c.status !== "pass" && <span className="why"> — {c.plain}</span>}<span className="detail dim small"> {c.detail}</span></span>
                  </li>))}</ul>
              </div>
            ))}
          </section>

          <section className="card" style={{ marginTop: 16 }}>
            <h2>What the finished part will look like</h2>
            <img className="zmap" src={mine.preview_url} alt="Simulated result and toolpaths" />
            {tp && <><h2 style={{ marginTop: 14 }}>Simulate the cut</h2><p className="dim small">A virtual run of the whole job on your board, with the real bit and collet. Check it before the real cut.</p><CutSim data={tp} /></>}
          </section>
          <SendPanel jobId={mine.job_id} ok={mine.ok} file={mine.programs[0]?.file} />

          {adv && (
            <section className="card" style={{ marginTop: 16 }} aria-label="G-code">
              <h2>G-code <span className="adv-tag">ADVANCED</span></h2>
              <GcodeView programs={mine.programs} jobId={mine.job_id} />
            </section>
          )}

          <section className="sendbar">
            <button className="btn primary big" disabled={!mine.ok} aria-disabled={!mine.ok} onClick={() => go("machine")}>Send to machine</button>
            {!mine.ok && <div className="error" role="alert"><b>Can't send yet:</b><ul>{mine.blocking_reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
          </section>
        </>
      )}
    </div>
  );
}

import { useState } from "react";
import { api } from "../api/client";
import type { Placement } from "../api/types";
import { useApp } from "../state";

/** Top-view sketch of where the board was found: the machine bed, the board as measured (amber) and the job's stock (cyan). */
function PlacementView({ p, travel }: { p: Placement; travel: [number, number] }) {
  const W = 300, s = W / travel[0], H = travel[1] * s;
  const th = (p.angle_deg * Math.PI) / 180, c = Math.cos(th), si = Math.sin(th);
  const pt = (x: number, y: number) => `${(p.corner[0] + x * c - y * si) * s},${H - (p.corner[1] + x * si + y * c) * s}`;
  const box = (w: number, l: number) => [pt(0, 0), pt(w, 0), pt(w, l), pt(0, l)].join(" ");
  const meas: [number, number] = [p.size[0] ?? p.expected?.[0] ?? 100, p.size[1] ?? p.expected?.[1] ?? 80];
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Board found at X ${p.corner[0].toFixed(1)} Y ${p.corner[1].toFixed(1)} mm, turned ${p.angle_deg.toFixed(2)} degrees`} style={{ background: "#05080d", border: "1px solid var(--line-soft)", maxWidth: "100%" }}>
      <polygon points={box(meas[0], meas[1])} fill="rgba(255,181,71,0.12)" stroke="#ffb547" strokeWidth={1.5} />
      {p.expected && <polygon points={box(p.expected[0], p.expected[1])} fill="none" stroke="#3fe0ff" strokeWidth={1.2} strokeDasharray="5 4" />}
      <circle cx={p.corner[0] * s} cy={H - p.corner[1] * s} r={4} fill="#3fe0ff" />
    </svg>
  );
}

export function BoardScan({ disabledReason, jobId, travel }: { disabledReason: string | null; jobId: string | null; travel: [number, number] }) {
  const { machine: m, showError } = useApp();
  const [tip, setTip] = useState(2);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(Placement & { steps?: string[] }) | null>(null);
  const placement = (m.placement ?? null) as Placement | null;
  const shown = result ?? placement;
  const sim = m.mode === "simulator";

  const run = async <T,>(f: () => Promise<T>) => {
    setBusy(true);
    try { return await f(); } catch (e) { showError((e as Error).message); return undefined; } finally { setBusy(false); }
  };
  const scan = () => run(async () => setResult(await api.machine.scanBoard({ job_id: jobId, probe_diameter: tip })));
  const clear = () => run(async () => { await api.machine.clearPlacement(); setResult(null); });
  const crooked = () => run(async () => { await api.machine.simStock({ x: 90 + Math.random() * 40, y: 70 + Math.random() * 40, angle: Math.round((Math.random() * 12 - 6) * 10) / 10 }); setResult(null); });

  return (
    <section className="card" aria-labelledby="scan-h">
      <h2 id="scan-h">Find the board</h2>
      <p className="dim" style={{ marginBottom: 10 }}>
        The probe touches the board's edges to see exactly where it sits and how crooked it is. The cut is shifted and turned to match,
        so the part comes out right even if the board isn't square to the machine.
      </p>
      <ol className="dim small" style={{ margin: "0 0 12px 18px", padding: 0 }}>
        <li>Put the touch probe in the collet and plug in its clip.</li>
        <li>Jog the probe tip over the board, about 1–4 cm in from its front-left corner.</li>
        <li>Tap Scan. Keep hands clear: the probe moves on its own.</li>
      </ol>
      <div className="row">
        <label className="row" style={{ gap: 8 }}>Probe tip Ø
          <input className="input" type="number" min={0.5} max={12.7} step={0.5} value={tip} onChange={(e) => setTip(Number(e.target.value))} style={{ width: 100, flex: "none" }} /> mm
        </label>
        <button className="btn primary" disabled={!!disabledReason || busy} onClick={() => void scan()}>{busy ? "Scanning…" : "Scan the board"}</button>
        {placement && <button className="btn" disabled={busy} onClick={() => void clear()}>Forget placement</button>}
        {sim && <button className="btn" disabled={busy} onClick={() => void crooked()}>Simulator: lay a crooked board</button>}
      </div>
      {disabledReason && <p className="dim small" style={{ marginTop: 8 }}>{disabledReason}</p>}
      {shown && (
        <div className="row" style={{ marginTop: 14, alignItems: "flex-start" }}>
          <PlacementView p={shown} travel={travel} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className={`pill ${shown.ok ? "ok" : "bad"}`} style={{ marginBottom: 8 }}><span className="dot" />{shown.ok ? "Placement applied" : "Can't cut on this board"}</div>
            <dl className="scan-facts">
              <dt>Turned</dt><dd className="mono">{shown.angle_deg >= 0 ? "+" : ""}{shown.angle_deg.toFixed(2)}°</dd>
              <dt>Corner</dt><dd className="mono">X {shown.corner[0].toFixed(2)} · Y {shown.corner[1].toFixed(2)} mm</dd>
              {(shown.size[0] ?? null) !== null && <><dt>Board</dt><dd className="mono">{shown.size_min?.[0] ? "≥ " : ""}{shown.size[0]?.toFixed(1)} × {shown.size_min?.[1] ? "≥ " : ""}{shown.size[1]?.toFixed(1)} mm</dd></>}
              {shown.expected && <><dt>Job needs</dt><dd className="mono">{shown.expected[0].toFixed(1)} × {shown.expected[1].toFixed(1)} mm</dd></>}
            </dl>
            {shown.problem && <p className="error">{shown.problem}</p>}
            {shown.notes.map((n) => <p key={n} className="small" style={{ color: "var(--hot)" }}>{n}</p>)}
            {shown.ok && <p className="small dim">X0 Y0 is now the board's corner. Next: put the cutting bit in and set Z with the touch plate.</p>}
          </div>
        </div>
      )}
    </section>
  );
}

import { useEffect, useState } from "react";
import { api } from "../api/client";
import { bridgeStatus, hasWebSerial, wifiAllowed } from "@cnc-studio/engine";
import type { MachineStatus, Tool } from "../api/types";
import { BitIcon } from "../components/BitIcon";
import { BoardScan } from "../components/BoardScan";
import { Console } from "../components/Console";
import { useApp } from "../state";
import { fmtTime } from "../lib/units";

const STATE_TEXT: Record<string, [string, string]> = {
  Idle: ["READY", "Waiting for you."], Run: ["CUTTING", "The machine is running a job."], Hold: ["PAUSED", "Press Resume to continue or Stop to end the job."],
  Alarm: ["ALARM", "The machine stopped itself. Find out why, then tap Unlock."], Door: ["DOOR OPEN", "Close the door to continue."], Home: ["HOMING", "Finding its home position…"],
  Jog: ["MOVING", "Moving…"], Check: ["CHECKING", ""], Sleep: ["ASLEEP", ""], Disconnected: ["NOT CONNECTED", "Connect to your machine below."],
};
export function blockReason(m: MachineStatus): string | null {
  if (!m.connected || m.state === "Disconnected") return "Connect to a machine first.";
  if (m.door_open || m.state === "Door") return "The door is open. Close it before moving the machine.";
  if (m.state === "Alarm") return "The machine is in alarm. Check what happened, then tap Unlock.";
  if (m.state === "Hold") return "The machine is paused. Resume or stop the job first.";
  if (["Run", "Home", "Jog"].includes(m.state)) return "The machine is busy right now.";
  return null;
}
const pos = (v: number[] | undefined) => (v ?? [0, 0, 0]).map((x) => x.toFixed(2));

function Ring({ pct }: { pct: number }) {
  const r = 70, c = 2 * Math.PI * r;
  return (
    <svg width={190} height={190} viewBox="0 0 190 190" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}>
      <circle cx={95} cy={95} r={r} fill="none" stroke="var(--bg-3)" strokeWidth={18} />
      <circle cx={95} cy={95} r={r} fill="none" stroke="var(--accent)" strokeWidth={18} strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} transform="rotate(-90 95 95)" />
      <text x={95} y={104} textAnchor="middle" fontSize={38} fontWeight={800} fill="var(--text)">{Math.round(pct * 100)}%</text>
    </svg>
  );
}

export function Machine() {
  const { machine: m, sendMachine, cam, projectId, showError, go, can } = useApp();
  const [host, setHost] = useState(localStorage.getItem("fluidnc_host") ?? "");
  const [kind, setKind] = useState<"simulator" | "fluidnc" | "grbl">(() => (localStorage.getItem("machine_kind") as "simulator" | "fluidnc" | "grbl" | null) ?? "simulator");
  const usbOk = hasWebSerial();
  const direct = wifiAllowed();
  const [bridge, setBridge] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (kind !== "fluidnc" || direct) return;
    let live = true;
    const check = () => bridgeStatus().then((v) => live && setBridge(v));
    void check();
    const t = window.setInterval(check, 3000);
    return () => { live = false; clearInterval(t); };
  }, [kind, direct]);
  const wifiOk = direct || !!bridge;
  const pickKind = (k: "simulator" | "fluidnc" | "grbl") => { setKind(k); localStorage.setItem("machine_kind", k); };
  const connect = () => act(() => api.machine.connect(kind, kind === "fluidnc" ? host.trim() || undefined : undefined));
  const [step, setStep] = useState(0.1 * 10);
  const [plate, setPlate] = useState(19);
  const [tools, setTools] = useState<Tool[]>([]);
  const [zeroStep, setZeroStep] = useState(0);
  const [zeroXY, setZeroXY] = useState(false);
  const [zeroMsg, setZeroMsg] = useState<string | null>(null);
  const [tcStep, setTcStep] = useState(0);
  const [tcTool, setTcTool] = useState<string>("");
  const [tcMsg, setTcMsg] = useState<string | null>(null);
  const [file, setFile] = useState<string>("");
  const [airCut, setAirCut] = useState(true);
  const [confirmFirst, setConfirmFirst] = useState(false);
  const [busy, setBusy] = useState(false);
  const [travel, setTravel] = useState<[number, number]>([610, 460]);
  const plan = cam && (!projectId || cam.project_id === projectId) ? cam : null;
  const blocked = blockReason(m);
  const running = ["Run", "Hold"].includes(m.state) || (m.state === "Door" && !!m.job);

  useEffect(() => { api.machineProfile().then((p) => { setPlate(p.probe_plate_thickness_mm); if (p.travel_mm?.length >= 2) setTravel([p.travel_mm[0], p.travel_mm[1]]); }).catch(() => undefined); api.tools().then(setTools).catch(() => undefined); }, []);
  useEffect(() => { if (plan && !plan.programs.some((p) => p.file === file)) setFile(plan.programs[0]?.file ?? ""); }, [plan, file]);
  useEffect(() => { if (plan && !tcTool) setTcTool(plan.programs[plan.programs.length - 1]?.tool ?? ""); }, [plan, tcTool]);

  const act = async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    try { return await f(); } catch (e) { showError((e as Error).message); return undefined; } finally { setBusy(false); }
  };
  /** realtime commands go over the WebSocket for speed; fall back to REST */
  const realtime = (cmd: "hold" | "resume" | "stop") => { if (!sendMachine({ cmd })) void act(() => api.machine[cmd]()); };
  const jog = (dx: number, dy: number, dz: number) => void act(() => api.machine.jog(dx * step, dy * step, dz * step, dz ? 600 : 1500));
  const [label, hint] = STATE_TEXT[m.state] ?? [m.state, ""];
  const tone = m.state === "Idle" ? "ok" : m.state === "Alarm" || m.state === "Door" ? "bad" : m.state === "Hold" ? "warn" : "run";
  const startReason = !plan ? "Make toolpaths first." : !plan.ok ? "The safety checks did not all pass." : blocked ?? (m.mode === "simulator" && !m.homed ? "Home the machine first." : (!airCut && !confirmFirst ? "Tick 'I already did an air cut', or do an air cut first." : null));
  const tcPlan = plan?.programs ?? [];
  const toolForIllustration = tools.find((t) => t.name === tcTool) ?? tools.find((t) => tcTool.includes(String(t.diameter).slice(0, 4)));

  return (
    <div className="mach">
      <div className="mach-col">
        <section className={`card state ${tone}`} aria-live="polite">
          <div className="statebig">{label}</div><div className="dim">{m.message || hint}</div>
          <div className={`door ${m.connected ? (m.door_open ? "open" : "closed") : "unknown"}`} role="status">
            <span aria-hidden>{m.door_open ? "🚪" : "🔒"}</span> DOOR {!m.connected ? "UNKNOWN" : m.door_open ? "OPEN" : "CLOSED"}
          </div>
          {m.mode === "simulator" && <button className="btn" style={{ marginTop: 10 }} onClick={() => void act(() => api.machine.door(!m.door_open))}>Simulator: {m.door_open ? "close" : "open"} the door</button>}
        </section>

        <section className="card">
          <div className="posgrid">
            {["X", "Y", "Z"].map((a, i) => <div key={a} className="pos"><span className="dim small">{a} work</span><span className="mono big">{pos(m.wpos)[i]}</span><span className="dim small">machine {pos(m.mpos)[i]}</span></div>)}
          </div>
        </section>

        <section className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>Move</h2>
            <div className="chips" style={{ margin: 0 }} role="radiogroup" aria-label="Step size">{[0.1, 1, 10].map((s) => <button key={s} role="radio" aria-checked={step === s} className={`chip${step === s ? "" : " soft"}`} onClick={() => setStep(s)}>{s} mm</button>)}</div>
          </div>
          <div className="jogwrap">
            <div className="jogpad" aria-label="X and Y jog pad">
              <button className="btn jb up" disabled={!!blocked || busy} onClick={() => jog(0, 1, 0)} aria-label="Move back (Y plus)">▲<small>Y+</small></button>
              <button className="btn jb left" disabled={!!blocked || busy} onClick={() => jog(-1, 0, 0)} aria-label="Move left (X minus)">◀<small>X−</small></button>
              <div className="jb mid dim small">{step} mm<br />per tap</div>
              <button className="btn jb right" disabled={!!blocked || busy} onClick={() => jog(1, 0, 0)} aria-label="Move right (X plus)">▶<small>X+</small></button>
              <button className="btn jb down" disabled={!!blocked || busy} onClick={() => jog(0, -1, 0)} aria-label="Move front (Y minus)">▼<small>Y−</small></button>
            </div>
            <div className="zpad" aria-label="Z jog">
              <button className="btn jb" disabled={!!blocked || busy} onClick={() => jog(0, 0, 1)} aria-label="Raise the bit (Z plus)">▲<small>Z up</small></button>
              <button className="btn jb" disabled={!!blocked || busy} onClick={() => jog(0, 0, -1)} aria-label="Lower the bit (Z minus)">▼<small>Z down</small></button>
            </div>
          </div>
          {blocked && <p className="error small" role="status">{blocked}</p>}
          <p className="dim small" style={{ margin: 0 }}>Each tap moves one step. There is no hold-to-run, so the machine can never keep moving by accident.</p>
        </section>
      </div>

      <div className="mach-col">
        <section className="card">
          <h2>Connection</h2>
          {m.connected ? <p><b>{{ simulator: "Simulator", fluidnc: "FluidNC machine", grbl: "GRBL machine (USB)" }[m.mode] ?? m.mode}</b> connected. <button className="chip soft" onClick={() => void connect()}>Reconnect</button></p> : <p className="dim">Not connected.</p>}
          <div className="seg" role="radiogroup" aria-label="Machine type">
            <button role="radio" aria-checked={kind === "simulator"} className={kind === "simulator" ? "on" : ""} onClick={() => pickKind("simulator")}>Simulator</button>
            <button role="radio" aria-checked={kind === "fluidnc"} className={kind === "fluidnc" ? "on" : ""} onClick={() => pickKind("fluidnc")}>FluidNC (Wi-Fi)</button>
            <button role="radio" aria-checked={kind === "grbl"} className={kind === "grbl" ? "on" : ""} onClick={() => pickKind("grbl")}>USB (GRBL / FluidNC)</button>
          </div>
          {kind === "fluidnc" && !direct && (bridge
            ? <p className="small" style={{ color: "var(--ok, #4caf50)" }}>● Wi-Fi bridge running (v{bridge}). Type your machine's address and tap Connect.</p>
            : <p className="dim small">{bridge === undefined ? "Looking for the Wi-Fi bridge…" : <>To reach your machine over Wi-Fi, start the <b>CNC Studio Wi-Fi bridge</b> on this computer: open the “CNC Studio Wi-Fi Bridge” folder and double-click <b>Start Wi-Fi Bridge</b>, then leave its window open. Use Chrome or Edge, and allow access to your local network if the browser asks.</>}</p>)}
          {kind === "fluidnc" && <input className="input" style={{ width: "100%", marginTop: 10 }} value={host} placeholder="Address, e.g. fluidnc.local or 192.168.1.50" aria-label="Machine address" onChange={(e) => { setHost(e.target.value); localStorage.setItem("fluidnc_host", e.target.value); }} />}
          {kind === "grbl" && (usbOk
            ? <p className="dim small">Tap Connect, then pick your machine in the list the browser shows. Works with GRBL, grblHAL and FluidNC boards. Close other senders (UGS, Candle, gSender) first — only one program can use the port. Jobs are streamed over USB, so keep this computer awake and this tab open while cutting.</p>
            : <p className="dim small">This browser can't talk to USB devices. Use Chrome or Edge on a computer.</p>)}
          <button className="btn primary" style={{ marginTop: 10 }} disabled={busy || (kind === "fluidnc" && (!wifiOk || !host.trim())) || (kind === "grbl" && !usbOk)} onClick={() => void connect()}>Connect</button>
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn" disabled={!!blocked || busy} onClick={() => void act(() => api.machine.home())}>🏠 Home</button>
            <button className="btn" disabled={m.state !== "Alarm" || m.door_open || busy} onClick={() => void act(() => api.machine.unlock())}>🔓 Unlock</button>
          </div>
        </section>

        {can("intermediate") && <BoardScan disabledReason={blocked} jobId={plan?.job_id ?? null} travel={travel} />}
        {can("advanced") && <Console />}
        <section className="card">
          <h2>Set zero with the touch plate</h2>
          {zeroStep === 0 && <><p className="dim">One tap finds the top of your board. The bit touches the plate, so the machine knows exactly where the wood is.</p><button className="btn primary" disabled={!!blocked} onClick={() => { setZeroStep(1); setZeroMsg(null); }}>Start</button>{zeroMsg && <p style={{ color: "var(--ok)" }}>{zeroMsg}</p>}</>}
          {zeroStep === 1 && <><p className="step"><b>1.</b> Put the touch plate flat on the board, right under the bit.</p><button className="btn primary" onClick={() => setZeroStep(2)}>Done</button></>}
          {zeroStep === 2 && <><p className="step"><b>2.</b> Clip the magnet lead onto the bit (or its collet nut).</p><button className="btn primary" onClick={() => setZeroStep(3)}>Done</button></>}
          {zeroStep === 3 && <>
            <p className="step"><b>3.</b> Tap <b>Probe</b>. The bit moves down slowly until it touches. Keep your hands clear.</p>
            <label className="row"><span className="small dim">Plate thickness (mm)</span><input className="input" style={{ maxWidth: 120 }} type="number" step="0.1" min="1" max="50" value={plate} onChange={(e) => setPlate(+e.target.value)} /></label>
            <label className="row" style={{ minHeight: 56 }}><input type="checkbox" className="check" checked={zeroXY} onChange={(e) => setZeroXY(e.target.checked)} /> Also set X and Y from the corner block</label>
            <button className="btn primary big" disabled={!!blocked || busy} onClick={() => void act(async () => { const r = await api.machine.zero({ plate_thickness: plate, xy: zeroXY }); setZeroMsg(`Zero set. The bit touched at Z ${r.contact_z.toFixed(2)}.`); setZeroStep(4); })}>{busy ? "Probing…" : "Probe"}</button>
            {blocked && <p className="error small">{blocked}</p>}</>}
          {zeroStep === 4 && <><p style={{ color: "var(--ok)", fontWeight: 700 }}>{zeroMsg}</p><p className="step"><b>4.</b> Remove the plate and unclip the magnet lead.</p><button className="btn primary" onClick={() => setZeroStep(0)}>All done</button></>}
        </section>

        {tcPlan.length > 1 && (
          <section className="card">
            <h2>Change the bit</h2>
            {tcStep === 0 && <><p className="dim">Between steps the spindle must stop and you swap the bit by hand.</p>
              <div className="chips" role="radiogroup" aria-label="Next bit">{tcPlan.map((p, i) => <button key={p.file} role="radio" aria-checked={tcTool === p.tool} className={`chip${tcTool === p.tool ? "" : " soft"}`} onClick={() => setTcTool(p.tool)}>Step {i + 1}: {p.tool}</button>)}</div>
              <button className="btn primary" disabled={!!blocked || busy || !tcTool} onClick={() => void act(async () => { const r = await api.machine.toolChange(tcTool); setTcMsg(r.instruction); setTcStep(1); })}>Stop spindle and raise the bit</button></>}
            {tcStep === 1 && <><div className="row" style={{ alignItems: "center" }}>{toolForIllustration && <BitIcon kind={toolForIllustration.kind} diameter={toolForIllustration.diameter} />}<div><p style={{ fontSize: 22, fontWeight: 800 }}>Insert the {tcTool}</p><p className="dim">{tcMsg}</p></div></div><button className="btn primary" onClick={() => setTcStep(2)}>I've changed it</button></>}
            {tcStep === 2 && <><p className="step">Put the touch plate under the bit again, clip the magnet, then tap <b>Re-probe Z</b>.</p><button className="btn primary big" disabled={!!blocked || busy} onClick={() => void act(async () => { await api.machine.toolChanged(plate); setTcStep(0); setTcMsg(null); setZeroMsg("Z re-zeroed for the new bit."); })}>{busy ? "Probing…" : "Re-probe Z"}</button>{blocked && <p className="error small">{blocked}</p>}<p className="dim small">Then remove the plate.</p></>}
          </section>
        )}

        <section className="card accent">
          <h2>Run the job</h2>
          {!plan && <><p className="dim">No toolpaths yet.</p><button className="btn primary" onClick={() => go("make")}>Make toolpaths</button></>}
          {plan && !running && <>
            <div className="chips" role="radiogroup" aria-label="Which step to run">{plan.programs.map((p, i) => <button key={p.file} role="radio" aria-checked={file === p.file} className={`chip${file === p.file ? "" : " soft"}`} onClick={() => setFile(p.file)}>Step {i + 1}: {p.tool}</button>)}</div>
            <label className="row" style={{ minHeight: 56 }}><input type="checkbox" className="check" checked={airCut} onChange={(e) => setAirCut(e.target.checked)} /> <span><b>Air cut first</b> <span className="dim small">— the bit stays 25 mm above the wood so you can watch the moves</span></span></label>
            {!airCut && <label className="row" style={{ minHeight: 56 }}><input type="checkbox" className="check" checked={confirmFirst} onChange={(e) => setConfirmFirst(e.target.checked)} /> I already did an air cut of this job</label>}
            <button className="btn primary big" style={{ width: "100%" }} disabled={!!startReason || busy} onClick={() => void act(async () => { await api.machine.startJob({ job_id: plan.job_id, file, air_cut: airCut, confirm_first_run: confirmFirst }); })}>{airCut ? "Start air cut" : "Start cutting"}</button>
            {startReason && <p className="error small" role="status">{startReason}</p>}
          </>}
          {running && <div className="runbox">
            <Ring pct={m.job?.progress ?? 0} />
            <div className="runinfo"><div className="mono" style={{ fontSize: 28 }}>{m.job?.remaining_s !== undefined ? fmtTime(m.job.remaining_s) : "…"} left</div><div className="dim small">{m.job?.file}</div>
              <div className="dim small">Spindle {Math.round(m.spindle)} rpm</div></div>
            <div className="runbtns">
              {m.state === "Run" && <button className="btn big pause" onClick={() => realtime("hold")}>❚❚ PAUSE</button>}
              {(m.state === "Hold" || (m.state === "Door" && !m.door_open)) && <button className="btn primary big" disabled={m.door_open} onClick={() => realtime("resume")}>▶ RESUME</button>}
              {m.door_open && <div className="error small">Door open — the machine stopped. Close it, then Resume.</div>}
              <button className="btn danger big" onClick={() => realtime("stop")}>■ STOP</button>
            </div>
          </div>}
        </section>
      </div>
    </div>
  );
}

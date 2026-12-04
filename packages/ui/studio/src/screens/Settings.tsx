import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { MachineProfile } from "../api/types";
import { accountInfo, signOut } from "../auth/Auth";
import { AiSettings } from "../components/AiSettings";
import { LevelSwitch } from "../components/LevelSwitch";
import { useApp } from "../state";

const IN = 25.4;
/** Common work areas (X x Y, mm). Pick the closest, then type your machine's exact numbers. */
const BEDS: { label: string; x: number; y: number }[] = [
  { label: "300 x 300 mm (12 x 12 in)", x: 300, y: 300 },
  { label: "400 x 400 mm (16 x 16 in)", x: 400, y: 400 },
  { label: "610 x 460 mm (24 x 18 in)", x: 610, y: 460 },
  { label: "610 x 610 mm (2 x 2 ft)", x: 610, y: 610 },
  { label: "830 x 830 mm (33 x 33 in)", x: 830, y: 830 },
  { label: "1220 x 610 mm (4 x 2 ft)", x: 1220, y: 610 },
  { label: "1220 x 1220 mm (4 x 4 ft)", x: 1220, y: 1220 },
  { label: "1220 x 2440 mm (4 x 8 ft)", x: 1220, y: 2440 },
];

function Num({ label, value, onChange, unit, step = 1, help }: { label: string; value: number; onChange: (v: number) => void; unit: string; step?: number; help?: string }) {
  return (
    <label style={{ display: "grid", gap: 4 }}>
      <span className="small">{label} <span className="dim">({unit})</span></span>
      <input className="input" type="number" step={step} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(Number(e.target.value))} />
      {help && <span className="dim small">{help}</span>}
    </label>
  );
}

function MachineSettings() {
  const { refreshProfile, showError, can } = useApp();
  const [m, setM] = useState<MachineProfile | null>(null);
  const [saved, setSaved] = useState<MachineProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { api.machineProfile().then((p) => { setM(p); setSaved(p); }).catch((e) => showError((e as Error).message)); }, [showError]);
  if (!m) return <section className="card"><h2>Machine</h2><p className="dim">Loading…</p></section>;
  const set = (patch: Partial<MachineProfile>) => { setM({ ...m, ...patch }); setNote(null); };
  const travel = (i: number, v: number) => { const t = [...m.travel_mm]; t[i] = v; set({ travel_mm: t }); };
  const dirty = JSON.stringify(m) !== JSON.stringify(saved);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.saveMachineProfile(m);
      setM(r); setSaved(r); refreshProfile();
      const px = r.travel_mm[0]! - 2 * r.stock_margin_mm, py = r.travel_mm[1]! - 2 * r.stock_margin_mm;
      setNote(`Saved. Parts can now be up to ${px.toFixed(0)} x ${py.toFixed(0)} mm (${(px / IN).toFixed(1)} x ${(py / IN).toFixed(1)} in).`);
    } catch (e) { showError((e as Error).message); } finally { setBusy(false); }
  };
  const preset = BEDS.find((b) => b.x === m.travel_mm[0] && b.y === m.travel_mm[1]);
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Machine</h2>
      <p className="dim small">Set these to match your CNC. The bed size decides how big a part can be, what the 3D view and drawing board show, and how far the machine may move.</p>
      <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <label style={{ display: "grid", gap: 4, gridColumn: "1 / -1" }}>
          <span className="small">Machine name</span>
          <input className="input" value={m.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label style={{ display: "grid", gap: 4, gridColumn: "1 / -1" }}>
          <span className="small">Bed size (work area)</span>
          <select className="input" value={preset ? `${preset.x}x${preset.y}` : "custom"} onChange={(e) => { const b = BEDS.find((x) => `${x.x}x${x.y}` === e.target.value); if (b) set({ travel_mm: [b.x, b.y, m.travel_mm[2]!] }); }}>
            {BEDS.map((b) => <option key={b.label} value={`${b.x}x${b.y}`}>{b.label}</option>)}
            <option value="custom">Custom size (type it below)</option>
          </select>
        </label>
        <Num label="Work area X (left–right)" unit="mm" value={m.travel_mm[0]!} onChange={(v) => travel(0, v)} help={`${(m.travel_mm[0]! / IN).toFixed(1)} in`} />
        <Num label="Work area Y (front–back)" unit="mm" value={m.travel_mm[1]!} onChange={(v) => travel(1, v)} help={`${(m.travel_mm[1]! / IN).toFixed(1)} in`} />
        <Num label="Z travel (up–down)" unit="mm" value={m.travel_mm[2]!} onChange={(v) => travel(2, v)} />
        <Num label="Board margin" unit="mm" value={m.stock_margin_mm} onChange={(v) => set({ stock_margin_mm: v })} help="Extra wood kept around each part for clamps and the cutting path." />
        <Num label="Touch plate thickness" unit="mm" step={0.1} value={m.probe_plate_thickness_mm} onChange={(v) => set({ probe_plate_thickness_mm: v })} />
        {can("intermediate") && <>
          <Num label="Top cutting speed" unit="mm/min" value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} />
          <Num label="Rapid (travel) speed" unit="mm/min" value={m.rapid_mm_min} onChange={(v) => set({ rapid_mm_min: v })} />
          <Num label="Plunge speed" unit="mm/min" value={m.max_plunge_mm_min} onChange={(v) => set({ max_plunge_mm_min: v })} />
          <Num label="Spindle lowest" unit="RPM" step={100} value={m.spindle_rpm[0]!} onChange={(v) => set({ spindle_rpm: [v, m.spindle_rpm[1]!] })} />
          <Num label="Spindle highest" unit="RPM" step={100} value={m.spindle_rpm[1]!} onChange={(v) => set({ spindle_rpm: [m.spindle_rpm[0]!, v] })} />
          <Num label="Largest collet" unit="mm" step={0.05} value={m.max_shank_mm} onChange={(v) => set({ max_shank_mm: v })} />
        </>}
      </div>
      <div className="row" style={{ gap: 8, marginTop: 14 }}>
        <button className="btn primary" disabled={busy || !dirty} onClick={() => void save()}>{busy ? "Saving…" : "Save machine"}</button>
        {dirty && <button className="btn" disabled={busy} onClick={() => { setM(saved); setNote(null); }}>Undo changes</button>}
      </div>
      {note && <p className="small" style={{ color: "var(--ok, #4caf50)" }}>{note}</p>}
    </section>
  );
}

function DataSettings() {
  const { showError, go, setProjectId } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const download = async () => {
    setBusy("export");
    try {
      const data = await api.exportData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `cnc-studio-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setMsg("Backup downloaded. Keep it somewhere safe.");
    } catch (e) { showError((e as Error).message); } finally { setBusy(null); }
  };
  const restore = async (f: File) => {
    setBusy("import");
    try {
      let data: unknown;
      try { data = JSON.parse(await f.text()); } catch { throw new Error("That file isn't a CNC Studio backup."); }
      const r = await api.importData(data);
      setMsg(`Restored ${r.projects} project${r.projects === 1 ? "" : "s"} and ${r.jobs} job${r.jobs === 1 ? "" : "s"}.`);
    } catch (e) { showError((e as Error).message); } finally { setBusy(null); if (file.current) file.current.value = ""; }
  };
  const wipe = async () => {
    setBusy("delete");
    try {
      const r = await api.deleteAllData();
      setProjectId(null); setConfirm("");
      setMsg(`Deleted ${r.projects} project${r.projects === 1 ? "" : "s"}, ${r.jobs} job${r.jobs === 1 ? "" : "s"}, your bit rack changes, machine settings and AI key.`);
      setTimeout(() => go("home"), 1500);
    } catch (e) { showError((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Your data</h2>
      <p className="dim small">Your projects, toolpaths, bit rack and machine settings are saved in your account and only you can see them.</p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn" disabled={!!busy} onClick={() => void download()}>{busy === "export" ? "Preparing…" : "Download a backup"}</button>
        <button className="btn" disabled={!!busy} onClick={() => file.current?.click()}>{busy === "import" ? "Restoring…" : "Restore a backup"}</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); }} />
      </div>
      {msg && <p className="small" style={{ color: "var(--ok, #4caf50)" }}>{msg}</p>}
      <h3 style={{ marginBottom: 6 }}>Delete everything</h3>
      <p className="dim small">Removes all your projects and toolpaths, your bit rack and machine settings, and your AI key. This can't be undone — download a backup first if you might want them back. Type <b>DELETE</b> to confirm.</p>
      <div className="row" style={{ gap: 8 }}>
        <input className="input" style={{ maxWidth: 200 }} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="DELETE" aria-label="Type DELETE to confirm" />
        <button className="btn danger" disabled={confirm !== "DELETE" || !!busy} onClick={() => void wipe()}>{busy === "delete" ? "Deleting…" : "Delete all my data"}</button>
      </div>
    </section>
  );
}

export function Settings() {
  const me = accountInfo();
  return (
    <div className="settings" style={{ display: "grid", gap: 12, maxWidth: 880, margin: "0 auto" }}>
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Account</h2>
        <div style={{ display: "grid", gap: 4 }}>
          {me.name && <div><span className="dim small">Name</span><div>{me.name}</div></div>}
          <div><span className="dim small">Signed in as</span><div>{me.email ?? me.id ?? "—"}</div></div>
        </div>
        <p className="dim small">Changing your password isn't available in the app yet.</p>
        <button className="btn" onClick={signOut}>Sign out</button>
      </section>
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Experience</h2>
        <p className="dim small">Beginner hides the advanced controls; Advanced shows every setting, the tool library and the G-code.</p>
        <LevelSwitch />
      </section>
      <MachineSettings />
      <AiSettings />
      <DataSettings />
      <p className="dim small" style={{ textAlign: "center" }}>CNC Studio — toolpaths are planned in your browser and checked in a simulator before anything is sent to the machine.</p>
    </div>
  );
}

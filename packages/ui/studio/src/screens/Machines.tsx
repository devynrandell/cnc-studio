import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { MachineKind, MachineProfile } from "../api/types";
import { useApp } from "../state";

const IN = 25.4;
type Kinds = { kind: MachineKind; label: string; blurb: string }[];

/** Common work areas (X x Y, mm) per kind of machine. Pick the closest, then type your machine's exact numbers. */
const BEDS: Record<MachineKind, { label: string; x: number; y: number }[]> = {
  router: [
    { label: "300 x 300 mm (12 x 12 in)", x: 300, y: 300 }, { label: "400 x 400 mm (16 x 16 in)", x: 400, y: 400 },
    { label: "610 x 460 mm (24 x 18 in)", x: 610, y: 460 }, { label: "610 x 610 mm (2 x 2 ft)", x: 610, y: 610 },
    { label: "830 x 830 mm (33 x 33 in)", x: 830, y: 830 }, { label: "1220 x 610 mm (4 x 2 ft)", x: 1220, y: 610 },
    { label: "1220 x 1220 mm (4 x 4 ft)", x: 1220, y: 1220 }, { label: "1220 x 2440 mm (4 x 8 ft)", x: 1220, y: 2440 },
  ],
  mill: [{ label: "200 x 120 mm", x: 200, y: 120 }, { label: "300 x 200 mm", x: 300, y: 200 }, { label: "500 x 300 mm", x: 500, y: 300 }],
  laser: [
    { label: "300 x 200 mm", x: 300, y: 200 }, { label: "400 x 400 mm", x: 400, y: 400 }, { label: "600 x 400 mm", x: 600, y: 400 },
    { label: "800 x 800 mm", x: 800, y: 800 }, { label: "1300 x 900 mm", x: 1300, y: 900 },
  ],
  plasma: [{ label: "610 x 610 mm (2 x 2 ft)", x: 610, y: 610 }, { label: "1220 x 1220 mm (4 x 4 ft)", x: 1220, y: 1220 }, { label: "1220 x 2440 mm (4 x 8 ft)", x: 1220, y: 2440 }, { label: "1520 x 3050 mm (5 x 10 ft)", x: 1520, y: 3050 }],
  printer: [{ label: "180 x 180 mm (Prusa Mini, A1 mini)", x: 180, y: 180 }, { label: "220 x 220 mm (Ender 3 / V3)", x: 220, y: 220 }, { label: "250 x 210 mm (Prusa MK4)", x: 250, y: 210 }, { label: "256 x 256 mm (Bambu X1/P1/A1)", x: 256, y: 256 }, { label: "300 x 300 mm", x: 300, y: 300 }, { label: "350 x 350 mm", x: 350, y: 350 }],
};
const KIND_ICON: Record<MachineKind, string> = { router: "◧", mill: "⚙", laser: "✶", plasma: "⚡", printer: "▤" };

function Num({ label, value, onChange, unit, step = 1, help }: { label: string; value: number; onChange: (v: number) => void; unit?: string; step?: number; help?: ReactNode }) {
  return (
    <label style={{ display: "grid", gap: 4 }}>
      <span className="small">{label}{unit && <span className="dim"> ({unit})</span>}</span>
      <input className="input" type="number" step={step} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(Number(e.target.value))} />
      {help && <span className="dim small">{help}</span>}
    </label>
  );
}
function Check({ label, value, onChange, help }: { label: string; value: boolean; onChange: (v: boolean) => void; help?: string }) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "center", minHeight: 44 }}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} style={{ width: 22, height: 22 }} />
      <span className="small">{label}{help && <span className="dim"> — {help}</span>}</span>
    </label>
  );
}

/** Edit one machine; the fields follow its type. */
function MachineForm({ machine, kinds, onSaved, onCancel }: { machine: MachineProfile; kinds: Kinds; onSaved: (m: MachineProfile) => void; onCancel: () => void }) {
  const { showError, can } = useApp();
  const [m, setM] = useState<MachineProfile>(machine);
  const [busy, setBusy] = useState(false);
  const kind = m.kind ?? "router";
  const set = (patch: Partial<MachineProfile>) => setM({ ...m, ...patch });
  const travel = (i: number, v: number) => { const t = [...m.travel_mm]; t[i] = v; set({ travel_mm: t }); };
  const cutter = kind === "router" || kind === "mill";
  const save = async () => {
    setBusy(true);
    try { onSaved(await api.saveMachineProfile(m, m.id)); } catch (e) { showError((e as Error).message); } finally { setBusy(false); }
  };
  const preset = BEDS[kind].find((b) => b.x === m.travel_mm[0] && b.y === m.travel_mm[1]);
  const px = m.travel_mm[0]! - 2 * m.stock_margin_mm, py = m.travel_mm[1]! - 2 * m.stock_margin_mm;
  return (
    <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
      <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <label style={{ display: "grid", gap: 4, gridColumn: "1 / -1" }}>
          <span className="small">Name</span>
          <input className="input" value={m.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label style={{ display: "grid", gap: 4, gridColumn: "1 / -1" }}>
          <span className="small">{kind === "printer" ? "Build plate size" : "Bed size (work area)"} <span className="dim">— {kinds.find((k) => k.kind === kind)?.label}</span></span>
          <select className="input" value={preset ? `${preset.x}x${preset.y}` : "custom"} onChange={(e) => { const b = BEDS[kind].find((x) => `${x.x}x${x.y}` === e.target.value); if (b) set({ travel_mm: [b.x, b.y, m.travel_mm[2]!] }); }}>
            {BEDS[kind].map((b) => <option key={b.label} value={`${b.x}x${b.y}`}>{b.label}</option>)}
            <option value="custom">Custom size (type it below)</option>
          </select>
        </label>
        <Num label="X (left–right)" unit="mm" value={m.travel_mm[0]!} onChange={(v) => travel(0, v)} help={`${(m.travel_mm[0]! / IN).toFixed(1)} in`} />
        <Num label="Y (front–back)" unit="mm" value={m.travel_mm[1]!} onChange={(v) => travel(1, v)} help={`${(m.travel_mm[1]! / IN).toFixed(1)} in`} />
        <Num label={kind === "printer" ? "Max print height" : kind === "laser" ? "Z travel (0 if none)" : "Z travel (up–down)"} unit="mm" value={m.travel_mm[2]!} onChange={(v) => travel(2, v)} />
        {kind !== "printer" && <Num label={cutter ? "Board margin" : "Edge margin"} unit="mm" value={m.stock_margin_mm} onChange={(v) => set({ stock_margin_mm: v })} help={cutter ? "Extra wood kept around each part for clamps and the cutting path." : "Space kept clear at the edges of the bed."} />}

        {cutter && <>
          <Num label="Touch plate thickness" unit="mm" step={0.1} value={m.probe_plate_thickness_mm} onChange={(v) => set({ probe_plate_thickness_mm: v })} />
          {can("intermediate") && <>
            <Num label="Top cutting speed" unit="mm/min" value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} />
            <Num label="Rapid (travel) speed" unit="mm/min" value={m.rapid_mm_min} onChange={(v) => set({ rapid_mm_min: v })} />
            <Num label="Plunge speed" unit="mm/min" value={m.max_plunge_mm_min} onChange={(v) => set({ max_plunge_mm_min: v })} />
            <Num label="Spindle lowest" unit="RPM" step={100} value={m.spindle_rpm[0]!} onChange={(v) => set({ spindle_rpm: [v, m.spindle_rpm[1]!] })} />
            <Num label="Spindle highest" unit="RPM" step={100} value={m.spindle_rpm[1]!} onChange={(v) => set({ spindle_rpm: [m.spindle_rpm[0]!, v] })} />
            <Num label="Largest collet" unit="mm" step={0.05} value={m.max_shank_mm} onChange={(v) => set({ max_shank_mm: v })} />
          </>}
        </>}

        {kind === "laser" && m.laser && <>
          <label className="field"><span>Laser type</span>
            <select className="input" value={m.laser.source ?? "diode"} onChange={(e) => set({ laser: { ...m.laser!, source: e.target.value as "diode" | "co2" | "fiber" } })}>
              <option value="diode">Diode (blue light)</option><option value="co2">CO2 (glass tube)</option><option value="fiber">Fiber</option>
            </select></label>
          <Num label="Laser power" unit="W" step={0.5} value={m.laser.power_w} onChange={(v) => set({ laser: { ...m.laser!, power_w: v } })} help="The optical output on the module's label (not the electrical input)." />
          <Num label="Full-power S value" value={m.laser.s_max} onChange={(v) => set({ laser: { ...m.laser!, s_max: v } })} help="GRBL setting $30 — usually 1000 or 255." />
          <Num label="Line width (kerf)" unit="mm" step={0.01} value={m.laser.kerf_mm} onChange={(v) => set({ laser: { ...m.laser!, kerf_mm: v } })} />
          <Num label="Top speed" unit="mm/min" step={100} value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} />
          <Check label="Dynamic power (M4)" value={m.laser.dynamic_power} onChange={(v) => set({ laser: { ...m.laser!, dynamic_power: v } })} help="evens out burns in corners (recommended)" />
          <Check label="Air assist" value={m.laser.air_assist} onChange={(v) => set({ laser: { ...m.laser!, air_assist: v } })} help="turned on with M8 during jobs" />
        </>}

        {kind === "plasma" && m.plasma && <>
          <Num label="Cutting current" unit="A" value={m.plasma.amps} onChange={(v) => set({ plasma: { ...m.plasma!, amps: v } })} />
          <Num label="Kerf width" unit="mm" step={0.1} value={m.plasma.kerf_mm} onChange={(v) => set({ plasma: { ...m.plasma!, kerf_mm: v } })} />
          <Num label="Pierce delay" unit="s" step={0.1} value={m.plasma.pierce_delay_s} onChange={(v) => set({ plasma: { ...m.plasma!, pierce_delay_s: v } })} />
          <Num label="Pierce height" unit="mm" step={0.1} value={m.plasma.pierce_height_mm} onChange={(v) => set({ plasma: { ...m.plasma!, pierce_height_mm: v } })} />
          <Num label="Cut height" unit="mm" step={0.1} value={m.plasma.cut_height_mm} onChange={(v) => set({ plasma: { ...m.plasma!, cut_height_mm: v } })} />
          <Num label="Top cutting speed" unit="mm/min" step={100} value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} />
          <Check label="Torch height control (THC)" value={m.plasma.thc} onChange={(v) => set({ plasma: { ...m.plasma!, thc: v } })} />
        </>}

        {kind === "printer" && m.printer && <>
          <Num label="Nozzle" unit="mm" step={0.05} value={m.printer.nozzle_mm} onChange={(v) => set({ printer: { ...m.printer!, nozzle_mm: v } })} />
          <label style={{ display: "grid", gap: 4 }}>
            <span className="small">Filament</span>
            <select className="input" value={m.printer.filament_mm} onChange={(e) => set({ printer: { ...m.printer!, filament_mm: Number(e.target.value) } })}>
              <option value={1.75}>1.75 mm</option><option value={2.85}>2.85 mm</option><option value={3}>3 mm</option>
            </select>
          </label>
          <Num label="Hotend max" unit="°C" value={m.printer.hotend_max_c} onChange={(v) => set({ printer: { ...m.printer!, hotend_max_c: v } })} />
          <Num label="Bed max" unit="°C" value={m.printer.bed_max_c} onChange={(v) => set({ printer: { ...m.printer!, bed_max_c: v } })} />
          <label style={{ display: "grid", gap: 4 }}>
            <span className="small">Firmware</span>
            <select className="input" value={m.printer.firmware} onChange={(e) => set({ printer: { ...m.printer!, firmware: e.target.value as "marlin" | "klipper" } })}>
              <option value="marlin">Marlin</option><option value="klipper">Klipper</option>
            </select>
          </label>
          <Num label="Top print speed" unit="mm/min" step={100} value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} help={`${Math.round(m.max_feed_mm_min / 60)} mm/s`} />
          <Check label="Heated bed" value={m.printer.heated_bed} onChange={(v) => set({ printer: { ...m.printer!, heated_bed: v } })} />
          <Check label="Direct-drive extruder" value={m.printer.direct_drive ?? true} onChange={(v) => set({ printer: { ...m.printer!, direct_drive: v } })} help="motor on the print head (off = Bowden tube)" />
          <Check label="Origin in the centre of the bed" value={m.printer.origin_center} onChange={(v) => set({ printer: { ...m.printer!, origin_center: v } })} help="delta printers" />
        </>}
      </div>
      {cutter && px > 0 && py > 0 && <p className="dim small">Largest part on this machine: {px.toFixed(0)} x {py.toFixed(0)} mm ({(px / IN).toFixed(1)} x {(py / IN).toFixed(1)} in).</p>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        <button className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

const SUPPORT: Record<MachineKind, string> = {
  router: "Full support: designs, toolpaths, simulator checks and machine control.",
  mill: "Full support: designs, toolpaths, simulator checks and machine control.",
  laser: "Laser engraving, cutting, photo engraving and material tests are ready on the Make tab.",
  plasma: "Machine control works now; plasma cutting files are coming soon.",
  printer: "3D printing is ready on the Make tab: slice designs or STL/OBJ files, download the G-code or send it to Klipper over Wi-Fi.",
};

export function Machines() {
  const { showError, refreshProfile, refreshHealth, machine: live } = useApp();
  const [data, setData] = useState<{ machines: MachineProfile[]; active_id: string; kinds: Kinds } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.machines().then(setData).catch((e) => showError((e as Error).message)), [showError]);
  useEffect(() => { void load(); }, [load]);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try { await f(); await load(); refreshProfile(); refreshHealth(); } catch (e) { showError((e as Error).message); } finally { setBusy(false); }
  };
  if (!data) return <p className="dim">Loading your machines…</p>;
  const label = (k?: MachineKind) => data.kinds.find((x) => x.kind === (k ?? "router"))?.label ?? "Machine";
  return (
    <div className="machines" style={{ display: "grid", gap: 12, maxWidth: 960, margin: "0 auto" }}>
      <p className="dim" style={{ margin: 0 }}>Pick the machine you're making for. Designs, size limits, toolpaths and the Control tab all follow the selected machine.</p>
      {data.machines.map((m) => {
        const active = m.id === data.active_id;
        return (
          <section key={m.id} className="card" style={{ borderColor: active ? "var(--accent)" : undefined }}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
              <div>
                <h2 style={{ margin: 0 }}><span aria-hidden="true" style={{ marginRight: 8 }}>{KIND_ICON[m.kind ?? "router"]}</span>{m.name}</h2>
                <div className="dim small">{label(m.kind)} · {m.travel_mm[0]} x {m.travel_mm[1]} mm{m.kind === "laser" && m.laser ? ` · ${m.laser.power_w} W` : ""}{m.kind === "plasma" && m.plasma ? ` · ${m.plasma.amps} A` : ""}{m.kind === "printer" && m.printer ? ` · ${m.printer.nozzle_mm} mm nozzle` : ""}</div>
                <div className="dim small" style={{ marginTop: 4 }}>{SUPPORT[m.kind ?? "router"]}</div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                {active ? <span className="pill ok"><span className="dot" />Selected</span>
                  : <button className="btn primary" disabled={busy || live.connected} title={live.connected ? "Disconnect first" : undefined} onClick={() => void act(() => api.selectMachine(m.id!))}>Use this machine</button>}
                <button className="btn" disabled={busy} onClick={() => setEditing(editing === m.id ? null : m.id!)}>{editing === m.id ? "Close" : "Edit"}</button>
                {data.machines.length > 1 && <button className="btn" disabled={busy || (active && live.connected)} onClick={() => { if (confirm(`Remove "${m.name}"? Its settings will be deleted.`)) void act(() => api.deleteMachine(m.id!)); }}>Remove</button>}
              </div>
            </div>
            {editing === m.id && <MachineForm machine={m} kinds={data.kinds} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); refreshProfile(); }} />}
          </section>
        );
      })}
      <section className="card">
        {!adding ? <button className="btn" onClick={() => setAdding(true)}>+ Add a machine</button> : (
          <>
            <h2 style={{ marginTop: 0 }}>What kind of machine?</h2>
            <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
              {data.kinds.map((k) => (
                <button key={k.kind} className="quick" disabled={busy} onClick={() => void act(async () => { const m = await api.addMachine(k.kind); setAdding(false); setEditing(m.id!); })}>
                  <b>{KIND_ICON[k.kind]} {k.label}</b><span>{k.blurb}</span>
                </button>
              ))}
            </div>
            <button className="btn" style={{ marginTop: 10 }} onClick={() => setAdding(false)}>Cancel</button>
          </>
        )}
      </section>
    </div>
  );
}

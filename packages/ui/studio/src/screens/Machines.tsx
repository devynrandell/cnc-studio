import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { CatalogModel, MachineGuide, ConnMethod, Connection, MachineKind, MachineProfile } from "../api/types";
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
  const [models, setModels] = useState<CatalogModel[]>([]);
  useEffect(() => { api.catalog(kind).then(setModels).catch(() => setModels([])); }, [kind]);
  const [guide, setGuide] = useState<MachineGuide | null>(null);
  useEffect(() => { api.machineGuide(kind).then(setGuide).catch(() => setGuide(null)); }, [kind]);
  const [find, setFind] = useState("");
  const model = models.find((x) => x.id === m.catalog_id) ?? null;
  // picking a model brings in all its specs: size, speeds, power, controller dialect and how it connects
  const pickModel = async (id: string) => {
    if (!id) { setM({ ...m, catalog_id: undefined }); return; }
    try {
      const p = await api.catalogProfile(id);
      const keepName = m.name.trim() && !models.some((x) => `${x.brand} ${x.model}` === m.name) && !/^(My |New )/i.test(m.name) && m.name !== machine.name ? m.name : p.name;
      setM({ ...p, id: m.id, name: keepName, connection: m.connection?.method === p.connection?.method ? { ...p.connection!, ...m.connection } : p.connection });
    } catch (e) { showError((e as Error).message); }
  };
  const q = find.trim().toLowerCase();
  const shown = q ? models.filter((x) => `${x.brand} ${x.model}`.toLowerCase().includes(q) || x.id === m.catalog_id) : models;
  const brands = [...new Set(shown.map((x) => x.brand))];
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
          <span className="small">Model <span className="dim">— pick yours to load its specs ({models.length} {kinds.find((k) => k.kind === kind)?.label.toLowerCase() ?? "models"} listed)</span></span>
          {models.length > 12 && <input className="input" placeholder="Search brand or model — e.g. Glowforge, Shapeoko, Haas VF-2, Bambu…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search models" />}
          {q && <span className="small dim">{shown.length ? `${shown.length} match${shown.length === 1 ? "" : "es"} — pick one below` : "No match. Try just the brand, or pick a Generic setup for your controller."}</span>}
          <select className="input" value={m.catalog_id ?? ""} onChange={(e) => void pickModel(e.target.value)} aria-label="Machine model">
            <option value="">{models.length ? "My model isn't listed — I'll enter the specs" : "Loading models…"}</option>
            {brands.map((b) => <optgroup key={b} label={b}>{shown.filter((x) => x.brand === b).map((x) => (
              <option key={x.id} value={x.id}>{x.brand} {x.model} — {x.travel_mm[0]} × {x.travel_mm[1]} mm{x.current ? "" : " (no longer sold)"}</option>))}</optgroup>)}
          </select>
          {!m.catalog_id && <span className="small dim">Not listed? Choose the <b>Generic (not listed)</b> setup that matches your controller (GRBL, Mach, Ruida, Klipper…) — it sets the right G-code and connection — then type your machine's size below.</span>}
        </label>
        {model && <div className="model-card" style={{ gridColumn: "1 / -1" }}>
          <div><b>{model.brand} {model.model}</b> <span className="mono small dim">{model.travel_mm.join(" × ")} mm</span></div>
          <ul>{model.specs.map((x) => <li key={x}>{x}</li>)}</ul>
          <div className="small"><span className="dim">Controller:</span> {model.controller} · <span className="dim">G-code:</span> {model.post.toUpperCase()} · <span className="dim">Connects:</span> {CONN[model.connection].label}</div>
          <div className="small dim">{model.how}</div>
          {model.check?.length ? <div className="small warn-text">⚠ The maker doesn't publish this clearly — measure and check: {model.check.join(", ")}.</div> : null}
          {model.note && <div className="small dim">ℹ {model.note}</div>}
          <a className="small dim" href={model.source} target="_blank" rel="noreferrer">Specs source{model.ref ? ` (research ref ${model.ref})` : ""}</a>
          <div className="small ok-text">Specs loaded below — press Save to use them.</div>
        </div>}
        {guide && <details className="guide-card" style={{ gridColumn: "1 / -1" }}>
          <summary className="small">What a {kinds.find((k) => k.kind === kind)?.label.toLowerCase() ?? kind} needs — buying &amp; setup checklist</summary>
          <div className="small"><span className="dim">Materials:</span> {guide.materials} · <span className="dim">Makes:</span> {guide.output}</div>
          <div className="small"><span className="dim">Main limits:</span> {guide.limitation}</div>
          <div className="small"><span className="dim">Shop needs:</span> {guide.infrastructure}</div>
          <div className="small"><span className="dim">Ask the seller for:</span></div>
          <ul>{guide.rfq.map((x) => <li key={x}>{x}</li>)}</ul>
          <div className="small"><span className="dim">Before you accept it:</span> {guide.acceptance}</div>
          <div className="small warn-text">⚠ {guide.safety}</div>
          <div className="small dim">Comparing specs: {guide.compare} {guide.selection}</div>
        </details>}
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
            <select className="input" value={m.laser.source ?? "diode"} onChange={(e) => set({ laser: { ...m.laser!, source: e.target.value as "diode" | "co2" | "fiber" | "uv" } })}>
              <option value="diode">Diode (blue light)</option><option value="co2">CO2 (glass tube or RF)</option><option value="fiber">Fiber / MOPA</option><option value="uv">UV</option>
            </select></label>
          <Check label="Galvo head" value={!!m.laser.galvo} onChange={(v) => set({ laser: { ...m.laser!, galvo: v } })} help="mirror-scanned marker (fiber / UV); takes jobs from its own software, so download the SVG" />
          <Num label="Laser power" unit="W" step={0.5} value={m.laser.power_w} onChange={(v) => set({ laser: { ...m.laser!, power_w: v } })} help="The optical output on the module's label (not the electrical input)." />
          <Num label="Full-power S value" value={m.laser.s_max} onChange={(v) => set({ laser: { ...m.laser!, s_max: v } })} help="GRBL setting $30 — usually 1000 or 255." />
          <Num label="Line width (kerf)" unit="mm" step={0.01} value={m.laser.kerf_mm} onChange={(v) => set({ laser: { ...m.laser!, kerf_mm: v } })} />
          <Num label="Top speed" unit="mm/min" step={100} value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} />
          <Check label="Dynamic power (M4)" value={m.laser.dynamic_power} onChange={(v) => set({ laser: { ...m.laser!, dynamic_power: v } })} help="evens out burns in corners (recommended)" />
          <Check label="Air assist" value={m.laser.air_assist} onChange={(v) => set({ laser: { ...m.laser!, air_assist: v } })} help="turned on with M8 during jobs" />
        </>}

        {kind === "plasma" && m.plasma && <>
          <Num label="Cutting current" unit="A" value={m.plasma.amps} onChange={(v) => set({ plasma: { ...m.plasma!, amps: v } })} />
          <Num label="Kerf width (at 3 mm plate)" unit="mm" step={0.1} value={m.plasma.kerf_mm} onChange={(v) => set({ plasma: { ...m.plasma!, kerf_mm: v } })} />
          <Num label="Pierce height" unit="mm" step={0.1} value={m.plasma.pierce_height_mm} onChange={(v) => set({ plasma: { ...m.plasma!, pierce_height_mm: v } })} />
          <Num label="Cut height" unit="mm" step={0.1} value={m.plasma.cut_height_mm} onChange={(v) => set({ plasma: { ...m.plasma!, cut_height_mm: v } })} />
          <Num label="Top cutting speed" unit="mm/min" step={100} value={m.max_feed_mm_min} onChange={(v) => set({ max_feed_mm_min: v })} />
          <Check label="Torch height control (THC)" value={m.plasma.thc} onChange={(v) => set({ plasma: { ...m.plasma!, thc: v } })} />
        </>}

        {kind === "printer" && m.printer && <>
          <label style={{ display: "grid", gap: 4 }}>
            <span className="small">Print process</span>
            <select className="input" value={m.printer.process ?? "fdm"} onChange={(e) => set({ printer: { ...m.printer!, process: e.target.value as "fdm" | "resin" | "sls" } })}>
              <option value="fdm">Filament (FDM)</option><option value="resin">Resin (SLA / MSLA)</option><option value="sls">Powder (SLS)</option>
            </select>
          </label>
          {(m.printer.process ?? "fdm") !== "fdm" && <div className="small warn-text" style={{ gridColumn: "1 / -1" }}>CNC Studio slices for filament printers. For this printer, download the STL and prepare it in the maker's software.</div>}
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
  plasma: "Plasma cutting is ready on the Make tab: kerf offsets, lead-ins, pierce settings by thickness and copies on a sheet. Pierce delay is set per thickness there.",
  printer: "3D printing is ready on the Make tab: slice designs or STL/OBJ files, download the G-code or send it to Klipper over Wi-Fi.",
};

const CONN: Record<ConnMethod, { label: string; blurb: string; kinds: MachineKind[] }> = {
  "usb-grbl": { label: "USB (GRBL / grblHAL)", blurb: "Plug in with a USB cable and run it from the Control screen.", kinds: ["router", "mill", "laser", "plasma"] },
  "wifi-fluidnc": { label: "Wi-Fi (FluidNC)", blurb: "Connect over Wi-Fi from the Control screen (needs the Wi-Fi bridge).", kinds: ["router", "mill", "laser", "plasma"] },
  moonraker: { label: "Klipper (Moonraker)", blurb: "Creality K2 / K1 / Ender-3 V3 with Moonraker, Qidi, Sovol, Voron and other Klipper printers.", kinds: ["printer"] },
  octoprint: { label: "OctoPrint", blurb: "Any printer run by OctoPrint. Needs an API key.", kinds: ["printer"] },
  prusalink: { label: "PrusaLink", blurb: "Prusa CORE One, MK4, XL, MINI on your network.", kinds: ["printer"] },
  buildbotics: { label: "Onefinity / Buildbotics (beta)", blurb: "Sends the file to the controller over your network.", kinds: ["router"] },
  "usb-marlin": { label: "USB (Marlin printer)", blurb: "Print over a USB cable straight from this browser.", kinds: ["printer"] },
  file: { label: "Download the file", blurb: "No direct link: load the file on the machine yourself.", kinds: ["router", "mill", "laser", "plasma", "printer"] },
};
const DEF_PORT: Partial<Record<ConnMethod, number>> = { moonraker: 7125, octoprint: 80, prusalink: 80, buildbotics: 80 };

/** How jobs get to this machine: method, address and sign-in. */
function ConnectionForm({ machine, onSaved }: { machine: MachineProfile; onSaved: () => void }) {
  const { showError } = useApp();
  const kind = machine.kind ?? "router";
  const [c, setC] = useState<Connection>(machine.connection ?? { method: kind === "printer" ? "file" : "usb-grbl" });
  const [busy, setBusy] = useState(false);
  const net = ["moonraker", "octoprint", "prusalink", "buildbotics"].includes(c.method);
  const save = async () => {
    setBusy(true);
    try { await api.setConnection({ ...c, port: net ? c.port ?? DEF_PORT[c.method] : undefined }, machine.id); onSaved(); }
    catch (e) { showError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div style={{ marginTop: 12 }}>
      <label className="field"><span>How does it connect?</span>
        <select className="input" value={c.method} onChange={(e) => setC({ method: e.target.value as ConnMethod })}>
          {(Object.keys(CONN) as ConnMethod[]).filter((k) => CONN[k].kinds.includes(kind)).map((k) => <option key={k} value={k}>{CONN[k].label}</option>)}
        </select>
      </label>
      <p className="dim small" style={{ margin: "4px 0 8px" }}>{CONN[c.method].blurb}</p>
      {net && <div className="field-row">
        <label className="field"><span>Address (IP or name)</span><input className="input" placeholder={c.method === "buildbotics" ? "onefinity.local" : "192.168.1.60"} value={c.host ?? ""} onChange={(e) => setC({ ...c, host: e.target.value })} /></label>
        <label className="field" style={{ maxWidth: 130 }}><span>Port</span><input className="input" type="number" value={c.port ?? DEF_PORT[c.method] ?? 80} onChange={(e) => setC({ ...c, port: Number(e.target.value) })} /></label>
      </div>}
      {c.method === "octoprint" && <label className="field"><span>API key (OctoPrint → Settings → Application Keys)</span><input className="input" type="password" autoComplete="off" value={c.api_key ?? ""} onChange={(e) => setC({ ...c, api_key: e.target.value })} /></label>}
      {c.method === "prusalink" && <div className="field-row">
        <label className="field" style={{ maxWidth: 180 }}><span>User</span><input className="input" value={c.user ?? "maker"} onChange={(e) => setC({ ...c, user: e.target.value })} /></label>
        <label className="field"><span>Password (printer: Settings → Network → PrusaLink)</span><input className="input" type="password" autoComplete="off" value={c.password ?? ""} onChange={(e) => setC({ ...c, password: e.target.value })} /></label>
      </div>}
      {net && <p className="dim small">Sending over the network uses the CNC Studio Wi-Fi bridge on this computer (version 1.1 or newer). Keys and passwords stay in your account and go only to the machine.</p>}
      {machine.kind === "printer" && c.method === "moonraker" && <p className="dim small">Creality K2 Plus: use port 4408. Stock Ender-3 V3 / K1 need Moonraker added first (Creality Helper Script).</p>}
      <button className="btn primary" disabled={busy} onClick={() => void save()}>Save connection</button>
    </div>
  );
}

export function Machines() {
  const { showError, refreshProfile, refreshHealth, machine: live } = useApp();
  const [data, setData] = useState<{ machines: MachineProfile[]; active_id: string; kinds: Kinds } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [conn, setConn] = useState<string | null>(null);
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
                <button className="btn" disabled={busy} onClick={() => setConn(conn === m.id ? null : m.id!)}>{conn === m.id ? "Close" : "Connection"}</button>
                <button className="btn" disabled={busy} onClick={() => setEditing(editing === m.id ? null : m.id!)}>{editing === m.id ? "Close" : "Edit"}</button>
                {data.machines.length > 1 && <button className="btn" disabled={busy || (active && live.connected)} onClick={() => { if (confirm(`Remove "${m.name}"? Its settings will be deleted.`)) void act(() => api.deleteMachine(m.id!)); }}>Remove</button>}
              </div>
            </div>
            <div className="dim small" style={{ marginTop: 4 }}>Connects: {m.connection ? CONN[m.connection.method].label + (m.connection.host ? ` · ${m.connection.host}` : "") : "not set"}</div>
            {conn === m.id && <ConnectionForm machine={m} onSaved={() => { setConn(null); void load(); refreshProfile(); }} />}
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

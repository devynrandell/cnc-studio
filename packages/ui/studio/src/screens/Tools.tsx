import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import { AiSettings } from "../components/AiSettings";
import type { CutType, Feeds, LibraryLimits, Material, Tool, ToolKind } from "../api/types";
import { BitIcon } from "../components/BitIcon";
import { useApp } from "../state";

const MM = 25.4;
const inch = (mm: number) => `${(mm / MM).toFixed(mm / MM < 1 ? 3 : 2)} in`;
const KINDS: { value: ToolKind; label: string }[] = [
  { value: "flat", label: "Flat end mill" }, { value: "vbit", label: "V-bit" }, { value: "ball", label: "Ball nose" },
  { value: "surfacing", label: "Surfacing (reference)" }, { value: "edge", label: "Edge profile (reference)" },
];
const CUTS: { value: CutType; label: string }[] = [
  { value: "upcut", label: "Upcut" }, { value: "downcut", label: "Downcut" }, { value: "compression", label: "Compression" }, { value: "straight", label: "Straight" },
];
type Filter = "all" | "rack" | "catalog";

const blank = (): Tool => ({
  key: "", name: "", kind: "flat", diameter: 6.35, flutes: 2, flute_length: 25.4, stickout: 38, max_doc: 3.2, angle: null,
  shank: 6.35, active: true, cut_type: "upcut", brand: "", part_number: "", notes: "",
});
export const keyFromName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "bit";

/** What the planner does with a bit, in plain words. */
export function useFor(t: Tool, maxThrough: number): string {
  if (!t.active) return "Not in your rack — toolpaths won't use it.";
  if (t.kind === "surfacing" || t.kind === "edge") return "Kept for reference; the automatic toolpaths don't use this kind of bit yet.";
  if (t.kind === "vbit") return "Used for V-carved lettering and engraving.";
  if (t.kind === "ball") return "Used for rounded grooves.";
  const through = Math.min(t.flute_length, t.stickout - 3) - 0.3;
  const best = Math.abs(through - maxThrough) < 0.05 ? " This is your longest reach." : "";
  return `Pockets and cut-outs through boards up to ${through.toFixed(1)} mm (${inch(through)}).${best}`;
}

export function Tools() {
  const { showError } = useApp();
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [limits, setLimits] = useState<LibraryLimits | null>(null);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<Tool | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feeds, setFeeds] = useState<Record<string, Feeds | null>>({});

  const load = useCallback(async () => {
    try {
      const [t, l] = await Promise.all([api.tools(), api.limits()]);
      setTools(t); setLimits(l);
    } catch (e) { showError((e as Error).message); }
  }, [showError]);
  useEffect(() => { void load(); api.materials().then(setMaterials).catch(() => undefined); }, [load]);

  const shown = useMemo(() => (tools ?? []).filter((t) => filter === "all" || (filter === "rack" ? t.active : !t.active)), [tools, filter]);
  const selected = tools?.find((t) => t.key === sel) ?? null;

  useEffect(() => {
    if (!selected || !["flat", "vbit", "ball"].includes(selected.kind) || materials.length === 0) { setFeeds({}); return; }
    let live = true;
    Promise.all(materials.map((m) => api.feeds(m.key, selected.key).then((f) => [m.key, f] as const).catch(() => [m.key, null] as const)))
      .then((rows) => { if (live) setFeeds(Object.fromEntries(rows)); });
    return () => { live = false; };
  }, [selected, materials]);

  const edit = (t: Tool) => { setSel(t.key); setDraft({ ...t }); setIsNew(false); setErr(null); };
  const add = () => { setSel(null); setDraft(blank()); setIsNew(true); setErr(null); };
  const set = <K extends keyof Tool>(k: K, v: Tool[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const num = (k: keyof Tool) => (e: React.ChangeEvent<HTMLInputElement>) => set(k, (e.target.value === "" ? NaN : Number(e.target.value)) as never);

  const save = async (t: Tool) => {
    setBusy(true); setErr(null);
    try {
      const body = { ...t, angle: t.kind === "vbit" ? t.angle : null };
      if (isNew) {
        let k = keyFromName(t.name);
        const taken = new Set((tools ?? []).map((x) => x.key));
        for (let i = 2; taken.has(k); i++) k = `${keyFromName(t.name).slice(0, 28)}_${i}`;
        body.key = k;
      }
      const saved = await api.saveTool(body);
      await load();
      setSel(saved.key); setDraft({ ...saved }); setIsNew(false);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const toggle = async (t: Tool) => {
    try { await api.saveTool({ ...t, active: !t.active }); await load(); if (draft?.key === t.key) setDraft({ ...t, active: !t.active }); }
    catch (e) { showError((e as Error).message); }
  };
  const remove = async (t: Tool) => {
    if (!confirm(`Remove "${t.name}" from the library? This can't be undone.`)) return;
    try { await api.deleteTool(t.key); setSel(null); setDraft(null); await load(); } catch (e) { showError((e as Error).message); }
  };

  const counts = { all: tools?.length ?? 0, rack: tools?.filter((t) => t.active).length ?? 0, catalog: tools?.filter((t) => !t.active).length ?? 0 };
  return (
    <div className="tools">
      <AiSettings />
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div className="row">
          {limits && <span className="pill ok"><span className="dot" />Deepest through-cut {limits.max_through_mm.toFixed(1)} mm ({inch(limits.max_through_mm)})</span>}
          {limits && <span className="pill"><span className="dot" />Collet: shank up to {limits.max_shank_mm} mm</span>}
        </div>
        <button className="btn primary" onClick={add}>+ Add a bit</button>
      </div>
      <div className="row" role="group" aria-label="Show" style={{ marginTop: 14 }}>
        {(["all", "rack", "catalog"] as Filter[]).map((f) => (
          <button key={f} className={`chip${filter === f ? " on" : ""}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "all" ? `All ${counts.all}` : f === "rack" ? `In my rack ${counts.rack}` : `Catalog ${counts.catalog}`}
          </button>
        ))}
      </div>

      <div className="tools-layout">
        <div className="grid tool-grid">
          {tools === null && <p className="dim">Loading…</p>}
          {shown.map((t) => (
            <div key={t.key} className={`card tool-card${sel === t.key ? " sel" : ""}${t.active ? "" : " off"}`}>
              <button className="tool-pick" onClick={() => edit(t)} aria-label={`Edit ${t.name}`}>
                <BitIcon kind={t.kind} diameter={t.diameter} height={100} label={`${t.name} drawing`} />
                <span className="name">{t.name}</span>
                <span className="dim small">Ø {t.diameter} mm · cut {t.flute_length} mm · {t.flutes} flute{t.flutes > 1 ? "s" : ""}{t.kind === "vbit" && t.angle ? ` · ${t.angle}°` : ""}</span>
                <span className="dim small">{CUTS.find((c) => c.value === t.cut_type)?.label}{t.brand ? ` · ${t.brand}` : ""}{t.part_number ? ` ${t.part_number}` : ""}</span>
              </button>
              <button className={`chip${t.active ? " on" : " soft"}`} aria-pressed={t.active} onClick={() => void toggle(t)}>
                {t.active ? "✓ In my rack" : "Add to my rack"}
              </button>
            </div>
          ))}
        </div>

        <aside className="card tool-editor" aria-label="Bit details">
          {!draft && <p className="dim">Pick a bit to see its details and cutting data, or add one you own.</p>}
          {draft && (
            <form onSubmit={(e) => { e.preventDefault(); void save(draft); }}>
              <h2 style={{ marginTop: 0 }}>{isNew ? "Add a bit" : draft.name}</h2>
              {!isNew && limits && <p className="dim small">{useFor(draft, limits.max_through_mm)}</p>}
              <label className="field">Name<input className="input" required value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder='e.g. 1/4" compression, 1" cut' /></label>
              <div className="field-row">
                <label className="field">Kind
                  <select className="input" value={draft.kind} onChange={(e) => set("kind", e.target.value as ToolKind)}>
                    {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                  </select>
                </label>
                <label className="field">Cut type
                  <select className="input" value={draft.cut_type} onChange={(e) => set("cut_type", e.target.value as CutType)}>
                    {CUTS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                  </select>
                </label>
              </div>
              <div className="field-row">
                <label className="field">Diameter (mm)<input className="input" type="number" step="0.01" min="0.1" required value={Number.isNaN(draft.diameter) ? "" : draft.diameter} onChange={num("diameter")} /></label>
                <label className="field">Cutting length (mm)<input className="input" type="number" step="0.1" min="0.1" required value={Number.isNaN(draft.flute_length) ? "" : draft.flute_length} onChange={num("flute_length")} /></label>
              </div>
              <div className="field-row">
                <label className="field">Stick-out (mm)<input className="input" type="number" step="0.5" min="1" required value={Number.isNaN(draft.stickout) ? "" : draft.stickout} onChange={num("stickout")} /></label>
                <label className="field">Deepest pass (mm)<input className="input" type="number" step="0.1" min="0.1" required value={Number.isNaN(draft.max_doc) ? "" : draft.max_doc} onChange={num("max_doc")} /></label>
              </div>
              <div className="field-row">
                <label className="field">Flutes<input className="input" type="number" step="1" min="1" max="8" required value={Number.isNaN(draft.flutes) ? "" : draft.flutes} onChange={num("flutes")} /></label>
                <label className="field">Shank (mm)<input className="input" type="number" step="0.01" min="0.5" required value={Number.isNaN(draft.shank) ? "" : draft.shank} onChange={num("shank")} /></label>
              </div>
              {draft.kind === "vbit" && <label className="field">Included angle (°)<input className="input" type="number" step="1" min="10" max="150" required value={draft.angle ?? ""} onChange={(e) => set("angle", e.target.value === "" ? null : Number(e.target.value))} /></label>}
              <div className="field-row">
                <label className="field">Brand<input className="input" value={draft.brand} onChange={(e) => set("brand", e.target.value)} /></label>
                <label className="field">Part number<input className="input" value={draft.part_number} onChange={(e) => set("part_number", e.target.value)} /></label>
              </div>
              <label className="field">Notes<input className="input" value={draft.notes} onChange={(e) => set("notes", e.target.value)} /></label>
              <label style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 12, minHeight: 44 }}><input type="checkbox" checked={draft.active} onChange={(e) => set("active", e.target.checked)} style={{ width: 26, height: 26, flex: "none" }} /><span>In my rack — use it for toolpaths</span></label>
              {err && <p className="error" role="alert">{err}</p>}
              <div className="row" style={{ marginTop: 12 }}>
                <button className="btn primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save bit"}</button>
                {!isNew && <button className="btn danger" type="button" onClick={() => void remove(draft)}>Remove</button>}
                <button className="btn" type="button" onClick={() => { setDraft(null); setSel(null); setErr(null); }}>Close</button>
              </div>
              {!isNew && Object.keys(feeds).length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <h3 style={{ margin: "0 0 6px" }}>Cutting data for this bit</h3>
                  <table className="feeds-table">
                    <thead><tr><th scope="col">Material</th><th scope="col">rpm</th><th scope="col">Feed mm/min</th><th scope="col">Pass mm</th></tr></thead>
                    <tbody>
                      {materials.map((m) => { const f = feeds[m.key]; return f ? (
                        <tr key={m.key}><td>{m.name}</td><td>{f.rpm.toLocaleString()}</td><td>{Math.round(f.feed).toLocaleString()}</td><td>{f.doc.toFixed(1)}</td></tr>
                      ) : null; })}
                    </tbody>
                  </table>
                  <p className="dim small">Feed = rpm × flutes × chip load, from the CNC Handbook ch.18 chip-load tables; capped at the machine's max feed.</p>
                </div>
              )}
            </form>
          )}
        </aside>
      </div>
    </div>
  );
}

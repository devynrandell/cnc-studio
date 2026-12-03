import { useEffect, useState } from "react";
import { describe, type Feature } from "../lib/cad";

type Draft = Record<string, string | boolean>;
const NUM: Record<string, { label: string; step: number; int?: boolean }> = {
  height: { label: "Height (mm)", step: 0.5 }, depth: { label: "Depth (mm)", step: 0.1 }, radius: { label: "Radius (mm)", step: 0.5 },
  size: { label: "Depth (mm)", step: 0.5 },
  x: { label: "X (mm)", step: 0.5 }, y: { label: "Y (mm)", step: 0.5 },
  nx: { label: "Across", step: 1, int: true }, ny: { label: "Up", step: 1, int: true }, dx: { label: "Spacing X (mm)", step: 0.5 }, dy: { label: "Spacing Y (mm)", step: 0.5 },
};
const FIELDS: Record<Feature["type"], string[]> = {
  extrude: ["height"], cut: ["through", "depth"], fillet: ["radius"], chamfer: ["size", "bit_angle"], engrave: ["text", "x", "y", "height", "depth"],
  pattern: ["nx", "ny", "dx", "dy"], mirror: ["axis"],
};

/** Advanced mode: change an applied feature's numbers (and its name) after the fact. The part rebuilds from the history. */
export function FeatureEditor({ feature, busy, onApply }: { feature: Feature; busy: boolean; onApply: (f: Feature) => void }) {
  const init = (): Draft => {
    const d: Draft = { name: feature.name ?? "" };
    for (const k of FIELDS[feature.type]) {
      const v = (feature as unknown as Record<string, unknown>)[k];
      d[k] = typeof v === "boolean" ? v : v == null ? (k === "through" ? false : "") : String(v);
    }
    return d;
  };
  const [d, setD] = useState<Draft>(init);
  useEffect(() => { setD(init()); }, [feature]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = () => {
    const out: Record<string, unknown> = { ...feature, name: String(d.name).trim() || undefined };
    for (const k of FIELDS[feature.type]) {
      const v = d[k];
      if (k === "through") out.through = !!v;
      else if (k === "text" || k === "axis") out[k] = v;
      else if (k === "bit_angle") out[k] = Number(v);
      else { const n = Number(v); out[k] = NUM[k]?.int ? Math.max(1, Math.round(n)) : n; }
    }
    onApply(out as unknown as Feature);
  };
  const through = feature.type === "cut" && !!d.through;
  return (
    <div className="cad-box">
      <div className="cad-box-title">Edit “{feature.name || describe(feature)}” <span className="adv-tag">ADVANCED</span></div>
      <label className="field"><span>Name</span><input className="input" value={String(d.name)} maxLength={40} placeholder={describe(feature)} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
      <div className="field-row">
        {FIELDS[feature.type].map((k) => {
          if (k === "through") return <label key={k} className="row" style={{ gap: 10, minHeight: 44 }}><input type="checkbox" checked={!!d.through} onChange={(e) => setD({ ...d, through: e.target.checked })} style={{ width: 22, height: 22 }} />All the way through</label>;
          if (k === "depth" && through) return null;
          if (k === "text") return <label key={k} className="field"><span>Text</span><input className="input" maxLength={40} value={String(d.text)} onChange={(e) => setD({ ...d, text: e.target.value })} /></label>;
          if (k === "bit_angle") return (
            <div key={k} className="row" style={{ gap: 6 }}>
              <button className={`chip${d.bit_angle === "90" ? " on" : ""}`} onClick={() => setD({ ...d, bit_angle: "90" })}>90° V-bit</button>
              <button className={`chip${d.bit_angle === "60" ? " on" : ""}`} onClick={() => setD({ ...d, bit_angle: "60" })}>60° V-bit</button>
            </div>);
          if (k === "axis") return (
            <div key={k} className="row" style={{ gap: 6 }}>
              <button className={`chip${d.axis === "x" ? " on" : ""}`} onClick={() => setD({ ...d, axis: "x" })}>Left ↔ right</button>
              <button className={`chip${d.axis === "y" ? " on" : ""}`} onClick={() => setD({ ...d, axis: "y" })}>Front ↕ back</button>
            </div>);
          return <label key={k} className="field"><span>{NUM[k].label}</span><input className="input" type="number" step={NUM[k].step} value={String(d[k])} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></label>;
        })}
      </div>
      <button className="btn" style={{ width: "100%", marginTop: 6 }} disabled={busy} onClick={apply}>Update this feature</button>
    </div>
  );
}

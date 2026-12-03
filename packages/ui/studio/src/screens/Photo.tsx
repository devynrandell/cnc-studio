import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { useApp } from "../state";

const THICK = [{ label: "1/4 in", mm: 6.35 }, { label: "1/2 in", mm: 12.7 }, { label: "3/4 in", mm: 19.05 }];
const MATERIALS = [{ label: "Pine", key: "pine" }, { label: "Hardwood", key: "hardwood" }, { label: "Plywood", key: "plywood" }, { label: "MDF", key: "mdf" }];
const inch = (mm: number) => `${(mm / 25.4).toFixed(1)} in`;
const REMINDER = "Only trace artwork you made or have permission to use. Brand logos and characters are usually copyrighted or trademarked.";

/** Downscale big phone photos before upload (keeps the request small and the trace fast). */
async function shrink(file: File, max = 1600): Promise<Blob> {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file;
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise<Blob>((res) => c.toBlob((b) => res(b ?? file), "image/jpeg", 0.9));
}

export function Photo() {
  const { setProjectId, go, showError } = useApp();
  const [blob, setBlob] = useState<Blob | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const [threshold, setThreshold] = useState(128);
  const [invert, setInvert] = useState(false);
  const [mode, setMode] = useState<"outline" | "filled" | "relief">("outline");
  const [rDepth, setRDepth] = useState(6);
  const [rBorder, setRBorder] = useState(6);
  const [rSmooth, setRSmooth] = useState(1);
  const [rLightHigh, setRLightHigh] = useState(true);
  const [rInfo, setRInfo] = useState<string | null>(null);
  const [size, setSize] = useState(150);
  const [thick, setThick] = useState(12.7);
  const [material, setMaterial] = useState("hardwood");
  const [svg, setSvg] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const fields = useCallback((create: boolean) => ({
    size_mm: String(size), mode, thickness_mm: String(thick), depth_mm: String(mode === "outline" ? 1.5 : 3), material, create: String(create),
    ...(auto ? {} : { threshold: String(threshold) }), ...(invert ? { invert: "true" } : {}),
  }), [size, mode, thick, material, auto, threshold, invert]);

  const reliefFields = useCallback((create: boolean) => ({
    width_mm: String(size), depth_mm: String(rDepth), thickness_mm: String(thick), border_mm: String(rBorder), smooth: String(rSmooth),
    light_is_high: String(rLightHigh), material, create: String(create),
  }), [size, rDepth, thick, rBorder, rSmooth, rLightHigh, material]);

  const trace = useCallback(async () => {
    if (!blob) return;
    setBusy(true); setErr(null);
    try {
      if (mode === "relief") {
        const r = await api.relief(blob, reliefFields(false));
        setSvg(r.preview); setNotes([]);
        setRInfo(`${Math.round(r.width_mm)} × ${Math.round(r.length_mm)} mm (${inch(r.width_mm)} × ${inch(r.length_mm)}), up to ${r.max_depth_mm.toFixed(1)} mm deep`);
      } else {
        const r = await api.photo(blob, fields(false)); setSvg(`data:image/svg+xml;utf8,${encodeURIComponent(r.svg)}`); setNotes(r.notes); setRInfo(null);
      }
    }
    catch (e) { setErr((e as Error).message); setSvg(null); } finally { setBusy(false); }
  }, [blob, fields, mode, reliefFields]);

  // re-trace automatically (debounced) when sliders change after a first preview
  useEffect(() => {
    if (!blob) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void trace(), 450);
    return () => window.clearTimeout(timer.current);
  }, [blob, auto, threshold, invert, mode, size, trace, rDepth, rBorder, rSmooth, rLightHigh, thick]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr(null); setSvg(null);
    const b = await shrink(f);
    setBlob(b);
    setUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(b); });
  };
  const accept = async () => {
    if (!blob) return;
    setBusy(true); setErr(null);
    try {
      const r = mode === "relief" ? await api.relief(blob, { ...reliefFields(true), name: "3D carving" }) : await api.photo(blob, { ...fields(true), name: "Traced picture" });
      if (r.project) { setProjectId(r.project.id); go("design"); }
    }
    catch (e) { setErr((e as Error).message); showError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="photo">
      <div className="card accent" role="note"><b>⚠ Copyright:</b> {REMINDER}</div>
      <div className="row" style={{ margin: "14px 0" }}>
        <label className="btn primary big">📷 Take a photo<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => void pick(e.target.files?.[0])} /></label>
        <label className="btn big">🖼️ Choose a picture<input type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} /></label>
      </div>
      {!blob && <p className="dim">Tip: draw or print on plain white paper, use good light, and hold the camera straight above it.</p>}
      {blob && (
        <div className="photo-grid">
          <div className="card"><div className="dim small" style={{ fontWeight: 700 }}>Your picture</div>{url && <img className="pic" src={url} alt="Your photo" />}</div>
          <div className="card"><div className="dim small" style={{ fontWeight: 700 }}>What I'll carve {busy && "(working…)"}</div>
            {svg ? <img className={`pic${mode === "relief" ? "" : " trace"}`} src={svg} alt={mode === "relief" ? "Shaded preview of the 3D carving" : "Traced outline preview"} /> : <p className="dim">{err ? "" : "Tracing…"}</p>}
            {rInfo && mode === "relief" && <p className="small">{rInfo}</p>}
            {notes.map((n) => <p key={n} className="small dim">{n}</p>)}</div>
        </div>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      {blob && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="seg" role="radiogroup" aria-label="Engrave or carve">
            <button role="radio" aria-checked={mode === "outline"} className={mode === "outline" ? "on" : ""} onClick={() => setMode("outline")}>Engrave outline</button>
            <button role="radio" aria-checked={mode === "filled"} className={mode === "filled" ? "on" : ""} onClick={() => setMode("filled")}>Carve filled</button>
            <button role="radio" aria-checked={mode === "relief"} className={mode === "relief" ? "on" : ""} onClick={() => setMode("relief")}>3D carving</button>
          </div>
          {mode === "relief" && <>
            <p className="dim small" style={{ marginBottom: 0 }}>Light parts stay high and dark parts are carved deep, like a stamp in reverse. Faces, animals and landscapes with clear light and shadow work best.</p>
            <label htmlFor="rd" className="dim small" style={{ fontWeight: 700, display: "block", marginTop: 8 }}>Deepest carving: {rDepth} mm ({(rDepth / 25.4).toFixed(2)} in)</label>
            <input id="rd" className="slider" type="range" min={1} max={Math.max(1, Math.min(20, Math.floor(thick - 2)))} step={0.5} value={Math.min(rDepth, Math.max(1, thick - 2))} onChange={(e) => setRDepth(+e.target.value)} />
            <label htmlFor="rb" className="dim small" style={{ fontWeight: 700, display: "block", marginTop: 8 }}>Frame around the edge: {rBorder} mm</label>
            <input id="rb" className="slider" type="range" min={0} max={30} step={1} value={rBorder} onChange={(e) => setRBorder(+e.target.value)} />
            <label htmlFor="rs" className="dim small" style={{ fontWeight: 700, display: "block", marginTop: 8 }}>Smoothing: {["none", "light", "medium", "strong"][Math.round(rSmooth)] ?? rSmooth}</label>
            <input id="rs" className="slider" type="range" min={0} max={3} step={1} value={rSmooth} onChange={(e) => setRSmooth(+e.target.value)} />
            <label className="row" style={{ marginTop: 8 }}><input type="checkbox" className="check" checked={!rLightHigh} onChange={(e) => setRLightHigh(!e.target.checked)} /> Dark parts stay high instead</label>
          </>}
          {mode !== "relief" && <div className="row" style={{ marginTop: 12, gap: 20 }}>
            <label className="row"><input type="checkbox" className="check" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Automatic contrast</label>
            <label className="row"><input type="checkbox" className="check" checked={invert} onChange={(e) => setInvert(e.target.checked)} /> Light on dark</label>
          </div>}
          {!auto && mode !== "relief" && <><label htmlFor="th" className="dim small" style={{ fontWeight: 700 }}>Contrast: {threshold} (move until the shape looks right)</label>
            <input id="th" className="slider" type="range" min={20} max={235} value={threshold} onChange={(e) => setThreshold(+e.target.value)} /></>}
          <label htmlFor="sz" className="dim small" style={{ fontWeight: 700, display: "block", marginTop: 8 }}>Size across: {size} mm ({inch(size)})</label>
          <input id="sz" className="slider" type="range" min={40} max={400} step={5} value={size} onChange={(e) => setSize(+e.target.value)} />
          <div className="row" style={{ marginTop: 8 }}>
            <div className="chips" style={{ margin: 0 }}>{THICK.map((t) => <button key={t.mm} className={`chip${thick === t.mm ? "" : " soft"}`} onClick={() => setThick(t.mm)}>{t.label}</button>)}</div>
            <div className="chips" style={{ margin: 0 }}>{MATERIALS.map((m) => <button key={m.key} className={`chip${material === m.key ? "" : " soft"}`} onClick={() => setMaterial(m.key)}>{m.label}</button>)}</div>
          </div>
          <button className="btn primary big" style={{ width: "100%", marginTop: 14 }} disabled={busy || !svg} onClick={() => void accept()}>Looks good — make it</button>
        </div>
      )}
    </div>
  );
}

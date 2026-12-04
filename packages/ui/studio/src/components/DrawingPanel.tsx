import { useEffect, useMemo, useState } from "react";
import { composeSheet, DEFAULT_DRAWING, SHEETS, scaleLabel, sheetDxf, sheetPdf, sheetSvg, type BomRow, type Doc3D, type DrawingSettings, type SheetSize, type ViewName, type ViewPaths } from "@cnc-studio/engine";
import { kernel3d, type Refs } from "../cad3d/kernel";

const SCALES: (number | "auto")[] = ["auto", 10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 50];
const download = (data: BlobPart, name: string, type: string) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
};

/** Technical drawing of the part: hidden-line views on a sheet with dimensions and a title block (like FreeCAD TechDraw). */
export function DrawingPanel({ doc, name, ids, onSettings, onClose, refs = {}, bom = [] }: { doc: Doc3D; name: string; ids?: string[]; onSettings: (s: DrawingSettings) => void; onClose: () => void; refs?: Refs; bom?: BomRow[] }) {
  const [st, setSt] = useState<DrawingSettings>({ ...DEFAULT_DRAWING, title: name, ...(doc.drawing ?? {}) });
  const [views, setViews] = useState<ViewPaths[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const idsKey = (ids ?? []).join(",");
  // re-project only when the model or the chosen bodies change (not when drawing settings change)
  useEffect(() => {
    let stale = false;
    setErr(null);
    kernel3d.project({ ...doc, drawing: undefined }, idsKey ? idsKey.split(",") : undefined, refs).then((v) => { if (!stale) setViews(v); }, (e) => { if (!stale) setErr((e as Error).message); });
    return () => { stale = true; };
  }, [doc.features, doc.explode, idsKey, refs]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<DrawingSettings>) => { const n = { ...st, ...p }; setSt(n); onSettings(n); };
  const sheet = useMemo(() => (views ? composeSheet(views, st, new Date(), bom) : null), [views, st, bom]);
  const svg = useMemo(() => (sheet ? sheetSvg(sheet) : ""), [sheet]);
  const file = (st.title || name || "drawing").replace(/[^\w-]+/g, "_");
  const toggleView = (v: ViewName) => set({ views: st.views.includes(v) ? st.views.filter((x) => x !== v) : [...st.views, v] });
  return (
    <div className="drawing">
      <div className="sketcher-bar">
        <b className="sketcher-title">▭ Drawing — {st.title || name}</b>
        <button className="btn" disabled={!sheet} onClick={() => download(sheetPdf(sheet!) as Uint8Array<ArrayBuffer>, `${file}.pdf`, "application/pdf")}>Download PDF</button>
        <button className="btn" disabled={!sheet} onClick={() => download(svg, `${file}.svg`, "image/svg+xml")}>SVG</button>
        <button className="btn" disabled={!sheet} onClick={() => download(sheetDxf(sheet!), `${file}.dxf`, "application/dxf")}>DXF</button>
        <button className="btn primary" style={{ marginLeft: "auto" }} onClick={onClose}>Close drawing</button>
      </div>
      <div className="sketcher-body" style={{ gridTemplateColumns: "230px 1fr" }}>
        <div className="sketcher-side">
          <label className="field"><span>Sheet</span><select className="input" value={st.sheet} onChange={(e) => set({ sheet: e.target.value as SheetSize })}>
            {(Object.keys(SHEETS) as SheetSize[]).map((k) => <option key={k} value={k}>{k} ({SHEETS[k][0]} × {SHEETS[k][1]} mm)</option>)}</select></label>
          <label className="field"><span>Scale</span><select className="input" value={String(st.scale)} onChange={(e) => set({ scale: e.target.value === "auto" ? "auto" : Number(e.target.value) })}>
            {SCALES.map((k) => <option key={String(k)} value={String(k)}>{k === "auto" ? `Fit the sheet${sheet ? ` (${sheet.scaleLabel})` : ""}` : scaleLabel(k)}</option>)}</select></label>
          <label className="field"><span>Projection</span><select className="input" value={st.projection} onChange={(e) => set({ projection: e.target.value as "third" | "first" })}>
            <option value="third">Third angle (US)</option><option value="first">First angle (ISO / Europe)</option></select></label>
          <h4>Views</h4>
          {(["front", "top", "right", "iso"] as ViewName[]).map((v) => <label key={v} className="small" style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 30 }}>
            <input type="checkbox" checked={st.views.includes(v)} onChange={() => toggleView(v)} />{v === "iso" ? "Isometric" : v[0]!.toUpperCase() + v.slice(1)}</label>)}
          <label className="small" style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 30 }}><input type="checkbox" checked={st.hidden} onChange={(e) => set({ hidden: e.target.checked })} />Hidden lines (dashed)</label>
          <label className="small" style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 30 }}><input type="checkbox" checked={st.dimensions} onChange={(e) => set({ dimensions: e.target.checked })} />Dimensions and hole sizes</label>
          {bom.length > 1 && <label className="small" style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 30 }}><input type="checkbox" checked={!!st.bom} onChange={(e) => set({ bom: e.target.checked })} />Parts list</label>}
          <h4>Title block</h4>
          <label className="field"><span>Title</span><input className="input" value={st.title} maxLength={60} onChange={(e) => set({ title: e.target.value })} /></label>
          <label className="field"><span>Material</span><input className="input" value={st.material} maxLength={40} onChange={(e) => set({ material: e.target.value })} /></label>
          <label className="field"><span>Drawn by</span><input className="input" value={st.drawn_by} maxLength={40} placeholder="CNC Studio" onChange={(e) => set({ drawn_by: e.target.value })} /></label>
          <label className="field"><span>Notes</span><textarea className="input" rows={3} value={st.notes} maxLength={400} onChange={(e) => set({ notes: e.target.value })} /></label>
        </div>
        <div className="drawing-sheet">
          {err ? <p className="error" role="alert">{err}</p> : !sheet ? <p className="dim">Drawing the views…</p>
            : <div className="drawing-paper" style={{ aspectRatio: `${sheet.w} / ${sheet.h}` }} dangerouslySetInnerHTML={{ __html: svg }} />}
        </div>
      </div>
    </div>
  );
}

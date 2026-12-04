/** Line icons for the 3D CAD toolbar and the Home quick-start rail (stroke = currentColor, 24×24). */
import type { ReactNode } from "react";
type P = { size?: number };
const S = ({ size = 20, children }: P & { children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const I = (d: ReactNode) => (p: P) => <S {...p}>{d}</S>;

// ---- sketch & solid
export const ISketch = I(<><rect x="4" y="4" width="16" height="16" strokeDasharray="2 2" /><path d="M7 15l4-6 3 4 3-2" /></>);
export const IPad = I(<><path d="M5 15l7 3 7-3" /><path d="M5 15V9l7 3 7-3v6" /><path d="M5 9l7-3 7 3" /><path d="M12 12v6" /><path d="M12 2v3M10.5 3.5L12 2l1.5 1.5" /></>);
export const IPocket = I(<><path d="M3 8l9-4 9 4-9 4z" /><path d="M8 8l4 2 4-2-4-2z" /><path d="M8 8v4l4 2 4-2V8" /><path d="M3 8v8l9 4 9-4V8" /></>);
export const IRevolve = I(<><path d="M12 3v18" strokeDasharray="2 2" /><ellipse cx="12" cy="7" rx="7" ry="2.2" /><ellipse cx="12" cy="17" rx="7" ry="2.2" /><path d="M5 7v10M19 7v10" /></>);
export const ILoft = I(<><rect x="5" y="16" width="14" height="4" /><circle cx="12" cy="6" r="3" /><path d="M5 16L9 6.5M19 16l-4-9.5" /></>);
export const ISweep = I(<><path d="M4 18c4 0 4-12 8-12s4 12 8 12" strokeDasharray="2 2" /><circle cx="4" cy="18" r="2" /><circle cx="20" cy="18" r="2" /></>);
export const ISketchFace = I(<><path d="M4 8l8-4 8 4-8 4z" /><path d="M4 8v8l8 4 8-4V8" /><path d="M9 7.5l3 1.5 3-1.5" strokeDasharray="1.5 1.5" /></>);
// ---- modify
export const IFillet = I(<><path d="M4 20V10a6 6 0 0 1 6-6h10" /><path d="M8 20v-8a4 4 0 0 1 4-4h8" strokeDasharray="2 2" /></>);
export const IChamfer = I(<><path d="M4 20V10l6-6h10" /><path d="M7 11l4-4" strokeDasharray="2 2" /></>);
export const IShell = I(<><path d="M4 8l8-4 8 4v8l-8 4-8-4z" /><path d="M7 9.5l5 2.5 5-2.5V15l-5 2.5L7 15z" /></>);
export const IDraft = I(<><path d="M7 20l2-14h6l2 14z" /><path d="M5 20h14" /><path d="M12 6V3" strokeDasharray="1.5 1.5" /></>);
export const IHole = I(<><rect x="3" y="6" width="18" height="12" /><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3" strokeDasharray="1.5 1.5" /></>);
export const ILinear = I(<><rect x="3" y="9" width="5" height="6" /><rect x="10" y="9" width="5" height="6" opacity=".6" /><rect x="17" y="9" width="4" height="6" opacity=".35" /></>);
export const IPolar = I(<><circle cx="12" cy="12" r="7" strokeDasharray="2 2" /><rect x="10" y="3" width="4" height="4" /><rect x="17" y="10" width="4" height="4" /><rect x="10" y="17" width="4" height="4" /><rect x="3" y="10" width="4" height="4" /></>);
export const IMirror = I(<><path d="M12 3v18" strokeDasharray="2 2" /><path d="M4 7l5 5-5 5z" /><path d="M20 7l-5 5 5 5z" /></>);
// ---- shapes
export const IBox = I(<><path d="M4 8l8-4 8 4-8 4z" /><path d="M4 8v8l8 4 8-4V8M12 12v8" /></>);
export const ICylinder = I(<><ellipse cx="12" cy="6" rx="7" ry="2.5" /><path d="M5 6v12M19 6v12" /><path d="M5 18c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" /></>);
export const ISphere = I(<><circle cx="12" cy="12" r="8" /><ellipse cx="12" cy="12" rx="8" ry="3" /></>);
export const ICone = I(<><ellipse cx="12" cy="18" rx="7" ry="2.5" /><path d="M5 18L12 4l7 14" /></>);
export const ITube = I(<><ellipse cx="12" cy="6" rx="7" ry="2.5" /><ellipse cx="12" cy="6" rx="3.5" ry="1.2" /><path d="M5 6v12M19 6v12" /><path d="M5 18c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" /></>);
export const IImport = I(<><path d="M12 3v11M8 10l4 4 4-4" /><path d="M4 15v5h16v-5" /></>);
// ---- combine
export const IUnion = I(<><circle cx="9" cy="12" r="5" /><circle cx="15" cy="12" r="5" /></>);
export const ICut = I(<><circle cx="9" cy="12" r="5" /><circle cx="15" cy="12" r="5" strokeDasharray="2 2" /></>);
export const IIntersect = I(<><circle cx="9" cy="12" r="5" strokeDasharray="2 2" /><circle cx="15" cy="12" r="5" strokeDasharray="2 2" /><path d="M12 8a5 5 0 0 1 0 8a5 5 0 0 1 0-8z" fill="currentColor" fillOpacity=".35" /></>);
// ---- edit
export const IDuplicate = I(<><rect x="8" y="8" width="12" height="12" /><path d="M4 16V4h12" /></>);
export const IDelete = I(<><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></>);
export const IUndo = I(<><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>);
export const IRedo = I(<><path d="M15 14l5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></>);
// ---- assembly
export const IInsert = I(<><rect x="3" y="10" width="10" height="10" /><path d="M14 3h7v7h-7z" strokeDasharray="2 2" /><path d="M17 10v4h-4" /></>);
export const IJoint = I(<><rect x="3" y="13" width="18" height="7" /><circle cx="12" cy="13" r="2" /><path d="M12 11V4" /><path d="M8 4h8" /></>);
export const IExplode = I(<><rect x="9" y="9" width="6" height="6" /><path d="M4 4l3 3M20 4l-3 3M4 20l3-3M20 20l-3-3" /></>);
export const IPartsList = I(<><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h1M4 12h1M4 18h1" /></>);
// ---- output
export const IDrawing = I(<><rect x="3" y="4" width="18" height="16" /><path d="M3 16h18M14 16v4" /><rect x="6" y="7" width="5" height="5" /><path d="M14 8h4M14 11h4" /></>);
export const IExportStep = I(<><path d="M12 14V3M8 7l4-4 4 4" /><path d="M4 15v5h16v-5" /><path d="M7 18h3" /></>);
export const IExportStl = I(<><path d="M12 14V3M8 7l4-4 4 4" /><path d="M4 15v5h16v-5" /><path d="M14 18l2-1.5 2 1.5" /></>);
export const IPrint = I(<><path d="M5 4h14v4H5z" /><path d="M12 8v4" /><path d="M10 12h4l-2 3z" /><path d="M4 20h16M7 20v-2h10v2" /></>);
export const IToolpath = I(<><path d="M3 18h18" /><path d="M4 14h3v-4h4v4h3v-6h3v6h3" /><path d="M12 2v4" /></>);
export const IFit = I(<><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /><rect x="9" y="9" width="6" height="6" /></>);
export const IBack = I(<><path d="M10 6l-6 6 6 6" /><path d="M4 12h16" /></>);

// ---- Home quick-start templates
export const TCuttingBoard = I(<><rect x="3" y="6" width="16" height="12" rx="2" /><rect x="5.5" y="8.5" width="11" height="7" rx="1" strokeDasharray="1.5 1.5" /><circle cx="21" cy="12" r="1" /></>);
export const TCoaster = I(<><circle cx="12" cy="12" r="8" /><path d="M9 14l1.5-4 1.5 4M9.6 12.6h2.8M14 10v4h2" /></>);
export const TSign = I(<><rect x="3" y="6" width="18" height="11" /><path d="M7 10h10M7 13h6" /><path d="M12 6V3" /></>);
export const TTray = I(<><path d="M3 9h18l-2 9H5z" /><path d="M6 12h12" strokeDasharray="1.5 1.5" /></>);
export const TBox = I(<><path d="M4 9l8-4 8 4-8 4z" /><path d="M4 9v7l8 4 8-4V9" /><path d="M8 7l8 4" strokeDasharray="1.5 1.5" /></>);
export const TBracket = I(<><path d="M5 3v18h3V6h13V3z" /><path d="M8 13l7-7" /></>);
export const TGeneric = I(<><rect x="4" y="4" width="16" height="16" /><path d="M8 12h8M12 8v8" /></>);
export const IRecent = I(<><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></>);
export const IAllProjects = I(<><path d="M3 6h7l2 2h9v11H3z" /><path d="M3 10h18" /></>);

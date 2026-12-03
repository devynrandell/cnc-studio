// Photo -> vector outlines (grayscale, Otsu threshold, cleanup, boundary tracing, simplify) -> SVG / sketch paths.
import { Region, polyArea, type Polygon } from './geom'
import { blurK, closeMask, openMask, otsu, resize, toGray, traceMask, type Gray, type RGBA } from './image'
import type { SketchPath } from './templates'
import { EngineError } from './util'

export const COPYRIGHT_REMINDER = 'Only trace artwork you made or have permission to use. Brand logos and characters are usually copyrighted or trademarked.'

export class TraceError extends EngineError { constructor(m: string) { super(m, 'TraceError') } }

export interface TraceResult { polygons: Polygon[]; width_mm: number; height_mm: number; notes: string[]; threshold: number; reminder: string }

export function traceSvg(t: TraceResult, strokeOnly = false): string {
  const paths = t.polygons.map(p => {
    const d = [p.outer, ...p.holes].map(r => 'M' + r.map(([x, y]) => `${x.toFixed(2)},${(t.height_mm - y).toFixed(2)}`).join(' L') + ' Z').join(' ')
    return `<path d="${d}" fill-rule="evenodd" ` + (strokeOnly ? 'fill="none" stroke="black" stroke-width="0.5"' : 'fill="black"') + '/>'
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${t.width_mm.toFixed(1)}mm" height="${t.height_mm.toFixed(1)}mm" viewBox="0 0 ${t.width_mm.toFixed(2)} ${t.height_mm.toFixed(2)}">\n${paths.join('\n')}\n</svg>`
}

export const traceSketchPaths = (t: TraceResult): SketchPath[] =>
  t.polygons.flatMap(p => [p.outer, ...p.holes].map(r => ({ points: r.map(([x, y]) => [x, y] as [number, number]), closed: true })))

/** Fit an image so its longer side is at most maxDim pixels. */
export function limitSize(g: Gray, maxDim = 1200): Gray {
  if (Math.max(g.w, g.h) <= maxDim) return g
  const s = maxDim / Math.max(g.w, g.h)
  return resize(g, Math.max(1, Math.trunc(g.w * s)), Math.max(1, Math.trunc(g.h * s)))
}

export interface TraceOptions { target_mm?: number; invert?: boolean | null; threshold?: number | null; simplify_mm?: number; min_area_frac?: number; blur?: number }

export function traceImage(img: RGBA, o: TraceOptions = {}): TraceResult {
  const targetMm = o.target_mm ?? 150, simplifyMm = o.simplify_mm ?? 0.25, minAreaFrac = o.min_area_frac ?? 0.0004, blur = o.blur ?? 5
  const gray = limitSize(toGray(img))
  const { w, h } = gray
  if (w < 16 || h < 16) throw new TraceError('That picture is too small to trace.')
  const g = blur > 1 ? blurK(gray, blur | 1) : gray
  const t = o.threshold ?? otsu(g.data)
  let bin = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) bin[i] = g.data[i]! <= t ? 1 : 0 // THRESH_BINARY_INV: dark is the subject
  const notes: string[] = []
  let frac = 0
  for (const v of bin) frac += v
  frac /= w * h
  const invert = o.invert ?? frac > 0.5
  if (invert) { for (let i = 0; i < bin.length; i++) bin[i] = bin[i] ? 0 : 1; notes.push('The picture looked light-on-dark, so I flipped it.') }
  bin = closeMask(openMask(bin, w, h), w, h) as typeof bin
  let fg = 0
  for (const v of bin) fg += v
  fg /= w * h
  if (fg < 0.0005 || fg > 0.98) throw new TraceError("I couldn't find a clear shape in that picture. Try a darker drawing on plain white paper with good light.")
  const scale = targetMm / Math.max(w, h)
  const minArea = minAreaFrac * w * h * scale * scale
  const region = Region.fromRingsEvenOdd(traceMask(bin, w, h).map(r => r.map(([x, y]) => [x * scale, y * scale] as [number, number])))
  let polys: Polygon[] = []
  for (const p of region.polygons()) {
    if (Math.abs(polyArea({ outer: p.outer, holes: [] })) < minArea) continue
    const holes = p.holes.filter(hh => polyArea({ outer: hh, holes: [] }) >= minArea * 0.5 && hh.length >= 4)
    const simplified = Region.fromPolygon(p.outer, holes).simplify(simplifyMm)
    for (const q of simplified.polygons()) if (polyArea(q) > 1) polys.push(q)
  }
  if (!polys.length) throw new TraceError("I couldn't find a clear shape in that picture.")
  polys.sort((a, b) => polyArea(b) - polyArea(a))
  if (polys.length > 400) { polys = polys.slice(0, 400); notes.push('The picture was very detailed; I kept the 400 biggest shapes.') }
  return { polygons: polys, width_mm: w * scale, height_mm: h * scale, notes, threshold: t, reminder: COPYRIGHT_REMINDER }
}

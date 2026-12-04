// Technical drawings (like FreeCAD's TechDraw): hidden-line views of a part laid out on a sheet in third- or first-angle
// projection, with overall dimensions, hole callouts and a title block — rendered to SVG, PDF and DXF.
// The views (as SVG path data) come from the 3D kernel; everything here is plain geometry.

export type ViewName = 'front' | 'top' | 'right' | 'iso'
/** One projected view: SVG path strings in view coordinates (x right, y up, millimetres). */
export interface ViewPaths { name: ViewName; visible: string[]; hidden: string[]; /** path y points down the page (SVG style): flipped when read */ yDown?: boolean }
export type SheetSize = 'A4' | 'A3' | 'Letter' | 'Tabloid'
export const SHEETS: Record<SheetSize, [number, number]> = { A4: [297, 210], A3: [420, 297], Letter: [279.4, 215.9], Tabloid: [431.8, 279.4] }
export interface DrawingSettings {
  sheet: SheetSize; projection: 'third' | 'first'; views: ViewName[]; hidden: boolean; dimensions: boolean
  /** 'auto' or a ratio such as 0.5 (1:2) */ scale: 'auto' | number
  title: string; material: string; drawn_by: string; notes: string
  /** print the parts list on the sheet */ bom?: boolean
}
export const DEFAULT_DRAWING: DrawingSettings = { sheet: 'A4', projection: 'third', views: ['front', 'top', 'right', 'iso'], hidden: true, dimensions: true, scale: 'auto', title: '', material: '', drawn_by: '', notes: '' }

export type Pt = [number, number]
export type LineStyle = 'visible' | 'hidden' | 'thin' | 'border'
export interface SheetLine { pts: Pt[]; style: LineStyle; closed?: boolean }
export interface SheetText { x: number; y: number; size: number; text: string; anchor: 'start' | 'middle' | 'end'; bold?: boolean; rotate?: 90 }
export interface Sheet { w: number; h: number; lines: SheetLine[]; texts: SheetText[]; scale: number; scaleLabel: string }

// ------------------------------------------------------------------------------------------------ SVG path -> polylines
/** Flatten SVG path data (M L H V A C Q Z, absolute or relative) into polylines. */
export function parsePath(d: string): Pt[][] {
  const toks = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? []
  const out: Pt[][] = []
  let cur: Pt[] = [], x = 0, y = 0, sx = 0, sy = 0, i = 0, cmd = ''
  const num = () => parseFloat(toks[i++]!)
  const push = (p: Pt) => { cur.push(p); x = p[0]; y = p[1] }
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i]!)) cmd = toks[i++]!
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase()
    const ox = rel ? x : 0, oy = rel ? y : 0
    if (C === 'M') { if (cur.length > 1) out.push(cur); cur = []; const p: Pt = [num() + ox, num() + oy]; push(p); sx = p[0]; sy = p[1]; cmd = rel ? 'l' : 'L' }
    else if (C === 'L') push([num() + ox, num() + oy])
    else if (C === 'H') push([num() + ox, y])
    else if (C === 'V') push([x, num() + oy])
    else if (C === 'Z') { push([sx, sy]); if (cur.length > 1) out.push(cur); cur = [[sx, sy]]; if (i < toks.length && !/[a-zA-Z]/.test(toks[i]!)) i++ }
    else if (C === 'C' || C === 'Q') {
      const n = C === 'C' ? 3 : 2, ps: Pt[] = [[x, y]]
      for (let k = 0; k < n; k++) ps.push([num() + ox, num() + oy])
      for (let t = 1; t <= 12; t++) {
        const u = t / 12
        const p: Pt = n === 3
          ? [0, 1].map(j => (1 - u) ** 3 * ps[0]![j]! + 3 * (1 - u) ** 2 * u * ps[1]![j]! + 3 * (1 - u) * u * u * ps[2]![j]! + u ** 3 * ps[3]![j]!) as Pt
          : [0, 1].map(j => (1 - u) ** 2 * ps[0]![j]! + 2 * (1 - u) * u * ps[1]![j]! + u * u * ps[2]![j]!) as Pt
        cur.push(p)
      }
      x = cur[cur.length - 1]![0]; y = cur[cur.length - 1]![1]
    } else if (C === 'A') {
      const rx0 = num(), ry0 = num(), rot = (num() * Math.PI) / 180, large = num(), sweep = num(), ex = num() + ox, ey = num() + oy
      cur.push(...arcPoints(x, y, rx0, ry0, rot, !!large, !!sweep, ex, ey)); x = ex; y = ey
    } else i++
  }
  if (cur.length > 1) out.push(cur)
  return out
}
/** SVG elliptical arc (endpoint form) as points, excluding the start. */
function arcPoints(x1: number, y1: number, rx: number, ry: number, phi: number, large: boolean, sweep: boolean, x2: number, y2: number): Pt[] {
  if (rx === 0 || ry === 0) return [[x2, y2]]
  rx = Math.abs(rx); ry = Math.abs(ry)
  const c = Math.cos(phi), s = Math.sin(phi)
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, x1p = c * dx + s * dy, y1p = -s * dx + c * dy
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam) }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p, den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
  let k = Math.sqrt(Math.max(0, num / den)); if (large === sweep) k = -k
  const cxp = (k * rx * y1p) / ry, cyp = (-k * ry * x1p) / rx
  const cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
  if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI
  const n = Math.max(4, Math.ceil((Math.abs(dt) / (2 * Math.PI)) * 64))
  const out: Pt[] = []
  for (let i = 1; i <= n; i++) { const t = t1 + (dt * i) / n; out.push([cx + rx * Math.cos(t) * c - ry * Math.sin(t) * s, cy + rx * Math.cos(t) * s + ry * Math.sin(t) * c]) }
  out[out.length - 1] = [x2, y2]
  return out
}

interface View { name: ViewName; vis: Pt[][]; hid: Pt[][]; b: [number, number, number, number] }
function viewOf(v: ViewPaths): View {
  const flip = (pl: Pt[]) => (v.yDown ? pl.map(([x, y]) => [x, -y] as Pt) : pl)
  const vis = v.visible.flatMap(parsePath).map(flip), hid = v.hidden.flatMap(parsePath).map(flip)
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const pl of vis) for (const [x, y] of pl) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  if (!isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 1 }
  return { name: v.name, vis, hid, b: [x0, y0, x1, y1] }
}
/** Closed polylines that are circles: [cx, cy, r]. */
function circlesIn(polys: Pt[][]): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const p of polys) {
    if (p.length < 12 || Math.hypot(p[0]![0] - p[p.length - 1]![0], p[0]![1] - p[p.length - 1]![1]) > 1e-3) continue
    const xs = p.map(q => q[0]), ys = p.map(q => q[1])
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2
    const rs = p.map(([x, y]) => Math.hypot(x - cx, y - cy)), r = rs.reduce((a, b) => a + b, 0) / rs.length
    if (r > 0.05 && rs.every(q => Math.abs(q - r) < Math.max(0.01, r * 0.01)) && !out.some(([ax, ay, ar]) => Math.hypot(ax - cx, ay - cy) < 1e-3 && Math.abs(ar - r) < 1e-3)) out.push([cx, cy, r])
  }
  return out
}

const fmt = (v: number) => (Math.round(v * 100) / 100).toString()
const STD_SCALES = [10, 5, 4, 2, 1, 1 / 2, 1 / 2.5, 1 / 4, 1 / 5, 1 / 10, 1 / 20, 1 / 25, 1 / 50, 1 / 100, 1 / 200]
export const scaleLabel = (s: number) => (s >= 1 ? `${fmt(s)}:1` : `1:${fmt(1 / s)}`)

// ------------------------------------------------------------------------------------------------ layout
export function composeSheet(paths: ViewPaths[], st: DrawingSettings, date = new Date(), bom: import('./assembly').BomRow[] = []): Sheet {
  const [W, H] = SHEETS[st.sheet]
  const lines: SheetLine[] = [], texts: SheetText[] = []
  const m = 10, tbW = Math.min(170, W - 2 * m), tbH = 28, g = 22
  const views = new Map(paths.filter(p => st.views.includes(p.name)).map(p => [p.name, viewOf(p)]))
  const size = (n: ViewName): [number, number] => { const v = views.get(n); return v ? [v.b[2] - v.b[0], v.b[3] - v.b[1]] : [0, 0] }
  const [fw, fh] = size('front'), [tw, th] = size('top'), [rw, rh] = size('right'), [iw, ih] = size('iso')
  const colA = Math.max(fw, tw), colB = Math.max(rw, iw), rowA = Math.max(fh, rh), rowB = Math.max(th, ih)
  const nCols = (colA > 0 ? 1 : 0) + (colB > 0 ? 1 : 0), nRows = (rowA > 0 ? 1 : 0) + (rowB > 0 ? 1 : 0)
  const bomRows = st.bom && bom.length ? Math.min(14, bom.length) : 0
  const bomH = bomRows ? (bomRows + 1) * 5 + 4 : 0
  const availW = W - 2 * m - (nCols + 1) * g, availH = H - 2 * m - tbH - 4 - bomH - (nRows + 1) * g
  const fit = Math.min(availW / Math.max(colA + colB, 1e-6), availH / Math.max(rowA + rowB, 1e-6))
  const s = st.scale === 'auto' ? (STD_SCALES.find(k => k <= fit) ?? STD_SCALES[STD_SCALES.length - 1]!) : st.scale
  // sheet border and title block
  lines.push({ pts: [[m, m], [W - m, m], [W - m, H - m], [m, H - m]], closed: true, style: 'border' })
  const tx = W - m - tbW, ty = m
  lines.push({ pts: [[tx, ty], [W - m, ty], [W - m, ty + tbH], [tx, ty + tbH]], closed: true, style: 'border' })
  for (const yy of [ty + tbH / 2]) lines.push({ pts: [[tx, yy], [W - m, yy]], style: 'thin' })
  const c1 = tx + tbW * 0.5, c2 = tx + tbW * 0.75
  lines.push({ pts: [[c1, ty], [c1, ty + tbH]], style: 'thin' }, { pts: [[c2, ty], [c2, ty + tbH]], style: 'thin' })
  const cell = (x: number, y: number, label: string, value: string, big = false) => {
    texts.push({ x: x + 2, y: y + tbH / 2 - 4, size: 2.2, text: label.toUpperCase(), anchor: 'start' })
    texts.push({ x: x + 2, y: y + 3, size: big ? 4.5 : 3.2, text: value, anchor: 'start', bold: big })
  }
  cell(tx, ty + tbH / 2, 'Title', st.title || 'Part', true)
  cell(c1, ty + tbH / 2, 'Scale', scaleLabel(s))
  cell(c2, ty + tbH / 2, 'Units', 'mm')
  cell(tx, ty, 'Material', st.material || '—')
  cell(c1, ty, 'Drawn by', st.drawn_by || 'CNC Studio')
  cell(c2, ty, 'Date', date.toISOString().slice(0, 10))
  texts.push({ x: tx - 3, y: ty + 3, size: 2.5, text: `${st.projection === 'third' ? 'Third' : 'First'}-angle projection · ${st.sheet}`, anchor: 'end' })
  if (st.notes.trim()) st.notes.trim().split('\n').slice(0, 6).forEach((ln, i) => texts.push({ x: m + 4, y: m + 4 + (5 - i) * 4.2, size: 3, text: i === 0 ? `NOTES: ${ln}` : ln, anchor: 'start' }))

  // parts list above the title block
  if (bomRows) {
    const rows = bom.slice(0, 14), rh = 5, cols = [12, Math.max(40, tbW - 12 - 12 - 46), 12, 46], x0 = W - m - cols.reduce((a, b) => a + b, 0)
    const yTop = ty + tbH + 2 + (rows.length + 1) * rh
    const all = [{ item: 'ITEM', name: 'PART', qty: 'QTY', size: 'SIZE (mm)' }, ...rows.map(r => ({ item: String(r.item), name: r.name.slice(0, 34), qty: String(r.qty), size: r.size.map(fmt).join(' x ') }))]
    all.forEach((r, i) => {
      const y = yTop - (i + 1) * rh
      lines.push({ pts: [[x0, y], [W - m, y]], style: i === 0 ? 'border' : 'thin' })
      let x = x0
      ;[r.item, r.name, r.qty, r.size].forEach((t, j) => { texts.push({ x: x + 1.5, y: y + 1.4, size: 2.6, text: t, anchor: 'start', bold: i === 0 }); x += cols[j]! })
    })
    lines.push({ pts: [[x0, yTop], [W - m, yTop], [W - m, ty + tbH + 2], [x0, ty + tbH + 2]], closed: true, style: 'border' })
    let x = x0; for (const c of cols.slice(0, -1)) { x += c; lines.push({ pts: [[x, yTop], [x, ty + tbH + 2]], style: 'thin' }) }
    if (bom.length > rows.length) texts.push({ x: x0, y: yTop + 1.5, size: 2.4, text: `+ ${bom.length - rows.length} more parts — see the CSV`, anchor: 'start' })
  }

  // view origins (lower-left of each view's box), third angle: top above front, right view to the right of front
  const baseY = m + tbH + 4 + bomH + g
  const colAx = m + g, colBx = colAx + colA * s + g
  const rowAy = baseY, rowBy = rowAy + rowA * s + g
  const first = st.projection === 'first'
  const pos: Partial<Record<ViewName, [number, number]>> = {
    front: [colAx, first ? rowBy : rowAy], top: [colAx, first ? rowAy : rowBy],
    right: first ? [colAx, rowAy] : [colBx, rowAy], iso: [colBx, rowBy],
  }
  if (first && views.has('right')) { pos.front = [colBx, rowBy]; pos.top = [colBx, rowAy]; pos.right = [colAx, rowBy]; pos.iso = [colAx, rowAy] }
  const place = (v: View, [ox, oy]: [number, number]) => (p: Pt): Pt => [ox + (p[0] - v.b[0]) * s, oy + (p[1] - v.b[1]) * s]
  for (const [n, v] of views) {
    const f = place(v, pos[n]!)
    if (st.hidden && n !== 'iso') for (const pl of v.hid) lines.push({ pts: pl.map(f), style: 'hidden' })
    for (const pl of v.vis) lines.push({ pts: pl.map(f), style: 'visible' })
    const [x0, y0] = f([v.b[0], v.b[1]]), [x1, y1] = f([v.b[2], v.b[3]])
    texts.push({ x: (x0 + x1) / 2, y: (n === 'iso' ? y0 : y0) - (st.dimensions && n !== 'iso' ? 16 : 6), size: 2.8, text: n === 'iso' ? 'ISOMETRIC' : n.toUpperCase(), anchor: 'middle', bold: true })
    if (!st.dimensions || n === 'iso') continue
    // overall size: width below, height to the left
    hDim(lines, texts, x0, x1, y0, y0 - 8, fmt(v.b[2] - v.b[0]))
    vDim(lines, texts, y0, y1, x0, x0 - 8, fmt(v.b[3] - v.b[1]))
    // holes: one callout per size
    const circles = circlesIn(v.vis)
    const bySize = new Map<string, [number, number, number][]>()
    for (const c of circles) { const k = fmt(c[2] * 2); bySize.set(k, [...(bySize.get(k) ?? []), c]) }
    for (const [d, cs] of bySize) {
      const [cx, cy, r] = cs[0]!
      const [px, py] = f([cx, cy]), rr = r * s, a = Math.PI / 4
      const ex = px + rr * Math.cos(a), ey = py + rr * Math.sin(a), lx = ex + 8, ly = ey + 8
      lines.push({ pts: [[ex, ey], [lx, ly], [lx + 14, ly]], style: 'thin' })
      arrow(lines, [lx, ly], [ex, ey])
      texts.push({ x: lx + 1, y: ly + 1, size: 3, text: `${cs.length > 1 ? `${cs.length}x ` : ''}Ø${d}`, anchor: 'start' })
      for (const c of cs) { const [qx, qy] = f([c[0], c[1]]); lines.push({ pts: [[qx - c[2] * s - 1.5, qy], [qx + c[2] * s + 1.5, qy]], style: 'thin' }, { pts: [[qx, qy - c[2] * s - 1.5], [qx, qy + c[2] * s + 1.5]], style: 'thin' }) }
    }
  }
  return { w: W, h: H, lines, texts, scale: s, scaleLabel: scaleLabel(s) }
}

function arrow(lines: SheetLine[], from: Pt, tip: Pt) {
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]), L = 2.5, w = 0.45
  lines.push({ pts: [[tip[0] - L * Math.cos(a - w), tip[1] - L * Math.sin(a - w)], tip, [tip[0] - L * Math.cos(a + w), tip[1] - L * Math.sin(a + w)]], style: 'thin' })
}
function hDim(lines: SheetLine[], texts: SheetText[], x0: number, x1: number, yObj: number, y: number, label: string) {
  lines.push({ pts: [[x0, yObj - 1], [x0, y - 1.5]], style: 'thin' }, { pts: [[x1, yObj - 1], [x1, y - 1.5]], style: 'thin' }, { pts: [[x0, y], [x1, y]], style: 'thin' })
  arrow(lines, [(x0 + x1) / 2, y], [x0, y]); arrow(lines, [(x0 + x1) / 2, y], [x1, y])
  texts.push({ x: (x0 + x1) / 2, y: y + 1, size: 3, text: label, anchor: 'middle' })
}
function vDim(lines: SheetLine[], texts: SheetText[], y0: number, y1: number, xObj: number, x: number, label: string) {
  lines.push({ pts: [[xObj - 1, y0], [x - 1.5, y0]], style: 'thin' }, { pts: [[xObj - 1, y1], [x - 1.5, y1]], style: 'thin' }, { pts: [[x, y0], [x, y1]], style: 'thin' })
  arrow(lines, [x, (y0 + y1) / 2], [x, y0]); arrow(lines, [x, (y0 + y1) / 2], [x, y1])
  texts.push({ x: x - 1, y: (y0 + y1) / 2, size: 3, text: label, anchor: 'middle', rotate: 90 })
}

// ------------------------------------------------------------------------------------------------ output
const WIDTH: Record<LineStyle, number> = { visible: 0.5, hidden: 0.3, thin: 0.25, border: 0.6 }
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function sheetSvg(sh: Sheet, opts: { background?: string } = {}): string {
  const Y = (y: number) => (sh.h - y).toFixed(3)
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${sh.w}mm" height="${sh.h}mm" viewBox="0 0 ${sh.w} ${sh.h}" font-family="Helvetica, Arial, sans-serif">`]
  out.push(`<rect width="${sh.w}" height="${sh.h}" fill="${opts.background ?? '#ffffff'}"/>`)
  for (const l of sh.lines) {
    const d = l.pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(3)} ${Y(p[1])}`).join('') + (l.closed ? 'Z' : '')
    out.push(`<path d="${d}" fill="none" stroke="#000" stroke-width="${WIDTH[l.style]}" stroke-linejoin="round" stroke-linecap="round"${l.style === 'hidden' ? ' stroke-dasharray="1.6 0.9"' : ''}/>`)
  }
  for (const t of sh.texts) {
    const tr = t.rotate ? ` transform="rotate(-90 ${t.x.toFixed(3)} ${Y(t.y)})"` : ''
    out.push(`<text x="${t.x.toFixed(3)}" y="${Y(t.y)}" font-size="${t.size}" text-anchor="${t.anchor}"${t.bold ? ' font-weight="bold"' : ''}${tr}>${esc(t.text)}</text>`)
  }
  out.push('</svg>')
  return out.join('\n')
}

/** A one-page vector PDF (Helvetica; Ø × ° are in its WinAnsi set). */
export function sheetPdf(sh: Sheet): Uint8Array {
  const k = 72 / 25.4, f = (v: number) => (v * k).toFixed(2)
  const winAnsi = (t: string) => [...t].map(ch => {
    const c = ch.charCodeAt(0)
    if (ch === '(' || ch === ')' || ch === '\\') return '\\' + ch
    if (c < 128) return ch
    const map: Record<string, number> = { 'Ø': 0xd8, '×': 0xd7, '°': 0xb0, '—': 0x97, '·': 0xb7, 'ø': 0xf8, '±': 0xb1, '²': 0xb2, '³': 0xb3, 'µ': 0xb5, '½': 0xbd, '¼': 0xbc, '¾': 0xbe }
    return map[ch] ? '\\' + map[ch]!.toString(8).padStart(3, '0') : '?'
  }).join('')
  const width = (t: SheetText) => t.text.length * t.size * 0.55
  const cs: string[] = ['1 J 1 j']
  for (const l of sh.lines) {
    cs.push(`${(WIDTH[l.style] * k).toFixed(2)} w ${l.style === 'hidden' ? `[${f(1.6)} ${f(0.9)}] 0 d` : '[] 0 d'}`)
    cs.push(l.pts.map((p, i) => `${f(p[0])} ${f(p[1])} ${i ? 'l' : 'm'}`).join(' ') + (l.closed ? ' h S' : ' S'))
  }
  for (const t of sh.texts) {
    const dx = t.anchor === 'middle' ? -width(t) / 2 : t.anchor === 'end' ? -width(t) : 0
    const font = t.bold ? '/F2' : '/F1'
    if (t.rotate) cs.push(`BT ${font} ${f(t.size)} Tf 0 1 -1 0 ${f(t.x)} ${f(t.y + dx)} Tm (${winAnsi(t.text)}) Tj ET`)
    else cs.push(`BT ${font} ${f(t.size)} Tf ${f(t.x + dx)} ${f(t.y)} Td (${winAnsi(t.text)}) Tj ET`)
  }
  const content = cs.join('\n')
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(sh.w)} ${f(sh.h)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ]
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = pdf.length
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Uint8Array.from(pdf, c => c.charCodeAt(0) & 0xff)
}

/** DXF R12 (mm): layers VISIBLE, HIDDEN (dashed), THIN, BORDER and TEXT. */
export function sheetDxf(sh: Sheet): string {
  const o: string[] = []
  const p = (...kv: (string | number)[]) => { for (const x of kv) o.push(String(x)) }
  p(0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 9, '$MEASUREMENT', 70, 1, 0, 'ENDSEC')
  p(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 2,
    0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0,
    0, 'LTYPE', 2, 'DASHED', 70, 0, 3, 'Dashed', 72, 65, 73, 2, 40, 2.5, 49, 1.6, 49, -0.9, 0, 'ENDTAB')
  p(0, 'TABLE', 2, 'LAYER', 70, 5)
  for (const [n, lt, col] of [['VISIBLE', 'CONTINUOUS', 7], ['HIDDEN', 'DASHED', 8], ['THIN', 'CONTINUOUS', 3], ['BORDER', 'CONTINUOUS', 7], ['TEXT', 'CONTINUOUS', 3]] as const) p(0, 'LAYER', 2, n, 70, 0, 62, col, 6, lt)
  p(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES')
  for (const l of sh.lines) {
    const pts = l.closed ? [...l.pts, l.pts[0]!] : l.pts
    for (let i = 1; i < pts.length; i++) p(0, 'LINE', 8, l.style.toUpperCase(), 10, pts[i - 1]![0].toFixed(4), 20, pts[i - 1]![1].toFixed(4), 30, 0, 11, pts[i]![0].toFixed(4), 21, pts[i]![1].toFixed(4), 31, 0)
  }
  for (const t of sh.texts) {
    const h = t.anchor === 'middle' ? 1 : t.anchor === 'end' ? 2 : 0
    p(0, 'TEXT', 8, 'TEXT', 10, t.x.toFixed(4), 20, t.y.toFixed(4), 30, 0, 40, t.size, 1, t.text.replace(/Ø/g, '%%c'))
    if (t.rotate) p(50, 90)
    if (h) p(72, h, 11, t.x.toFixed(4), 21, t.y.toFixed(4), 31, 0)
  }
  p(0, 'ENDSEC', 0, 'EOF')
  return o.join('\n') + '\n'
}

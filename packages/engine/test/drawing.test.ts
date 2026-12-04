import { beforeAll, expect, test } from 'bun:test'
import * as replicad from 'replicad'
import { emptyDoc, type Doc3D, type Vec3 } from '../src/cad3d/doc'
import { composeSheet, DEFAULT_DRAWING, parsePath, sheetDxf, sheetPdf, sheetSvg } from '../src/cad3d/drawing'
import { initKernel, projectDoc } from '../src/cad3d/kernel'

beforeAll(async () => {
  const dir = new URL('../node_modules/replicad-opencascadejs/dist/', import.meta.url)
  await initKernel(replicad, (await import(new URL('replicad_single.js', dir).pathname)).default, new URL('replicad_single.wasm', dir).pathname)
}, 60000)
const P = (at: Vec3) => ({ at, rot: [0, 0, 0] as Vec3 })
const plate = (): Doc3D => ({ ...emptyDoc(), features: [
  { id: 'b', name: 'Plate', type: 'primitive', prim: { kind: 'box', size: [120, 80, 10] }, place: P([0, 0, 0]) },
  { id: 'c1', name: 'H1', type: 'primitive', prim: { kind: 'cylinder', r: 5, h: 30 }, place: P([20, 20, -5]) },
  { id: 'c2', name: 'H2', type: 'primitive', prim: { kind: 'cylinder', r: 5, h: 30 }, place: P([100, 20, -5]) },
  { id: 'c3', name: 'Big', type: 'primitive', prim: { kind: 'cylinder', r: 15, h: 30 }, place: P([60, 50, -5]) },
  { id: 'k', name: 'Holes', type: 'boolean', op: 'cut', target: 'b', tools: ['c1', 'c2', 'c3'] },
] })

test('parse SVG paths, including arcs, back into points', () => {
  const [circle] = parsePath('M 25 15 A 5 5 0 0 1 15 15 A 5 5 0 0 1 25 15 Z')
  expect(circle!.every(([x, y]) => Math.abs(Math.hypot(x - 20, y - 15) - 5) < 1e-6)).toBe(true)
  expect(parsePath('M0 0 L10 0 l0 5 h-10 Z')[0]).toEqual([[0, 0], [10, 0], [10, 5], [0, 5], [0, 0]])
})

test('a drawing of a plate: views laid out third-angle, dimensions, hole callouts, three file formats', async () => {
  const views = await projectDoc(plate())
  expect(views.map(v => v.name)).toEqual(['front', 'top', 'right', 'iso'])
  const sh = composeSheet(views, { ...DEFAULT_DRAWING, title: 'Base plate', material: '6061' }, new Date('2026-12-04'))
  expect(sh.scaleLabel).toBe('1:2')
  expect(composeSheet(views, { ...DEFAULT_DRAWING, sheet: 'A3' }).scaleLabel).toBe('1:1')
  const t = sh.texts.map(x => x.text)
  for (const want of ['120', '80', '10', '2x Ø10', 'Ø30', 'Base plate', '1:2', 'FRONT', 'TOP', 'RIGHT', 'ISOMETRIC', '2026-12-04']) expect(t).toContain(want)
  // third angle: the top view sits above the front view, the right view to its right
  const label = (n: string) => sh.texts.find(x => x.text === n)!
  expect(label('TOP').y).toBeGreaterThan(label('FRONT').y)
  expect(label('RIGHT').x).toBeGreaterThan(label('FRONT').x)
  expect(sh.lines.some(l => l.style === 'hidden')).toBe(true)          // the holes show as hidden lines in the front view
  const first = composeSheet(views, { ...DEFAULT_DRAWING, projection: 'first' })
  expect(first.texts.find(x => x.text === 'TOP')!.y).toBeLessThan(first.texts.find(x => x.text === 'FRONT')!.y)
  // everything inside the sheet border
  for (const l of sh.lines) for (const [x, y] of l.pts) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(sh.w); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(sh.h) }
  const svg = sheetSvg(sh)
  expect(svg.startsWith('<svg')).toBe(true); expect(svg).toContain('stroke-dasharray')
  const pdf = new TextDecoder('latin1').decode(sheetPdf(sh))
  expect(pdf.startsWith('%PDF-1.4')).toBe(true); expect(pdf).toContain('/BaseFont /Helvetica'); expect(pdf.trim().endsWith('%%EOF')).toBe(true)
  const xref = +pdf.match(/startxref\n(\d+)/)![1]!
  expect(pdf.slice(xref, xref + 4)).toBe('xref')
  const dxf = sheetDxf(sh)
  expect(dxf).toContain('DASHED'); expect(dxf).toContain('%%c10'); expect(dxf.trim().endsWith('EOF')).toBe(true)
  // a big part gets scaled down to fit an A4 sheet
  const big = plate(); (big.features[0] as any).prim.size = [900, 500, 40]
  expect(composeSheet(await projectDoc(big), DEFAULT_DRAWING).scale).toBeLessThan(0.25)
}, 60000)

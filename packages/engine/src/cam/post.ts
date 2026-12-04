// GRBL / FluidNC post processor: Moves -> G-code text (one file per tool), and conversion to other controllers.
import type { FeedsSpeeds } from '../feeds'
import type { MachineProfile, Material, Tool } from '../library'
import { fx } from '../util'
import type { Move } from './toolpath'
import { pmod } from './toolpath'

export function fmt(v: number): string {
  let s = fx(v, 3)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s === '-0' || s === '' ? '0' : s
}

export const cleanComment = (t: string) => t.replace(/[()\r\n;]/g, ' ').trim()

/** [total seconds, cutting length mm, rapid length mm]. Accel/decel handled with a flat 12% allowance. */
export function moveTimeS(moves: Move[], machine: MachineProfile, start: [number, number, number] = [0, 0, 10]): [number, number, number] {
  let [x, y, z] = start
  let t = 0, cutLen = 0, rapLen = 0
  for (const m of moves) {
    if (m.kind === 'comment') continue
    if (m.kind === 'dwell') { t += m.x; continue }
    let L: number
    if (m.kind === 'arc') {
      const cx = x + m.i, cy = y + m.j
      const r = Math.hypot(m.i, m.j)
      const a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(m.y - cy, m.x - cx)
      const d = m.cw ? -(pmod(a0 - a1, 2 * Math.PI) || 2 * Math.PI) : (pmod(a1 - a0, 2 * Math.PI) || 2 * Math.PI)
      L = Math.hypot(Math.abs(d) * r, m.z - z)
    } else L = Math.hypot(m.x - x, m.y - y, m.z - z)
    if (m.kind === 'rapid') { rapLen += L; t += (L / machine.rapid_mm_min) * 60 }
    else { cutLen += L; t += (L / Math.max(m.feed || 1, 1)) * 60 }
    x = m.x; y = m.y; z = m.z
  }
  return [t * 1.12, cutLen, rapLen]
}

export interface PostArgs {
  title: string; tool: Tool; fs: FeedsSpeeds; material: Material; machine: MachineProfile
  stock: [number, number, number]; index: number; count: number; ops: string[]; estS: number; nextTool?: string | null
}

export function postGrbl(moves: Move[], a: PostArgs): string {
  const out: string[] = []
  const add = (l: string) => out.push(l)
  const { tool, fs, material, machine, stock } = a
  add(`( ${cleanComment(a.title)} )`)
  add(`( FILE ${a.index} OF ${a.count} - one file per tool: stop, change the bit, re-zero Z, then run the next file )`)
  add(`( TOOL: ${cleanComment(tool.name)}  D=${fmt(tool.diameter)} mm  flutes=${tool.flutes}  flute length=${fmt(tool.flute_length)} mm  stickout=${fmt(tool.stickout)} mm )`)
  add(`( MATERIAL: ${cleanComment(material.name)}  S=${fs.rpm}  F=${fmt(fs.feed)}  plunge=${fmt(fs.plunge)}  DOC=${fmt(fs.doc)}  stepover=${fmt(fs.stepover)}  chipload=${fx(fs.chip_load_mm, 4)} mm/tooth )`)
  add('( ZERO: X0 Y0 = lower-left corner of stock seen from above, Z0 = TOP surface of stock )')
  add(`( STOCK: ${fmt(stock[0])} x ${fmt(stock[1])} x ${fmt(stock[2])} mm )`)
  add(`( ESTIMATE: ${Math.floor(a.estS / 60)} min ${Math.floor(pmod(a.estS, 60))} s )`)
  for (const o of a.ops) add(`( OP: ${cleanComment(o)} )`)
  add('G21 G90 G17 G94')
  add('G54')
  add(`G0 Z${fmt(machine.clearance_z)}`)
  add(`M3 S${fs.rpm}`)
  add(`G4 P${machine.spindle_wait_s}`)
  let mode: number | null = null
  let feed: number | null = null
  let px: number | null = null, py: number | null = null, pz: number | null = machine.clearance_z
  const axes = (m: Move, forceXY = false) => {
    const w: string[] = []
    if (forceXY || px === null || Math.abs(m.x - px) > 1e-6) w.push(`X${fmt(m.x)}`)
    if (forceXY || py === null || Math.abs(m.y - py) > 1e-6) w.push(`Y${fmt(m.y)}`)
    if (pz === null || Math.abs(m.z - pz) > 1e-6) w.push(`Z${fmt(m.z)}`)
    px = m.x; py = m.y; pz = m.z
    return w.join(' ')
  }
  for (const m of moves) {
    if (m.kind === 'comment') { add(`( ${cleanComment(m.text)} )`); continue }
    let words: string[] = []
    if (m.kind === 'rapid') {
      const ax = axes(m)
      if (!ax) continue
      words = (mode !== 0 ? ['G0'] : []).concat([ax]); mode = 0
    } else if (m.kind === 'line') {
      const ax = axes(m)
      if (!ax) continue
      words = (mode !== 1 ? ['G1'] : []).concat([ax]); mode = 1
    } else if (m.kind === 'arc') {
      words = [m.cw ? 'G2' : 'G3', axes(m, true), `I${fmt(m.i)} J${fmt(m.j)}`]
      mode = m.cw ? 2 : 3
    }
    if (m.kind !== 'rapid' && m.feed !== null && m.feed !== feed) { words.push(`F${fmt(m.feed)}`); feed = m.feed }
    add(words.join(' '))
  }
  add(`G0 Z${fmt(machine.clearance_z)}`)
  add('M5')
  add('G0 X0 Y0')
  if (a.nextTool) add(`( NEXT: change to ${cleanComment(a.nextTool)}, re-zero Z, then run the next file )`)
  add('M30')
  return out.filter(l => l).join('\n') + '\n'
}

/** Controllers the same toolpaths can be written for. */
export const POSTS: Record<string, string> = {
  grbl: 'GRBL / FluidNC / grblHAL', linuxcnc: 'LinuxCNC / Tormach PathPilot', mach3: 'Mach3 / Mach4', uccnc: 'UCCNC',
  masso: 'MASSO', centroid: 'Centroid Acorn / CNC12', buildbotics: 'Buildbotics / Onefinity', fanuc: 'Fanuc / Haas',
}
const DIALECT: Record<string, { ext: string; toolChange: boolean; percent: boolean; blend?: string; upper?: boolean; lineNumbers?: boolean; program?: boolean }> = {
  grbl: { ext: 'nc', toolChange: false, percent: false },
  linuxcnc: { ext: 'ngc', toolChange: true, percent: true, blend: 'G64 P0.02' },
  mach3: { ext: 'tap', toolChange: true, percent: false },
  uccnc: { ext: 'tap', toolChange: true, percent: false },
  masso: { ext: 'nc', toolChange: true, percent: false },
  centroid: { ext: 'nc', toolChange: true, percent: false },
  buildbotics: { ext: 'ngc', toolChange: true, percent: false, blend: 'G64 P0.02' },
  fanuc: { ext: 'nc', toolChange: true, percent: true, upper: true, lineNumbers: true, program: true },
}
/** File extension a controller expects. */
export function postExtension(dialect: string): string { return DIALECT[dialect]?.ext ?? 'nc' }

/** The same toolpaths for another controller (tool call before the spindle, % wrappers, path blending, program number, line numbers). */
export function convertPost(gcode: string, dialect: string, toolNumber = 1): string {
  if (dialect === 'grbl') return gcode
  const d = DIALECT[dialect]
  if (!d) throw new Error(`Unknown post-processor '${dialect}'. Choose one of: ${Object.keys(POSTS).join(', ')}.`)
  const lines = gcode.replace(/\n+$/, '').split('\n')
  let out: string[] = []
  let toolDone = false
  for (const raw of lines) {
    let l = raw
    if (d.upper) l = l.replace(/\(([^)]*)\)/g, (_, c: string) => `(${c.toUpperCase().replace(/[^A-Z0-9 .,:\-+/=#]/g, '')})`)
    if (d.toolChange && !toolDone && l.startsWith('M3 ')) { out.push(`T${toolNumber} M6`); toolDone = true }
    out.push(l)
    if (d.blend && l.startsWith('G21 G90')) out.push(d.blend)
  }
  out.unshift(`( post: ${d.upper ? POSTS[dialect]!.toUpperCase() : POSTS[dialect]} )`)
  if (d.program) out.unshift('O1000 (CNC STUDIO)')
  if (d.lineNumbers) { let n = 0; out = out.map((l) => (l.startsWith('(') || l.startsWith('O') || !l.trim() ? l : `N${(n += 10)} ${l}`)) }
  if (d.percent) out = ['%', ...out, '%']
  return out.join('\n') + '\n'
}

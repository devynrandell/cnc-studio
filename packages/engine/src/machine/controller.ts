import { plasmaDryRunGcode } from '../plasma'
// Guarded machine control: enforces door / soft-limit / checks rules and runs guided sequences (zeroing, board scan, tool change).
import { parseGcode } from '../gcode'
import type { MachineProfile } from '../library'
import { fmtG } from '../util'
import { MachineError, MachineRefused, sleep, type MachineClient, type MachineStatus } from './base'
import { backEdgePoint, cornerFromEdges, edgeAngle, frontEdgePoint, fromBoard, judge, leftEdgePoint, placementToJSON, programXYBounds,
  rightEdgePoint, rotateGcode, toBoard, type Placement } from './placement'

/** A laser's dry run: the same moves with the laser at zero power. */
export function laserDryRunGcode(text: string): string {
  return text.split(/\r?\n/).map(line => {
    const i = line.indexOf('('), code = i < 0 ? line : line.slice(0, i), rest = i < 0 ? '' : line.slice(i)
    return code.replace(/S\s*[-+]?\d*\.?\d+/gi, 'S0').replace(/\bM8\b/g, 'M9') + rest
  }).join('\n')
}

/** Shift every Z up by liftMm so the first run cuts only air. */
export function airCutGcode(text: string, liftMm = 25): string {
  const out = text.split(/\r?\n/).map(line => {
    if (/^\s*[(;]/.test(line) || !/Z\s*[-+]?\d/i.test(line)) return line
    const i = line.indexOf('('), code = i < 0 ? line : line.slice(0, i), rest = i < 0 ? '' : line.slice(i)
    return code.replace(/(Z)\s*([-+]?\d*\.?\d+)/gi, (_m, _z, v) => 'Z' + (Number(v) + liftMm).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')) + rest
  })
  if (out.length && out[out.length - 1] === '') out.pop()
  return out.join('\n') + '\n'
}

const CONSOLE_ANYTIME = new Set(['?', '$$', '$#', '$G', '$I', '$X', '$H', '$N'])
export type Ev = { kind: string; [k: string]: unknown }

export class MachineController {
  events: Ev[] = []
  placement: Placement | null = null
  constructor(public client: MachineClient, public profile: MachineProfile) {}

  status() { return this.client.status() }
  private event(kind: string, o: Record<string, unknown> = {}) { this.events.push({ kind, ...o }); if (this.events.length > 200) this.events.splice(0, this.events.length - 200) }

  private async requireSafe(): Promise<MachineStatus> {
    const st = await this.client.status()
    if (!st.connected || st.state === 'Disconnected') throw new MachineRefused('The machine is not connected.')
    if (st.door_open || st.state === 'Door') throw new MachineRefused('The door is open. Close the door before moving the machine.')
    if (st.state === 'Alarm') throw new MachineRefused('The machine is in alarm. Find out why, then unlock it first.')
    if (['Run', 'Home', 'Jog'].includes(st.state)) throw new MachineRefused('The machine is busy. Wait for it to finish or press Stop.')
    if (st.state === 'Hold') throw new MachineRefused('The machine is paused. Resume or stop the job first.')
    return st
  }

  async jog(dx = 0, dy = 0, dz = 0, feed = 1000) {
    const st = await this.requireSafe()
    if (feed <= 0 || feed > this.profile.max_feed_mm_min) throw new MachineRefused(`Jog speed must be between 1 and ${this.profile.max_feed_mm_min.toFixed(0)} mm/min.`)
    ;['X', 'Y', 'Z'].forEach((n, i) => {
      const v = st.mpos[i]! + [dx, dy, dz][i]!, lim = this.profile.travel_mm[i]!
      if (!(v >= -1e-6 && v <= lim + 1e-6)) throw new MachineRefused(`That would move ${n} past the end of its travel (0 to ${fmtG(lim)} mm).`)
    })
    await this.client.jog(dx, dy, dz, feed)
    this.event('jog', { d: [dx, dy, dz] })
  }

  async console(line: string): Promise<string[]> {
    const raw = line.trim()
    if (!raw || /[\r\n]/.test(raw)) throw new MachineRefused('Type one command at a time.')
    const up = raw.toUpperCase().replace(/ /g, '')
    if (up.startsWith('$') && up.includes('=') && !up.startsWith('$J=')) throw new MachineRefused("Machine settings can't be changed from here. Change them in the FluidNC config, then restart the controller.")
    if (['$RST', '$SD/', '$LOCALFS', '$BYE', '$/'].some(p => up.startsWith(p))) throw new MachineRefused('That command manages the controller itself and is not allowed from the console.')
    if (up === '$X') { await this.unlock(); return ['ok'] }
    if (up === '$H') { await this.home(); return ['ok'] }
    if (!CONSOLE_ANYTIME.has(up)) {
      await this.requireSafe()
      if (up.includes('G53')) ['X', 'Y', 'Z'].forEach((ax, i) => {
        const m = new RegExp(ax + '(-?\\d+(?:\\.\\d+)?)').exec(up), lim = this.profile.travel_mm[i]!
        if (m && !(Number(m[1]) >= -1e-6 && Number(m[1]) <= lim + 1e-6)) throw new MachineRefused(`${ax}${m[1]} is past the end of the machine's travel (0 to ${fmtG(lim)} mm).`)
      })
    } else {
      const st = await this.client.status()
      if (up !== '?' && ['Run', 'Jog'].includes(st.state) && !st.door_open) throw new MachineRefused('The machine is busy. Wait for it to finish or press Stop.')
    }
    const reply = await this.client.sendLine(raw)
    this.event('console', { line: raw })
    return reply
  }

  async home() { await this.requireSafe(); await this.client.home() }
  async unlock() { const st = await this.client.status(); if (st.door_open) throw new MachineRefused('Close the door before unlocking.'); await this.client.unlock() }
  async hold() { await this.client.hold() }
  async resume() { const st = await this.client.status(); if (st.door_open) throw new MachineRefused('The door is open. Close it before resuming.'); await this.client.resume() }
  async reset() { await this.client.reset() }

  async startJob(name: string, gcode: string, o: { checks_ok: boolean; air_cut?: boolean; first_run?: boolean; confirm_first_run?: boolean }) {
    if (!o.checks_ok) throw new MachineRefused('The safety checks for this job have not all passed, so it cannot be sent to the machine.')
    if (o.first_run && !(o.air_cut || o.confirm_first_run)) throw new MachineRefused('This is the first run of this job. Do an air cut first (the bit stays above the wood), or confirm you have already done one.')
    const st = await this.requireSafe()
    if (!st.homed && !['fluidnc', 'grbl'].includes(this.client.kind)) throw new MachineRefused('Home the machine first.')
    const kind = this.profile.kind ?? 'router'
    const parsed = parseGcode(gcode, kind === 'laser' ? true : kind === 'plasma' ? 'plasma' : false)
    if (parsed.unknown.length) throw new MachineRefused('The file has commands that are not allowed: ' + parsed.unknown.slice(0, 3).map(u => u[1]).join(', '))
    let rotated = false
    if (this.placement?.ok && Math.abs(this.placement.angle_deg) >= 0.01) { gcode = rotateGcode(gcode, this.placement.angle_deg); rotated = true }
    if (this.placement?.ok) {
      const b = programXYBounds(gcode)
      if (b) {
        const [wx, wy] = st.wco
        if (b[0] + wx < -0.01 || b[1] + wy < -0.01 || b[2] + wx > this.profile.travel_mm[0] + 0.01 || b[3] + wy > this.profile.travel_mm[1] + 0.01)
          throw new MachineRefused("With the board where it is, part of the job would run past the machine's travel. Move the board further onto the bed and scan it again.")
      }
    }
    if (o.air_cut) { gcode = (this.profile.kind ?? 'router') === 'laser' ? laserDryRunGcode(gcode) : (this.profile.kind ?? 'router') === 'plasma' ? plasmaDryRunGcode(gcode) : airCutGcode(gcode); name = /\.\w+$/.test(name) ? name.replace(/(\.\w+)$/, '_aircut$1') : name + '_aircut' }
    const path = await this.client.upload(name, gcode)
    await this.client.runJob(path)
    this.event('job_started', { file: name, air_cut: !!o.air_cut, rotated })
    return { file: name, path, air_cut: !!o.air_cut, rotated_deg: rotated && this.placement ? Math.round(this.placement.angle_deg * 1000) / 1000 : 0 }
  }

  async zeroWithTouchPlate(o: { plate_thickness?: number | null; xy?: boolean; tool_diameter?: number; z_seek?: number | null; retract?: number } = {}) {
    const thick = o.plate_thickness ?? this.profile.probe_plate_thickness_mm, retract = o.retract ?? 10
    if (!(thick > 0 && thick <= 50)) throw new MachineRefused('The touch plate thickness must be between 0 and 50 mm.')
    await this.requireSafe()
    const steps: string[] = [], feed = this.profile.probe_seek_mm_min
    if (o.xy) {
      const r = (o.tool_diameter ?? 6.35) / 2
      for (const axis of ['X', 'Y'] as const) {
        await this.client.probe(axis, -this.profile.travel_mm[axis === 'X' ? 0 : 1], feed)
        await this.client.setWorkZero({ [axis.toLowerCase()]: r })
        await this.client.jog(axis === 'X' ? 5 : 0, axis === 'Y' ? 5 : 0, 0, 1000)
        await this.waitIdle()
        steps.push(`${axis} zero set (tool radius ${fmtG(r)} mm)`)
      }
    }
    const p = await this.client.probe('Z', -(o.z_seek || this.profile.travel_mm[2]), feed)
    await this.client.setWorkZero({ z: thick })
    steps.push(`Z touched the plate at machine Z=${p[2].toFixed(3)}; work Z set to ${fmtG(thick)} mm`)
    await this.client.jog(0, 0, retract, 1000)
    await this.waitIdle()
    steps.push(`Retracted ${fmtG(retract)} mm`)
    this.event('zero', { plate: thick, xy: !!o.xy })
    return { ok: true, steps, contact_z: p[2], plate_thickness: thick }
  }

  private async moveTo(x: number | null, y: number | null, z: number | null, feed = 1500) {
    const st = await this.client.status()
    const tgt = [x ?? st.mpos[0], y ?? st.mpos[1], z ?? st.mpos[2]]
    ;['X', 'Y', 'Z'].forEach((n, i) => {
      if (!(tgt[i]! >= -1e-6 && tgt[i]! <= this.profile.travel_mm[i]! + 1e-6))
        throw new MachineRefused(`The scan would move ${n} past the end of its travel. Jog the probe further onto the bed (nearer the middle) and try again.`)
    })
    const d = tgt.map((t, i) => t - st.mpos[i]!)
    if (d.some(v => Math.abs(v) > 1e-4)) { await this.client.jog(d[0], d[1], d[2], feed); await this.waitIdle(60) }
  }

  private async touchEdge(axis: 'X' | 'Y', sign: number, at: [number, number], zc: number, zp: number, reach: number, feed: number, what: string, stepOut = 0): Promise<[number, number] | null> {
    await this.moveTo(null, null, zc)
    const i = axis === 'X' ? 0 : 1
    let extra = 0
    for (let attempt = 0; attempt <= stepOut; attempt++) {
      const pos: [number, number] = [...at]
      pos[i] -= sign * extra
      await this.moveTo(pos[0], pos[1], null)
      const down = await this.client.probeTry('Z', -(zc - zp), feed * 3)
      if (down === null) break
      await this.moveTo(null, null, zc)
      if (attempt === stepOut) return null
      extra += 25
    }
    const hit = await this.client.probeTry(axis, sign * (reach + extra), feed)
    if (hit === null) {
      await this.moveTo(null, null, zc)
      throw new MachineRefused(`The probe didn't find the ${what} within ${reach.toFixed(0)} mm. Jog the probe so its tip is over the board, about 1–4 cm in from its front-left corner, and scan again.`)
    }
    const back = -sign * 2
    await this.client.jog(axis === 'X' ? back : 0, axis === 'Y' ? back : 0, 0, 1000)
    await this.waitIdle()
    await this.moveTo(null, null, zc)
    return [hit[0], hit[1]]
  }

  async scanBoard(o: { expected?: [number, number] | null; probe_diameter?: number; approach?: number; depth?: number; span?: number | null; measure_size?: boolean; apply?: boolean } = {}) {
    const expected = o.expected ?? null, pd = o.probe_diameter ?? 2, approach = o.approach ?? 40, depth = o.depth ?? 3
    const measure = o.measure_size ?? true, apply = o.apply ?? true
    if (!(pd >= 0.5 && pd <= 12.7)) throw new MachineRefused('Probe tip diameter must be between 0.5 and 12.7 mm.')
    const st = await this.requireSafe()
    if (!st.homed && !['fluidnc', 'grbl'].includes(this.client.kind)) throw new MachineRefused('Home the machine first.')
    await this.client.sendLine('M5')
    const r = pd / 2, feed = this.profile.probe_seek_mm_min
    const [x0, y0, z0] = st.mpos
    const steps: string[] = []
    const topHit = await this.client.probeTry('Z', -(z0 - 0.5), feed * 2)
    if (topHit === null) throw new MachineRefused('No board under the probe. Jog the probe over the board, about 1–4 cm in from its front-left corner, then scan.')
    const top = topHit[2], zc = top + 5, zp = top - depth
    steps.push(`Top of the board at machine Z ${top.toFixed(3)}`)
    const S = o.span || Math.max(30, Math.min(150, expected ? expected[1] * 0.6 : 80))
    const reach = approach + 15
    const c1 = await this.touchEdge('X', 1, [x0 - approach, y0], zc, zp, reach, feed, 'left edge', 2)
    const c2 = await this.touchEdge('X', 1, [x0 - approach, y0 + S], zc, zp, reach, feed, 'left edge (second touch)', 3)
    const woodMsg = (e: string) => `There is wood where the probe expected to be outside the ${e} edge. Start the scan closer to the board's front-left corner (1–4 cm in from both edges).`
    if (!c1 || !c2) throw new MachineRefused(woodMsg('left'))
    let th = edgeAngle(c1, c2)
    for (let k = 0; k < 3; k++) th = edgeAngle(leftEdgePoint(c1, r, th), leftEdgePoint(c2, r, th))
    const e1 = leftEdgePoint(c1, r, th)
    const deg = (th * 180) / Math.PI
    steps.push(`Left edge: two touches ${S.toFixed(0)} mm apart → board turned ${deg >= 0 ? '+' : ''}${deg.toFixed(3)}°`)
    const c3 = await this.touchEdge('Y', 1, [x0, y0 - approach], zc, zp, reach, feed, 'front edge', 2)
    if (!c3) throw new MachineRefused(woodMsg('front'))
    const corner = cornerFromEdges(e1, frontEdgePoint(c3, r, th), th)
    steps.push(`Front edge touched → corner at machine X ${corner[0].toFixed(3)} Y ${corner[1].toFixed(3)}`)
    const size: [number | null, number | null] = [null, null], sizeMin: [boolean, boolean] = [false, false], notes: string[] = []
    if (measure && expected) {
      const [W, L] = expected
      const legs = [['X', -1, [W + 15, Math.min(25, L / 2)], rightEdgePoint, 'right edge'], ['Y', -1, [Math.min(25, W / 2), L + 15], backEdgePoint, 'back edge']] as const
      for (let i = 0; i < 2; i++) {
        const [axis, sign, atBoard, edgeFn, label] = legs[i]!
        const at = fromBoard(atBoard as [number, number], corner, th)
        if (!(at[0] >= 0 && at[0] <= this.profile.travel_mm[0] && at[1] >= 0 && at[1] <= this.profile.travel_mm[1])) { notes.push(`Couldn't check the ${label}: it is past the machine's travel.`); continue }
        let c: [number, number] | null
        try { c = await this.touchEdge(axis, sign, at, zc, zp, 40, feed, label) } catch (e) {
          if (e instanceof MachineRefused) { size[i] = Math.max(0, (i === 0 ? W : L) - 25); continue }
          throw e
        }
        if (c === null) {
          size[i] = (i === 0 ? W : L) + 15; sizeMin[i] = true
          notes.push(`The board is at least ${size[i]!.toFixed(0)} mm ${i === 0 ? 'wide' : 'long'} — bigger than needed, that's fine.`)
          continue
        }
        size[i] = Math.round(toBoard(edgeFn(c, r, th), corner, th)[i]! * 100) / 100
      }
      steps.push(size.some(v => v !== null) ? 'Board size checked' : 'Board size not checked')
    }
    await this.moveTo(null, null, zc + 10)
    await this.moveTo(corner[0] + 10 * Math.cos(th) - 10 * Math.sin(th), corner[1] + 10 * Math.sin(th) + 10 * Math.cos(th), null)
    const pl = judge({ corner, angle_deg: deg, top_z: top, size, expected, notes, size_min: sizeMin, ok: true, problem: null })
    if (apply && pl.ok) {
      await this.client.setWorkOffset({ x: corner[0], y: corner[1] })
      this.placement = pl
      steps.push('Work origin X0 Y0 set to the board\'s corner' + (Math.abs(pl.angle_deg) >= 0.01 ? ' — jobs will be rotated to match' : ''))
    } else if (apply) this.placement = null
    this.event('scan', { ok: pl.ok, angle: pl.angle_deg })
    return { ...placementToJSON(pl), steps, applied: apply && pl.ok }
  }

  clearPlacement() { this.placement = null }

  async toolChange(nextTool: string) {
    await this.requireSafe()
    await this.client.sendLine('M5')
    await this.client.sendLine(`G53 G0 Z${fmtG(this.profile.travel_mm[2])}`)
    await this.waitIdle()
    this.event('tool_change', { next_tool: nextTool })
    return { ok: true, spindle: 'off', z: 'raised', instruction: `Wait for the spindle to stop, then insert the ${nextTool}. Tighten the collet, then tap 'Done'.`, then: 're-probe Z with the touch plate' }
  }
  confirmToolChanged(plateThickness: number | null = null, retract = 10) { return this.zeroWithTouchPlate({ plate_thickness: plateThickness, xy: false, retract }) }

  private async waitIdle(timeoutS = 30) {
    const end = Date.now() + timeoutS * 1000
    while (Date.now() < end) {
      const st = await this.client.status()
      if (['Idle', 'Alarm', 'Door'].includes(st.state)) {
        if (st.state !== 'Idle') throw new MachineError('The machine stopped (' + st.state + ').')
        return
      }
      this.client.tick?.(0.5)
      await sleep(20)
    }
    throw new MachineError('The machine took too long to finish moving.')
  }
}

// Feeds & speeds from CNC Handbook ch.18 (router chip loads) and ch.17 (F = rpm x flutes x chip load).
// Rule used (ch.18): "If the machine cannot reach the feed, lower the rpm to keep the chip load".
import type { MachineProfile, Material, Tool } from './library'
import { INCH } from './units'
import { fmtG, pyf, pyRound } from './util'

const QUARTER_IN_MM = 6.35

export interface FeedsSpeeds {
  rpm: number
  feed: number // cutting feed, mm/min
  plunge: number // ramp / plunge feed, mm/min
  doc: number // axial depth of cut per pass, mm
  stepover: number // radial stepover, mm
  chip_load_mm: number
  note: string
  source: string
  formula: string
}

export function computeFeeds(material: Material, tool: Tool, machine: MachineProfile): FeedsSpeeds {
  const [loRpm, hiRpm] = machine.spindle_rpm
  const notes: string[] = []
  const scale = tool.diameter / QUARTER_IN_MM
  let cl = material.chip_load_in * INCH * Math.max(scale, 0.4)
  if (tool.kind === 'vbit') cl *= 0.6
  else if (tool.kind === 'ball') cl *= 0.8
  let rpm = Math.min(Math.max(material.rpm, loRpm), hiRpm)
  let feed = rpm * tool.flutes * cl
  if (feed > machine.max_feed_mm_min) {
    rpm = machine.max_feed_mm_min / (tool.flutes * cl)
    feed = machine.max_feed_mm_min
    notes.push("Spindle speed lowered so the bit keeps its chip load at the machine's top feed rate.")
    if (rpm < loRpm) {
      rpm = loRpm
      feed = Math.min(rpm * tool.flutes * cl, machine.max_feed_mm_min)
      cl = feed / (rpm * tool.flutes)
      notes.push('Spindle is at its minimum speed and feed at the machine maximum: chip load is lower than ideal (watch for burning).')
    }
  }
  rpm = pyRound(rpm, -2)
  rpm = Math.min(Math.max(rpm, loRpm), hiRpm)
  feed = !notes.length ? pyRound(rpm * tool.flutes * cl) : pyRound(feed)
  feed = Math.min(feed, machine.max_feed_mm_min)
  cl = feed / (rpm * tool.flutes)
  const doc = pyRound(Math.min(tool.max_doc, material.doc_factor * tool.diameter), 2)
  let stepover = pyRound(material.stepover * tool.diameter, 2)
  if (tool.kind === 'vbit') stepover = pyRound(Math.min(stepover, 0.3), 2)
  let plunge = pyRound(Math.min(feed * material.plunge_factor, machine.max_plunge_mm_min, 100 * tool.diameter))
  plunge = Math.max(plunge, 50)
  return {
    rpm, feed, plunge, doc, stepover, chip_load_mm: pyRound(cl, 4), note: notes.join(' '), source: material.source,
    formula: `F = rpm x flutes x chip load = ${rpm} x ${tool.flutes} x ${cl.toFixed(4)} mm = ${feed.toFixed(0)} mm/min; ` +
      `DOC = min(tool max ${pyf(tool.max_doc)} mm, ${pyf(material.doc_factor)} x D); stepover = ${pyf(material.stepover)} x D`,
  }
}

export interface FeedOverride { rpm?: number | null; feed?: number | null; plunge?: number | null; doc?: number | null; stepover?: number | null }

/** Advanced mode: the user's own numbers, kept inside what the machine and the bit allow. */
export function applyOverride(fs: FeedsSpeeds, ov: FeedOverride | null | undefined, tool: Tool, machine: MachineProfile): [FeedsSpeeds, string[]] {
  if (!ov || !Object.keys(ov).length) return [fs, []]
  const notes: string[] = []
  const [loRpm, hiRpm] = machine.spindle_rpm
  const out: FeedsSpeeds = { ...fs }
  const clamp = (name: string, v: number, lo: number, hi: number, unit: string) => {
    if (v < lo || v > hi) {
      const c = Math.min(Math.max(v, lo), hi)
      notes.push(`${tool.name}: ${name} ${fmtG(v)} ${unit} is outside ${fmtG(lo)}-${fmtG(hi)} ${unit}; using ${fmtG(c)}.`)
      return c
    }
    return v
  }
  if (ov.rpm != null) out.rpm = pyRound(clamp('spindle speed', Number(ov.rpm), loRpm, hiRpm, 'rpm'))
  if (ov.feed != null) out.feed = pyRound(clamp('feed', Number(ov.feed), 50, machine.max_feed_mm_min, 'mm/min'), 1)
  if (ov.plunge != null) out.plunge = pyRound(clamp('plunge', Number(ov.plunge), 20, Math.min(machine.max_plunge_mm_min, out.feed), 'mm/min'), 1)
  else if (out.plunge > out.feed) out.plunge = out.feed
  if (ov.doc != null) out.doc = pyRound(clamp('depth per pass', Number(ov.doc), 0.1, Math.max(0.1, Math.min(tool.flute_length, 2 * tool.diameter)), 'mm'), 3)
  if (ov.stepover != null) out.stepover = pyRound(clamp('stepover', Number(ov.stepover), 0.05 * tool.diameter, 0.9 * tool.diameter, 'mm'), 3)
  const flutes = Math.max(1, tool.flutes || 2)
  out.chip_load_mm = pyRound(out.feed / Math.max(1, out.rpm) / flutes, 4)
  out.note = ''
  if (fs.chip_load_mm > 0 && out.chip_load_mm < 0.5 * fs.chip_load_mm)
    notes.push(`${tool.name}: chip load ${fmtG(out.chip_load_mm)} mm/tooth is well below the ${fmtG(fs.chip_load_mm)} recommended — ` +
      'the bit may rub and burn. Lower the spindle speed or raise the feed.')
  else if (out.chip_load_mm > 1.6 * fs.chip_load_mm)
    notes.push(`${tool.name}: chip load ${fmtG(out.chip_load_mm)} mm/tooth is well above the ${fmtG(fs.chip_load_mm)} recommended — ` +
      'the bit could break. Raise the spindle speed or lower the feed.')
  out.source = 'Your own numbers (Advanced mode), kept within the machine and bit limits.'
  out.formula = `F = ${out.rpm} rpm x ${flutes} flutes x ${fmtG(out.chip_load_mm)} mm chip load`
  return [out, notes]
}

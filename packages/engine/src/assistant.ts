// Deterministic, rule-based "offline helper": turns one message into spec edits. (A cloud AI provider can be added
// behind the same `interpret` signature later.)
import type { Spec, ObjectType } from './templates'
import { findQuantities } from './units'

export interface Edit { field: string; op: 'set' | 'add' | 'mul'; value: any }
export interface SpecTurn { intent: 'new' | 'edit' | 'answer' | 'chat' | 'unsupported'; object_type?: ObjectType | null; edits: Edit[]; reply: string }

const OBJECTS: [ObjectType, RegExp][] = [
  ['cutting_board', /\b(cutting|chopping|charcuterie|serving|bread|butcher(?:'?s)?|cheese)[ -]?(block|boards?)\b/],
  ['bracket', /\b(shelf )?bracket|\bcorbel\b/],
  ['sign', /\b(sign|name ?plate|plaque|door sign|nameplate)\b/],
  ['coaster', /\bcoasters?\b/],
  ['tray', /\btray\b/],
  ['box', /\bbox\b/],
  ['cutout', /\bcut ?out\b|\bmy drawing\b|\bsketch\b/],
]
const MATERIALS: [string, string][] = [
  ['pine', String.raw`\b(pine|softwood|cedar|spruce|fir)\b`], ['hardwood', String.raw`\b(walnut|oak|maple|cherry|birch|ash|hardwood|mahogany|teak)\b`],
  ['plywood', String.raw`\b(plywood|ply)\b`], ['mdf', String.raw`\bmdf\b`], ['acrylic', String.raw`\b(acrylic|perspex|plexiglass)\b`],
  ['hdpe', String.raw`\bhdpe\b`], ['aluminium_6061', String.raw`\b(alumin(?:i)?um|6061)\b`], ['pvc', String.raw`\b(pvc|vinyl)\b`],
]
const Q = String.raw`((?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?|\.\d+)\s*[- ]?\s*(?:millimet\w+|centimet\w+|inch(?:es)?|in\b|mm|cm|"|”|ft|feet))`
const UNIT_RE = /(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?|\.\d+)\s*[- ]?\s*(millimet(?:er|re)s?|centimet(?:er|re)s?|meters?|inches|inch|in\b|ft\b|feet|foot|mm|cm|m\b|"|”|″|')/i
const TEXT_PATTERNS = [
  /(?:change|set|update|replace)\s+(?:the\s+)?(?:initials|text|name|letters|words|lettering)\s+(?:to|with|so it says)\s+["“']?([^"”']+?)["”']?\s*$/i,
  /(?:initials|monogram|letters)\s+(?:are\s+|is\s+|of\s+)?["“']?([A-Za-z]{1,6})\b/i,
  /(?:says?|reads?|reading|saying|text|name|spell(?:ing)?)\s*:?\s*["“']([^"”']{1,40})["”']/i,
  /(?:says?|reads?|reading|saying|name)\s+([A-Za-z][A-Za-z ]{0,30}?)\s*(?:$|,|\.| and | in | on )/i,
  /["“]([^"”]{1,40})["”]/i,
]

function bareNumber(raw: string): number {
  let total = 0
  for (const part of raw.split(/\s+/)) {
    if (!part) continue
    if (part.includes('/')) { const [a, b] = part.split('/', 2).map(Number) as [number, number]; total += b ? a / b : 0 }
    else total += parseFloat(part)
  }
  return total
}

export const PROVIDER = { name: 'mock', label: 'Offline helper' as const, model: null }

export function interpret(message: string, spec: Spec | null, pending: string[]): SpecTurn {
  const t = message.trim()
  const low = t.toLowerCase()
  const edits: Edit[] = []
  const add = (field: string, value: any, op: Edit['op'] = 'set') => edits.push({ field, op, value })
  const obj = OBJECTS.find(([, rx]) => rx.test(low))?.[0] ?? null
  let quants = findQuantities(t)
  const used = new Set<number>()
  let rel = false
  const fields = () => edits.map(e => e.field)

  // ---- relative edits
  const roundObj = !!(spec && (spec.object_type === 'coaster' || (spec.object_type === 'sign' && spec.shape === 'round')))
  const sizeF = roundObj ? 'diameter_mm' : 'width_mm'
  for (const m of low.matchAll(new RegExp(Q + String.raw`\s+(thicker|thinner|wider|narrower|longer|taller|higher|shorter|deeper|shallower|bigger|larger|smaller)`, 'g'))) {
    const q = findQuantities(m[1]!)
    if (!q.length) continue
    const mm = q[0]![0], word = m[2]!
    rel = true
    used.add(m.index!)
    if (word === 'thicker' || word === 'thinner') add('thickness_mm', word === 'thicker' ? mm : -mm, 'add')
    else if (word === 'wider' || word === 'narrower') add(sizeF, word === 'wider' ? mm : -mm, 'add')
    else if (['longer', 'taller', 'higher', 'shorter'].includes(word)) add(sizeF === 'width_mm' ? 'length_mm' : sizeF, word !== 'shorter' ? mm : -mm, 'add')
    else if (word === 'deeper' || word === 'shallower') add('text_depth_mm', word === 'deeper' ? mm : -mm, 'add')
    else add(sizeF, word === 'bigger' || word === 'larger' ? mm : -mm, 'add')
  }
  for (const m of low.matchAll(/(\d+(?:\.\d+)?)\s*%\s*(bigger|larger|smaller)/g)) {
    const f = m[2] !== 'smaller' ? 1 + parseFloat(m[1]!) / 100 : 1 - parseFloat(m[1]!) / 100
    rel = true
    add(sizeF, f, 'mul')
    if (sizeF === 'width_mm') add('length_mm', f, 'mul')
  }
  if (!rel) {
    if (/\b(thicker)\b/.test(low)) { rel = true; add('thickness_mm', 3.0, 'add') }
    else if (/\b(thinner)\b/.test(low)) { rel = true; add('thickness_mm', -3.0, 'add') }
    if (/\b(deeper)\b/.test(low) && !fields().includes('text_depth_mm')) { rel = true; add('text_depth_mm', 1.0, 'add') }
    else if (/\b(shallower)\b/.test(low)) { rel = true; add('text_depth_mm', -0.5, 'add') }
    if (/\b(bigger|larger)\b/.test(low)) { rel = true; add(sizeF, 1.2, 'mul'); if (sizeF === 'width_mm') add('length_mm', 1.2, 'mul') }
    else if (/\b(smaller)\b/.test(low)) { rel = true; add(sizeF, 0.8, 'mul'); if (sizeF === 'width_mm') add('length_mm', 0.8, 'mul') }
  }

  // ---- text
  let text: string | null = null
  for (const rx of TEXT_PATTERNS) { const m = t.match(rx); if (m) { text = m[1]!.trim(); break } }
  if (text === null && pending.includes('text')) {
    if (/^(no|none|nothing|no text|no initials|blank|skip)\.?$/.test(low)) add('text', '')
    else if (/^[A-Za-z0-9&.' -]{1,20}$/.test(t) && !MATERIALS.some(([, rx]) => new RegExp('^' + rx.replaceAll(String.raw`\b`, '') + '$').test(low))) text = t
  }
  if (text) add('text', text.length <= 4 || /^[A-Za-z]{1,4}$/.test(text) ? text.toUpperCase() : text)
  if (/v-?carve/.test(low)) add('text_style', 'vcarve')

  // ---- material
  for (const [key, rx] of MATERIALS) {
    const m = low.match(new RegExp(rx))
    if (m) { add('material', key); add('material_label', m[0]); break }
  }

  // ---- thickness / size
  if (!rel) {
    const th = low.match(new RegExp(Q + String.raw`\s*(?:thick|deep|stock|board)`))
    const th2 = low.match(new RegExp(String.raw`(?:thickness|thick)\s*(?:of|is|:)?\s*` + Q))
    const matWords = '(?:plywood|ply|mdf|pine|oak|walnut|maple|cherry|birch|ash|hardwood|softwood|cedar|acrylic|hdpe|board|stock|lumber)'
    const bare = String.raw`((?:\d+\s+\d+/\d+|\d+/\d+|\d*\.\d+|\d+)(?:\s*[- ]?\s*(?:inch(?:es)?|in\b|"|mm|millimet\w+|cm))?)`
    const th3 = low.match(new RegExp(String.raw`(?:^|[^\d/.x×])` + bare + String.raw`\s*(?:thick\s+)?` + matWords + String.raw`\b`))
    let th3q: [number, number, number][] = []
    let th3Start = -1, th3End = -1
    if (th3) {
      th3Start = th3.index! + th3[0].indexOf(th3[1]!)
      th3End = th3Start + th3[1]!.length
      if (!new RegExp(UNIT_RE.source, 'i').test(th3[1]!)) {
        const raw = th3[1]!.trim()
        const val = bareNumber(raw)
        th3q = findQuantities(raw + (raw.includes('/') || val <= 2 ? ' in' : ' mm'))
      } else th3q = findQuantities(th3[1]!)
    }
    if (th3q.length && !th && !th2 && th3q[0]![0] > 2 && th3q[0]![0] <= 60) {
      add('thickness_mm', th3q[0]![0]); used.add(th3Start)
      quants = quants.filter(q => !(th3Start - 1 <= q[1] && q[1] <= th3End))
    }
    if (!th3q.length || th || th2) {
      let done = false
      for (const m of [th, th2]) {
        if (m) {
          const q = findQuantities(m[1]!)
          if (q.length) { add('thickness_mm', q[0]![0]); used.add(m.index! + m[0].indexOf(m[1]!)); done = true; break }
        }
      }
      if (!done && pending.includes('thickness_mm') && quants.length === 1 && !fields().includes('text')) { add('thickness_mm', quants[0]![0]); used.add(quants[0]![1]) }
    } else if (pending.includes('thickness_mm') && quants.length === 1 && !fields().includes('text')) {
      // (Python's for/else: the else runs when the loop over an empty tuple finishes)
      add('thickness_mm', quants[0]![0]); used.add(quants[0]![1])
    }
    let rest = quants.filter(q => !used.has(q[1]) && ![...used].some(u => Math.abs(q[1] - u) < 2))
    const dims = low.match(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*(?:mm|cm|in|inch(?:es)?|")?\s*(?:x|by|×)\s*` + Q))
    const tri = low.match(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*(?:x|by|×)\s*(\d+(?:\.\d+)?)\s*(?:x|by|×)\s*` + Q))
    const otype = obj ?? spec?.object_type ?? null
    if (tri && otype !== 'coaster') {
      const c3 = findQuantities(tri[3]!)
      if (c3.length) {
        const unit = tri[3]!.match(UNIT_RE)![1]!
        const a = findQuantities(tri[1] + ' ' + unit), b = findQuantities(tri[2] + ' ' + unit)
        add('width_mm', a[0]![0]); add('length_mm', b[0]![0])
        if (!fields().includes('thickness_mm')) add('thickness_mm', c3[0]![0])
        rest = rest.filter(q => !(tri.index! <= q[1] && q[1] <= tri.index! + tri[0].length))
      }
    } else if (dims && otype !== 'coaster') {
      const b = findQuantities(dims[2]!)
      if (b.length) {
        const unit = dims[2]!.match(UNIT_RE)![1]!
        const a = UNIT_RE.test(dims[1]!) ? findQuantities(dims[1]!) : findQuantities(dims[1] + ' ' + unit)
        add('width_mm', a[0]![0]); add('length_mm', b[0]![0])
        rest = rest.filter(q => !(dims.index! <= q[1] && q[1] <= dims.index! + dims[0].length))
      }
    } else if (rest.length && !pending.includes('thickness_mm')) {
      const v = rest[0]![0]
      const isRound = otype === 'coaster' || (otype === 'sign' && (/\b(round|circle|circular|diameter)\b/.test(low) || roundObj))
      add(isRound ? 'diameter_mm' : 'width_mm', v)
      if (rest.length > 1 && ['sign', 'tray', 'box', 'bracket'].includes(otype ?? '') && /\b(tall|high|long|deep)\b/.test(low)) add('length_mm', rest[1]![0])
    }
  }

  // ---- shape / holes
  for (const sh of ['round', 'square', 'hexagon']) if (new RegExp(`\\b${sh}\\b`).test(low) && (obj === 'coaster' || spec?.object_type === 'coaster')) add('shape', sh)
  if ((obj === 'sign' || (obj === null && spec?.object_type === 'sign')) && /\b(round|circle|circular)\b/.test(low)) add('shape', 'round')
  if (/\b(juice|drip)\s+groove|\bwith (a )?groove\b|\badd (a )?groove\b/.test(low) && !/\b(no|without|remove|delete|drop|take off|take out)\b/.test(low)) add('juice_groove', true)
  if (/\bno (juice |drip )?groove\b|\bwithout (a )?(juice |drip )?groove\b|\b(remove|delete|drop|take off|take out) (the )?(juice |drip )?groove\b/.test(low)) add('juice_groove', false)
  if (/hanging holes|holes to hang|hang it|with holes/.test(low)) add('hanging_holes', true)
  if (/no (hanging )?holes/.test(low)) add('hanging_holes', false)

  const hasSpec = !!(spec && spec.object_type && spec.provenance?.object_type != null)
  if (obj && !(hasSpec && spec!.object_type === obj && rel)) return { intent: 'new', object_type: obj, edits, reply: '' }
  if (edits.length) return { intent: hasSpec ? 'edit' : 'answer', edits, reply: '' }
  if (hasSpec) return { intent: 'chat', edits: [], reply: "I didn't catch a change there. You can say things like 'make it 10 mm thicker', '1 inch wider' or 'change the initials to AB'." }
  return { intent: 'unsupported', edits: [], reply: 'I can make a coaster, a sign or name plate, a cutting board, a tray, a box or a shelf bracket - or you can draw or photograph something. What would you like?' }
}

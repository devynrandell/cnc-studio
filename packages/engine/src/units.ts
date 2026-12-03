// Unit parsing and dual (mm + inch) display helpers.
export const INCH = 25.4

const UNIT_MM: Record<string, number> = {
  mm: 1, millimeter: 1, millimeters: 1, millimetre: 1, millimetres: 1,
  cm: 10, centimeter: 10, centimeters: 10, centimetre: 10, centimetres: 10,
  m: 1000, meter: 1000, meters: 1000,
  in: INCH, inch: INCH, inches: INCH, '"': INCH, '”': INCH, '″': INCH,
  ft: 304.8, foot: 304.8, feet: 304.8, "'": 304.8,
}

const NUM = String.raw`(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?|\.\d+)`
const UNIT = String.raw`(?:millimet(?:er|re)s?|centimet(?:er|re)s?|meters?|inches|inch|in\b|ft\b|feet|foot|mm|cm|m\b|"|”|″|')`
const QTY = () => new RegExp(String.raw`(${NUM})\s*[- ]?\s*(${UNIT})`, 'gi')

/** '3/4' -> 0.75, '1 1/2' -> 1.5, '2.5' -> 2.5 */
export function parseNumber(s: string): number {
  s = s.trim()
  const frac = (f: string) => { const [a, b] = f.split('/').map(Number) as [number, number]; if (!b) throw new Error('div0'); return a / b }
  if (/\s/.test(s) && s.includes('/')) {
    const [whole, f] = s.split(/\s+/, 2) as [string, string]
    return parseFloat(whole) + frac(f)
  }
  if (s.includes('/')) return frac(s)
  const v = parseFloat(s)
  if (Number.isNaN(v)) throw new Error(`not a number: ${s}`)
  return v
}

export function toMm(value: number, unit: string): number {
  const u = unit.toLowerCase().trim()
  const f = UNIT_MM[u]
  if (f === undefined) throw new Error(`unknown unit ${unit}`)
  return value * f
}

/** All 'number unit' quantities in text as [mm, start, end]. */
export function findQuantities(text: string): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const m of text.matchAll(QTY())) {
    try { out.push([toMm(parseNumber(m[1]!), m[2]!), m.index!, m.index! + m[0].length]) } catch { /* skip */ }
  }
  return out
}

/** Parse one length ('3/4 inch', '12mm', '6"'); bare numbers use defaultUnit. */
export function parseLengthMm(text: string, defaultUnit?: string): number | null {
  const q = findQuantities(text)
  if (q.length) return q[0]![0]
  const m = text.match(new RegExp(NUM))
  if (m && defaultUnit) return toMm(parseNumber(m[0]), defaultUnit)
  return null
}

function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a }

/** Inches with nearest-1/16 fractions when close, else decimals: 19.05 -> '3/4 in'. */
export function fmtInch(mm: number): string {
  const inches = mm / INCH
  const sixteenths = Math.round(inches * 16)
  if (Math.abs(inches * 16 - sixteenths) < 0.04 && sixteenths > 0) {
    const whole = Math.floor(sixteenths / 16), rem = sixteenths % 16
    if (rem === 0) return `${whole} in`
    const g = gcd(rem, 16)
    const frac = `${rem / g}/${16 / g}`
    return whole ? `${whole} ${frac} in` : `${frac} in`
  }
  return `${inches.toFixed(2)} in`
}

export function fmtMm(mm: number): string {
  return Math.abs(mm - Math.round(mm)) > 0.05 ? `${mm.toFixed(1)} mm` : `${Math.round(mm).toFixed(0)} mm`
}

/** '152.4 mm (6 in)' */
export const fmtDual = (mm: number) => `${fmtMm(mm)} (${fmtInch(mm)})`

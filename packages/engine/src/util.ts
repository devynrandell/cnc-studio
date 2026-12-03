// Small helpers that reproduce Python's number formatting and rounding, so messages and G-code read the same.

/** Exact rational of a double: [numerator, power-of-two exponent] with value = num * 2^exp. */
function exactParts(x: number): [bigint, number] {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat64(0, x)
  const hi = dv.getUint32(0), lo = dv.getUint32(4)
  const sign = hi >>> 31 ? -1n : 1n
  const e = (hi >>> 20) & 0x7ff
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo)
  let exp: number
  if (e === 0) exp = -1074
  else { mant |= 1n << 52n; exp = e - 1075 }
  return [sign * mant, exp]
}

/** Python's round(): correctly rounded on the exact binary value, ties to even; `nd` may be negative. */
export function pyRound(x: number, nd = 0): number {
  if (!Number.isFinite(x) || x === 0) return x
  const [num, exp] = exactParts(x)
  // V = num * 2^exp * 10^nd as a fraction P/Q
  let P = num, Q = 1n
  if (exp >= 0) P <<= BigInt(exp); else Q <<= BigInt(-exp)
  if (nd >= 0) P *= 10n ** BigInt(nd); else Q *= 10n ** BigInt(-nd)
  const neg = P < 0n
  if (neg) P = -P
  let k = P / Q
  const r2 = 2n * (P - k * Q)
  if (r2 > Q || (r2 === Q && k % 2n === 1n)) k += 1n
  const v = Number(neg ? -k : k)
  return nd >= 0 ? v / Math.pow(10, nd) : v * Math.pow(10, -nd)
}

/** Python's format(x, 'g') (6 significant digits, trailing zeros dropped). */
export function fmtG(x: number, prec = 6): string {
  if (x === 0) return '0'
  if (!Number.isFinite(x)) return String(x)
  const exp = Math.floor(Math.log10(Math.abs(x)))
  if (exp < -4 || exp >= prec) {
    let s = x.toExponential(prec - 1)
    let [m, e] = s.split('e') as [string, string]
    if (m.includes('.')) m = m.replace(/0+$/, '').replace(/\.$/, '')
    const en = parseInt(e, 10)
    return `${m}e${en < 0 ? '-' : '+'}${String(Math.abs(en)).padStart(2, '0')}`
  }
  let s = x.toFixed(Math.max(0, prec - 1 - exp))
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s
}

/** f"{x:.nf}" */
export const fx = (x: number, n: number) => (Object.is(pyRound(x, n), -0) ? 0 : pyRound(x, n)).toFixed(n)

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
export const sum = (a: number[]) => a.reduce((s, v) => s + v, 0)
export const range = (n: number) => Array.from({ length: n }, (_, i) => i)
export const deg = (r: number) => (r * 180) / Math.PI
export const rad = (d: number) => (d * Math.PI) / 180

export class EngineError extends Error {
  constructor(msg: string, readonly kind = 'EngineError') { super(msg); this.name = kind }
}

/** str() of a Python float: shortest repr, integer values keep '.0'. */
export const pyf = (x: number) => (Number.isInteger(x) && Math.abs(x) < 1e16 ? x.toFixed(1) : String(x))

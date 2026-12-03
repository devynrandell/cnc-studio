// Small image toolkit for tracing and relief carving: grayscale, resize, blur, threshold, morphology, boundary tracing.
// Images are row-major with row 0 at the top (as decoded from a picture).
import { ringArea, type Pt, type Ring } from './geom'

export interface Gray { w: number; h: number; data: Float32Array } // values 0..255
export interface RGBA { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

/** RGBA pixels -> 0..255 gray, transparent parts composited on white (ITU-R 601 luma, like PIL's 'L'). */
export function toGray(img: RGBA): Gray {
  const { width: w, height: h, data } = img
  const out = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3]! / 255
    const r = data[i * 4]! * a + 255 * (1 - a), g = data[i * 4 + 1]! * a + 255 * (1 - a), b = data[i * 4 + 2]! * a + 255 * (1 - a)
    out[i] = (r * 299 + g * 587 + b * 114) / 1000
  }
  return { w, h, data: out }
}

/** Area-averaging resize (good for shrinking), bilinear when growing. */
export function resize(g: Gray, nw: number, nh: number): Gray {
  const out = new Float32Array(nw * nh)
  const sx = g.w / nw, sy = g.h / nh
  if (sx >= 1 && sy >= 1) {
    for (let j = 0; j < nh; j++) {
      const y0 = j * sy, y1 = y0 + sy
      for (let i = 0; i < nw; i++) {
        const x0 = i * sx, x1 = x0 + sx
        let s = 0, wsum = 0
        for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
          const wy = Math.min(y + 1, y1) - Math.max(y, y0)
          if (wy <= 0) continue
          const row = Math.min(y, g.h - 1) * g.w
          for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
            const wx = Math.min(x + 1, x1) - Math.max(x, x0)
            if (wx <= 0) continue
            s += g.data[row + Math.min(x, g.w - 1)]! * wx * wy; wsum += wx * wy
          }
        }
        out[j * nw + i] = s / wsum
      }
    }
  } else {
    for (let j = 0; j < nh; j++) {
      const y = Math.min(g.h - 1, Math.max(0, (j + 0.5) * sy - 0.5)), y0 = Math.floor(y), y1 = Math.min(g.h - 1, y0 + 1), fy = y - y0
      for (let i = 0; i < nw; i++) {
        const x = Math.min(g.w - 1, Math.max(0, (i + 0.5) * sx - 0.5)), x0 = Math.floor(x), x1 = Math.min(g.w - 1, x0 + 1), fx = x - x0
        const a = g.data[y0 * g.w + x0]!, b = g.data[y0 * g.w + x1]!, c = g.data[y1 * g.w + x0]!, d = g.data[y1 * g.w + x1]!
        out[j * nw + i] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
      }
    }
  }
  return { w: nw, h: nh, data: out }
}

/** Separable Gaussian blur (scipy.ndimage.gaussian_filter: reflect edges, truncate at 4 sigma). */
export function gaussian(data: Float32Array | Float64Array, w: number, h: number, sigma: number): Float64Array {
  const r = Math.max(1, Math.ceil(4 * sigma))
  const k = new Float64Array(2 * r + 1)
  let s = 0
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp((-i * i) / (2 * sigma * sigma)); s += k[i + r]! }
  for (let i = 0; i < k.length; i++) k[i]! /= s
  const refl = (i: number, n: number) => { while (i < 0 || i >= n) i = i < 0 ? -i - 1 : 2 * n - i - 1; return i }
  const tmp = new Float64Array(w * h), out = new Float64Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0
    for (let i = -r; i <= r; i++) v += data[y * w + refl(x + i, w)]! * k[i + r]!
    tmp[y * w + x] = v
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0
    for (let i = -r; i <= r; i++) v += tmp[refl(y + i, h) * w + x]! * k[i + r]!
    out[y * w + x] = v
  }
  return out
}

/** OpenCV-style GaussianBlur with an odd kernel size (sigma from the size). */
export function blurK(g: Gray, ksize: number): Gray {
  const sigma = 0.3 * ((ksize - 1) * 0.5 - 1) + 0.8
  return { w: g.w, h: g.h, data: Float32Array.from(gaussian(g.data, g.w, g.h, sigma)) }
}

/** Otsu's threshold on 0..255 values. */
export function otsu(data: Float32Array): number {
  const hist = new Float64Array(256)
  for (const v of data) hist[Math.max(0, Math.min(255, Math.round(v)))]!++
  const total = data.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]!
  let sumB = 0, wB = 0, best = 0, t = 0
  for (let i = 0; i < 256; i++) {
    wB += hist[i]!
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += i * hist[i]!
    const mB = sumB / wB, mF = (sum - sumB) / wF
    const v = wB * wF * (mB - mF) ** 2
    if (v > best) { best = v; t = i }
  }
  return t
}

function morph(b: Uint8Array, w: number, h: number, dilate: boolean): Uint8Array {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = dilate ? 0 : 1
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx
      const p = yy < 0 || yy >= h || xx < 0 || xx >= w ? (dilate ? 0 : 1) : b[yy * w + xx]!
      if (dilate) v |= p; else v &= p
    }
    out[y * w + x] = v
  }
  return out
}
export const openMask = (b: Uint8Array, w: number, h: number) => morph(morph(b, w, h, false), w, h, true)
export const closeMask = (b: Uint8Array, w: number, h: number) => morph(morph(b, w, h, true), w, h, false)

/** Boundary rings of a binary mask along pixel edges (foreground on the left: outers CCW, holes CW, in y-up pixel units). */
export function traceMask(b: Uint8Array, w: number, h: number): Ring[] {
  const fg = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && b[y * w + x] === 1
  // vertex (x, y) is a pixel corner; y grows downward here and is flipped at the end
  const next = new Map<number, number[]>()
  const key = (x: number, y: number) => y * (w + 1) + x
  const addE = (x0: number, y0: number, x1: number, y1: number) => {
    const k = key(x0, y0)
    const arr = next.get(k)
    if (arr) arr.push(key(x1, y1)); else next.set(k, [key(x1, y1)])
  }
  for (let y = 0; y <= h; y++) for (let x = 0; x < w; x++) {
    const up = fg(x, y - 1), dn = fg(x, y)
    if (up && !dn) addE(x + 1, y, x, y)   // horizontal edge at y with foreground above (y-down) -> walk left
    else if (dn && !up) addE(x, y, x + 1, y)
  }
  for (let x = 0; x <= w; x++) for (let y = 0; y < h; y++) {
    const l = fg(x - 1, y), r = fg(x, y)
    if (l && !r) addE(x, y, x, y + 1)
    else if (r && !l) addE(x, y + 1, x, y)
  }
  const rings: Ring[] = []
  const kx = (k: number) => k % (w + 1), ky = (k: number) => Math.floor(k / (w + 1))
  for (const [start, outs] of next) {
    while (outs.length) {
      const ring: Pt[] = []
      let prev = start
      let cur = outs.pop()!
      ring.push([kx(start), ky(start)])
      let guard = 0
      while (cur !== start && guard++ < 4 * (w + 1) * (h + 1)) {
        ring.push([kx(cur), ky(cur)])
        const cand = next.get(cur)!
        let pick = 0
        if (cand.length > 1) {
          // at a pixel-diagonal pinch keep the foreground connected: prefer the right turn
          const dx = kx(cur) - kx(prev), dy = ky(cur) - ky(prev)
          pick = cand.findIndex(c => { const ex = kx(c) - kx(cur), ey = ky(c) - ky(cur); return dx * ey - dy * ex < 0 })
          if (pick < 0) pick = 0
        }
        prev = cur
        cur = cand.splice(pick, 1)[0]!
      }
      // drop collinear points, flip to y-up
      const out: Pt[] = []
      for (let i = 0; i < ring.length; i++) {
        const a = ring[(i - 1 + ring.length) % ring.length]!, p = ring[i]!, c = ring[(i + 1) % ring.length]!
        if ((p[0] - a[0]) * (c[1] - p[1]) - (p[1] - a[1]) * (c[0] - p[0]) !== 0) out.push([p[0], h - p[1]])
      }
      if (out.length >= 3) rings.push(out)
    }
  }
  return rings
}

export function percentile(data: ArrayLike<number>, q: number): number {
  const a = Float64Array.from(data).sort()
  const pos = (q / 100) * (a.length - 1)
  const lo = Math.floor(pos), hi = Math.ceil(pos)
  return a[lo]! + (a[hi]! - a[lo]!) * (pos - lo)
}

export { ringArea }

// Job preview images (no matplotlib): toolpaths on the left, the simulated result on the right; and a small thumbnail.
import { segPoints, type Parsed } from './gcode'
import { TOOL_COLORS, shadeHeightmap } from './jobs'

const hex = (c: string) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]

/** Nearest-neighbour resample of an RGBA image. */
function resample(src: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dw * dh * 4)
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const sx = Math.min(sw - 1, Math.floor((x * sw) / dw)), sy = Math.min(sh - 1, Math.floor((y * sh) / dh))
    out.set(src.subarray((sy * sw + sx) * 4, (sy * sw + sx) * 4 + 4), (y * dw + x) * 4)
  }
  return out
}

export function renderPreview(H: Float32Array, nx: number, ny: number, res: number, stock: [number, number, number], parsed: [string, string, Parsed][], panel = 520) {
  const s = Math.min(panel / stock[0], panel / stock[1])
  const pw = Math.max(40, Math.round(stock[0] * s)), ph = Math.max(40, Math.round(stock[1] * s)), pad = 12
  const W = 2 * pw + 3 * pad, Hh = ph + 2 * pad
  const img = new Uint8ClampedArray(W * Hh * 4).fill(255)
  const set = (x: number, y: number, c: number[], a = 1) => {
    if (x < 0 || y < 0 || x >= W || y >= Hh) return
    const o = (y * W + x) * 4
    for (let k = 0; k < 3; k++) img[o + k] = img[o + k]! * (1 - a) + c[k]! * a
  }
  // stock outline (dashed) on the left panel
  for (let x = 0; x < pw; x++) if ((x >> 2) % 2 === 0) { set(pad + x, pad, [128, 128, 128]); set(pad + x, pad + ph - 1, [128, 128, 128]) }
  for (let y = 0; y < ph; y++) if ((y >> 2) % 2 === 0) { set(pad, pad + y, [128, 128, 128]); set(pad + pw - 1, pad + y, [128, 128, 128]) }
  const toPx = (x: number, y: number): [number, number] => [pad + x * s, pad + ph - y * s]
  parsed.forEach(([, , p], pi) => {
    const col = hex(TOOL_COLORS[pi % TOOL_COLORS.length]!)
    for (const sg of p.segs) {
      if (sg.kind === 'rapid' || Math.max(sg.p0[2], sg.p1[2]) > 0) continue
      const pts = sg.kind === 'arc' ? segPoints(sg, 0.1) : [sg.p0, sg.p1]
      for (let k = 1; k < pts.length; k++) {
        const [x0, y0] = toPx(pts[k - 1]![0], pts[k - 1]![1]), [x1, y1] = toPx(pts[k]![0], pts[k]![1])
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
        for (let i = 0; i <= n; i++) set(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), col, 0.8)
      }
    }
  })
  // shaded simulation on the right
  const shade = resample(shadeHeightmap(H, nx, ny, res, Math.min(stock[2], 6)), nx, ny, pw, ph)
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const o = (y * pw + x) * 4
    set(2 * pad + pw + x, pad + y, [shade[o]!, shade[o + 1]!, shade[o + 2]!])
  }
  return { data: img, width: W, height: Hh }
}

export function renderThumbnail(H: Float32Array, nx: number, ny: number, res: number, stock: [number, number, number], size = 160) {
  const k = Math.min(size / nx, size / ny), w = Math.max(1, Math.round(nx * k)), h = Math.max(1, Math.round(ny * k))
  return { data: resample(shadeHeightmap(H, nx, ny, res, Math.min(stock[2], 6)), nx, ny, w, h), width: w, height: h }
}

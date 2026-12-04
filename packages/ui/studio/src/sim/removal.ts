// Cut simulation for the viewer: a height map of the board that the bit carves as playback moves forward.
// Each move is cut as one swept shape (a capsule along the move, the bit's profile across it), so replaying a
// whole job from the start (when scrubbing back) stays quick.
export interface Bit { kind: string; diameter: number; flute_length?: number; stickout?: number; shank?: number; angle?: number | null }
export interface SimProgram { points: number[][]; kinds: number[]; times: number[]; duration_s: number; bit: Bit | null }

export class Removal {
  readonly nx: number; readonly ny: number; readonly res: number
  readonly H: Float32Array
  /** dirty rectangle since the last takeDirty() */
  private d = [Infinity, Infinity, -Infinity, -Infinity]
  // playback cursor
  private prog = 0; private idx = 1; private t = 0
  // snapshots taken while playing forward, so going back doesn't replay the whole job
  private snaps: { T: number; H: Float32Array; prog: number; idx: number; t: number }[] = []
  constructor(readonly stock: number[], readonly progs: SimProgram[], maxCells = 160_000) {
    const [w, l] = stock
    this.res = Math.max(0.25, Math.sqrt((w! * l!) / maxCells))
    this.nx = Math.ceil(w! / this.res) + 1; this.ny = Math.ceil(l! / this.res) + 1
    this.H = new Float32Array(this.nx * this.ny)
  }
  /** Global time = programs one after another. */
  get total() { return this.progs.reduce((a, p) => a + p.duration_s, 0) }
  starts(): number[] { const s: number[] = []; let a = 0; for (const p of this.progs) { s.push(a); a += p.duration_s } return s }
  reset() { this.H.fill(0); this.prog = 0; this.idx = 1; this.t = 0; this.d = [0, 0, this.nx - 1, this.ny - 1] }
  takeDirty(): number[] | null { const d = this.d; if (d[0]! > d[2]!) return null; this.d = [Infinity, Infinity, -Infinity, -Infinity]; return d }

  /** Where the bit is at global time T: [program, x, y, z]. */
  toolAt(T: number): [number, number, number, number] {
    const st = this.starts()
    let pi = 0
    while (pi < this.progs.length - 1 && T >= st[pi + 1]!) pi++
    const p = this.progs[pi]!, t = T - st[pi]!
    const { times, points } = p
    let a = 0, b = times.length - 1
    while (a < b) { const m = (a + b) >> 1; if (times[m]! < t) a = m + 1; else b = m }
    const i = Math.max(1, a)
    const p0 = points[i - 1] ?? points[0]!, p1 = points[i] ?? points[0]!
    const f = times[i]! > times[i - 1]! ? Math.min(1, Math.max(0, (t - times[i - 1]!) / (times[i]! - times[i - 1]!))) : 1
    return [pi, p0[0]! + (p1[0]! - p0[0]!) * f, p0[1]! + (p1[1]! - p0[1]!) * f, p0[2]! + (p1[2]! - p0[2]!) * f]
  }

  /** Bring the board to global time T (cuts forward; going back replays from the start). */
  seek(T: number) {
    const st = this.starts()
    const cur = st[this.prog]! + this.t
    if (T < cur - 1e-9) {
      let s: (typeof this.snaps)[number] | undefined
      for (const x of this.snaps) if (x.T <= T + 1e-9 && (!s || x.T > s.T)) s = x
      if (s) { this.H.set(s.H); this.prog = s.prog; this.idx = s.idx; this.t = s.t; this.d = [0, 0, this.nx - 1, this.ny - 1] }
      else this.reset()
    }
    this.advance(T, st)
    const every = Math.max(1, this.total / 16)
    const last = this.snaps.length ? Math.max(...this.snaps.map(x => x.T)) : 0
    const now = st[this.prog]! + this.t
    if (now - last >= every && this.snaps.length < 24) this.snaps.push({ T: now, H: this.H.slice(), prog: this.prog, idx: this.idx, t: this.t })
  }
  private advance(T: number, st: number[]) {
    while (this.prog < this.progs.length) {
      const p = this.progs[this.prog]!, base = st[this.prog]!
      const tl = Math.min(T - base, p.duration_s)
      const { points: P, kinds: K, times: Ti } = p
      // finish partly cut segment from where we were
      while (this.idx < P.length && Ti[this.idx]! <= tl) {
        const a = this.partial(p, this.idx, this.t), b = P[this.idx]!
        if (K[this.idx] !== 0) this.cut(a, b, p.bit)
        this.t = Ti[this.idx]!; this.idx++
      }
      if (this.idx < P.length && tl > this.t) {
        const a = this.partial(p, this.idx, this.t), b = this.partial(p, this.idx, tl)
        if (K[this.idx] !== 0) this.cut(a, b, p.bit)
        this.t = tl
      }
      if (T - base < p.duration_s - 1e-9 || this.prog === this.progs.length - 1) break
      this.prog++; this.idx = 1; this.t = 0
    }
  }
  private partial(p: SimProgram, i: number, t: number): number[] {
    const a = p.points[i - 1]!, b = p.points[i]!, ta = p.times[i - 1]!, tb = p.times[i]!
    const f = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 1
    return [a[0]! + (b[0]! - a[0]!) * f, a[1]! + (b[1]! - a[1]!) * f, a[2]! + (b[2]! - a[2]!) * f]
  }
  /** Cut the swept bit from a to b (z moves linearly). */
  cut(a: number[], b: number[], bit: Bit | null) {
    if (!bit || (a[2]! >= 0 && b[2]! >= 0)) return
    const r = bit.diameter / 2, res = this.res
    const vAng = bit.kind === 'vbit' ? Math.tan((((bit.angle ?? 60) / 2) * Math.PI) / 180) : 0
    const prof = (d: number) => bit.kind === 'ball' ? r - Math.sqrt(Math.max(r * r - d * d, 0)) : bit.kind === 'vbit' ? d / vAng : 0
    const ax = a[0]!, ay = a[1]!, az = a[2]!, dx = b[0]! - ax, dy = b[1]! - ay, dz = b[2]! - az
    const L2 = dx * dx + dy * dy
    const i0 = Math.max(0, Math.floor((Math.min(ax, b[0]!) - r) / res)), i1 = Math.min(this.nx - 1, Math.ceil((Math.max(ax, b[0]!) + r) / res))
    const j0 = Math.max(0, Math.floor((Math.min(ay, b[1]!) - r) / res)), j1 = Math.min(this.ny - 1, Math.ceil((Math.max(ay, b[1]!) + r) / res))
    if (i0 > i1 || j0 > j1) return
    const H = this.H, nx = this.nx, r2 = r * r
    let any = false
    for (let j = j0; j <= j1; j++) {
      const y = j * res
      for (let i = i0; i <= i1; i++) {
        const x = i * res
        // closest point on the move (in plan); for a sloped move the lowest bit position over this cell is near it
        let u = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0
        u = u < 0 ? 0 : u > 1 ? 1 : u
        const ex = ax + dx * u - x, ey = ay + dy * u - y, d2 = ex * ex + ey * ey
        if (d2 > r2) continue
        let z = az + dz * u + prof(Math.sqrt(d2))
        // a descending move also reaches lower at its far end within the bit's footprint
        if (dz !== 0) {
          const ux = dz < 0 ? 1 : 0, fx = ax + dx * ux - x, fy = ay + dy * ux - y, f2 = fx * fx + fy * fy
          if (f2 <= r2) { const z2 = az + dz * ux + prof(Math.sqrt(f2)); if (z2 < z) z = z2 }
        }
        const k = j * nx + i
        if (z < H[k]!) { H[k] = z; any = true }
      }
    }
    if (any) {
      const d = this.d
      d[0] = Math.min(d[0]!, i0); d[1] = Math.min(d[1]!, j0); d[2] = Math.max(d[2]!, i1); d[3] = Math.max(d[3]!, j1)
    }
  }
  /** Material removed so far (mm³), for the readout. */
  removed(): number { let s = 0; for (const v of this.H) s -= v; return s * this.res * this.res }
}

import { readFileSync } from 'node:fs'

export function loadRgba(name: string) {
  const b = readFileSync(new URL(`../golden/${name}.rgba`, import.meta.url))
  const w = b.readUInt32LE(0), h = b.readUInt32LE(4)
  return { width: w, height: h, data: new Uint8Array(b.buffer, b.byteOffset + 8, w * h * 4) }
}

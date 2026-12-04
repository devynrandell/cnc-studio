// Bill of materials for a 3D CAD document: one row per distinct part (copies of the same linked part are counted together).
import { liveBodies, type Doc3D } from './doc'

export interface BomRow { item: number; name: string; qty: number; /** largest first, mm */ size: [number, number, number]; volume_mm3: number; material: string }
export interface BomBody { id: string; bbox: [number, number, number, number, number, number]; volume_mm3: number }

export function billOfMaterials(doc: Doc3D, bodies: BomBody[], refs: Record<string, Doc3D> = {}): BomRow[] {
  const byId = new Map(doc.features.map(f => [f.id, f]))
  const built = new Map(bodies.map(b => [b.id, b]))
  const rows = new Map<string, BomRow>()
  for (const id of liveBodies(doc)) {
    const f = byId.get(id)!
    if (f.hidden) continue
    const b = built.get(id)
    const key = f.type === 'component' ? `c:${f.source}` : `b:${id}`
    const row = rows.get(key)
    if (row) { row.qty++; continue }
    const size = b ? ([b.bbox[3] - b.bbox[0], b.bbox[4] - b.bbox[1], b.bbox[5] - b.bbox[2]].map(v => Math.round(v * 100) / 100).sort((x, y) => y - x) as [number, number, number]) : [0, 0, 0] as [number, number, number]
    const material = f.type === 'component' ? refs[f.source]?.drawing?.material ?? '' : doc.drawing?.material ?? ''
    rows.set(key, { item: rows.size + 1, name: f.type === 'component' ? f.source_name : f.name, qty: 1, size, volume_mm3: b?.volume_mm3 ?? 0, material })
  }
  return [...rows.values()]
}

export function bomCsv(rows: BomRow[]): string {
  const q = (v: string | number) => { const t = String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }
  return ['Item,Part,Qty,Length (mm),Width (mm),Height (mm),Volume (cm3),Material',
    ...rows.map(r => [r.item, r.name, r.qty, ...r.size, Math.round(r.volume_mm3 / 10) / 100, r.material].map(q).join(','))].join('\n') + '\n'
}

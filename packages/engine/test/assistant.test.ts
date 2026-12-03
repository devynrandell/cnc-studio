import { expect, test } from 'bun:test'
import gold from './golden/assistant.json'
import { interpret } from '../src/assistant'
import { newSpec } from '../src/templates'
const specs = [null, newSpec({ object_type: 'coaster', provenance: { object_type: 'user' } }), newSpec({ object_type: 'sign', shape: 'round', provenance: { object_type: 'user' } }),
  newSpec({ object_type: 'cutting_board', provenance: { object_type: 'user' } })]
test('offline helper reads messages like the Python one', () => {
  let bad = 0
  for (const g of gold as any[]) {
    const r = interpret(g.m, specs[g.si] ?? null, g.p)
    const want = { intent: g.r.intent, object_type: g.r.object_type ?? null, edits: g.r.edits.map((e: any) => ({ ...e, value: typeof e.value === 'number' ? +e.value.toFixed(6) : e.value })), reply: g.r.reply }
    const got = { intent: r.intent, object_type: r.object_type ?? null, edits: r.edits.map(e => ({ ...e, value: typeof e.value === 'number' ? +e.value.toFixed(6) : e.value })), reply: r.reply }
    if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; if (bad < 8) console.log(g.m, g.si, g.p, '\n got ', JSON.stringify(got), '\n want', JSON.stringify(want)) }
  }
  expect(bad).toBe(0)
})

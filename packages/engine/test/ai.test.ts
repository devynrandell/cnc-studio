import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { setFont } from '../src/text'
import { MemoryStore, Studio } from '../src/studio/studio'
import type { FetchLike } from '../src/ai'

beforeAll(() => { const b = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url)); setFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) })

/** A pretend Claude: answers each tool call from a script and records what it was asked. */
function fakeClaude(script: { update_spec?: any[]; make_cad_model?: any[] }, calls: any[] = []): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ headers: init.headers, body })
    const tool = body.tool_choice?.name
    if (!tool) return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'OK' }] }), text: async () => '' }
    const input = (script as any)[tool].shift()
    if (input === 'error401') return { ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }), text: async () => '' }
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', id: 't1', name: tool, input }] }), text: async () => '' }
  }
}
const KEY = 'sk-ant-api03-' + 'x'.repeat(40)

test('the AI reads the message; the agent builds and checks the part', async () => {
  const calls: any[] = []
  const s = new Studio(new MemoryStore(), undefined, undefined, 1, fakeClaude({ update_spec: [
    { intent: 'new', object_type: 'sign', edits: [{ field: 'text', value: 'SHOP' }, { field: 'width_mm', value: 300 }, { field: 'length_mm', value: 100 }, { field: 'material', value: 'oak' }, { field: 'thickness_mm', value: 19.05 }] },
  ] }, calls))
  const set = await s.setAi({ key: KEY })
  expect(set.configured).toBe(true)
  expect((await s.health()).provider.label).toBe('AI')
  const r = await s.chat({ message: 'a sign for my shop, 12 by 4 inches, oak, 3/4 thick, says SHOP' })
  expect(r.provider).toBe('AI')
  expect(r.status).toBe('generated')
  expect(r.dimensions!.width_mm).toBeCloseTo(300, 0)
  const req = calls.find(c => c.body.tool_choice?.name === 'update_spec')
  expect(req.headers['anthropic-dangerous-direct-browser-access']).toBe('true')
  expect(req.body.messages.at(-1).content).toContain('User message: a sign for my shop')
})

test('a free-form part: the AI drafts a CAD model, a bad draft is sent back with the problem, the fixed one is built', async () => {
  const calls: any[] = []
  const board = { id: 'f1', type: 'extrude', shapes: [{ shape: 'rect', x: 0, y: 0, w: 120, h: 90, r: 6 }], height: 19 }
  const s = new Studio(new MemoryStore(), undefined, undefined, 1, fakeClaude({
    update_spec: [{ intent: 'new', object_type: 'custom', edits: [{ field: 'description', value: 'a phone stand' }] }],
    make_cad_model: [
      { summary: 'phone stand', features: [board, { id: 'f2', type: 'cut', shapes: [{ shape: 'rect', x: 0, y: 10, w: 100, h: 12 }], depth: 18.5 }] },   // < 1 mm left: rejected
      { summary: 'phone stand with a 12 mm slot', features: [board, { id: 'f2', type: 'cut', shapes: [{ shape: 'rect', x: 0, y: 10, w: 100, h: 12 }], depth: 12 }, { id: 'f3', type: 'chamfer', size: 2, bit_angle: 90 }] },
    ],
  }, calls))
  await s.setAi({ key: KEY })
  const r = await s.chat({ message: 'make me a phone stand' })
  expect(r.status).toBe('generated')
  expect(r.reply).toContain('phone stand with a 12 mm slot')
  expect(r.used_fallback).toBe(false)
  const cadCalls = calls.filter(c => c.body.tool_choice?.name === 'make_cad_model')
  expect(cadCalls.length).toBe(2)
  expect(JSON.stringify(cadCalls[1].body.messages)).toContain('less than 1 mm of wood')
  const p = await s.project(r.project_id)
  expect(p.spec.cad.features.length).toBe(3)
  expect(p.conversation.at(-1).text).toBe(r.reply)
})

test('a bad key is refused, and an AI outage falls back to the offline helper', async () => {
  const s = new Studio(new MemoryStore(), undefined, undefined, 1, fakeClaude({ update_spec: ['error401'] }))
  await expect(s.setAi({ key: 'hello' })).rejects.toThrow("doesn't look like")
  await s.setAi({ key: KEY })
  const r = await s.chat({ message: 'a 4 inch round coaster' })
  expect(r.provider).toBe('Offline helper')
  expect(r.reply).toContain('The offline helper answered instead')
  await s.setAi({ key: null })
  expect((await s.aiSettings()).configured).toBe(false)
})

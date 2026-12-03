import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import gold from './golden/agent.json'
import { Agent, newConvState } from '../src/agent'
import { Library } from '../src/library'
import { setFont } from '../src/text'
const buf = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url))
setFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))

test('conversations go the same way as with the Python agent', () => {
  const A = new Agent(new Library())
  for (const conv of gold as any[]) {
    const st = newConvState()
    for (const step of conv) {
      const r = A.turn(st, step.msg, step.ans)
      expect(r.status).toBe(step.status)
      expect(r.reply).toBe(step.reply)
      expect(r.questions.map(q => q.id)).toEqual(step.questions)
      expect(r.changes).toEqual(step.changes)
      expect(r.summary).toBe(step.summary)
      if (step.dims) { const a = r.built!.analysis; [a.bbox[3] - a.bbox[0], a.bbox[4] - a.bbox[1], a.bbox[5]].forEach((v, i) => expect(Math.abs(v - step.dims[i])).toBeLessThan(0.3)) }
    }
  }
})

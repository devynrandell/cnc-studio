import { expect, test } from 'bun:test'
import gold from './golden/feeds.json'
import { applyOverride, computeFeeds } from '../src/feeds'
import { Library } from '../src/library'

const lib = new Library()
test('feeds match the Python engine', () => {
  for (const g of gold.feeds) {
    const fs = computeFeeds(lib.materials.get(g.m)!, lib.tools.get(g.t)!, lib.machine)
    expect(fs).toEqual(g.fs as any)
  }
})
test('overrides match the Python engine', () => {
  for (const g of gold.overrides) {
    const t = lib.tools.get(g.t)!
    const [fs, notes] = applyOverride(computeFeeds(lib.materials.get('hardwood')!, t, lib.machine), g.ov as any, t, lib.machine)
    expect(fs).toEqual(g.fs as any)
    expect(notes).toEqual(g.notes)
  }
})

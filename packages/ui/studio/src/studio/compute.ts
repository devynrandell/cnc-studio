// Runs the engine's heavy steps in a Web Worker; the page stays responsive while a carving plans.
import type { ComputeApi } from '@cnc-studio/engine'

type Pending = { res: (v: any) => void; rej: (e: Error) => void; progress?: (f: number, what: string) => void }

export function workerCompute(): ComputeApi {
  let worker: Worker | null = null
  let next = 1
  const pending = new Map<number, Pending>()
  const start = () => {
    worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<any>) => {
      const p = pending.get(e.data.id)
      if (!p) return
      if (e.data.progress) { p.progress?.(...(e.data.progress as [number, string])); return }
      pending.delete(e.data.id)
      if (e.data.error) { const err = new Error(e.data.error.message); err.name = e.data.error.name; p.rej(err) } else p.res(e.data.result)
    }
    worker.onerror = ev => { for (const p of pending.values()) p.rej(new Error(`The engine stopped (${ev.message}). Reload the page and try again.`)); pending.clear(); worker = null }
    return worker
  }
  const call = (fn: string) => (...args: any[]) => new Promise((res, rej) => {
    const id = next++
    const progress = fn === 'runCam' && typeof args[1] === 'function' ? args[1] : undefined
    pending.set(id, { res, rej, progress })
    ;(worker ?? start()).postMessage({ id, fn, args: progress ? [args[0]] : args })
  })
  return new Proxy({} as ComputeApi, { get: (_t, fn: string) => call(fn) })
}

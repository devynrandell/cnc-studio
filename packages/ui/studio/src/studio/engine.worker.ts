/// <reference lib="webworker" />
// The heavy engine work (part building, toolpath planning, the cutting simulation, 3D carvings) off the page's thread.
import { COMPUTE, setFont } from '@cnc-studio/engine'
import fontUrl from '../../../../engine/assets/DejaVuSans-Bold.ttf?url'

const fontReady = fetch(fontUrl).then(r => r.arrayBuffer()).then(setFont)

self.onmessage = async (e: MessageEvent<{ id: number; fn: keyof typeof COMPUTE; args: unknown[] }>) => {
  const { id, fn, args } = e.data
  try {
    await fontReady
    const f = COMPUTE[fn] as (...a: unknown[]) => unknown
    const progress = (frac: number, what: string) => postMessage({ id, progress: [frac, what] })
    const result = await (fn === 'runCam' ? f(args[0], progress) : f(...args))
    const transfer: Transferable[] = []
    if (result && typeof result === 'object') for (const v of Object.values(result)) {
      if (v instanceof ArrayBuffer) transfer.push(v)
      else if (v instanceof Uint8Array && v.byteOffset === 0 && v.byteLength === v.buffer.byteLength) transfer.push(v.buffer as ArrayBuffer)
    }
    postMessage({ id, result }, transfer)
  } catch (err) {
    const x = err as Error
    postMessage({ id, error: { name: x?.name ?? 'Error', message: x?.message ?? String(err) } })
  }
}

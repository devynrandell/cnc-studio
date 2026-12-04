// Promise wrapper around the 3D kernel worker (created on first use).
import type { BuildResult, Doc3D, ViewPaths } from "@cnc-studio/engine";

export type Refs = Record<string, Doc3D>;

let worker: Worker | null = null;
let seq = 1;
const waiting = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
const readyListeners = new Set<(s: "loading" | "ready" | string) => void>();
let state: "idle" | "loading" | "ready" | string = "idle";

function w(): Worker {
  if (worker) return worker;
  state = "loading";
  worker = new Worker(new URL("./kernel.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (ev) => {
    const { id, ok, result, error } = ev.data;
    if (id === -1) { state = ok ? "ready" : `failed: ${error}`; readyListeners.forEach((f) => f(state)); return; }
    if (id === 0) return;
    const p = waiting.get(id);
    if (!p) return;
    waiting.delete(id);
    if (ok) p.res(result); else p.rej(new Error(error));
  };
  worker.onerror = () => { state = "failed: the 3D kernel could not start in this browser."; readyListeners.forEach((f) => f(state)); };
  return worker;
}
const call = <T,>(msg: Record<string, unknown>): Promise<T> => new Promise((res, rej) => { const id = seq++; waiting.set(id, { res, rej }); w().postMessage({ id, ...msg }); });

export const kernel3d = {
  start: () => { w(); return state; },
  state: () => state,
  onState: (f: (s: string) => void) => { readyListeners.add(f); return () => { readyListeners.delete(f); }; },
  build: (doc: Doc3D, quality: "draft" | "fine" = "draft", refs: Refs = {}) => call<BuildResult>({ op: "build", doc, quality, refs }),
  project: (doc: Doc3D, ids?: string[], refs: Refs = {}) => call<ViewPaths[]>({ op: "project", doc, ids, refs }),
  export: (doc: Doc3D, format: "step" | "stl", ids?: string[], refs: Refs = {}) => call<Uint8Array>({ op: "export", doc, format, ids, refs }),
};

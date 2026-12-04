// FreeCAD's sketch solver (planegcs, ~0.5 MB WebAssembly), loaded once when a sketch is first opened.
import { GcsWrapper, init_planegcs_module } from "@salusoft89/planegcs";
import wasmUrl from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import type { Gcs } from "@cnc-studio/engine";

let ready: Promise<Gcs> | null = null;
export function sketchSolver(): Promise<Gcs> {
  const r: Promise<Gcs> = ready ?? init_planegcs_module({ locateFile: () => wasmUrl }).then((mod: any) => new GcsWrapper(new mod.GcsSystem()) as unknown as Gcs);
  ready = r;
  return r;
}

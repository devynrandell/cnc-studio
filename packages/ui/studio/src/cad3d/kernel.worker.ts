/// <reference lib="webworker" />
// The OpenCASCADE kernel runs here, away from the page, and only loads when the 3D CAD tab is opened.
import * as replicad from "replicad";
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { buildDoc, exportDoc, initKernel, projectDoc, type Doc3D } from "@cnc-studio/engine";

const ready = initKernel(replicad as any, opencascade as any, wasmUrl);

self.onmessage = async (ev: MessageEvent<{ id: number; op: "build" | "export" | "project"; doc: Doc3D; format?: "step" | "stl"; ids?: string[]; quality?: "draft" | "fine"; refs?: Record<string, Doc3D> }>) => {
  const { id, op, doc } = ev.data;
  try {
    await ready;
    if (op === "build") {
      const r = await buildDoc(doc, ev.data.quality ?? "draft", ev.data.refs ?? {});
      const transfer = r.bodies.flatMap((b) => [b.vertices.buffer, b.normals.buffer, b.triangles.buffer, b.edges.buffer]);
      (self as unknown as Worker).postMessage({ id, ok: true, result: r }, transfer as Transferable[]);
    } else if (op === "project") {
      (self as unknown as Worker).postMessage({ id, ok: true, result: await projectDoc(doc, ev.data.ids, ev.data.refs ?? {}) });
    } else {
      const bytes = await exportDoc(doc, ev.data.format ?? "step", ev.data.ids, ev.data.refs ?? {});
      (self as unknown as Worker).postMessage({ id, ok: true, result: bytes }, [bytes.buffer]);
    }
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: e instanceof Error ? e.message : "The 3D kernel failed." });
  }
};
(self as unknown as Worker).postMessage({ id: 0, ok: true, result: "loading" });
ready.then(() => (self as unknown as Worker).postMessage({ id: -1, ok: true, result: "ready" }), (e) => (self as unknown as Worker).postMessage({ id: -1, ok: false, error: String(e?.message ?? e) }));

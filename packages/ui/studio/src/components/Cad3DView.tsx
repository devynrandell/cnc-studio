import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { BodyMesh, SketchWire } from "@cnc-studio/engine";

const PALETTE = [0x5ab0ff, 0xf0a04b, 0x7fd18b, 0xd88cf0, 0xf27a7a, 0x6fd6d0, 0xe8d36a];
export const bodyColor = (i: number, c: string | null) => (c ? new THREE.Color(c).getHex() : PALETTE[i % PALETTE.length]!);

/** three.js view of CAD bodies: Z up, orbit/pan/zoom, click to select (shift adds), a grid on Z0, edges drawn on top. */
export function Cad3DView({ bodies, sketches = [], selected, onSelect, fitKey, onSnapshot }: {
  bodies: BodyMesh[]; sketches?: SketchWire[]; selected: string[]; onSelect: (id: string | null, add: boolean) => void;
  /** change to re-frame the camera on everything */ fitKey: number;
  /** receives a PNG data URL of the view after each redraw (for the project thumbnail) */ onSnapshot?: (png: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; group: THREE.Group; render: () => void } | null>(null);
  const sel = useRef(onSelect); sel.current = onSelect;

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1016);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);
    camera.position.set(160, -220, 160);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(1, -1.5, 2); scene.add(sun);
    const grid = new THREE.GridHelper(400, 40, 0x2c3f55, 0x1a2633); grid.rotation.x = Math.PI / 2; scene.add(grid);
    const axes = new THREE.AxesHelper(30); scene.add(axes);
    const group = new THREE.Group(); scene.add(group);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);
    const resize = () => { const w = el.clientWidth, h = Math.max(240, el.clientHeight); renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); render(); };
    const ro = new ResizeObserver(resize); ro.observe(el); resize();
    // click (not drag) selects
    let down: [number, number] | null = null;
    const onDown = (e: PointerEvent) => { down = [e.clientX, e.clientY]; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) { down = null; return; }
      down = null;
      const r = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObjects(group.children.filter((o) => (o as THREE.Mesh).isMesh), false)[0];
      sel.current(hit ? (hit.object.userData.id as string) : null, e.shiftKey || e.metaKey || e.ctrlKey);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    ctx.current = { renderer, scene, camera, controls, group, render };
    return () => { ro.disconnect(); controls.dispose(); renderer.dispose(); el.removeChild(renderer.domElement); ctx.current = null; };
  }, []);

  // bodies
  useEffect(() => {
    const c = ctx.current; if (!c) return;
    for (const o of [...c.group.children]) { c.group.remove(o); (o as THREE.Mesh).geometry?.dispose(); ((o as THREE.Mesh).material as THREE.Material)?.dispose?.(); }
    bodies.forEach((b, i) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(b.vertices, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(b.normals, 3));
      g.setIndex(new THREE.BufferAttribute(b.triangles, 1));
      const on = selected.includes(b.id);
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: bodyColor(i, b.color), metalness: 0.15, roughness: 0.55, emissive: on ? 0x224466 : 0x000000,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      m.userData.id = b.id;
      c.group.add(m);
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.BufferAttribute(b.edges, 3));
      c.group.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: on ? 0x9fe0ff : 0x0d1218 })));
    });
    for (const w of sketches) {
      for (const [arr, col] of [[w.lines, selected.includes(w.id) ? 0xffd84a : 0xf0c040], [w.construction, 0x5aa0ff]] as const) {
        if (!arr.length) continue;
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(arr, 3));
        c.group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col, depthTest: false, transparent: true })));
      }
    }
    c.render();
    if (onSnapshot && bodies.length) { try { onSnapshot(c.renderer.domElement.toDataURL("image/png")); } catch { /* tainted or lost context */ } }
  }, [bodies, sketches, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  // frame everything
  useEffect(() => {
    const c = ctx.current; if (!c || (!bodies.length && !sketches.length)) return;
    const box = new THREE.Box3();
    for (const b of bodies) box.union(new THREE.Box3(new THREE.Vector3(b.bbox[0], b.bbox[1], b.bbox[2]), new THREE.Vector3(b.bbox[3], b.bbox[4], b.bbox[5])));
    for (const w of sketches) for (let i = 0; i < w.lines.length; i += 3) box.expandByPoint(new THREE.Vector3(w.lines[i], w.lines[i + 1], w.lines[i + 2]));
    if (box.isEmpty()) return;
    const ctr = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length() || 50;
    c.controls.target.copy(ctr);
    c.camera.position.copy(ctr.clone().add(new THREE.Vector3(0.7, -1, 0.75).normalize().multiplyScalar(size * 1.4)));
    c.camera.near = size / 1000; c.camera.far = size * 100; c.camera.updateProjectionMatrix();
    c.controls.update(); c.render();
  }, [fitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const view = (dir: [number, number, number]) => {
    const c = ctx.current; if (!c) return;
    const d = c.camera.position.distanceTo(c.controls.target);
    c.camera.position.copy(c.controls.target.clone().add(new THREE.Vector3(...dir).normalize().multiplyScalar(d)));
    c.controls.update(); c.render();
  };
  return (
    <div className="cad3d-view">
      <div ref={host} className="cad3d-canvas" />
      <div className="cad3d-views" role="group" aria-label="Views">
        {([["Iso", [0.7, -1, 0.75]], ["Top", [0, -0.0001, 1]], ["Front", [0, -1, 0]], ["Right", [1, 0, 0]]] as const).map(([l, d]) => (
          <button key={l} className="chip" onClick={() => view(d as [number, number, number])}>{l}</button>
        ))}
      </div>
    </div>
  );
}

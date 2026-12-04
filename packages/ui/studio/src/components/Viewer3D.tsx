import { bed as bedSize } from "../bed";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

export const MATERIAL_COLOR: Record<string, { color: number; opacity?: number }> = {
  pine: { color: 0xe3b979 }, hardwood: { color: 0x7b4b2c }, plywood: { color: 0xd4a96a }, mdf: { color: 0xa78560 },
  acrylic: { color: 0x9fd8ff, opacity: 0.7 }, hdpe: { color: 0xeeeeee }, aluminium_6061: { color: 0xb9c1c9 },
};


export interface DimLabels { width: string; length: string; thickness: string }

/** Lines drawn flat on the sketch plane (sketch shapes, measurement lines, snap dots). */
export interface OverlayLine { pts: [number, number][]; closed?: boolean; color: string; dashed?: boolean }
/** HTML labels pinned to a point on the sketch plane. */
export interface OverlayLabel { id: string; x: number; y: number; text: string; className?: string; onClick?: () => void }
/** Pointer events turned into millimetres on the plane z = planeZ (the top of the part). */
export interface DrawHandlers {
  planeZ: number;
  onDown: (x: number, y: number) => void;
  onMove: (x: number, y: number) => void;
  onUp: (x: number, y: number) => void;
  onDouble?: () => void;
  onCancel?: () => void;
}

// camera positions survive rebuilds (the STL reloads after every change)
const savedViews = new Map<string, { pos: THREE.Vector3; target: THREE.Vector3 }>();

/** three.js STL viewer: one-finger orbit, pinch zoom, two-finger pan; bed grid; HTML dimension labels projected from 3D.
 *  With `draw` set, one finger / the left button draws on the top face instead, and two fingers / the right button turn the view. */
export function Viewer3D({ stlUrl, material, dims, viewKey, draw, overlay, labels, modelCentre }: {
  stlUrl: string; material: string | null; dims: DimLabels | null; viewKey?: string;
  draw?: DrawHandlers | null; overlay?: OverlayLine[]; labels?: OverlayLabel[];
  /** Centre of the part in sketch coordinates; the built part is centred on the bed, so the overlay is shifted to match. */
  modelCentre?: [number, number];
}) {
  const bed: [number, number] = [bedSize.w, bedSize.h];
  const host = useRef<HTMLDivElement>(null);
  const lw = useRef<HTMLDivElement>(null);
  const ll = useRef<HTMLDivElement>(null);
  const lt = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; controls: OrbitControls; render: () => void } | null>(null);
  const drawRef = useRef<DrawHandlers | null | undefined>(draw);
  drawRef.current = draw;
  const labelData = useRef<OverlayLabel[]>(labels ?? []);
  labelData.current = labels ?? [];
  const labelEls = useRef(new Map<string, HTMLDivElement>());
  const centreRef = useRef(modelCentre);
  centreRef.current = modelCentre;
  const shift = useRef(new THREE.Vector2());           // sketch coordinates + shift = scene coordinates
  const overlayGroup = useRef<THREE.Group | null>(null);

  useEffect(() => {
    const el = host.current!;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05080d);
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    camera.up.set(0, 0, 1);                                   // CAD convention: Z is up
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = "none";
    renderer.domElement.style.display = "block";

    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.0); key.position.set(-250, -300, 500); scene.add(key);
    const fill = new THREE.DirectionalLight(0xfff0e0, 0.7); fill.position.set(400, 200, 150); scene.add(fill);

    // bed: 10 mm grid with the machine's work area outlined
    const grid = new THREE.GridHelper(Math.max(bed[0], bed[1]), Math.max(bed[0], bed[1]) / 10, 0x1d6e80, 0x0d2a36);
    grid.rotation.x = Math.PI / 2; grid.position.z = -0.2; scene.add(grid);
    const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector3(x * bed[0] / 2, y * bed[1] / 2, -0.1))), new THREE.LineBasicMaterial({ color: 0x3fe0ff }));
    scene.add(outline);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.screenSpacePanning = true;
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    controls.minDistance = 20; controls.maxDistance = 2500;
    controls.maxPolarAngle = Math.PI * 0.95;

    let size = new THREE.Vector3(100, 100, 10);
    let centre = new THREE.Vector3();
    let loaded = false;
    const project = (p: THREE.Vector3) => {
      const v = p.clone().project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      return { vis: v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2, x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height };
    };
    const place = (div: HTMLDivElement | null | undefined, p: THREE.Vector3, show = true) => {
      if (!div) return;
      const q = project(p);
      div.style.display = show && loaded && q.vis ? "block" : "none";
      div.style.transform = `translate(-50%,-50%) translate(${q.x}px,${q.y}px)`;
    };
    const render = () => {
      renderer.render(scene, camera);
      const [w, l, t] = [size.x, size.y, size.z];
      place(lw.current, new THREE.Vector3(centre.x, centre.y - l / 2 - 8, t));
      place(ll.current, new THREE.Vector3(centre.x + w / 2 + 8, centre.y, t));
      place(lt.current, new THREE.Vector3(centre.x + w / 2 + 8, centre.y - l / 2 - 8, t / 2));
      const z = drawRef.current?.planeZ ?? t;
      for (const lab of labelData.current) place(labelEls.current.get(lab.id), new THREE.Vector3(lab.x + shift.current.x, lab.y + shift.current.y, z));
    };
    controls.addEventListener("change", () => {
      if (viewKey) savedViews.set(viewKey, { pos: camera.position.clone(), target: controls.target.clone() });
      render();
    });

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h; camera.updateProjectionMatrix(); render();
    };
    const ro = new ResizeObserver(resize); ro.observe(el);

    const mc = MATERIAL_COLOR[material ?? "hardwood"] ?? MATERIAL_COLOR.hardwood;
    const mat = new THREE.MeshStandardMaterial({ color: mc.color, roughness: 0.75, metalness: material === "aluminium_6061" ? 0.8 : 0.0, transparent: !!mc.opacity, opacity: mc.opacity ?? 1,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    let mesh: THREE.Mesh | null = null;
    new STLLoader().load(stlUrl, (geo) => {
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      size = bb.getSize(new THREE.Vector3());
      centre = bb.getCenter(new THREE.Vector3());
      const mc = centreRef.current;
      shift.current.set(mc ? centre.x - mc[0] : 0, mc ? centre.y - mc[1] : 0);
      overlayGroup.current?.position.set(shift.current.x, shift.current.y, 0);
      mesh = new THREE.Mesh(geo, mat); scene.add(mesh);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 35), new THREE.LineBasicMaterial({ color: 0x3fe0ff, transparent: true, opacity: 0.55 }));
      mesh.add(edges);
      const saved = viewKey ? savedViews.get(viewKey) : undefined;
      if (saved) {
        camera.position.copy(saved.pos); controls.target.copy(saved.target);
      } else {
        const r = Math.max(size.x, size.y);
        camera.position.set(centre.x + r * 0.2, centre.y - r * 1.25, r * 1.0);
        controls.target.set(centre.x, centre.y, size.z / 2);
      }
      controls.update();
      loaded = true; render();
    });

    // drawing on the top face
    const ray = new THREE.Raycaster();
    const hitPlane = (e: PointerEvent | MouseEvent): [number, number] | null => {
      const d = drawRef.current;
      if (!d) return null;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const out = new THREE.Vector3();
      return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -d.planeZ), out) ? [out.x - shift.current.x, out.y - shift.current.y] : null;
    };
    const touches = new Set<number>();
    let drawing = false;
    const onDown = (e: PointerEvent) => {
      touches.add(e.pointerId);
      const d = drawRef.current;
      if (!d) return;
      if (touches.size > 1) { if (drawing) { drawing = false; d.onCancel?.(); } return; }
      if (e.button !== 0) return;
      const q = hitPlane(e);
      if (!q) return;
      drawing = true;
      d.onDown(q[0], q[1]);
    };
    const onMove = (e: PointerEvent) => {
      const d = drawRef.current;
      if (!d || touches.size > 1) return;
      const q = hitPlane(e);
      if (q) d.onMove(q[0], q[1]);
    };
    const onUp = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      const d = drawRef.current;
      if (!d || !drawing) return;
      drawing = false;
      const q = hitPlane(e);
      if (q) d.onUp(q[0], q[1]);
    };
    const onDbl = () => drawRef.current?.onDouble?.();
    const cv = renderer.domElement;
    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    cv.addEventListener("dblclick", onDbl);

    ctx.current = { scene, camera, renderer, controls, render };
    return () => {
      ctx.current = null;
      cv.removeEventListener("pointerdown", onDown); cv.removeEventListener("pointermove", onMove); cv.removeEventListener("dblclick", onDbl);
      window.removeEventListener("pointerup", onUp); window.removeEventListener("pointercancel", onUp);
      ro.disconnect(); controls.dispose(); renderer.dispose();
      mesh?.geometry.dispose(); mat.dispose(); grid.dispose(); outline.geometry.dispose();
      el.removeChild(renderer.domElement);
    };
  }, [stlUrl, material, viewKey]);

  // draw mode: the left button / one finger draws, the right button / two fingers turn the view
  const drawOn = !!draw;
  useEffect(() => {
    const c = ctx.current?.controls;
    if (!c) return;
    const NONE = -1 as unknown as THREE.MOUSE;
    c.mouseButtons = drawOn ? { LEFT: NONE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE } : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    c.touches = drawOn ? { ONE: -1 as unknown as THREE.TOUCH, TWO: THREE.TOUCH.DOLLY_ROTATE } : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  }, [drawOn, stlUrl]);

  // sketch overlay, redrawn whenever the shapes change (without reloading the part)
  const planeZ = draw?.planeZ ?? 0;
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    const group = new THREE.Group();
    group.renderOrder = 10;
    for (const o of overlay ?? []) {
      if (o.pts.length < 2) continue;
      const geo = new THREE.BufferGeometry().setFromPoints(o.pts.map(([x, y]) => new THREE.Vector3(x, y, planeZ + 0.05)));
      const m = o.dashed
        ? new THREE.LineDashedMaterial({ color: o.color, dashSize: 4, gapSize: 3, depthTest: false, transparent: true })
        : new THREE.LineBasicMaterial({ color: o.color, depthTest: false, transparent: true });
      const line = o.closed ? new THREE.LineLoop(geo, m) : new THREE.Line(geo, m);
      if (o.dashed) line.computeLineDistances();
      line.renderOrder = 10;
      group.add(line);
    }
    group.position.set(shift.current.x, shift.current.y, 0);
    overlayGroup.current = group;
    c.scene.add(group);
    c.render();
    return () => {
      if (overlayGroup.current === group) overlayGroup.current = null;
      c.scene.remove(group);
      group.traverse((o) => { if (o instanceof THREE.Line) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
      c.render();
    };
  }, [overlay, planeZ, stlUrl]);

  // keep labels in place after they change
  useEffect(() => { ctx.current?.render(); }, [labels]);

  return (
    <div ref={host} className="viewer" role="img" aria-label={draw ? "3D view of your part: draw on its top face. Right-drag or two fingers to turn it." : "3D preview of your part. Drag to turn, pinch to zoom, two fingers to move."}>
      {dims && <>
        <div ref={lw} className="dimlabel">↔ {dims.width}</div>
        <div ref={ll} className="dimlabel">↕ {dims.length}</div>
        <div ref={lt} className="dimlabel">⇕ {dims.thickness}</div>
      </>}
      {(labels ?? []).map((lab) => (
        <div key={lab.id} ref={(n) => { if (n) labelEls.current.set(lab.id, n); else labelEls.current.delete(lab.id); }}
          className={`dim3d ${lab.className ?? ""}`} onPointerDown={(e) => e.stopPropagation()} onClick={lab.onClick}
          role={lab.onClick ? "button" : undefined} tabIndex={lab.onClick ? 0 : undefined}>{lab.text}</div>
      ))}
      <div className="viewer-hint dim small">{draw ? "Draw on the top face · right-drag or two fingers to turn · scroll or pinch to zoom" : "Drag to turn · pinch to zoom · two fingers to move"}</div>
    </div>
  );
}

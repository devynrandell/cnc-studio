import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { SimEvent, Toolpath, ToolpathBit } from "../api/types";
import { Removal } from "../sim/removal";

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const SPEEDS = [1, 10, 50, 200];
const f1 = (v: number) => (Math.round(v * 10) / 10).toString();

/** What each problem means, in plain words. */
export function eventText(e: SimEvent): string {
  switch (e.kind) {
    case "rapid": return `Fast move (G0) through the wood, up to ${f1(e.value)} mm deep. The bit would be dragged through at full speed.`;
    case "overload": return `The bit takes ${f1(e.value)} mm in one pass, more than it safely can. It could snap or stall.`;
    case "plunge": return `The bit plunges ${f1(e.value)} mm straight down into the wood in one go.`;
    case "holder": return `The collet would rub the wood (${f1(e.value)} mm). Use a longer bit, stick it out further, or cut shallower.`;
    case "gouge": return `Cuts ${f1(e.value)} mm deeper than the design${e.area_mm2 ? ` over ${f1(e.area_mm2)} mm²` : ""}.`;
    case "travel": return "Moves outside the machine's work area.";
    case "spoilboard": return `Cuts ${f1(e.value)} mm into the spoilboard.`;
  }
}

/**
 * Cut simulation: replays the job on a virtual board before the real cut.
 * Routers/mills carve a height map with the real bit and collet; lasers burn and plasma cuts a texture.
 * Problems found by the simulation are listed, marked on the board and on the timeline, and can pause playback.
 */
export function CutSim({ data }: { data: Toolpath }) {
  const mode = data.mode ?? "router";
  const host = useRef<HTMLDivElement>(null);
  const [T, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(10);
  const [stopAtProblems, setStopAtProblems] = useState(true);
  const [paths, setPaths] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [readout, setReadout] = useState({ prog: 0, z: 0 });
  const api = useRef<{ setTime: (t: number) => void; setPaths: (b: boolean) => void; focus: (e: SimEvent | null) => void } | null>(null);

  const starts = useMemo(() => { const s: number[] = []; let a = 0; for (const p of data.programs) { s.push(a); a += p.duration_s; } return s; }, [data]);
  const total = useMemo(() => data.programs.reduce((a, p) => a + p.duration_s, 0), [data]);
  const events = useMemo(() => data.programs.flatMap((p, pi) => (p.events ?? []).map((e) => ({ ...e, prog: pi, T: starts[pi] + e.t }))).sort((a, b) => a.T - b.T), [data, starts]);
  const fails = events.filter((e) => e.severity === "fail").length;

  useEffect(() => { setT(0); setPlaying(false); setSel(null); }, [data]);

  useEffect(() => {
    const el = host.current!;
    const [sw, sh, st] = data.stock as [number, number, number];
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x05080d);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 8000); camera.up.set(0, 0, 1);
    const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    el.appendChild(renderer.domElement); renderer.domElement.style.touchAction = "none"; renderer.domElement.style.display = "block";
    scene.add(new THREE.HemisphereLight(0xdfeaff, 0x1a140c, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(sw * 0.2, -sh * 0.6, Math.max(sw, sh) * 1.2); scene.add(sun);
    const grid = new THREE.GridHelper(Math.max(sw, sh) * 1.4, 28, 0x1d6e80, 0x0d2a36); grid.rotation.x = Math.PI / 2; grid.position.set(sw / 2, sh / 2, -st - 0.3); scene.add(grid);
    const disposers: (() => void)[] = [];
    const track = <T extends { dispose: () => void }>(o: T) => { disposers.push(() => o.dispose()); return o; };

    // ------------------------------------------------------------------ the board
    let seekTo: (t: number) => void = () => undefined;
    let marker: THREE.Object3D;
    let headExtra: ((on: boolean, z: number) => void) | null = null;
    const progAt = (t: number) => { let pi = 0; while (pi < data.programs.length - 1 && t >= starts[pi + 1]) pi++; return pi; };
    const pointAt = (t: number): [number, number, number, number, number] => {
      const pi = progAt(t), p = data.programs[pi], tt = t - starts[pi];
      let a = 0, b = p.times.length - 1;
      while (a < b) { const m = (a + b) >> 1; if (p.times[m] < tt) a = m + 1; else b = m; }
      const i = Math.max(1, a), p0 = p.points[i - 1] ?? p.points[0], p1 = p.points[i] ?? p.points[0];
      const f = p.times[i] > p.times[i - 1] ? Math.min(1, Math.max(0, (tt - p.times[i - 1]) / (p.times[i] - p.times[i - 1]))) : 1;
      return [pi, p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f, p0[2] + (p1[2] - p0[2]) * f, i];
    };

    if (mode === "router") {
      const sim = new Removal(data.stock, data.programs.map((p) => ({ points: p.points, kinds: p.kinds, times: p.times, duration_s: p.duration_s, bit: p.bit ?? null })));
      const { nx, ny, res, H } = sim;
      // top surface
      const pos = new Float32Array(nx * ny * 3), nor = new Float32Array(nx * ny * 3), col = new Float32Array(nx * ny * 3);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = (j * nx + i) * 3; pos[k] = Math.min(i * res, sw); pos[k + 1] = Math.min(j * res, sh); nor[k + 2] = 1; }
      const idx = new Uint32Array((nx - 1) * (ny - 1) * 6); let q = 0;
      for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1; idx[q++] = a; idx[q++] = b; idx[q++] = d; idx[q++] = a; idx[q++] = d; idx[q++] = c; }
      const geo = track(new THREE.BufferGeometry());
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      const top = new THREE.Mesh(geo, track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide })));
      scene.add(top);
      // the board's sides follow the cut edge
      const per: number[] = [];
      for (let i = 0; i < nx; i++) per.push(i);
      for (let j = 1; j < ny; j++) per.push(j * nx + nx - 1);
      for (let i = nx - 2; i >= 0; i--) per.push((ny - 1) * nx + i);
      for (let j = ny - 2; j > 0; j--) per.push(j * nx);
      per.push(0);
      const spos = new Float32Array(per.length * 6), sidx: number[] = [];
      per.forEach((k, n) => { const x = pos[k * 3], y = pos[k * 3 + 1]; spos.set([x, y, 0, x, y, -st], n * 6); if (n) { const a = (n - 1) * 2, b = n * 2; sidx.push(a, b, a + 1, b, b + 1, a + 1); } });
      const sgeo = track(new THREE.BufferGeometry()); sgeo.setAttribute("position", new THREE.BufferAttribute(spos, 3)); sgeo.setIndex(sidx); sgeo.computeVertexNormals();
      scene.add(new THREE.Mesh(sgeo, track(new THREE.MeshStandardMaterial({ color: 0x9c7046, roughness: 0.9, side: THREE.DoubleSide }))));
      const WOOD = [0.84, 0.66, 0.43], DEEP = [0.5, 0.33, 0.19], HOLE = [0.16, 0.17, 0.18];
      const refresh = (d: number[]) => {
        const i0 = Math.max(0, d[0] - 1), j0 = Math.max(0, d[1] - 1), i1 = Math.min(nx - 1, d[2] + 1), j1 = Math.min(ny - 1, d[3] + 1);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const k = j * nx + i, h = H[k];
          pos[k * 3 + 2] = h;
          const hx = (H[j * nx + Math.min(nx - 1, i + 1)] - H[j * nx + Math.max(0, i - 1)]) / (2 * res), hy = (H[Math.min(ny - 1, j + 1) * nx + i] - H[Math.max(0, j - 1) * nx + i]) / (2 * res);
          const L = Math.hypot(hx, hy, 1); nor[k * 3] = -hx / L; nor[k * 3 + 1] = -hy / L; nor[k * 3 + 2] = 1 / L;
          const c = h <= -st + 0.02 ? HOLE : (() => { const f = Math.min(1, -h / st); return [WOOD[0] + (DEEP[0] - WOOD[0]) * f, WOOD[1] + (DEEP[1] - WOOD[1]) * f, WOOD[2] + (DEEP[2] - WOOD[2]) * f]; })();
          col.set(c, k * 3);
        }
        per.forEach((k, n) => { spos[n * 6 + 2] = H[k]; });
        geo.attributes.position.needsUpdate = true; geo.attributes.normal.needsUpdate = true; geo.attributes.color.needsUpdate = true; sgeo.attributes.position.needsUpdate = true;
        geo.computeBoundingSphere();
      };
      refresh([0, 0, nx - 1, ny - 1]);
      // the bit, its shank and the collet (tip at the group's origin)
      const tool = new THREE.Group(); scene.add(tool);
      const metal = track(new THREE.MeshStandardMaterial({ color: 0xc9d2da, metalness: 0.8, roughness: 0.3 }));
      const flutes = track(new THREE.MeshStandardMaterial({ color: 0xffc35a, metalness: 0.6, roughness: 0.35 }));
      const nut = track(new THREE.MeshStandardMaterial({ color: 0x5c6670, metalness: 0.7, roughness: 0.4 }));
      const up = (m: THREE.Mesh) => { m.rotation.x = Math.PI / 2; return m; };
      const buildTool = (b: ToolpathBit | null | undefined) => {
        tool.clear();
        const d = b?.diameter ?? 6.35, r = d / 2, fl = b?.flute_length ?? 20, so = b?.stickout ?? Math.max(fl + 5, 25), sh = (b?.shank ?? d) / 2;
        if (b?.kind === "vbit") {
          const ang = (((b.angle ?? 60) / 2) * Math.PI) / 180, h = Math.min(fl, r / Math.tan(ang));
          const cone = up(new THREE.Mesh(track(new THREE.ConeGeometry(r, h, 32)), flutes)); cone.rotation.x = -Math.PI / 2; cone.position.z = h / 2; tool.add(cone);
          const rest = up(new THREE.Mesh(track(new THREE.CylinderGeometry(r, r, Math.max(0.1, fl - h), 32)), flutes)); rest.position.z = h + (fl - h) / 2; tool.add(rest);
        } else {
          const body = up(new THREE.Mesh(track(new THREE.CylinderGeometry(r, r, b?.kind === "ball" ? fl - r : fl, 32)), flutes));
          body.position.z = b?.kind === "ball" ? r + (fl - r) / 2 : fl / 2; tool.add(body);
          if (b?.kind === "ball") { const s = new THREE.Mesh(track(new THREE.SphereGeometry(r, 24, 12)), flutes); s.position.z = r; tool.add(s); }
        }
        const shank = up(new THREE.Mesh(track(new THREE.CylinderGeometry(sh, sh, Math.max(0.1, so - fl), 24)), metal)); shank.position.z = fl + (so - fl) / 2; tool.add(shank);
        const hr = Math.max(sh * 2, r) + 6;
        const collet = up(new THREE.Mesh(track(new THREE.CylinderGeometry(hr, hr * 0.8, 16, 32)), nut)); collet.position.z = so + 8; tool.add(collet);
      };
      let shownProg = -1;
      marker = tool;
      seekTo = (t: number) => {
        sim.seek(t);
        const d = sim.takeDirty(); if (d) refresh(d);
        const [pi, x, y, z] = pointAt(t);
        if (pi !== shownProg) { buildTool(data.programs[pi].bit); shownProg = pi; }
        tool.position.set(x, y, z);
      };
    } else {
      // laser / plasma: the board or plate top is a picture the beam burns / the torch cuts into
      const sc = Math.min(6, 2048 / Math.max(sw, sh));
      const cv = document.createElement("canvas"); cv.width = Math.max(2, Math.round(sw * sc)); cv.height = Math.max(2, Math.round(sh * sc));
      const g = cv.getContext("2d")!;
      const mk = () => { const c = document.createElement("canvas"); c.width = cv.width; c.height = cv.height; return c; };
      const heatCv = mk(), cutCv = mk(), plateCv = mk();
      const hg = heatCv.getContext("2d")!, kg = cutCv.getContext("2d")!;
      const pg = plateCv.getContext("2d")!;
      pg.fillStyle = "#7d868d"; pg.fillRect(0, 0, cv.width, cv.height);
      for (let n = 0; n < 900; n++) { pg.fillStyle = `rgba(${Math.random() < 0.5 ? "255,255,255" : "0,0,0"},0.035)`; pg.fillRect(Math.random() * cv.width, Math.random() * cv.height, 40 * Math.random() + 4, 1.2); }
      const compose = () => { g.drawImage(plateCv, 0, 0); g.drawImage(heatCv, 0, 0); g.drawImage(cutCv, 0, 0); };
      const base = () => {
        if (mode === "plasma") { hg.clearRect(0, 0, cv.width, cv.height); kg.clearRect(0, 0, cv.width, cv.height); compose(); }
        else { g.fillStyle = "#d9b98c"; g.fillRect(0, 0, cv.width, cv.height); for (let n = 0; n < 160; n++) { g.strokeStyle = "rgba(140,96,50,0.12)"; g.lineWidth = 1 + Math.random() * 2; const y = Math.random() * cv.height; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(cv.width / 3, y + 8, (2 * cv.width) / 3, y - 8, cv.width, y + 4); g.stroke(); } }
      };
      base();
      const tex = track(new THREE.CanvasTexture(cv)); tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
      const side = track(new THREE.MeshStandardMaterial({ color: mode === "plasma" ? 0x5f676d : 0xb08a5c, roughness: 0.8, metalness: mode === "plasma" ? 0.5 : 0 }));
      const topM = track(new THREE.MeshStandardMaterial({ map: tex, roughness: mode === "plasma" ? 0.55 : 0.85, metalness: mode === "plasma" ? 0.45 : 0 }));
      const board = new THREE.Mesh(track(new THREE.BoxGeometry(sw, sh, st)), [side, side, side, side, topM, side]);
      board.position.set(sw / 2, sh / 2, -st / 2); scene.add(board);
      const kerf = Math.max(1, (data.kerf_mm ?? (mode === "plasma" ? 1.5 : 0.15)) * sc);
      const X = (x: number) => x * sc, Y = (y: number) => (sh - y) * sc;
      // cursor of what's been drawn
      let cp = 0, ci = 1, dirty = false;
      const drawSeg = (pi: number, i: number) => {
        const p = data.programs[pi], a = p.points[i - 1], b = p.points[i];
        if (p.kinds[i] === 0) return;
        if (mode === "laser") {
          const pw = p.power?.[i] ?? 1; if (pw <= 0) return;
          g.strokeStyle = `rgba(38,20,6,${0.18 + 0.7 * pw})`; g.lineWidth = kerf; g.lineCap = "round";
        } else {
          if (a[2] > b[2] + 1e-6 && Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) {   // pierce
            hg.fillStyle = "rgba(150,80,30,0.5)"; hg.beginPath(); hg.arc(X(b[0]), Y(b[1]), kerf * 1.8, 0, 7); hg.fill();
            kg.fillStyle = "#07090b"; kg.beginPath(); kg.arc(X(b[0]), Y(b[1]), kerf * 0.75, 0, 7); kg.fill(); dirty = true; return;
          }
          hg.strokeStyle = "rgba(140,85,40,0.35)"; hg.lineWidth = kerf * 3; hg.lineCap = "round"; hg.lineJoin = "round";
          hg.beginPath(); hg.moveTo(X(a[0]), Y(a[1])); hg.lineTo(X(b[0]), Y(b[1])); hg.stroke();
          kg.strokeStyle = "#07090b"; kg.lineWidth = kerf; kg.lineCap = "round";
          kg.beginPath(); kg.moveTo(X(a[0]), Y(a[1])); kg.lineTo(X(b[0]), Y(b[1])); kg.stroke(); dirty = true; return;
        }
        g.beginPath(); g.moveTo(X(a[0]), Y(a[1])); g.lineTo(X(b[0]), Y(b[1])); g.stroke();
      };
      const head = new THREE.Group(); scene.add(head);
      const headM = track(new THREE.MeshStandardMaterial({ color: mode === "plasma" ? 0x8a949c : 0x2b3138, metalness: 0.6, roughness: 0.4 }));
      if (mode === "laser") { const bx = new THREE.Mesh(track(new THREE.BoxGeometry(22, 22, 26)), headM); bx.position.z = 28; head.add(bx); }
      else { const c = new THREE.Mesh(track(new THREE.CylinderGeometry(7, 4, 40, 24)), headM); c.rotation.x = Math.PI / 2; c.position.z = 24; head.add(c); }
      const beamM = track(new THREE.MeshBasicMaterial({ color: mode === "plasma" ? 0xffa040 : 0x6fb4ff, transparent: true, opacity: 0.9 }));
      const beam = new THREE.Mesh(track(new THREE.CylinderGeometry(mode === "plasma" ? 1.8 : 0.6, mode === "plasma" ? 0.6 : 0.6, 1, 12)), beamM); beam.rotation.x = Math.PI / 2; head.add(beam);
      const glow = new THREE.PointLight(mode === "plasma" ? 0xff8a30 : 0x6fb4ff, 0, Math.max(sw, sh) * 0.4); glow.position.z = 3; head.add(glow);
      headExtra = (on: boolean, z: number) => { beam.visible = on; glow.intensity = on ? 3 : 0; const hz = Math.max(1, (mode === "plasma" ? 4 : 10) - z); beam.scale.set(1, hz, 1); beam.position.z = hz / 2 - z; };
      marker = head;
      seekTo = (t: number) => {
        const [pi, x, y, z, i] = pointAt(t);
        if (pi < cp || (pi === cp && i < ci)) { base(); cp = 0; ci = 1; }
        while (cp < pi || (cp === pi && ci < i)) {
          if (ci >= data.programs[cp].points.length) { cp++; ci = 1; continue; }
          drawSeg(cp, ci); ci++;
        }
        if (mode === "plasma" && dirty) { compose(); dirty = false; }
        tex.needsUpdate = true;
        head.position.set(x, y, Math.max(z, 0));
        const p = data.programs[pi], on = p.kinds[i] !== 0 && (mode !== "laser" || (p.power?.[i] ?? 1) > 0);
        headExtra?.(on && t < total - 1e-6 && t > 0, 0);
      };
    }

    // ------------------------------------------------------------------ toolpath lines (optional) and problem markers
    const lines = new THREE.Group(); lines.visible = false; scene.add(lines);
    data.programs.forEach((p) => {
      const rap: number[] = [], cut: number[] = [];
      for (let i = 1; i < p.points.length; i++) { const a = p.points[i - 1], b = p.points[i]; (p.kinds[i] === 0 ? rap : cut).push(a[0], a[1], a[2] + 0.05, b[0], b[1], b[2] + 0.05); }
      const rg = track(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(rap), 3)));
      const rl = new THREE.LineSegments(rg, track(new THREE.LineDashedMaterial({ color: 0xffb547, dashSize: 3, gapSize: 3, transparent: true, opacity: 0.6 }))); rl.computeLineDistances(); lines.add(rl);
      const cg = track(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(cut), 3)));
      lines.add(new THREE.LineSegments(cg, track(new THREE.LineBasicMaterial({ color: new THREE.Color(p.color), transparent: true, opacity: 0.55 }))));
    });
    const marks = new THREE.Group(); scene.add(marks);
    const failM = track(new THREE.MeshBasicMaterial({ color: 0xff4d4d })), warnM = track(new THREE.MeshBasicMaterial({ color: 0xffb547 }));
    const pin = track(new THREE.SphereGeometry(Math.max(1.5, Math.max(sw, sh) / 160), 16, 8));
    const stem = track(new THREE.CylinderGeometry(0.25, 0.25, 1, 6));
    const ring = track(new THREE.RingGeometry(1, 1.35, 32));
    const markObjs = events.map((e) => {
      const m = new THREE.Group(); m.position.set(e.at[0], e.at[1], Math.min(0, e.at[2]));
      const hgt = Math.max(8, Math.max(sw, sh) / 25) - Math.min(0, e.at[2]);
      const s = new THREE.Mesh(pin, e.severity === "fail" ? failM : warnM); s.position.z = hgt; m.add(s);
      const l = new THREE.Mesh(stem, e.severity === "fail" ? failM : warnM); l.rotation.x = Math.PI / 2; l.scale.set(1, hgt, 1); l.position.z = hgt / 2; m.add(l);
      const rr = new THREE.Mesh(ring, e.severity === "fail" ? failM : warnM); rr.scale.setScalar(Math.max(2, Math.max(sw, sh) / 60)); rr.position.z = 0.2; rr.visible = false; m.add(rr);
      marks.add(m); return { m, rr };
    });

    // ------------------------------------------------------------------ camera, sizing, render loop hooks
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }; controls.screenSpacePanning = true;
    const r = Math.max(sw, sh);
    camera.position.set(sw / 2, sh / 2 - r * 0.95, r * 1.45); controls.target.set(sw / 2, sh / 2, -st / 2); controls.update();
    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);
    const setTime = (t: number) => {
      seekTo(t);
      const [pi, , , z] = pointAt(t);
      setReadout((o) => (o.prog === pi && Math.abs(o.z - z) < 0.05 ? o : { prog: pi, z }));
      void marker;
      render();
    };
    api.current = {
      setTime,
      setPaths: (b) => { lines.visible = b; render(); },
      focus: (e) => {
        markObjs.forEach((o, n) => { o.rr.visible = events[n] === e; });
        if (e) { controls.target.set(e.at[0], e.at[1], Math.min(0, e.at[2])); const d = Math.max(40, r * 0.35); camera.position.set(e.at[0], e.at[1] - d, d * 0.9); controls.update(); }
        render();
      },
    };
    const resize = () => { const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); render(); };
    const ro = new ResizeObserver(resize); ro.observe(el); resize(); setTime(0);
    return () => { ro.disconnect(); controls.dispose(); disposers.forEach((d) => d()); renderer.dispose(); api.current = null; el.removeChild(renderer.domElement); };
  }, [data, mode, starts, events, total]);

  useEffect(() => { api.current?.setTime(T); }, [T]);
  useEffect(() => { api.current?.setPaths(paths); }, [paths]);
  useEffect(() => { api.current?.focus(sel === null ? null : events[sel] ?? null); }, [sel, events]);

  // playback clock (stops at problems if asked)
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now(), halted = false;
    const tick = (now: number) => {
      if (halted) return;
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      setT((cur) => {
        if (halted) return cur;
        let n = cur + dt * speed;
        if (stopAtProblems) {
          const k = events.findIndex((e) => e.T > cur + 1e-6 && e.T <= n);
          if (k >= 0) { halted = true; setPlaying(false); setSel(k); return events[k].T; }
        }
        if (n >= total) { halted = true; setPlaying(false); return total; }
        return n;
      });
      if (!halted) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { halted = true; cancelAnimationFrame(raf); };
  }, [playing, speed, total, stopAtProblems, events]);

  const prog = data.programs[readout.prog];
  const jump = (k: number) => { setPlaying(false); setSel(k); setT(Math.max(0, events[k].T - 0.4)); };
  return (
    <div className="cutsim">
      <div className={`cutsim-verdict ${fails ? "bad" : events.length ? "warn" : "ok"}`} role="status">
        {mode === "router" ? (events.length
          ? <><b>{events.length} problem{events.length > 1 ? "s" : ""} found in the simulation</b> — see the list below the player.</>
          : <><b>✓ The simulation found no problems.</b> No fast moves through the wood, no overloaded passes, no collet hits, no gouges.</>)
          : <b>{mode === "laser" ? "Watch the laser burn the job before you run it." : "Watch the torch cut the plate before you run it."}</b>}
      </div>
      <div ref={host} className="tpview" role="img" aria-label={`Cut simulation. ${events.length} problems marked.`}>
        <div className="cutsim-hud mono">
          <span>{readout.prog + 1}/{data.programs.length} · {prog?.tool}</span>
          {mode === "router" && <span>Z {readout.z.toFixed(2)} mm</span>}
        </div>
      </div>
      <div className="row" style={{ marginTop: 10, flexWrap: "nowrap" }}>
        <button className="btn primary" style={{ minWidth: 110 }} onClick={() => { if (T >= total) setT(0); setSel(null); setPlaying((p) => !p); }}>{playing ? "❚❚ Pause" : "▶ Play"}</button>
        <div className="cutsim-track">
          <input className="slider" type="range" min={0} max={Math.max(1, Math.round(total * 10))} value={Math.round(T * 10)} onChange={(e) => { setPlaying(false); setT(+e.target.value / 10); }} aria-label="Simulation time" />
          {starts.slice(1).map((s, i) => <i key={`b${i}`} className="bitchange" style={{ left: `${(100 * s) / Math.max(total, 1e-6)}%` }} title={`Bit change: ${data.programs[i + 1].tool}`} />)}
          {events.map((e, k) => <i key={k} className={`tick ${e.severity}`} style={{ left: `${(100 * e.T) / Math.max(total, 1e-6)}%` }} title={eventText(e)} />)}
        </div>
        <span className="mono" style={{ minWidth: 110, textAlign: "right" }}>{fmt(T)} / {fmt(total)}</span>
      </div>
      <div className="row small dim" style={{ gap: 14, flexWrap: "wrap" }}>
        <span>Speed: {SPEEDS.map((s) => <button key={s} className={`chip${speed === s ? "" : " soft"}`} style={{ minHeight: 44, marginLeft: 6, padding: "0 14px" }} onClick={() => setSpeed(s)}>{s}×</button>)}</span>
        {data.programs.length > 1 && <span>Jump to bit: {data.programs.map((p, i) => <button key={p.file} className="chip soft" style={{ minHeight: 44, marginLeft: 6, borderColor: p.color }} onClick={() => { setPlaying(false); setT(starts[i]); }}>{i + 1}</button>)}</span>}
        {events.length > 0 && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={stopAtProblems} onChange={(e) => setStopAtProblems(e.target.checked)} /> Pause at each problem</label>}
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={paths} onChange={(e) => setPaths(e.target.checked)} /> Show the paths</label>
      </div>
      {events.length > 0 && <ol className="cutsim-events">
        {events.map((e, k) => (
          <li key={k} className={`${e.severity}${sel === k ? " on" : ""}`}>
            <button onClick={() => jump(k)}>
              <span className="mono">{fmt(e.T)}</span>
              <span><b>{e.severity === "fail" ? "Problem" : "Check"}</b> (bit {e.prog + 1}, G-code line {e.line}{e.count > 1 ? `, ${e.count} times nearby` : ""}): {eventText(e)}</span>
            </button>
          </li>))}
      </ol>}
    </div>
  );
}

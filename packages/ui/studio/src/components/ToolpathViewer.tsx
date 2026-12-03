import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Toolpath } from "../api/types";

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const SPEEDS = [1, 10, 50];

/** three.js toolpath viewer: rapids dashed red, cuts in the program colour, playback scrubber with the tool position. */
export function ToolpathViewer({ data }: { data: Toolpath }) {
  const host = useRef<HTMLDivElement>(null);
  const [pi, setPi] = useState(0);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(10);
  const prog = data.programs[Math.min(pi, data.programs.length - 1)];
  const api = useRef<{ setTime: (t: number) => void } | null>(null);

  // per-program geometry, rebuilt when the program changes
  const built = useMemo(() => {
    const rap: number[] = [], cut: number[] = [], cutEnd: number[] = [];
    const P = prog.points;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i];
      if (prog.kinds[i] === 0) rap.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      else { cut.push(a[0], a[1], a[2], b[0], b[1], b[2]); cutEnd.push(prog.times[i]); }
    }
    return { rap: new Float32Array(rap), cut: new Float32Array(cut), cutEnd };
  }, [prog]);

  useEffect(() => { setT(0); setPlaying(false); }, [pi]);

  useEffect(() => {
    const el = host.current!;
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x05080d);
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000); camera.up.set(0, 0, 1);
    const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    el.appendChild(renderer.domElement); renderer.domElement.style.touchAction = "none"; renderer.domElement.style.display = "block";
    const [sw, sh, st] = data.stock;
    // stock block (z from -thickness to 0)
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(sw, sh, st)), new THREE.LineBasicMaterial({ color: 0x3fe0ff }));
    box.position.set(sw / 2, sh / 2, -st / 2); scene.add(box);
    const grid = new THREE.GridHelper(Math.max(sw, sh) * 1.4, 28, 0x1d6e80, 0x0d2a36); grid.rotation.x = Math.PI / 2; grid.position.set(sw / 2, sh / 2, -st - 0.2); scene.add(grid);

    const rapGeo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(built.rap, 3));
    const rap = new THREE.LineSegments(rapGeo, new THREE.LineDashedMaterial({ color: 0xffb547, dashSize: 3, gapSize: 3, transparent: true, opacity: 0.55 }));
    rap.computeLineDistances(); scene.add(rap);
    const cutGeo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(built.cut, 3));
    const dim = new THREE.LineSegments(cutGeo, new THREE.LineBasicMaterial({ color: new THREE.Color(prog.color), transparent: true, opacity: 0.28 })); scene.add(dim);
    const doneGeo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(built.cut, 3));
    doneGeo.setDrawRange(0, 0);
    const done = new THREE.LineSegments(doneGeo, new THREE.LineBasicMaterial({ color: 0x3fe0ff })); scene.add(done);
    const marker = new THREE.Mesh(new THREE.ConeGeometry(3, 12, 16), new THREE.MeshBasicMaterial({ color: 0xffb547 }));
    marker.rotation.x = -Math.PI / 2; scene.add(marker);                      // cone tip down (-Z)

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }; controls.screenSpacePanning = true;
    const r = Math.max(sw, sh);
    camera.position.set(sw / 2, sh / 2 - r * 0.35, r * 1.5); controls.target.set(sw / 2, sh / 2, -st / 2); controls.update();
    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);

    const setTime = (time: number) => {
      // number of cut segments finished by `time`
      let lo = 0, hi = built.cutEnd.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (built.cutEnd[m] <= time) lo = m + 1; else hi = m; }
      doneGeo.setDrawRange(0, lo * 2);
      // tool position: interpolate along prog points
      const T = prog.times, P = prog.points;
      let a = 0, b = T.length - 1;
      while (a < b) { const m = (a + b) >> 1; if (T[m] < time) a = m + 1; else b = m; }
      const i = Math.max(1, a), f = T[i] > T[i - 1] ? Math.min(1, Math.max(0, (time - T[i - 1]) / (T[i] - T[i - 1]))) : 1;
      const p0 = P[i - 1] ?? P[0], p1 = P[i] ?? P[0];
      marker.position.set(p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f, p0[2] + (p1[2] - p0[2]) * f + 6);
      render();
    };
    api.current = { setTime };
    const resize = () => { const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); render(); };
    const ro = new ResizeObserver(resize); ro.observe(el); resize(); setTime(0);
    return () => {
      ro.disconnect(); controls.dispose(); renderer.dispose(); api.current = null;
      [rapGeo, cutGeo, doneGeo, box.geometry, grid.geometry, marker.geometry].forEach((g) => g.dispose()); el.removeChild(renderer.domElement);
    };
  }, [data, built, prog]);

  useEffect(() => { api.current?.setTime(t); }, [t]);
  // playback clock
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      setT((cur) => { const n = cur + dt * speed; if (n >= prog.duration_s) { setPlaying(false); return prog.duration_s; } return n; });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, prog.duration_s]);

  return (
    <div>
      {data.programs.length > 1 && <div className="chips" role="tablist">{data.programs.map((p, i) => (
        <button key={p.file} role="tab" aria-selected={i === pi} className={`chip${i === pi ? "" : " soft"}`} style={{ borderColor: p.color }} onClick={() => setPi(i)}>{i + 1}. {p.tool}</button>))}</div>}
      <div ref={host} className="tpview" role="img" aria-label="Toolpath preview. Red dashed lines are fast moves, coloured lines are cuts." />
      <div className="row" style={{ marginTop: 10, flexWrap: "nowrap" }}>
        <button className="btn primary" style={{ minWidth: 110 }} onClick={() => { if (t >= prog.duration_s) setT(0); setPlaying((p) => !p); }}>{playing ? "❚❚ Pause" : "▶ Play"}</button>
        <input className="slider" type="range" min={0} max={Math.max(1, Math.round(prog.duration_s * 10))} value={Math.round(t * 10)} onChange={(e) => { setPlaying(false); setT(+e.target.value / 10); }} aria-label="Playback position" />
        <span className="mono" style={{ minWidth: 110, textAlign: "right" }}>{fmt(t)} / {fmt(prog.duration_s)}</span>
      </div>
      <div className="row small dim" style={{ gap: 14 }}>
        <span><b style={{ color: "#ffb547" }}>- - -</b> fast moves</span><span><b style={{ color: prog.color }}>———</b> cuts</span>
        <span>Speed: {SPEEDS.map((s) => <button key={s} className={`chip${speed === s ? "" : " soft"}`} style={{ minHeight: 44, marginLeft: 6, padding: "0 14px" }} onClick={() => setSpeed(s)}>{s}×</button>)}</span>
      </div>
    </div>
  );
}

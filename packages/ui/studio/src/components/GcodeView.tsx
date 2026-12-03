import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { CamProgram } from "../api/types";

const MAX = 4000;

function cls(line: string): string {
  const t = line.trim();
  if (t.startsWith("(") || t.startsWith(";")) return "c";
  if (/^(N\d+\s*)?M\d/i.test(t)) return "m";
  if (/^(N\d+\s*)?G0?0(\D|$)/i.test(t)) return "g0";
  return "";
}

/** Advanced mode: the actual G-code each bit will run, with line numbers. */
export function GcodeView({ programs, jobId }: { programs: CamProgram[]; jobId: string }) {
  const [i, setI] = useState(0);
  const [post, setPost] = useState("grbl");
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dl, setDl] = useState<{ url: string; name: string } | null>(null);
  const prog = programs[Math.min(i, programs.length - 1)];
  useEffect(() => {
    if (!prog) return;
    let live = true;
    setText(null); setErr(null);
    api.gcode(jobId, prog.file, post).then((g) => {
      if (!live) return;
      setText(g.text);
      setDl((old) => { if (old) URL.revokeObjectURL(old.url); return { url: URL.createObjectURL(new Blob([g.text], { type: "text/plain" })), name: g.name }; });
    }).catch((e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [prog?.file, jobId, post]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!prog) return null;
  const lines = text?.split(/\r?\n/) ?? [];
  const moves = lines.filter((l) => /^\s*(N\d+\s*)?G[0-3](\D|$)/i.test(l)).length;
  return (
    <div>
      <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        {programs.map((p, k) => <button key={p.file} className={`chip${k === i ? " on" : ""}`} aria-pressed={k === i} onClick={() => setI(k)}>{k + 1}. {p.tool}</button>)}
      </div>
      <div className="row dim small" style={{ justifyContent: "space-between", marginBottom: 6 }}>
        <span className="mono">{prog.file}{text ? ` · ${lines.length.toLocaleString()} lines · ${moves.toLocaleString()} moves` : ""}</span>
        <span className="row" style={{ gap: 6 }}>
          <select className="input" aria-label="Format for" value={post} onChange={(e) => setPost(e.target.value)} style={{ minHeight: 40 }}>
            <option value="grbl">GRBL / FluidNC / grblHAL</option><option value="linuxcnc">LinuxCNC</option><option value="mach3">Mach3 / Mach4</option>
          </select>
          <a className="btn" href={dl?.url} download={dl?.name ?? prog.file} aria-disabled={!dl}>Download</a>
        </span>
      </div>
      {err && <p className="error">{err}</p>}
      {text === null && !err && <p className="dim">Loading…</p>}
      {text !== null && (
        <pre className="gcode-view mono" aria-label={`G-code for ${prog.tool}`}>
          {lines.slice(0, MAX).map((l, k) => <span key={k} className={cls(l)}>{l || " "}</span>)}
        </pre>
      )}
      {lines.length > MAX && <p className="dim small">Showing the first {MAX.toLocaleString()} lines — download the file for all of it.</p>}
    </div>
  );
}

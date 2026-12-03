import { useRef, useState } from "react";
import { api } from "../api/client";

interface Entry { line: string; reply: string[]; error?: boolean }
const QUICK = ["?", "$G", "$#", "G21", "G90", "G0 Z10"];

/** Advanced mode: type G-code or FluidNC commands by hand. The server applies the same guards as everywhere else
 *  (door closed, not busy, no machine-setting changes, machine moves inside travel). */
export function Console() {
  const [line, setLine] = useState("");
  const [log, setLog] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const logRef = useRef<HTMLDivElement>(null);
  const send = async (l: string) => {
    const t = l.trim();
    if (!t || busy) return;
    setBusy(true);
    setHist((h) => [t, ...h.filter((x) => x !== t)].slice(0, 30)); setHi(-1);
    let e: Entry;
    try { const r = await api.machine.console(t); e = { line: r.line, reply: r.reply }; }
    catch (err) { e = { line: t, reply: [(err as Error).message], error: true }; }
    setLog((g) => [...g, e].slice(-100)); setLine(""); setBusy(false);
    setTimeout(() => logRef.current?.scrollTo({ top: 1e9 }), 0);
  };
  return (
    <section className="card" aria-label="G-code console">
      <h2>G-code console <span className="adv-tag">ADVANCED</span></h2>
      <p className="dim small" style={{ marginTop: 0 }}>One command at a time. Moves follow the same safety rules as the jog buttons; machine settings ($110=…) can't be changed here.</p>
      <div ref={logRef} className="console-log mono" role="log" aria-live="polite">
        {log.length === 0 && <div className="dim">Replies show here.</div>}
        {log.map((e, i) => (
          <div key={i}><span className="console-in">&gt; {e.line}</span>{e.reply.map((r, k) => <div key={k} className={e.error ? "error-text" : "dim"}>{r}</div>)}</div>
        ))}
      </div>
      <form className="row" style={{ gap: 8, marginTop: 8 }} onSubmit={(ev) => { ev.preventDefault(); void send(line); }}>
        <input className="input mono" style={{ flex: 1, minWidth: 0 }} value={line} maxLength={120} placeholder="G0 X50 Y50" aria-label="Command"
          onChange={(ev) => setLine(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === "ArrowUp" && hist.length) { ev.preventDefault(); const n = Math.min(hist.length - 1, hi + 1); setHi(n); setLine(hist[n]); }
            if (ev.key === "ArrowDown") { ev.preventDefault(); const n = hi - 1; setHi(Math.max(-1, n)); setLine(n >= 0 ? hist[n] : ""); }
          }} />
        <button className="btn primary" type="submit" disabled={busy || !line.trim()}>Send</button>
      </form>
      <div className="chips" style={{ marginTop: 8 }}>{QUICK.map((q) => <button key={q} className="chip soft mono" disabled={busy} onClick={() => void send(q)}>{q}</button>)}</div>
    </section>
  );
}

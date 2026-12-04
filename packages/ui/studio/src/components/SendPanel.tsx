import { useEffect, useRef, useState } from "react";
import { MarlinPrinter, requestSerialPort, type MarlinProgress } from "@cnc-studio/engine";
import { api } from "../api/client";
import type { CatalogModel } from "../api/types";
import { useApp } from "../state";

const NET = ["moonraker", "octoprint", "prusalink", "buildbotics"];
const NAME: Record<string, string> = { moonraker: "Klipper (Moonraker)", octoprint: "OctoPrint", prusalink: "PrusaLink", buildbotics: "the controller (beta)" };

/**
 * How a finished job gets to the selected machine, by its connection: over the network (Moonraker, OctoPrint, PrusaLink,
 * Buildbotics), over USB to a Marlin printer, or — for machines with closed software — the maker's own way, in plain words.
 * GRBL / FluidNC machines run from the Control screen, so nothing is shown for them here.
 */
export function SendPanel({ jobId, ok, file, printer = false }: { jobId: string; ok: boolean; file?: string; printer?: boolean }) {
  const { profile, go } = useApp();
  const c = profile?.connection;
  const [start, setStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [cat, setCat] = useState<CatalogModel | null>(null);
  const [usb, setUsb] = useState<MarlinProgress | null>(null);
  const dev = useRef<MarlinPrinter | null>(null);
  useEffect(() => { if (profile?.catalog_id) api.catalog().then((l) => setCat(l.find((m) => m.id === profile.catalog_id) ?? null)).catch(() => undefined); else setCat(null); }, [profile?.catalog_id]);
  useEffect(() => () => { void dev.current?.close(); }, []);
  if (!profile || !c || c.method === "usb-grbl" || c.method === "wifi-fluidnc") return null;

  const send = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.sendJob(jobId, start);
      setMsg(r.sent.map((s) => `${s.started ? "Sent and started" : "Sent"}: ${s.where}.${s.note ? " " + s.note : s.started ? "" : " Start it on the machine."}`).join(" "));
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const usbPrint = async () => {
    if (!file) return;
    setMsg(null);
    try {
      const port = await requestSerialPort();
      const { text } = await api.gcode(jobId, file);
      const p = new MarlinPrinter(port);
      dev.current = p;
      setUsb({ line: 0, lines: 1, pct: 0, state: "printing", message: "Connecting…" });
      await p.open();
      const end = await p.print(text, (pr) => setUsb(pr));
      setUsb(end);
      await p.close(); dev.current = null;
    } catch (e) { setMsg((e as Error).message); setUsb(null); void dev.current?.close(); dev.current = null; }
  };

  return (
    <section className="card" style={{ marginTop: 16 }} aria-label="Send to the machine">
      <h2>Send it to {profile.name}</h2>
      {NET.includes(c.method) && (
        !c.host && c.method !== "buildbotics"
          ? <p className="dim">Add the {printer ? "printer" : "machine"}'s address under <button className="btn" style={{ minHeight: 36, padding: "0 10px" }} onClick={() => go("machines")}>Machines → Connection</button> to send over your network.</p>
          : <>
            <p className="dim small" style={{ marginTop: 0 }}>Over your network to {NAME[c.method]} at <span className="mono">{c.host ?? "onefinity.local"}{c.port ? `:${c.port}` : ""}</span>, through the Wi-Fi bridge on this computer.</p>
            <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
              <button className="btn primary big" disabled={!ok || busy} onClick={() => void send()}>{busy ? "Sending…" : `Send to ${printer ? "the printer" : "the machine"}`}</button>
              {c.method !== "buildbotics" && <label className="row" style={{ gap: 8, minHeight: 44 }}><input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} style={{ width: 22, height: 22 }} />{printer ? "Start printing" : "Start the job"}</label>}
            </div>
          </>
      )}
      {c.method === "usb-marlin" && (usb
        ? <div role="status">
            <div className="row" style={{ gap: 12, alignItems: "center" }}>
              <progress max={100} value={usb.pct} style={{ flex: 1, height: 18 }} />
              <span className="mono">{usb.pct.toFixed(1)}%</span>
            </div>
            <p className="small">{usb.message ?? (usb.state === "paused" ? "Paused." : `Printing line ${usb.line.toLocaleString()} of ${usb.lines.toLocaleString()}.`)}
              {usb.hotend !== undefined && <> · Nozzle {usb.hotend.toFixed(0)}/{usb.hotend_target?.toFixed(0)} °C</>}{usb.bed !== undefined && <> · Bed {usb.bed.toFixed(0)}/{usb.bed_target?.toFixed(0)} °C</>}</p>
            {(usb.state === "printing" || usb.state === "paused") && <div className="row" style={{ gap: 8 }}>
              {usb.state === "paused" ? <button className="btn" onClick={() => dev.current?.resume()}>Resume</button> : <button className="btn" onClick={() => dev.current?.pause()}>Pause</button>}
              <button className="btn danger" onClick={() => { if (confirm("Stop the print? The heaters will be turned off.")) dev.current?.stop(); }}>Stop</button>
            </div>}
            {(usb.state === "done" || usb.state === "stopped" || usb.state === "error") && <button className="btn" onClick={() => setUsb(null)}>OK</button>}
            <p className="dim small">Keep this tab open and the computer awake until the print finishes.</p>
          </div>
        : <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <button className="btn primary big" disabled={!ok || !file} onClick={() => void usbPrint()}>Print over USB</button>
            <span className="dim small">Plug the printer into this computer with a USB cable, then pick its port. Chrome or Edge.</span>
          </div>)}
      {c.method === "file" && <p>{cat?.how ?? "Download the file above and load it on the machine with its own software or a USB stick."}</p>}
      {msg && <p role="status" className="small">{msg}</p>}
    </section>
  );
}

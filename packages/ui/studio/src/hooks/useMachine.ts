import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { MachineStatus } from "../api/types";

const OFFLINE: MachineStatus = { state: "Disconnected", sub: null, mpos: [0, 0, 0], wpos: [0, 0, 0], wco: [0, 0, 0], feed: 0, spindle: 0, door_open: false, probe: false, homed: false, connected: false, message: "", mode: "none", job: null };

/** Live machine status. The controller runs in this page, so status is read from it directly: quickly while connected,
 *  slowly when not (nothing changes then). */
export function useMachine() {
  const [status, setStatus] = useState<MachineStatus>(OFFLINE);
  useEffect(() => {
    let closed = false, timer: number | undefined;
    const tick = async () => {
      let s: MachineStatus = OFFLINE;
      try { s = await api.machine.status(); } catch { /* not signed in yet */ }
      if (closed) return;
      setStatus(s);
      timer = window.setTimeout(tick, s.connected ? 250 : 1500);
    };
    void tick();
    return () => { closed = true; clearTimeout(timer); };
  }, []);

  /** Realtime commands (hold, resume, stop, jog) go straight to the controller. */
  const send = useCallback((cmd: Record<string, unknown>): boolean => {
    const c = cmd.cmd;
    if (c === "hold" || c === "resume" || c === "stop") { void api.machine[c]().catch(() => undefined); return true; }
    if (c === "jog") { void api.machine.jog(Number(cmd.dx ?? 0), Number(cmd.dy ?? 0), Number(cmd.dz ?? 0), Number(cmd.feed ?? 1000)).catch(() => undefined); return true; }
    return false;
  }, []);
  return { status, send };
}

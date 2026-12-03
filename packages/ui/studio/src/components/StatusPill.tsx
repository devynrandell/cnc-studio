import { useApp } from "../state";
import type { MachineState } from "../api/types";

const LABEL: Record<MachineState, string> = {
  Idle: "Ready", Run: "Cutting", Hold: "Paused", Alarm: "Alarm", Door: "Door open", Home: "Homing", Jog: "Moving", Check: "Checking", Sleep: "Asleep", Disconnected: "Not connected",
};
const TONE: Record<MachineState, string> = { Idle: "ok", Run: "run", Hold: "warn", Alarm: "bad", Door: "bad", Home: "run", Jog: "run", Check: "run", Sleep: "warn", Disconnected: "" };

export function StatusPills() {
  const { health, machine } = useApp();
  const door = machine.connected ? (machine.door_open ? "Door OPEN" : "Door closed") : null;
  return (
    <div className="row" aria-live="polite" style={{ gap: 8 }}>
      {health && <span className="pill ai" title={health.provider.model ?? "Built-in rules, no internet needed"}><span className="dot" style={{ background: "var(--info)" }} />{health.provider.label}</span>}
      <span className={`pill ${TONE[machine.state]}`}><span className="dot" />{machine.mode === "simulator" ? "Simulator: " : ""}{LABEL[machine.state]}</span>
      {door && <span className={`pill ${machine.door_open ? "bad" : "ok"}`}><span className="dot" />{door}</span>}
    </div>
  );
}

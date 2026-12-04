import { useRef, useState } from "react";
import { api } from "../api/client";
import { accountInfo, signOut } from "../auth/Auth";
import { AiSettings } from "../components/AiSettings";
import { LevelSwitch } from "../components/LevelSwitch";
import { useApp } from "../state";



function MachineLink() {
  const { profile, go } = useApp();
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Machines</h2>
      <p className="dim small">Selected: <b>{profile?.name ?? "—"}</b>{profile ? ` · ${profile.travel_mm[0]} x ${profile.travel_mm[1]} mm` : ""}. Add machines (routers, mills, lasers, plasma tables, 3D printers), set bed sizes and switch between them.</p>
      <button className="btn" onClick={() => go("machines")}>Manage machines</button>
    </section>
  );
}

function DataSettings() {
  const { showError, go, setProjectId } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const download = async () => {
    setBusy("export");
    try {
      const data = await api.exportData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `cnc-studio-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setMsg("Backup downloaded. Keep it somewhere safe.");
    } catch (e) { showError((e as Error).message); } finally { setBusy(null); }
  };
  const restore = async (f: File) => {
    setBusy("import");
    try {
      let data: unknown;
      try { data = JSON.parse(await f.text()); } catch { throw new Error("That file isn't a CNC Studio backup."); }
      const r = await api.importData(data);
      setMsg(`Restored ${r.projects} project${r.projects === 1 ? "" : "s"} and ${r.jobs} job${r.jobs === 1 ? "" : "s"}.`);
    } catch (e) { showError((e as Error).message); } finally { setBusy(null); if (file.current) file.current.value = ""; }
  };
  const wipe = async () => {
    setBusy("delete");
    try {
      const r = await api.deleteAllData();
      setProjectId(null); setConfirm("");
      setMsg(`Deleted ${r.projects} project${r.projects === 1 ? "" : "s"}, ${r.jobs} job${r.jobs === 1 ? "" : "s"}, your bit rack changes, machine settings and AI key.`);
      setTimeout(() => go("home"), 1500);
    } catch (e) { showError((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <section className="card">
      <h2 style={{ marginTop: 0 }}>Your data</h2>
      <p className="dim small">Your projects, toolpaths, bit rack and machine settings are saved in your account and only you can see them.</p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn" disabled={!!busy} onClick={() => void download()}>{busy === "export" ? "Preparing…" : "Download a backup"}</button>
        <button className="btn" disabled={!!busy} onClick={() => file.current?.click()}>{busy === "import" ? "Restoring…" : "Restore a backup"}</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); }} />
      </div>
      {msg && <p className="small" style={{ color: "var(--ok, #4caf50)" }}>{msg}</p>}
      <h3 style={{ marginBottom: 6 }}>Delete everything</h3>
      <p className="dim small">Removes all your projects and toolpaths, your bit rack and machine settings, and your AI key. This can't be undone — download a backup first if you might want them back. Type <b>DELETE</b> to confirm.</p>
      <div className="row" style={{ gap: 8 }}>
        <input className="input" style={{ maxWidth: 200 }} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="DELETE" aria-label="Type DELETE to confirm" />
        <button className="btn danger" disabled={confirm !== "DELETE" || !!busy} onClick={() => void wipe()}>{busy === "delete" ? "Deleting…" : "Delete all my data"}</button>
      </div>
    </section>
  );
}

export function Settings() {
  const me = accountInfo();
  return (
    <div className="settings" style={{ display: "grid", gap: 12, maxWidth: 880, margin: "0 auto" }}>
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Account</h2>
        <div style={{ display: "grid", gap: 4 }}>
          {me.name && <div><span className="dim small">Name</span><div>{me.name}</div></div>}
          <div><span className="dim small">Signed in as</span><div>{me.email ?? me.id ?? "—"}</div></div>
        </div>
        <p className="dim small">Changing your password isn't available in the app yet.</p>
        <button className="btn" onClick={signOut}>Sign out</button>
      </section>
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Experience</h2>
        <p className="dim small">Beginner hides the advanced controls; Advanced shows every setting, the tool library and the G-code.</p>
        <LevelSwitch />
      </section>
      <MachineLink />
      <AiSettings />
      <DataSettings />
      <p className="dim small" style={{ textAlign: "center" }}>CNC Studio — toolpaths are planned in your browser and checked in a simulator before anything is sent to the machine.</p>
    </div>
  );
}

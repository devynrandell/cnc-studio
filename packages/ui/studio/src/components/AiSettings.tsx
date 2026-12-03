import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useApp } from "../state";

/** Turn the AI assistant on with the person's own Anthropic API key (kept in their own account only). */
export function AiSettings({ compact = false }: { compact?: boolean }) {
  const { refreshHealth, showError } = useApp();
  const [st, setSt] = useState<{ configured: boolean; model: string; key_hint: string | null } | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(!compact);
  useEffect(() => { api.aiSettings().then(setSt).catch(() => undefined); }, []);
  const save = async (k: string | null) => {
    setBusy(true);
    try { setSt(await api.setAi({ key: k })); setKey(""); refreshHealth(); } catch (e) { showError((e as Error).message); } finally { setBusy(false); }
  };
  if (!st) return null;
  if (compact && st.configured) return null;
  if (compact && !open) return <button className="chip soft" onClick={() => setOpen(true)}>✨ Turn on the AI assistant</button>;
  return (
    <section className="card" style={{ marginBottom: 12 }}>
      <h2 style={{ marginTop: 0 }}>AI assistant</h2>
      {st.configured ? (
        <>
          <p><span style={{ color: "var(--ok, #4caf50)" }}>●</span> On — using {st.model} with your key {st.key_hint}. Talk understands any wording, and it can design free-form parts (stands, holders, plaques…), which are checked like everything else.</p>
          <button className="btn" disabled={busy} onClick={() => void save(null)}>Remove my key</button>
        </>
      ) : (
        <>
          <p className="dim small">Paste an Anthropic API key to let the assistant understand anything you say and design free-form parts. Get one at console.anthropic.com → API keys (usage is billed to that account). The key is saved only in your own CNC Studio account and is sent only to Anthropic. Without it, the offline helper handles the standard templates.</p>
          <div className="row" style={{ gap: 8 }}>
            <input className="input" style={{ flex: 1, minWidth: 0 }} type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Anthropic API key" autoComplete="off" />
            <button className="btn primary" disabled={busy || !key.trim()} onClick={() => void save(key)}>{busy ? "Checking…" : "Turn on"}</button>
          </div>
        </>
      )}
    </section>
  );
}

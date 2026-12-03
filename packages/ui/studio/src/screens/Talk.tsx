import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { AiSettings } from "../components/AiSettings";
import type { ChatResponse, Question } from "../api/types";
import { useSpeech } from "../hooks/useSpeech";
import { useApp } from "../state";

interface Msg { id: number; role: "user" | "bot"; text: string; error?: boolean }
const EDITS = ["Make it 1 inch wider", "Make it 5 mm thicker", "Make the text deeper", "Change the initials to AB"];

export function Talk() {
  const { projectId, setProjectId, seed, setSeed, go, health, showError } = useApp();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [result, setResult] = useState<ChatResponse | null>(null);
  const [picked, setPicked] = useState<Record<string, { value: string | number | boolean; label: string }>>({});
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const idRef = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);
  const pidRef = useRef<string | null>(projectId);
  useEffect(() => { pidRef.current = projectId; }, [projectId]);

  const push = useCallback((role: Msg["role"], t: string, error = false) => setMsgs((m) => [...m, { id: idRef.current++, role, text: t, error }]), []);

  const send = useCallback(async (message?: string, answers?: Record<string, unknown>, label?: string) => {
    const shown = label ?? message;
    if (shown) push("user", shown);
    setBusy(true);
    setQuestions([]);
    setPicked({});
    try {
      const r = await api.chat({ project_id: pidRef.current, message, answers });
      setProjectId(r.project_id);
      pidRef.current = r.project_id;
      push("bot", r.reply, r.status === "error");
      setQuestions(r.questions);
      if (r.status === "generated") setResult(r);
    } catch (e) {
      push("bot", (e as Error).message, true);
      showError((e as Error).message);
    } finally { setBusy(false); }
  }, [push, setProjectId, showError]);

  // restore an existing conversation, or auto-send the message picked on the Home screen
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (seed) { const s = seed; setSeed(null); setMsgs([]); setResult(null); await send(s); return; }
      if (projectId) {
        try {
          const p = await api.project(projectId);
          if (cancelled) return;
          setMsgs((p.conversation ?? []).map((c) => ({ id: idRef.current++, role: c.role === "user" ? "user" : "bot", text: c.text })));
          if (p.params?.summary && p.params.dims) setResult({ summary: p.params.summary, dimensions: p.params.dims, warnings: p.params.warnings ?? [], reply: "", status: "generated", questions: [], project_id: p.id, spec: p.spec ?? null, changes: [], used_fallback: false, provider: "", files: p.files ?? {} });
        } catch { setProjectId(null); }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, questions, busy]);

  /** Chip taps are collected; once every question has an answer they are sent together. */
  const pick = (q: Question, c: { value: string | number | boolean; label: string }) => {
    const next = { ...picked, [q.id]: c };
    setPicked(next);
    if (questions.every((x) => next[x.id])) {
      const answers = Object.fromEntries(Object.entries(next).map(([id, v]) => [id, v.value]));
      void send(undefined, answers, Object.values(next).map((v) => v.label).join(", "));
    }
  };
  const skipRest = () => {
    const answers: Record<string, unknown> = { skip_rest: true, ...Object.fromEntries(Object.entries(picked).map(([id, v]) => [id, v.value])) };
    void send(undefined, answers, Object.values(picked).map((v) => v.label).join(", ") || "Use the usual settings");
  };
  const submit = (t: string) => { const v = t.trim(); if (!v || busy) return; setText(""); void send(v); };
  const speech = useSpeech(useCallback((t: string) => { if (t) void send(t); }, [send]));
  const welcome = msgs.length === 0 && !busy;

  return (
    <div className="talk">
      <div className="talk-body" role="log" aria-live="polite">
        {welcome && (
          <div className="bubble bot">
            Hi! Tell me what you'd like to make, for example <b>"a 6-inch wooden coaster with the initials DR"</b>.
            {health?.provider.label === "Offline helper" && <div className="dim small" style={{ marginTop: 6 }}>Offline helper: I understand coasters, signs (round or rectangular), cutting boards, trays, boxes and shelf brackets. <AiSettings compact /></div>}
          </div>
        )}
        {msgs.map((m) => <div key={m.id} className={`bubble ${m.role}${m.error ? " err" : ""}`}>{m.text}</div>)}
        {busy && <div className="bubble bot dim" aria-label="Working">Thinking…</div>}

        {questions.length > 0 && !busy && (
          <div>
            {questions.map((q) => (
              <div key={q.id} style={{ marginBottom: 8 }}>
                <div className="dim small" style={{ fontWeight: 700 }}>{q.text}</div>
                <div className="chips">
                  {q.chips.map((c) => { const on = picked[q.id]?.label === c.label; return <button key={String(c.value) + c.label} className={`chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => pick(q, c)}>{c.label}</button>; })}
                </div>
                {q.free_text && <div className="dim small">…or type your answer below.</div>}
              </div>
            ))}
            {questions.length > 1 && <button className="chip soft" onClick={skipRest}>Use the usual settings for the rest</button>}
          </div>
        )}

        {result && !busy && (
          <div className="card accent summary" aria-label="Design summary">
            <div>
              <h2>Here's what I'll make</h2>
              <p style={{ fontSize: 22, marginBottom: 6 }}>{result.summary}</p>
              {result.dimensions && (
                <div className="sizes">
                  <span className="size">Width {result.dimensions.display.width}</span>
                  <span className="size">Length {result.dimensions.display.length}</span>
                  <span className="size">Thickness {result.dimensions.display.thickness}</span>
                </div>
              )}
              {result.warnings.map((w) => <p key={w} className="small" style={{ color: "var(--warn)", margin: "8px 0 0" }}>⚠ {w}</p>)}
              <div className="chips">{EDITS.map((e) => <button key={e} className="chip soft" onClick={() => void send(e)}>{e}</button>)}</div>
            </div>
            <div className="grid">
              <button className="btn primary big" onClick={() => go("make")}>Looks good — make it</button>
              <button className="btn" onClick={() => go("design")}>See it in 3D</button>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {speech.error && <div className="error small" role="alert">{speech.error}</div>}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
        <button type="button" className={`mic${speech.listening ? " on" : ""}`} disabled={speech.mode === "none" || busy || speech.busy}
          aria-label={speech.listening ? "Stop listening" : "Talk to me"} aria-pressed={speech.listening}
          onClick={() => (speech.listening ? speech.stop() : void speech.start())}>{speech.busy ? "…" : speech.listening ? "■" : "🎤"}</button>
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={speech.listening ? "Listening…" : "Type here, or tap the microphone"} aria-label="Your message" enterKeyHint="send" />
        <button className="btn primary" type="submit" disabled={busy || !text.trim()}>Send</button>
      </form>
    </div>
  );
}

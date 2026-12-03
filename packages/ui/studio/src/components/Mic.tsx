import { useSpeech } from "../hooks/useSpeech";
import { IconMic } from "./Icons";

/** Round microphone button (Web Speech API, or record -> /api/stt). Calls onText with the recognised words. */
export function Mic({ onText, disabled }: { onText: (t: string) => void; disabled?: boolean }) {
  const s = useSpeech(onText);
  return (
    <>
      <button type="button" className={`mic${s.listening ? " on" : ""}`} disabled={s.mode === "none" || disabled || s.busy}
        aria-label={s.listening ? "Stop listening" : "Talk to me"} aria-pressed={s.listening} onClick={() => (s.listening ? s.stop() : void s.start())}>
        {s.busy ? "…" : s.listening ? "■" : <IconMic size={28} />}
      </button>
      {s.error && <span className="error small" role="alert">{s.error}</span>}
    </>
  );
}

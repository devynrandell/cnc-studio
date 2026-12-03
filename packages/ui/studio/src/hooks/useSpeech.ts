import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";

/* Minimal typings for the (prefixed) Web Speech API. */
interface SpeechRecognitionLike {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
type SpeechCtor = new () => SpeechRecognitionLike;
const getCtor = (): SpeechCtor | null => {
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

export type SpeechMode = "web-speech" | "recorder" | "none";

/** Mic button logic: Web Speech API when available, else MediaRecorder -> POST /api/stt. */
export function useSpeech(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const mrRef = useRef<MediaRecorder | null>(null);
  const mode: SpeechMode = getCtor() ? "web-speech" : typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices ? "recorder" : "none";

  useEffect(() => () => { recRef.current?.stop(); if (mrRef.current?.state === "recording") mrRef.current.stop(); }, []);

  const stop = useCallback(() => {
    recRef.current?.stop();
    if (mrRef.current?.state === "recording") mrRef.current.stop();
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (mode === "web-speech") {
      const Ctor = getCtor()!;
      const r = new Ctor();
      r.lang = navigator.language || "en-US";
      r.interimResults = false;
      r.continuous = false;
      let got = false;
      r.onresult = (e) => { got = true; onText(Array.from(e.results).map((x) => x[0].transcript).join(" ").trim()); };
      r.onerror = (e) => setError(e.error === "not-allowed" ? "Microphone permission is blocked. Allow it in the browser settings." : e.error === "no-speech" ? "I didn't hear anything. Try again." : "Speech recognition failed.");
      r.onend = () => { setListening(false); if (!got) setBusy(false); };
      recRef.current = r;
      setListening(true);
      r.start();
      return;
    }
    if (mode === "recorder") {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const chunks: Blob[] = [];
        const mr = new MediaRecorder(stream);
        mr.ondataavailable = (e) => chunks.push(e.data);
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          setListening(false);
          setBusy(true);
          try {
            const text = await api.stt(new Blob(chunks, { type: mr.mimeType || "audio/webm" }));
            if (text) onText(text);
            else setError("I couldn't make out any words. Try again.");
          } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
        };
        mrRef.current = mr;
        setListening(true);
        mr.start();
        window.setTimeout(() => mr.state === "recording" && mr.stop(), 15000);     // safety cut-off
      } catch { setError("Microphone permission is blocked. Allow it in the browser settings."); }
      return;
    }
    setError("This browser can't listen. Type your request instead.");
  }, [mode, onText]);

  return { mode, listening, busy, error, start, stop };
}

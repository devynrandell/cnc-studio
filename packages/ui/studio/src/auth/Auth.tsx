// Sign in / sign up through the application's Kinotic login. Each new person gets their own private workspace.
import { ApplicationLogin, LoginMethodType, SignUpStartedType, type LoginMethod } from "@kinotic-ai/app-api";
import { Kinotic } from "@kinotic-ai/core";
import { PersistencePlugin } from "@kinotic-ai/persistence";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Logo } from "../components/Icons";
import { startStudio, stopStudio } from "../studio";

Kinotic.use(PersistencePlugin);
const login = new ApplicationLogin();

type View = "loading" | "login" | "signup" | "verify" | "in";
const verifyToken = () => (location.pathname.replace(/\/+$/, "") === "/signup/verify" ? new URLSearchParams(location.search).get("token") : null);
const plain = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/401|403|unauthori|invalid credentials|bad credentials/i.test(m)) return "That email and password don't match. Try again, or sign up.";
  if (/fetch|network|Failed to/i.test(m)) return "Can't reach CNC Studio right now. Check your connection and try again.";
  return m || "Something went wrong. Try again.";
};

/** The signed-in person's details as Kinotic reports them. */
export function accountInfo(): { id: string; email: string | null; name: string | null } {
  const p = Kinotic.session.connectedInfo?.participant
  const md = (p?.metadata ?? {}) as Record<string, string>
  return { id: p?.id ?? '', email: md.email ?? md.Email ?? (p?.id?.includes('@') ? p.id : null), name: md.displayName ?? md.name ?? null }
}

export function signOut() {
  stopStudio();
  void Kinotic.session.logout().finally(() => { location.href = "/"; });
}

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="hud" style={{ position: "fixed", inset: 0, overflow: "auto", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <section className="card" style={{ width: "min(420px, 100%)", padding: 24 }}>
        <div className="row" style={{ gap: 10, alignItems: "center", marginBottom: 12 }}><Logo /><span className="brand-name">CNC<b>//</b>STUDIO</span></div>
        <h1 style={{ marginTop: 0 }}>{title}</h1>
        {children}
      </section>
    </div>
  );
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [view, setView] = useState<View>(() => (verifyToken() ? "verify" : "loading"));
  const [methods, setMethods] = useState<LoginMethod[]>([]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<{ link?: string } | null>(null);

  const enter = async () => { await startStudio(); if (verifyToken() || location.pathname !== "/") history.replaceState(null, "", "/" + location.hash); setView("in"); };

  useEffect(() => {
    login.loginMethods().then(setMethods).catch(() => setMethods([]));
    if (view !== "loading") return;
    login.resume().then(enter).catch(() => setView("login"));
    const sub = Kinotic.session.ended.subscribe(() => { stopStudio(); setErr("You were signed out. Sign in again to carry on."); setView("login"); });
    return () => sub.unsubscribe();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(plain(e)); } finally { setBusy(false); } };
  const pw = methods.find((m) => m.type === LoginMethodType.PASSWORD);
  const oidc = methods.filter((m) => m.type === LoginMethodType.OIDC);
  const canSignUp = methods.length === 0 || methods.some((m) => m.signUp);

  if (view === "in") return <>{children}</>;
  if (view === "loading") return <Frame title="Opening your studio…"><p className="dim">One moment.</p></Frame>;

  const others = oidc.length > 0 && (
    <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
      {oidc.map((m) => <button key={m.configurationId} className="btn" disabled={busy} onClick={() => void run(() => login.continueWith(m))}>Continue with {m.name}</button>)}
    </div>
  );

  if (view === "verify") {
    const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
      const token = verifyToken();
      if (!token) throw new Error("This link is missing its code. Open the link from your email again.");
      if (password.length < 8) throw new Error("Use a password of at least 8 characters.");
      const c = await login.completeSignUp(token, password, name.trim() || undefined);
      if (!c) { history.replaceState(null, "", "/"); setErr("Your account is ready. Sign in with your email and new password."); setView("login"); return; }
      await enter();
    }); };
    return (
      <Frame title="Finish signing up">
        <form onSubmit={submit} style={{ display: "grid", gap: 10 }}>
          <input className="input" placeholder="Your name (optional)" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          <input className="input" type="password" placeholder="Choose a password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
          <button className="btn primary big" disabled={busy}>Create my account</button>
        </form>
        {err && <p className="error" role="alert">{err}</p>}
      </Frame>
    );
  }

  if (view === "signup") {
    const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
      const r = await login.startSignUp(email.trim());
      setSent(r.type === SignUpStartedType.LINK ? { link: r.verificationUrl } : {});
    }); };
    return (
      <Frame title="Create your account">
        {sent ? (
          sent.link
            ? <p>Open this link to finish: <a href={sent.link}>finish signing up</a></p>
            : <p>Check your email — we sent a link to <b>{email}</b>. Open it on this device to choose your password.</p>
        ) : (
          <form onSubmit={submit} style={{ display: "grid", gap: 10 }}>
            <input className="input" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            <button className="btn primary big" disabled={busy}>Send me a sign-up link</button>
          </form>
        )}
        {others}
        {err && <p className="error" role="alert">{err}</p>}
        <p className="dim small" style={{ marginTop: 14 }}>Already have an account? <button className="chip soft" onClick={() => { setSent(null); setErr(null); setView("login"); }}>Sign in</button></p>
      </Frame>
    );
  }

  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => { await login.login(email.trim(), password); await enter(); }); };
  return (
    <Frame title="Sign in">
      {(pw || methods.length === 0) && (
        <form onSubmit={submit} style={{ display: "grid", gap: 10 }}>
          <input className="input" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
          <input className="input" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          <button className="btn primary big" disabled={busy}>Sign in</button>
        </form>
      )}
      {others}
      {err && <p className="error" role="alert">{err}</p>}
      {canSignUp && <p className="dim small" style={{ marginTop: 14 }}>New here? <button className="chip soft" onClick={() => { setErr(null); setView("signup"); }}>Create an account</button></p>}
      <p className="dim small">Your designs and bit rack are saved to your account. Toolpaths are planned right here in your browser.</p>
    </Frame>
  );
}

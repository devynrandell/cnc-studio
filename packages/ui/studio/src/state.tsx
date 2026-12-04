import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api/client";
import type { CamResult, Health, MachineProfile, MachineStatus } from "./api/types";
import { setBed } from "./bed";
import { useMachine } from "./hooks/useMachine";

export type Route = "home" | "talk" | "draw" | "photo" | "design" | "make" | "machine" | "projects" | "tools" | "settings" | "machines" | "cad3d";
const ROUTES: Route[] = ["home", "talk", "draw", "photo", "design", "make", "machine", "projects", "tools", "settings", "machines", "cad3d"];
export const routeFromHash = (h: string): Route => {
  const r = h.replace(/^#\/?/, "").split("/")[0] as Route;
  return ROUTES.includes(r) ? r : "home";
};

/** How much of the app to show. Beginner: talk, templates, simple drawing. Intermediate: + CAD workspace, tool library,
 *  board scan. Advanced: + the full 3D CAD tab, full CAM control, editable feature history, G-code viewer and console. Switchable any time. */
export type Level = "beginner" | "intermediate" | "advanced";
export const LEVELS: { k: Level; label: string; short: string; blurb: string }[] = [
  { k: "beginner", label: "Beginner", short: "BEG", blurb: "The AI assistant: talk, type or pick a template; simple drawing" },
  { k: "intermediate", label: "Intermediate", short: "INT", blurb: "Adds the CAD workspace, tool library and board scan" },
  { k: "advanced", label: "Advanced", short: "ADV", blurb: "Everything: the full 3D CAD, toolpath setup, speeds and feeds, G-code" },
];
const atLeast = (have: Level, need: Level) => LEVELS.findIndex((l) => l.k === have) >= LEVELS.findIndex((l) => l.k === need);

export interface Ctx {
  level: Level; setLevel: (l: Level) => void;
  /** true when the current level includes features meant for `need` */
  can: (need: Level) => boolean;
  route: Route; go: (r: Route) => void;
  health: Health | null; refreshHealth: () => void;
  profile: MachineProfile | null; refreshProfile: () => void;
  machine: MachineStatus; sendMachine: (cmd: Record<string, unknown>) => boolean;
  /** the toolpath plan the user is looking at / about to send */
  cam: CamResult | null; setCam: (c: CamResult | null) => void;
  projectId: string | null; setProjectId: (id: string | null) => void;
  /** a message to auto-send when the Talk screen opens (from the templates gallery) */
  seed: string | null; setSeed: (s: string | null) => void;
  toast: string | null; showError: (msg: string) => void;
}
export const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => { const c = useContext(AppCtx); if (!c) throw new Error("useApp outside provider"); return c; };

export function AppProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>(() => routeFromHash(location.hash));
  const [health, setHealth] = useState<Health | null>(null);
  const [projectId, setPid] = useState<string | null>(() => localStorage.getItem("projectId"));
  const [seed, setSeed] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [cam, setCam] = useState<CamResult | null>(null);
  const { status: machine, send } = useMachine();
  const [level, setLvl] = useState<Level>(() => {
    const v = localStorage.getItem("level");
    return v === "beginner" || v === "intermediate" || v === "advanced" ? v : "intermediate";
  });
  const setLevel = useCallback((l: Level) => { setLvl(l); localStorage.setItem("level", l); }, []);
  const can = useCallback((need: Level) => atLeast(level, need), [level]);

  useEffect(() => { const f = () => setRoute(routeFromHash(location.hash)); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  const refreshHealth = useCallback(() => { api.health().then(setHealth).catch(() => setHealth(null)); }, []);
  useEffect(() => { refreshHealth(); }, [refreshHealth]);
  const [profile, setProfile] = useState<MachineProfile | null>(null);
  const refreshProfile = useCallback(() => { api.machineProfile().then((p) => { setBed(p.travel_mm); setProfile(p); }).catch(() => undefined); }, []);
  useEffect(() => { refreshProfile(); }, [refreshProfile]);

  const go = useCallback((r: Route) => { location.hash = `/${r}`; }, []);
  const setProjectId = useCallback((id: string | null) => { setPid(id); if (id) localStorage.setItem("projectId", id); else localStorage.removeItem("projectId"); }, []);
  const showError = useCallback((msg: string) => { setToast(msg); window.setTimeout(() => setToast(null), 5000); }, []);

  const value = useMemo<Ctx>(() => ({ level, setLevel, can, route, go, health, refreshHealth, profile, refreshProfile, machine, sendMachine: send, cam, setCam, projectId, setProjectId, seed, setSeed, toast, showError }),
    [level, setLevel, can, route, go, health, refreshHealth, profile, refreshProfile, machine, send, cam, projectId, setProjectId, seed, toast, showError]);
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

import type { ReactNode } from "react";
import { useApp, type Level, type Route } from "../state";
import { IconDesign, IconHome, IconMachine, IconMachines, IconMake, IconProjects, IconSettings, IconTools, IconCad3D } from "./Icons";

const ITEMS: { route: Route; label: string; icon: ReactNode; min?: Level }[] = [
  { route: "home", label: "Home", icon: <IconHome /> },
  { route: "design", label: "Design", icon: <IconDesign /> },
  { route: "cad3d", label: "3D CAD", icon: <IconCad3D />, min: "advanced" },
  { route: "make", label: "Make", icon: <IconMake /> },
  { route: "machines", label: "Machines", icon: <IconMachines /> },
  { route: "machine", label: "Control", icon: <IconMachine /> },
  { route: "tools", label: "Tools", icon: <IconTools />, min: "intermediate" },
  { route: "projects", label: "Projects", icon: <IconProjects /> },
  { route: "settings", label: "Settings", icon: <IconSettings /> },
];
const GROUP: Partial<Record<Route, Route>> = { talk: "home", draw: "home", photo: "home" };

export function Nav() {
  const { route, go, can } = useApp();
  const active = GROUP[route] ?? route;
  return (
    <nav className="nav" aria-label="Main">
      {ITEMS.filter((i) => !i.min || can(i.min)).map((i) => (
        <button key={i.route} onClick={() => go(i.route)} aria-current={active === i.route ? "page" : undefined} aria-label={i.label} title={i.label}>
          {i.icon}<span className="lbl">{i.label}</span>
        </button>
      ))}
    </nav>
  );
}

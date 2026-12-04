import { IconBack, Logo } from "./components/Icons";
import { LevelSwitch } from "./components/LevelSwitch";
import { Nav } from "./components/Nav";
import { StatusPills } from "./components/StatusPill";
import { Design } from "./screens/Design";
import { Draw } from "./screens/Draw";
import { Home } from "./screens/Home";
import { Machine } from "./screens/Machine";
import { Make } from "./screens/Make";
import { Photo } from "./screens/Photo";
import { Projects } from "./screens/Projects";
import { Talk } from "./screens/Talk";
import { Tools } from "./screens/Tools";
import { Settings } from "./screens/Settings";
import { Machines } from "./screens/Machines";
import { useApp, type Route } from "./state";

const KIND_SHORT: Record<string, string> = { router: "Router", mill: "Mill", laser: "Laser", plasma: "Plasma", printer: "3D printer" };
/** The selected machine, always visible; tap to switch. */
function ActiveMachine() {
  const { profile, go } = useApp();
  if (!profile) return null;
  return <button className="pill machine-pill" onClick={() => go("machines")} title="Switch machine" aria-label={`Selected machine: ${profile.name}. Tap to switch.`}><span className="dot" />{KIND_SHORT[profile.kind ?? "router"]}<span className="mp-name">: {profile.name}</span></button>;
}

const TITLES: Record<Route, string> = { home: "CNC Studio", talk: "Talk", draw: "Draw", photo: "Photo", design: "Design", make: "Make", machine: "Control", projects: "Projects", tools: "Tool library", settings: "Settings", machines: "Machines" };

export default function App() {
  const { route, go, toast } = useApp();
  const sub = ["talk", "draw", "photo"].includes(route);
  return (
    <div className="shell hud">
      <div className="hud-brand"><Logo /><span className="brand"><span className="brand-name">CNC<b>//</b>STUDIO</span></span></div>
      <Nav />
      <div className="hud-status"><ActiveMachine /><LevelSwitch /><StatusPills /></div>
      <main className="main" aria-label={TITLES[route]} style={route === "talk" || route === "design" || route === "draw" ? { paddingBottom: 12 } : undefined}>
        {sub && <button className="crumb" onClick={() => go("home")} aria-label="Back to Home"><IconBack size={18} />HOME / {TITLES[route].toUpperCase()}</button>}
        {route === "home" && <Home />}
        {route === "talk" && <Talk />}
        {route === "draw" && <Draw />}
        {route === "photo" && <Photo />}
        {route === "design" && <Design />}
        {route === "make" && <Make />}
        {route === "machine" && <Machine />}
        {route === "projects" && <Projects />}
        {route === "tools" && <Tools />}
        {route === "settings" && <Settings />}
        {route === "machines" && <Machines />}
      </main>
      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}

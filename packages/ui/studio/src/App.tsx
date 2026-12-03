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
import { useApp, type Route } from "./state";
import { signOut } from "./auth/Auth";

const TITLES: Record<Route, string> = { home: "CNC Studio", talk: "Talk", draw: "Draw", photo: "Photo", design: "Design", make: "Make", machine: "Machine", projects: "Projects", tools: "Tool library" };

export default function App() {
  const { route, go, toast } = useApp();
  const sub = ["talk", "draw", "photo"].includes(route);
  return (
    <div className="shell hud">
      <div className="hud-brand"><Logo /><span className="brand"><span className="brand-name">CNC<b>//</b>STUDIO</span></span></div>
      <Nav />
      <div className="hud-status"><LevelSwitch /><StatusPills /><button className="chip soft" onClick={signOut} aria-label="Sign out">Sign out</button></div>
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
      </main>
      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}

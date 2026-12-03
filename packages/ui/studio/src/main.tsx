import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import { AppProvider } from "./state";
import { AuthGate } from "./auth/Auth";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/rajdhani/500.css";
import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "./styles.css";
import "./hud.css";

registerSW({ immediate: true });
createRoot(document.getElementById("root")!).render(<StrictMode><AuthGate><AppProvider><App /></AppProvider></AuthGate></StrictMode>);

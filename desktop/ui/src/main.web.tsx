// The web build, served by the gateway at /app. Kept apart from main.tsx so the desktop bundle never
// contains the web sign-in code.
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyStoredTheme } from "./prefs";
import { webTransport } from "./transport/web";
import "./style.css";

applyStoredTheme();
const session = webTransport();
createRoot(document.getElementById("root")!).render(<App transport={session.transport} session={session} />);

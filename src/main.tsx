import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

export async function loadEnvironment(): Promise<string> {
  try {
    const res = await fetch("/api/environment", {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { environment?: string };
    return data.environment ?? "dev";
  } catch {
    return "dev";
  }
}

void loadEnvironment().then((environment) => {
  createRoot(document.getElementById("root")!).render(<App environment={environment} />);
});

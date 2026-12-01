import { useEffect, useState } from "react";
import { runningWorkflows } from "./nativeActions";

/** Observe native runs, including those started by companion phones. */
export function useWorkflowActivity(native: boolean) {
  const [state, setState] = useState<{ ids: string[]; failed: boolean }>({ ids: [], failed: false });
  useEffect(() => {
    if (!native) return;
    let active = true;
    let inflight = false;
    const refresh = async () => {
      if (inflight || document.hidden) return;
      inflight = true;
      try {
        const ids = await runningWorkflows();
        if (active) setState({ ids, failed: false });
      } catch {
        if (active) setState({ ids: [], failed: true });
      } finally { inflight = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 500);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [native]);
  return state;
}

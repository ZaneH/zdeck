import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  applyServiceWorkerUpdate,
  hasWaitingServiceWorker,
  SERVICE_WORKER_UPDATE_EVENT,
} from "../lib/pwa";

export function UpdateBanner({ disabledReason }: { disabledReason?: string | null }) {
  const [ready, setReady] = useState<boolean | null>(null);
  const [activity, setActivity] = useState<"idle" | "applying">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const onReady = () => setReady(true);
    window.addEventListener(SERVICE_WORKER_UPDATE_EVENT, onReady);
    void hasWaitingServiceWorker().then((waiting) => {
      if (!cancelled && waiting) setReady(true);
    });
    return () => {
      cancelled = true;
      window.removeEventListener(SERVICE_WORKER_UPDATE_EVENT, onReady);
    };
  }, []);

  if (!ready) return null;

  const reload = async () => {
    if (disabledReason || activity === "applying") return;
    setActivity("applying");
    setError(null);
    const result = await applyServiceWorkerUpdate();
    if (result.status === "failed") {
      setActivity("idle");
      setError(result.message);
    }
  };

  return (
    <div className="update-banner" role="status">
      <span>{error ?? disabledReason ?? "A new version is ready."}</span>
      <button
        type="button"
        className="button small"
        disabled={Boolean(disabledReason) || activity === "applying"}
        onClick={() => void reload()}
      >
        <RefreshCw size={15} aria-hidden="true" />
        Reload
      </button>
    </div>
  );
}
